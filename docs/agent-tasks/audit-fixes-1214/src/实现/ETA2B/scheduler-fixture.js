(()=>{
const M=WarehouseMotion,D=WarehouseData,World=WarehouseSimulation.World;
const fleet=D.fleet.slice(),tows=D.towHomes.slice(),ck=(a,m)=>{if(!a)throw Error(m);};
D.fleet.splice(0,D.fleet.length,{id:'Q0',type:'S',x:4,y:7.4,heading:'east'},{id:'Q1',type:'S',x:4,y:9.8,heading:'east'});
D.towHomes.splice(0,D.towHomes.length);
let w;try{
 w=new World({id:'browser-2b-fixture',inputRate:0,warmupS:0,durationS:200,nearbyDispatch:false,prefixHorizonS:40,
 coordinationVariant:'combined',eta2b:true,coordinationJointTree:false,coordinationTraffic:false,coordinationLocalGuidance:false,
 orderRecords:[{id:'one',releaseAtS:1,pickupPortId:'IN04',deliveryPortId:'OUT07',pickupS:2,dropoffS:2,
 eligibleTypes:['S'],dimensionsM:{length:.2,width:.1,height:.15},volumeM3:.003,weightKg:1}]});
} finally{D.fleet.splice(0,D.fleet.length,...fleet);D.towHomes.splice(0,D.towHomes.length,...tows);}
w.time=1.5;w.releaseOrders();w.nextSchedule=Infinity;
const [o]=w.orders,[base,alt]=w.robots;
const score=v=>w.buildDelivery(v,[o],false).events.find(e=>e.done?.kind==='delivery')?.t1;
const [owner,receiver]=score(base)>score(alt)?[base,alt]:[alt,base];
o.status='reserved';o.carrier=owner.id;owner.prefixOrders=[o];owner.orderIds=[o.id];owner.phase='awaitingPrefix';owner.destination=o.id;
w.pending.set(o.pickupPortId,[]);
const c=w.coordination,geom=w.buildDelivery(owner,[o],false);
const holds=[owner,receiver].map(v=>{const tr=w.buildDelivery(v,[o],false);return {owner:v.id,vehicleTypes:['S'],heading:tr.heading,at:tr.point};});
w.scenario.verifiedPrefixHolds=holds;c.holds=holds;c.probeBlockers=()=>[];
if(globalThis.fixtureWarm2b){
 // Controlled warm-state case: native read-only charge proof happens before
 // the measured round, on the same world and reservations, no order writes.
 const limit=performance.now()+200;
 for(const v of [owner,receiver]){
  const t=w.buildDelivery(v,[o],false),energy=v.energy-w.predictEnergy(t);
  ck(w.canRechargeFrom(v,t,[],w.time+t.seconds,energy,limit),'warm native charging fixture');
  // Read-only and fixed: populate the native route/footprint cache for
  // exactly the quoted destination and pose, without accepting a plan.
  for(const e of t.events)for(const box of e.boxes)w.footprintKeys.set(box,box.join(','));

 }
}

// Controlled source fixture: real native geometry for the stock incumbent.
// RollingSearch.plan, time slice, prepare, commit and movement stay real.
let rootCalls=0, nativeCalls=0, triedStock=0;let bestProof=null;const rawPlan=c.search.plan;c.search.plan=function(x){const result=rawPlan.call(this,x);bestProof=result?.paths?.map(p=>[p.id,p.steps.map(s=>s.action.trip?.events.filter(e=>e.done).map(e=>e.done.kind))]);return result;};
const stockCandidates=c.candidates;
c.candidates=function*(agent,state,time,limit,...rest){
 if(this===c&&agent.vehicle===owner)rootCalls++;
 if(this===c&&agent.vehicle===owner&&o.status==="reserved"&&state===agent.state&&time===w.time&&performance.now()<limit){
   const native=this.action(agent,state,geom,'controlled-native-original','service',geom.seconds);
   if(native){triedStock++;yield native;}
   return;
 }
 if(this===c&&agent.vehicle===receiver)return;
 if(this===c&&agent.vehicle===owner&&o.status==="reserved")return;
 nativeCalls++;yield* stockCandidates.call(this,agent,state,time,limit,...rest);
};
const key=Symbol.for('copatrol.eta2b.closed-pair.v1'), observed=[];let mutated=false,writer=null;
const original=c[key];
Object.defineProperty(c,key,{configurable:true,value:ctx=>{
 const op=original(ctx);
 return {step:best=>{const path=best.paths.find(p=>p.id===owner.id);const first=path&&c.firstStep(path);
   if(first&&observed.length<20)observed.push({event:'step',remaining:ctx.searchDeadline-performance.now(),
    routes:path.steps.map(x=>[x.action.kind,x.startS,x.endS,x.action.trip?.events.filter(e=>e.done).map(e=>e.done.kind)]),
    agents:ctx.agents.map(x=>x.id),available:ctx.available.map(x=>x.id)});
   return op.step(best);},
  seal:r=>{op.seal(r);observed.push({event:'seal',ready:op.ready(),remaining:ctx.deadlineMs-performance.now()});},
  publish:v=>{
    if(globalThis.fixtureMutate2b&&!mutated&&op.ready()){
      const table=w.bookings;
      table.add(table.blocks([[160,160,161,161]],[],0,1),w.time,'fixture-same-table-reservation');
      ck(table===w.bookings,'mutation must retain the same object');
      mutated=true;
    }
    writer=op.publish(v);
    return writer;
   },ready:op.ready};
}});
c.schedule();
const winning=o.carrier===receiver.id?receiver:owner;
ck(winning.plan,'Neither 2B nor the original committed');
const planBefore=winning.plan.trip.events.filter(e=>e.done).map(e=>e.done.kind);const staged=Boolean(c.twoBAudit?.length),activated=Boolean(c[Symbol.for('copatrol.eta2b.closed-pair.v1')]);
for(let seg=0;seg<6&&o.status!=='delivered';seg++){
 const plan=winning.plan;if(!plan)break;
 for(const e of plan.trip.events.slice()){w.time=plan.start+e.t1;w.updateVehicle(winning);}
 if(o.status!=='delivered'){w.time+=1e-6;c.schedule();}
}
return {activated,mutated,writer,observed,rootCalls,nativeCalls,triedStock,bestProof,planBefore,stats:{v:c.metrics.validationFailures,r:c.metrics.rejections},staged,out:o.deliveredAtS,stockPhysicallyDelivered:winning===owner&&o.status==='delivered',
 backupPhysicallyDelivered:winning===receiver&&o.status==='delivered',fence15A:Boolean(WarehouseSimulation.energyDefer15A),
 nativeFallback:!staged};
})()
