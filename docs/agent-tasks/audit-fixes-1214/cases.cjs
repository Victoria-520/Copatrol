'use strict';
process.env.INPUT='src';
const {boot,rep,rig,cases:old}=require('./before/run.cjs');
const {probe,cases:stress}=require('./before/stress.cjs');
const {small,directOld,cases:other}=require('./before/other.cjs');
const {cases:edges}=require('./before/edges.cjs');
const {cases:co}=require('./before/coexist.cjs');
const {cases:bounds}=require('./before/boundary.cjs');
const {cases:more}=require('./before/additional.cjs');
const plain=require('./before/base.cjs');
const cases={};
function pick(set,names){for(const name of names.split(' '))cases[name]=set[name]}
pick(old,'same cell commitment pickup quoteTimeout missing stockBetter earlyTable');
pick(stress,'control tree nativeOpen owner reassigned battery dest realBackupLock alreadyStarted noAltOut noNativeOUT late expiry');
pick(co,'locked backupActive energyTravel');
pick(edges,'atBay atBayBlocked atBayDependent atBayOff newPeerPath differentPath triggerOff twoOptions stockEnergy pairOn pairOff sharedBookings');
pick(bounds,'current beforeRelease futureOff futureOn noRecovery onboard oldLate delayedStock energyNoSlot');
pick(other,'sameOff sameOn old5 old5off reinit0 reinit1 reinit2 reinit3 reinit4');
pick(more,'sameCharger diffCharger lockedCommit nativeOff nativeOn');
// Preserve distinct identities for the engine-driven clock and manual follow-up.
cases.clockTree=more.nativeTree;
cases.nativeTree=stress.nativeTree;
cases.crossed=probe(rep(old.earlyConflict,'const t=w.bookings;', 'if(quotes===1){const t=w.bookings;')
 .replace('owner.id)];}return r', 'owner.id)];}}return r'));
cases.expiryStock=rep(stress.expiry,'extra.first=read();','extra.first=read();w.scenario.eta2b=false;');
// The historical lock probe inserts a new LOCK on EVERY ready round.
// Preserve that adversarial test and separately check a single lock and resume.
cases.repeatedLock=cases.locked;
cases.locked=rep(cases.locked,"if(op.ready()){marks","if(op.ready()&&!marks.length){marks");
cases.frozen=bounds.frozen;
cases.identity=probe(rig('identity','', 'const rootCalendar=w.bookings,rootCells=w.bookings.cells;'))
 .replace('extra.first=read();',`extra.first=read();extra.sameTable=w.bookings===rootCalendar&&w.bookings.cells===rootCells;
 const winner=receiver.plan;
 extra.donorParked=owner.hold.length>0&&owner.hold.every(h=>h.t1===Infinity&&h.keys.every(k=>rootCells.get(k).includes(h)));
 extra.noConflict=!!winner&&w.bookings.overlappingOwners([...w.tripEntries(winner.trip),...w.tripParking(winner.trip)],winner.start,receiver.id).size===0;
 extra.newParking=!!winner&&receiver.hold.length>0&&receiver.hold.every(h=>h.owner===receiver.id&&h.t0===winner.until&&h.t1===Infinity);`);
cases.fields=probe(rig('fields','o.pickupS=100;'));
cases.disabled04=probe(old.normal.replace('eta2b:true','eta2b:true,lateRecovery04:false'));
cases.recoverDestination=rep(stress.dest,'extra.first=read();',`extra.first=read();
 // A fresh native round is required after a changed OUT. Supply the original
 // candidate generator rather than replaying the invalid OUT07 forever.
 c.candidates=stockCandidates;w.scenario.eta2b=false;`);
cases.recoverLock=rep(stress.lock,'extra.first=read();',`extra.first=read();w.scenario.eta2b=false;`);
cases.recoverHandoff=rep(stress.reassigned,'extra.first=read();',`extra.first=read();c.candidates=stockCandidates;w.scenario.eta2b=false;`);
const second=directOld.replace('[1,2,3,4]','[1,386,393]')
 .replace("['OUT07','OUT08','OUT10','OUT06']","['OUT08','OUT07','OUT07']")
 .replace('w.schedule();w.advance(1100,false);return {calls,',`
 const trace=[];const fnComplete=w.complete;w.complete=function(v,d){if(d)trace.push([this.time,v.id,d.kind,d.order?.id]);return fnComplete.apply(this,arguments)};
 const cal=w.bookings;w.schedule();
 const booking=JSON.stringify([...new Set([...cal.cells.values()].flat())].map(x=>[x.t0,x.t1,x.box,x.owner,x.keys]));
 w.advance(1100,false);
 return {stats:w.old5Stats,trace,booking,calls,`);
// Isolate second-dispatch scoring from the later, independent service rescue.
cases.bothOn=second;
cases.onlyAtService=second.replace('w.time=650','w.scenario.old5SecondPenQuote=false;w.time=650');
cases.secondOn=second.replace('w.time=650','w.scenario.etaSameOutDeadlineRescue=false;w.time=650');
cases.secondOff=cases.secondOn.replace('w.time=650','w.scenario.old5SecondPenQuote=false;w.time=650');
cases.elapsed=small+`
 w.nextSchedule=Infinity;
 const car=w.robots[0],start=car.energy;
 for(const t of [0.25,0.5,0.5,0.75,0.99])w.advance(t,false);
 const left=car.energy;
 const tr=new M.Trip(car.type,car.at,car.heading);tr.stop(10,'waiting',[]);
 const predicted=w.predictEnergy(tr);
 const slot=w.findBooking(car,tr);w.commitBooking(car,tr,'wait',slot);
 w.advance(slot.start+5,false);w.advance(slot.start+10,false);
 return {start,left,predicted,after:car.energy}
})()`;
cases.pairPreview=small.replace("coordinationVariant:'combined'","coordinationVariant:'baseline'").replace("orderRecords:[{id:'one'", "orderRecords:[0,1].map(i=>({id:'one'+i").replace("weightKg:1}]","weightKg:1}))")+`
 w.time=2;w.releaseOrders();w.nextSchedule=Infinity;
 const [a,b]=w.robots,[o]=w.orders,t=w.buildDelivery(a,[o],false),cal=w.bookings;
 const p=w.planDeliveryEnd(a,t,w.predictEnergy(t),false);
 const snapshot=()=>JSON.stringify([...cal.cells.values()].map(xs=>xs.map(r=>[r.owner,r.t0,r.t1,r.keys])));
 const saved=snapshot();
 const reply=w.prepareDirectTwoOrderPreview(a,b,{...p,batch:[o]},{finalOutLimitS:300,minSlackS:0,deadlineMs:performance.now()+200});
 return {decision:reply.decision,reason:reply.reason,same:cal===w.bookings&&snapshot()===saved,noPlan:!a.plan&&!b.plan};
})()`;
// Clock-driven check for an at-dock reserve below 2 only after queuing.
cases.lowCharge=small+`
 w.nextSchedule=Infinity;
 const v=w.robots[0];
 const candidates=D.charges.flatMap(d=>[true,false].map(avoid=>w.buildCharge(v,d,avoid)))
   .filter(t=>t.valid).map(t=>w.predictEnergy({events:t.events.slice(0,t.events.findIndex(e=>e.done?.kind==='charge'))}));
 v.energy=Math.min(...candidates)+2.05;
 const before=v.energy;
 for(const d of D.charges)w.bookings.add(w.bookings.blocks([],[d.id],0,120),0,'other');
 return {before,committed:w.charge(v),after:v.energy,plan:!!v.plan};
})()`;
cases.pairBlocked=cases.pairPreview;
cases.pairPreview=cases.pairBlocked.replace("deliveryPortId:'OUT07'","deliveryPortId:i?'OUT08':'OUT07'")
 .replace("pickupPortId:'IN04'","pickupPortId:i?'IN05':'IN04'");
for(const [k,src] of Object.entries(cases)){
 if(!src)throw Error(k);
 new Function('return '+src);
}
module.exports={boot,cases,plain};

