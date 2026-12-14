const {boot,cases:old,rig,rep}=require('./run.cjs');
function probe(x){
 x=rep(x,'const winning=o.carrier===receiver.id?receiver:owner;',`
 const digest=()=>w.robots.map(v=>({id:v.id,phase:v.phase,label:v.plan?.label,ids:v.orderIds.slice(),start:v.plan?.start,energy:v.energy,mission:v.prefixOrders?.map(y=>y.id)}));
 const read=()=>({carrier:o.carrier,status:o.status,plans:digest(),del:w.metrics.delivered,at:w.time,first:o.firstPickupStartS});
 extra.first=read();extra.log=[];
 const winning=w.robots.find(q=>q.plan?.trip.deliveryMission)??owner;
 try{
 for(let i=0;i<5&&o.status!=='delivered';i++){
   const next=w.robots.filter(q=>q.plan).map(q=>q.plan.until);
   if(next.length)w.advance(Math.min(...next),false);
   extra.log.push(read());
   if(o.status!=='delivered'){w.time+=1.5;c.schedule();}
 }
 }catch(e){extra.error=e.message;extra.atError=read()}
 return {trace,extra,quotes,writer,marks,observed,out:o.deliveredAtS,deliveryCount:w.metrics.delivered,actualCarrier:o.carrier};
 `);
 if(x.includes('return op.step(best);'))x=rep(x,'return op.step(best);',`const ans=op.step(best);extra.progress??=[];extra.progress.push({at:'afterStep',tree:c.search.jointTrees.size,trans:c.search.transitions.size,trip:c.nextTripKey});return ans;`);
 x=rep(x,"writer=op.publish(v);",`extra.progress?.push({at:'beforePublish',tree:c.search.jointTrees.size,trans:c.search.transitions.size,trip:c.nextTripKey});writer=op.publish(v);`);
 return x;
}
const cases={
  control:probe(old.normal),
  nativeOpen:probe(old.native),
  nativeTree:probe(old.native.replace('coordinationJointTree:false','coordinationJointTree:true')),
  tree:probe(old.tree),
  lock:probe(rig('locked',`const stay=new M.Trip(owner.type,owner.at,owner.heading);stay.stop(3,'checkout',['LOCK']);extra.lockStart=w.reserve(owner,stay,"LOCK");extra.oldEnd=owner.plan.until;`)),
  owner:probe(old.ownerChanged),
  reassigned:probe(rig('reassign',`const edit={kind:'reassign',donor:owner,vehicle:receiver,order:o,orders:[o]};
 extra.valid=WarehouseCoordinationDispatch.valid(w,receiver,[o],edit);
 if(extra.valid){WarehouseCoordinationDispatch.accept(w,receiver,[o],edit);receiver.phase='awaitingPrefix'}`)),
  dest:probe(old.dest),
  battery:probe(rig('energy','owner.energy=1;')),
  realBackupLock:probe(rig('realBackup','w.checkout(receiver);extra.newLock=receiver.plan?.label;')),
  crossed:probe(old.earlyConflict),late:probe(old.lateConflict.replace('const t=w.bookings;','if(marks.length===1){const t=w.bookings;').replace('owner.id)];}writer','owner.id)];}}writer').replace('if(op.ready()){marks','if(op.ready()&&marks.length===0){marks')),
  expiry:probe(old.expired.replace('while(performance.now()<ctx.deadlineMs+1)','if(marks.length===1)while(performance.now()<ctx.deadlineMs+1)')),
  group:probe(old.normal.replace('op.seal(r);','op.seal({...r,paths:r.paths.slice()});')),
  noNativeOUT:probe(old.normal.replace('return op.step(best);','return op.step({...best,paths:best.paths.map(p=>({...p,steps:[]}))});')),
  alreadyStarted:probe(rig('start','','o.firstPickupStartS=1.499;')),
  noAltOut:probe(rig('alt','','','return {...r,trip:{...r.trip,events:r.trip.events.filter(e=>e.done?.kind!=="delivery")}};')),
  charging:probe(rig('charging','','receiver.energy=26;receiver.nextPlan=99;')),
};
module.exports={boot,cases,probe};

