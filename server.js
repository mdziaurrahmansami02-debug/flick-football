const http=require('http'),fs=require('fs'),path=require('path'),{WebSocketServer}=require('ws'),{FB}=require('./public/shared.js');
const PW=process.env.HOST_PASSWORD||'changeme',PORT=process.env.PORT||3000;
if(PW==='changeme')console.log('WARNING: set the HOST_PASSWORD environment variable. Using default "changeme".');
const types={'.html':'text/html','.js':'text/javascript'};
const srv=http.createServer((q,r)=>{const u=q.url.split('?')[0],f=u=='/'?'index.html':path.basename(u),p=path.join(__dirname,'public',f);
 fs.readFile(p,(e,d)=>{if(e){r.writeHead(404);return r.end('Not found')}r.writeHead(200,{'Content-Type':(types[path.extname(p)]||'text/plain')+'; charset=utf-8'});r.end(d)})});
const wss=new WebSocketServer({server:srv});
let players={},M={},round=0;
const on=p=>!!(p.ws&&p.ws.readyState==1);
const send=(ws,o)=>ws.readyState==1&&ws.send(JSON.stringify(o));
const bc=()=>{const s=JSON.stringify({t:'s',now:Date.now(),round,M,players:Object.entries(players).map(([id,p])=>({id,name:p.name,on:on(p)}))});wss.clients.forEach(c=>c.readyState==1&&c.send(s))};
const active=id=>Object.values(M).filter(m=>m.status!='done'&&(m.a==id||m.b==id))[0];
const finish=(m,w,forfeit)=>{m.status='done';m.winner=w;if(forfeit)m.forfeit=true};
function begin(m){m.status='playing';m.turn=0;m.turns=0;m.score=[0,0];m.pieces=FB.ser(FB.mk(m.form));m.shot={n:0}}
function shot(id,d){const m=active(id);if(!m||m.status!='playing')return;const me=m.a==id?0:1;if(m.turn!=me)return;
 const i=d.i|0;if(i<me*5||i>=me*5+5)return;let vx=+d.vx,vy=+d.vy;if(!isFinite(vx)||!isFinite(vy))return;
 const s=Math.sqrt(vx*vx+vy*vy);if(s>15){vx*=15/s;vy*=15/s}
 let P=FB.de(m.pieces);P[i].vx=vx;P[i].vy=vy;let g=0,n=0;
 do{g=FB.step(P);n++}while(!g&&n<1500&&FB.moving(P));
 const sc=[...m.score];let turn=1-m.turn;
 if(g){sc[g-1]++;turn=g==1?1:0;P=FB.mk(m.form)}
 m.shot={n:m.shot.n+1,i,vx,vy};m.score=sc;m.turn=turn;m.turns++;m.pieces=FB.ser(P);
 const lead=sc[0]-sc[1];
 if(sc[0]>=3||sc[1]>=3||(m.turns>=14&&lead))finish(m,lead>0?m.a:m.b)}
function nextRound(ws){
 if(Object.values(M).some(m=>m.status!='done'))return send(ws,{t:'m',text:'The current round is still being played.'});
 const ids=Object.keys(players).filter(i=>on(players[i])).sort(()=>Math.random()-.5);
 if(ids.length<2)return send(ws,{t:'m',text:'Need at least 2 connected players.'});
 round++;const f=(round-1)%FB.FORMS.length;
 for(let k=0;k+1<ids.length;k+=2){const a=ids[k],b=ids[k+1],id='r'+round+'-'+k/2;
  const m=M[id]={round,form:f,a,b,an:players[a].name,bn:players[b].name,ra:false,rb:false,status:'ready',deadline:Date.now()+10000};
  setTimeout(()=>{if(m.status=='ready'&&!(m.ra&&m.rb)){finish(m,m.ra?m.a:m.rb?m.b:null,true);bc()}},10100)}}
wss.on('connection',ws=>{
 ws.on('message',raw=>{let d;try{d=JSON.parse(raw)}catch(e){return}
  if(d.t=='join'&&typeof d.id=='string'&&typeof d.name=='string'){
   ws.id=d.id.replace(/[^\w-]/g,'').slice(0,24);if(!ws.id)return;
   const old=players[ws.id];if(old&&old.ws&&old.ws!==ws){try{old.ws.close()}catch(e){}}
   players[ws.id]={name:d.name.trim().slice(0,16)||'Player',ws};return bc()}
  if(d.t=='ping')return;
  if(!ws.id)return;
  if(d.t=='host'){ws.host=d.pw===PW;return send(ws,{t:'host',ok:ws.host})}
  if(d.t=='start'){const m=active(ws.id);if(m&&m.status=='ready'){m[m.a==ws.id?'ra':'rb']=true;if(m.ra&&m.rb)begin(m)}}
  else if(d.t=='shot')shot(ws.id,d);
  else if(ws.host&&d.t=='next')nextRound(ws);
  else if(ws.host&&d.t=='reset'){M={};round=0}
  bc()});
 ws.on('close',()=>{const p=players[ws.id];if(p&&p.ws===ws){p.ws=null;bc()}})});
srv.listen(PORT,()=>console.log('Football server on port '+PORT));
