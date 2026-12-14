'use strict';
const fs=require('fs'),vm=require('vm'),path=require('path'),crypto=require('crypto');
const dir=process.env.INPUT||'input',get=p=>fs.readFileSync(dir+'/实现/'+p,'utf8');
const engine=n=>get('Windows已核引擎/'+n+'.js')+'\n';
const base=['warehouse-data','motion','coordination','coordination-parking','coordination-score','coordination-dispatch','coordination-relay','coordination-world'].map(engine).join('');
const asset=get('ETA2B/warehouse-04-eta2b.opt-in.js');
const fixture=get('ETA2B/scheduler-fixture.js');
const boot=base+asset+'\ninitWarehouse04();\n'+engine('simulation');
const key='Symbol.for("copatrol.eta2b.closed-pair.v1")';
const rep=(s,a,b)=>{if(s.split(a).length!==2)throw Error('anchor '+a);return s.replace(a,()=>b)};
function rig(name,inject='',early='',other=''){
 let src=rep(fixture,"if(globalThis.fixtureWarm2b)",'if(true)');
 src=rep(src,'const stockCandidates=',`let trace=[],quotes=0,marks=[],extra={};const orig=w.complete;w.complete=function(v,d){if(d)trace.push([this.time,v.id,d.kind,d.order?.id,d.order?.carrier,d.port,d.order?.deliveryPortId]);return orig.apply(this,arguments)};
 const pd=w.planDeliveryEnd;w.planDeliveryEnd=function(...args){const r=pd.apply(this,args);if(args[0]===receiver){quotes++;extra.quote=r?.booking?.start+ (r?.trip.events.find(e=>e.done?.kind==="delivery")?.t1??0); ${other}}return r};
 ${early}
 const stockCandidates=`);
 src=rep(src,'writer=op.publish(v);',`if(op.ready()){marks.push('beforePublish');${inject}}writer=op.publish(v);extra.writerAt=performance.now()-ctx.started;extra.post={plans:w.robots.map(x=>[x.id,!!x.plan]),carrier:o.carrier};`);
 src=rep(src,"ck(winning.plan,'Neither 2B nor the original committed');",`extra.immediate=w.robots.map(x=>[x.id,x.phase,x.plan?.start,x.orderIds.slice()]);extra.carrier=o.carrier;extra.m15=WarehouseSimulation.energyDefer15A.stats.defer;
 if(!winning.plan){extra.noFirstPlan=true;w.time+=1.5;c.schedule();extra.next=o.carrier;}
 if(!winning.plan)return {name:${JSON.stringify(name)},observed,writer,marks,quotes,trace,extra,delivered:w.metrics.delivered};`);
 src=rep(src,'return {activated,mutated,writer','return {name:'+JSON.stringify(name)+',marks,quotes,trace,extra,delivered:w.metrics.delivered,activated,mutated,writer');
 return src;
}
const cases={
 normal:rig('normal'),
 off:rig('off','','w.scenario.eta2b=false;'),
 same:rig('same','const t=w.bookings;t.add(t.blocks([[160,160,161,161]],[],0,1),w.time,"X");extra.same=t===w.bookings;'),
 cell:rig('cell','receiver.hold[0].t0+=.01;'),
 commitment:rig('commitment','receiver.orderIds.push("new");receiver.nextPlanPending=true;'),
 pickup:rig('pickup','o.firstPickupStartS=w.time;'),
 ownerChanged:rig('ownerChanged','o.carrier=receiver.id;'),
 locked:rig('locked','owner.plan={trip:new M.Trip(owner.type,owner.at,owner.heading),start:w.time,until:w.time+3,index:0,label:"LOCK"};owner.plan.trip.stop(3,"checkout",[]);extra.lock=owner.plan;'),
 dest:rig('dest','o.deliveryPortId="OUT08";'),
 expired:rig('expired','while(performance.now()<ctx.deadlineMs+1){}'),
 missing:rig('missing','','','return null;'),
 quoteTimeout:rig('quoteTimeout','','','const end=performance.now()+26;while(performance.now()<end){}'),
 earlyTable:rig('earlyTable','','','const t=w.bookings;t.add(t.blocks([[160,160,161,161]],[],0,1),w.time,"X");extra.same=t===w.bookings;'),
 earlyConflict:rig('earlyConflict','','','const t=w.bookings;const row=w.tripEntries(geom).find(e=>e.box&&e.t0>0);t.add([row],w.time,"X");extra.same=t===w.bookings;extra.baseConflict=[...t.overlappingOwners(w.tripEntries(geom),w.time,owner.id)];'),
 lateConflict:rig('lateConflict','const t=w.bookings;const row=w.tripEntries(geom).find(e=>e.box&&e.t0>0);t.add([row],w.time,"X");extra.baseConflict=[...t.overlappingOwners(w.tripEntries(geom),w.time,owner.id)];'),
 stockBetter:rig('stockBetter').replace('score(base)>score(alt)','score(base)<score(alt)'),
 tree:rig('tree').replace('coordinationJointTree:false','coordinationJointTree:true'),
 native:rig('native','','').replace('c.schedule();\nconst winning','c.candidates=stockCandidates;c.schedule();\nconst winning')
};
function machine(b=boot){const ctx=vm.createContext({performance,TextEncoder,console});vm.runInContext(b,ctx);return src=>vm.runInContext(src,ctx)}
function show(x){console.log(x.name,x.quotes,x.writer,x.observed?.find(e=>e.event==='seal')?.ready,x.out,x.extra?.noFirstPlan,x.error?.slice(0,220)||'')}
if(require.main===module){const run=machine(); const out=[];for(const [name,src] of Object.entries(cases)){let x;try{x=run(src)}catch(e){x={name,error:e.stack}}out.push(x);show(x)}fs.writeFileSync('node.json',JSON.stringify(out,null,2))}
module.exports={cases,boot,machine,base,asset,engine,fixture,show,rep,rig};

