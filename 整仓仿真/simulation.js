function initWarehouseSimulation(){
"use strict";
const D=globalThis.WarehouseData, M=globalThis.WarehouseMotion;
const WAIT_TICK=1.5, METER_ENERGY=.085, SERVICE_ENERGY=.015, RESERVE=10;
// Commitment is renewed this many seconds before a prefix runs out. The prefix
// length itself is configurable per scenario (commitWindowS, discussed range
// 20–30 s); Infinity keeps the whole route committed.
const COMMIT_LOOKAHEAD_S=6;
const LABELS={
  awaitingPrefix:"等待续段",idle:"待派单",stagingDrive:"驶向接单点",checkout:"上线检查",planned:"已接单待发车",pickupDrive:"前往投入口",pickup:"正在装货",
  deliveryDrive:"送往投出口",delivery:"正在卸货",returning:"返回待命位",
  chargeDrive:"前往充电位",charging:"充电中",fault:"故障停机",
  towDrive:"拖车前往故障点",coupling:"正在挂接",towing:"拖车运送中",
  towed:"正在被拖运",repair:"维修中",standby:"拖车待命",clearRepair:"离开维修工位"
};
const PORT_DIR={N:"north",E:"east",S:"south",W:"west"}, PORT_APPROACH_M=1.62;
const adjustedBays={
  R02:[10.9,.88],R03:[13.2,.88],R05:[21.8,.88],R06:[24.2,.88],R07:[26.3,.88],
  R13:[33.1,3.92],R15:[36.9,3.92],R23:[55.65,13.57],
  R37:[32.32,28.46],R39:[32.32,31],
  R28:[16.4,33.74],R29:[19,33.74],R32:[22,33.74],R33:[24.7,33.74],
  R43:[55.7,33.05],R44:[53.95,33.3],R46:[46.7,32.75],R47:[46.7,34.02]
};
const rounded=n=>Math.round(n*10)/10;
const profile=v=>D.transportProfiles[v.type];
const pointOf=v=>[v.x,v.y];
function holdsPortForVisit(actions,serviceIndex,port,approach){
  for(const step of [-1,1]){
    let reachedApproach=false;
    for(let i=serviceIndex;i>=0&&i<actions.length;i+=step){
      const action=actions[i];
      if(!action.resources.includes(port))return false;
      if(M.same(step<0?action.from:action.to,approach)){
        reachedApproach=true;
        break;
      }
    }
    if(!reachedApproach)return false;
  }
  return true;
}
function makeVehicle(data){
  const at=data.center||pointOf(data);
  return {...data,home:at,at,heading:data.heading,energy:100,plan:null,hold:[],orderIds:[],cargo:[],
    chargeCount:0,destination:null,lastDeliveryPort:null,phase:data.center?"standby":"idle",delivered:0,meters:0,nextPlan:0,history:[],distanceEvents:0};
}
function makeOrders(s){
  const warm=s.warmupS||0;
  const burst=s.burst||null;
  const mult=burst?D.arrivals.double11:1;
  const extra=burst?(burst.to-burst.from)*(mult-1):0;
  return D.makeOrders("normal",s.seed,warm+s.durationS+extra,s.inputRate).map(o=>{
    let wall=o.releaseAtS-warm;
    if(burst&&wall>burst.from){
      const peakEnd=burst.from+(burst.to-burst.from)*mult;
      wall=wall<=peakEnd?burst.from+(wall-burst.from)/mult:wall-extra;
    }
    return {...o,releaseAtS:Math.max(0,wall),status:"unreleased",carrier:null};
  });
}
class World{
  constructor(scenario){
    this.scenario=scenario;
    this.nearbyDispatch=scenario.nearbyDispatch!==false;
    this.spatialVariant=scenario.spatialVariant??"dstar_lite";
    if(!["dstar_lite","dijkstra_dstar"].includes(this.spatialVariant)){
      throw new Error("不支持的空间寻路算法："+this.spatialVariant);
    }
    this.time=0;this.nextSchedule=0;this.bookings=new M.Reservations();
    this.windowS=scenario.commitWindowS??Infinity;
    if(typeof this.windowS!=="number"||!(this.windowS>0))throw new Error("承诺窗口必须大于零");
    this.commit={prefixes:0,extensions:0,delays:0,holds:0,deferred:0,released:0,yields:0,bayNoExit:0};
    this.nextYield=0;this.bayExitPoints=new Map();this.exitMemo=new Map();
    this.robots=D.fleet.map(data=>{
      const bay=scenario.fault?.robotId===data.id?null:adjustedBays[data.id];
      return makeVehicle(bay?{...data,x:bay[0],y:bay[1]}:data);
    });
    this.tows=D.towHomes.map(makeVehicle);
    this.vehicles=[...this.robots,...this.tows];
    this.byId=new Map(this.vehicles.map(v=>[v.id,v]));
    this.orders=makeOrders(scenario);
    this.orderIndex=0;this.pending=new Map(D.inputs.map(port=>[port.id,[]]));
    this.deliveryTimes=[];
    this.handoffMetrics={localStops:0,homeStops:0,departuresFromStaging:0,emptyAfterDeliveryM:0};
    this.portMap=new Map([...D.inputs,...D.outputs].map(p=>[p.id,p]));
    this.fault=null;this.burstPhase=0;this.nextRobot=0;this.logs=[];this.pathMemo=new Map();this.footprintKeys=new WeakMap();
    this.metrics={released:0,delivered:0,dispatched:new Set(),checkout:new Set(),peakMoving:0,charges:0,repairs:0};
    for(const v of this.vehicles){
      const override=scenario.initialBattery?.[v.id];
      if(override!==undefined)v.energy=override;
      v.hold=this.stationary(v,v.at,v.heading,0);
    }
    this.log("场景开始",scenario.name);
    this.advance(0);
  }
  log(event,detail){
    this.logs.unshift({time:this.time,event,detail});
    if(this.logs.length>80)this.logs.pop();
  }
  note(v,event,detail=""){
    v.history.unshift({time:this.time,event,detail});
    if(v.history.length>20)v.history.pop();
    this.log(v.id+" · "+event,detail);
  }
  stationary(v,at,heading,start,resource){
    return this.bookings.add(this.bookings.blocks([M.footprint(v.type,at,heading)],resource?[resource]:[],0,Infinity),start,v.id);
  }
  path(trip,to,excluded,{speed,turn90S,goalHeading,avoidFutureParking=false}){
    const obstacles=this.bookings.obstacles(this.time+trip.seconds,Infinity,
      {exclude:excluded,includeFuture:avoidFutureParking});
    // Footprints are fixed geometry even when their release times change.
    const obstacleKey=obstacles.map(box=>{
      let key=this.footprintKeys.get(box);
      if(key===undefined){
        key=box.join(",");
        this.footprintKeys.set(box,key);
      }
      return key;
    }).sort().join("/");
    const key=[trip.type,trip.heading,speed,turn90S,goalHeading,trip.point,to,obstacleKey].join("|");
    if(this.pathMemo.has(key))return this.pathMemo.get(key);
    const path=M.findPath(trip.point,to,trip.type,obstacles,this.spatialVariant,{
      heading:trip.heading,speed,turn90S,goalHeading
    });
    if(this.pathMemo.size>=850)this.pathMemo.delete(this.pathMemo.keys().next().value);
    this.pathMemo.set(key,path);
    return path;
  }
  drive(trip,to,v,stage,cargo=[],avoidFutureParking=false,goalHeading){
    if(!trip.valid)return;
    const speed=profile(v)?D.movementSpeed(v.type,cargo):D.towProfiles[v.type].uncoupledMps;
    const turn90S=profile(v)?.turn90S??D.towProfiles[v.type].uncoupledTurn90S;
    const navigation={to,speed,turn90S,goalHeading,avoidFutureParking,stage};
    const first=trip.events.length;
    const path=this.path(trip,to,[v.id],navigation);
    trip.follow(path,speed,stage,turn90S);
    for(let i=first;i<trip.events.length;i++)trip.events[i].navigation=navigation;
  }
  visit(trip,v,port,items,pickup,cargo,avoidHomes){
    const heading=PORT_DIR[port.edge], face=M.V[heading];
    const approach=port.at.map((x,i)=>x-face[i]*PORT_APPROACH_M);
    const at=port.at.map((x,i)=>x-face[i]*D.nominal[v.type].length/2);
    const movement=pickup?"pickupDrive":"deliveryDrive", service=pickup?"pickup":"delivery";
    this.drive(trip,approach,v,movement,cargo,avoidHomes,heading);
    if(!trip.valid)return;
    trip.turn(heading,movement,profile(v).turn90S);
    const profileSpeed=profile(v).dockReverseMps;
    const align=at.map((x,i)=>x-face[i]*.30);
    const lock={resources:[port.id]};
    const leaving={...lock,reverse:true};
    trip.move(align,Math.min(.62,D.movementSpeed(v.type,cargo)),movement,lock);
    trip.move(at,profileSpeed,movement,lock);
    for(const order of items){
      trip.stop(pickup?order.pickupS:order.dropoffS,service,[port.id],
        {kind:service,order,port:port.id});
    }
    trip.move(align,profileSpeed,movement,leaving);
    trip.move(approach,.47,movement,leaving);
  }
  cargoBatch(v,inlet,first){
    const chosen=[first];
    let considered=0;
    for(const order of this.pending.get(inlet)){
      if(order===first||order.deliveryPortId!==first.deliveryPortId||!order.eligibleTypes.includes(v.type))continue;
      if(D.cargoFits(profile(v),[...chosen,order]))chosen.push(order);
      if(++considered===16||chosen.length===3)break;
    }
    return chosen;
  }
  *deliveryCandidates(v,choices,firstRound=false){
    const broaden=firstRound&&this.time>=72, alreadyDispatched=this.metrics.dispatched.has(v.id);
    const oldest=choices.slice(0,broaden?choices.length:3).map(([inlet,items])=>
      [inlet,items.find(order=>order.eligibleTypes.includes(v.type))]);
    if(alreadyDispatched)for(const [inlet,order] of oldest)yield this.cargoBatch(v,inlet,order);
    const short=[];
    for(const [inlet,items] of choices){
      const pickup=this.portMap.get(inlet).at, seen=new Set();
      for(const order of items){
        if(!order.eligibleTypes.includes(v.type)||seen.has(order.deliveryPortId))continue;
        seen.add(order.deliveryPortId);
        const dropOff=this.portMap.get(order.deliveryPortId).at;
        const span=M.distance(v.at,pickup)+M.distance(pickup,dropOff)+(this.nearbyDispatch?0:M.distance(dropOff,v.home));
        const priority=Math.min(30,(this.time-order.releaseAtS)/7);
        short.push({order,inlet,rank:span-priority});
      }
    }
    short.sort((a,b)=>a.rank-b.rank);
    const firsts=new Set(oldest.map(([,order])=>order.id));
    let alternatives=0;
    for(const {inlet,order} of short){
      if(firsts.has(order.id))continue;
      yield this.cargoBatch(v,inlet,order);
      if(++alternatives===(firstRound?6:2))break;
    }
    if(!alreadyDispatched)for(const [inlet,order] of oldest)yield this.cargoBatch(v,inlet,order);
  }
  buildDelivery(v,orders,avoidHomes=false){
    const t=new M.Trip(v.type,v.at,v.heading);
    const source=this.portMap.get(orders[0].pickupPortId);
    this.visit(t,v,source,orders,true,[],avoidHomes);
    let remaining=[...orders];
    while(t.valid&&remaining.length){
      const out=remaining[0].deliveryPortId;
      const batch=remaining.filter(o=>o.deliveryPortId===out);
      this.visit(t,v,this.portMap.get(out),batch,false,remaining,avoidHomes);
      remaining=remaining.filter(o=>o.deliveryPortId!==out);
    }
    if(!this.nearbyDispatch)this.drive(t,v.home,v,"returning",[],avoidHomes);
    return t;
  }
  bayExit(bay){
    const cached=this.bayExitPoints.get(bay.id);
    if(cached)return cached;
    let best=null;
    for(const road of D.roads){
      const at=[Math.min(Math.max(bay.at[0],road.x),road.x+road.w),Math.min(Math.max(bay.at[1],road.y),road.y+road.h)];
      const span=M.distance(bay.at,at);
      if(!best||span<best.span)best={span,at};
    }
    this.bayExitPoints.set(bay.id,best.at);
    return best.at;
  }
  // A bay is well formed only when the vehicle can leave it without crossing
  // another vehicle that stays parked. Occupancy for this check comes from the
  // same table as every other query.
  exitClear(v,bay,obstacles){
    const exit=this.bayExit(bay);
    if(M.distance(bay.at,exit)<.3)return true;
    const key=[v.type,v.heading,bay.at,exit,obstacles.map(box=>box.join(",")).sort().join("/")].join("|");
    if(this.exitMemo.has(key))return this.exitMemo.get(key);
    const path=M.findPath(bay.at,exit,v.type,obstacles,this.spatialVariant,{
      heading:v.heading,speed:D.movementSpeed(v.type,[]),turn90S:profile(v).turn90S
    });
    if(this.exitMemo.size>=600)this.exitMemo.delete(this.exitMemo.keys().next().value);
    this.exitMemo.set(key,Boolean(path));
    return Boolean(path);
  }
  openBays(v,base){
    const obstacles=this.bookings.obstacles(this.time+base.seconds,Infinity,{exclude:[v.id]});
    return D.stagingBays.filter(bay=>{
      const body=M.footprint(v.type,bay.at,"east");
      if(obstacles.some(box=>M.intersects(body,box)))return false;
      if(!this.exitClear(v,bay,obstacles)){this.commit.bayNoExit++;return false;}
      return true;
    }).sort((a,b)=>M.distance(base.point,a.at)-M.distance(base.point,b.at));
  }
  planDeliveryEnd(v,base,baseEnergy,avoidHomes,searchSeconds){
    if(!this.nearbyDispatch){
      const booking=this.findBooking(v,base,{searchSeconds});
      return booking?{trip:base,booking}:null;
    }
    const bays=this.openBays(v,base);
    const targets=[...bays.slice(0,4),{at:v.home,id:null}];
    const sharedTo=this.sliceTo(base,0,this.windowS);
    const shared=this.tripEntries(base,0,sharedTo);
    const waitLimit=Math.min(this.windowS,searchSeconds??this.scenario.bookingHorizonS??210);
    const findStart=this.bookings.prepareEarliest(shared,this.time,v.id,waitLimit);
    if(!findStart)return null;
    let best=null;
    for(const target of targets){
      const trip=new M.Trip(v.type,base.point,base.heading);
      trip.seconds=base.seconds;
      this.drive(trip,target.at,v,target.id?"stagingDrive":"returning",[],avoidHomes);
      if(!trip.valid||this.predictEnergy(trip,baseEnergy)>v.energy-RESERVE)continue;
      const tailMeters=trip.events.reduce((distance,e)=>distance+M.distance(e.from,e.to),0);
      trip.events=[...base.events,...trip.events];
      const to=this.sliceTo(trip,0,this.windowS);
      const tail=this.tripEntries(trip,sharedTo,to), parking=this.tripParking(trip,to);
      const start=findStart([...tail,...parking]);
      if(start===null)continue;
      const readyAt=start+trip.seconds;
      if(!best||readyAt<best.readyAt){
        trip.deliveryEnd={bayId:target.id,meters:tailMeters};
        best={trip,booking:{start,from:0,to,pathEntries:shared.concat(tail),parking,transfer:[]},readyAt};
      }
      if(start<=this.time+0.25)break;
    }
    return best;
  }
  approachCharger(trip,v,dock,cargo,avoidHomes){
    const p=profile(v), face=M.V[dock.heading];
    this.drive(trip,dock.approach,v,"chargeDrive",cargo,avoidHomes,dock.heading);
    if(!trip.valid)return;
    const at=dock.port.map((x,i)=>x-face[i]*D.nominal[v.type].length/2);
    trip.turn(dock.heading,"chargeDrive",p.turn90S);
    trip.move(at,p.dockReverseMps,"chargeDrive",{resources:[dock.id]});
  }
  buildCharge(v,dock,avoidHomes=false){
    const t=new M.Trip(v.type,v.at,v.heading), p=profile(v);
    this.approachCharger(t,v,dock,[],avoidHomes);
    if(!t.valid)return t;
    const seconds=(93-v.energy)/1.1+3;
    t.stop(seconds,"charging",[dock.id],{kind:"charge",dock:dock.id});
    t.move(dock.approach,p.dockReverseMps,"chargeDrive",{reverse:true,resources:[dock.id]});
    this.drive(t,v.home,v,"returning",[],avoidHomes);
    return t;
  }
  predictEnergy(trip,energy=0){
    for(const e of trip.events){
      energy=energy+M.distance(e.from,e.to)*METER_ENERGY+(e.t1-e.t0)*SERVICE_ENERGY;
    }
    return energy;
  }
  tripEntries(trip,from=0,to=trip.events.length){
    return trip.events.slice(from,to).flatMap(e=>this.bookings.blocks(e.boxes,e.resources,e.t0,e.t1));
  }
  sliceTo(trip,from,windowS){
    const events=trip.events;
    if(!Number.isFinite(windowS))return events.length;
    const limit=events[from].t0+windowS;
    let to=from;
    while(to<events.length&&events[to].t0<limit-M.EPS)to++;
    if(to<=from)to=Math.min(from+1,events.length);
    while(to<events.length){
      const last=events[to-1], next=events[to];
      const body=M.footprint(trip.type,last.to,last.heading);
      const insideAisle=M.narrowAreas.some(area=>M.intersects(body,area.box));
      const sameService=last.resources.some(resource=>next.resources.includes(resource));
      const carrying=next.state==="towing"&&(last.state==="coupling"||last.state==="towing");
      if(!insideAisle&&!sameService&&!carrying)break;
      to++;
    }
    return to;
  }
  shiftTrip(trip,from,delta){
    for(let i=from;i<trip.events.length;i++){
      const event=trip.events[i];
      event.t0+=delta;event.t1+=delta;
    }
    trip.seconds+=delta;
  }
  tripParking(trip,to=trip.events.length){
    const last=trip.events[to-1];
    return this.bookings.blocks([M.footprint(trip.type,last.to,last.heading)],[],last.t1,Infinity);
  }
  transferEntries(trip,from,to){
    const transfer=trip.transfer;
    if(!transfer||transfer.repairIndex<from||transfer.repairIndex>=to)return [];
    return this.bookings.blocks([transfer.box],[transfer.dock],
      trip.events[transfer.repairIndex].t1,Infinity);
  }
  commitTransfer(trip,base,transferEntries){
    if(!transferEntries.length)return;
    const transfer=trip.transfer;
    const damaged=this.byId.get(transfer.id);
    for(const hold of damaged.hold)hold.t1=base+trip.events[transfer.coupleIndex].t1;
    damaged.hold=this.bookings.add(transferEntries,base,damaged.id);
  }
  // Late binding: only a short prefix is offered to the occupancy table and
  // only an offer that fits binds orders to this vehicle.
  findBooking(v,trip,{searchSeconds=this.scenario.bookingHorizonS??210,windowS=this.windowS}={}){
    if(!trip.valid||!trip.events.length)return null;
    const to=this.sliceTo(trip,0,windowS);
    const pathEntries=this.tripEntries(trip,0,to);
    const parking=this.tripParking(trip,to);
    const transfer=this.transferEntries(trip,0,to);
    const wait=Math.min(windowS,searchSeconds);
    const ignore=transfer.length?[trip.transfer.id]:[];
    const start=this.bookings.earliest([...pathEntries,...parking,...transfer],this.time,v.id,wait,ignore);
    return start===null?null:{start,from:0,to,pathEntries,parking,transfer};
  }
  bookPrefix(v,trip,{start,from,pathEntries,parking,transfer}){
    const firstActionAt=start+trip.events[from].t0;
    for(const record of v.hold)record.t1=Math.max(record.t0,firstActionAt);
    this.bookings.add(pathEntries,start,v.id);
    v.hold=this.bookings.add(parking,start,v.id);
    this.commitTransfer(trip,start,transfer);
  }
  commitBooking(v,trip,label,booking){
    const {start,to}=booking;
    this.bookPrefix(v,trip,booking);
    v.plan={trip,start,until:start+trip.seconds,index:0,label,committedTo:to,
      committedUntil:start+trip.events[to-1].t1,stalled:false};
    v.destination=label;
    this.commit.prefixes++;
    return start;
  }
  deliveryPrefix(v,candidate,actionCount,orders){
    if(!(candidate instanceof M.Trip)||candidate.type!==v.type||
      !Number.isInteger(actionCount)||actionCount<1||actionCount>candidate.events.length)return null;
    const prefix=new M.Trip(v.type,v.at,v.heading);
    const cargo=[...v.cargo], remaining=new Set(orders.filter(order=>order.status!=="delivered"));
    const actions=candidate.events.slice(0,actionCount);
    let progresses=false;
    for(const [index,action] of actions.entries()){
      if(!M.same(action.from,prefix.point)||action.fromHeading!==prefix.heading||
        action.t0!==prefix.seconds||!Number.isFinite(action.t1)||action.t1<=action.t0||
        action.car||!M.DIRECTIONS.includes(action.heading))return null;
      const moving=!M.same(action.from,action.to), turning=action.fromHeading!==action.heading;
      if(moving&&turning)return null;
      const swept=turning?M.footprint(v.type,action.from,action.heading,M.radius(v.type)):M.union(
        M.footprint(v.type,action.from,action.heading),M.footprint(v.type,action.to,action.heading));
      if(!action.boxes.some(box=>box[0]<=swept[0]&&box[1]<=swept[1]&&box[2]>=swept[2]&&box[3]>=swept[3])||
        !M.boxesClear(action.boxes))return null;
      const duration=action.t1-action.t0;
      if(moving){
        const axis=Math.abs(action.from[0]-action.to[0])>M.EPS?0:1;
        if(Math.abs(action.from[1-axis]-action.to[1-axis])>=M.EPS||M.V[action.heading][axis]===0)return null;
        const direction=M.direction(action.from,action.to), midpoint=M.interpolate(action.from,action.to,.5);
        const maxSpeed=D.movementSpeed(v.type,cargo)*M.terrainSpeed(midpoint,direction);
        if(duration+M.EPS<M.distance(action.from,action.to)/maxSpeed)return null;
      }
      if(turning){
        const turns=Math.abs(M.DIRECTIONS.indexOf(action.heading)-M.DIRECTIONS.indexOf(action.fromHeading));
        if(duration+M.EPS<Math.min(turns,4-turns)*profile(v).turn90S)return null;
      }
      if(action.done){
        const {kind,order,port}=action.done;
        const pickup=kind==="pickup";
        if((!pickup&&kind!=="delivery")||!remaining.has(order)||moving||turning)return null;
        const expectedPort=pickup?order.pickupPortId:order.deliveryPortId;
        const expectedDuration=pickup?order.pickupS:order.dropoffS;
        const dock=this.portMap.get(expectedPort), heading=PORT_DIR[dock.edge];
        const face=M.V[heading], at=dock.at.map((x,i)=>x-face[i]*D.nominal[v.type].length/2);
        const approach=dock.at.map((x,i)=>x-face[i]*PORT_APPROACH_M);
        if(port!==expectedPort||!M.same(action.to,at)||action.heading!==heading||duration+M.EPS<expectedDuration||
          !holdsPortForVisit(actions,index,port,approach))return null;
        const cargoIndex=cargo.indexOf(order);
        if(pickup){
          if(cargoIndex!==-1)return null;
          cargo.push(order);
          if(!D.cargoFits(profile(v),cargo))return null;
        }else{
          if(cargoIndex===-1)return null;
          cargo.splice(cargoIndex,1);
          remaining.delete(order);
        }
      }
      progresses||=moving||Boolean(action.done);
      const to=[...action.to];
      prefix.events.push({...action,from:[...action.from],to,boxes:action.boxes.map(box=>[...box]),
        resources:[...action.resources],done:action.done&&{...action.done}});
      prefix.point=to;prefix.heading=action.heading;prefix.seconds=action.t1;
    }
    const body=M.footprint(v.type,prefix.point,prefix.heading);
    const knownHold=this.scenario.verifiedPrefixHolds?.some(hold=>hold.heading===prefix.heading&&
      hold.vehicleTypes.includes(v.type)&&M.same(hold.at,prefix.point));
    if(!progresses||!knownHold||!M.boxesClear([body])||prefix.events.at(-1).resources.length||
      M.narrowAreas.some(area=>M.intersects(body,area.box)))return null;
    return {prefix,cargo};
  }
  canRechargeFrom(v,prefix,cargo,readyAtS,energy,deadlineMs){
    const docks=[...D.charges].sort((a,b)=>M.distance(prefix.point,a.approach)-M.distance(prefix.point,b.approach));
    const waitLimit=this.scenario.bookingHorizonS??210;
    for(const dock of docks){
      if(performance.now()>=deadlineMs)return false;
      const route=new M.Trip(v.type,prefix.point,prefix.heading);
      const face=M.V[dock.heading];
      const target=dock.port.map((x,i)=>x-face[i]*D.nominal[v.type].length/2);
      if(M.distance(prefix.point,target)*METER_ENERGY>energy-RESERVE)continue;
      this.approachCharger(route,v,dock,cargo,true);
      if(!route.valid)continue;
      const energyAtDock=energy-this.predictEnergy(route);
      if(energyAtDock<RESERVE)continue;
      const chargeTime=Math.max(3,(93-energyAtDock)/1.1+3);
      route.stop(chargeTime,"charging",[dock.id]);
      route.move(dock.approach,profile(v).dockReverseMps,"chargeDrive",{reverse:true,resources:[dock.id]});
      if(route.valid&&this.bookings.earliest(this.tripEntries(route),readyAtS,v.id,waitLimit)!==null)return true;
    }
    return false;
  }
  commitDeliveryPrefix(v,candidate,actionCount,orders,{horizonS,deadlineMs,onReject}){
    const mission=v.prefixOrders, reject=reason=>{onReject?.(reason);return null};
    if(!Number.isFinite(horizonS)||horizonS<=0||!Number.isFinite(deadlineMs))return reject("limits");
    if(performance.now()>=deadlineMs)return reject("budget");
    if(this.byId.get(v.id)!==v||!profile(v)||v.plan||v.phase!==(mission?"awaitingPrefix":"idle")||
      (this.scenario.fault?.robotId===v.id&&this.fault?.phase!=="done"))return reject("vehicleState");
    if(!orders.length||new Set(orders).size!==orders.length||!D.cargoFits(profile(v),orders))return reject("load");
    if(mission){
      if(orders.length!==mission.length||!v.cargo.every(order=>mission.includes(order)&&order.status==="onboard")||
        orders.some(order=>!mission.includes(order)||order.carrier!==v.id||
          !["reserved","onboard","delivered"].includes(order.status)||
          (order.status==="onboard"&&!v.cargo.includes(order))))return reject("custody");
    }else if(v.cargo.length||v.orderIds.length||orders.some(order=>order.status!=="waiting"||order.carrier!==null||
      !this.pending.get(order.pickupPortId)?.includes(order)))return reject("custody");
    const validated=this.deliveryPrefix(v,candidate,actionCount,orders);
    if(!validated)return reject("actions");
    if(performance.now()>=deadlineMs)return reject("budget");
    const {prefix,cargo}=validated, energy=v.energy-this.predictEnergy(prefix);
    if(prefix.seconds>horizonS)return reject("horizon");
    if(energy<RESERVE)return reject("energy");
    const booking=this.findBooking(v,prefix,{searchSeconds:horizonS-prefix.seconds,windowS:Infinity});
    if(!booking||booking.start+prefix.seconds>this.time+horizonS+M.EPS)return reject("occupied");
    const canRecharge=this.canRechargeFrom(v,prefix,cargo,booking.start+prefix.seconds,energy,deadlineMs);
    if(performance.now()>=deadlineMs)return reject("budget");
    if(!canRecharge)return reject("chargeUnconfirmed");
    prefix.deliveryMission=true;
    const label=mission?v.destination:orders.map(order=>order.id).join(" / ");
    this.commitBooking(v,prefix,label,booking);
    v.plan.deliveryPrefix=true;
    if(mission)return booking.start;
    v.prefixOrders=orders.slice();
    for(const order of orders){
      order.status="reserved";order.carrier=v.id;
      const queue=this.pending.get(order.pickupPortId);
      queue.splice(queue.indexOf(order),1);
    }
    v.orderIds=orders.map(order=>order.id);
    this.metrics.dispatched.add(v.id);
    return booking.start;
  }
  commitRegretDelivery(offers,limits){
    const {deadlineMs}=limits, byOrder=new Map();
    if(!Number.isFinite(deadlineMs))return null;
    for(const offer of offers){
      if(performance.now()>=deadlineMs)return null;
      const {order,vehicle,estimatedDeliveryS}=offer;
      const capacity=profile(vehicle);
      if(order.status!=="waiting"||this.byId.get(vehicle.id)!==vehicle||vehicle.plan||vehicle.phase!=="idle"||
        !capacity||!D.cargoFits(capacity,[order])||!Number.isFinite(estimatedDeliveryS)||estimatedDeliveryS<0)continue;
      if(!byOrder.has(order))byOrder.set(order,[]);
      byOrder.get(order).push(offer);
    }
    const priorities=Array.from(byOrder,([order,options])=>{
      options.sort((a,b)=>a.estimatedDeliveryS-b.estimatedDeliveryS);
      const best=options[0], alternate=options.find(option=>option.vehicle!==best.vehicle);
      const regret=alternate?alternate.estimatedDeliveryS-best.estimatedDeliveryS:Infinity;
      return {order,options,regret};
    }).sort((a,b)=>{
      if(a.regret!==b.regret)return a.regret>b.regret?-1:1;
      return a.order.releaseAtS-b.order.releaseAtS||a.options[0].estimatedDeliveryS-b.options[0].estimatedDeliveryS;
    });
    for(const {order,options} of priorities){
      for(const {vehicle,trip,actionCount} of options){
        if(performance.now()>=deadlineMs)return null;
        const start=this.commitDeliveryPrefix(vehicle,trip,actionCount,[order],limits);
        if(start!==null)return {order,vehicle,start};
      }
    }
    return null;
  }
  reserve(v,trip,label,options={}){
    const booking=this.findBooking(v,trip,options);
    return booking?this.commitBooking(v,trip,label,booking):null;
  }
  extendPrefix(v,trip=v.plan.trip){
    const plan=v.plan, events=trip.events;
    const from=plan.committedTo, to=this.sliceTo(trip,from,this.windowS);
    const pathEntries=this.tripEntries(trip,from,to), parking=this.tripParking(trip,to);
    const transfer=this.transferEntries(trip,from,to), ignore=transfer.length?[trip.transfer.id]:[];
    const initialBase=Math.max(plan.start,this.time-events[from].t0);
    const base=this.bookings.earliest([...pathEntries,...parking,...transfer],initialBase,v.id,this.windowS,ignore);
    if(base===null)return false;
    this.bookPrefix(v,trip,{start:base,from,to,pathEntries,parking,transfer});
    if(base>plan.start+M.EPS){
      this.shiftTrip(trip,from,base-plan.start);
      this.commit.delays++;
    }
    plan.committedTo=to;
    plan.trip=trip;
    plan.committedUntil=plan.start+events[to-1].t1;
    plan.until=plan.start+trip.seconds;
    plan.stalled=false;
    this.commit.extensions++;
    return true;
  }
  replanLeg(v){
    const plan=v.plan, original=plan.trip, from=plan.committedTo;
    const navigation=original.events[from].navigation;
    if(!navigation||plan.retryAt>this.time)return false;
    plan.retryAt=this.time+9;
    const last=original.events[from-1];
    const leg=new M.Trip(v.type,last.to,last.heading);
    const path=this.path(leg,navigation.to,[v.id],navigation);
    leg.follow(path,navigation.speed,navigation.stage,navigation.turn90S);
    if(!leg.valid)return false;
    let end=from+1;
    while(original.events[end]?.navigation===navigation)end++;
    const suffix=original.events.slice(end);
    // Docking expects the same approach heading as the original first service action.
    if(suffix.length&&leg.heading!==suffix[0].fromHeading){
      leg.turn(suffix[0].fromHeading,navigation.stage,navigation.turn90S);
    }
    if(!leg.valid)return false;
    const stamp=event=>({...event,t0:event.t0+last.t1,t1:event.t1+last.t1,navigation});
    const delta=last.t1+leg.seconds-original.events[end-1].t1;
    const updated=[...original.events.slice(0,from),...leg.events.map(stamp),
      ...suffix.map(event=>({...event,t0:event.t0+delta,t1:event.t1+delta}))];
    if(updated.length<=from)return false;
    if(profile(v)){
      const charge=updated.findIndex((event,index)=>index>=from&&event.done?.kind==="charge");
      const remaining=updated.slice(from,charge>=0?charge:undefined);
      const reserve=original.deliveryMission?RESERVE:2;
      if(this.predictEnergy({events:remaining})>v.energy-reserve)return false;
    }
    const trip=Object.assign(new M.Trip(v.type,original.point,original.heading),original,{
      events:updated,seconds:original.seconds+delta
    });
    if(!suffix.length)trip.heading=leg.heading;
    if(trip.transfer){
      const offset=leg.events.length-(end-from), transfer=trip.transfer;
      trip.transfer={...transfer,
        coupleIndex:transfer.coupleIndex<end?transfer.coupleIndex:transfer.coupleIndex+offset,
        repairIndex:transfer.repairIndex<end?transfer.repairIndex:transfer.repairIndex+offset};
    }
    return this.extendPrefix(v,trip);
  }
  holdPrefix(v){
    const plan=v.plan;
    if(plan.stalled||this.time+M.EPS<plan.committedUntil)return;
    this.commit.holds++;
    plan.stalled=true;
    this.note(v,"等待续承诺","已到前缀边界，等待可执行前缀");
  }
  charge(v){
    const choices=[...D.charges].sort((a,b)=>M.distance(v.at,a.approach)-M.distance(v.at,b.approach));
    let best=null;
    for(const dock of choices){
      for(const avoidHomes of [false,true]){
        const trip=this.buildCharge(v,dock,avoidHomes);
        if(!trip.valid)continue;
        const chargeIndex=trip.events.findIndex(e=>e.done?.kind==="charge");
        const chargeEvent=trip.events[chargeIndex];
        const energy=trip.events.slice(0,chargeIndex).reduce((sum,e)=>
          sum+M.distance(e.from,e.to)*METER_ENERGY+(e.t1-e.t0)*SERVICE_ENERGY,0);
        if(energy>v.energy-2)continue;
        const booking=this.findBooking(v,trip);
        if(!booking)continue;
        const finish=booking.start+chargeEvent.t1;
        if(!best||finish<best.finish)best={dock,trip,booking,finish};
        if(booking.start<=this.time+5)break;
      }
      if(best?.booking.start<=this.time+5)break;
    }
    if(!best)return false;
    this.commitBooking(v,best.trip,best.dock.id,best.booking);
    this.note(v,"预约充电",best.dock.id);
    return true;
  }
  checkout(v){
    const p=profile(v);
    for(const length of [1.2,.82,.54]){
      for(const [heading,axis] of Object.entries(M.V)){
        const t=new M.Trip(v.type,v.at,v.heading);
        t.turn(heading,"checkout",p.turn90S);
        t.move(v.at.map((x,i)=>x+axis[i]*length),Math.min(.65,p.emptyMps),"checkout");
        t.stop(.35,"checkout",[]);
        t.move(v.at,Math.min(.38,p.emptyMps),"checkout",{reverse:true});
        t.turn(v.heading,"checkout",p.turn90S);
        if(!t.valid||this.reserve(v,t,"上线检查",{searchSeconds:27})===null)continue;
        this.metrics.checkout.add(v.id);
        this.note(v,"上线检查","已预约出位、停稳和退回");
        return;
      }
    }
  }
  schedule(){
    this.bookings.cleanup(this.time);
    this.renewPrefixes();
    if(this.scenario.checkoutS&&this.time<this.scenario.checkoutS){
      for(const v of this.robots)if(!v.plan&&!this.metrics.checkout.has(v.id))this.checkout(v);
      return;
    }
    if(this.fault?.phase==="waiting"&&this.time>=this.fault.next) this.scheduleTow();
    let attempts=0;
    const first=this.nextRobot, count=this.robots.length;
    const priority=v=>v.energy<=27?0:this.metrics.dispatched.has(v.id)?2:1;
    const firstRound=this.scenario.firstRound&&this.metrics.dispatched.size<count;
    const holdRepeat=firstRound&&this.time<72;
    const candidates=this.robots.map((_,i)=>(first+i)%count)
      .filter(i=>{
        const v=this.robots[i];
        return !v.plan&&v.phase==="idle"&&v.nextPlan<=this.time&&
          (!holdRepeat||!this.metrics.dispatched.has(v.id)||v.energy<=27)&&
          (this.scenario.fault?.robotId!==v.id||this.fault?.phase==="done");
      }).sort((i,j)=>priority(this.robots[i])-priority(this.robots[j]));
    for(const index of candidates){
      if(attempts>=14)break;
      const v=this.robots[index];
      const choices=[...this.pending.entries()].filter(([,items])=>items.some(o=>o.eligibleTypes.includes(v.type)));
      if(!choices.length&&v.energy>27)continue;
      attempts++;
      this.nextRobot=(index+1)%count;
      v.nextPlan=this.time+3;
      if(v.energy<=27){this.charge(v);continue}
      choices.sort((a,b)=>{
        const rank=([port,items])=>M.distance(v.at,this.portMap.get(port).at)-Math.min(25,(this.time-items[0].releaseAtS)/6);
        return rank(a)-rank(b);
      });
      this.dispatch(v,choices,firstRound&&!this.metrics.dispatched.has(v.id));
    }
  }
  // Rolling commitment: extend the promised prefix before it runs out, or hold
  // at the last committed action until a new prefix is accepted.
  renewPrefixes(){
    for(const v of this.vehicles){
      const plan=v.plan;
      if(!plan||plan.committedTo>=plan.trip.events.length)continue;
      const next=plan.start+plan.trip.events[plan.committedTo].t0;
      if(next-this.time>COMMIT_LOOKAHEAD_S)continue;
      if(!this.extendPrefix(v)){
        this.holdPrefix(v);
        if(plan.stalled&&!this.replanLeg(v))this.requestPrefixYield(v);
      }
    }
  }
  dispatch(v,choices,firstRound){
    let best=null, needsEnergy=false;
    for(const batch of this.deliveryCandidates(v,choices,firstRound)){
      const base=this.buildDelivery(v,batch,firstRound);
      if(!base.valid)continue;
      const baseEnergy=this.predictEnergy(base);
      if(baseEnergy>v.energy-RESERVE){needsEnergy=true;continue}
      const firstUnload=base.events.find(e=>e.done?.kind==="delivery").t1;
      const waitLimit=firstRound?Math.min(330,this.scenario.durationS-this.time-firstUnload):undefined;
      if(firstRound&&waitLimit<0)continue;
      const plan=this.planDeliveryEnd(v,base,baseEnergy,firstRound,waitLimit);
      if(!plan)continue;
      const {trip,booking}=plan, finish=booking.start+firstUnload;
      if(!best||finish<best.finish)best={trip,booking,batch,finish};
      if(!firstRound||booking.start<=this.time+12)break;
    }
    if(!best){
      this.commit.deferred++;
      if(needsEnergy)this.charge(v);
      else this.requestYield(v);
      return;
    }
    const {trip,booking,batch}=best, inlet=batch[0].pickupPortId;
    const route=inlet+" → "+[...new Set(batch.map(o=>o.deliveryPortId))].join(" / ");
    const label=trip.deliveryEnd?.bayId?route+" · 接单点 "+trip.deliveryEnd.bayId:route;
    trip.deliveryMission=true;
    this.commitBooking(v,trip,label,booking);
    for(const order of batch){order.status="reserved";order.carrier=v.id}
    this.pending.set(inlet,this.pending.get(inlet).filter(o=>!batch.includes(o)));
    v.orderIds=batch.map(o=>o.id);
    this.metrics.dispatched.add(v.id);
    this.note(v,"接单",batch.length+" 件 · "+label+(Number.isFinite(this.windowS)?" · 前缀 "+this.windowS+" 秒":""));
  }
  // Rule 2, second option: the planner may move an idle vehicle that blocks a
  // bay exit. The move is planned and reserved through the same table.
  requestYield(v){
    if(this.time<this.nextYield||!this.nearbyDispatch)return false;
    const bay=D.stagingBays.find(item=>M.distance(item.at,v.at)<1.2);
    if(!bay)return false;
    const obstacles=this.bookings.obstacles(this.time,Infinity,{exclude:[v.id]});
    if(this.exitClear(v,bay,obstacles))return false;
    const exit=this.bayExit(bay), middle=[(bay.at[0]+exit[0])/2,(bay.at[1]+exit[1])/2];
    let blocker=null;
    for(const record of this.bookings.standingRecords(this.time,[v.id])){
      const owner=this.byId.get(record.owner);
      if(!owner||owner.plan||owner.phase!=="idle")continue;
      const center=[(record.box[0]+record.box[2])/2,(record.box[1]+record.box[3])/2];
      const span=M.distance(center,middle);
      if(span<6&&(!blocker||span<blocker.span))blocker={vehicle:owner,span};
    }
    if(!blocker)return false;
    this.nextYield=this.time+12;
    return this.moveAside(blocker.vehicle,v);
  }
  requestPrefixYield(v){
    if(this.time<this.nextYield||!this.nearbyDispatch)return false;
    const plan=v.plan;
    const from=plan.committedTo,to=this.sliceTo(plan.trip,from,this.windowS);
    const traversed=plan.trip.events.slice(from,to).flatMap(event=>event.boxes);
    const blocking=this.bookings.standingRecords(this.time,[v.id]).find(record=>{
      const owner=this.byId.get(record.owner);
      return owner?.phase==="idle"&&!owner.plan&&traversed.some(box=>M.intersects(box,record.box));
    });
    if(!blocking)return false;
    this.nextYield=this.time+12;
    return this.moveAside(this.byId.get(blocking.owner),v,traversed);
  }
  moveAside(blocker,requester,traversed=[]){
    const target=this.openBays(blocker,{point:blocker.at,seconds:0})
      .find(candidate=>M.distance(candidate.at,blocker.at)>1.5&&traversed.every(box=>
        !M.intersects(box,M.footprint(blocker.type,candidate.at,"east",M.radius(blocker.type)))));
    if(!target)return false;
    const trip=new M.Trip(blocker.type,blocker.at,blocker.heading);
    this.drive(trip,target.at,blocker,"stagingDrive");
    if(!trip.valid||this.predictEnergy(trip)>blocker.energy-6)return false;
    const booking=this.findBooking(blocker,trip,{searchSeconds:45});
    if(!booking)return false;
    this.commitBooking(blocker,trip,"让行挪车 "+target.id,booking);
    this.commit.yields++;
    this.note(blocker,"让行挪车","为 "+requester.id+" 让出 "+target.id);
    return true;
  }
  beginFault(){
    const config=this.scenario.fault,v=this.byId.get(config.robotId);
    v.phase="fault";
    this.fault={config,v,phase:"waiting",next:this.time};
    this.note(v,"故障停机","保留现场占用，等待小拖车");
  }
  scheduleTow(){
    const f=this.fault, damaged=f.v,tow=this.byId.get("T-小"), p=D.towProfiles[tow.type];
    const dock=D.repairs[f.config.repairIndex||0], stage=[46.7,damaged.at[1]];
    const offset=(D.nominal[damaged.type].length+D.nominal[tow.type].length)/2+D.nominal.couplerGap;
    const attach=[damaged.at[0]+offset,damaged.at[1]], carAt=[dock.port[0],dock.port[1]+D.nominal[damaged.type].length/2];
    const t=new M.Trip(tow.type,tow.at,tow.heading), id=damaged.id, consist={offset,type:damaged.type,id};
    this.drive(t,stage,tow,"towDrive");
    if(t.valid){
      t.turn("east","towDrive",p.uncoupledTurn90S);
      t.move(attach,p.uncoupledMps,"towDrive",{reverse:true});
      t.stop(f.config.couplingS,"coupling",["F-SVC"],{kind:"couple",id},[M.footprint(damaged.type,damaged.at,"east")]);
      const coupleIndex=t.events.length-1;
      t.move([carAt[0],stage[1]],p.coupledMps,"towing",{consist});
      const fromCar=[t.point[0]-offset,t.point[1]], toCar=[t.point[0],t.point[1]-offset];
      const r=offset+M.radius(damaged.type);
      t.add(t.point,"south",p.coupledTurn90S,"towing",[
        [t.point[0]-r,t.point[1]-r,t.point[0]+r,t.point[1]+r]
      ],[dock.label],null,{id,from:fromCar,to:toCar,turn:true,offset});
      t.move([carAt[0],carAt[1]+offset],p.coupledMps,"towing",{reverse:true,resources:[dock.label],consist});
      t.stop(2.5,"towing",[dock.label],{kind:"repair",id,at:carAt,dock:dock.label},
        [M.footprint(damaged.type,carAt,"south")]);
      const repairIndex=t.events.length-1;
      t.move([carAt[0],31.8],p.uncoupledMps,"clearRepair",{resources:[dock.label]});
      // The repair dock slot is a candidate action until the mission is accepted,
      // so it enters the same table instead of an extra box list.
      const carBox=M.footprint(damaged.type,carAt,"south");
      const tentative=this.bookings.tentative([carBox],0,Infinity);
      let exitPath;
      try{
        exitPath=this.path(t,tow.home,[id,tow.id],{
          speed:p.uncoupledMps,turn90S:p.uncoupledTurn90S
        });
      }finally{
        this.bookings.release(tentative);
      }
      t.follow(exitPath,p.uncoupledMps,"returning",p.uncoupledTurn90S);
      t.transfer={id,box:carBox,dock:dock.label,coupleIndex,repairIndex};
      const booking=this.findBooking(tow,t,{searchSeconds:360});
      if(booking){
        this.commitBooking(tow,t,dock.label,booking);
        f.phase="scheduled";
        this.note(tow,"接到救援任务",id+" → "+dock.label);
        return;
      }
    }
    f.next=this.time+4.5;
  }
  complete(v,done){
    if(!done)return;
    if(done.kind==="pickup"){
      const o=done.order;
      o.status="onboard";v.cargo.push(o);
      return;
    }
    if(done.kind==="delivery"){
      const o=done.order;
      if(o.status!=="onboard"||o.deliveryPortId!==done.port)throw new Error("订单交付状态异常 "+o.id);
      v.cargo=v.cargo.filter(item=>item!==o);
      o.status="delivered";o.deliveredAtS=this.time;v.delivered++;this.metrics.delivered++;
      v.lastDeliveryPort=done.port;
      this.deliveryTimes.push(this.time);
      this.note(v,"送达",o.id+" → "+done.port);
      return;
    }
    if(done.kind==="charge"){
      v.energy=Math.max(v.energy,92);v.chargeCount++;this.metrics.charges++;
      this.note(v,"充电完成",done.dock);
      return;
    }
    const damaged=this.byId.get(done.id);
    if(done.kind==="couple"){
      damaged.phase="towed";
      this.note(v,"挂接完成",damaged.id);
    }
    if(done.kind==="repair"){
      damaged.phase="repair";damaged.at=done.at;damaged.heading="south";
      this.fault.phase="repair";
      this.fault.repairUntil=this.time+this.fault.config.repairS;
      this.note(damaged,"进入维修",done.dock);
    }
  }
  updateVehicle(v){
    const plan=v.plan;
    if(!plan||this.time<plan.start-M.EPS)return;
    const elapsed=this.time-plan.start, events=plan.trip.events;
    // Never start an action that the short prefix does not cover.
    while(plan.index<plan.committedTo&&events[plan.index].t1<=elapsed+M.EPS){
      const e=events[plan.index++];
      const meters=M.distance(e.from,e.to);
      if(meters>0&&plan.trip.deliveryMission&&!plan.started){
        plan.started=true;
        if(!M.same(e.from,v.home)&&D.stagingBays.some(bay=>M.same(bay.at,e.from)))this.handoffMetrics.departuresFromStaging++;
      }
      v.meters+=meters;
      if(meters>0)v.distanceEvents++;
      if(profile(v))v.energy=Math.max(0,v.energy-meters*METER_ENERGY-(e.t1-e.t0)*SERVICE_ENERGY);
      v.at=e.to;v.heading=e.heading;
      if(e.car){
        const damaged=this.byId.get(e.car.id);damaged.at=e.car.to;damaged.heading=e.heading;
      }
      this.complete(v,e.done);
    }
    if(plan.index===events.length){
      if(plan.deliveryPrefix){
        if(v.prefixOrders.some(order=>order.status!=="delivered")){
          v.plan=null;v.phase="awaitingPrefix";
          return;
        }
        v.prefixOrders=null;
      }else if(plan.trip.deliveryMission){
        const end=plan.trip.deliveryEnd;
        if(end?.bayId){
          this.handoffMetrics.localStops++;
          this.note(v,"抵达接单点",end.bayId+" · 靠近 "+v.lastDeliveryPort);
        }else this.handoffMetrics.homeStops++;
        this.handoffMetrics.emptyAfterDeliveryM+=end?.meters??events.filter(e=>e.state==="returning")
          .reduce((distance,e)=>distance+M.distance(e.from,e.to),0);
      }
      v.phase=profile(v)?"idle":"standby";
      v.plan=null;v.orderIds=[];v.destination=null;
    }
  }
  releaseOrders(){
    while(this.orderIndex<this.orders.length&&this.orders[this.orderIndex].releaseAtS<=this.time+M.EPS){
      const o=this.orders[this.orderIndex++];
      o.status="waiting";this.pending.get(o.pickupPortId).push(o);this.metrics.released++;
    }
  }
  advance(until,includeSummary=true,onInterval){
    let guard=0;
    while(this.time<until-M.EPS||this.nextSchedule<=this.time+M.EPS){
      if(++guard>200000)throw new Error("advance guard time="+this.time+" until="+until+" next="+this.nextSchedule);
      // Only a committed action may wake the clock; a vehicle waiting at its
      // prefix boundary does not own a future wake-up time.
      const ends=this.vehicles.map(v=>{
        const plan=v.plan;
        if(!plan)return Infinity;
        if(this.time<plan.start-M.EPS)return plan.start;
        return plan.index<plan.committedTo?plan.start+plan.trip.events[plan.index].t1:Infinity;
      });
      const atFault=this.scenario.fault&&this.fault===null?this.scenario.fault.atS:Infinity;
      const atRepair=this.fault?.phase==="repair"?this.fault.repairUntil:Infinity;
      const release=this.orders[this.orderIndex]?.releaseAtS??Infinity;
      const burst=this.scenario.burst;
      const modeChange=burst?(this.burstPhase===0?burst.from:this.burstPhase===1?burst.to:Infinity):Infinity;
      const nextTime=Math.min(until,this.nextSchedule,atFault,atRepair,release,modeChange,...ends);
      // Sample the state before applying the events at the new boundary.
      if(onInterval&&nextTime>this.time)onInterval(this.time,nextTime);
      this.time=nextTime;
      if(this.time>=modeChange-M.EPS){
        this.burstPhase++;
        this.log(this.burstPhase===1?"双十一爆单开始":"恢复正常到货",this.burstPhase===1?"供包速率 ×2.5":"供包速率 ×1");
      }
      this.releaseOrders();
      for(const v of this.vehicles)this.updateVehicle(v);
      if(this.time>=atFault-M.EPS)this.beginFault();
      if(this.time>=atRepair-M.EPS){
        this.fault.phase="done";this.fault.v.phase="idle";this.metrics.repairs++;
        this.note(this.fault.v,"维修完成","已归还调度车队");
      }
      if(this.time>=this.nextSchedule-M.EPS){
        this.schedule();this.nextSchedule+=WAIT_TICK;
      }
      const moving=this.vehicles.filter(v=>{
        const e=v.plan?.trip.events[v.plan.index];
        return e&&v.plan.index<v.plan.committedTo&&this.time>=v.plan.start+e.t0&&M.distance(e.from,e.to)>M.EPS;
      }).length;
      this.metrics.peakMoving=Math.max(this.metrics.peakMoving,moving);
      if(this.time>=until-M.EPS)break;
    }
    return includeSummary?this.summary():undefined;
  }
  pose(v){
    const plan=v.plan,e=plan?.trip.events[plan.index];
    if(e&&this.time>=plan.start){
      if(plan.index>=plan.committedTo||this.time<plan.start+e.t0){
        // The next action is outside the committed prefix, so the vehicle waits here.
        return {at:e.from,heading:e.fromHeading??e.heading,angle:M.ANGLES[e.fromHeading??e.heading],
          phase:"planned",speed:0};
      }
      const f=Math.min(1,Math.max(0,(this.time-plan.start-e.t0)/(e.t1-e.t0)));
      return {at:M.interpolate(e.from,e.to,f),heading:e.heading,angle:M.turningAngle(e.fromHeading,e.heading,f),phase:e.state,
        speed:M.distance(e.from,e.to)/(e.t1-e.t0)};
    }
    if(v.phase==="towed"){
      const tow=this.tows.find(a=>a.plan?.trip.events[a.plan.index]?.car?.id===v.id);
      if(tow){
        const move=tow.plan.trip.events[tow.plan.index],f=Math.min(1,Math.max(0,(this.time-tow.plan.start-move.t0)/(move.t1-move.t0)));
        const at=move.car.turn?[move.from[0]-move.car.offset*Math.cos(f*Math.PI/2),move.from[1]-move.car.offset*Math.sin(f*Math.PI/2)]:
          M.interpolate(move.car.from,move.car.to,f);
        const distance=move.car.turn?move.car.offset*Math.PI/2:M.distance(move.car.from,move.car.to);
        return {at,heading:move.heading,angle:M.turningAngle(move.fromHeading,move.heading,f),phase:v.phase,
          speed:distance/(move.t1-move.t0)};
      }
    }
    return {at:v.at,heading:v.heading,angle:M.ANGLES[v.heading],phase:plan?"planned":v.phase,speed:0};
  }
  energyAt(v){
    const event=v.plan?.trip.events[v.plan.index];
    if(event?.state!=="charging")return v.energy;
    return Math.min(92,v.energy+Math.max(0,this.time-v.plan.start-event.t0)*1.1);
  }
  summary(){
    const backwardLimit=this.time-60;
    let firstRecent=this.deliveryTimes.length;
    while(firstRecent>0&&this.deliveryTimes[firstRecent-1]>backwardLimit)firstRecent--;
    const backlog=this.metrics.released-this.metrics.delivered;
    const pending=[...this.pending.values()].reduce((n,a)=>n+a.length,0);
    const onboard=this.vehicles.reduce((n,v)=>n+v.cargo.length,0);
    return {time:rounded(this.time),released:this.metrics.released,delivered:this.metrics.delivered,
      backlog,pending,onboard,reserved:backlog-pending-onboard,
      localStops:this.handoffMetrics.localStops,homeStops:this.handoffMetrics.homeStops,
      departuresFromStaging:this.handoffMetrics.departuresFromStaging,
      emptyAfterDeliveryM:rounded(this.handoffMetrics.emptyAfterDeliveryM),
      deliveredInLastMinute:this.deliveryTimes.length-firstRecent,
      waitingToDepart:this.robots.filter(v=>v.plan&&v.plan.start>this.time).length,
      moving:this.vehicles.filter(v=>this.pose(v).speed>0).length,peakMoving:this.metrics.peakMoving,
      dispatchedRobots:this.metrics.dispatched.size,activeRobots:this.robots.filter(v=>v.distanceEvents>0).length,servedRobots:this.robots.filter(v=>v.delivered>0).length,checkout:this.metrics.checkout.size,charges:this.metrics.charges,repairs:this.metrics.repairs,
      commitWindowS:Number.isFinite(this.windowS)?this.windowS:null,prefixCommits:this.commit.prefixes,prefixExtensions:this.commit.extensions,
      prefixDelays:this.commit.delays,prefixHolds:this.commit.holds,yields:this.commit.yields,
      waitingForPrefix:this.vehicles.filter(v=>v.plan?.stalled).length};
  }
}
globalThis.WarehouseSimulation={World,LABELS};
}
initWarehouseSimulation();
