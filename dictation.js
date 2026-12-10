let cancelDictation = () => {};

document.getElementById('environments').addEventListener('click', event => {
  const button = event.target.closest('.dictate');
  if (!button) return;
  if (button.getAttribute('aria-pressed') === 'true') {
    button.disabled = true;
    button.stopRecognition();
    return;
  }
  cancelDictation();
  const field = button.closest('.environment').querySelector('[data-env="notes"]');
  const preview = field.nextElementSibling;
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
    cancelDictation = () => {};
    button.disabled = false;
    button.setAttribute('aria-pressed', 'false');
    button.textContent = '🎤 Ditar';
    delete button.stopRecognition;
    preview.textContent = message;
  }
  try {
    recognition = new Recognition();
    recognition.lang = 'pt-BR';
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.onresult = event => {
      if (!active) return;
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
      preview.textContent = interim.join(' ');
    };
    recognition.onerror = () => finish('Ditado indisponível no momento. Você pode continuar digitando.');
    recognition.onend = () => finish();
    button.stopRecognition = () => recognition.stop();
    cancelDictation = () => {
      finish();
      recognition.abort();
    };
    preview.textContent = '';
    recognition.start();
    button.setAttribute('aria-pressed', 'true');
    button.textContent = '⏹ Parar';
  } catch {
    finish('Não foi possível iniciar o ditado.');
  }
});

window.addEventListener('pagehide', () => cancelDictation());
