const {boot,rig,cases:old,base,engine}=require('./run.cjs'),{setup,energy,directOld,direct}=require('./other.cjs'),{probe}=require('./stress.cjs');
const onboard=setup+`
o.status='onboard';owner.cargo=[o];o.firstPickupStartS=1;
const key04=Symbol.for('copatrol.review04.aligned-active-native-round.v1'),key2=Symbol.for('copatrol.eta2b.closed-pair.v1');`;
function recovery(on,mode){
 return onboard+`
 w.scenario.eta2b=${on};w.scenario.coordinationFutureParkingRecovery=${mode!=='disabled'};
 const agent=c.agent(owner,[o],0), t=c.target(agent.state,agent);
 const action=[...c.candidates(agent,agent.state,w.time,performance.now()+200,[],t,true)][0];
 if(!action)throw Error('no service');
 const end=w.time+action.durationS;
 const obstacle=action.entries.find(e=>e.box&&e.t0>0&&!M.intersects(e.box,M.footprint(owner.type,owner.at,owner.heading))&&!M.intersects(e.box,M.footprint(receiver.type,receiver.at,receiver.heading)));
 const begin=${mode==='live'?'w.time':mode==='soon'?'w.time+obstacle.t0':'end+3'};
 const book=w.bookings;const [r]=book.add(book.blocks([obstacle.box],[],0,Infinity),begin,'X');
 const previous={versionKey:'normal',paths:[{id:owner.id,steps:[{action,startS:end+6}]}]};
 const ordinary=[...c.candidates(agent,agent.state,w.time,performance.now()+200,[],t,true)];
 const result=c.recoverFutureParking([agent],previous,'normal',()=>ordinary,performance.now()+200,()=>{});
 const plan=owner.plan;
 if(plan)w.advance(plan.until,false);
 return {ordinary:ordinary.length,attempted:!!action,begin,end,at:w.time,unchanged:r.t0===begin&&r.t1===Infinity,committed:result.length,out:o.deliveredAtS,recovery:c.metrics.futureParkingRecovery}
 })() `
}
function two(on){return onboard+`
 w.scenario.eta2b=${on};w.time=270;
 const b={...o,id:"two",releaseAtS:192,firstPickupStartS:undefined,status:'reserved',pickupPortId:'IN04',deliveryPortId:'OUT07'};
 w.orders.push(b);w.orderIndex=2;owner.prefixOrders.push(b);owner.orderIds.push('two');
 const history=[];const before=w.complete;w.complete=function(v,d){if(d)history.push([this.time,v.id,d.kind,d.order?.id]);return before.apply(this,arguments)};
 const steps=[];let lockSame=true;
 for(let i=0;i<7&&b.status!=='delivered';i++){w.schedule();const p=owner.plan;
 if(p){steps.push([p.start,p.until,p.trip.events.filter(e=>e.done).map(e=>[e.done.kind,e.done.order.id])]);w.advance(p.start+.1,false);w.schedule();lockSame&&=p===owner.plan;w.advance(p.until,false)}
 w.time+=.01;}
 return {history,steps,lockSame,bound04:!!c[key04],bound2:!!c[key2],published2:c.twoBAudit?.length,delivered:w.metrics.delivered,at:w.time}
 })()`}
function validity(dep,block){return setup+`
 const stat=WarehouseSimulation.energyDefer15A.stats;
 const agent=c.agent(owner,[o],0);
 const g=[...c.candidates(agent,agent.state,w.time,performance.now()+200,[],c.target(agent.state,agent),true)][0];
 const t=g.trip, before=[stat.defer,stat.nativeCalls];
 const p=w.prepareDeliveryPrefix(owner,t,t.events.length,[o],{joint:true,exactStart:w.time,horizonS:40,deadlineMs:performance.now()+200,dependsOnImmediateCharge:${dep},[Symbol.for("copatrol.15a.current-route-fence.v2")]:"native-group"});
 const calls=[stat.defer-before[0],stat.nativeCalls-before[1]];
 if(${block})w.bookings.add(w.bookings.blocks([],['IN04'],0,30),w.time,'X');
 const result=p?c.commit([{agent,prepared:p,action:g}],performance.now()+200,()=>{}):[];
 if(owner.plan)w.advance(owner.plan.until,false);
 return {calls,prepared:!!p,commit:result.length,status:o.status,out:o.deliveredAtS,at:w.time};
 })()`}
const locked=probe(rig('lock2',`const stay=new M.Trip(owner.type,owner.at,owner.heading);stay.stop(3,'checkout',['LOCK']);w.reserve(owner,stay,'LOCK');extra.oldEnd=owner.plan.until;
 const oldplan=owner.plan;const f=c.commit;c.commit=function(){const ret=f.apply(this,arguments);extra.lockKept=owner.plan===oldplan;extra.newEnd=owner.plan.until;extra.lockInCalendar=w.bookings.overlappingOwners(w.bookings.blocks([],['LOCK'],0,2),w.time,'other').has(owner.id);return ret}`));
const cases={locked,obstacleOn:recovery(true,'future'),obstacleOff:recovery(false,'future'),obstacleActive:recovery(true,'live'),obstacleSoon:recovery(true,'soon'),obstacleDisabled:recovery(true,'disabled'),pairOff:two(false),pairOn:two(true),defer:validity(false,false),deferBlock:validity(false,true),highDependent:validity(true,false),fault:probe(old.normal.replace("o.status='reserved';","w.scenario.fault={robotId:receiver.id,atS:150};o.status='reserved';")),backupActive:probe(old.normal.replace("o.status='reserved';","w.scenario.fault={robotId:receiver.id,atS:w.time};w.beginFault();o.status='reserved';")),
 energyTravel:energy.replace('return {log,detail','const chargeAt=w.time+car.plan.trip.events.find(e=>e.done?.kind==="charge").t0;const beforeStart=car.energy;w.advance(chargeAt,false);const metered=car.energy;return {metered,beforeStart,chargeAt,log,detail'),
};
module.exports={boot,cases,two,recovery,validity}
