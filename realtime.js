const realtimeTopic='realtime:conformare-changes';
let channel, joined=false, sequence=0, retryDelay=1000, retryAt=0, eventTimer;
function realtimeEnabled(){
 return Boolean(state.tech?.token && cloud.publishableKey && navigator.onLine && !fieldSwitch.checked);
}
function maintainRealtime(){
 if(!realtimeEnabled()){channel?.close();return}
 if(channel || Date.now()<retryAt)return;
 const url=new URL('/realtime/v1/websocket',cloud.url);
 url.protocol='wss:';url.searchParams.set('apikey',cloud.publishableKey);url.searchParams.set('vsn','1.0.0');
 const socket=new WebSocket(url);
 channel=socket;
 let awaitingHeartbeat=false;
 function send(topic,event,payload){socket.send(JSON.stringify({topic,event,payload,ref:String(++sequence)}));return String(sequence)}
 let joinRef,heartbeatRef;
 const heartbeat=setInterval(()=>{
  if(!joined || awaitingHeartbeat){socket.close();return}
  heartbeatRef=send('phoenix','heartbeat',{});awaitingHeartbeat=true;
 },25000);
 socket.onopen=()=>{joinRef=send(realtimeTopic,'phx_join',{config:{broadcast:{self:false,ack:false},presence:{enabled:false},postgres_changes:[],private:false}})};
 socket.onmessage=({data})=>{
  let message;try{message=JSON.parse(data)}catch{return}
  if(message.event==='phx_reply' && message.ref===heartbeatRef)awaitingHeartbeat=false;
  if(message.ref===joinRef && message.event==='phx_reply'){
   if(message.payload.status!=='ok'){console.warn('Supabase Realtime: inscrição no canal recusada.');socket.close();return}
   joined=true;retryDelay=1000;synchronize();
  }
  if(message.event==='phx_error' || message.event==='phx_close')socket.close();
  if(message.topic===realtimeTopic && message.event==='broadcast' && message.payload?.event==='changed' && !eventTimer){
   eventTimer=setTimeout(()=>{eventTimer=null;if(realtimeEnabled())synchronize()},180);
  }
 };
 socket.onclose=event=>{
  if(realtimeEnabled())console.warn('Supabase Realtime: canal fechado (WebSocket '+event.code+').');
  clearInterval(heartbeat);channel=null;joined=false;
  retryAt=Date.now()+retryDelay;retryDelay=Math.min(30000,retryDelay*2);
  setTimeout(maintainRealtime,retryAt-Date.now()+10);
 };
}
function notifyDevices(){
 if(!joined || channel?.readyState!==WebSocket.OPEN)return;
 try{
  channel.send(JSON.stringify({topic:realtimeTopic,event:'broadcast',payload:{type:'broadcast',event:'changed',payload:{}},ref:String(++sequence)}));
 }catch{console.warn('Supabase Realtime: aviso não enviado após gravação confirmada.')}
}
