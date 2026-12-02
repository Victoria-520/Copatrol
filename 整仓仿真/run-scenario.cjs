"use strict";
const fs=require("node:fs");
const path=require("node:path");
const assert=require("node:assert/strict");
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
const requested=process.argv[2]||"normal";
if(!scenarios.some(s=>s.id===requested)&&requested!=="all"){
  console.error("Use: node run-scenario.cjs <normal|checkout|double11|rescue|charge|all> [seconds] [nearby|home] [parcelsPerMinute] [seed] [dstar_lite|dijkstra_dstar] [commitWindowS]");
  process.exitCode=1;
}else{
  const seconds=process.argv[3]===undefined?null:Number(process.argv[3]);
  if(seconds!==null&&(!Number.isFinite(seconds)||seconds<=0))throw new Error("Invalid number of simulation seconds");
  const policy=process.argv[4]||"nearby";
  assert(["nearby","home"].includes(policy),"Invalid post-delivery policy");
  const inputRate=process.argv[5]===undefined?D.defaultInputRate:Number(process.argv[5]);
  assert(Number.isFinite(inputRate)&&inputRate>0,"Invalid input rate");
  const seed=process.argv[6]===undefined?null:Number(process.argv[6]);
  if(seed!==null)assert(Number.isInteger(seed)&&seed>=0&&seed<=0xffffffff,"Invalid seed");
  const spatialVariant=process.argv[7]??"dstar_lite";
  assert(["dstar_lite","dijkstra_dstar"].includes(spatialVariant),"Invalid spatial algorithm");
  const commitWindowS=process.argv[8]===undefined?undefined:Number(process.argv[8]);
  assert(commitWindowS===undefined||Number.isFinite(commitWindowS)&&commitWindowS>0,"Invalid commitment window");
  const results=(requested==="all"?scenarios:scenarios.filter(s=>s.id===requested)).map(s=>{
    const limit=seconds??s.durationS;
    const config={...s,inputRate,nearbyDispatch:policy==="nearby",durationS:Math.max(s.durationS,limit),seed:seed??s.seed,
      spatialVariant,commitWindowS:commitWindowS??s.commitWindowS};
    return run(config,limit);
  });
  process.stdout.write(JSON.stringify(results.length===1?results[0]:results,null,2)+"\n");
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
    if(plan.stalled)assert(plan.hold&&plan.hold.length,v.id+" is stalled without a standing hold");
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
function run(scenario,limit){
  const w=new WarehouseSimulation.World(scenario);
  let peakStoppedAtPrefix=0;
  for(let t=0;t<=limit;t+=2){
    w.advance(t);
    peakStoppedAtPrefix=Math.max(peakStoppedAtPrefix,inspect(w));
  }
  w.advance(limit);
  peakStoppedAtPrefix=Math.max(peakStoppedAtPrefix,inspect(w));
  const result=w.summary();
  if(Number.isFinite(scenario.commitWindowS))assert.equal(result.commitWindowS,scenario.commitWindowS);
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
  if(limit>=scenario.durationS){
    assert(result.delivered>0);
    if(scenario.firstRound){
      assert.equal(result.activeRobots,w.robots.length,"Every transport robot must physically move");
      assert.equal(result.servedRobots,w.robots.length,"Every transport robot must deliver at least one parcel");
    }
  }
  if(scenario.nearbyDispatch&&scenario.id==="normal"&&limit>=scenario.durationS&&result.servedRobots===50){
    assert(result.localStops>0&&result.departuresFromStaging>0,"Delivery vehicles should continue from a staging bay");
  }
  return {scenario:scenario.id,policy:scenario.nearbyDispatch?"nearby":"home",spatialVariant:w.spatialVariant,
    seed:scenario.seed,inputRate:scenario.inputRate,...result,peakStoppedAtPrefix};
}
