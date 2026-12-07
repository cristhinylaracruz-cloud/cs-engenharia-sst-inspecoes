const accounts = {Gabriel:'master', Marcia:'tech', Jhon:'tech'};
const cloud = { ...window.CS_SUPABASE };
if (cloud.publishableKey?.startsWith('[')) cloud.publishableKey = '';
let syncing = false, syncTimer;
function statusText(message) { $('#connection').textContent = message; }
async function rpc(name, body) {
  const response = await fetch(cloud.url + '/rest/v1/rpc/cs_' + name, {
    method:'POST', headers:{apikey:cloud.publishableKey,'Content-Type':'application/json'},
    body:JSON.stringify(body), signal:AbortSignal.timeout(20000)
  });
  if (response.status >= 500) throw new TypeError('Servidor indisponível.');
  if (!response.ok) throw new Error(response.status === 401 || response.status === 403 ? 'Acesso recusado. Entre novamente.' : 'Confira a configuração do Supabase.');
  return response.json();
}
async function verifier(name, password) {
  const bytes = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', bytes.encode(password), 'PBKDF2', false, ['deriveBits']);
  const salt = state.salt ||= crypto.randomUUID();
  const hash = await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',salt:bytes.encode(salt + name),iterations:120000},key,256);
  return Array.from(new Uint8Array(hash), n=>n.toString(16).padStart(2,'0')).join('');
}
async function login(event) {
  event.preventDefault();
  const name = $('#techName').value, password = $('#techPin').value;
  try {
    const digest = await verifier(name,password);
    let token = null, role = state.roles?.[name] || accounts[name];
    if (cloud.publishableKey && navigator.onLine) {
      try {
        const session = await rpc('login',{username:name,pass:password});
        if (!session || typeof session.token !== 'string' || !['tech','master'].includes(session.role)) throw new Error('Credenciais recusadas.');
        token=session.token; role=session.role; (state.roles ||= {})[name]=role;
      }
      catch(error) { if (!(error instanceof TypeError || error.name === 'TimeoutError')) throw error; }

    }
    if (!token && !((state.verifiers?.[name] === digest && (!cloud.publishableKey || state.validated?.[name])) || (!cloud.publishableKey && !state.verifiers?.[name] && password === '1234'))) throw new Error('Senha incorreta ou primeiro acesso requer conexão.');
    if(token)(state.validated ||= {})[name]=true;
    (state.verifiers ||= {})[name] = digest;
    state.tech = {name,role,token};
    persist(); $('#techPin').value=''; $('#login').classList.add('hidden'); $('#app').classList.remove('hidden'); setTech(); synchronize();
  } catch(error) { toast(error.message); }
}
function mark(table, row) {
  (state.pending[table] ||= {})[row.id] = crypto.randomUUID();
  persist(); clearTimeout(syncTimer); syncTimer=setTimeout(synchronize,900);
}
function visibleInspections() {
  return state.inspections.filter(row=>state.tech?.role==='master' || String(row.tech).toLowerCase()===state.tech?.name.toLowerCase());
}
async function synchronize() {
  if (!state.tech || syncing) return;
  if (!cloud.publishableKey || !navigator.onLine || !state.tech.token) {
    statusText(!cloud.publishableKey?'Modo local · chave pendente':!navigator.onLine?'Offline · dados locais':'Entre novamente para sincronizar'); return;
  }
  syncing=true;
  try {
    statusText('Sincronizando…');
    for (const table of ['companies','inspections']) {
      for (const [id,version] of Object.entries(state.pending[table] || {})) {
        const row=state[table].find(item=>item.id===id);
        if (!row || (table==='inspections' && !visibleInspections().includes(row))) continue;
        await rpc('save',{ticket:state.tech.token,kind:table,record_data:row});
        if (state.pending[table][id]===version) delete state.pending[table][id];
        persist();
      }
    }
    let deleteError;
    for(const [id,actor] of Object.entries(state.pending.deletions || {})){
      if(actor!==state.tech.name && state.tech.role!=='master')continue;
      try{
        await rpc('delete_inspection',{ticket:state.tech.token,inspection_id:id});
        delete state.pending.deletions[id];
        persist();
      }catch(error){deleteError=error;break}
    }
    const data=await rpc('read',{ticket:state.tech.token});
    for (const table of ['companies','inspections']) {
      const merged=new Map(state[table].map(row=>[row.id,row]));
      for (const row of data[table]) {
        if(table==='inspections' && Object.hasOwn(state.pending.deletions || {},row.id))continue;
        if(!state.pending[table]?.[row.id])merged.set(row.id,row);
      }
      if(table==='inspections')for(const id of data.deleted_inspections || []){
        merged.delete(id);
        if(state.pending.inspections)delete state.pending.inspections[id];
        if(current?.id===id){
          clearTimeout(saveTimer);saveTimer=null;current=null;
          showPage('inspections');toast('Esta inspeção foi excluída.');
        }
      }
      state[table]=Array.from(merged.values());
    }
    persist(); renderDashboard(); renderCompanies(); renderInspections();
    if(deleteError)throw deleteError;
    statusText('Sincronizado · '+new Date().toLocaleTimeString('pt-BR'));
  } catch(error) { statusText('Sincronização pendente · '+error.message); }
  finally { syncing=false; }
}
async function changePassword() {
  const pass=$('#newPin').value;
  if(pass.length<4) return toast('Use pelo menos quatro caracteres.');
  try {
    if(cloud.publishableKey) {
      if(!state.tech.token) throw new Error('Entre online para alterar a senha.');
      await rpc('password',{ticket:state.tech.token,pass});
    }
    state.verifiers[state.tech.name]=await verifier(state.tech.name,pass);
    persist(); $('#newPin').value=''; toast('Senha alterada');
  } catch(error) {toast(error.message);}
}
window.addEventListener('online',synchronize);
window.addEventListener('offline',()=>statusText('Offline · dados locais'));
setInterval(()=>{if(!document.hidden)synchronize()},30000);

