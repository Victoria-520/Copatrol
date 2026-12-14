const {boot,rig,cases:original,rep}=require('./run.cjs'),{probe}=require('./stress.cjs'),{setup,energy}=require('./other.cjs'),{two}=require('./coexist.cjs'),{bay,future}=require('./edges.cjs');
const obs=(on,m)=>bay(future(on,m)).replace('eta2b:true','eta2b:'+on);
const cases={futureOn:obs(true,'future'),futureOff:obs(false,'future'),current:obs(true,'live'),beforeRelease:obs(true,'soon'),noRecovery:obs(true,'disabled'),
 kWait:probe(rig('kWait','','receiver.phase="awaitingPrefix";receiver.prefixOrders=[];')),
 receiverMotion:probe(rig('realMotion','w.checkout(receiver);extra.newPlan=receiver.plan.label;extra.newUntil=receiver.plan.until;')),
 frozen:probe(rig('frozen','Object.defineProperty(o,"carrier",{value:o.carrier,writable:false});')),
 cancelled:probe(rig('cancelled','o.status="cancelled";')),
 stalled:probe(rig('stalled','','owner.plan={label:"locked",trip:new M.Trip(owner.type,owner.at,owner.heading),start:w.time,until:w.time+2,index:0};owner.plan.trip.stop(2,"checkout",[]);')),
 delayedBackup:probe(rig('delayed','','','return {...r,booking:{...r.booking,start:r.booking.start+1}};')),
 delayedStock:probe(original.normal.replace('w.time=1.5','w.time=288.5').replace('durationS:200','durationS:500')),
 oldLate:probe(original.normal.replace('w.time=1.5','w.time=278').replace('durationS:200','durationS:500')),
 onboard:probe(rig('onboard','','owner.cargo.push(o);o.status="onboard";').replace('c.schedule();\nconst winning','c.candidates=stockCandidates;c.schedule();\nconst winning')),
 energyNoSlot:energy.replace("0,120),ready","0,500),ready").replace('const after=car.energy;','return {detail,log,commit:result.length};const after=car.energy;'),
 deadlineClosed:probe(original.normal.replace('op.seal(r);','while(performance.now()<ctx.searchDeadline+1){}op.seal(r);')),
};
module.exports={boot,cases}
