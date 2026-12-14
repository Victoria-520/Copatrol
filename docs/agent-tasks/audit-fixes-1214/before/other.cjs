const {boot,fixture,engine,base,rig}=require('./run.cjs');
const small=fixture.split('w.time=1.5;')[0];
const alt=small.replace("id:'browser-2b-fixture',inputRate:0","id:'normal',inputRate:12").replace('durationS:200','durationS:1200').replace('nearbyDispatch:false','nearbyDispatch:true').replace("coordinationVariant:'combined'","coordinationVariant:'baseline'").replace('orderRecords:[{', 'orderRecords:[1,213].map((release,i)=>({').replace("id:'one',releaseAtS:1","id:'A'+i,releaseAtS:release").replace('dropoffS:2','dropoffS:60/9').replace('weightKg:1}]','weightKg:1}))');
function direct(on){return alt+`
 w.scenario.etaSameOutDeadlineRescue=${on};w.time=480;w.nextSchedule=Infinity;w.releaseOrders();w.schedule();
 const v=w.robots[0],t=v.plan.trip,pre=t.events.filter(e=>e.done?.kind==='delivery').map(e=>[e.done.order.id,v.plan.start+e.t1]);
 const table=w.bookings, snapshot=()=>JSON.stringify([...new Set([...table.cells.values()].flat())].map(r=>[r.t0,r.t1,r.owner,r.keys,r.box]));const before=snapshot();
 const trace=[],orig=w.complete;w.complete=function(v,d){if(d)trace.push([this.time,v.id,d.kind,d.order?.id]);return orig.apply(this,arguments)};
 w.advance(600,false);const penalty=d=>Math.min(d,10)+2*Math.max(0,Math.min(d,15)-10)+3*Math.max(0,Math.min(d,60)-15)+5*Math.max(0,Math.min(d,120)-60)+8*Math.max(0,d-120)+10*Math.min(1,Math.max(0,(d-2)/3));
 const final=w.orders.map(o=>({id:o.id,out:o.deliveredAtS,due:o.releaseAtS+300,late:Math.max(0,o.deliveredAtS-o.releaseAtS-300)}));
 return {pre,trace,final,delivered:w.metrics.delivered,calendar:before===snapshot(),penalty:final.reduce((s,x)=>s+penalty(x.late),0),late:final.filter(x=>x.late>0).length,controller:!!w.coordination}
})()`}
const setup=fixture.split('if(globalThis.fixtureWarm2b)')[0];
const energy=setup+`
const t=geom,car=owner,ready=w.time+t.seconds, docks=[];
for(const dock of D.charges){
 const tr=new M.Trip(car.type,t.point,t.heading);w.approachCharger(tr,car,dock,[],true);
 if(!tr.valid)continue;
 const drain=w.predictEnergy(tr);const tm=tr.seconds;
 tr.stop(80,'charging',[dock.id]);tr.move(dock.approach,D.transportProfiles[car.type].dockReverseMps,'chargeDrive',{reverse:true,resources:[dock.id]});
 if(tr.valid&&w.bookings.earliest(w.tripEntries(tr),ready,car.id,210)!=null)docks.push({dock:dock.id,drain,tm,tr});
}
docks.sort((a,b)=>a.drain-b.drain);
const best=docks[0];if(!best)throw Error('no route');
const used=w.predictEnergy(t),reserve=10,energy=best.drain+reserve+.05;car.energy=used+energy;
const s=w.bookings;
for(const d of D.charges)s.add(s.blocks([],[d.id],0,120),ready,'busy'+d.id);
const at=s.earliest(w.tripEntries(best.tr),ready,car.id,210);
const stats=WarehouseSimulation.energyDefer15A.stats,detail={};
const ask=(depend=false)=>{const start={n:stats.nativeCalls,d:stats.defer};const p=w.prepareDeliveryPrefix(car,t,t.events.length,[o],{horizonS:40,deadlineMs:performance.now()+200,exactStart:w.time,joint:true,dependsOnImmediateCharge:depend,[Symbol.for("copatrol.15a.current-route-fence.v2")]:"native-group",onReject:m=>detail.reject=m});return {p,calls:stats.nativeCalls-start.n,defer:stats.defer-start.d}};
const log=[];for(const [e,dep] of [[100,false],[100,true],[27.4,false],[energy+used,false]]){car.energy=e;const a=ask(dep);log.push({e,end:e-used,dep,calls:a.calls,defer:a.defer,prepared:!!a.p})}
const last=ask();const agent=c.agent(car,[o],0);
const result=last.p?c.commit([{agent,prepared:last.p,action:c.action(agent,agent.state,t,'test','service',1)}],performance.now()+200,()=>{}):[];
if(result.length)w.advance(ready,false);
const after=car.energy; const charge=w.charge(car),wait=car.plan?.start-w.time;
const actual=car.plan?.trip.events.filter(e=>e.state==='chargeDrive'&&e.t1<=car.plan.trip.events.find(u=>u.done?.kind==='charge').t0);
const arrival=after-w.predictEnergy({events:actual??[]});
if(charge)w.advance(car.plan.start,false);
return {log,detail,ready,out:o.deliveredAtS,after,committed:result.length,minDock:best.dock,minCost:best.drain,minTravelTime:best.tm,waitForMin:at-ready,withWait:energy-best.drain-(at-ready)*.003,charge,wait,afterWaiting:car.energy,actualDock:car.destination,arrival,arrivalWithWait:arrival-.003*wait}
})()`;
const directOld=alt.replace('[1,213]','[1,2,3,4]').replace("deliveryPortId:'OUT07'","deliveryPortId:['OUT07','OUT08','OUT10','OUT06'][i]")+`
 w.time=650;w.nextSchedule=Infinity;w.releaseOrders();const calls=[];const fn=w.dispatch;
 w.dispatch=function(v,x,y,z,second){const rec={id:v.id,second,quotes:[]};calls.push(rec);
 const pd=this.planDeliveryEnd;this.planDeliveryEnd=function(v,t,...args){const result=pd.apply(this,arguments);if(result)rec.quotes.push(t.events.filter(e=>e.done?.kind==='delivery').map(e=>e.done.order.id));return result};
 try{return fn.apply(this,arguments)}finally{rec.selected=v.orderIds.slice();this.planDeliveryEnd=pd}}
 w.schedule();w.advance(1100,false);return {calls,actual:w.orders.map(o=>[o.id,o.carrier,o.deliveredAtS]),controller:!!w.coordination}
})()`;
const series=['on','off','on','direct','off'].map((k,i)=>`(()=>{const result=${k==='direct'?direct(true):rig('test','','w.scenario.eta2b='+String(k==='on')+';')};return result})()`);
const cases={sameOff:direct(false),sameOn:direct(true),energy,old5:directOld,old5off:directOld.replace('w.time=650','w.scenario.old5SecondPenQuote=false;w.time=650'),...Object.fromEntries(series.map((s,i)=>['reinit'+i,s]))};
module.exports={boot,cases,setup,small,direct,energy,directOld}
