"use strict";

const waitKinds=["continuation","bookedAssignment","bookedContinuation"];

function waitingKind(vehicle,time){
  const plan=vehicle.plan;
  if(!plan&&vehicle.phase==="awaitingPrefix")return "continuation";
  if(plan?.deliveryPrefix&&time<plan.start){
    // A committed continuation retains its previous phase until that prefix completes.
    return vehicle.phase==="awaitingPrefix"?"bookedContinuation":"bookedAssignment";
  }
  return null;
}

class PrefixWaitMetrics{
  constructor(){
    this.totals=Object.fromEntries(waitKinds.map(kind=>[kind,{vehicleS:0,onboardVehicleS:0}]));
  }
  observe(vehicles,from,to){
    for(const v of vehicles){
      const kind=waitingKind(v,from);
      if(!kind)continue;
      const duration=(v.plan?Math.min(to,v.plan.start):to)-from;
      this.totals[kind].vehicleS+=duration;
      if(v.cargo.length)this.totals[kind].onboardVehicleS+=duration;
    }
  }
  report(vehicles,time){
    const result=Object.fromEntries(waitKinds.map(kind=>
      [kind,{...this.totals[kind],vehiclesAtEnd:0,onboardVehiclesAtEnd:0}]));
    for(const v of vehicles){
      const kind=waitingKind(v,time);
      if(!kind)continue;
      result[kind].vehiclesAtEnd++;
      if(v.cargo.length)result[kind].onboardVehiclesAtEnd++;
    }
    return result;
  }
}

module.exports={PrefixWaitMetrics};
