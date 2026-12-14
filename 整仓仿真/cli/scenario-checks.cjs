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
function inspect(w){
  const D=WarehouseData, M=WarehouseMotion;
  const bodies=w.vehicles.map(v=>{
    const pose=w.pose(v), body=M.orientedBody(v.type,pose.at,pose.angle), {box}=body;
    assert(M.boxesClear([box]),v.id+" intersects the warehouse at "+w.time);
    if(D.transportProfiles[v.type])assert(D.cargoFits(D.transportProfiles[v.type],v.cargo),v.id+" exceeds payload");
    return {v,box,body};
  });
  for(const area of M.narrowAreas){
    const occupants=bodies.filter(x=>M.intersects(x.box,area.box));
    const jointRescue=area.id==="F-SVC"&&w.fault?.phase==="scheduled"&&occupants.length===2&&
      occupants.some(x=>x.v.id==="T-小"&&["towDrive","coupling","towing"].includes(w.pose(x.v).phase))&&
      occupants.some(x=>x.v.id===w.fault.v.id&&["fault","towed"].includes(x.v.phase));
    assert(occupants.length<=1||jointRescue,area.id+" has multiple occupants at "+w.time);
  }
  for(let i=0;i<bodies.length;i++){
    for(let j=i+1;j<bodies.length;j++){
      const a=bodies[i],b=bodies[j];
      assert(!M.bodiesOverlap(a.body,b.body),a.v.id+" and "+b.v.id+" overlap at "+w.time);
    }
  }
  for(const order of w.orders.slice(0,w.orderIndex)){
    if(order.status==="onboard")assert(w.byId.get(order.carrier)?.cargo.some(item=>(item.parcel??item)===order),
      "Lost onboard parcel "+order.id);
    if(order.status==="delivered")assert(order.deliveredAtS>=order.releaseAtS,"Invalid delivery time "+order.id);
  }
}

module.exports={readOrders,inspect};
