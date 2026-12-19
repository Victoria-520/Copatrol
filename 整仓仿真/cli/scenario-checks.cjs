// @ts-check
"use strict";
const fs=require("node:fs");
const assert=require("node:assert/strict");

function readOrders(file){
  const D=WarehouseData;
  const lines=fs.readFileSync(file,"utf8").replace(/^\uFEFF/,"").trimEnd().split(/\r?\n/);
  const parseLine=line=>line.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/).map(field=>
    field.startsWith('"')&&field.endsWith('"')?field.slice(1,-1).replace(/""/g,'"'):field);
  const columns=parseLine(lines.shift());
  const fields=["包裹号","仿真进件_s","投入口","投出口","货类","长_cm","宽_cm","高_cm","重量_kg","体积_L","装货_s","卸货_s","可装车型"];
  assert(lines.length&&new Set(columns).size===columns.length&&fields.every(field=>columns.includes(field)),
    "Invalid order CSV headers or empty data");
  const rows=lines.map((line,index)=>{
    const values=parseLine(line);
    assert(values.length===columns.length,"Invalid CSV row "+(index+2));
    const row=Object.fromEntries(columns.map((column,i)=>[column,values[i]]));
    const number=field=>row[field].trim()===""?NaN:Number(row[field]);
    return {id:row["包裹号"],releaseAtS:number("仿真进件_s"),pickupPortId:row["投入口"],deliveryPortId:row["投出口"],
      classId:row["货类"],dimensionsM:{length:number("长_cm")/100,width:number("宽_cm")/100,height:number("高_cm")/100},
      weightKg:number("重量_kg"),volumeL:number("体积_L"),pickupS:number("装货_s"),dropoffS:number("卸货_s"),
      declaredTypes:row["可装车型"].split("/")};
  });
  const inputs=new Set(D.inputs.map(port=>port.id)), outputs=new Set(D.outputs.map(port=>port.id));
  const ids=new Set();
  return rows.map((order,index)=>{
    const {id,releaseAtS,pickupPortId,deliveryPortId,classId,dimensionsM,weightKg,volumeL,pickupS,dropoffS,declaredTypes}=order;
    const positive=value=>Number.isFinite(value)&&value>0;
    const fail="Invalid order at row "+(index+1);
    assert(typeof id==="string"&&id.trim()&& !ids.has(id),fail+" (id)");
    assert(Number.isFinite(releaseAtS)&&releaseAtS>=0&&inputs.has(pickupPortId)&&outputs.has(deliveryPortId),
      fail+" (release time or ports)");
    assert(D.parcelClasses.some(parcel=>parcel.id===classId)&&dimensionsM&&
      ["length","width","height"].every(axis=>positive(dimensionsM[axis]))&&
      [weightKg,volumeL,pickupS,dropoffS].every(positive),fail+" (parcel or service data)");
    ids.add(id);
    const volumeM3=dimensionsM.length*dimensionsM.width*dimensionsM.height;
    const eligibleTypes=Object.keys(D.transportProfiles).filter(type=>
      D.cargoFits(D.transportProfiles[type],[{dimensionsM,weightKg,volumeM3}]));
    assert(Math.abs(volumeM3*1000-volumeL)<=.001+WarehouseMotion.EPS,fail+" (volume disagrees with dimensions)");
    assert(eligibleTypes.length&&declaredTypes.length===eligibleTypes.length&&eligibleTypes.every(type=>declaredTypes.includes(type)),
      fail+" (eligible vehicle types disagree with capacities)");
    return {id,releaseAtS,pickupPortId,deliveryPortId,classId,dimensionsM,weightKg,volumeM3,eligibleTypes,pickupS,dropoffS};
  }).sort((a,b)=>a.releaseAtS-b.releaseAtS||a.id.localeCompare(b.id));
}
const ENERGY_FLOOR_EPS=1e-6;

function verifyOrderState(world,ordersOrExpected,options={}){
  const collect=Boolean(options?.collect);
  const eps=globalThis.WarehouseMotion?.EPS??1e-7;
  const violations=[];
  const fail=(code,message,extra={})=>{
    const entry={kind:"cargo",code,timeS:world.time,message,...extra};
    violations.push(entry);
    if(!collect)assert.fail(message);
  };
  const summary=world.summary();
  const {released,delivered,pending,onboard,reserved,backlog}=summary;
  if(backlog!==pending+onboard+reserved){
    fail("backlog_sum","Backlog does not equal pending+onboard+reserved at "+world.time,
      {backlog,pending,onboard,reserved});
  }
  if(released!==delivered+backlog){
    fail("released_sum","Released does not equal delivered+backlog at "+world.time,
      {released,delivered,backlog});
  }
  if(Array.isArray(ordersOrExpected)){
    if(world.orders.length!==ordersOrExpected.length){
      fail("order_stream_length","Order stream length changed from "+ordersOrExpected.length+" to "+world.orders.length,
        {expected:ordersOrExpected.length,actual:world.orders.length});
    }
  }else if(ordersOrExpected&&typeof ordersOrExpected==="object"){
    if(ordersOrExpected.released!==undefined&&ordersOrExpected.released!==released){
      fail("released_mismatch","Released order count differs from the recorded stream",
        {expected:ordersOrExpected.released,actual:released});
    }
    if(ordersOrExpected.delivered!==undefined&&ordersOrExpected.delivered!==delivered){
      fail("delivered_mismatch","Final unload count differs from executed world state",
        {expected:ordersOrExpected.delivered,actual:delivered});
    }
    if(ordersOrExpected.backlog!==undefined&&ordersOrExpected.backlog!==backlog){
      fail("backlog_mismatch","Backlog differs from executed world state",
        {expected:ordersOrExpected.backlog,actual:backlog});
    }
    if(ordersOrExpected.firstPickup!==undefined&&typeof world.pickupSummary==="function"){
      const actualPickup=world.pickupSummary();
      for(const key of ["limitS","onTime","lateStarted","overdueUnstarted","notDueUnstarted","violations"]){
        if(ordersOrExpected.firstPickup[key]!==actualPickup[key]){
          fail("first_pickup_mismatch","First pickup outcomes differ from executed world state ("+key+")",
            {key,expected:ordersOrExpected.firstPickup[key],actual:actualPickup[key]});
        }
      }
    }
  }

  const ids=new Set();
  const expectedIds=Array.isArray(ordersOrExpected)?new Set(ordersOrExpected.map(o=>o.id)):null;
  for(const o of world.orders){
    if(!o.id||ids.has(o.id))fail("duplicate_id","Invalid or duplicate parcel "+o.id,{orderId:o.id});
    if(expectedIds&&!expectedIds.has(o.id))fail("unknown_order","Order not in input "+o.id,{orderId:o.id});
    ids.add(o.id);
  }
  if(released!==world.orderIndex||world.orderIndex>world.orders.length){
    fail("order_index","Release index disagrees with the stream",{released,orderIndex:world.orderIndex});
  }
  const pendingOrders=new Set();
  const cargoOwners=new Map();
  const releasedParcels=new Set(world.orders.slice(0,world.orderIndex));

  function parcelFor(job){
    const parcel=job.parcel??job;
    if(!releasedParcels.has(parcel)){
      fail("unknown_parcel","Unknown physical parcel "+job.id,{orderId:job.id});
      return parcel;
    }
    if(job.parcel){
      if(job.id!==parcel.id)fail("relay_id_mismatch","Relay job id differs from parcel "+parcel.id,{orderId:parcel.id});
      if(job.status!==parcel.status)fail("relay_status_mismatch","Relay job status differs from parcel "+parcel.id,{orderId:parcel.id});
      if(job.carrier!==parcel.carrier)fail("relay_carrier_mismatch","Relay job carrier differs from parcel "+parcel.id,{orderId:parcel.id});
      if(job.leg!==1&&job.leg!==2)fail("relay_leg_invalid","Invalid relay leg for "+parcel.id,{orderId:parcel.id,leg:job.leg});
      const expectedPickup=job.leg===1?parcel.pickupPortId:world.relay?.outlet;
      const expectedDelivery=job.leg===1?world.relay?.inlet:parcel.deliveryPortId;
      if(job.pickupPortId!==expectedPickup){
        fail("relay_pickup_port","Invalid relay pickup port for "+parcel.id,{orderId:parcel.id,leg:job.leg});
      }
      if(job.deliveryPortId!==expectedDelivery){
        fail("relay_delivery_port","Invalid relay delivery port for "+parcel.id,{orderId:parcel.id,leg:job.leg});
      }
      if(job.leg===2&&!(parcel.relay?.depositedAtS<=world.time+eps&&parcel.firstPickupStartS!=null)){
        fail("relay_leg2_timing","Relay leg 2 active before deposit or first pickup for "+parcel.id,{orderId:parcel.id});
      }
    }
    return parcel;
  }

  let reservedOrders=0,deliveredOrders=0;
  for(const [inlet,queue] of world.pending){
    for(const order of queue){
      if(inlet!==order.pickupPortId){
        fail("wrong_inlet_queue","Order queued at other inlet "+order.id,{orderId:order.id,inlet,pickupPortId:order.pickupPortId});
      }
      if(order.status!=="waiting"){
        fail("nonwaiting_in_pending","Nonwaiting order in inlet queue "+order.id,{orderId:order.id,status:order.status});
      }
      const parcel=parcelFor(order);
      if(pendingOrders.has(parcel)){
        fail("duplicate_pending","Duplicate order in inlet queue "+order.id,{orderId:order.id});
      }
      pendingOrders.add(parcel);
    }
  }

  for(const vehicle of world.vehicles){
    for(const order of vehicle.cargo){
      if(order.status!=="onboard"){
        fail("nononboard_in_cargo","Nononboard order in vehicle "+order.id,{orderId:order.id,vehicleId:vehicle.id,status:order.status});
      }
      if(order.carrier!==vehicle.id){
        fail("custody_mismatch","Custody differs from carrier "+order.id,{orderId:order.id,vehicleId:vehicle.id,carrier:order.carrier});
      }
      const parcel=parcelFor(order);
      if(cargoOwners.has(parcel)){
        fail("duplicate_onboard","Duplicate onboard parcel "+order.id,{orderId:order.id,vehicles:[cargoOwners.get(parcel),vehicle.id]});
      }
      cargoOwners.set(parcel,vehicle.id);
    }
  }

  for(const order of releasedParcels){
    if(!["waiting","reserved","onboard","delivered"].includes(order.status)){
      fail("invalid_status","Invalid order status "+order.id,{orderId:order.id,status:order.status});
    }
    if(pendingOrders.has(order)!==(order.status==="waiting")){
      fail("pending_mismatch","Pending queue mismatch "+order.id,{orderId:order.id,status:order.status});
    }
    if(cargoOwners.has(order)!==(order.status==="onboard")){
      fail("cargo_mismatch","Cargo mismatch "+order.id,{orderId:order.id,status:order.status,carrier:order.carrier});
    }
    if(order.status==="reserved"){
      if(!world.byId.get(order.carrier)?.orderIds.includes(order.id)){
        fail("lost_reserved","Lost reserved parcel "+order.id,{orderId:order.id,carrier:order.carrier});
      }
      if(order.relay){
        const owners=world.robots.flatMap(v=>(v.prefixOrders??[]).filter(job=>
          job.status==="reserved"&&job.parcel===order).map(job=>({v,job})));
        if(owners.length!==1){
          fail("relay_reservation_owners","Relay reservation must have one owner for "+order.id,{orderId:order.id,ownerCount:owners.length});
        }else{
          if(owners[0].v.id!==order.carrier){
            fail("relay_owner_mismatch","Relay reservation owner differs from carrier "+order.id,{orderId:order.id,owner:owners[0].v.id,carrier:order.carrier});
          }
          parcelFor(owners[0].job);
        }
      }
      reservedOrders++;
    }
    if(order.status==="delivered"){
      deliveredOrders++;
      if(!Number.isFinite(order.deliveredAtS)||order.deliveredAtS>world.time+eps){
        fail("missing_delivered_time","Missing executed unload "+order.id,{orderId:order.id});
      }else if(order.deliveredAtS<order.releaseAtS-eps){
        fail("invalid_delivery_time","Invalid delivery time "+order.id,{orderId:order.id,releaseAtS:order.releaseAtS,deliveredAtS:order.deliveredAtS});
      }
    }
    if(order.firstPickupStartS!=null&&order.firstPickupStartS<order.releaseAtS-eps){
      fail("pickup_before_arrival","Pickup before arrival "+order.id,{orderId:order.id,releaseAtS:order.releaseAtS,firstPickupStartS:order.firstPickupStartS});
    }
  }

  if(deliveredOrders!==delivered){
    fail("delivered_count_mismatch","Final delivery ledger mismatch at "+world.time,{expected:delivered,actual:deliveredOrders});
  }
  if(pendingOrders.size!==pending){
    fail("pending_count_mismatch","Pending count mismatch at "+world.time,{expected:pending,actual:pendingOrders.size});
  }
  if(cargoOwners.size!==onboard){
    fail("onboard_count_mismatch","Onboard count mismatch at "+world.time,{expected:onboard,actual:cargoOwners.size});
  }
  if(reservedOrders!==reserved){
    fail("reserved_count_mismatch","Reserved count mismatch at "+world.time,{expected:reserved,actual:reservedOrders});
  }

  return {
    pending,onboard,reserved,delivered,released,
    lostOrDuplicatedCargo:violations.length,
    violations,
    ok:violations.length===0
  };
}

// Read only the native buckets. No reconstructed calendar: an otherwise
// correct plan with a missing row is unsafe as well. Ignore expired rows
// (a parked hold can be released exactly as it starts).
/** @param {WarehouseInstance} world @param {(issue:object)=>void} record */
function checkBookings(world,record){
  const M=WarehouseMotion, cells=world.bookings?.cells, now=world.time;
  let count=0;
  function fail(code,owner,key){
    count++;
    record({kind:"illegalReservation",code,vehicleId:owner,key,timeS:now,
      message:code+" "+owner+" "+key+" at "+now});
  }
  if(!(cells instanceof Map)){
    fail("missing_calendar",null,null);
    return count;
  }
  function checkRecords(vehicle,records){
    for(const r of records??[]){
      if(r.t1<=now+M.EPS)continue;
      if(r.owner!==vehicle.id||!r.keys.length)fail("invalid_binding",vehicle.id,null);
      for(const key of r.keys){
        if(!cells.get(key)?.includes(r))fail("missing_reservation",vehicle.id,key);
      }
    }
  }
  for(const v of world.vehicles){
    checkRecords(v,v.plan?.pathRecords);
    checkRecords(v,v.plan?.prevHold);
    checkRecords(v,v.queuedPlan?.pathRecords);
    checkRecords(v,v.queuedPlan?.prevHold);
    checkRecords(v,v.hold);
  }
  // Only the assigned pair can jointly occupy the disabled vehicle's
  // footprint or its lane before coupling completes.
  const f=world.fault, tow=f?.phase==="scheduled"?f.tow:null;
  const coupling=tow?.plan?.trip?.events.find(ev=>ev.done?.kind==="couple"&&ev.done.id===f.v.id);
  function couplingOverlap(key,a,b){
    if(!coupling||!((a.owner===tow.id&&b.owner===f.v.id)||(b.owner===tow.id&&a.owner===f.v.id)))return false;
    if(key.startsWith("@")&&!f.couplingResources?.includes(key.slice(1)))return false;
    const start=tow.plan.start;
    return Math.min(a.t1,b.t1)<=start+coupling.t1+M.EPS&&
      (key.startsWith("@")||Math.max(a.t0,b.t0)>=start+coupling.t0-M.EPS);
  }
  for(const [key,list] of cells){
    if(typeof key!=="string")continue; // PARKED is a secondary index of these rows.
    let prev=-Infinity;
    for(let i=0;i<list.length;i++){
      const a=list[i];
      if(a.t0<prev)fail("unsorted_bucket",a.owner,key);
      prev=a.t0;
      if(!Number.isFinite(a.t0)||!(a.t1>=a.t0)||!world.byId.has(a.owner)||!a.keys.includes(key)){
        fail("malformed_reservation",a.owner,key);
        continue;
      }
      if(a.t1<=now+M.EPS)continue;
      for(let j=i+1;j<list.length;j++){
        const b=list[j];
        if(b.t0>=a.t1-M.EPS)break;
        if(a.owner===b.owner||b.t1<=Math.max(a.t0,now)+M.EPS||b.t1<=b.t0+M.EPS)continue;
        if(a.box&&b.box&&!M.intersects(a.box,b.box))continue;
        if(!couplingOverlap(key,a,b))fail("overlapping_reservations",a.owner,key);
      }
    }
  }
  return count;
}

function auditWorldSnapshot(world,orders,options={}){
  const D=WarehouseData, M=WarehouseMotion;
  const collect=Boolean(options?.collect);
  const violations=[];
  let collisions=0, narrowLaneViolations=0, overloadViolations=0, lostOrDuplicatedCargo=0, energyViolations=0;

  const record=(entry)=>{
    violations.push(entry);
    if(!collect)assert.fail(entry.message);
  };

  const bodies=world.vehicles.map(v=>{
    const pose=world.pose(v), body=M.orientedBody(v.type,pose.at,pose.angle), {box}=body;
    if(!M.boxesClear([box])){
      collisions++;
      record({kind:"collision",subtype:"obstacle",timeS:world.time,vehicleId:v.id,
        message:v.id+" intersects the warehouse at "+world.time});
    }
    if(D.transportProfiles[v.type]&&!D.cargoFits(D.transportProfiles[v.type],v.cargo)){
      overloadViolations++;
      record({kind:"overload",timeS:world.time,vehicleId:v.id,cargoCount:v.cargo.length,
        message:v.id+" exceeds payload at "+world.time});
    }
    const rawEnergy=v.energy;
    const liveEnergy=typeof world.energyAt==="function"?world.energyAt(v):rawEnergy;
    if(!Number.isFinite(rawEnergy)||rawEnergy<-ENERGY_FLOOR_EPS||!Number.isFinite(liveEnergy)||liveEnergy<-ENERGY_FLOOR_EPS){
      energyViolations++;
      record({kind:"energy",timeS:world.time,vehicleId:v.id,energy:rawEnergy,energyAt:liveEnergy,
        message:v.id+" violated energy floor (energy="+rawEnergy+", energyAt="+liveEnergy+") at "+world.time});
    }
    return {v,box,body};
  });

  for(const area of M.narrowAreas){
    const occupants=bodies.filter(x=>M.intersects(x.box,area.box));
    const jointRescue=world.fault?.phase==="scheduled"&&world.fault.couplingResources?.includes(area.id)&&occupants.length===2&&
      occupants.some(x=>x.v===world.fault.tow&&world.tows.includes(x.v)&&["towDrive","coupling","towing"].includes(world.pose(x.v).phase))&&
      occupants.some(x=>x.v.id===world.fault.v.id&&["fault","towed"].includes(x.v.phase));
    if(occupants.length>1&&!jointRescue){
      narrowLaneViolations++;
      record({kind:"narrowLane",timeS:world.time,areaId:area.id,occupants:occupants.map(x=>x.v.id),
        message:area.id+" has multiple occupants at "+world.time});
    }
  }

  for(let i=0;i<bodies.length;i++){
    for(let j=i+1;j<bodies.length;j++){
      const a=bodies[i],b=bodies[j];
      if(M.bodiesOverlap(a.body,b.body)){
        collisions++;
        record({kind:"collision",subtype:"vehicleOverlap",timeS:world.time,vehicles:[a.v.id,b.v.id],
          message:a.v.id+" and "+b.v.id+" overlap at "+world.time});
      }
    }
  }

  const illegalReservations=checkBookings(world,record);
  const orderAudit=verifyOrderState(world,orders,{collect:true});
  for(const entry of orderAudit.violations){
    lostOrDuplicatedCargo++;
    record(entry);
  }

  return {
    collisions,
    illegalReservations,
    narrowLaneViolations,
    overloadViolations,
    lostOrDuplicatedCargo,
    energyViolations,
    violations,
    passed:violations.length===0
  };
}

function inspect(w,options){
  return auditWorldSnapshot(w,undefined,options);
}

module.exports={readOrders,inspect,verifyOrderState,auditWorldSnapshot,ENERGY_FLOOR_EPS};
