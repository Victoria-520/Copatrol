"use strict";

// This graph ranks tentative stops only. Live booking, swept geometry and charge
// checks still run on each proposed prefix on the existing World table.
function transitGuidance(world,ports,types,horizonS,{markUniqueServiceHolds=false}={}){
  const D=WarehouseData,M=WarehouseMotion;
  const available=world.bookings.parkedBoxes(world.time), byType=new Map();
  const uniqueServiceHolds=[];
  for(const type of types){
    const profile=D.transportProfiles[type], speed=profile.fullMps;
    const load={weightKg:profile.maxKg,volumeM3:profile.maxL/1000};
    const bays=world.scenario.verifiedPrefixHolds.filter(hold=>hold.heading==="east"&&hold.vehicleTypes.includes(type));
    const travel=bays.map(()=>Array(bays.length).fill(Infinity));
    // D* Lite maintains a separate search per destination.
    for(const [target,{at:to}] of bays.entries())for(const [source,{at:from}] of bays.entries()){
      if(source===target||M.distance(from,to)/speed>horizonS)continue;
      const route=M.findPath(from,to,type,available,world.spatialVariant,
        {heading:"east",goalHeading:"east",speed});
      const segment=new M.Trip(type,from,"east");
      segment.follow(route,speed,"returning",profile.turn90S);
      segment.turn("east","returning",profile.turn90S);
      if(segment.valid&&segment.seconds<=horizonS)travel[source][target]=segment.seconds;
    }
    const guide=new Map();
    for(const port of ports){
      const pickup=port.id.startsWith("IN"), index=D.outputs.indexOf(port);
      const item=pickup?{pickupS:6}:{dropoffS:60/D.outputRates[index]};
      const other={id:"trial-guidance",type};
      const costs=bays.map(({at})=>{
        const service=new M.Trip(type,at,"east");
        world.visit(service,other,port,[item],pickup,pickup?[]:[load],false);
        if(!service.valid||service.seconds>horizonS)return Infinity;
        world.drive(service,at,other,"returning",pickup?[load]:[],false,"east");
        service.turn("east","returning",profile.turn90S);
        return service.valid&&service.seconds<=horizonS?service.seconds:Infinity;
      });
      if(markUniqueServiceHolds){
        const serviceHolds=bays.filter((_,index)=>Number.isFinite(costs[index]));
        if(serviceHolds.length===1)uniqueServiceHolds.push({type,port:port.id,bay:serviceHolds[0].bay});
      }
      const finalized=new Set();
      while(true){
        let next=-1;
        for(let i=0;i<costs.length;i++){
          if(!finalized.has(i)&&costs[i]<(next<0?Infinity:costs[next]))next=i;
        }
        if(next<0)break;
        finalized.add(next);
        for(let i=0;i<costs.length;i++)costs[i]=Math.min(costs[i],travel[i][next]+costs[next]);
      }
      guide.set(port.id,costs);
    }
    byType.set(type,{bays,travel,guide});
  }
  const rank=(vehicle,port)=>{
    const {bays,travel,guide}=byType.get(vehicle.type);
    const costs=guide.get(port.id), speed=D.movementSpeed(vehicle.type,vehicle.cargo);
    const index=bays.findIndex(bay=>M.same(bay.at,vehicle.at));
    const ranking=[];
    for(const [target,bay] of bays.entries()){
      if(!Number.isFinite(costs[target])||(index>=0&&costs[target]>=costs[index]-M.EPS))continue;
      const step=index<0?M.distance(vehicle.at,bay.at)/speed:travel[index][target];
      if(step<=horizonS)ranking.push({at:bay.at,cost:step+costs[target]});
    }
    return ranking.sort((a,b)=>a.cost-b.cost);
  };
  return {rank,uniqueServiceHolds};
}
module.exports={transitGuidance};
