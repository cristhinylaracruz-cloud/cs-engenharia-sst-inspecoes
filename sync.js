function createUUID(){
  if(typeof crypto.randomUUID==='function')return crypto.randomUUID();
  const bytes=crypto.getRandomValues(new Uint8Array(16));
  bytes[6]=(bytes[6]&15)|64;
  bytes[8]=(bytes[8]&63)|128;
  const hex=Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
  return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-');
}
function cloneRecord(record){
  return record && JSON.parse(JSON.stringify(record));
}
const accountNames = new Map([['gabriel','Gabriel Brum'],['marcia','Marcia Daniela'],['jhon','Jhon Andriw']]);
function accountId(input){
  const value=String(input ?? '').trim().toLowerCase().replace(/\s+/g,' ');
  if(value==='jhon andrwill')return 'jhon'; // Nome usado em registros anteriores.
  for(const [id,name] of accountNames)if(value===id || value===name.toLowerCase())return id;
  return '';
}
function savedKey(id){
  if(Object.prototype.hasOwnProperty.call(state.verifiers || {},id))return id;
  return Object.keys(state.verifiers || {}).find(key=>accountId(key)===id);
}
function saveCredential(id,digest,role,validated){
  (state.verifiers ||= {})[id]=digest;
  (state.roles ||= {})[id]=role;
  (state.validated ||= {})[id]=validated;
  for(const map of [state.verifiers,state.roles,state.validated]){
    for(const key of Object.keys(map))if(key!==id && accountId(key)===id)delete map[key];
  }
}
const cloud = { ...window.CS_SUPABASE };
if (cloud.publishableKey?.startsWith('[')) cloud.publishableKey = '';
let activeSync, syncAgain = false, syncTimer, sendingInspection;
const failedUploads=new Set();
const fieldSwitch = document.querySelector('#fieldMode');
fieldSwitch.checked = localStorage.getItem('conformare.fieldMode') === 'true';
fieldSwitch.onchange = () => {
  localStorage.setItem('conformare.fieldMode', String(fieldSwitch.checked));
  clearTimeout(syncTimer);
  statusText('Aguardando sincronização');
  synchronize();
};
function statusText(message) {
  const badge = document.querySelector('#connection');
  document.querySelector('#connectionText').textContent = fieldSwitch.checked ? 'Modo Campo · Offline' : message;
  badge.classList.toggle('synced', !fieldSwitch.checked && message.startsWith('Sincronizado ·'));
}
statusText('Aguardando sincronização');
async function rpc(name, body, retryRead=true) {
  if (fieldSwitch.checked) throw new TypeError('Modo Campo ativo.');
  const controller=new AbortController();
  const read=name==='read' || name==='read_page' || name==='read_inspection';
  const timer=setTimeout(()=>controller.abort(),read || name==='save'?120000:20000);
  try {
    const response = await fetch(cloud.url + '/rest/v1/rpc/cs_' + name, {
      method:'POST', cache:'no-store', headers:{apikey:cloud.publishableKey,'Content-Type':'application/json'},
      body:JSON.stringify(body), signal:controller.signal
    }).catch(error=>{
      if(controller.signal.aborted)throw error;
      throw new TypeError('Sem resposta HTTP (cs_'+name+'). Verifique a rede ou as permissões de origem.');
    });
    if (!response.ok) {
      const problem=await response.json().catch(()=>({}));
      const code=typeof problem?.code==='string' && /^[A-Z0-9_]{2,32}$/i.test(problem.code)?problem.code:'';
      const detail='cs_'+name+' · HTTP '+response.status+(code?' · '+code:'');
      if(read && retryRead && [502,503,504].includes(response.status) &&
         !fieldSwitch.checked && navigator.onLine && state.tech?.token===body.ticket){
        await new Promise(resolve=>setTimeout(resolve,1000));
        if(!fieldSwitch.checked && navigator.onLine && state.tech?.token===body.ticket)return rpc(name,body,false);
      }
      let reason='Falha na solicitação';
      if(code==='42501' && problem.message==='CS_SESSION_INVALID' &&
         body.ticket && state.tech?.token===body.ticket){
        state.tech.token=null;
        persist();
        reason='Sessão expirada ou inválida. Entre novamente';
        toast(reason);
      }
      else if(code==='57014')reason='Tempo limite no banco';
      else if(code==='PGRST003')reason='Tempo limite ao obter conexão com o banco';
      else if(response.status===401 || response.status===403)reason='Acesso recusado. Confira a sessão';
      else if(response.status===429)reason='Limite de solicitações';
      else if([502,503,504].includes(response.status))reason='Falha temporária na API';
      else if(response.status>=500)reason='Erro ao executar a operação no Supabase';
      const Failure=response.status>=500?TypeError:Error;
      const error=new Failure(reason+' ('+detail+')');
      error.code=code;throw error;
    }
    return await response.json();
  } catch(error) {
    if(controller.signal.aborted)throw new TypeError('Tempo limite no dispositivo (cs_'+name+')');
    throw error;
  } finally { clearTimeout(timer); }
}
async function verifier(name, password) {
  const bytes = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', bytes.encode(password), 'PBKDF2', false, ['deriveBits']);
  const salt = state.salt ||= createUUID();
  const hash = await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',salt:bytes.encode(salt + name),iterations:120000},key,256);
  return Array.from(new Uint8Array(hash), n=>n.toString(16).padStart(2,'0')).join('');
}
async function login(event) {
  event.preventDefault();
  const name = accountId($('#techName').value), password = $('#techPin').value;
  try {
    if(!name)throw new Error('Selecione um usuário da equipe ou digite seu login.');
    const key=savedKey(name);
    const digest = await verifier(name,password);
    let token = null, role = state.roles?.[key] || (name==='gabriel'?'master':'tech');
    if (cloud.publishableKey && navigator.onLine && !fieldSwitch.checked) {
      try {
        const session = await rpc('login',{username:name,pass:password});
        if (!session || typeof session.token !== 'string' || !['tech','master'].includes(session.role)) throw new Error('Credenciais recusadas.');
        token=session.token; role=session.role;
      }
      catch(error) { if (!(error instanceof TypeError || error.name === 'AbortError')) throw error; }

    }
    if(!token){
      const matches=key && state.verifiers[key]===(key===name?digest:await verifier(key,password));
      const localSetup=!cloud.publishableKey && !key && password==='1234';
      if(!(matches && (!cloud.publishableKey || state.validated?.[key])) && !localSetup)
        throw new Error('Senha incorreta ou primeiro acesso requer conexão.');
    }
    if(!token && state.tech?.name===name)token=state.tech.token;
    saveCredential(name,digest,role,Boolean(token || state.validated?.[key]));
    state.tech = {name,role,token};
    persist(); $('#techPin').value=''; $('#login').classList.add('hidden'); $('#app').classList.remove('hidden'); setTech(); synchronize();
  } catch(error) { toast(error.message); }
}
function mark(table, row) {
  (state.pending[table] ||= {})[row.id] = createUUID();
  persist(); clearTimeout(syncTimer);
  if (!fieldSwitch.checked) syncTimer=setTimeout(synchronize,900);
}
function visibleInspections() {
  return state.inspections.filter(row=>state.tech?.role==='master' || String(row.tech).toLowerCase()===state.tech?.name.toLowerCase());
}
const serverRows=new Map();
function sameValue(a,b){
 return a===b || (a && b && typeof a==='object' && typeof b==='object' && JSON.stringify(a)===JSON.stringify(b));
}
// Keep local edits and take server changes to fields the editor left untouched.
function mergeInspection(base,local,remote,key){
 if(sameValue(local,base))return remote;
 if(sameValue(remote,base) || sameValue(local,remote))return local;
 if(Array.isArray(local) && Array.isArray(remote)){
  const before=Array.isArray(base)?base:[];
  if(key==='environments'){
   const byId=list=>new Map(list.map((v,i)=>[v.id||'legacy-'+i,v]));
   const old=byId(before),edited=byId(local),incoming=byId(remote);
   return [...new Set([...incoming.keys(),...edited.keys()])]
    .filter(id=>!old.has(id) || (edited.has(id) && incoming.has(id)))
    .map(id=>mergeInspection(old.get(id),edited.get(id),incoming.get(id)));
  }
  if(key==='photos')return [...new Set([...remote.filter(v=>!before.includes(v)||local.includes(v)),...local.filter(v=>!before.includes(v))])];
 }
 if(local && remote && !Array.isArray(local) && !Array.isArray(remote) && typeof local==='object' && typeof remote==='object'){
  const result={};
  for(const field of new Set([...Object.keys(local),...Object.keys(remote)])){
   const value=mergeInspection(base?.[field],local[field],remote[field],field);
   if(value!==undefined)result[field]=value;
  }
  return result;
 }
 return local;
}
let syncAfter=0, timeoutDelay=1000;
async function readDetail(id,ticket){
  const row=await rpc('read_inspection',{ticket,inspection_id:id});
  if(row && window.indexedDB)await prepareAlbums([row]);
  return row;
}
async function readIndex(ticket){
  let after=null, size=64, data;
  const cached=new Map(state.inspections.map(row=>[row.id,row]));
  do{
    let page;
    try{page=await rpc('read_page',{ticket,after_id:after,page_size:size})}
    catch(error){
      if(!after && error.code==='PGRST202'){
        const legacy=await rpc('read',{ticket});
        if(window.indexedDB)await prepareAlbums(legacy.inspections);
        return legacy;
      }
      if(error.code!=='57014' || size<=8)throw error;
      await new Promise(resolve=>setTimeout(resolve,64000/size));
      size/=2;continue;
    }
    if(fieldSwitch.checked || state.tech?.token!==ticket)throw Error('Sessão de leitura alterada.');
    data ||= {...page,inspections:[]};
    for(const summary of page.inspections){
      const local=cached.get(summary.id);
      const inUse=current?.id===summary.id || history.state?.reportId===summary.id || state.pending.inspections?.[summary.id];
      if(inUse && (local?.updated_at!==summary.updated_at || state.pending.inspections?.[summary.id])){
        const full=await readDetail(summary.id,ticket);
        if(full)data.inspections.push(full);
      }else{
        data.inspections.push({...summary,summaryOnly:true});
      }
    }
    if(!after && page.inspections.length===size){
      const known=new Set(state.inspections.map(row=>row.id));
      for(const row of data.inspections){
        if(!known.has(row.id) && !state.pending.deletions?.[row.id])state.inspections.push(row);
      }
      renderDashboard();renderInspections();
    }
    if(page.inspections.length<size)break;
    const cursor=page.inspections[page.inspections.length-1].id;
    if(cursor===after)throw Error('Página de inspeções repetida.');
    after=cursor;
  }while(true);
  return data;
}
function synchronize() {
  try{maintainRealtime()}catch{console.warn('Canal Realtime indisponível. Sincronização por HTTP ativa.')}
  if(Date.now()<syncAfter)return Promise.resolve(false);
  if(activeSync){syncAgain=true;return activeSync}
  activeSync=runSync().finally(()=>{
    activeSync=null;
    if(syncAgain){syncAgain=false;clearTimeout(syncTimer);syncTimer=setTimeout(synchronize,0)}
  });
  return activeSync;
}
async function runSync() {

  if (!storageReady || !state.tech) return;
  if (fieldSwitch.checked) { statusText('Modo Campo · Offline'); return; }
  if (!cloud.publishableKey || !navigator.onLine || !state.tech.token) {
    statusText(!cloud.publishableKey?'Modo local · chave pendente':!navigator.onLine?'Offline · dados locais':'Entre novamente para sincronizar'); return;
  }
  let uploadError;
  try {
    statusText('Sincronizando…');
    const sentDeletes=[];
    for(const [id,entry] of Object.entries(state.pending.deletions || {})){
      const actor=typeof entry==='string'?entry:entry.actor;
      if(accountId(actor)!==accountId(state.tech.name) && state.tech.role!=='master')continue;
      const args={ticket:state.tech.token,inspection_id:id,inspection_owner:entry.owner || actor};
      if(await rpc('delete_inspection',args)!==true)throw new Error('Exclusão sem confirmação do servidor.');
      notifyDevices();sentDeletes.push(id);
    }
    const data=await readIndex(state.tech.token);
    if(!Array.isArray(data.deleted_inspections))throw new Error('Atualize o SQL de sincronização no Supabase.');
    const deleted=new Set(data.deleted_inspections);
    const remoteIds=new Set(data.inspections.map(row=>row.id));
    for(const row of visibleInspections()){
      if(!remoteIds.has(row.id) && !state.pending.inspections?.[row.id])deleted.add(row.id);
    }
    const reportId=document.querySelector('#reportPreview').open && history.state?.reportId;
    const previousReport=reportId && state.inspections.find(row=>row.id===reportId);
    for(const c of data.company_history || [])rememberCompany(c);
    const removedCompanies=new Set(data.deleted_companies || []);
    for(const id of removedCompanies){
      if(state.pending.companyDeletes)delete state.pending.companyDeletes[id];
      if(state.pending.companies)delete state.pending.companies[id];
    }
    for(const id of sentDeletes){
      if(!deleted.has(id))throw new Error('Exclusão pendente de confirmação na leitura.');
      delete state.pending.deletions[id];
    }
    for (const table of ['companies','inspections']) {
      const merged=new Map(state[table].map(row=>[row.id,row]));
      for (const row of data[table]) {
        if(table==='companies' && state.pending.companyDeletes?.[row.id])continue;
        if(table==='inspections' && Object.prototype.hasOwnProperty.call(state.pending.deletions || {},row.id))continue;
        if(table==='inspections' && current?.id===row.id && saveTimer){
          autoSave();merged.set(row.id,state.inspections.find(item=>item.id===row.id));
        }
        const previous=merged.get(row.id);
        if(table==='inspections' && row.summaryOnly){
          if(!state.pending.inspections?.[row.id]){
            // Keep the revision of the full offline copy until its detail is fetched.
            merged.set(row.id,previous && !previous.summaryOnly ?
              {...previous,...row,summaryOnly:undefined,updated_at:previous.updated_at} : row);
          }
          continue;
        }
        if(table==='inspections' && state.pending.inspections?.[row.id]){
          const base=serverRows.get(row.id);
          const local=base && previous?mergeInspection(base,previous,row):previous;
          if(local)merged.set(row.id,local);
          if(local && row.deletedEnvironmentIds?.length){
            const deletedIds=new Set([...row.deletedEnvironmentIds,...(local.deletedEnvironmentIds||[])]);
            const remaining=(local.environments||[]).filter((env,i)=>!deletedIds.has(env.id || 'legacy-'+i));
            if(!remaining.length)throw new Error('Exclusões simultâneas deixariam a inspeção sem GHEs. Rascunho preservado.');
            local.deletedEnvironmentIds=[...deletedIds];
            local.environments=remaining;
          }
        }
        if(!state.pending[table]?.[row.id])merged.set(row.id,row);
        if(table==='inspections'){
          serverRows.set(row.id,row);
          if(current?.id===row.id && !sameValue(previous,merged.get(row.id)))editorRefresh=true;
        }
      }
      if(table==='inspections')for(const id of deleted){
        merged.delete(id);serverRows.delete(id);
        if(state.pending.inspections)delete state.pending.inspections[id];
        if(current?.id===id){
          deletedEditor=id;clearTimeout(saveTimer);saveTimer=null;
        }
      }
      if(table==='companies')for(const id of removedCompanies)merged.delete(id);
      state[table]=Array.from(merged.values());
    }
    if(reportId && history.state?.reportId===reportId){
      if(deleted.has(reportId))returnFromReport();
      else if(!sameValue(previousReport,state.inspections.find(row=>row.id===reportId)))printReport(reportId);
    }
    cacheInspectionMedia(visibleInspections());refreshOpenEditor();persist(); renderDashboard(); renderCompanies(); renderInspections();

    for (const table of ['companies','inspections']) {
      for (const [id,version] of Object.entries(state.pending[table] || {})) {
        const row=state[table].find(item=>item.id===id);
        if (!row || (table==='inspections' && !visibleInspections().includes(row))) continue;
        let saved;
        if(table==='inspections'){sendingInspection=id;renderDashboard();renderInspections()}
        try {
          if(table==='inspections')await prepareAlbums([row]);
          if(table==='inspections' && [row,...(row.environments||[])].some(env=>env.photos?.some(src=>!portablePhoto(src)))){
            throw Error('Foto sem dados transferíveis. Reanexe no aparelho de origem.');
          }
          saved=await rpc('save',{ticket:state.tech.token,kind:table,record_data:row});
          if(saved===true){notifyDevices();if(table==='inspections')serverRows.set(id,cloneRecord(row))}
          if(table==='inspections' && saved!==true)throw new Error('Envio sem confirmação.');
        } catch(error) {
          if(table!=='inspections')throw error;
          failedUploads.add(id);uploadError=error;continue;
        } finally {sendingInspection=null}
        if(table==='inspections')failedUploads.delete(id);
        if(saved===false && table==='companies')syncAgain=true;
        if (state.pending[table][id]===version) delete state.pending[table][id];
        persist();
      }
    }
    for(const [id,snapshot] of Object.entries(state.pending.companyDeletes || {})){
      if(!Array.isArray(data.deleted_companies))throw new Error('Atualize o SQL do Supabase para sincronizar a exclusão de empresas.');
      if(await rpc('delete_company',{ticket:state.tech.token,company_id:id,snapshot})!==true)throw new Error('Exclusão da empresa pendente.');
      notifyDevices();syncAgain=true;
    }
    if(uploadError)throw uploadError;
    timeoutDelay=1000;
    statusText('Sincronizado · '+new Date().toLocaleTimeString('pt-BR',{hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}));
    return true;
  } catch(error) {
    if(error.code==='57014'){
      timeoutDelay=Math.min(120000,timeoutDelay*2);
      syncAfter=Date.now()+timeoutDelay;syncAgain=false;
      clearTimeout(syncTimer);syncTimer=setTimeout(synchronize,timeoutDelay+1);
    }
    for(const row of visibleInspections())if(state.pending.inspections?.[row.id])failedUploads.add(row.id);
    statusText('Sincronização pendente · '+error.message);
    return false;
  } finally {renderDashboard();renderInspections()}
}
window.addEventListener('online',synchronize);
window.addEventListener('offline',()=>{maintainRealtime();statusText('Offline · dados locais')});
setInterval(()=>{if(!document.hidden && !fieldSwitch.checked)synchronize()},30000);

