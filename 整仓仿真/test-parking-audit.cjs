"use strict";
const assert=require("node:assert/strict");
const {auditParking,parkedWarehouse,probePickup}=require("./parking-audit.cjs");
const D=WarehouseData, M=WarehouseMotion;

const world=parkedWarehouse();
const table=world.bookings;
const recordCount=()=>[...table.cells.values()].reduce((sum,records)=>sum+records.length,0);
const beforeCount=recordCount();
const result=auditParking(world,{includeParkedRobotEgress:true});
assert.equal(world.bookings,table);
assert.equal(recordCount(),beforeCount);
assert.equal(result.parkedBodies,world.vehicles.length);
assert.equal(result.results.length,D.stagingBays.length*Object.keys(D.transportProfiles).length*M.DIRECTIONS.length);

const passable=new Set(result.mainLinks.filter(link=>link.status==="passable"&&link.inBackbone).map(link=>link.id));
const verified=result.results.filter(pose=>pose.status==="verified");
assert(verified.length>0);
for(const {bay,type,heading,witness} of verified){
  assert(passable.has(witness.lane));
  const hold=result.verifiedPrefixHolds.find(hold=>hold.bay===bay&&hold.heading===heading);
  assert(hold.vehicleTypes.includes(type));
}
const south=result.results.find(pose=>pose.bay==="Q17"&&pose.type==="M"&&pose.heading==="east");
assert.equal(south.status,"verified");
assert(passable.has(south.witness.lane));
const east=result.results.find(pose=>pose.bay==="Q07"&&pose.type==="S"&&pose.heading==="east");
assert.equal(east.status,"verified");
assert(passable.has(east.witness.lane));
const largeAtEast=result.results.find(pose=>pose.bay==="Q07"&&pose.type==="L"&&pose.heading==="east");
assert.equal(largeAtEast.status,"mainLane");
const north=result.mainLinks.find(link=>link.id==="NW-N0");
assert.equal(north.status,"parkedVehicles");
assert(north.blockers.includes("R03"));
assert.equal(result.parkedRobotEgress.length,world.robots.length);
assert(result.parkedRobotEgress.every(robot=>robot.status==="verified"));
for(const id of ["R38","R40"]){
  const {witness}=result.parkedRobotEgress.find(robot=>robot.id===id);
  assert.equal(witness.method,"dstar_lite");
  assert(witness.narrowLanes.includes("S01"));
}
for(const pair of [{bay:"Q07",port:"IN08",type:"S"},{bay:"Q18",port:"IN09",type:"S"}]){
  const pickup=probePickup(world,result,pair);
  assert.equal(pickup.status,"available");
  assert(pickup.seconds>0);
}
assert.equal(recordCount(),beforeCount);

const parkedVehicle=D.fleet[0];
const [x,y]=east.at;
D.fleet[0]={...parkedVehicle,x,y,heading:east.heading};
const occupiedWorld=parkedWarehouse();
D.fleet[0]=parkedVehicle;
const occupied=auditParking(occupiedWorld);
const occupiedEast=occupied.results.find(pose=>pose.bay===east.bay&&pose.type===east.type&&pose.heading===east.heading);
assert.equal(occupiedEast.status,"parkedVehicles");
console.log("Parking geometry and egress regression passed.");
