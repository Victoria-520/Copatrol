'use strict';
// Three fixed point cases, not a fleet sweep. Reuse the recorded trajectories and
// real reservation/atomic publication functions. Do not call a path planner.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {loadSite,M,H,Y,D}=require('./site.cjs'),{captureFull}=require('./snapshot-state.cjs');
const S=globalThis.WarehouseSideCost,atomic=globalThis.WarehouseAtomicYield;
const source=require('./cases/positive.json'),E=M.EPS;
const args=process.argv.slice(2);
assert.ok(args.length<=1&&args.every(x=>x==='--on'||x==='--off'),'usage: node entry-option.cjs [--on|--off]');
const enabled=args[0]==='--on';
const dir=path.join(__dirname,'switch-receipts',enabled?'on':'off');fs.mkdirSync(dir,{recursive:true});
function save(file,data,pretty=false){
  fs.writeFileSync(path.join(dir,file+'.json'),JSON.stringify(data,(k,v)=>v===Infinity?'Infinity':v,pretty?2:0));
}
function roundedSame(a,b){assert.ok(Math.abs(a-b)<1e-6,a+' vs '+b)}
const entries=(w,t)=>w.tripEntries(t).concat(w.tripParking(t));
const refTrip=t=>JSON.parse(JSON.stringify(t,(k,v)=>k==='order'&&v?.id?{__orderRef:v.id}:v));
const summary=(w,v,t,start)=>({vehicle:v.id,start,entry:H.entrySpan(w.tripEntries(t),start,'IN10'),
  out:Object.fromEntries(H.tripFinalOut(t,start)),end:start+t.seconds});
function prepare(n){
 const s=loadSite(source),{w,A,trip,booking}=s,B=w.byId.get('R26');
 w.scenario={...w.scenario,entryYield:enabled,entryYieldBlockingFirst:enabled,entryYieldSideCost:enabled};
 assert.equal(w.scenario.entryYieldBudgetMs,60);assert.equal(w.scenario.entryYieldMaxAttempts,1);
 const quotes=[];
 if(n!==1){
   // Construct a four-car world from registered route geometries, not a claim of a
   // naturally occurring case. The sole difference between 2 and 3 is one quote start.
   const now=190,keep=['R11','R22','R26','R37'],trips=new Map(keep.map(id=>[id,w.byId.get(id).plan?.trip??trip]));
   w.time=now;w.nextSchedule=now;w.burstPhase=2;w.scenario.burst={from:0,to:now};
   w.robots=keep.map(id=>w.byId.get(id));w.tows=[];w.vehicles=w.robots;
   w.byId=new Map(w.robots.map(v=>[v.id,v]));w.nextRobot=0;
   w.orders=keep.flatMap(id=>H.tripOrders(trips.get(id)));w.orderIndex=w.orders.length;
   w.metrics={released:w.orders.length,delivered:0,dispatched:new Set(),checkout:new Set(),peakMoving:0,charges:0,repairs:0};
   w.logs=[];w.deliveryTimes=[];w.bookings.reset();
   w.pending=new Map(D.inputs.map(port=>[port.id,[]]));
   for(const v of w.robots){
     v.plan=null;v.destination=null;v.orderIds=[];v.cargo=[];v.nextPlan=now;v.history=[];
     v.phase='idle';v.energy=100-.003*now;
     v.hold=w.stationary(v,v.at,v.heading,0);
     for(const o of H.tripOrders(trips.get(v.id))){
       o.status='waiting';o.carrier=null;o.releaseAtS=v.id==='R11'?40:0;
       w.pending.get(o.pickupPortId).push(o);
     }
   }
   const bTrip=trips.get('R26');
   const orig=85.96371894756707;
   booking.start=now+(source.meta.Abooking.start-orig);
   w.publishNativeDelivery(B,bTrip,'IN10 → OUT06',
     {start:now+(102.79946475610657-orig),pathEntries:w.tripEntries(bTrip),parking:w.tripParking(bTrip)},
     H.tripOrders(bTrip));
   for(const [id,offset,role] of [['R11',30,'original'],['R22',42.5,'original'],
       ['R11',68,'alternative'],['R22',n===2?53:64,'alternative']]){
     const v=w.byId.get(id),t=trips.get(id),start=now+offset;
     assert.equal(w.bookings.overlappingOwners(entries(w,t),start,v.id).size,0);
     assert.ok(v.energy-w.predictEnergy(t)-.003*offset>=10);
     quotes.push({v,t,start,role});
   }
 }
 S.begin(w);
 for(const q of quotes)S.record(w,q.v,q.t,null,q.start,140,w.tripEntries(q.t),null,w.tripParking(q.t));
 assert.equal(w.bookings.overlappingOwners(entries(w,trip),booking.start,A.id).size,0);
 const snap=captureFull(w);
 const before={pre:snap,meta:{...source.meta,time:w.time,Abooking:booking,Atrip:refTrip(trip)},
   origin:n===1?'R37 pre-write archive, experiment switches enabled, no stored quote history':
       'constructed four-vehicle fixture using only pre-write trips; no future log',
   observed:quotes.map(q=>({role:q.role,...summary(w,q.v,q.t,q.start),trip:refTrip(q.t),
      pathEntries:w.tripEntries(q.t),parking:w.tripParking(q.t),limit:140}))};
 save(n+'-before',before);
 return {...s,B,quotes,snap};
}
function run(n){
 const s=prepare(n),{w,A,B,booking,trip,batch,label,quotes,snap}=s,bPlan=B.plan;
 const before=[summary(w,A,trip,booking.start),summary(w,B,bPlan.trip,bPlan.start)];
 const tx=atomic.atomicYield;
 let calls=0,stage,ret;
 // Only retain references on the measured stack. No score, clock or selection overrides.
 atomic.atomicYield=function(args,apply,opts){
   calls++;return ret=tx(args,draft=>(stage=apply(draft)),opts);
 };
 let applied,tick=performance.now();
 try{applied=Y.tryDecision(w,A,trip,booking,batch,label)}finally{atomic.atomicYield=tx}
 const ms=performance.now()-tick,stats=Y.getStats(w),decision=stats.lastSideCost;
 S.end(w);
 if(!enabled){
   assert.equal(applied,false);
   assert.equal(calls,0);
   assert.deepEqual(captureFull(w),snap);
   w.publishNativeDelivery(A,trip,label,booking,batch);
   assert.deepEqual([A,B].map(v=>summary(w,v,v.plan.trip,v.plan.start)),before);
   const stop=Math.max(A.plan.until,B.plan.until);
   w.nextSchedule=Infinity;w.advance(stop,false);
   const actual=[...batch,...H.tripOrders(bPlan.trip)].map(o=>{
     assert.equal(o.status,'delivered');
     roundedSame(o.deliveredAtS,before.find(p=>p.out[o.id]!=null).out[o.id]);
     return {id:o.id,out:o.deliveredAtS};
   });
   console.log('OFF: native original plan and actual OUT, zero swap attempts');
   return {n,enabled:false,applied,calls,actual};
 }
 const rec={n,before,calls,ms,budgetMs:60,budgetMode:"logical",expired:stats.budgetExpired,decision,applied,
    result:ret?.reason,snapshot:n+'-before.json',occupancy:n+'-intervals.json'};
 save(n+'-result',rec,true);
 assert.equal(calls,1);assert.equal(stats.attempts,1);assert.equal(decision.B,'R26');
 assert.ok(stage?.aBooking&&stage.bBooking,stage?.reason);
 if(applied){assert.equal(stage.ok,true);assert.equal(stage.thirdPartyUnchanged,true)}
 else{assert.equal(stage.ok,false);assert.equal(ret.reason,decision.reason)}
 assert.equal(stats.budgetExpired,0,"60 logical ms expired; case inconclusive");
 const attempted=[summary(w,A,trip,stage.aBooking.start),summary(w,B,bPlan.trip,stage.bBooking.start)];
 rec.attempted=attempted;
 assert.ok(H.firstAtEntry(before[1].entry,before[0].entry));
 assert.ok(H.firstAtEntry(attempted[0].entry,attempted[1].entry));
 const diff=S._internal.pairRows(w,{A:A.id,B:B.id,Atrip:trip,Btrip:bPlan.trip,Abooking:booking,
    bPlan,aBook:stage.aBooking,bBook:stage.bBooking});
 save(n+'-intervals',diff);
 rec.observed=quotes.map(q=>({role:q.role,...summary(w,q.v,q.t,q.start)}));
 const mk=(roles,rows)=>{
   const prior=rows.slice(),hits=[];
   for(const q of quotes.filter(x=>x.role===roles)){
     const path=entries(w,q.t);
     const wait=w.bookings.blocks([M.footprint(q.v.type,q.v.at,q.v.heading)],[],w.time,q.start);
     const current=[...wait,...path.map(r=>({...r,t0:q.start+r.t0,t1:q.start+r.t1}))].map(r=>({...r,owner:q.v.id}));
     const hit=new Set();
     for(const row of prior)if(row.owner!==q.v.id&&S._internal.pairHit(current,[row]))hit.add(row.owner);
     if(hit.size)hits.push({car:q.v.id,with:[...hit]});
     prior.push(...current);
   }
   return hits;
 };
 rec.sharedCheck={originalHits:mk('original',diff.old),alternativeHits:mk('alternative',diff.next)};
 if(!applied){
   assert.deepEqual(captureFull(w),snap);
   rec.rejectedWithoutWrites=true;
   w.publishNativeDelivery(A,trip,label,booking,batch);
 }else{
   assert.equal(ret.reason,'atomic-yield-committed');
   assert.equal(B.plan.trip,bPlan.trip);assert.equal(A.plan.trip,trip);
 }
 rec.published=[A,B].map(v=>{
   assert.equal(w.bookings.overlappingOwners(entries(w,v.plan.trip),v.plan.start,v.id).size,0);
   for(const o of H.tripOrders(v.plan.trip)){
     assert.ok(v.orderIds.includes(o.id)&&o.carrier===v.id&&o.status==='reserved');
     assert.equal(w.robots.filter(vv=>vv.orderIds.includes(o.id)).length,1);
   }
   return summary(w,v,v.plan.trip,v.plan.start);
 });
 assert.deepEqual(rec.published,applied?attempted:before);
 // No side vehicle is manually assigned. Replay only already committed work to actual OUT.
 const stop=Math.max(A.plan.until,B.plan.until),liveIds=[...batch,...H.tripOrders(bPlan.trip)];
 w.nextSchedule=Infinity;w.advance(stop,false);
 rec.actual=liveIds.map(o=>{
   assert.equal(o.status,'delivered');
   const predicted=rec.published.find(p=>p.out[o.id]!=null).out[o.id];
   roundedSame(o.deliveredAtS,predicted);
   return {id:o.id,port:o.deliveryPortId,out:o.deliveredAtS,line:o.releaseAtS+300,
     penalty:S._internal.penalty(o.deliveredAtS-o.releaseAtS-300)};
 });
 rec.sideStatus=[...new Set(quotes.flatMap(q=>H.tripOrders(q.t)))].map(o=>({id:o.id,status:o.status,actualOut:o.deliveredAtS??null}));
 save(n+'-result',rec,true);
 assert.equal(applied,n===3);
 assert.equal(decision.reason,['','NO_NET_BENEFIT','SIDE_COST_UNKNOWN','NET_RESCUE'][n]);
 const a=decision.audit;
 if(n===1){assert.equal(a.net.targetSaving,0);assert.equal(a.targets.length,2)}
 else{
   assert.equal(a.affected.length,2);
   assert.equal(a.validQuotes,4);
   assert.deepEqual(rec.sharedCheck.originalHits,[]);
   assert.equal(rec.sharedCheck.alternativeHits.length,n===2?1:0);
   if(n===2){
     assert.equal(a.net,null);
     assert.ok(a.affected[1].excluded.some(e=>e.reason==='shared-window'));
     const [x,y]=rec.observed.filter(q=>q.role==='alternative');
     assert.ok(Math.max(x.entry.lo,y.entry.lo)<Math.min(x.entry.hi,y.entry.hi));
   }
   else{
     assert.equal(a.side.length,2);assert.equal(new Set(a.side.map(x=>x.id)).size,2);
     assert.ok(a.net.fewerLateLower>0&&a.net.savingLower>0&&a.net.sideCostUpper>0);
     roundedSame(a.net.sideCostUpper,10+10+3*(24.54774887779168-15)+10-(3.04774887779168+10*1.04774887779168/3));
   }
 }
 console.log(n,ms.toFixed(3),decision.reason,a.detail,a.net);
 return rec;
}
const results=(enabled?[1,2,3]:[1]).map(run);
save('summary',{node:process.version,source:'cases/positive.json',results},true);

