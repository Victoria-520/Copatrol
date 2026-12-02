"use strict";
const assert=require("node:assert/strict");
const {performance}=require("node:perf_hooks");
require("./warehouse-data.js");
require("./motion.js");
require("./simulation.js");

const D=WarehouseData, M=WarehouseMotion, Base=WarehouseSimulation.World;
const [policy="adaptive",secondsArg="300",seedArg="20261111",rateArg="8"]=process.argv.slice(2);
const seconds=Number(secondsArg), seed=Number(seedArg), rate=Number(rateArg);
assert(["regret","earliest","forecast","adaptive"].includes(policy),"Expected regret, earliest, forecast or adaptive");
assert(Number.isFinite(seconds)&&seconds>0&&Number.isInteger(seed)&&seed>=0&&seed<=0xffffffff&&Number.isFinite(rate)&&rate>0);
const horizonS=30, budgetMs=200;
const holds=[5.6,7.4,9.8,13.45,16.0,19.85,23.8,27].map(y=>[4.12,y]);
const vehicleTypes=["S","M"];
D.fleet.splice(0,D.fleet.length,...[holds[2],holds[4]].map(([x,y],i)=>
  ({id:"P"+(i+1),type:vehicleTypes[i],x,y,heading:"east"})));
D.towHomes.length=0;
const initialOrders=D.makeOrders;
D.makeOrders=(mode,parcelSeed,duration,inputRate)=>
  initialOrders(mode,parcelSeed,duration,inputRate).filter(order=>order.eligibleTypes.includes("M"))
    .map((order,i)=>{
      const pickupPortId=i%3===0?"IN05":"IN04", deliveryPortId=i%4<2?"OUT08":"OUT07";
      const output=D.outputs.findIndex(port=>port.id===deliveryPortId);
      return {...order,id:"T"+(i+1),pickupPortId,deliveryPortId,dropoffS:60/D.outputRates[output]};
    });

const verifiedPrefixHolds=holds.map(at=>({at,heading:"east",vehicleTypes}));
for(const at of holds){
  const body=M.footprint("M",at,"east");
  assert(body[0]>=3.6&&M.boxesClear([body]));
  const otherBodies=holds.filter(point=>point!==at).map(point=>M.footprint("M",point,"east"));
  const trip=new M.Trip("M",at,"east");
  const p=D.transportProfiles.M;
  trip.follow([at,[1.8,at[1]]],p.emptyMps,"pickupDrive",p.turn90S);
  assert(trip.valid&&trip.events.every(e=>M.boxesClear(e.boxes,otherBodies)),"Fixture hold blocks egress");
}

function approachPoint(port){
  const heading={N:"north",E:"east",S:"south",W:"west"}[port.edge];
  return port.at.map((axis,i)=>axis-1.62*M.V[heading][i]);
}
const cycleMs=[], activeCycleMs=[], selections=[];
let timeouts=0, forecastCycles=0;
class Trial extends Base{
  forecastPort(v,port,arrival,cargo,duration){
    const p=D.transportProfiles[v.type];
    const approach=1.62-D.nominal[v.type].length/2-.30;
    const dock=.30/p.dockReverseMps;
    const entry=approach/Math.min(.62,D.movementSpeed(v.type,cargo))+dock;
    const release=entry+duration+dock+approach/.47;
    const demand=this.bookings.blocks([],[port.id],0,release);
    const waitLimit=this.scenario.bookingHorizonS??210;
    const start=this.bookings.earliest(demand,arrival,v.id,waitLimit);
    return {unloadedAt:(start??arrival+waitLimit)+entry+duration,endAt:(start??arrival+waitLimit)+release};
  }
  deliveryForecast(v,order,trip,pickup,needsService){
    const booking=this.findBooking(v,trip,{searchSeconds:horizonS-trip.seconds});
    if(!booking)return Infinity;
    const inlet=this.portMap.get(order.pickupPortId),outlet=this.portMap.get(order.deliveryPortId);
    let elapsed=booking.start+trip.seconds;
    if(!pickup&&!needsService)return elapsed-this.time;
    const pickupApproach=approachPoint(inlet),deliveryApproach=approachPoint(outlet);
    let distanceToOutlet=M.distance(trip.point,deliveryApproach);
    if(pickup&&needsService){
      const arrival=elapsed+M.distance(trip.point,pickupApproach)/D.movementSpeed(v.type,[]);
      elapsed=this.forecastPort(v,inlet,arrival,[],order.pickupS).endAt;
      distanceToOutlet=M.distance(pickupApproach,deliveryApproach);
    }
    const arrival=elapsed+distanceToOutlet/D.movementSpeed(v.type,[order]);
    return this.forecastPort(v,outlet,arrival,[order],order.dropoffS).unloadedAt-this.time;
  }
  serviceCandidates(v,order,pickup,deadlineMs,useForecast){
    const inlet=this.portMap.get(order.pickupPortId), outlet=this.portMap.get(order.deliveryPortId);
    const port=pickup?inlet:outlet;
    const base=new M.Trip(v.type,v.at,v.heading);
    this.visit(base,v,port,[order],pickup,v.cargo,false);
    const nearby=[...holds].sort((a,b)=>M.distance(a,port.at)-M.distance(b,port.at));
    const candidates=[];
    const p=D.transportProfiles[v.type], cargoAfter=pickup?[order]:[];
    const parked=this.bookings.parkedBoxes(this.time,[v.id]);
    const offer=(trip,estimate,needsService)=>{
      const estimatedDeliveryS=useForecast?this.deliveryForecast(v,order,trip,pickup,needsService):estimate;
      if(Number.isFinite(estimatedDeliveryS))
        candidates.push({order,vehicle:v,trip,estimatedDeliveryS,actionCount:trip.events.length});
    };
    if(base.valid&&base.seconds<horizonS)for(const at of nearby){
      if(candidates.length===2||performance.now()>=deadlineMs)break;
      if(base.seconds+M.distance(at,base.point)/D.movementSpeed(v.type,cargoAfter)>horizonS||
        parked.some(box=>M.intersects(M.footprint(v.type,at,"east"),box)))continue;
      const trip=Object.assign(new M.Trip(v.type,base.point,base.heading),base,{events:base.events.slice()});
      this.drive(trip,at,v,pickup?"deliveryDrive":"returning",cargoAfter,false,"east");
      trip.turn("east","returning",p.turn90S);
      if(!trip.valid||trip.seconds>horizonS)continue;
      const estimatedDeliveryS=pickup?trip.seconds+M.distance(at,outlet.at)/D.movementSpeed(v.type,cargoAfter)
        +order.dropoffS:trip.seconds;
      offer(trip,estimatedDeliveryS,false);
    }
    if(candidates.length)return candidates;
    const remaining=M.distance(v.at,port.at), speed=D.movementSpeed(v.type,v.cargo);
    for(const at of nearby){
      if(candidates.length===2||performance.now()>=deadlineMs)break;
      if(M.distance(at,port.at)>=remaining-1||M.distance(v.at,at)/speed>horizonS||
        parked.some(box=>M.intersects(M.footprint(v.type,at,"east"),box)))continue;
      const trip=new M.Trip(v.type,v.at,v.heading);
      this.drive(trip,at,v,pickup?"pickupDrive":"deliveryDrive",v.cargo,false,"east");
      trip.turn("east","returning",p.turn90S);
      if(!trip.valid||trip.seconds>horizonS)continue;
      const finalLeg=pickup?M.distance(at,outlet.at)/D.movementSpeed(v.type,[order])+order.pickupS:0;
      const estimatedDeliveryS=trip.seconds+M.distance(at,port.at)/speed+order.dropoffS+finalLeg;
      offer(trip,estimatedDeliveryS,true);
    }
    return candidates;
  }
  schedule(){
    const start=performance.now(), deadlineMs=start+budgetMs;
    let active=false;
    this.bookings.cleanup(this.time);
    try{
      const limits={horizonS,deadlineMs};
      const waiting=[...this.pending.values()].flat();
      const useForecast=policy==="forecast"||(policy==="adaptive"&&waiting.length<=this.robots.length*1.5);
      for(const v of this.robots){
        if(v.phase!=="awaitingPrefix"||v.plan)continue;
        active=true;
        const [order]=v.prefixOrders;
        const offers=this.serviceCandidates(v,order,order.status==="reserved",deadlineMs,useForecast);
        for(const {trip,actionCount} of offers){
          if(this.commitDeliveryPrefix(v,trip,actionCount,[order],limits)!==null)break;
        }
      }
      const ready=this.robots.filter(v=>v.phase==="idle"&&!v.plan);
      const orders=waiting.sort((a,b)=>a.releaseAtS-b.releaseAtS).slice(0,5);
      const offers=[];
      for(const order of orders){
        for(const v of ready){
          if(performance.now()>=deadlineMs)break;
          if(!D.cargoFits(D.transportProfiles[v.type],[order]))continue;
          active=true;
          offers.push(...this.serviceCandidates(v,order,true,deadlineMs,useForecast));
        }
      }
      if(active&&useForecast)forecastCycles++;
      if(policy==="regret"){
        const selected=this.commitRegretDelivery(offers,limits);
        if(selected)selections.push({order:selected.order.id,vehicle:selected.vehicle.id,atS:this.time});
      }else{
        offers.sort((a,b)=>a.estimatedDeliveryS-b.estimatedDeliveryS||a.order.releaseAtS-b.order.releaseAtS);
        for(const {order,vehicle,trip,actionCount} of offers){
          if(this.commitDeliveryPrefix(vehicle,trip,actionCount,[order],limits)===null)continue;
          selections.push({order:order.id,vehicle:vehicle.id,atS:this.time});
          break;
        }
      }
    }finally{
      const elapsed=performance.now()-start;
      cycleMs.push(elapsed);
      if(active)activeCycleMs.push(elapsed);
      if(elapsed>=budgetMs)timeouts++;
    }
  }
}

const scenario={id:"western-prefix-trial",name:"Western aisle prefix trial",seed,
  durationS:seconds,inputRate:rate,verifiedPrefixHolds};
const wallStart=performance.now(), w=new Trial(scenario);
function check(){
  const [first,second]=w.robots;
  const boxes=w.robots.map(v=>{
    const pose=w.pose(v);return M.orientedBody(v.type,pose.at,pose.angle);
  });
  assert(boxes.every(body=>M.boxesClear([body.box])));
  assert(!M.bodiesOverlap(...boxes));
  for(const v of [first,second]){
    assert(D.cargoFits(D.transportProfiles[v.type],v.cargo));
    assert(v.cargo.every(order=>order.carrier===v.id&&order.status==="onboard"));
    if(v.plan)assert(v.plan.until-v.plan.start<=horizonS+M.EPS);
  }
}
for(let t=0;t<=seconds;t+=.5){w.advance(t,false);check();}
w.advance(seconds,false);check();
const released=w.orders.slice(0,w.orderIndex), delivered=released.filter(o=>o.status==="delivered");
const remaining=released.filter(order=>order.status!=="delivered");
assert.equal(w.metrics.delivered,delivered.length);
assert.equal(w.metrics.released,released.length);
assert.equal(remaining.length,w.summary().backlog);
for(const order of remaining){
  if(order.status==="waiting")assert(w.pending.get(order.pickupPortId).includes(order)&&order.carrier===null);
  else{
    const owner=w.byId.get(order.carrier);
    assert(owner?.prefixOrders?.includes(order)&&["reserved","onboard"].includes(order.status));
    assert.equal(owner.cargo.includes(order),order.status==="onboard");
  }
}
function measure(values){
  const sorted=values.slice().sort((a,b)=>a-b);
  const quantile=p=>sorted.length?sorted[Math.ceil(sorted.length*p)-1]:null;
  return {count:sorted.length,total:values.reduce((sum,value)=>sum+value,0),p50:quantile(.5),p95:quantile(.95)};
}
const deliveryDelay=measure(delivered.map(o=>o.deliveredAtS-o.releaseAtS));
const unfinishedAge=measure(remaining.map(o=>w.time-o.releaseAtS));
console.log(JSON.stringify({policy,seed,inputRate:rate,seconds,budgetMs,horizonS,
  released:released.length,delivered:delivered.length,backlog:remaining.length,
  deliveredPerMinute:60*delivered.length/seconds,
  backlogAreaOrderS:released.reduce((sum,o)=>sum+((o.deliveredAtS??w.time)-o.releaseAtS),0),
  deliveredP50S:deliveryDelay.p50,deliveredP95S:deliveryDelay.p95,unfinishedP95S:unfinishedAge.p95,
  unfinishedFraction:released.length?remaining.length/released.length:null,
  schedule:{...measure(cycleMs),active:measure(activeCycleMs),forecastCycles,timeouts,wallMs:performance.now()-wallStart},selections
},null,2));
