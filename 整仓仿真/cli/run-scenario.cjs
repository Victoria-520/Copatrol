// @ts-check
"use strict";
const fs=require("node:fs");
const path=require("node:path");
const assert=require("node:assert/strict");
const os=require("node:os");
const {readOrders,inspect}=require("./scenario-checks.cjs");
const {performance}=require("node:perf_hooks");
const args=process.argv.slice(2);
const mapArg=args.find(arg=>arg.startsWith("--map="))?.slice(6);
require("./experiment-runner.cjs").reloadEngineForMap(mapArg);
globalThis.CoPatrolScenarios=[];
for(const entry of fs.readdirSync(path.join(__dirname,"..","场景"))){
  if(entry.endsWith(".js"))require(path.join(__dirname,"..","场景",entry));
}
const scenarios=CoPatrolScenarios;
const D=WarehouseData;
const inletRates=D.inputs.map((_,index)=>D.inletRate(index));
assert(Math.abs(inletRates.reduce((sum,rate)=>sum+rate,0)-D.defaultInputRate)<1e-9);
assert.equal(D.outputs.length,D.outputRates.length);
assert.equal(D.outputs.length,D.outputShares.length);
assert.equal(new Set([...D.inputs,...D.outputs].map(p=>p.id)).size,D.inputs.length+D.outputs.length);
assert([...inletRates,...D.outputRates,...D.outputShares].every(value=>Number.isFinite(value)&&value>0));
const includeMetrics=args.includes("--metrics"), includeAudit=args.includes("--audit");
assert(!(includeMetrics&&includeAudit),"Run --metrics and --audit separately");
const options=args.filter(arg=>arg.startsWith("--"));
const valueOf=name=>options.find(arg=>arg.startsWith(name+"="))?.slice(name.length+1);
const drainArg=valueOf("--drain"), ordersFile=valueOf("--orders-csv");
const drainS=drainArg===undefined?null:Number(drainArg);
const coordinationVariant=valueOf("--coordination")??"baseline";
const prefixArg=valueOf("--prefix-horizon"), budgetArg=valueOf("--coordination-budget-ms");
const coordinationLocalGuidance=!args.includes("--no-lllg"), coordinationTraffic=!args.includes("--no-ltm");
assert(options.every(arg=>["--metrics","--audit","--no-lllg","--no-ltm"].includes(arg)||
  ["--map=","--drain=","--orders-csv=","--coordination=","--prefix-horizon=","--coordination-budget-ms="].some(flag=>arg.startsWith(flag))),
  "Unknown scenario option");
assert(["baseline","combined"].includes(coordinationVariant),"Invalid coordination algorithm");
assert(coordinationVariant==="combined"||(prefixArg===undefined&&budgetArg===undefined&&coordinationLocalGuidance&&coordinationTraffic),
  "Coordination settings require --coordination=combined");
assert(drainS===null||(includeMetrics&&Number.isFinite(drainS)&&drainS>0),"Use --metrics with a positive --drain=<seconds>");
assert(ordersFile!=="","Provide a path for --orders-csv");
const [scenarioArg,secondsArg,policyArg,rateArg,seedArg,spatialVariant="dstar_lite"]=args.filter(arg=>!arg.startsWith("--"));
const orderRecords=ordersFile===undefined?null:readOrders(ordersFile);
const requested=scenarioArg||"normal", policy=policyArg||"nearby";
if(!scenarios.some(s=>s.id===requested)&&requested!=="all"){
  console.error("Use: node cli/run-scenario.cjs <normal|double11|sustained_peak|all> [seconds] [nearby|home] [parcelsPerMinute] [seed] [dstar_lite|dijkstra_dstar] [--metrics|--audit] [--orders-csv=file] [--drain=seconds] [--coordination=baseline|combined] [--prefix-horizon=seconds] [--coordination-budget-ms=milliseconds] [--no-lllg] [--no-ltm]");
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
  const results=(requested==="all"?scenarios:scenarios.filter(s=>s.id===requested)).map(s=>{
    const limit=seconds??s.durationS;
    const config={...s,inputRate:rateArg===undefined?(s.inputRate??inputRate):inputRate,nearbyDispatch:policy==="nearby",durationS:Math.max(s.durationS,limit),
      seed:seed??s.seed,spatialVariant,orderCutoffS:limit,orderRecords,coordinationVariant,
      prefixHorizonS:prefixArg===undefined?undefined:Number(prefixArg),
      coordinationBudgetMs:budgetArg===undefined?undefined:Number(budgetArg),coordinationLocalGuidance,coordinationTraffic};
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
  /** @type {{kind?:"findPathRepair"|"findPathCold"}} */
  const context={};
  function reportContext(kind){
    if(kind==="findPathCold"||kind==="findPathRepair")context.kind=kind;
  }
  WarehouseMotion.findPath=function(from,to,type,extra,variant,options){
    context.kind=undefined;
    const start=performance.now();
    const result=originalFindPath(from,to,type,extra,variant,options,reportContext);
    const elapsed=performance.now()-start;
    samples.findPath.push(elapsed);
    if(context.kind)samples[context.kind].push(elapsed);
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
  const originalReviewPair=target.reviewDirectPairPublication;
  target.reviewDirectPairPublication=function(bookings,rows){
    const prior=originalReviewPair.call(this,bookings,rows), atS=this.time;
    return ()=>{
      for(const {booking} of rows){
        departureWaits.push(Math.max(0,Math.min(booking.start,limit)-atS));
        if(booking.start>limit)waitingAtEnd++;
      }
      prior?.();
    };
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
    target.reviewDirectPairPublication=originalReviewPair;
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
    firstPickup:w.pickupSummary(),
    delays:{delivered:secondsDistribution(delivered),unfinished:secondsDistribution(unfinished),
      unfinishedFraction:orders.length?unfinished.length/orders.length:null},
    throughput:{delivered:result.delivered,deliveredPerMinute:60*result.delivered/limit,phases},
    backlog:{areaOrderS:backlogArea(orders,0,limit),samples:timeline,
      burstRecovery:burst?burstRecovery(orders,w.deliveryTimes,burst,limit):null}
  };
}
function run(scenario,limit,includeMetrics=false){
  const w=new WarehouseSimulation.World({...scenario,budgetMode:"logical"});
  const timeline=includeMetrics?[]:null;
  for(let t=0;t<=limit;t+=2){
    const current=w.advance(t);
    inspect(w);
    if(timeline&&t%10===0)timeline.push(backlogSample(t,current));
  }
  w.advance(limit);inspect(w);
  const result=w.summary();
  if(timeline&&timeline.at(-1).timeS!==limit)timeline.push(backlogSample(limit,result));
  assert.equal(w.robots.length,D.fleet.length);
  assert.equal(w.tows.length,D.towHomes.length);
  assert.equal(result.delivered,w.orders.filter(order=>order.status==="delivered").length);
  assert.equal(result.backlog,w.orders.filter(order=>["waiting","reserved","onboard"].includes(order.status)).length);
  assert.equal(result.pending,w.orders.filter(order=>order.status==="waiting").length);
  assert.equal(result.reserved,w.orders.filter(order=>order.status==="reserved").length);
  assert.equal(result.onboard,w.orders.filter(order=>order.status==="onboard").length);
  assert.equal(result.deliveredInLastMinute,w.orders.filter(order=>
    order.status==="delivered"&&order.deliveredAtS>limit-60).length);
  if(scenario.checkoutS&&limit>=scenario.checkoutS){
    assert.equal(result.checkout,D.fleet.length);assert(w.robots.every(v=>v.meters>0));
  }
  if(scenario.fault&&limit>=scenario.durationS)assert.equal(result.repairs,1);
  if(scenario.initialBattery&&limit>=scenario.durationS){
    assert(result.charges>0);
    if(scenario.id==="charge")for(const id of Object.keys(scenario.initialBattery)){
      assert(w.byId.get(id).chargeCount>0,id+" did not complete charging");
    }
  }
  // The demo expects fleet coverage. Algorithm comparisons report it as an outcome.
  if(!includeMetrics&&limit>=scenario.durationS&&w.coordinationVariant==="baseline"){
    assert(result.delivered>0);
    if(scenario.firstRound){
      assert.equal(result.activeRobots,w.robots.length,"Every transport robot must physically move");
      assert.equal(result.servedRobots,w.robots.length,"Every transport robot must deliver at least one parcel");
    }
  }
  if(!includeMetrics&&scenario.nearbyDispatch&&scenario.id==="normal"&&limit>=scenario.durationS&&D.stagingBays.length&&result.servedRobots===D.fleet.length){
    assert(result.localStops>0&&result.departuresFromStaging>0,"Delivery vehicles should continue from a staging bay");
  }
  const metrics=timeline?businessMetrics(w,limit,timeline,result):null;
  if(metrics&&drainS!==null){
    // Keep the cutoff score fixed. Continue on exactly the released orders.
    let clearedAtS=result.backlog===0?limit:null;
    w.scenario={...w.scenario,durationS:limit+drainS};
    for(let next=limit;clearedAtS===null&&next<limit+drainS;){
      next=Math.min(next+2,limit+drainS);
      w.advance(next,false);
      inspect(w);
      if(w.metrics.released===w.metrics.delivered)clearedAtS=w.deliveryTimes.at(-1)??limit;
    }
    metrics.drain={clearedAtS,extraSeconds:clearedAtS===null?null:Math.max(0,clearedAtS-limit),
      observedUntilS:clearedAtS??w.time,remaining:w.metrics.released-w.metrics.delivered};
  }
  return {budgetMode:w.budgetClock.mode,scenario:scenario.id,policy:scenario.nearbyDispatch?"nearby":"home",spatialVariant:w.spatialVariant,
    seed:scenario.seed,inputRate:scenario.orderRecords?null:scenario.inputRate,orderSource:scenario.orderRecords?"recorded":"synthetic",
    coordinationVariant:w.coordinationVariant,...result,...(metrics?{metrics}:{}),
    ...(w.coordinationMetrics?{coordination:w.coordinationMetrics}:{})};
}
