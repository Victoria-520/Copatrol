function initWarehouseRelay(){
"use strict";
const D=WarehouseData, M=WarehouseMotion;
class Relay{
  constructor(world){
    this.world=world;
    this.distances=new Map();
    for(const dock of D.hubDocks){
      world.portMap.set(dock.id,{...dock,at:dock.port,edge:"N"});
    }
    world.pending.set("H01-O",[]);
    this.metrics={compared:0,selected:0,deposited:0,retrieved:0,completed:0,hubWaitS:0};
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
      const ready=this.visit(v,inbound,pickup+travel(v,from,inbound,true),order.dropoffS).done;
      if(ready>=relayETA)continue;
      for(const {v:next,toHub,toFinal} of receivers){
        if(next===v||ready+toHub+toFinal+order.pickupS+order.dropoffS>=relayETA)continue;
        const loaded=this.visit(next,outbound,ready+toHub,order.pickupS).clear;
        const finish=this.visit(next,final,loaded+toFinal,order.dropoffS).done;
        if(finish<relayETA){relayETA=finish;feeder=v.id;receiver=next.id}
      }
    }
    return {directETA,relayETA,feeder,receiver};
  }
  release(order){
    const choice=this.compare(order);
    this.metrics.compared++;
    if(!(choice.relayETA<choice.directETA))return order;
    this.metrics.selected++;
    order.relay={...choice};
    return {...order,parcel:order,leg:1,deliveryPortId:"H01-I"};
  }
  deposit(leg,vehicle){
    const w=this.world, parcel=leg.parcel;
    leg.status="delivered";
    parcel.status="waiting";parcel.carrier=null;
    parcel.relay.depositedAtS=w.time;parcel.relay.firstCarrier=vehicle.id;
    w.pending.get("H01-O").push({...parcel,parcel,leg:2,pickupPortId:"H01-O"});
    this.metrics.deposited++;
  }
}
globalThis.WarehouseRelay={Relay};
}
initWarehouseRelay();
