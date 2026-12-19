"use strict";
// Seven groups ported to the current native engine from the 1214 audit.
// No historical engine assets or global Worker overrides are executed.
const A=require("node:assert/strict");
const {test}=require("node:test");
require("../cli/experiment-runner.cjs").loadEngine();
const {auditScenario}=require("../cli/scenario-audit.cjs");
const {World}=WarehouseSimulation, M=WarehouseMotion, D=WarehouseData;
const lane=WarehouseCoordinationEta2b;
const near=(a,b)=>A.ok(Math.abs(a-b)<1e-6,String(a)+" vs "+String(b));
const parcel=(id="one",releaseAtS=1,patch={})=>({
  id,releaseAtS,pickupPortId:"IN04",deliveryPortId:"OUT07",pickupS:2,dropoffS:2,
  eligibleTypes:["S"],dimensionsM:{length:.2,width:.1,height:.15},volumeM3:.003,weightKg:1,...patch
});
function makeWorld(options={}){
  const fleet=D.fleet.slice(),tows=D.towHomes.slice();
  D.fleet.splice(0,D.fleet.length,...[7.4,9.8].map((y,i)=>({id:"Q"+i,type:"S",x:4,y,heading:"east"})));
  D.towHomes.length=0;
  try{
    return new World({id:"audit-fixture",inputRate:0,warmupS:0,durationS:200,nearbyDispatch:false,
      prefixHorizonS:40,coordinationVariant:"combined",eta2b:true,lateRecovery04:true,
      coordinationJointTree:false,coordinationTraffic:false,coordinationLocalGuidance:false,
      orderRecords:[parcel()],budgetMode:"logical",logicalUnitsPerMs:1000,...options});
  }finally{D.fleet.splice(0,D.fleet.length,...fleet);D.towHomes.push(...tows);}
}
// Q0 has custody but Q1 can physically finish 2.955 s earlier. The original
// root candidate alone is controlled. Search, vehicle motion, recharge,
// booking and service execution use production code and logical time.
function fixture(options={}){
  const w=makeWorld(options);
  w.time=1.5;w.releaseOrders();w.nextSchedule=Infinity;
  const [o]=w.orders,[owner,spare]=w.robots,c=w.coordination;
  o.status="reserved";o.carrier=owner.id;owner.prefixOrders=[o];owner.orderIds=[o.id];
  owner.phase="awaitingPrefix";owner.destination=o.id;
  w.pending.set(o.pickupPortId,[]);
  const route=w.buildDelivery(owner,[o],false);
  const holds=w.robots.map(v=>{
    const t=w.buildDelivery(v,[o],false);
    return {owner:v.id,vehicleTypes:["S"],heading:t.heading,at:t.point};
  });
  w.scenario.verifiedPrefixHolds=holds;c.holds=holds;c.probeBlockers=()=>[];
  const native=c.candidates;
  c.candidates=function*(a,s,t,limit,...tail){
    if(this===c&&a.vehicle===owner&&s===a.state&&t===w.time&&o.status==="reserved"){
      const action=c.action(a,s,route,"fixture-native-route","service",route.seconds);
      if(action)yield action;
      return;
    }
    if(this===c&&(a.vehicle===spare||o.status==="reserved"))return;
    yield* native.call(this,a,s,t,limit,...tail);
  };
  return {w,c,o,owner,spare,route,cal:w.bookings,buckets:w.bookings.cells};
}
function runCase({options={},beforePublish,duringQuote}={}){
  const f=fixture(options),{w,c,o,spare,cal,buckets}=f;
  const quote=w.planDeliveryEnd;
  let quotes=0,ready=false,published=false;
  w.planDeliveryEnd=function(...args){
    const result=quote.apply(this,args);
    if(args[0]===spare){quotes++;duringQuote?.(f);}
    return result;
  };
  const open=c[lane.KEY];
  if(open)Object.defineProperty(c,lane.KEY,{configurable:true,value:ctx=>{
    const op=open(ctx);
    if(!op)return op;
    return {...op,publish:x=>{
      if(op.ready()){ready=true;beforePublish?.(f,ctx);}
      published=op.publish(x);
      return published;
    }};
  }});
  c.schedule();
  A.equal(w.bookings,cal);A.equal(w.bookings.cells,buckets);
  A.equal(cal._draft,null);
  if(beforePublish)A.ok(ready,"must exercise a sealed proposal");
  return {...f,quotes,ready,published};
}
function finish(f,who,time){
  const {o,w}=f,v=w.byId.get(who);
  A.ok(v.plan);
  A.equal(w.bookings.overlappingOwners([...w.tripEntries(v.plan.trip),...w.tripParking(v.plan.trip)],v.plan.start,v.id).size,0);
  A.equal(o.carrier,who);
  w.advance(v.plan.until,false);
  near(o.deliveredAtS,time);
  A.equal(o.status,"delivered");A.equal(w.metrics.delivered,1);
  A.equal(v.cargo.length,0);
}

test("1214 P0-1 · stock must not start after stale custody, battery loss or a new vehicle lock",()=>{
  for(const change of [
    ({o})=>{o.carrier=null;},
    ({o,spare})=>{o.carrier=spare.id;},
    ({owner})=>{owner.energy=2;},
    ({owner})=>{owner.orderIds=[];}
  ]){
    const f=runCase({beforePublish:change});
    A.equal(f.published,false);A.ok(!f.owner.plan&&!f.spare.plan);
    A.equal(f.w.metrics.delivered,0);
  }
  const f=runCase({beforePublish:({owner,w})=>{
    const trip=new M.Trip(owner.type,owner.at,owner.heading);
    trip.stop(3,"checkout",[]);
    owner.plan={trip,start:w.time,until:w.time+3,index:0,label:"LOCK"};
  }});
  A.equal(f.owner.plan.label,"LOCK");
  f.w.advance(4.5,false);
  A.equal(f.owner.phase,"awaitingPrefix");A.deepEqual(f.owner.orderIds,[f.o.id]);
  A.equal(f.o.status,"reserved");A.equal(f.o.carrier,"Q0");
  f.w.scenario.eta2b=false;
  f.c.schedule();
  finish(f,"Q0",29.258093705377927);
});

test("1214 P0-2 · changed OUT or service duration invalidates both quotes; invalid pickup/drop never writes",()=>{
  for(const patch of [{deliveryPortId:"OUT08"},{pickupS:100}]){
    const f=runCase({beforePublish:({o})=>Object.assign(o,patch)});
    A.equal(f.published,false);A.ok(!f.owner.plan&&!f.spare.plan);
    A.equal(f.o.status,"reserved");A.equal(f.w.metrics.delivered,0);
  }
  const {w,o,owner,spare}=fixture();
  const service=(car,kind,port)=>w.complete(car,{kind,order:o,port});
  A.throws(()=>service(spare,"pickup",o.pickupPortId),/取货/);
  A.throws(()=>service(owner,"pickup","IN01"),/取货/);
  A.equal(o.status,"reserved");A.equal(owner.cargo.length,0);
  service(owner,"pickup",o.pickupPortId);
  A.throws(()=>service(owner,"pickup",o.pickupPortId),/取货/);
  A.throws(()=>service(spare,"delivery",o.deliveryPortId),/交付/);
  A.throws(()=>service(owner,"delivery","OUT08"),/交付/);
  A.equal(o.status,"onboard");A.equal(owner.cargo.length,1);
});

test("1214 P1-1 · in-place booking changes reject a stale pair even with the same table object",()=>{
  const change=({cal,w})=>cal.add(cal.blocks([[160,160,161,161]],[],0,1),w.time,"X");
  for(const args of [{duringQuote:change},{beforePublish:change},{beforePublish:({spare})=>{spare.hold[0].t0+=.01;}}]){
    const f=runCase(args);
    A.equal(f.quotes,1);A.equal(f.published,false);
    finish(f,"Q0",26.258093705377927);
  }
  const crossed=runCase({duringQuote:({cal,w,route})=>{
    cal.add([w.tripEntries(route).find(r=>r.box&&r.t0>0)],w.time,"X");
  }});
  A.equal(crossed.published,false);A.ok(!crossed.owner.plan&&!crossed.spare.plan);
});
test("Draft rollback restores every bucket, tie order, prefix maximum and live parking under exceptions",()=>{
  const cal=new M.Reservations(),map=cal.cells,box=[0,1.5,2.5,3.2];
  const add=(start,end,id)=>cal.add(cal.blocks([box],["port"],0,end),start,id);
  const holds=add(0,Infinity,"Q");
  const other=add(1,4,"Y");add(1,2,"Z");
  const snapshot=[...map].map(([k,list])=>[k,list,list.slice()]);
  const rev=cal.revision;
  const stage=()=>{
    const draft=cal.beginDraft();
    try{
      cal.endHolds(holds,2);
      cal.removeRecords(new Set(other));add(6,3,"X");
      cal.add(cal.blocks([[50,60,51,61]],[],0,Infinity),6,"X");
      A.equal(cal.parkedBoxes(4).length,0);
      A.equal(cal.overlappingOwners(cal.blocks([box],[],0,1),50,"peer").size,0);
      A.throws(()=>cal.beginDraft(),/nested/);
    }finally{draft.rollback();}
    return draft;
  };
  const check=()=>{
    A.equal(cal.cells,map);A.equal(map.size,snapshot.length);A.equal(cal.revision,rev);
    for(const [key,list,original] of snapshot){
      A.equal(map.get(key),list);
      A.equal(list.length,original.length);
      original.forEach((r,i)=>A.equal(r,list[i]));
    }
    A.equal(cal.parkedBoxes(50)[0],box);
    A.ok(cal.overlappingOwners(cal.blocks([box],[],0,1),50,"peer").has("Q"));
  };
  const d=stage();check();
  A.throws(()=>d.publish(()=>{throw Error("reject");}),/reject/);check();
  A.equal(stage().publish(()=>false),false);check();
  const stale=stage();
  add(10,2,"peer");
  A.equal(stale.publish(),false);
  const ok=stage();A.equal(ok.publish(),true);A.equal(ok.publish(),false);
  A.equal(cal.cells,map);A.equal(cal.parkedBoxes(50).length,1);
  A.ok(holds.every(r=>r.t1===2));
});
test("1214 P1-3 · ordinary and joint-tree searches publish on the original calendar and keep unrelated caches",()=>{
  for(const tree of [false,true]){
    const {audit}=auditScenario(()=>{
      const f=runCase({options:{coordinationJointTree:tree},beforePublish:({c})=>{
        c.search.previous={paths:[{id:"other"},{id:"Q0"}]};
      }});
      A.equal(f.quotes,1);A.equal(f.published,true);
      A.deepEqual(f.c.search.previous.paths,[{id:"other"}]);
      A.ok(f.owner.hold.every(h=>h.t1===Infinity&&h.keys.every(k=>f.buckets.get(k).includes(h))));
      A.ok(f.spare.hold.every(h=>h.t0===f.spare.plan.until&&h.t1===Infinity));
      finish(f,"Q1",23.302921291584823);
      return {};
    });
    A.equal(audit.etaPublications,1);
    A.equal(audit.pickups,1);A.equal(audit.deliveries,1);
  }
  const disabled=runCase({options:{lateRecovery04:false}});
  A.equal(disabled.quotes,0);finish(disabled,"Q0",26.258093705377927);
  const expired=runCase({beforePublish:({w})=>w.budgetClock.tick(1e7)});
  A.equal(expired.published,false);A.ok(!expired.owner.plan&&!expired.spare.plan);
});

test("2B rejects nanosecond noise, missing spare coverage and new pickup lateness",()=>{
  const score=lane.makeFinalScore({deadlineFor:()=>100,approvedEarlyOutPoints:({dueS,outS})=>dueS-outS});
  const order=parcel(),rows=out=>[{order,out}];
  for(const t of [92,100,100.0000000005,121]){
    A.equal(score.approvedCompare(rows(t),rows(t-1e-9)),false);
  }
  A.equal(score.approvedCompare(rows(121),rows(116)),true);
  const {w,owner,spare,o}=fixture();
  const proposal=(at,out)=>({rows:[{out}],specs:[{start:0,trip:{events:[{t0:at,done:{kind:"pickup",order:o}}]}}]});
  const protectedPair=(start,out=50)=>lane.protectsCoverage(w,owner,spare,w.robots,o,proposal(5,out),proposal(start,40));
  A.equal(protectedPair(4),true);
  A.equal(protectedPair(120),false);
  owner.energy=22;
  A.equal(protectedPair(4),false);
  A.equal(protectedPair(4,302),true);
  owner.energy=95;spare.type="L";
  A.equal(protectedPair(4),false);
});
test("1214 P1-2 · charging wait can cross both the 10-point escape and 2-point charging floors",()=>{
  const {w,owner:v,o,route}=fixture();
  const ready=w.time+route.seconds;
  const costs=[];
  for(const dock of D.charges){
    const tail=new M.Trip(v.type,route.point,route.heading);
    w.approachCharger(tail,v,dock,[],true);
    if(!tail.valid)continue;
    const cost=w.predictEnergy(tail);
    tail.stop(80,"charging",[dock.id]);
    tail.move(dock.approach,D.transportProfiles[v.type].dockReverseMps,"chargeDrive",{reverse:true,resources:[dock.id]});
    if(tail.valid&&w.bookings.earliest(w.tripEntries(tail),ready,v.id,210)!==null)costs.push(cost);
  }
  A.ok(costs.length);
  v.energy=w.predictEnergy(route)+Math.min(...costs)+10.05;
  const probe=()=>w.prepareDeliveryPrefix(v,route,route.events.length,[o],
    {horizonS:40,deadlineMs:1e6,exactStart:w.time,joint:true});
  A.ok(probe(),"no queue");
  for(const d of D.charges)w.bookings.add(w.bookings.blocks([],[d.id],0,120),ready,"busy-"+d.id);
  A.equal(probe(),null,"wait drops escape reserve below 10");
  const empty=makeWorld({orderRecords:[]}),car=empty.robots[0];
  const approaches=D.charges.flatMap(d=>[true,false].map(avoid=>empty.buildCharge(car,d,avoid)))
    .filter(t=>t.valid).map(t=>empty.predictEnergy({events:t.events.slice(0,t.events.findIndex(e=>e.done?.kind==="charge"))}));
  A.ok(approaches.length>0);
  const before=car.energy=Math.min(...approaches)+2.05;
  for(const d of D.charges)empty.bookings.add(empty.bookings.blocks([],[d.id],0,120),0,"busy");
  A.equal(empty.charge(car),false);
  A.equal(before,car.energy);A.equal(car.plan,null);
});
test("1214 P1-2 · both queued and explicit wait debit exactly once; checkout still consumes service power",()=>{
  const w=makeWorld({orderRecords:[]}),v=w.robots[0];
  const before=v.energy;
  w.nextSchedule=Infinity;
  w.advance(.99,false);
  near(before-v.energy,.99*.003);
  const wait=new M.Trip(v.type,v.at,v.heading);
  wait.stop(10,"waiting",[]);
  near(w.predictEnergy(wait),.03);
  const slot=w.findBooking(v,wait);
  w.commitBooking(v,wait,"wait",slot);
  w.advance(slot.start+5,false);w.advance(slot.start+10,false);
  near(before-v.energy,slot.start*.003+.03);
  const check=new M.Trip(v.type,v.at,v.heading);
  check.stop(10,"checkout",[]);
  near(w.predictEnergy(check),.15);
});

function replay(batch,at,options){
  const w=makeWorld({id:"normal",inputRate:12,coordinationVariant:"baseline",nearbyDispatch:true,durationS:1200,
    orderRecords:batch.map(([release,port="OUT07",dt=60/9],i)=>parcel("A"+i,release,{deliveryPortId:port,dropoffS:dt})),...options});
  w.time=at;w.nextSchedule=Infinity;w.releaseOrders();
  const planner=w.planDeliveryEnd;
  let quotes=0;
  w.planDeliveryEnd=function(...args){quotes++;return planner.apply(this,args);};
  w.schedule();
  const calendar=JSON.stringify([...new Set([...w.bookings.cells.values()].flat())].map(r=>[r.owner,r.t0,r.t1,r.box,r.keys]));
  w.advance(at+300,false);
  const outs=w.orders.map(o=>o.deliveredAtS);
  A.equal(w.metrics.delivered,outs.filter(Number.isFinite).length);
  const penalties=w.orders.map(o=>WarehouseCoordinationScore.lateDeliveryPenalty(o.deliveredAtS-o.releaseAtS-300));
  return {outs,penalties,calendar,quotes};
}
test("1214 P1-4 · same-OUT must reject a rescue that increases the total penalty",()=>{
  const jobs=[[1],[213]];
  const off=replay(jobs,480,{etaSameOutDeadlineRescue:false});
  const on=replay(jobs,480,{etaSameOutDeadlineRescue:true});
  A.deepEqual(on,off);
  const [a,b]=on.outs;
  A.ok(b>513&&a<513);
  const penalty=WarehouseCoordinationScore.lateDeliveryPenalty;
  A.ok(penalty(b-301)+penalty(a-513)>on.penalties[0]+on.penalties[1]+38);
});
test("1214 P2 · old5 uses identical complete batches only; optional same-slot replay keeps all reservations",()=>{
  const compare=jobs=>{
    const off=replay(jobs,650,{old5SecondPenQuote:false,etaSameOutDeadlineRescue:false});
    const on=replay(jobs,650,{old5SecondPenQuote:true,old5EquivalentSlots:true,etaSameOutDeadlineRescue:false});
    A.equal(on.calendar,off.calendar);
    A.equal(on.quotes,off.quotes);
    A.equal(on.outs[0],off.outs[0]);
    return {off,on};
  };
  const different=compare([[1,"OUT07"],[2,"OUT08"],[3,"OUT10"],[4,"OUT06"]]);
  A.deepEqual(different.off.outs,different.on.outs);
  A.ok(different.off.outs.some(t=>!Number.isFinite(t)),"one dispatch does not reach all four");
  const {off,on}=compare([[1,"OUT08"],[386],[393]]);
  A.ok(on.outs.every(Number.isFinite)&&off.outs.every(Number.isFinite));
  const score=r=>r.penalties[1]+r.penalties[2];
  A.ok(score(on)<score(off));
  A.equal(score(on).toFixed(4),"23.5628");A.equal(score(off).toFixed(4),"29.1674");
  const mismatch=compare([[1,"OUT08"],[386,"OUT07",7],[393]]);
  A.deepEqual(mismatch.off.outs,mismatch.on.outs);
});

test("Charging search uses the calendar, respects an indefinite dock closure and leaves zero trial rows",()=>{
  const w=makeWorld({orderRecords:[]}),v=w.robots[0],dock=D.charges[0],cal=w.bookings;
  cal.add(cal.blocks([],[dock.id],0,Infinity),10,"closed");
  const request={vehicle:v,arrivalByDock:new Map([[dock.id,0]]),duration:16,exitTail:2,latestClear:120,docks:[dock]};
  const before=cal.revision;
  A.equal(WarehouseSimulation.calendarExactSchedule([request],w,12).assignments.size,0);
  const accepted=WarehouseSimulation.calendarExactSchedule([{...request,duration:7}],w,12);
  A.equal(accepted.assignments.size,1);
  A.equal(cal.revision,before);
  A.deepEqual(cal.cells.get("@"+dock.id).map(r=>r.owner),["closed"]);
});

test("Isolated task10 atomic stage rejects on deadline or exception with exact restoration",()=>{
  const {atomicYield}=require("../../experiments/task10-entry-yield/atomic-yield.js");
  const w=makeWorld({orderRecords:[]}),[A0,B]=w.robots,cal=w.bookings;
  const argumentsForPair={world:w,A:A0,B,aBatch:[],bBatch:[]};
  const digest=()=>JSON.stringify([...cal.cells].map(([k,a])=>[String(k),a]));
  const initial=digest();
  function trial({world,A}){
    A.plan={label:"test"};
    A.hold=world.bookings.add(world.bookings.blocks([[15,15,16,16]],[],0,Infinity),1,A.id);
    return {ok:true,thirdPartyUnchanged:true};
  }
  const failed=atomicYield(argumentsForPair,x=>{trial(x);throw new Error("stop");});
  A.equal(failed.reason,"candidate-exception");
  A.equal(digest(),initial);A.equal(A0.plan,null);
  let checks=0;
  A.equal(atomicYield(argumentsForPair,trial,{check:()=>++checks<3}).ok,false);
  A.equal(digest(),initial);A.equal(A0.plan,null);
  A.equal(atomicYield(argumentsForPair,trial).ok,true);
  A.equal(cal,w.bookings);A.equal(A0.plan.label,"test");
  A.ok(A0.hold[0].keys.every(key=>cal.cells.get(key).includes(A0.hold[0])));
});

test("The task10 scratch engine runs a synthetic pickup through OUT in both switch positions",()=>{
  const {spawnSync}=require("node:child_process"),p=require("node:path");
  const script=p.resolve(__dirname,"../../experiments/task10-entry-yield/stage.cjs");
  for(const mode of ["--on","--off"]){
    const result=spawnSync(process.execPath,[script,p.resolve(__dirname,"../engine"),"--prepare-only",mode],{encoding:"utf8"});
    if(result.error)throw result.error;
    A.equal(result.status,0,`Task10 scratch ${mode}: signal=${result.signal}\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
    const msg=result.stdout;
    A.match(msg,/Isolated synthetic smoke passed.+OUT/);
  }
});

function checkContinuation(margin, delay=0) {
  const {w,owner:v,o,route}=fixture({energyDefer15A:false});
  const first=new M.Trip(v.type,v.at,v.heading);
  first.stop(10,"checkout",[]);
  const slot=w.findBooking(v,first);
  A.ok(slot);near(slot.start,w.time);
  w.commitBooking(v,first,"positive-duration action",slot);
  v.plan.deliveryPrefix=true;
  const actionEnd=v.plan.until;
  const ready=actionEnd+delay+route.seconds;
  const costs=[];
  for(const dock of D.charges){
    const tail=new M.Trip(v.type,route.point,route.heading);
    w.approachCharger(tail,v,dock,[],true);
    if(!tail.valid)continue;
    const cost=w.predictEnergy(tail);
    // Test the actual charger approach without adding any reservations.
    tail.stop(80,"charging",[dock.id]);
    tail.move(dock.approach,D.transportProfiles[v.type].dockReverseMps,"chargeDrive",{reverse:true,resources:[dock.id]});
    if(tail.valid&&w.bookings.earliest(w.tripEntries(tail),ready,v.id,210)===ready)costs.push(cost);
  }
  A.ok(costs.length);
  const atEnd=w.predictEnergy(route)+Math.min(...costs)+10+margin;
  v.energy=w.predictEnergy(first)+atEnd;
  // The remaining action is already included in branchEnergy.
  const prepared=w.prepareContinuationAt(v,{branchIdx:1},route,route.events.length,[o],
    {horizonS:40,deadlineMs:1e6,exactStart:actionEnd+delay});
  w.advance(actionEnd,false);
  near(v.energy,atEnd);
  const live=w.prepareDeliveryPrefix(v,route,route.events.length,[o],
    {horizonS:40,deadlineMs:1e6,exactStart:actionEnd+delay,joint:true});
  return [Boolean(prepared),Boolean(live)];
}
test("In-transit recharging check charges only the gap after the current action",()=>{
  A.deepEqual(checkContinuation(.015),[true,true]);
  A.deepEqual(checkContinuation(-.001),[false,false]);
  A.deepEqual(checkContinuation(.003,2),[false,false]);
  A.deepEqual(checkContinuation(.009,2),[true,true]);
});
test("A waiting gap between certified prefixes stays visible to the audit and is cancellable",()=>{
  const {auditWorldSnapshot}=require("../cli/scenario-checks.cjs");
  const {w,owner:v,o,route}=fixture({energyDefer15A:false});
  const first=new M.Trip(v.type,v.at,v.heading);
  first.stop(10,"checkout",[]);
  w.commitBooking(v,first,"service",w.findBooking(v,first));v.plan.deliveryPrefix=true;
  const branch=v.plan.until, oldHold=v.hold;
  const prepared=w.prepareContinuationAt(v,{branchIdx:1},route,route.events.length,[o],
    {horizonS:40,deadlineMs:1e6,exactStart:branch+2});
  A.ok(prepared);A.ok(w.commitInTransitContinuation(v,prepared));
  A.equal(v.queuedPlan.prevHold,oldHold);
  const wait=oldHold[0];
  near(wait.t0,branch);near(wait.t1,branch+2);
  const snapshot=()=>auditWorldSnapshot(w,[o],{collect:true});
  A.ok(snapshot().passed,JSON.stringify(snapshot().violations.slice(0,1)));
  const draft=w.bookings.beginDraft();
  try{
    w.bookings.removeRecords(new Set([wait]));
    A.ok(snapshot().violations.some(x=>x.code==="missing_reservation"));
  }finally{draft.rollback();}
  A.ok(snapshot().passed);
  w.scenario.fault={robotId:v.id,atS:w.time};
  w.beginFault();
  A.equal(v.queuedPlan,null);A.equal(v.plan,null);
  for(const k of wait.keys)A.ok(!w.bookings.cells.get(k)?.includes(wait));
});
test("Reservation witness rejects edits to time, coverage, identity or bucket membership without a revision",()=>{
  const r=new M.Reservations(), box=M.footprint("S",[4,7.4],"east");
  const [first]=r.add(r.blocks([box],[],0,1),0,"X");
  r.add(r.blocks([box],[],0,1),1,"Y");
  const list=r.cells.get(first.keys[0]), fresh=r.witness(()=>true);
  A.equal(fresh(),true);
  A.equal(r.witness(()=>false),null);
  const t=first.t1;first.t1=.5;A.equal(fresh(),false);first.t1=t;
  const x=first.box[0];first.box[0]+=1;A.equal(fresh(),false);first.box[0]=x;
  const k=first.keys[0];first.keys[0]="illegal";A.equal(fresh(),false);first.keys[0]=k;
  list.reverse();A.equal(fresh(),false);list.reverse();
  list[0]={...first};A.equal(fresh(),false);list[0]=first;
  r.cells.set(k,list.slice());A.equal(fresh(),false);r.cells.set(k,list);
  A.equal(fresh(),true);
  const trial=r.beginDraft();
  r.endHolds([first],.5);
  A.equal(fresh(),false);trial.rollback();A.equal(fresh(),true);
  A.equal(trial.publish(),true);A.equal(fresh(),false);
});
