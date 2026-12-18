(function(g){
const W=360,H=640,GW=[115,245];
const FORMS=[["2-3",[[130,590],[230,590],[90,450],[180,410],[270,450]]],["1-2-2",[[180,595],[100,510],[260,510],[130,420],[230,420]]],["2-1-2",[[110,590],[250,590],[180,500],[90,410],[270,410]]],["1-1-1-2",[[180,595],[70,520],[290,520],[180,450],[180,385]]]];
const mk=f=>{const p=FORMS[f][1],o=[...p,...p.map(q=>[W-q[0],H-q[1]]),[W/2,H/2]];return o.map((q,i)=>({x:q[0],y:q[1],vx:0,vy:0,r:i==10?11:22,m:i==10?.5:1}))};
const ser=P=>P.flatMap(p=>[+p.x.toFixed(2),+p.y.toFixed(2)]);
const de=a=>Array.from({length:11},(_,i)=>({x:a[2*i],y:a[2*i+1],vx:0,vy:0,r:i==10?11:22,m:i==10?.5:1}));
const moving=P=>P.some(q=>q.vx*q.vx+q.vy*q.vy>.01);
function step(P){
 for(const p of P){p.x+=p.vx;p.y+=p.vy;const f=p.m<1?.975:.96;p.vx*=f;p.vy*=f;
  if(p.x<p.r){p.x=p.r;p.vx=Math.abs(p.vx)*.9}
  if(p.x>W-p.r){p.x=W-p.r;p.vx=-Math.abs(p.vx)*.9}
  if(!(p.m<1&&p.x>GW[0]&&p.x<GW[1])){
   if(p.y<p.r){p.y=p.r;p.vy=Math.abs(p.vy)*.9}
   if(p.y>H-p.r){p.y=H-p.r;p.vy=-Math.abs(p.vy)*.9}}}
 for(let i=0;i<11;i++)for(let j=i+1;j<11;j++){const a=P[i],b=P[j],dx=b.x-a.x,dy=b.y-a.y,d=Math.sqrt(dx*dx+dy*dy),s=a.r+b.r;
  if(d<s&&d>0){const nx=dx/d,ny=dy/d,o=s-d,t=a.m+b.m;
   a.x-=nx*o*b.m/t;a.y-=ny*o*b.m/t;b.x+=nx*o*a.m/t;b.y+=ny*o*a.m/t;
   const rv=(b.vx-a.vx)*nx+(b.vy-a.vy)*ny;
   if(rv<0){const J=-1.95*rv/(1/a.m+1/b.m);a.vx-=J*nx/a.m;a.vy-=J*ny/a.m;b.vx+=J*nx/b.m;b.vy+=J*ny/b.m}}}
 const b=P[10],inG=b.x>GW[0]&&b.x<GW[1];
 return b.y<0&&inG?1:b.y>H&&inG?2:0}
g.FB={W,H,GW,FORMS,mk,ser,de,moving,step};
})(typeof window!=='undefined'?window:module.exports);
