"use strict";
const assert=require("node:assert/strict");
const {performance}=require("node:perf_hooks");
const {PrefixWaitMetrics}=require("./prefix-wait-metrics.cjs");
require("./warehouse-data.js");
require("./motion.js");
require("./simulation.js");

const D=WarehouseData, M=WarehouseMotion, Base=WarehouseSimulation.World;
const args=process.argv.slice(2);
const includeAudit=args.includes("--audit");
const prefixFlag="--prefix-seconds=";
const prefixArg=args.find(arg=>arg.startsWith(prefixFlag));
const [policy="adaptive",secondsArg="300",seedArg="20261111",rateArg="8",fixture="west",pairsArg="1",reserveArg=".40"]=
  args.filter(arg=>arg!=="--audit"&&!arg.startsWith(prefixFlag));
const seconds=Number(secondsArg), seed=Number(seedArg), rate=Number(rateArg), pairsPerArea=Number(pairsArg), reserveShare=Number(reserveArg);
assert(["regret","earliest","forecast","adaptive","batched","pressure","macro","reserve",
  "reserve-topology"].includes(policy),"Unknown trial policy");
assert(Number.isFinite(seconds)&&seconds>0&&Number.isInteger(seed)&&seed>=0&&seed<=0xffffffff&&Number.isFinite(rate)&&rate>0);
assert(["west","zones","zones-double11","cross"].includes(fixture),"Unknown trial fixture");
assert([1,2,3].includes(pairsPerArea)&&(fixture!=="west"||pairsPerArea===1),"Choose one to three vehicle pairs per area");
const useTopology=policy==="reserve-topology";
const useReserve=policy==="reserve"||useTopology;
const useMacro=policy==="macro"||useReserve;
assert(reserveShare>=0&&reserveShare<1,"Expected a waiting reserve in the range [0, 1)");
assert(!useMacro||fixture!=="west","Macro ranking uses certified warehouse staging poses");
const horizonS=Number(prefixArg?.slice(prefixFlag.length)??30), budgetMs=200;
assert(horizonS>=20&&horizonS<=40,"The trial uses prefixes from 20 to 40 simulation seconds");
const holds=[5.6,7.4,9.8,13.45,16.0,19.85,23.8,27].map(y=>[4.12,y]);
const vehicleTypes=["S","M"];
const zoneRoutes=fixture==="cross"?[["IN04","OUT02"],["IN08","OUT05"],["IN09","OUT07"]]:
  [["IN04","OUT07"],["IN08","OUT02"],["IN09","OUT05"]];
if(fixture==="west"){
  D.fleet.splice(0,D.fleet.length,...[holds[2],holds[4]].map(([x,y],i)=>
    ({id:"P"+(i+1),type:vehicleTypes[i],x,y,heading:"east"})));
  D.towHomes.length=0;
}
const initialOrders=D.makeOrders;
D.makeOrders=(mode,parcelSeed,duration,inputRate)=>
  initialOrders(mode,parcelSeed,duration,inputRate).filter(order=>order.eligibleTypes.includes("M"))
    .map((order,i)=>{
      const [pickupPortId,deliveryPortId]=fixture==="west"?
        [i%3===0?"IN05":"IN04",i%4<2?"OUT08":"OUT07"]:zoneRoutes[i%zoneRoutes.length];
      const output=D.outputs.findIndex(port=>port.id===deliveryPortId);
      return {...order,id:"T"+(i+1),pickupPortId,deliveryPortId,dropoffS:60/D.outputRates[output]};
    });

const verifiedPrefixHolds=fixture==="west"?holds.map(at=>({at,heading:"east",vehicleTypes})):[];
if(fixture==="west")for(const at of holds){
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
const prefixRejections={assignment:new Map(),continuation:new Map()};
const recordRejection=stage=>reason=>stage.set(reason,(stage.get(reason)??0)+1);
let timeouts=0, forecastCycles=0, setupMs=0, waitingSpaceRejections=0, waitingSpaceDeferrals=0;
class Trial extends Base{
  initializeTrial(){
    if(fixture==="west"){
      this.trialVehicles=this.robots;
      return;
    }
    const start=performance.now();
    const {auditParking}=require("./parking-audit.cjs");
    const {verifiedPrefixHolds}=auditParking(this);
    this.scenario.verifiedPrefixHolds=verifiedPrefixHolds.filter(hold=>hold.heading==="east");
    this.trialVehicles=[];
    for(const [id] of zoneRoutes)for(const type of vehicleTypes){
      const port=this.portMap.get(id);
      const nearest=this.robots.filter(v=>v.type===type&&!this.trialVehicles.includes(v))
        .sort((a,b)=>M.distance(a.at,port.at)-M.distance(b.at,port.at));
      let selected=0;
      for(const v of nearest){
        const bays=this.scenario.verifiedPrefixHolds.filter(hold=>hold.vehicleTypes.includes(v.type))
          .sort((a,b)=>M.distance(a.at,v.at)-M.distance(b.at,v.at)).slice(0,3);
        const reachable=bays.some(({at})=>{
          const trip=new M.Trip(v.type,v.at,v.heading);
          const p=D.transportProfiles[v.type];
          this.drive(trip,at,v,"pickupDrive",[],false,"east");
          trip.turn("east","pickupDrive",p.turn90S);
          return trip.valid&&trip.seconds<=horizonS&&
            this.findBooking(v,trip,{searchSeconds:horizonS-trip.seconds})!==null;
        });
        if(!reachable)continue;
        this.trialVehicles.push(v);
        if(++selected===pairsPerArea)break;
      }
    }
    if(useMacro){
      const ports=[...new Set(zoneRoutes.flat())].map(id=>this.portMap.get(id));
      this.transit=require("./prefix-transit.cjs").transitGuidance(this,ports,vehicleTypes,horizonS,
        {markUniqueServiceHolds:useTopology});
    }
    if(useReserve){
      this.waitingSpace=this.scenario.verifiedPrefixHolds.map(({at,heading,vehicleTypes})=>
        vehicleTypes.filter(type=>type!=="L").map(type=>M.footprint(type,at,heading)))
        .filter(alternatives=>alternatives.length);
      this.waitingReserve=Math.ceil(this.waitingSpace.length*reserveShare);
      if(useTopology){
        const anchors=this.transit.uniqueServiceHolds.filter(({type,port})=>zoneRoutes.some(route=>{
          if(!route.includes(port))return false;
          const [from,to]=route.map(id=>this.portMap.get(id).at);
          return M.distance(from,to)/D.transportProfiles[type].fullMps>horizonS;
        }));
        const distinctBays=new Set(anchors.map(anchor=>anchor.bay));
        // Protect headroom only when multiple service bays compete for the shared waiting space.
        const base=this.waitingReserve, extra=distinctBays.size>1?anchors.length:0;
        this.waitingReserve=Math.max(base,Math.min(this.waitingSpace.length-1,base+extra));
        this.topologyReserve={base,extra:this.waitingReserve-base,constraints:anchors};
      }
    }
    setupMs=performance.now()-start;
    assert.equal(this.trialVehicles.length,2*pairsPerArea*zoneRoutes.length,"Need a certified starter for each area and type");
  }
  freeWaitingSpace(held,minimum){
    let free=0;
    for(const alternatives of this.waitingSpace){
      if(alternatives.some(body=>!held.some(other=>M.intersects(body,other))))free++;
      if(free>=minimum)break;
    }
    return free;
  }
  reservesWaitingSpace(v,trip){
    // Count committed destinations as occupied and substitute only this vehicle's proposed hold.
    const held=this.bookings.parkedBoxes(this.time,[v.id],true);
    held.push(M.footprint(v.type,trip.point,trip.heading));
    if(this.freeWaitingSpace(held,this.waitingReserve)>=this.waitingReserve)return true;
    waitingSpaceRejections++;
    return false;
  }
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
  deliveryForecast(v,orders,trip,pickup,needsService){
    const order=orders[0], pickupS=orders.reduce((sum,o)=>sum+o.pickupS,0);
    const dropoffS=orders.reduce((sum,o)=>sum+o.dropoffS,0);
    const booking=this.findBooking(v,trip,{searchSeconds:horizonS-trip.seconds});
    if(!booking)return Infinity;
    const inlet=this.portMap.get(order.pickupPortId),outlet=this.portMap.get(order.deliveryPortId);
    let elapsed=booking.start+trip.seconds;
    if(!pickup&&!needsService)return elapsed-this.time;
    const pickupApproach=approachPoint(inlet),deliveryApproach=approachPoint(outlet);
    let distanceToOutlet=M.distance(trip.point,deliveryApproach);
    if(pickup&&needsService){
      const arrival=elapsed+M.distance(trip.point,pickupApproach)/D.movementSpeed(v.type,v.cargo);
      elapsed=this.forecastPort(v,inlet,arrival,v.cargo,pickupS).endAt;
      distanceToOutlet=M.distance(pickupApproach,deliveryApproach);
    }
    const cargo=pickup?[...v.cargo,...orders]:v.cargo;
    const arrival=elapsed+distanceToOutlet/D.movementSpeed(v.type,cargo);
    return this.forecastPort(v,outlet,arrival,cargo,dropoffS).unloadedAt-this.time;
  }
  *serviceCandidates(v,orders,pickup,deadlineMs,useForecast,allowTransit=true){
    const order=orders[0], pickupS=orders.reduce((sum,o)=>sum+o.pickupS,0);
    const dropoffS=orders.reduce((sum,o)=>sum+o.dropoffS,0);
    const inlet=this.portMap.get(order.pickupPortId), outlet=this.portMap.get(order.deliveryPortId);
    const port=pickup?inlet:outlet;
    const base=new M.Trip(v.type,v.at,v.heading);
    this.visit(base,v,port,orders,pickup,v.cargo,false);
    const nearby=this.scenario.verifiedPrefixHolds.filter(hold=>hold.vehicleTypes.includes(v.type))
      .map(hold=>hold.at).sort((a,b)=>M.distance(a,port.at)-M.distance(b,port.at));
    let proposed=0;
    const p=D.transportProfiles[v.type];
    const cargoAfter=pickup?[...v.cargo,...orders]:v.cargo.filter(o=>!orders.includes(o));
    const parked=this.bookings.parkedBoxes(this.time,[v.id]);
    const offer=(trip,estimate,needsService)=>{
      const estimatedDeliveryS=useForecast?this.deliveryForecast(v,orders,trip,pickup,needsService):estimate;
      return Number.isFinite(estimatedDeliveryS)?{order,orders,vehicle:v,trip,estimatedDeliveryS,
        actionCount:trip.events.length}:null;
    };
    if(base.valid&&base.seconds<horizonS)for(const at of nearby){
      if(proposed===2||performance.now()>=deadlineMs)break;
      if(base.seconds+M.distance(at,base.point)/D.movementSpeed(v.type,cargoAfter)>horizonS||
        parked.some(box=>M.intersects(M.footprint(v.type,at,"east"),box)))continue;
      const trip=Object.assign(new M.Trip(v.type,base.point,base.heading),base,{events:base.events.slice()});
      this.drive(trip,at,v,pickup?"deliveryDrive":"returning",cargoAfter,false,"east");
      trip.turn("east","returning",p.turn90S);
      if(!trip.valid||trip.seconds>horizonS)continue;
      const estimatedDeliveryS=pickup?trip.seconds+M.distance(at,outlet.at)/D.movementSpeed(v.type,cargoAfter)
        +dropoffS:trip.seconds;
      const candidate=offer(trip,estimatedDeliveryS,false);
      if(candidate){proposed++;yield candidate}
    }
    if(proposed||!allowTransit)return;
    const remaining=M.distance(v.at,port.at), speed=D.movementSpeed(v.type,v.cargo);
    const stops=this.transit?this.transit.rank(v,port):
      nearby.filter(at=>M.distance(at,port.at)<remaining-1).map(at=>({at}));
    for(const {at} of stops){
      if(proposed===2||performance.now()>=deadlineMs)break;
      if(M.distance(v.at,at)/speed>horizonS||
        parked.some(box=>M.intersects(M.footprint(v.type,at,"east"),box)))continue;
      const trip=new M.Trip(v.type,v.at,v.heading);
      this.drive(trip,at,v,pickup?"pickupDrive":"deliveryDrive",v.cargo,false,"east");
      trip.turn("east","returning",p.turn90S);
      if(!trip.valid||trip.seconds>horizonS)continue;
      const finalLeg=pickup?M.distance(at,outlet.at)/D.movementSpeed(v.type,cargoAfter)+pickupS:0;
      const estimatedDeliveryS=trip.seconds+M.distance(at,port.at)/speed+dropoffS+finalLeg;
      const candidate=offer(trip,estimatedDeliveryS,true);
      if(candidate){proposed++;yield candidate}
    }
  }
  schedule(){
    if(!this.trialVehicles)this.initializeTrial();
    const start=performance.now(), deadlineMs=start+budgetMs;
    let active=false;
    this.bookings.cleanup(this.time);
    try{
      const limits={horizonS,deadlineMs,onReject:recordRejection(prefixRejections.assignment)};
      const continuationLimits={...limits,onReject:recordRejection(prefixRejections.continuation)};
      const waiting=[...this.pending.values()].flat();
      const lowPressure=waiting.length<=this.trialVehicles.length*1.5;
      const batched=policy==="batched"||useMacro||(policy==="pressure"&&!lowPressure);
      const useForecast=policy==="forecast"||((["adaptive","batched","pressure"].includes(policy)||useMacro)&&lowPressure);
      for(const v of this.trialVehicles){
        if(v.phase!=="awaitingPrefix"||v.plan)continue;
        active=true;
        const mission=v.prefixOrders, pickup=mission.some(order=>order.status==="reserved");
        const remaining=mission.filter(order=>order.status===(pickup?"reserved":"onboard"));
        for(let count=remaining.length;count>0&&!v.plan&&performance.now()<deadlineMs;count--){
          const offers=this.serviceCandidates(v,remaining.slice(0,count),pickup,deadlineMs,useForecast,count===1);
          for(const {trip,actionCount} of offers){
            if(this.commitDeliveryPrefix(v,trip,actionCount,mission,continuationLimits)!==null)break;
          }
        }
      }
      let ready=this.trialVehicles.filter(v=>v.phase==="idle"&&!v.plan);
      if(useReserve&&ready.length&&waiting.length&&this.waitingReserve>0){
        const held=this.bookings.parkedBoxes(this.time,[],true);
        if(this.freeWaitingSpace(held,this.waitingReserve+1)<=this.waitingReserve){
          const before=ready.length;
          ready=ready.filter(v=>{
            const current=M.footprint(v.type,v.at,v.heading);
            return this.waitingSpace.some(bay=>bay.some(body=>M.intersects(body,current)));
          });
          if(ready.length<before)waitingSpaceDeferrals++;
        }
      }
      const orders=waiting.sort((a,b)=>a.releaseAtS-b.releaseAtS).slice(0,5);
      const offers=[], seenBatches=new Set();
      for(const order of orders){
        const inlet=this.portMap.get(order.pickupPortId), options=ready
          .filter(v=>D.cargoFits(D.transportProfiles[v.type],[order]));
        if(fixture!=="west")options.sort((a,b)=>M.distance(a.at,inlet.at)/D.transportProfiles[a.type].emptyMps-
            M.distance(b.at,inlet.at)/D.transportProfiles[b.type].emptyMps);
        for(const v of options.slice(0,2)){
          if(performance.now()>=deadlineMs)break;
          active=true;
          const batch=batched?this.cargoBatch(v,order.pickupPortId,order):[order];
          if(batched){
            const key=v.id+":"+batch.map(order=>order.id).sort().join(",");
            if(seenBatches.has(key))continue;
            seenBatches.add(key);
          }
          const candidates=[...this.serviceCandidates(v,batch,true,deadlineMs,useForecast)];
          if(!candidates.length&&batch.length>1){
            offers.push(...this.serviceCandidates(v,[order],true,deadlineMs,useForecast));
          }else offers.push(...candidates);
        }
      }
      if(active&&useForecast)forecastCycles++;
      if(policy==="regret"){
        const selected=this.commitRegretDelivery(offers,limits);
        if(selected)selections.push({order:selected.order.id,vehicle:selected.vehicle.id,atS:this.time});
      }else{
        const cost=offer=>offer.estimatedDeliveryS/(batched?Math.sqrt(offer.orders.length):1);
        offers.sort((a,b)=>cost(a)-cost(b)||a.order.releaseAtS-b.order.releaseAtS);
        for(const {order,orders,vehicle,trip,actionCount} of offers){
          if(performance.now()>=deadlineMs)break;
          if(useReserve&&!this.reservesWaitingSpace(vehicle,trip))continue;
          if(this.commitDeliveryPrefix(vehicle,trip,actionCount,orders,limits)===null)continue;
          selections.push({order:order.id,vehicle:vehicle.id,atS:this.time,parcels:orders.length});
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

const scenario={id:"prefix-trial",name:"Short prefix dispatch trial",seed,
  durationS:seconds,inputRate:rate,verifiedPrefixHolds,
  ...(fixture==="zones-double11"?{burst:{from:85,to:340}}:{})};
function runTrial(){
  const wallStart=performance.now(), w=new Trial(scenario);
  const prefixWait=new PrefixWaitMetrics();
  const observeInterval=(from,to)=>prefixWait.observe(w.trialVehicles,from,to);
  function check(){
    const boxes=w.vehicles.map(v=>{
      const pose=w.pose(v);return M.orientedBody(v.type,pose.at,pose.angle);
    });
    assert(boxes.every(body=>M.boxesClear([body.box])));
    for(let i=0;i<boxes.length;i++)for(let j=i+1;j<boxes.length;j++)assert(!M.bodiesOverlap(boxes[i],boxes[j]));
    for(const v of w.trialVehicles){
      assert(D.cargoFits(D.transportProfiles[v.type],v.cargo));
      assert(v.cargo.every(order=>order.carrier===v.id&&order.status==="onboard"));
      if(v.plan)assert(v.plan.until-v.plan.start<=horizonS+M.EPS);
    }
  }
  for(let t=0;t<=seconds;t+=.5){w.advance(t,false,observeInterval);check();}
  w.advance(seconds,false,observeInterval);check();
  const released=w.orders.slice(0,w.orderIndex), delivered=released.filter(o=>o.status==="delivered");
  const remaining=released.filter(order=>order.status!=="delivered");
  const unfinishedByState={waiting:0,reserved:0,onboard:0};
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
    unfinishedByState[order.status]++;
  }
  function measure(values){
    const sorted=values.slice().sort((a,b)=>a-b);
    const quantile=p=>sorted.length?sorted[Math.ceil(sorted.length*p)-1]:null;
    return {count:sorted.length,total:values.reduce((sum,value)=>sum+value,0),p50:quantile(.5),p95:quantile(.95)};
  }
  const deliveryDelay=measure(delivered.map(o=>o.deliveredAtS-o.releaseAtS));
  const unfinishedAge=measure(remaining.map(o=>w.time-o.releaseAtS));
  const byRoute=new Map();
  for(const order of released){
    const key=order.pickupPortId+"->"+order.deliveryPortId;
    if(!byRoute.has(key))byRoute.set(key,{route:key,released:0,delivered:0});
    const count=byRoute.get(key);
    count.released++;
    if(order.status==="delivered")count.delivered++;
  }
  const phases=scenario.burst?[["beforeBurst",0,85],["burst",85,340],["afterBurst",340,seconds]]:[["full",0,seconds]];
  const byPhase=phases.filter(([,from,to])=>from<to&&from<seconds).map(([phase,from,to])=>{
    to=Math.min(to,seconds);
    const includes=time=>time>=from&&(time<to||(to===seconds&&time===to));
    return {phase,from,to,released:released.filter(o=>includes(o.releaseAtS)).length,
      delivered:delivered.filter(o=>includes(o.deliveredAtS)).length,
      backlogAreaOrderS:released.reduce((sum,o)=>sum+Math.max(0,
        Math.min(to,o.deliveredAtS??to)-Math.max(from,o.releaseAtS)),0)};
  });
  const occupied=w.bookings.parkedBoxes(w.time);
  const freeWaitingPoses=scenario.verifiedPrefixHolds.filter(({at,heading,vehicleTypes})=>
    vehicleTypes.some(type=>!occupied.some(box=>M.intersects(box,M.footprint(type,at,heading))))).length;
  return {policy,fixture,seed,inputRate:rate,seconds,budgetMs,horizonS,byPhase,freeWaitingPoses,waitingSpaceRejections,waitingSpaceDeferrals,waitingReserve:w.waitingReserve??0,
    prefixRejections:Object.fromEntries(Object.entries(prefixRejections).map(([stage,counts])=>[stage,Object.fromEntries(counts)])),
    prefixWaiting:prefixWait.report(w.trialVehicles,w.time),
    ...(useTopology?{topologyReserve:w.topologyReserve}:{}),
    fleet:{active:w.trialVehicles.map(v=>v.id),moved:w.trialVehicles.filter(v=>v.distanceEvents>0).length,
      served:w.trialVehicles.filter(v=>v.delivered>0).length,parked:w.robots.length-w.trialVehicles.length,tow:w.tows.length,setupMs},
    released:released.length,delivered:delivered.length,backlog:remaining.length,byRoute:[...byRoute.values()],
    deliveredPerMinute:60*delivered.length/seconds,
    backlogAreaOrderS:released.reduce((sum,o)=>sum+((o.deliveredAtS??w.time)-o.releaseAtS),0),
    deliveredP50S:deliveryDelay.p50,deliveredP95S:deliveryDelay.p95,unfinishedP95S:unfinishedAge.p95,
    unfinishedFraction:released.length?remaining.length/released.length:null,unfinishedByState,
    ...(includeAudit?{}:{schedule:{...measure(cycleMs),active:measure(activeCycleMs),forecastCycles,timeouts,wallMs:performance.now()-wallStart}}),
    selections
  };
}
const result=includeAudit?require("./scenario-audit.cjs").auditScenario(runTrial):runTrial();
console.log(JSON.stringify(result,null,2));
