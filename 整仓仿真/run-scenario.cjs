"use strict";
const fs=require("node:fs");
const path=require("node:path");
const assert=require("node:assert/strict");
const os=require("node:os");
const {performance}=require("node:perf_hooks");
require("./warehouse-data.js");
require("./motion.js");
require("./simulation.js");
globalThis.CoPatrolScenarios=[];
for(const entry of fs.readdirSync(path.join(__dirname,"场景"))){
  if(entry.endsWith(".js"))require(path.join(__dirname,"场景",entry));
}
const scenarios=CoPatrolScenarios;
const D=WarehouseData;
const inletRates=D.inputs.map((_,index)=>D.inletRate(index));
assert(Math.abs(inletRates.reduce((sum,rate)=>sum+rate,0)-D.defaultInputRate)<1e-9);
assert.equal(D.outputs.length,D.outputRates.length);
assert.equal(D.outputs.length,D.outputShares.length);
assert.equal(new Set([...D.inputs,...D.outputs].map(p=>p.id)).size,D.inputs.length+D.outputs.length);
assert([...inletRates,...D.outputRates,...D.outputShares].every(value=>Number.isFinite(value)&&value>0));
const args=process.argv.slice(2);
const includeMetrics=args.includes("--metrics"), includeAudit=args.includes("--audit");
assert(!(includeMetrics&&includeAudit),"Run --metrics and --audit separately");
const [scenarioArg,secondsArg,policyArg,rateArg,seedArg,spatialVariant="dstar_lite",windowArg]=
  args.filter(arg=>arg!=="--metrics"&&arg!=="--audit");
const requested=scenarioArg||"normal", policy=policyArg||"nearby";
if(!scenarios.some(s=>s.id===requested)&&requested!=="all"){
  console.error("Use: node run-scenario.cjs <normal|checkout|double11|rescue|charge|all> [seconds] [nearby|home] [parcelsPerMinute] [seed] [dstar_lite|dijkstra_dstar] [commitWindowS] [--metrics|--audit]");
  process.exitCode=1;
}else{
  const seconds=secondsArg===undefined?null:Number(secondsArg);
  if(seconds!==null&&(!Number.isFinite(seconds)||seconds<=0))throw new Error("Invalid number of simulation seconds");
  assert(["nearby","home"].includes(policy),"Invalid post-delivery policy");
  const inputRate=rateArg===undefined?D.defaultInputRate:Number(rateArg);
  assert(Number.isFinite(inputRate)&&inputRate>0,"Invalid input rate");
  const seed=seedArg===undefined?null:Number(seedArg);
  if(seed!==null)assert(Number.isInteger(seed)&&seed>=0&&seed<=0xffffffff,"Invalid seed");
  assert(["dstar_lite","dijkstra_dstar"].includes(spatialVariant),"Invalid spatial algorithm");
  const commitWindowS=windowArg===undefined?undefined:Number(windowArg);
  assert(commitWindowS===undefined||Number.isFinite(commitWindowS)&&commitWindowS>0,"Invalid commitment window");
  const results=(requested==="all"?scenarios:scenarios.filter(s=>s.id===requested)).map(s=>{
    const limit=seconds??s.durationS;
    const config={...s,inputRate,nearbyDispatch:policy==="nearby",durationS:Math.max(s.durationS,limit),seed:seed??s.seed,
      spatialVariant,commitWindowS:commitWindowS??s.commitWindowS};
    if(includeMetrics)return measure(config,limit);
    if(includeAudit)return require("./scenario-audit.cjs").auditScenario(()=>run(config,limit));
    return run(config,limit);
  });
  process.stdout.write(JSON.stringify(results.length===1?results[0]:results,null,2)+"\n");
}
function percentile(sorted,fraction){
  return sorted.length?sorted[Math.ceil(sorted.length*fraction)-1]:null;
}
function timedCall(original,samples){
  return function(...args){
    const start=performance.now();
    const result=original.apply(this,args);
    samples.push(performance.now()-start);
    return result;
  };
}
function timeCalls(target,name,samples){
  const original=target[name];
  target[name]=timedCall(original,samples);
  return ()=>{target[name]=original};
}
function distribution(samples){
  const sorted=samples.slice().sort((a,b)=>a-b);
  return {count:sorted.length,totalMs:sorted.reduce((sum,ms)=>sum+ms,0),
    p50Ms:percentile(sorted,.50),p95Ms:percentile(sorted,.95)};
}
function measure(scenario,limit){
  const target=WarehouseSimulation.World.prototype;
  const reservations=WarehouseMotion.Reservations.prototype;
  const samples={schedule:[],dispatch:[],path:[],findPath:[],findBooking:[],checkout:[],
    reservationWhole:[],reservationPrepare:[],reservationPreparedTail:[],findPathCold:[],findPathRepair:[]};
  const originalFindPath=WarehouseMotion.findPath;
  let pathContext;
  const reportContext=kind=>{pathContext=kind};
  WarehouseMotion.findPath=function(from,to,type,extra,variant,options){
    pathContext=undefined;
    const start=performance.now();
    const result=originalFindPath(from,to,type,extra,variant,options,reportContext);
    const elapsed=performance.now()-start;
    samples.findPath.push(elapsed);
    if(pathContext)samples[pathContext].push(elapsed);
    return result;
  };
  const activeSchedule=[];
  const departureWaits=[];
  let waitingAtEnd=0;
  const originalCommit=target.commitBooking;
  target.commitBooking=function(vehicle,trip,label,booking){
    const startAtS=originalCommit.call(this,vehicle,trip,label,booking);
    if(trip.deliveryMission){
      departureWaits.push(Math.max(0,Math.min(startAtS,limit)-this.time));
      if(startAtS>limit)waitingAtEnd++;
    }
    return startAtS;
  };
  const planningCalls=()=>samples.dispatch.length+samples.path.length+samples.findBooking.length+
    samples.checkout.length+samples.reservationWhole.length+samples.reservationPrepare.length;
  const originalSchedule=target.schedule;
  target.schedule=function(){
    const before=planningCalls();
    const start=performance.now();
    const result=originalSchedule.call(this);
    const elapsed=performance.now()-start;
    samples.schedule.push(elapsed);
    if(planningCalls()>before)activeSchedule.push(elapsed);
    return result;
  };
  const reset=[
    timeCalls(target,"dispatch",samples.dispatch),
    timeCalls(target,"path",samples.path),
    timeCalls(target,"findBooking",samples.findBooking),
    timeCalls(target,"checkout",samples.checkout),
    timeCalls(reservations,"earliest",samples.reservationWhole)
  ];
  const originalPrepare=reservations.prepareEarliest;
  if(originalPrepare){
    const prepare=timedCall(originalPrepare,samples.reservationPrepare);
    reservations.prepareEarliest=function(...args){
      const findStart=prepare.apply(this,args);
      return findStart&&timedCall(findStart,samples.reservationPreparedTail);
    };
    reset.push(()=>{reservations.prepareEarliest=originalPrepare});
  }
  const start=performance.now();
  try{
    const business=run(scenario,limit,true);
    const wallMs=performance.now()-start;
    const timing=Object.fromEntries(Object.entries(samples).map(([name,values])=>[name,distribution(values)]));
    timing.activeSchedule=distribution(activeSchedule);
    const cpu=os.cpus();
    return {...business,metrics:{
      ...business.metrics,
      departureWait:{...secondsDistribution(departureWaits),waitingAtEnd,
        vehicleSeconds:departureWaits.reduce((sum,seconds)=>sum+seconds,0)},
      timing:{wallMs,...timing},
      environment:{node:process.version,platform:process.platform,arch:process.arch,osRelease:os.release(),
        cpu:cpu[0]?.model??null,logicalCpus:cpu.length}
    }};
  }finally{
    target.schedule=originalSchedule;
    WarehouseMotion.findPath=originalFindPath;
    target.commitBooking=originalCommit;
    for(const restore of reset)restore();
  }
}
function secondsDistribution(samples){
  const sorted=samples.slice().sort((a,b)=>a-b);
  return {count:sorted.length,p50S:percentile(sorted,.50),p95S:percentile(sorted,.95),maxS:sorted.at(-1)??null};
}
function backlogSample(timeS,{released,delivered,backlog,pending,reserved,onboard}){
  return {timeS,released,delivered,backlog,pending,reserved,onboard};
}
function backlogArea(orders,from,to){
  return orders.reduce((sum,order)=>sum+Math.max(0,
    Math.min(to,order.deliveredAtS??to)-Math.max(from,order.releaseAtS)),0);
}
function burstRecovery(orders,times,{from,to},limit){
  const target=limit<from?null:orders.filter(order=>
    order.releaseAtS<from&&(order.deliveredAtS??Infinity)>=from).length;
  if(limit<to)return {targetBacklog:target,status:"notYetObserved",elapsedS:null,timeS:null};
  let released=0, delivered=0;
  // Only delivery can take backlog below the target after the burst.
  for(let timeS=to;timeS<=limit;timeS=times[delivered]??Infinity){
    while(orders[released]?.releaseAtS<=timeS)released++;
    while(times[delivered]<=timeS)delivered++;
    if(released-delivered<=target)return {targetBacklog:target,status:"recovered",elapsedS:timeS-to,timeS};
  }
  return {targetBacklog:target,status:"notRecovered",elapsedS:null,timeS:null};
}
function businessMetrics(w,limit,timeline,result){
  const orders=w.orders.slice(0,w.orderIndex);
  const delivered=[];
  const unfinished=[];
  for(const order of orders){
    if(order.status==="delivered"){
      delivered.push(order.deliveredAtS-order.releaseAtS);
    }else{
      unfinished.push(Math.max(0,limit-order.releaseAtS));
    }
  }
  const burst=w.scenario.burst;
  const boundaries=burst?[["beforeBurst",0,burst.from],["burst",burst.from,burst.to],["afterBurst",burst.to,limit]]:
    [["full",0,limit]];
  const phases=boundaries.filter(([,from,to])=>from<to&&from<limit).map(([phase,fromS,end])=>{
    const toS=Math.min(end,limit);
    const inPhase=time=>time>=fromS&&(time<toS||(toS===limit&&time===toS));
    const released=orders.filter(order=>inPhase(order.releaseAtS)).length;
    const delivered=w.deliveryTimes.filter(inPhase).length;
    return {phase,fromS,toS,released,delivered,deliveredPerMinute:60*delivered/(toS-fromS),
      backlogAreaOrderS:backlogArea(orders,fromS,toS)};
  });
  return {
    delays:{delivered:secondsDistribution(delivered),unfinished:secondsDistribution(unfinished),
      unfinishedFraction:orders.length?unfinished.length/orders.length:null},
    throughput:{delivered:result.delivered,deliveredPerMinute:60*result.delivered/limit,phases},
    backlog:{areaOrderS:backlogArea(orders,0,limit),samples:timeline,
      burstRecovery:burst?burstRecovery(orders,w.deliveryTimes,burst,limit):null}
  };
}
function inspect(w){
  const D=WarehouseData, M=WarehouseMotion;
  const bodies=w.vehicles.map(v=>{
    const pose=w.pose(v), body=M.orientedBody(v.type,pose.at,pose.angle), {box}=body;
    assert(M.boxesClear([box]),v.id+" intersects the warehouse at "+w.time);
    if(D.transportProfiles[v.type])assert(D.cargoFits(D.transportProfiles[v.type],v.cargo),v.id+" exceeds payload");
    return {v,box,body};
  });
  for(const area of M.narrowAreas){
    const occupants=bodies.filter(x=>M.intersects(x.box,area.box));
    const jointRescue=area.id==="F-SVC"&&w.fault?.phase==="scheduled"&&occupants.length===2&&
      occupants.some(x=>x.v.id==="T-小"&&["towDrive","coupling","towing"].includes(w.pose(x.v).phase))&&
      occupants.some(x=>x.v.id===w.fault.v.id&&["fault","towed"].includes(x.v.phase));
    assert(occupants.length<=1||jointRescue,area.id+" has multiple occupants at "+w.time);
  }
  for(let i=0;i<bodies.length;i++){
    for(let j=i+1;j<bodies.length;j++){
      const a=bodies[i],b=bodies[j];
      assert(!M.bodiesOverlap(a.body,b.body),a.v.id+" and "+b.v.id+" overlap at "+w.time);
    }
  }
  const waiting=new Set();
  for(const [port,orders] of w.pending)for(const order of orders){
    assert(order.status==="waiting"&&order.carrier===null&&order.pickupPortId===port&&!waiting.has(order),
      "Invalid waiting entry "+order.id);
    waiting.add(order);
  }
  for(const order of w.orders.slice(0,w.orderIndex)){
    assert.equal(waiting.has(order),order.status==="waiting","Waiting queue mismatch for "+order.id);
    if(order.status==="reserved"||order.status==="onboard"){
      const carrier=w.byId.get(order.carrier);
      assert(carrier?.plan?.committedTo>0&&carrier.orderIds.includes(order.id),"Parcel bound without a committed prefix "+order.id);
      if(order.status==="onboard")assert(carrier.cargo.includes(order),"Lost onboard parcel "+order.id);
    }
    if(order.status==="delivered")assert(order.deliveredAtS>=order.releaseAtS,"Invalid delivery time "+order.id);
  }
  let stoppedAtPrefix=0;
  for(const v of w.vehicles){
    const plan=v.plan;
    if(!plan)continue;
    assert(plan.index<=plan.committedTo&&plan.committedTo<=plan.trip.events.length,
      v.id+" executed beyond its committed prefix at "+w.time);
    if(plan.stalled)assert(v.hold.length,v.id+" is stalled without a standing hold");
    const action=plan.trip.events[plan.index], boundary=plan.trip.events[plan.index-1];
    if(!action||!boundary||w.time<plan.start+boundary.t1-M.EPS)continue;
    const waitingForCommitment=plan.index===plan.committedTo;
    const waitingForStart=w.time<plan.start+action.t0-M.EPS;
    if(!waitingForCommitment&&!waitingForStart)continue;
    const pose=w.pose(v);
    assert.equal(pose.speed,0,v.id+" reports motion before its continuation can start");
    assert(M.same(pose.at,boundary.to),v.id+" left its committed boundary at "+w.time);
    const box=M.footprint(v.type,boundary.to,boundary.heading);
    const keys=w.bookings.blocks([box],[],0,0)[0].keys;
    const covered=keys.some(key=>w.bookings.cells.get(key)?.some(record=>{
      if(record.owner!==v.id||!record.box||record.t0>w.time+M.EPS||record.t1<=w.time)return false;
      return box.every((edge,index)=>index<2?record.box[index]<=edge+M.EPS:record.box[index]>=edge-M.EPS);
    }));
    assert(covered,v.id+" has no boundary occupancy at "+w.time);
    stoppedAtPrefix++;
  }
  return stoppedAtPrefix;
}
function run(scenario,limit,includeMetrics=false){
  const w=new WarehouseSimulation.World(scenario);
  let peakStoppedAtPrefix=0;
  const timeline=includeMetrics?[]:null;
  for(let t=0;t<=limit;t+=2){
    const current=w.advance(t);
    peakStoppedAtPrefix=Math.max(peakStoppedAtPrefix,inspect(w));
    if(timeline&&t%10===0)timeline.push(backlogSample(t,current));
  }
  w.advance(limit);
  peakStoppedAtPrefix=Math.max(peakStoppedAtPrefix,inspect(w));
  const result=w.summary();
  if(Number.isFinite(scenario.commitWindowS))assert.equal(result.commitWindowS,scenario.commitWindowS);
  if(timeline&&timeline.at(-1).timeS!==limit)timeline.push(backlogSample(limit,result));
  assert.equal(w.robots.length,50);
  assert.equal(w.tows.length,2);
  assert.equal(result.delivered,w.orders.filter(order=>order.status==="delivered").length);
  assert.equal(result.backlog,w.orders.filter(order=>["waiting","reserved","onboard"].includes(order.status)).length);
  assert.equal(result.pending,w.orders.filter(order=>order.status==="waiting").length);
  assert.equal(result.reserved,w.orders.filter(order=>order.status==="reserved").length);
  assert.equal(result.onboard,w.orders.filter(order=>order.status==="onboard").length);
  assert.equal(result.released,w.orderIndex);
  assert.equal(result.released,result.pending+result.reserved+result.onboard+result.delivered);
  assert.equal(result.deliveredInLastMinute,w.orders.filter(order=>
    order.status==="delivered"&&order.deliveredAtS>limit-60).length);
  if(scenario.checkoutS&&limit>=scenario.checkoutS){
    assert.equal(result.checkout,50);assert(w.robots.every(v=>v.meters>0));
  }
  if(scenario.fault&&limit>=scenario.durationS)assert.equal(result.repairs,1);
  if(scenario.initialBattery&&limit>=scenario.durationS){
    assert(result.charges>0);
    if(scenario.id==="charge")for(const id of Object.keys(scenario.initialBattery)){
      assert(w.byId.get(id).chargeCount>0,id+" did not complete charging");
    }
  }
  // The full-trip demo specifies fleet coverage. Short-window trials measure it.
  const checkDemoCoverage=!includeMetrics&&!Number.isFinite(w.windowS)&&limit>=scenario.durationS;
  if(checkDemoCoverage){
    assert(result.delivered>0);
    if(scenario.firstRound){
      assert.equal(result.activeRobots,w.robots.length,"Every transport robot must physically move");
      assert.equal(result.servedRobots,w.robots.length,"Every transport robot must deliver at least one parcel");
    }
  }
  if(checkDemoCoverage&&scenario.nearbyDispatch&&scenario.id==="normal"&&result.servedRobots===50){
    assert(result.localStops>0&&result.departuresFromStaging>0,"Delivery vehicles should continue from a staging bay");
  }
  return {scenario:scenario.id,policy:scenario.nearbyDispatch?"nearby":"home",spatialVariant:w.spatialVariant,
    seed:scenario.seed,inputRate:scenario.inputRate,...result,peakStoppedAtPrefix,
    ...(timeline?{metrics:businessMetrics(w,limit,timeline,result)}:{})};
}
