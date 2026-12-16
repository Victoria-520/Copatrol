'use strict';
const A=require('node:assert/strict'),F=require('node:fs'),P=require('node:path'),V=require('node:vm'),C=require('node:crypto');
const {performance}=require('node:perf_hooks');
const sha=s=>C.createHash('sha256').update(s).digest('hex');
const [stock,candidate]=process.argv.slice(2);
const roots={stock,candidate};
const identity=r=>Object.fromEntries(['engine/simulation.js','engine/motion.js','engine/coordination-world.js','web/worker.js','web/view.js','web/index.html'].map(n=>[n,sha(F.readFileSync(P.join(r,n)))]));
const snapshots=Object.fromEntries(Object.entries(roots).map(([k,r])=>[k,identity(r)]));
const fixedFleet=[{id:'Q0',type:'S',x:4,y:7.4,heading:'east'},{id:'Q1',type:'S',x:4,y:9.8,heading:'east'}];
const order=(id,releaseAtS,deliveryPortId)=>({id,releaseAtS,pickupPortId:'IN04',deliveryPortId,pickupS:2,dropoffS:6,
 eligibleTypes:['S'],dimensionsM:{length:.2,width:.1,height:.15},volumeM3:.003,weightKg:1});
const cases={
 normal:{id:'normal',name:'normal fixed',stop:120,coordinationVariant:'baseline',rows:[order('A',2,'OUT07'),order('B',4,'OUT08'),order('C',31,'OUT07')]},
 home:{id:'normal',name:'home fixed',stop:160,coordinationVariant:'baseline',nearby:false,rows:[order('I',2,'OUT07'),order('J',4,'OUT08')]},
 burst:{id:'double11',name:'ebb fixed',stop:150,coordinationVariant:'baseline',burst:{from:12,to:37},rows:[order('D',2,'OUT07'),order('E',25,'OUT08'),order('F',37,'OUT07')]},
 combined:{id:'normal',name:'combined fixed',stop:108,coordinationVariant:'combined',rows:[order('G',2,'OUT07'),order('H',4,'OUT08')]}
};
async function source(root){
 const web=P.join(root,'web');let blob;
 const page=V.createContext({performance,Blob,URL:{createObjectURL(b){blob=b;return 'fixture:worker'},revokeObjectURL(){}},Worker:class{}});
 for(const [,a,b] of F.readFileSync(P.join(web,'index.html'),'utf8').matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)){
  const f=a.match(/src="([^"]+)"/)?.[1];
  if(f==='view.js')break;if(f?.endsWith('prefix-trial-ui.js'))continue;
  V.runInContext(f?F.readFileSync(P.join(web,f),'utf8'):b,page);
 }
 V.runInContext('createWarehouseWorker(false)',page);
 const raw=(await blob.text()).replaceAll('short.push({order,inlet,rank:span-priority});','this.fixtureRanks=(this.fixtureRanks??0)+1;short.push({order,inlet,rank:span-priority});'),seam='  self.onmessage=event=>{';
 A.equal(raw.split(seam).length,2);
 return raw.replace(seam,'  self.read=()=>world;\n'+seam)+
  '\nWarehouseData.fleet.splice(0,WarehouseData.fleet.length,...fixtureFleet);WarehouseData.towHomes.splice(0,WarehouseData.towHomes.length);';
}
async function arm(raw,s){
 const self={postMessage(msg){if(msg.type==='error')throw Error(msg.message);self.last=msg;}};
 new Function('self','performance','module','require','fixtureFleet',raw)(self,Object.freeze({now:()=>0}),undefined,undefined,structuredClone(fixedFleet));
 const {stop,rows,nearby=true,...other}=s, config={...other,orderRecords:structuredClone(rows),firstRound:false,durationS:stop,warmupS:0,inputRate:20,nearbyDispatch:nearby,
   spatialVariant:'dstar_lite',prefixHorizonS:40,commitWindowS:null,coordinationLocalGuidance:true,coordinationTraffic:true};
 self.onmessage({data:{type:'init',selected:'Q0',config}});
 A.equal(self.last.type,'ready');
 const w=self.read();A.equal(w.time,0);
 if(s.name==='normal fixed')w.bookings.add(w.bookings.blocks([],['IN04'],0,23),0,'fixture-station-hold');
 A.equal(w.scenario.coordinationFutureParkingSecondCandidate,undefined);
 A.equal(w.scenario.coordinationShortUnloadSlot,undefined);
 const init=JSON.stringify(w.robots.map(v=>({id:v.id,at:v.at,phase:v.phase,energy:v.energy,cargo:v.cargo})));
 const events=[], committed=[], batches=[];
 const gen=w.deliveryCandidates;
 w.deliveryCandidates=function*(...args){
  for(const batch of gen.apply(this,args)){
   batches.push([this.time,args[0].id,batch.map(x=>x.id)]); yield batch;
  }
 };
 const calls={energy:0,tailEnergy:0,drive:0}, energy=w.predictEnergy, drive=w.drive, commit=w.commitBooking;
 w.predictEnergy=function(trip,...rest){
  calls.energy++;
  if(rest.length)calls.tailEnergy++;
  return energy.call(this,trip,...rest);
 };
 w.drive=function(...args){calls.drive++;return drive.apply(this,args);};
 w.commitBooking=function(v,trip,label,booking,...rest){
  committed.push([this.time,v.id,label,booking.start,trip.seconds,trip.events.map(e=>[e.state,e.t0,e.t1,e.from,e.to,e.done?.order?.id,e.done?.kind]),booking.parking,booking.pathEntries]);
  return commit.call(this,v,trip,label,booking,...rest);
 };
 const native=w.complete;
 w.complete=function(v,e,at){const prev=e?.order?.status,r=native.call(this,v,e,at);
  if(e?.kind==='delivery'&&e.port===e.order.deliveryPortId&&prev!=='delivered'&&e.order.status==='delivered')
    events.push({id:e.order.id,vehicle:v.id,port:e.port,s:e.order.deliveredAtS});
  return r;
 };
 const started=performance.now();
 self.onmessage({data:{type:'advance',selected:'Q0',until:stop}});
 const elapsedMs=performance.now()-started;
 A.equal(self.last.type,'frames');A.equal(w.time,stop);
 A.equal(w.metrics.delivered,events.length);
 const statuses=w.orders.map(o=>[o.id,o.status,o.carrier??null,o.deliveredAtS??null]);
 A.equal(w.orders.filter(o=>o.status==='delivered').length,events.length);A.equal(new Set(events.map(x=>x.id)).size,events.length);
 A(events.every(x=>rows.some(o=>x.id===o.id&&x.port===o.deliveryPortId)&&Number.isFinite(x.s)));
 A(w.robots.every(v=>v.energy>=0&&v.energy<=100));
 return {calls,batches,ranked:w.fixtureRanks??0,waiting:committed.filter(row=>row[3]>row[0]+.0001).map(row=>[row[1],row[0],row[3]]),commitCount:committed.length,commitHash:sha(JSON.stringify(committed)),input:sha(JSON.stringify(rows)),init:sha(init),stop,events,statuses,
  ledger:w.burstFirstLoadAuditSummary?.()??null,elapsedMs,optionAdopted:[w.coordinationMetrics?.shortUnloadSlots??0]};
}
(async()=>{
 const src={stock:await source(stock),candidate:await source(candidate)};
 const results={identities:snapshots,cases:{}};
 for(const [name,s] of Object.entries(cases)){
  const a=await arm(src.stock,s),b=await arm(src.candidate,s);
  A.equal(a.input,b.input);A.equal(a.init,b.init);A.equal(a.stop,b.stop);A.equal(a.optionAdopted[0]+b.optionAdopted[0],0);
  A.deepEqual(a.events,b.events);A.deepEqual(a.statuses,b.statuses);A(a.events.length>=2);
  A.equal(a.commitHash,b.commitHash);A.equal(a.commitCount,b.commitCount);A.equal(a.calls.drive,b.calls.drive);
  A.equal(a.calls.energy-b.calls.energy,a.calls.tailEnergy-b.calls.tailEnergy);
  if(name==='normal'||name==='burst')A(a.calls.tailEnergy>b.calls.tailEnergy);
  else A.equal(a.calls.tailEnergy,b.calls.tailEnergy);
  results.cases[name]={a,b};
 }
 for(const {a,b} of Object.values(results.cases)){
  A.deepEqual(a.batches,b.batches); A.deepEqual(a.waiting,b.waiting);
 }
 const witness=Object.entries(results.cases).find(([,v])=>v.a.ranked>v.b.ranked&&v.a.calls.tailEnergy>v.b.calls.tailEnergy&&v.a.waiting.length);
 if(!witness)console.error(JSON.stringify(Object.entries(results.cases).map(([k,{a,b}])=>[k,a.ranked,b.ranked,a.calls.tailEnergy,b.calls.tailEnergy,a.waiting])));
 A(witness);results.witness=witness[0];
 for(const [k,r] of Object.entries(roots))A.deepEqual(identity(r),snapshots[k]);
 console.log(JSON.stringify(results,null,2));
})().catch(e=>{console.error(e.stack);process.exitCode=1});
