"use strict";
function initPrefixParking(){
  const D=WarehouseData, M=WarehouseMotion;
  const parking=globalThis.WarehouseCoordinationParking||
    (typeof require==="function"?require("../../engine/coordination-parking.js"):null);
  function auditParking(world,options){
    const provider=globalThis.WarehouseCoordinationParking||parking;
    if(!provider?.auditParking)throw new Error("WarehouseCoordinationParking.auditParking is required");
    return provider.auditParking(world,options);
  }
  function tripBoxes(trip){
    return trip.events.flatMap(action=>action.boxes);
  }
  function probePickup(world,audit,{bay,port,type}){
    const hold=audit.verifiedPrefixHolds.find(hold=>hold.bay===bay&&hold.heading==="east"&&
      hold.vehicleTypes.includes(type));
    const order=D.makeOrders("normal",world.scenario.seed,300,world.scenario.inputRate).find(order=>
      order.pickupPortId===port&&order.eligibleTypes.includes(type));
    if(!hold||!order)return {bay,port,type,status:"fixtureUnavailable"};
    const profile=D.transportProfiles[type];
    const vehicle={id:null,type,at:hold.at,heading:hold.heading};
    const trip=new M.Trip(type,hold.at,hold.heading);
    world.visit(trip,vehicle,world.portMap.get(port),[order],true,[],false);
    world.drive(trip,hold.at,vehicle,"stagingDrive",[order],false,hold.heading);
    trip.turn(hold.heading,"stagingDrive",profile.turn90S);
    if(!trip.valid)return {bay,port,type,status:"noVisitRoute"};
    const otherBays=audit.verifiedPrefixHolds.filter(other=>other.bay!==bay).flatMap(other=>
      other.vehicleTypes.map(type=>M.footprint(type,other.at,other.heading)));
    if(!M.boxesClear(tripBoxes(trip),otherBays))return {bay,port,type,status:"otherStagingPose"};
    const entries=[...world.tripEntries(trip),...world.tripParking(trip)];
    const start=world.bookings.earliest(entries,world.time,null,0);
    if(start!==world.time)return {bay,port,type,status:"occupiedTimeWindow"};
    return {bay,port,type,status:"available",order:order.id,seconds:trip.seconds};
  }
  function parkedWarehouse(){
    class ParkedWorld extends WarehouseSimulation.World{
      schedule(){}
    }
    return new ParkedWorld({id:"parkingAudit",name:"Parking geometry",durationS:0,inputRate:12,seed:20261111});
  }
  return {auditParking,parkedWarehouse,probePickup};
}
if(typeof module==="object"&&module.exports)module.exports=initPrefixParking;
