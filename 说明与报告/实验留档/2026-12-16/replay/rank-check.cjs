'use strict';
const fs=require('node:fs'),vm=require('node:vm'),A=require('node:assert/strict'),P=require('node:path');
const roots=process.argv.slice(2);
function engine(root){
 const f=P.join(root,'engine/simulation.js'), source=fs.readFileSync(f,'utf8');
 const start=source.indexOf('  *deliveryCandidates('), end=source.indexOf('  buildDelivery(',start);
 A(start>=0&&end>start);
 return vm.runInNewContext('({'+source.slice(start,end)+'})',{
  M:{distance(a,b){a.calls++;return Math.hypot(a.x-b.x,a.y-b.y);}}
 }).deliveryCandidates;
}
function one(fn,{vtype,now,nearby,first,again,n,variant,take}){
 const point=(x,y)=>({x,y,calls:0});
 const v={type:vtype,id:'R01',at:point(0,0),home:point(10,1)}, ports=new Map(), choices=[];
 for(let i=0;i<8;i++) ports.set('OUT'+i,{at:point(i%2,i%2)});
 for(let i=0;i<n;i++){
  const k='IN'+i; ports.set(k,{at:point((i+variant)%3,1)});
  const items=Array.from({length:18},(_,j)=>({id:k+'-'+j,deliveryPortId:'OUT'+((j+variant+i)%8),
    eligibleTypes:j%5===4?['M']:j%7===5?['S']:['M','S'],
    releaseAtS:variant%2?j:j%2}));
  choices.push([k,items]);
 }
 const w={time:now,nearbyDispatch:nearby,portMap:ports,metrics:{dispatched:new Set(again?[v.id]:[])},
  cargoBatch(_,inlet,o){
   A(o && o.eligibleTypes.includes(v.type));
   const q=choices.find(x=>x[0]===inlet)[1].filter(x=>x!==o&&x.deliveryPortId===o.deliveryPortId&&x.eligibleTypes.includes(v.type));
   return [o.id,...q.slice(0,2).map(x=>x.id)];
  }};
 const out=[];
 for(const batch of fn.call(w,v,choices,first)){out.push(Array.from(batch));if(out.length===take)break;}
 return {out,distance:v.at.calls+Array.from(ports.values()).reduce((sum,x)=>sum+x.at.calls,0)};
}
const [a,b]=roots.map(engine);
let comparisons=0,batches=0,distA=0,distB=0,skipped=0,largest=null;
for(const vtype of ['S','M'])for(const now of [0,71.999,72,600])for(const nearby of [true,false])
for(const first of [true,false])for(const again of [true,false])for(const n of [0,1,3,4,6])
for(const variant of [0,1,2])for(const take of [1,999]){
 const s={vtype,now,nearby,first,again,n,variant,take}, l=one(a,s),r=one(b,s);
 A.deepEqual(l.out,r.out,JSON.stringify(s));
 A.equal(new Set(l.out.map(x=>JSON.stringify(x))).size,l.out.length);
 A(r.distance<=l.distance);
 comparisons++;batches+=l.out.length;distA+=l.distance;distB+=r.distance;
 if(l.distance>r.distance)skipped++;
 if(!largest||l.distance-r.distance>largest.old-largest.new)largest={s,old:l.distance,new:r.distance};
}
A(skipped>0);
console.log(JSON.stringify({comparisons,batches,distA,distB,skipped,largest},null,2));
