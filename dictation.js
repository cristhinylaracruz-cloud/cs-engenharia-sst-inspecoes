let cancelDictation = () => {};
let dictationField = null;
const writableFields = 'textarea[data-dictation],input[data-dictation]:not([type]),input[data-dictation][type="text"]';

function attachDictation(field) {
  if (field.closest('#login, .dictation-field') || field.readOnly || field.disabled) return;
  const wrapper = document.createElement('span');
  wrapper.className = 'dictation-field';
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'secondary dictate';
  button.textContent = '🎤';
  const label = field.labels?.[0]?.firstChild?.textContent?.trim() || field.placeholder || 'campo';
  button.title = 'Ditar em ' + label;
  button.setAttribute('aria-label', button.title);
  button.setAttribute('aria-pressed', 'false');
  const preview = document.createElement('small');
  preview.className = 'dictation-preview';
  preview.setAttribute('role', 'status');
  field.before(wrapper);
  wrapper.append(field, button, preview);
  button.onclick = event => {
    event.preventDefault();
    toggleDictation(field, button, preview);
  };
}

function toggleDictation(field, button, preview) {
  if (button.getAttribute('aria-pressed') === 'true') {
    button.disabled = true;
    button.stopRecognition();
    return;
  }
  cancelDictation();
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!Recognition) {
    preview.textContent = 'Ditado indisponível neste navegador.';
    return;
  }

  let recognition;
  let active = true;
  const committed = new Set();
  function finish(message = '') {
    if (!active) return;
    active = false;
    dictationField = null;
    cancelDictation = () => {};
    button.disabled = false;
    button.setAttribute('aria-pressed', 'false');
    button.textContent = '🎤';
    delete button.stopRecognition;
    preview.textContent = message;
  }
  try {
    recognition = new Recognition();
    recognition.lang = 'pt-BR';
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.onresult = event => {
      if (!active || !field.isConnected || field.closest('.hidden')) return;
      const interim = [];
      for (let i = 0; i < event.results.length; i++) {
        const result = event.results[i];
        const words = result[0].transcript.trim();
        if (!result.isFinal) interim.push(words);
        else if (words && !committed.has(i)) {
          committed.add(i);
          field.value += (field.value && !/\s$/.test(field.value) ? ' ' : '') + words;
          for (const type of ['input', 'change']) field.dispatchEvent(new Event(type, {bubbles:true}));
        }
      }
      preview.textContent = interim.join(' ') || 'Ouvindo…';
    };
    recognition.onerror = event => finish(['not-allowed','service-not-allowed'].includes(event.error) ? 'Microfone bloqueado. Você pode continuar digitando.' : 'Ditado indisponível no momento. Você pode continuar digitando.');
    recognition.onend = () => finish();
    button.stopRecognition = () => recognition.stop();
    cancelDictation = () => {
      finish();
      recognition.abort();
    };
    dictationField = field;
    preview.textContent = 'Ouvindo…';
    recognition.start();
    button.setAttribute('aria-pressed', 'true');
    button.textContent = '⏹';
  } catch {
    finish('Não foi possível iniciar o ditado.');
  }
}

window.addEventListener('pagehide', () => cancelDictation());

document.querySelectorAll(writableFields).forEach(attachDictation);
new MutationObserver(records => {
  if (dictationField && (!dictationField.isConnected || dictationField.closest('.hidden'))) cancelDictation();
  for (const record of records) {
    for (const node of record.addedNodes) {
      if (node.nodeType !== 1 || !node.isConnected || node.closest('.dictation-field')) continue;
      if (node.matches(writableFields)) attachDictation(node);
      else node.querySelectorAll(writableFields).forEach(attachDictation);
    }
  }
}).observe(document.body, {childList:true, subtree:true, attributes:true, attributeFilter:['class']});
