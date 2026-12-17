function initWarehouseRelay(){
"use strict";
const D=WarehouseData, M=WarehouseMotion;
class Relay{
  constructor(world){
    this.world=world;
    this.distances=new Map();
    const capacity=world.scenario.relayHubCapacity??3;
    const handoverS=world.scenario.relayHandoverS??2.0;
    if(!Number.isInteger(capacity)||capacity<0)throw new RangeError("Invalid relayHubCapacity");
    if(!Number.isFinite(handoverS)||handoverS<=M.EPS)throw new RangeError("Invalid relayHandoverS");
    this.hubCapacity=capacity;
    this.handoverS=handoverS;
    for(const dock of D.hubDocks){
      world.portMap.set(dock.id,{...dock,at:dock.port,edge:"N"});
    }
    world.pending.set("H01-O",[]);
    this.metrics={compared:0,selected:0,bufferRejected:0,deposited:0,retrieved:0,completed:0,hubWaitS:0,
      peakHubOccupancy:0,hubCapacity:this.hubCapacity,handoverS:this.handoverS};
  }
  hubOccupancy(){
    const w=this.world, seen=new Set();
    for(const [portId,queue] of w.pending){
      for(const job of queue){
        if(portId==="H01-O"||(job.leg===1&&job.deliveryPortId==="H01-I")){
          seen.add(job.parcel??job);
        }
      }
    }
    for(const v of w.robots){
      for(const job of v.cargo){
        if(job.leg===1&&job.deliveryPortId==="H01-I")seen.add(job.parcel??job);
      }
      for(const job of v.prefixOrders??[]){
        if(job.status==="reserved"&&((job.leg===1&&job.deliveryPortId==="H01-I")||(job.leg===2&&job.pickupPortId==="H01-O"))){
          seen.add(job.parcel??job);
        }
      }
    }
    return seen.size;
  }
  distance(type,from,to){
    const key=[type,from,to].join("/");
    if(!this.distances.has(key)){
      if(this.distances.size>=8192)this.distances.clear();
      this.distances.set(key,M.staticRouteDistance(type,from,to));
    }
    return this.distances.get(key);
  }
  visit(vehicle,port,arrivalS,workS){
    if(!Number.isFinite(arrivalS))return {done:Infinity,clear:Infinity};
    const approach=M.portApproach(port);
    const span=M.distance(approach,port.at)-D.nominal[vehicle.type].length/2-.30;
    const reverse=.30/D.transportProfiles[vehicle.type].dockReverseMps;
    const enter=span/.62+reverse, leave=span/.47+reverse;
    const duration=enter+workS+leave;
    const {bookings,scenario}=this.world;
    const slot=bookings.earliest(bookings.blocks([],[port.id],0,duration),arrivalS,vehicle.id,scenario.bookingHorizonS??210);
    const done=(slot??Infinity)+enter+workS;
    return {done,clear:done+leave};
  }
  compare(order){
    const occupancy=this.hubOccupancy();
    if(occupancy>=this.hubCapacity){
      return {directETA:Infinity,relayETA:Infinity,feeder:null,receiver:null,bufferFull:true,occupancy};
    }
    const w=this.world, port=id=>w.portMap.get(id);
    const source=port(order.pickupPortId), final=port(order.deliveryPortId);
    const inbound=port("H01-I"), outbound=port("H01-O");
    const cars=w.robots.filter(v=>!v.plan&&!v.prefixOrders&&!v.coordinationHomebound&&v.phase==="idle"&&v.energy>27&&
      !(w.scenario.fault?.robotId===v.id&&w.fault?.phase!=="done")&&w.canCarry(order,v)&&D.cargoFits(D.transportProfiles[v.type],[order]));
    const travel=(v,from,to,loaded)=>this.distance(v.type,from,M.portApproach(to))/D.movementSpeed(v.type,loaded?[order]:[]);
    let directETA=Infinity, relayETA=Infinity, feeder=null, receiver=null;
    const receivers=cars.map(v=>({v,toHub:travel(v,v.at,outbound,false),
      toFinal:travel(v,M.portApproach(outbound),final,true)}));
    for(const v of cars){
      const pickup=this.visit(v,source,w.time+travel(v,v.at,source,false),order.pickupS).clear;
      const from=M.portApproach(source);
      const direct=this.visit(v,final,pickup+travel(v,from,final,true),order.dropoffS).done;
      directETA=Math.min(directETA,direct);
      const ready=this.visit(v,inbound,pickup+travel(v,from,inbound,true),order.dropoffS).done+this.handoverS;
      if(ready>=relayETA)continue;
      for(const {v:next,toHub,toFinal} of receivers){
        if(next===v||ready+toHub+toFinal+order.pickupS+order.dropoffS>=relayETA)continue;
        const loaded=this.visit(next,outbound,ready+toHub,order.pickupS).clear;
        const finish=this.visit(next,final,loaded+toFinal,order.dropoffS).done;
        if(finish<relayETA){relayETA=finish;feeder=v.id;receiver=next.id}
      }
    }
    return {directETA,relayETA,feeder,receiver,bufferFull:false,occupancy};
  }
  release(order){
    const choice=this.compare(order);
    this.metrics.compared++;
    if(choice.bufferFull){
      this.metrics.bufferRejected++;
      return order;
    }
    if(!(choice.relayETA<choice.directETA))return order;
    this.metrics.selected++;
    order.relay={...choice};
    return {...order,parcel:order,leg:1,deliveryPortId:"H01-I"};
  }
  deposit(leg,vehicle){
    const w=this.world, parcel=leg.parcel;
    const readyAtS=w.time+this.handoverS;
    leg.status="delivered";
    parcel.status="waiting";parcel.carrier=null;
    parcel.relay.depositedAtS=w.time;
    parcel.relay.handoverS=this.handoverS;
    parcel.relay.readyAtS=readyAtS;
    parcel.relay.firstCarrier=vehicle.id;
    w.pending.get("H01-O").push({...parcel,parcel,leg:2,pickupPortId:"H01-O",releaseAtS:readyAtS,readyAtS});
    this.metrics.deposited++;
    this.metrics.peakHubOccupancy=Math.max(this.metrics.peakHubOccupancy,this.hubOccupancy());
  }
}
globalThis.WarehouseRelay={Relay};
if(typeof module==="object"&&module.exports)module.exports=globalThis.WarehouseRelay;
}
initWarehouseRelay();
