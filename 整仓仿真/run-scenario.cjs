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
  console.error("Use: node run-scenario.cjs <normal|checkout|double11|rescue|charge|all> [seconds] [nearby|home] [parcelsPerMinute] [seed] [dstar_lite|dijkstra_dstar]");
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
  const results=(requested==="all"?scenarios:scenarios.filter(s=>s.id===requested)).map(s=>{
    const limit=seconds??s.durationS;
    const config={...s,inputRate,nearbyDispatch:policy==="nearby",durationS:Math.max(s.durationS,limit),seed:seed??s.seed,spatialVariant};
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
  for(const order of w.orders.slice(0,w.orderIndex)){
    if(order.status==="onboard")assert(w.byId.get(order.carrier)?.cargo.includes(order),"Lost onboard parcel "+order.id);
    if(order.status==="delivered")assert(order.deliveredAtS>=order.releaseAtS,"Invalid delivery time "+order.id);
  }
}
function run(scenario,limit){
  const w=new WarehouseSimulation.World(scenario);
  for(let t=0;t<=limit;t+=2){w.advance(t);inspect(w)}
  w.advance(limit);inspect(w);
  const result=w.summary();
  assert.equal(w.robots.length,50);
  assert.equal(w.tows.length,2);
  assert.equal(result.delivered,w.orders.filter(order=>order.status==="delivered").length);
  assert.equal(result.backlog,w.orders.filter(order=>["waiting","reserved","onboard"].includes(order.status)).length);
  assert.equal(result.pending,w.orders.filter(order=>order.status==="waiting").length);
  assert.equal(result.reserved,w.orders.filter(order=>order.status==="reserved").length);
  assert.equal(result.onboard,w.orders.filter(order=>order.status==="onboard").length);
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
    seed:scenario.seed,inputRate:scenario.inputRate,...result};
}
