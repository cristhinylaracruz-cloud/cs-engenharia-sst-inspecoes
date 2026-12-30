const $=s=>document.querySelector(s), $$=s=>[...document.querySelectorAll(s)];
const DB='metra_sst_v1'; let state={tech:null,companies:[],inspections:[]}, current=null, step=0, photos=[], signatureData='';
// As chaves originais identificam as respostas nas inspeções salvas.
const visitQuestions=[
  [2,'Possuem normativas internas?'],
  [26,'No local de trabalho, ao sentar, o espaço tem 3 m² livres no chão?'],
  [27,'As instalações possuem conforto necessário para o bem-estar do funcionário?'],
  [28,'Possui refeitório ou local para uma possível refeição?'],
  [29,'Possui bebedouro? Quantos?'],
  [30,'Os copos de água são individuais?'],
  [31,'Os funcionários possuem armários?'],
  [32,'Possuem pausas definidas para o trabalho (descanso)?'],
  [33,'Funcionários possuem banheiros privativos e higienizados, separados por sexo?'],
  [34,'Os exames médicos periódicos são feitos com regularidade e estão em dia?'],
];
const riskData=[['Físicos',['Ruído','Vibração','Calor','Frio','Radiações ionizantes','Radiações não ionizantes','Umidade','Pressões anormais']],['Químicos',['Poeiras','Fumos','Névoas','Neblinas','Gases','Vapores','Produtos químicos']],['Biológicos',['Bactérias','Fungos','Vírus','Parasitas','Bacilos','Outros','Limpeza de banheiro','Microrganismos e parasitas infecciosos vivos e suas toxinas','Contato com pacientes com doenças infectocontagiosas ou material infectante em serviços de saúde','Contato com animais infectados, vísceras ou outros materiais contaminados','Preparação de soros, vacinas e outros produtos com animais infectados','Autópsia, anatomia e anatomopatologia','Exumação de corpos','Manuseio de resíduos animais deteriorados','Galerias, fossas e tanques de esgoto','Esvaziamento de biodigestores','Coleta ou industrialização de lixo']],['Ergonômicos',['Postura inadequada','Movimentos repetitivos','Levantamento de peso','Ritmo excessivo','Jornada prolongada','Trabalho em pé','Trabalho sentado','Mobiliário inadequado','Mobiliário adequado','Movimentação manual de cargas','Esforço físico','Monotonia']],['Acidentes',['Quedas de mesmo nível','Quedas de nivel maior que 2metros','Queda de objetos','Cortes/perfurações','Prensagem/esmagamento','Máquinas/equipamentos','Choque elétrico','Incêndio/explosão','Veículos/atropelamento','Piso/arranjo físico','Altura/espaço confinado']]];
// A inspeção mantém as fotos completas em memória e no Supabase. No dispositivo,
// o JSON guarda apenas referências a imagens já confirmadas no IndexedDB.
const photoKeys=new Map();
let photoDatabase;
function openPhotoDatabase(){
 if(!photoDatabase){
  photoDatabase=new Promise((resolve,reject)=>{
   const request=indexedDB.open(DB+'_photos',1);
   request.onupgradeneeded=()=>request.result.createObjectStore('images');
   request.onsuccess=()=>resolve(request.result);
   request.onerror=()=>reject(request.error);
  }).catch(error=>{photoDatabase=null;throw error});
 }
 return photoDatabase;
}
async function storePhoto(data){
 if(!data.startsWith('data:image/') || photoKeys.has(data))return;
 const db=await openPhotoDatabase();
 const key='local-photo:'+createUUID();
 await new Promise((resolve,reject)=>{
  const tx=db.transaction('images','readwrite');
  tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);
  tx.objectStore('images').put(data,key);
 });
 photoKeys.set(data,key);
}
function portablePhoto(src){
 return /^data:image\/[\w.+-]+;base64,/i.test(src) || /^https?:\/\//i.test(src);
}
function normalizeAlbum(env){
 const raw=env.photos, list=Array.isArray(raw)?raw:raw?[raw]:[];
 const legacy=env.photo_url || env.image_url;
 if(!list.length && !legacy)return;
 env.photos=(list.length?list:[legacy]).map(v=>typeof v==='string'?v.trim():v?.url || v?.photo_url || v?.image_url || v?.src || '');
}
async function cachedPhoto(key){
 const db=await openPhotoDatabase();
 return new Promise((resolve,reject)=>{
  const read=db.transaction('images').objectStore('images').get(key);
  read.onsuccess=()=>resolve(read.result);read.onerror=()=>reject(read.error);
 });
}
const fetchingMedia=new Map();
function remoteImageData(src){
 if(fetchingMedia.has(src))return fetchingMedia.get(src);
 const task=(async()=>{
  const response=await fetch(src,{signal:AbortSignal.timeout(20000)});
  if(!response.ok)throw Error('HTTP '+response.status);
  const blob=await response.blob(),reader=new FileReader();
  const data=await new Promise((resolve,reject)=>{
   reader.onload=()=>resolve(reader.result);reader.onerror=reject;reader.readAsDataURL(blob);
  });
  if(window.indexedDB){
   try{
    const db=await openPhotoDatabase();
    await new Promise((resolve,reject)=>{
     const tx=db.transaction('images','readwrite');
     tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);
     tx.objectStore('images').put(data,'remote:'+src);
    });
   }catch{console.warn('Mídia sem cache offline.')}
  }
  return data;
 })().finally(()=>fetchingMedia.delete(src));
 fetchingMedia.set(src,task);return task;
}
const offlineMedia=new Set(),mediaQueue=new Set();
let mediaWorkers=0;
function cacheInspectionMedia(rows){
 if(!window.indexedDB || !realtimeEnabled())return;
 for(const row of rows){
  for(const url of [row.signature,...(row.photos||[]),...(row.environments||[]).flatMap(e=>e.photos||[])]){
   if(typeof url==='string' && /^https?:\/\//i.test(url) && !offlineMedia.has(url))mediaQueue.add(url);
  }
 }
 async function cacheNext(){
  mediaWorkers++;
  try{
   while(mediaQueue.size && realtimeEnabled()){
    const [url]=mediaQueue;mediaQueue.delete(url);
    try{
     if(!await cachedPhoto('remote:'+url))await remoteImageData(url);
     offlineMedia.add(url);
    }catch{ /* Retry on the next synchronization. */ }
   }
  }finally{mediaWorkers--}
 }
 while(mediaWorkers<2 && mediaQueue.size)cacheNext();
}
async function displayPhoto(img,src){
 const load=url=>new Promise((resolve,reject)=>{img.onload=resolve;img.onerror=reject;img.src=url});
 try{
  if(typeof src==='string' && src.startsWith('local-photo:'))src=await cachedPhoto(src);
  if(!portablePhoto(src))throw Error('URL ausente ou exclusiva de outro aparelho');
  if(src.startsWith('data:')){await load(src);return}
  if(!fieldSwitch.checked && navigator.onLine){
   try{
    await load(await remoteImageData(src));
    return;
   }catch(error){
    console.warn('Foto remota: verifique rede, CORS, URL expirada ou permissão.',error.message?.startsWith('HTTP ')?error.message:'');
    try{const saved=await cachedPhoto('remote:'+src);if(saved){await load(saved);return}}catch{}
    try{await load(src);return}catch{}
   }
  }
  const data=await cachedPhoto('remote:'+src);
  if(!data)throw Error('sem cópia offline');
  await load(data);
 }catch(error){
  console.warn('Foto indisponível:',error.message || 'falha de decodificação');
  img.style.display='none';
  const label=img.ownerDocument.createElement('span');label.textContent=(img.alt || 'Foto')+' indisponível neste dispositivo';img.after(label);
 }finally{img.onload=null;img.onerror=null}
}
async function prepareAlbums(rows,loading=false){
 for(const row of rows)for(const env of [row,...(row.environments||[])]){
  normalizeAlbum(env);
  if(!Array.isArray(env.photos))continue;
  for(const [i,src] of env.photos.entries()){
   if(typeof src!=='string')continue;
   if(src.startsWith('local-photo:')){
    try{
     const data=await cachedPhoto(src);
     if(!data)throw Error();
     env.photos[i]=data;photoKeys.set(data,src);
    }catch{console.warn('Foto sem cópia no IndexedDB deste dispositivo.')}
   }else if(src.startsWith('blob:')){
    try{
     const response=await fetch(src);
     if(!response.ok)throw Error();
     const blob=await response.blob();
     if(!blob.type.startsWith('image/'))throw Error();
     const reader=new FileReader();
     const data=await new Promise((resolve,reject)=>{
      reader.onload=()=>resolve(reader.result);reader.onerror=reject;reader.readAsDataURL(blob);
     });
     if(window.indexedDB)await storePhoto(data);
     env.photos[i]=data;
    }catch{console.warn('Foto temporária expirada ou de outro dispositivo.')}
   }else if(!loading)await storePhoto(src);
  }
 }
}
function load(){try{state={...state,...JSON.parse(localStorage.getItem(DB)||'{}')}}catch(e){}}
function persist(){try{localStorage.setItem(DB,JSON.stringify(state,(key,value)=>key==='photos' && Array.isArray(value)?value.map(src=>photoKeys.get(src)||src):value))}catch(error){toast('Falha ao salvar no dispositivo. Verifique o espaço disponível.');$('#saveState').textContent='Falha no salvamento local';throw error}}
function toast(t){let el=$('#toast');el.textContent=t;el.classList.add('show');setTimeout(()=>el.classList.remove('show'),2200)}
function showPage(id){if(id!=='companies' && !$('#companies').classList.contains('hidden'))resetCompanyForm();if(id!=="editor" && current){cancelDictation();if(saveTimer)autoSave();current=null;}$$('.page').forEach(x=>x.classList.add('hidden'));$('#'+id).classList.remove('hidden');$$('.nav').forEach(x=>x.classList.toggle('active',x.dataset.page===id));if(id==='dashboard')renderDashboard();if(id==='inspections')renderInspections();if(id==='companies')renderCompanies()}
let storageReady=false;
async function start(){
 load();
 storageReady=true;
 state.pending ||= {};if(!state.migrated){if(!state.tech?.token)state.tech=null;for(const table of ['companies','inspections'])for(const row of state[table]){row.id ||= createUUID();(state.pending[table] ||= {})[row.id]=createUUID()}state.migrated=true;persist()}synchronize();if(state.tech){$('#login').classList.add('hidden');$('#app').classList.remove('hidden');setTech()}else{$('#login').classList.remove('hidden')}}
function fullName(name){return accountNames.get(accountId(name)) || name}
function displayDate(value){return (value||'').replace(/^(\d{4})-(\d{2})-(\d{2})$/, '$3/$2/$1')}
function isoDate(value){
 const match=/^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value);
 if(!match)return '';
 const iso=match[3]+'-'+match[2]+'-'+match[1];
 const day=new Date(iso+'T12:00:00Z');
 return Number.isFinite(day.getTime()) && day.toISOString().startsWith(iso)?iso:'';
}
$('#fDate').addEventListener('input',event=>{
 const input=event.target;
 if(input.selectionStart!==input.value.length)return;
 const digits=input.value.replace(/\D/g,'').slice(0,8);
 input.value=[digits.slice(0,2),digits.slice(2,4),digits.slice(4)].filter(Boolean).join('/');
});
function setTech(){let n=fullName(state.tech.name);$('#role').textContent=state.tech.role==='master'?'Chefe / master':'Técnico';$('#profileName').textContent=n;$('#helloName').textContent=n;$('#avatar').textContent=n[0].toUpperCase();renderDashboard()}
$('#loginForm').onsubmit=login;
$('#logout').onclick=()=>{if(saveTimer && current)autoSave();state.tech=null;persist();location.reload()};
$$('.nav').forEach(b=>b.onclick=()=>showPage(b.dataset.page));$$('[data-goto]').forEach(b=>b.onclick=()=>showPage(b.dataset.goto));
function renderDashboard(){
  const rows = visibleInspections();
  const done = rows.filter(row => row.status === 'Finalizada').length;
  $('#totalCount').textContent = rows.length;
  $('#draftCount').textContent = rows.length - done;
  $('#doneCount').textContent = done;
  const now = new Date();
  const monday = new Date(now);
  monday.setHours(0,0,0,0);
  monday.setDate(monday.getDate() - (monday.getDay()+6)%7);
  const weekly = rows.filter(row => {
    const created = Date.parse(row.created);
    return created >= monday && created <= now;
  }).length;
  $('#weekCount').textContent = '+' + weekly + ' esta semana';
  const modified = row => Date.parse(row.updated || row.updated_at || row.created) || 0;
  const recent = rows.slice().reverse().sort((a,b)=>modified(b)-modified(a)).slice(0,4);
  $('#recentList').innerHTML = recent.length ? recent.map(row=>itemHTML(row)).join('') : '<div class="empty">Nenhuma inspeção cadastrada. Comece criando uma nova.</div>';
}
let openRequest=0;
document.addEventListener('click',async event=>{
  const request=++openRequest;
  const button=event.target.closest('button');
  if(!button)return;
  if(button.hasAttribute('data-retry-sync')){synchronize();return}
  if(button.dataset.deleteId){deleteInspection(button.dataset.deleteId);return}
  const id=button.dataset.editId || button.dataset.reportId;
  if(!id)return;
  if(button.dataset.reportId){printReport(id);return}
  if(!fieldSwitch.checked && navigator.onLine && state.tech?.token && cloud.publishableKey){
    const ticket=state.tech.token;
    try{
      if(!state.pending.inspections?.[id]){
        const row=await readDetail(id,ticket);
        if(request!==openRequest || ticket!==state.tech?.token)return;
        if(!row){toast('Inspeção indisponível no servidor.');synchronize();return}
        const index=state.inspections.findIndex(item=>item.id===id);
        if(index<0 || state.pending.deletions?.[id])return;
        if(!state.pending.inspections?.[id]){
          state.inspections[index]=row;serverRows.set(id,row);persist();cacheInspectionMedia([row]);
        }
      }
    }catch(error){
      if(request!==openRequest)return;
      if(error.code!=='PGRST202')toast(error.message);
    }
    if(request!==openRequest)return;
  }
  if(!hasInspectionDetail(id))return;
  const local=state.inspections.find(row=>row.id===id);
  if(!local)return;
  await prepareAlbums([local],true);
  if(request!==openRequest)return;
  editInspection(id);
});
function hasInspectionDetail(id){
  if(!state.inspections.find(row=>row.id===id)?.summaryOnly)return true;
  toast('O detalhe desta inspeção precisa ser baixado com conexão antes do uso offline.');
  return false;
}
function uploadStatus(row){
  if(!state.pending.inspections?.[row.id])return '';
  const media=row.signature || row.photos?.length || row.environments?.some(env=>env.photos?.length);
  const label=media?'Inspeção com fotos/assinatura':'Inspeção';
  if(sendingInspection===row.id)return '<small>'+label+' · enviando…</small>';
  if(failedUploads.has(row.id))return '<small>'+label+' · falha na sincronização <button type="button" class="secondary" data-retry-sync>Tentar novamente</button></small>';
  return '<small>'+label+' · envio pendente</small>';
}
function itemHTML(x, allowDelete=false){
  const created = new Date(x.created || '');
  const valid = Number.isFinite(created.getTime());
  const date = displayDate(x.date) || (valid ? created.toLocaleDateString('pt-BR') : 'Sem data');
  const time = valid ? created.toLocaleTimeString('pt-BR',{hour:'2-digit',minute:'2-digit'}) : 'Horário não registrado';
  const company = (x.company || 'Empresa não informada').replace(/\b(?:asessoria|assesssoria|assesoria|acessoria)\b/gi,'Assessoria');
  return `<div class="list-item"><div><b>${esc(company)}</b><div class="activity-meta"><small>ID: #${esc(x.id)} · ${esc(date)} · ${esc(time)}</small><span class="inspection-status ${x.status==='Finalizada'?'finished':''}">${esc(x.status||'Rascunho')}</span></div></div><div class="item-actions">${uploadStatus(x)}<button class="secondary" data-edit-id="${esc(x.id)}">Abrir</button><button class="primary" data-report-id="${esc(x.id)}"><span aria-hidden="true">▤</span> Relatório / PDF</button>${allowDelete?`<button type="button" class="secondary delete-inspection" data-delete-id="${esc(x.id)}">Excluir</button>`:''}</div></div>`}
function deleteInspection(id){
  const row=visibleInspections().find(item=>item.id===id);
  if(!row)return;
  const description=[row.company || 'Empresa não informada',displayDate(row.date)].filter(Boolean).join(' · ');
  if(!window.confirm('Excluir a inspeção '+description+'? A exclusão é permanente e será sincronizada com a equipe.'))return;
  const previousRows=state.inspections, previousPending=state.pending;
  state.inspections=previousRows.filter(item=>item.id!==id);
  state.pending={...previousPending,inspections:{...previousPending.inspections},
    deletions:{...previousPending.deletions,[id]:{actor:state.tech.name,owner:row.tech}}};
  delete state.pending.inspections[id];
  try{persist()}catch{state.inspections=previousRows;state.pending=previousPending;return}
  if(current?.id===id){clearTimeout(saveTimer);saveTimer=null;current=null;showPage('inspections')}
  renderInspections();renderDashboard();
  toast('Inspeção excluída neste dispositivo');
  synchronize();
}
function renderInspections(){$('#inspectionList').innerHTML=visibleInspections().length?'<div class="list-stack">'+visibleInspections().slice().reverse().map(row=>itemHTML(row,true)).join('')+'</div>':'<div class="empty">Nenhuma inspeção cadastrada.</div>'}
let editingCompany='', returnInspection='';
function matchingCompanies(query){
 const key=riskLabelKey(query);
 return state.companies.filter(c=>[c.name,c.address,c.cnpj].some(v=>riskLabelKey(v||'').includes(key)) ||
  (/^[\d./ -]+$/.test(key) && key.replace(/\D/g,'') && (c.cnpj||'').replace(/\D/g,'').includes(key.replace(/\D/g,''))));
}
function rememberCompany(row){
 const history=state.companyHistory ||= [];
 if(!history.some(c=>c.id===row.id && c.name===row.name))history.push({...row});
}
function inspectionCompany(x){
 return x.companySnapshot || (state.companyHistory||[]).find(c=>c.name===x.company && (!x.companyId || c.id===x.companyId)) ||
  state.companies.find(c=>x.companyId?c.id===x.companyId:c.name===x.company);
}
const companyInput=$('#fCompany'), companyOptions=$('#companyOptions');
let companyQuery='', activeCompany=-1;
function closeCompanyPicker(){
 companyOptions.hidden=true;
 companyInput.setAttribute('aria-expanded','false');
 companyInput.removeAttribute('aria-activedescendant');
 companyInput.value=current?.company||'';
}
function renderCompanyPicker(){
 if(companyOptions.hidden){companyInput.value=current?.company||'';return}
 const matches=matchingCompanies(companyQuery);
 const options=matches.map(c=>[c.id,[c.name,c.cnpj,c.address].filter(Boolean).join(' · ')]);
 if(!companyQuery && current?.company)options.push(['','Limpar seleção']);
 companyOptions.innerHTML=options.map(([id,label],i)=>`<div role="option" aria-selected="false" id="company-option-${i}" data-company-id="${esc(id)}">${esc(label)}</div>`).join('') || '<div role="presentation">Nenhuma empresa encontrada.</div>';
 activeCompany=-1;companyInput.removeAttribute('aria-activedescendant');
}
function openCompanyPicker(query){
 companyQuery=query;companyOptions.hidden=false;companyInput.setAttribute('aria-expanded','true');renderCompanyPicker();
}
function chooseCompany(row){
 current.company=row?.name||'';current.companyId=row?.id||'';current.companySnapshot=row?{...row}:null;
 closeCompanyPicker();autoSave();
}
function chooseCompanyOption(option){
 const id=option.dataset.companyId;
 const row=state.companies.find(c=>c.id===id);
 if(!id || row)chooseCompany(row);
}
companyInput.onfocus=()=>{companyInput.select();openCompanyPicker('')};
companyInput.onclick=()=>{if(companyOptions.hidden){companyInput.select();openCompanyPicker('')}};
companyInput.onblur=closeCompanyPicker;
companyInput.oninput=e=>{e.stopPropagation();openCompanyPicker(companyInput.value)};
companyOptions.onmousedown=e=>e.preventDefault();
companyOptions.onclick=e=>{const option=e.target.closest('[data-company-id]');if(option)chooseCompanyOption(option)};
companyInput.onkeydown=e=>{
 if(e.isComposing)return;
 if(e.key==='Escape'){e.preventDefault();closeCompanyPicker();return}
 if(!['ArrowDown','ArrowUp','Enter'].includes(e.key))return;
 e.preventDefault();
 if(companyOptions.hidden)openCompanyPicker('');
 const options=companyOptions.querySelectorAll('[role="option"]');
 if(!options.length)return;
 if(e.key==='Enter'){chooseCompanyOption(options[Math.max(0,activeCompany)]);return}
 activeCompany=e.key==='ArrowDown'?(activeCompany+1)%options.length:(activeCompany<=0?options.length-1:activeCompany-1);
 options.forEach((el,i)=>el.setAttribute('aria-selected',String(i===activeCompany)));
 const active=options[activeCompany];companyInput.setAttribute('aria-activedescendant',active.id);active.scrollIntoView({block:'nearest'});
};
function renderCompanyList(){
 const rows=matchingCompanies($('#companyFilter').value);
 $('#companyList').innerHTML=rows.map(c=>`<div class="list-item"><div><b>${esc(c.name)}</b><small>${esc(c.cnpj||'CNPJ não informado')} · ${esc(c.address||'')}</small></div><div class="item-actions"><button class="secondary" data-company-edit="${esc(c.id)}">Editar</button><button class="secondary" data-company-delete="${esc(c.id)}">Apagar</button></div></div>`).join('') || '<p>Nenhuma empresa encontrada.</p>';
}
function renderCompanies(){renderCompanyList();renderCompanyPicker()}
$('#companyFilter').oninput=renderCompanyList;
function resetCompanyForm(){
 editingCompany='';returnInspection='';$('#companyForm').reset();$('#cancelCompany').classList.add('hidden');
}
$('#registerCompany').onclick=()=>{
 resetCompanyForm();returnInspection=current.id;autoSave();showPage('companies');
 $('#cancelCompany').classList.remove('hidden');$('#companyName').focus();
};
function closeCompanyForm(row){
 const id=returnInspection;resetCompanyForm();renderCompanies();
 if(id && visibleInspections().some(x=>x.id===id)){
  editInspection(id);if(row)chooseCompany(row)
 }
}
$('#cancelCompany').onclick=()=>closeCompanyForm();
$('#companyList').onclick=e=>{
 const button=e.target.closest('[data-company-edit],[data-company-delete]');
 if(!button)return;
 const row=state.companies.find(c=>c.id===(button.dataset.companyEdit||button.dataset.companyDelete));
 if(!row)return;
 if(button.dataset.companyEdit){
  editingCompany=row.id;$('#companyName').value=row.name;$('#companyCnpj').value=row.cnpj||'';
  $('#companyAddress').value=row.address||'';$('#cancelCompany').classList.remove('hidden');$('#companyName').focus();return;
 }
 if(!confirm('Apagar a empresa “'+row.name+'”? As inspeções existentes serão preservadas.'))return;
 const previousRows=state.companies,previousPending=state.pending;
 rememberCompany(row);
 state.pending={...previousPending,companies:{...previousPending.companies},
  companyDeletes:{...previousPending.companyDeletes,[row.id]:{...row}}};
 delete state.pending.companies[row.id];
 state.companies=state.companies.filter(c=>c.id!==row.id);
 try{persist()}catch{state.companies=previousRows;state.pending=previousPending;return}
 if(editingCompany===row.id)resetCompanyForm();renderCompanies();synchronize();
};
$('#companyForm').onsubmit=e=>{
 e.preventDefault();const name=$('#companyName').value.trim();if(!name)return;
 let row=state.companies.find(c=>c.id===editingCompany);
 if(editingCompany && !row){toast('Esta empresa foi apagada.');closeCompanyForm();return}
 if(row){if(row.name!==name)rememberCompany(row)}else{row={id:createUUID()};state.companies.push(row)}
 Object.assign(row,{name,cnpj:$('#companyCnpj').value.trim(),address:$('#companyAddress').value.trim()});
 mark('companies',row);closeCompanyForm(row);toast('Empresa salva neste dispositivo');
};
function renderQuestionnaire(saved={}){$('#visitQuestionnaire').innerHTML=visitQuestions.map(([i,q],index)=>`<div class="question-row"><span>${index+1}. ${esc(q)}</span><div class="answer-options"><label><input type="radio" name="question_${i}" value="Sim" ${(saved[i]==='Sim')?'checked':''}> Sim</label><label><input type="radio" name="question_${i}" value="Não" ${(saved[i]==='Não')?'checked':''}> Não</label><label><input type="radio" name="question_${i}" value="N/A" ${(saved[i]==='N/A')?'checked':''}> N/A</label></div></div>`).join('')}
function readQuestionnaire(){let a={};visitQuestions.forEach(([i])=>{let v=$(`[name=\"question_${i}\"]:checked`);if(v)a[i]=v.value});return a}
function newInspection(){clearTimeout(saveTimer);envIndex=0;current={id:createUUID(),status:'Rascunho',tech:state.tech.name,created:new Date().toISOString(),environments:[{id:createUUID()}],risks:{}};photos=[];signatureData='';$('#inspectionForm').reset();$('#fDate').value=new Date().toLocaleDateString('pt-BR');$('#fEvaluator').value=fullName(state.tech.name);renderCompanies();renderEnvironments();renderQuestionnaire();renderRiskGroups();showPage('editor');step=0;loadEnvironment();showStep();autoSave()}
function editInspection(id){if(!hasInspectionDetail(id))return;clearTimeout(saveTimer);envIndex=0;current=cloneRecord(visibleInspections().find(x=>x.id===id));if(!current)return;photos=current.photos||[];signatureData=current.signature||'';fillForm(current);renderEnvironments(current.environments);renderQuestionnaire(current.questionnaire||{});renderRiskGroups(current.risks);showPage('editor');step=0;loadEnvironment();showStep();rememberEditor()}
$('#newInspection').onclick=newInspection;
$('#newInspection2').onclick=newInspection;
$('#backToInspections').onclick=()=>{
  try{autoSave()}catch{return}
  showPage('inspections');
};
function choiceRow(attribute,group,item,name,checked,value,choices){
  return `<div class="risk-row"><label class="checkline"><input type="checkbox" ${attribute}="${esc(group)}" value="${esc(item)}" ${checked?'checked':''}>${esc(item)}</label>
    <select class="row-options" id="${esc(name)}" aria-label="${attribute==='data-risk'?'Exposição':'Status'} — ${esc(item)}" ${checked?'':'hidden disabled'}>
      <option value="">Escolher</option>${choices.map(choice=>
        `<option value="${esc(choice)}" ${checked && choice===value?'selected':''}>${esc(choice)}</option>`
      ).join('')}</select></div>`;
}
function selectedStatus(input){
  return input.closest('.risk-row').querySelector('.row-options').value;
}
function gheLabel(index,name){
 const title=String(name ?? '').trim();
 return `GHE ${index+1}${title?' · '+title:''}`;
}
function renderEnvironments(items=current?.environments||[{}]){cancelDictation();$('#environments').innerHTML=items.map((e,i)=>`<div class="environment"><h3>${esc(gheLabel(i,e.name))}</h3><div class="form-grid"><label>Nome do GHE<input data-dictation data-env="name" value="${esc(e.name||'')}" placeholder="Ex.: Produção / Lavagem"></label><label>Tipo de Construção<select data-env="construction"><option value="">Selecione</option>${['Alvenaria','Pré-moldado','Madeira','Drywall','Estrutura metálica','Gesso','PVC','Outro'].map(v=>`<option ${e.construction===v?'selected':''}>${v}</option>`).join('')}</select></label><label>Iluminação<select data-env="light"><option value="">Selecione</option>${['Natural','Natural aberto','Fluorescente','LED','Econômica','Outra'].map(v=>`<option ${e.light===v?'selected':''}>${v}</option>`).join('')}</select></label><label>Ventilação<select data-env="vent"><option value="">Selecione</option>${['Natural','Ar-condicionado','Exaustor / insuflador','Ventilador','Climatizador','Outra'].map(v=>`<option ${e.vent===v?'selected':''}>${v}</option>`).join('')}</select></label><label>Piso<input data-env="floor" value="${esc(e.floor||'')}" placeholder="Ex.: cerâmica, concreto"></label><label>Ruído (dB)<input data-env="noise" type="number" step="0.1" value="${esc(e.noise||'')}"></label><label>Lux<input type="text" data-env="lux" value="${esc(e.lux ?? '')}"></label><label class="span2">Descrição do GHE<textarea data-dictation data-env="description" rows="2">${esc(e.description)}</textarea></label><label class="span2">Descrição das atividades do GHE<textarea data-dictation data-env="environmentActivities" rows="2">${esc(e.environmentActivities ?? e.activities)}</textarea></label><label class="span2">Máquinas e equipamentos<textarea data-env="machines" rows="2">${esc(e.machines||'')}</textarea></label><label class="span2">Observações<textarea data-dictation data-env="notes" rows="2">${esc(e.notes||'')}</textarea></label></div></div>`).join('')}
$('#addEnvironment').onclick=()=>{
  autoSave();
  envIndex=current.environments.push({id:createUUID()})-1;
  step=1;
  renderEnvironments();
  loadEnvironment();
  showStep();
  autoSave();
  $('.environment:not(.hidden) [data-env="name"]').focus();
};
$('#deleteEnvironment').onclick=()=>{
  if(!current || current.environments.length<=1)return;
  const draft=collect();
  const removed=draft.environments[envIndex];
  if(!confirm(`Excluir o GHE ${envIndex+1} “${removed.name || 'Sem nome'}” e seus dados desta inspeção?`))return;
  Object.assign(current,draft);
  current.deletedEnvironmentIds=[...new Set([...(current.deletedEnvironmentIds||[]),removed.id])];
  current.environments.splice(envIndex,1);
  envIndex=Math.min(envIndex,current.environments.length-1);
  renderEnvironments();
  loadEnvironment();
  autoSave();
  $('#addEnvironment').focus();
};
let envIndex=0;function readEnvironments(){return $$('.environment').map((el,index)=>{let o={...current.environments[index]};el.querySelectorAll('[data-env]').forEach(i=>o[i.dataset.env]=i.value);
  return o})}
const groupLabels={
  'Físicos':'Risco Físico','Químicos':'Risco Químico','Biológicos':'Risco Biológico',
  'Ergonômicos':'Riscos Ergonômicos','Acidentes':'Risco de Acidentes'
};
const legacyRiskLabels=new Map([
  ['limpeza de banheiro','Limpeza de banheiro'],
  ['trabalho em pé','Trabalho em pé'],
  ['sentado','Trabalho sentado'],
  ['mobiliario adequado','Mobiliário adequado'],
  ['movimentação manual de cargas','Movimentação manual de cargas'],
  ['esforço fisico','Esforço físico'],
  ['Quedas (mesmo)','Quedas de mesmo nível'],
  ['Esforço físico intenso','Esforço físico'],
  ['Quedas (mesmo nível)','Quedas de mesmo nível'],
  ['Quedas de nível maior que 2 metros','Quedas de nivel maior que 2metros']
]);
const exposureLevels=['Eventual','Intermitente','Permanente'];
function riskLabelKey(label){
  return label.trim().normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/\s+/g,' ');
}
const riskLabelsByGroup=new Map(riskData.map(([group,items])=>{
  const labels=new Map(items.map(item=>[riskLabelKey(item),item]));
  for(const [alias,item] of legacyRiskLabels){
    if(items.includes(item))labels.set(riskLabelKey(alias),item);
  }
  return [group,labels];
}));
function normalizedRiskEntry(entry={},group){
  const canonical=label=>riskLabelsByGroup.get(group)?.get(riskLabelKey(label)) ??
    (group==='Ergonômicos'?label.charAt(0).toUpperCase()+label.slice(1):label);
  const items=[...new Set((entry.items||[]).map(canonical))];
  const exposures={};
  for(const [label,level] of Object.entries(entry.exposures||{})){
    const item=canonical(label);
    if(level && (!exposures[item] || label===item))exposures[item]=String(level).charAt(0).toUpperCase()+String(level).slice(1).toLowerCase();
  }
  return {...entry,items,exposures};
}
function normalizeSavedRisks(record){
  if(record.risks)record.risks=Object.fromEntries(Object.entries(record.risks).map(([group,entry])=>
    [group,normalizedRiskEntry(entry,group)]));
}
function renderRiskGroups(saved={}){
  $('#riskGroups').innerHTML=riskData.map(([group,catalog])=>{
    const entry=normalizedRiskEntry(saved[group],group), selected=entry.items;
    const rows=[...new Set([...catalog,...selected])].map((item,i)=>
      choiceRow('data-risk',group,item,`risk-${group}-${i}`,selected.includes(item),entry.exposures?.[item],exposureLevels)
    ).join('');
    return `<div class="risk-card"><h3>${esc(groupLabels[group])}</h3>${rows}<textarea data-dictation data-risk-note="${esc(group)}" rows="2" placeholder="Agentes, fontes geradoras e observações...">${esc(entry.note)}</textarea></div>`;
  }).join('');
}
$('#inspectionForm').addEventListener('change',event=>{
  const row=event.target.closest('.risk-row');
  if(!row)return;
  if(event.target.type!=='checkbox')return;
  const select=row.querySelector('.row-options');
  select.hidden=select.disabled=!event.target.checked;
  if(select.disabled)select.value='';
});
function readRisks(){
  const risks={};
  for(const [group] of riskData){
    const items=[], exposures={};
    for(const input of $$(`[data-risk="${group}"]:checked`)){
      items.push(input.value);
      const level=selectedStatus(input);
      if(level)exposures[input.value]=level;
    }
    risks[group]={items,exposures,note:$(`[data-risk-note="${group}"]`).value};
  }
  return risks;
}
const ppeTitle='Inspeção de Equipamentos de Proteção Individual (EPIs)';
const supplyQuestion='São fornecidos EPIs aos trabalhadores?';
const ppeItems=['Capacete','Óculos','Protetor facial','Protetor auditivo','Respirador/máscara','Luvas','Botina PVC','Botina de Couro','Avental/vestimenta','Cinturão','Outros'];
const ppeChecks=['EPIs adequados aos riscos identificados','Condições de conservação e higiene adequadas','CA válido, quando aplicável','Registro de entrega/controle disponível','Uso efetivo pelos trabalhadores','Orientação/treinamento para uso, guarda e conservação'];
const supplyAnswers=['Sim','Não','Não se aplica'];
const ppeAnswers=['Sim','Não','N/A'];
const checklistSections=[
  {key:'ppeInspection',title:ppeTitle,question:supplyQuestion,label:'EPIs Observados',items:ppeItems,checks:ppeChecks,legacy:'ppePoint'},
  {key:'extinguisherInspection',title:'4. Inspeção de Extintores de Incêndio',question:'Existem extintores neste GHE?',label:'Tipo',legacy:'fireExtinguishers',
    items:['Água','PQS','CO₂','Espuma','Outro'],
    checks:['Acesso desobstruído e equipamento visível','Sinalização e identificação adequadas','Instalação/suporte em boas condições','Lacre, manômetro (quando aplicável) e estado geral adequados','Inspeção/manutenção dentro do prazo aplicável','Tipo/capacidade compatíveis com os riscos e classe de incêndio']},
  {key:'signInspection',title:'5. Inspeção de Placas e Sinalização de Segurança',question:'Existem placas/sinalizações neste GHE?',label:'Tipos',legacy:'signs',
    items:['Proibição','Alerta','Obrigação/uso de EPI','Incêndio','Emergência/rota de fuga','Produtos químicos','Máquinas','Tráfego de veículos/pedestres','Sinalização de piso','Outros'],
    checks:['Sinalização visível, legível e em bom estado','Placas compatíveis com os perigos existentes','Rotas de fuga e saídas identificadas e desobstruídas','Equipamentos de emergência identificados','Sinalização de piso/áreas de circulação adequada']}
];
const legacyBootNames=new Map([['Bota PVC','Botina PVC'],['Bota de Couro','Botina de Couro']]);
function inspectionValues(e,section){
  const saved={...e[section.key]};
  if(section.key==='ppeInspection' && Array.isArray(saved.observed)){
    saved.observed=[...new Set(saved.observed.map(item=>legacyBootNames.get(item) ?? item))];
  }
  if(section.key==='ppeInspection' && saved.observed?.includes('Calçado'))saved.notes=[saved.notes||e.ppe,'Registro anterior: Calçado'].filter(Boolean).join('\n');
  if(saved.legacyReviewed)return saved;
  const previous=Object.entries(e.safetyItems?.[section.legacy]||{}).map(([item,status])=>[item,status].filter(Boolean).join(' — '));
  const notes=[saved.notes ?? (section.key==='ppeInspection'?e.ppe:''),e[section.legacy],...previous].filter(Boolean).join('\n');
  return {...saved,notes};
}
function ppeChoice(name,label,options,value){
  return `<div class="question-row" role="group" aria-label="${label}"><span>${label}</span><div class="answer-options">${options.map(v=>`<label><input type="radio" name="${name}" value="${v}" ${value===v?'checked':''}> ${v}</label>`).join('')}</div></div>`;
}
function renderEnvironmentChecklists(e){
  $('#inspectionSections').innerHTML=checklistSections.map(section=>{
    const {key,title,question,label,items,checks}=section;
    const p=inspectionValues(e,section), observed=p.observed||[];
    return `<section id="${key}" class="inspection-checklist"><h2>${title}</h2>
      ${ppeChoice(key+'Supply',question,supplyAnswers,p.supply==='N/A'?'Não se aplica':p.supply)}
      <fieldset><legend>${label}</legend><div class="answer-options">${items.map(v=>`<label><input type="checkbox" value="${v}" ${observed.includes(v)?'checked':''}> ${v}</label>`).join('')}</div>
      <label class="${observed.includes(items[items.length-1])?'':'hidden'}">Especifique<input data-other value="${esc(p.other)}"></label></fieldset>
      <h3>Verificação</h3>${checks.map((q,i)=>ppeChoice(key+'Check'+i,q,ppeAnswers,p.checks?.[q])).join('')}
      <label class="block-label">Observações<textarea data-dictation rows="2">${esc(p.notes)}</textarea></label></section>`;
  }).join('');
  for(const {key} of checklistSections){
    const section=document.getElementById(key);
    const boxes=section.querySelectorAll('[type=checkbox]');
    const other=boxes[boxes.length-1];
    other.onchange=()=>section.querySelector('[data-other]').closest('label').classList.toggle('hidden',!other.checked);
  }
}
function readInspections(){
  return Object.fromEntries(checklistSections.map(({key,items,checks})=>{
    const section=document.getElementById(key);
    const answer=name=>section.querySelector('[name="'+name+'"]:checked')?.value||'';
    const observed=Array.from(section.querySelectorAll('[type=checkbox]:checked'),input=>input.value);
    return [key,{supply:answer(key+'Supply'),observed,other:observed.includes(items[items.length-1])?section.querySelector('[data-other]').value:'',
      checks:Object.fromEntries(checks.map((q,i)=>[q,answer(key+'Check'+i)])),notes:section.querySelector('textarea').value,legacyReviewed:true}];
  }));
}
function inspectionReport(e,section){
  const p=inspectionValues(e,section), observed=p.observed||[];
  const mark=checked=>checked?'[X]':'[ ]';
  const supply=p.supply==='N/A'?'Não se aplica':p.supply;
  const equipment=section.items.map(item=>{
    const selected=observed.includes(item);
    const detail=item===section.items[section.items.length-1] && selected && p.other?' — '+esc(p.other):'';
    return `<span class="ppe-option">${mark(selected)} ${item}${detail}</span>`;
  }).join(' ');
  return `<h3 class="section-title">${section.title}</h3>
    <p><b>${section.question}</b> ${supplyAnswers.map(v=>`<span class="ppe-option">${mark(supply===v)} ${v}</span>`).join(' ')}</p>
    <p><b>${section.label}</b> ${equipment}</p>
    <table><thead><tr><th>Verificação</th>${ppeAnswers.map(v=>`<th class="ppe-answer">${v}</th>`).join('')}</tr></thead>
    <tbody>${section.checks.map(q=>`<tr><th scope="row">${q}</th>${ppeAnswers.map(v=>`<td class="ppe-answer">${mark(p.checks?.[q]===v)}</td>`).join('')}</tr>`).join('')}</tbody></table>
    <p class="ppe-notes"><b>Observações</b> ${esc(p.notes||'—')}</p>`;
}
function workerRowsFor(env){
 if(Array.isArray(env.workerRows))return env.workerRows.length?env.workerRows:[{}];
 // Os textos antigos podiam descrever a equipe inteira.
 return [{name:env.workers||'',description:env.activities||''}];
}
function readWorkerRows(){
 return $$('#workerRows .worker-row').map(row=>Object.fromEntries(
  Array.from(row.querySelectorAll('[data-worker]'),field=>[field.dataset.worker,field.value])
 ));
}
function renderWorkerRows(rows){
 $('#workerRows').innerHTML=rows.map((worker,i)=>`<div class="worker-row" role="group" aria-label="Colaborador ${i+1}">
  <label>Nome<textarea data-dictation rows="1" data-worker="name">${esc(worker.name)}</textarea></label>
  <label>Função<input data-dictation data-worker="role" value="${esc(worker.role)}"></label>
  <label>Descrição<textarea data-dictation rows="2" data-worker="description">${esc(worker.description)}</textarea></label>
  <button type="button" class="secondary" data-remove-worker="${i}" aria-label="Remover linha ${i+1}" ${rows.length===1?'disabled':''}>Remover linha</button>
 </div>`).join('');
}
$('#addWorker').onclick=()=>{
 renderWorkerRows([...readWorkerRows(),{}]);
 $('#workerRows .worker-row:last-child textarea').focus();
 autoSave();
};
$('#workerRows').onclick=event=>{
 const button=event.target.closest('[data-remove-worker]');
 if(!button)return;
 const rows=readWorkerRows();
 if(rows.length<=1)return;
 rows.splice(Number(button.dataset.removeWorker),1);
 renderWorkerRows(rows);
 autoSave();
};
const epiTraining='NR - 06 - Uso, guarda e conservação de EPI';
function formatTrainingLine(line){
 return line.trim()==='Uso, guarda e conservação de EPI — NR-06'?epiTraining:line;
}
const trainingCatalog=[
 'Operação de empilhadeira — NR-11',
 'Movimentação e transporte de materiais — NR-11',
 'Produtos químicos e FISPQ/FDS — NR-26',
 'Segurança na construção civil — NR-18',
 'Segurança em atividades com inflamáveis e combustíveis — NR-20',
 'Proteção respiratória — PPR / NR-06',
 'Direção defensiva — Conforme atividade e riscos',
 'Prevenção de acidentes e percepção de riscos — NR-01',
 'Segurança no trabalho em máquinas e equipamentos — NR-12',
 'Segurança em instalações e serviços em eletricidade — NR-10',
 'Trabalho em altura — NR-35',
 'Segurança e saúde nos trabalhos em espaços confinados — NR-33',
 'Comissão Interna de Prevenção de Acidentes (CIPA) — NR-05',
 epiTraining,
 'Ergonomia e levantamento manual de cargas — NR-17',
 'Proteção contra incêndios e brigada de emergência — NR-23',
 'Integração de SST / Ordem de Serviço — NR-01',
 'Uso, conservação e higienização de EPI — NR-06',
 'CIPA – Treinamento de prevenção de acidentes — NR-05',
 'Prevenção e combate a incêndio — NR-23',
 'Primeiros socorros — NR-07 / NR-01',
 'Ergonomia e postura no trabalho — NR-17',
 'Espaço confinado — NR-33',
 'Segurança em eletricidade – Básico — NR-10',
 'Segurança em eletricidade – SEP — NR-10',
 'Operação de máquinas e equipamentos — NR-12'
];
function trainingKey(text){
 return text.normalize('NFD').replace(/[\u0300-\u036f\s–—-]/g,'').toLowerCase().replace(/nr0+(?=\d)/g,'nr');
}
function renderTrainingChoices(){
 const field=$('#fTraining');
 const lines=field.value.split('\n');
 const selected=new Set(lines.map(trainingKey));
 const search=$('#trainingSearch');
 const typed=search.value.trim();
 const query=trainingKey(typed).replace(/^0+(?=\d+$)/,'');
 const results=$('#trainingResults'), list=$('#trainingSelected');
 results.replaceChildren();
 list.replaceChildren();
 function button(container,label,action){
  const control=document.createElement('button');
  control.type='button';
  control.className='secondary';
  control.textContent=label;
  control.onclick=()=>{action();renderTrainingChoices();autoSave()};
  container.append(control);
  return control;
 }
 if(query){
  const matches=trainingCatalog.filter(item=>trainingKey(item).includes(query));
  const choices=matches.length?matches:[typed];
  for(const item of choices){
   if(selected.has(trainingKey(item)))continue;
   button(results,'＋ '+(matches.length?'':'Adicionar · ')+item,()=>{
    field.value+=(field.value && !field.value.endsWith('\n')?'\n':'')+item;
    search.value='';
    search.focus();
   });
  }
  if(!results.childElementCount)results.textContent='Já lançado no GHE.';
 }
 lines.forEach((line,index)=>{
  if(!line.trim())return;
  const remove=button(list,line.trim()+' ×',()=>{
   lines.splice(index,1);
   field.value=lines.join('\n');
  });
  remove.setAttribute('aria-label','Remover '+line.trim());
 });
}
$('#trainingSearch').oninput=event=>{event.stopPropagation();renderTrainingChoices()};
$('#trainingSearch').onchange=event=>event.stopPropagation();
$('#trainingSearch').onkeydown=event=>{
 if(event.key!=='Enter' || event.isComposing)return;
 event.preventDefault();
 $('#trainingResults').querySelector('button')?.click();
};
$('#fTraining').oninput=renderTrainingChoices;
function workerReport(env){
 const trainingLines=String(env.training??'').split(/\r?\n/).map(formatTrainingLine).filter(line=>line.trim());
 const rows=workerRowsFor(env);
 return `<h3>Colaboradores</h3><table style="white-space:pre-wrap;overflow-wrap:anywhere"><thead><tr><th>Nome</th><th>Função</th><th>Descrição</th></tr></thead><tbody>${rows.map(row=>`<tr><td>${esc(row.name||'—')}</td><td>${esc(row.role||'—')}</td><td>${esc(row.description||'—')}</td></tr>`).join('')}</tbody></table><h3>Treinamentos Necessários</h3>${trainingLines.length?`<ul>${trainingLines.map(line=>`<li>${esc(line)}</li>`).join('')}</ul>`:'—'}`;
}
const fields=['company','date','companyContact','objective','count','training','riskNotes','actionPlan','suggestedPpe','evaluator','companySigner','conclusion'];
const ids=['fCompany','fDate','fCompanyContact','fObjective','fCount','fTraining','fRiskNotes','fActionPlan','fSuggestedPpe','fEvaluator','fCompanySigner','fConclusion'];
const envFields=['count','training','riskNotes','actionPlan','suggestedPpe'];
function loadEnvironment(){
 cancelDictation();
  current.environments ||= [{}];if(!current.environments.length)current.environments.push({id:createUUID()});current.environments.forEach((item,i)=>item.id ||= "legacy-"+i);const e=current.environments[envIndex];
  if(!current.envVersion && envIndex===0){
    for(const key of ['workers','activities','workerRows'])if(e[key]===undefined && current[key]!==undefined)e[key]=current[key];
    for(const key of [...envFields,'ppe','questionnaire','risks']) if(current[key]!==undefined)e[key]=current[key];
    if(current.photos?.length)e.photos=[...new Set([...(e.photos||[]),...current.photos])];
    current.envVersion=1;
  }
  for(const key of envFields) $('#'+ids[fields.indexOf(key)]).value=e[key]??'';
  const training=$('#fTraining');
  training.value=training.value.split('\n').map(formatTrainingLine).join('\n');
  $('#trainingSearch').value='';
  renderTrainingChoices();
  renderWorkerRows(workerRowsFor(e));
  renderEnvironmentChecklists(e);renderQuestionnaire(e.questionnaire);renderRiskGroups(e.risks);photos=e.photos||[];renderPhotoPreview();
  $('#envSelect').innerHTML=current.environments.map((item,i)=>`<option value="${i}">${esc(gheLabel(i,item.name))}</option>`).join('');
  $('#envSelect').value=envIndex;
  updateEnvironmentControls();
  $('#deleteEnvironment').disabled=current.environments.length<=1;
  $$('.environment').forEach((el,i)=>el.classList.toggle('hidden',i!==envIndex));
}
$('#envSelect').onchange=()=>{const next=Number($('#envSelect').value);autoSave();envIndex=next;loadEnvironment()};
function collect(){
 normalizeSavedRisks(current);current.environments.forEach(normalizeSavedRisks);
 const o={environments:readEnvironments(),signature:signatureData},e=o.environments[envIndex];
 ids.forEach((id,i)=>{(envFields.includes(fields[i])?e:o)[fields[i]]=id==='fDate'?(isoDate($('#fDate').value)||$('#fDate').value):$('#'+id).value});
 o.company=current.company||'';
 const heading=$$('.environment')[envIndex]?.querySelector('h3');
 if(heading)heading.textContent=gheLabel(envIndex,e.name);
 const option=document.getElementById("envSelect").options[envIndex];if(option)option.textContent=gheLabel(envIndex,e.name);Object.assign(e,{workerRows:readWorkerRows(),...readInspections(),questionnaire:{...e.questionnaire,...readQuestionnaire()},risks:readRisks(),photos});
 return o;
}
let editorBase, editorRefresh=false, deletedEditor;
function rememberEditor(){editorBase=cloneRecord({...current,...collect()});editorRefresh=false}
function refreshOpenEditor(){
 if(current && current.id===deletedEditor && !editorBusy()){
  clearTimeout(saveTimer);saveTimer=null;current=null;deletedEditor=null;
  showPage('inspections');toast('Esta inspeção foi excluída em outro dispositivo.');return;
 }
 if(!current || !editorRefresh || saveTimer)return;
 const row=state.inspections.find(x=>x.id===current.id);
 if(!row)return;
 const selected=current.environments[envIndex]?.id;
 if(editorBusy()){
  if(!drawing && !importingPhotos && $('#cameraModal').classList.contains('hidden')){
   const environment=row.environments?.find(e=>e.id===selected);
   if(environment && !sameValue(photos,environment.photos||[])){
    photos=[...(environment.photos||[])];current.environments[envIndex].photos=photos;
    renderPhotoPreview();
   }
   if(signatureData!==(row.signature||'')){signatureData=row.signature||'';drawSignature()}
  }
  return;
 }
 current=cloneRecord(row);
 envIndex=Math.max(0,(current.environments||[]).findIndex(e=>e.id===selected));
 signatureData=current.signature||'';
 fillForm(current);renderEnvironments();loadEnvironment();rememberEditor();
}
setInterval(refreshOpenEditor,500);
function autoSave(){clearTimeout(saveTimer);saveTimer=null;if(!current || current.id===deletedEditor)return;$('#saveState').textContent='• Salvando...';$('#saveState').classList.add('saving');Object.assign(current,collect(),{updated:new Date().toISOString()});let idx=state.inspections.findIndex(x=>x.id===current.id);const previous=state.inspections[idx];
const row=editorBase?.id===current.id && previous ? mergeInspection(editorBase,current,previous) : cloneRecord(current);
editorBase=cloneRecord(current);
if(idx<0)state.inspections.push(row);else state.inspections[idx]=row;mark('inspections',current);setTimeout(()=>{$('#saveState').textContent='• Salvo neste dispositivo';$('#saveState').classList.remove('saving')},250)}
let saveTimer;$('#inspectionForm').addEventListener('input',()=>{clearTimeout(saveTimer);saveTimer=setTimeout(autoSave,350)});$('#inspectionForm').addEventListener('change',()=>{clearTimeout(saveTimer);saveTimer=setTimeout(autoSave,200)});
function fillForm(x){ids.forEach((id,i)=>$('#'+id).value=(id==='fDate'?displayDate(x.date):id==='fEvaluator'?fullName(x.evaluator):x[fields[i]])??'');closeCompanyPicker();renderCompanies();renderPhotoPreview();drawSignature()}
function updateEnvironmentControls(){
 const environments=current.environments;
 $('#environmentPicker').classList.toggle('hidden',step<1 || step>4);
 const name=environments[envIndex].name;
 $('#managedEnvironment').textContent=gheLabel(envIndex,name);
}
function updateEditorStatus(){
  $('#editorStatus').textContent = 'Status: ' + (current?.status || 'Rascunho');
  $('#reopenInspection').classList.toggle('hidden', current?.status !== 'Finalizada');
}
$('#reopenInspection').onclick = () => {
  if (current?.status !== 'Finalizada') return;
  current.status = 'Em andamento';
  delete current.finished;
  $('#fConfirm').checked = false;
  autoSave();
  updateEditorStatus();
};
function showStep(){updateEditorStatus();cancelDictation();updateEnvironmentControls(); $$('.step').forEach((p,i)=>p.classList.toggle('hidden',i!==step));$$('#stepTabs button').forEach((b,i)=>b.classList.toggle('selected',i===step));$('#stepCount').textContent=`Etapa ${step+1} de 6`;$(`#prevStep`).disabled=step===0;$('#nextStep').classList.toggle('hidden',step===5);$('#finishInspection').classList.toggle('hidden',step!==5)}
$$('#stepTabs button').forEach(b=>b.onclick=()=>{autoSave();step=+b.dataset.step;showStep()});$('#prevStep').onclick=()=>{autoSave();step=Math.max(0,step-1);showStep()};$('#nextStep').onclick=()=>{autoSave();step=Math.min(5,step+1);showStep()};
$('#finishInspection').onclick=()=>{if(!isoDate($('#fDate').value)){step=0;showStep();$('#fDate').focus();toast('Informe uma data válida em dd/mm/aaaa');return}if(!$('#fConfirm').checked){toast('Confirme a revisão antes de finalizar');return}autoSave();current.status='Finalizada';current.finished=new Date().toISOString();autoSave();toast('Inspeção finalizada neste dispositivo');showPage('inspections')};
function encodePhoto(image,width,height){
 const scale=Math.min(1,1440/Math.max(width,height));
 const canvas=document.createElement('canvas');
 canvas.width=Math.max(1,Math.round(width*scale));canvas.height=Math.max(1,Math.round(height*scale));
 canvas.getContext('2d').drawImage(image,0,0,canvas.width,canvas.height);
 const data=canvas.toDataURL('image/jpeg',0.76);
 if(!data.startsWith('data:image/jpeg;'))throw Error('Imagem inválida');
 return data;
}
async function compressImage(file){
 const url=URL.createObjectURL(file);
 try{
  const img=await new Promise((resolve,reject)=>{
   const image=new Image();image.onload=()=>resolve(image);image.onerror=reject;image.src=url;
  });
  return encodePhoto(img,img.naturalWidth,img.naturalHeight);
 }finally{URL.revokeObjectURL(url)}
}
async function savePhoto(data, inspectionId, environmentId){
 if(window.indexedDB)await storePhoto(data);
 const inspection=current?.id===inspectionId?current:state.inspections.find(row=>row.id===inspectionId);
 const environment=inspection?.environments?.find(item=>item.id===environmentId);
 if(!environment)return false;
 const album=environment.photos ||= [];
 album.push(data);
 try{
  if(current===inspection){
   if(current.environments[envIndex]===environment)photos=album;
   autoSave();
  }else{inspection.updated=new Date().toISOString();mark('inspections',inspection)}
 }catch(error){album.pop();throw error}
 return true;
}
async function importPhotos(event){
 const input=event.target, files=Array.from(input.files);
 const inspectionId=current.id, environmentId=current.environments[envIndex].id;
 input.value='';
 importingPhotos++;
 try{for(const file of files){
  let data;
  try{data=await compressImage(file)}catch{toast('Não foi possível carregar '+file.name);continue}
  try{if(!await savePhoto(data,inspectionId,environmentId))break;
   if(current?.id===inspectionId)renderPhotoPreview();
  }catch{toast('Não foi possível salvar a foto. Verifique o espaço no dispositivo.');break}
 }}finally{importingPhotos--}
}
$('#fPhotos').onchange=importPhotos;
async function photoFile(img,environment,number){
 const response=await fetch(img.src);
 if(!response.ok)throw new Error();
 const blob=await response.blob();
 const ext=({'image/jpeg':'jpg','image/png':'png','image/webp':'webp','image/gif':'gif','image/avif':'avif'})[blob.type] || 'img';
 return {blob,name:'foto-ghe-'+environment+'-'+number+'.'+ext};
}
function downloadFile(doc,blob,name){
 const link=doc.createElement('a');
 link.href=URL.createObjectURL(blob);link.download=name;
 doc.body.append(link);link.click();link.remove();
 setTimeout(()=>URL.revokeObjectURL(link.href),60000);
}
// USTAR mantém os arquivos originais em um único download, inclusive offline.
function photoArchive(files){
 const parts=[];
 for(const {blob,name} of files){
  const header=new Uint8Array(512);
  const put=(offset,value)=>header.set(new TextEncoder().encode(value),offset);
  put(0,name);put(100,'0000644');put(108,'0000000');put(116,'0000000');
  put(124,blob.size.toString(8).padStart(11,'0'));put(136,'00000000000');
  put(148,'        ');put(156,'0');put(257,'ustar');put(263,'00');
  put(148,header.reduce((sum,byte)=>sum+byte,0).toString(8).padStart(6,'0')+'\0 ');
  parts.push(header,blob,new Uint8Array((512-blob.size%512)%512));
 }
 return new Blob([...parts,new Uint8Array(1024)],{type:'application/x-tar'});
}
function photoDownloadButton(img,environment,number,group){
 const doc=img.ownerDocument, button=doc.createElement('button');
 button.type='button';button.className='download-photo secondary';
 button.textContent=group?'Baixar Todas as Fotos (.tar)':'Baixar Foto';
 button.setAttribute('aria-label',button.textContent+' · GHE '+environment+(group?'':' · Foto '+number));
 button.onclick=async()=>{
  button.disabled=true;
  try{
   if(group){
    const files=await Promise.all(group.map((item,i)=>photoFile(item,environment,i+1)));
    downloadFile(doc,photoArchive(files),'fotos-ghe-'+environment+'.tar');
   }else{
    const file=await photoFile(img,environment,number);
    downloadFile(doc,file.blob,file.name);
   }
  }catch{toast('Não foi possível baixar as fotos')}
  finally{button.disabled=false}
 };
 return button;
}
function addBatchButton(container,environment){
 const images=Array.from(container.querySelectorAll('img'));
 if(images.length>1)container.append(photoDownloadButton(images[0],environment,0,images));
}
function renderPhotoPreview(){$('#photoPreview').innerHTML='';photos.forEach((src,i)=>{const wrap=document.createElement('div');wrap.className='photo-thumb';const img=document.createElement('img');img.alt='Foto '+(i+1);const del=document.createElement('button');del.type='button';del.className='remove-photo';del.textContent='×';del.title='Remover foto';del.onclick=()=>{photos.splice(i,1);renderPhotoPreview();autoSave()};wrap.append(img,del,photoDownloadButton(img,envIndex+1,i+1));$('#photoPreview').append(wrap);displayPhoto(img,src)});addBatchButton($('#photoPreview'),envIndex+1)}
function addPhotoPreview(){renderPhotoPreview()}
let cameraStream=null,cameraFacing='environment';
async function openCamera(){if(!navigator.mediaDevices?.getUserMedia){$('#cameraModal').classList.remove('hidden');$('#cameraMessage').textContent='Use a câmera do dispositivo ou escolha uma foto.';$('#captureFile').click();return}$('#cameraModal').classList.remove('hidden');$('#cameraMessage').textContent='Aguardando a câmera…';const request=++cameraRequest;try{const stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:cameraFacing},audio:false});if(request!==cameraRequest){stream.getTracks().forEach(track=>track.stop());return}cameraStream=stream;$('#cameraVideo').srcObject=cameraStream;$('#cameraMessage').textContent='Posicione a câmera e toque em Capturar.';$('#cameraModal').classList.remove('hidden')}catch(err){if(request!==cameraRequest)return;$('#cameraModal').classList.remove('hidden');$('#cameraMessage').textContent='Não foi possível acessar a câmera. Verifique a permissão do navegador e tente novamente.';toast('Permita o acesso à câmera no navegador')}}
let cameraRequest=0;
function closeCamera(){cameraRequest++;if(cameraStream){cameraStream.getTracks().forEach(t=>t.stop());cameraStream=null}$('#cameraVideo').srcObject=null;$('#cameraModal').classList.add('hidden')}
$('#openCamera').onclick=openCamera;$('#closeCamera').onclick=closeCamera;
$('#switchCamera').onclick=async()=>{cameraFacing=cameraFacing==='environment'?'user':'environment';if(cameraStream){cameraStream.getTracks().forEach(t=>t.stop());cameraStream=null}await openCamera()};
$('#captureFile').onchange=event=>{closeCamera();return importPhotos(event)};
$('#capturePhoto').onclick=async event=>{
 const video=$('#cameraVideo'),button=event.currentTarget;
 if(!video.videoWidth){toast('Aguarde a câmera iniciar');return}
 button.disabled=true;
 try{
  const data=encodePhoto(video,video.videoWidth,video.videoHeight);
  if(await savePhoto(data,current.id,current.environments[envIndex].id)){
   renderPhotoPreview();closeCamera();toast('Foto anexada à inspeção');
  }
 }catch{toast('Não foi possível salvar a foto. Verifique o espaço no dispositivo.')}
 finally{button.disabled=false}
};
const canvas=$('#signature'),ctx=canvas.getContext('2d');let drawing=false;
function point(e){let r=canvas.getBoundingClientRect();return {x:(e.clientX-r.left)*canvas.width/r.width,y:(e.clientY-r.top)*canvas.height/r.height}}
canvas.onpointerdown=e=>{drawing=true;canvas.setPointerCapture(e.pointerId);let p=point(e);ctx.beginPath();ctx.moveTo(p.x,p.y)};canvas.onpointermove=e=>{if(!drawing)return;let p=point(e);ctx.lineWidth=3;ctx.lineCap='round';ctx.strokeStyle='#153d32';ctx.lineTo(p.x,p.y);ctx.stroke()};canvas.onpointercancel=()=>{drawing=false;drawSignature()};canvas.onpointerup=()=>{drawing=false;signatureData=canvas.toDataURL();autoSave()};function drawSignature(){ctx.clearRect(0,0,canvas.width,canvas.height);if(signatureData){
 const src=signatureData,im=new Image();
 displayPhoto(im,src).then(()=>{if(!drawing && src===signatureData && im.naturalWidth)ctx.drawImage(im,0,0,canvas.width,canvas.height)});
}}
$('#clearSignature').onclick=()=>{ctx.clearRect(0,0,canvas.width,canvas.height);signatureData='';autoSave()};
function riskReport(risks){
 const groups=Object.entries(risks||{}).map(([group,entry])=>{
  const {items,exposures,note}=normalizedRiskEntry(entry,group);
  const rows=items.map(item=>`<div>${esc(item)} - ${esc(exposures[item] || 'Exposição não informada')}</div>`).join('');
  const notes=note?.trim()?`<strong>Observações do Risco</strong><div class="risk-note">${esc(note)}</div>`:'';
  return `<div class="report-risk-group"><strong>${esc(groupLabels[group] || group)}:</strong>${rows}${notes}</div>`;
 });
 return `<h3 class="section-title">${esc($('#riskSectionTitle').textContent)}</h3>${groups.join('')}`;
}
let reportRequest=0, reportUrl='', reportFile=null;
function resetReport(){
 ++reportRequest;
 $('#reportFrame').replaceChildren();
 $('#reportPrint').disabled=true;
 $('#reportShare').hidden=true;
 $('#reportOpen').hidden=true;
 $('#reportOpen').removeAttribute('href');
 if(reportUrl)URL.revokeObjectURL(reportUrl);
 reportUrl='';reportFile=null;
}
async function printReport(id){
 resetReport();
 const request=reportRequest, dialog=$('#reportPreview'), status=$('#reportStatus');
 if(!dialog.open)dialog.showModal();
 if(history.state?.reportId!==id)history.pushState({reportId:id},'');
 status.textContent='Carregando os detalhes da inspeção…';
 try{
  let x=visibleInspections().find(row=>row.id===id);
  if(!x)throw Error('Inspeção indisponível.');
  const ticket=state.tech?.token;
  if(!fieldSwitch.checked && navigator.onLine && ticket && cloud.publishableKey && !state.pending.inspections?.[id]){
   let row;
   try{row=await readDetail(id,ticket)}
   catch(error){
    if(error.code!=='PGRST202' || x.summaryOnly)throw Error('Falha ao carregar a inspeção. Verifique a conexão e tente novamente.');
    row=x;
   }
   if(request!==reportRequest || ticket!==state.tech?.token)return;
   x=state.pending.inspections?.[id]?visibleInspections().find(item=>item.id===id):row;
  }
  if(!x || x.summaryOnly)throw Error('Conecte-se para baixar os detalhes completos desta inspeção.');
  await prepareAlbums([x],true);
  if(request!==reportRequest)return;
  status.textContent='Carregando fotos e assinatura…';
  renderReport(x,request);
 }catch(error){if(request===reportRequest)status.textContent=error.message}
}
function renderReport(x,request){const media=[];const company=inspectionCompany(x)||{};const envs=(x.environments?.length?x.environments:[{}]).map((item,i)=>{
 const e=!x.envVersion && i===0?{...x,...item}:item;
 if(!x.envVersion && i===0 && x.photos?.length)e.photos=[...new Set([...(item.photos||[]),...x.photos])];
 const rows=[['Construção',e.construction],['Piso',e.floor],['Iluminação',e.light],['Ventilação',e.vent],['Ruído (dB)',e.noise],['Lux',e.lux],['Máquinas',e.machines],['Descrição do GHE',e.description],['Descrição das atividades do GHE',e.environmentActivities ?? e.activities],['Quantidade',e.count],['Observações',e.notes],['Observações dos riscos',e.riskNotes],['Plano de ação',e.actionPlan],['EPI sugerido',e.suggestedPpe]];
 return `<section><h2>${esc(gheLabel(i,e.name))}</h2><table>${rows.map(([k,v])=>`<tr><th>${k}</th><td>${esc(v||'—')}</td></tr>`).join('')}</table>${workerReport(e)}${checklistSections.map(section=>inspectionReport(e,section)).join('')}${riskReport(e.risks)}<h3>Questionário</h3><table>${visitQuestions.map(([j,q],index)=>`<tr><td>${index+1}. ${esc(q)}</td><td>${esc(e.questionnaire?.[j]||'—')}</td></tr>`).join('')}</table><div class="photos" data-environment="${i+1}">${(e.photos||[]).map((src,n)=>`<figure><img alt="Foto ${n+1}" data-media="${media.push(src)-1}"></figure>`).join('')}</div></section>`;
 }).join('');const reportHtml=`<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Relatório de visita - Conformare Check</title><style>@page{size:A4;margin:14mm}body{font:11px Arial,sans-serif;color:#222}h1{text-align:center;font-size:18px;margin:0 0 4px;color:#174536}h2,.section-title{color:#174536;font-weight:700;border-bottom:1px solid #9fb6ad;padding-bottom:4px}h2{font-size:17px;margin:22px 0 8px}h3{font-size:13px;margin:12px 0 5px}.section-title{font-size:15px;margin:18px 0 7px}p{margin:4px 0}table{width:100%;border-collapse:collapse;margin:5px 0 10px}td,th{border:1px solid #abb4b0;padding:5px;text-align:left;vertical-align:top}th{font-weight:700}.ppe-option{display:inline-block;max-width:100%;overflow-wrap:anywhere;margin-right:.5em}.ppe-answer{width:3em;text-align:center}.report-risk-group{line-height:1.35;overflow-wrap:anywhere}.report-risk-group + .report-risk-group{margin-top:1.35em}.report-risk-group strong{display:block;break-after:avoid}.risk-note,.ppe-notes{white-space:pre-wrap;overflow-wrap:anywhere}tr{break-inside:avoid}.answer{width:65px;text-align:center;font-weight:bold}.meta{display:grid;grid-template-columns:1fr 1fr;gap:4px;border:1px solid #777;padding:8px}.field{border-bottom:1px solid #bbb;padding:4px}.field b{display:inline-block;min-width:125px}.signature{margin-top:35px;text-align:right}.signline{display:inline-block;border-top:1px solid #333;padding:5px 30px}.pagebreak{page-break-before:always}.small{font-size:10px}body{background:#fff}.photos figure{max-width:520px;margin:10px auto;break-inside:avoid;page-break-inside:avoid}.photos img{display:block;width:100%;max-width:100%;height:auto;max-height:400px;object-fit:contain}@media print{.photos figure{margin:3mm auto}.photos img{max-height:145mm}}button{padding:8px 14px;background:#174536;color:#fff;border:0;border-radius:4px;margin:8px 0}@media print{button{display:none}h2,h3{break-after:avoid-page;page-break-after:avoid}}</style></head><body><img src="assets/logo-conformare-check.jpg" alt="Conformare Check" style="display:block;width:85px;max-width:40%;margin:0 auto 5px"><h1>Conformare Check — RELATÓRIO DE VISITA TÉCNICA</h1><p style="text-align:center">Inspecione. Identifique. Resolva. Evolua.</p><div class="meta"><div class="field"><b>DATA DA VISITA:</b> ${esc(displayDate(x.date)||'—')}</div><div class="field"><b>RESPONSÁVEL TÉCNICO:</b> ${esc(fullName(x.tech)||'—')}</div><div class="field"><b>EMPRESA:</b> ${esc(x.company||'—')}</div><div class="field"><b>CNPJ:</b> ${esc(company.cnpj||'—')}</div><div class="field"><b>CONTATO:</b> ${esc(x.companyContact||'—')}</div><div class="field" style="grid-column:span 2"><b>OBJETIVO / OBSERVAÇÕES:</b> ${esc(x.objective||'—')}</div></div>${envs}<h2>CONCLUSÃO</h2><p>${esc(x.conclusion||'—')}</p><div class="signature"><p>${esc(x.companySigner||'Responsável pela empresa')}</p>${x.signature?`<img width="250" alt="Assinatura" data-media="${media.push(x.signature)-1}"><br>`:''}<div class="signline">Assinatura do responsável</div></div></body></html>`;
 const dialog=$('#reportPreview'), frame=document.createElement('iframe');
 frame.title='Relatório da inspeção';
 $('#reportPrint').disabled=true;
 frame.onload=async()=>{
  if(!frame.isConnected)return;
  const doc=frame.contentDocument;
  const images=Array.from(doc.querySelectorAll('[data-media]'));
  const status=$('#reportStatus');
  let timedOut=false;
  const deadline=setTimeout(()=>{
   timedOut=true;
   if(frame.isConnected)status.textContent='O carregamento demorou demais. Verifique a conexão e reabra o relatório.';
  },90000);
  try{
  let next=0;
  async function loadNext(){
   while(next<images.length && frame.isConnected && !timedOut){
    const img=images[next++];
    if(img.isConnected)await displayPhoto(img,media[Number(img.dataset.media)]);
   }
  }
  await Promise.all(Array.from({length:Math.min(4,images.length)},loadNext));
  if(!frame.isConnected || timedOut)return;
  if(images.some(img=>!img.naturalWidth || img.style.display==='none'))throw Error('Não foi possível carregar todas as fotos ou a assinatura. Verifique a conexão e reabra o relatório.');
  await doc.images[0].decode();
  if(!frame.isConnected || timedOut)return;
  $('#reportPrint').disabled=false;
  status.textContent='Preparando o PDF…';
  const blob=await buildReportPdf(doc);
  if(request!==reportRequest || timedOut)return;
  reportUrl=URL.createObjectURL(blob);
  $('#reportOpen').href=reportUrl;
  $('#reportOpen').hidden=false;
  status.textContent='PDF pronto.';
  if(typeof File==='function' && navigator.share && navigator.canShare){
   reportFile=new File([blob],'Inspecao-'+x.id+'.pdf',{type:'application/pdf'});
   $('#reportShare').hidden=!navigator.canShare({files:[reportFile]});
  }
  frame.contentDocument.querySelectorAll('.photos').forEach(group=>{
   group.querySelectorAll('img').forEach((img,i)=>img.after(photoDownloadButton(img,group.dataset.environment,i+1)));
   addBatchButton(group,group.dataset.environment);
  });
  }catch(error){if(frame.isConnected && !timedOut)status.textContent=error.message?.startsWith('Não foi possível carregar')?error.message:'Falha ao preparar o PDF. Verifique a conexão e tente novamente.'}
  finally{clearTimeout(deadline)}
 };
 frame.srcdoc=reportHtml;
 $('#reportFrame').replaceChildren(frame);
}
function closeReport(){
 const dialog=$('#reportPreview');
 if(dialog.open)dialog.close();
 resetReport();
}
function returnFromReport(){
 closeReport();
 if(history.state?.reportId)history.back();
}
window.addEventListener('DOMContentLoaded',()=>{
 $('#reportBack').onclick=returnFromReport;
 $('#reportPreview').oncancel=event=>{event.preventDefault();returnFromReport()};
 $('#reportShare').onclick=async()=>{
  const request=reportRequest;
  try{await navigator.share({files:[reportFile]})}
  catch(error){if(request===reportRequest && error.name!=='AbortError')$('#reportStatus').textContent='Falha ao compartilhar. Use Abrir/Salvar PDF ou Imprimir.'}
 };
 $('#reportPrint').onclick=()=>$('#reportFrame iframe')?.contentWindow.print();
 if(history.state?.reportId)printReport(history.state.reportId);
});
window.addEventListener('popstate',()=>{
 if(history.state?.reportId)printReport(history.state.reportId);
 else closeReport();
});
window.printReport=printReport;
function esc(s){return String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))}
window.editInspection=editInspection;

function flushDraft(){
  if(current && saveTimer)autoSave();
}
document.addEventListener('visibilitychange',()=>{
  if(document.hidden)flushDraft();
  else synchronize();
});
window.addEventListener('pagehide',flushDraft);
let updatePending=false, updateTimer, lastInput=0, importingPhotos=0;
document.addEventListener('input',()=>{lastInput=Date.now()},true);
function editorBusy(){
 return drawing || importingPhotos || dictationField || !$('#cameraModal').classList.contains('hidden') ||
  document.activeElement?.matches('input,textarea,select,[contenteditable="true"]') || Date.now()-lastInput<1800;
}
function tryApplyUpdate(){
 if(!updatePending)return;
 clearTimeout(updateTimer);
 updateTimer=setTimeout(tryApplyUpdate,1000);
 flushDraft();
 if(!storageReady || document.hidden || editorBusy() || activeSync || sendingInspection ||
    document.querySelector('dialog[open]') || $('#capturePhoto').disabled ||
    (!$('#companies').classList.contains('hidden') && ['companyName','companyCnpj','companyAddress'].some(id=>document.getElementById(id)?.value)) ||
    (!$('#login').classList.contains('hidden') && $('#techPin').value))return;
 persist();
 if(current)sessionStorage.setItem('conformare.resume',JSON.stringify({id:current.id,step,envIndex}));
 updatePending=false;location.reload();
}
function restoreEditor(){
 const resume=sessionStorage.getItem('conformare.resume');
 if(!resume)return;
 sessionStorage.removeItem('conformare.resume');
 const saved=JSON.parse(resume);
 if(!visibleInspections().some(row=>row.id===saved.id))return;
 editInspection(saved.id);envIndex=Math.min(saved.envIndex,current.environments.length-1);
 step=saved.step;loadEnvironment();showStep();rememberEditor();
}
if('serviceWorker' in navigator){
  let controller=navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange',()=>{
    const previous=controller;
    controller=navigator.serviceWorker.controller;
    if(!previous || !controller || previous===controller)return;
    updatePending=true;
    tryApplyUpdate();
  });
  navigator.serviceWorker.register('./sw.js',{updateViaCache:'none'})
    .then(registration=>{
      const checkUpdate=()=>{
        if(navigator.onLine && !document.hidden)registration.update().catch(()=>console.warn('Verificação de atualização indisponível.'));
      };
      document.addEventListener('visibilitychange',checkUpdate);
      window.addEventListener('online',checkUpdate);
      window.addEventListener('focus',checkUpdate);
      setInterval(checkUpdate,15*60*1000);
      checkUpdate();
      return navigator.serviceWorker.ready;
    })
    .then(()=>{document.querySelector('#offlineReady').textContent='Aplicativo disponível offline neste navegador.'})
    .catch(()=>{document.querySelector('#offlineReady').textContent='Não foi possível preparar o acesso offline. Reabra o site com internet.'});
}
$('#loginForm').inert=true;
start().then(()=>{restoreEditor();$('#loginForm').inert=false}).catch(()=>toast('Falha ao abrir as fotos locais. Reabra o aplicativo.'));



