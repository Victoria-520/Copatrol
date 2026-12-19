// @ts-check
function initWarehouseData(packOrId){
"use strict";
if(typeof module==="object"&&module.exports&&!globalThis.WarehouseMapPacks){
  require("./map-packs.js");
}
const HEADINGS=new Set(["north","east","south","west"]);
const EDGES=new Set(["N","E","S","W"]);
const ROAD_LEVELS=new Set(["wide","medium","small"]);
const EPS=1e-7;

function isPoint2(pt){
  return Array.isArray(pt)&&pt.length===2&&Number.isFinite(pt[0])&&Number.isFinite(pt[1]);
}
function isPositive(n){
  return typeof n==="number"&&Number.isFinite(n)&&n>0;
}
function isNonNegative(n){
  return typeof n==="number"&&Number.isFinite(n)&&n>=0;
}
function isRect(r){
  return Boolean(r&&typeof r==="object"&&typeof r.id==="string"&&r.id.trim()&&
    Number.isFinite(r.x)&&Number.isFinite(r.y)&&isPositive(r.w)&&isPositive(r.h));
}
function cloneData(value){
  return JSON.parse(JSON.stringify(value));
}

function validateMapPack(pack){
  const errors=[];
  if(!pack||typeof pack!=="object"||Array.isArray(pack)){
    return {valid:false,errors:["Map pack must be a non-null object"]};
  }
  const schema=globalThis.WarehouseMapPacks?.validateSchema;
  if(schema&&!schema(pack)){
    return {valid:false,errors:schema.errors.map(e=>
      (e.instancePath||"map")+" "+e.message+" "+JSON.stringify(e.params))};
  }
  if(pack.schemaVersion!=="copatrol-map-v1"){
    errors.push(`Unsupported schemaVersion "${pack.schemaVersion}" (expected "copatrol-map-v1")`);
  }
  if(typeof pack.id!=="string"||!pack.id.trim()){
    errors.push("Missing non-empty string id");
  }
  if(typeof pack.name!=="string"||!pack.name.trim()){
    errors.push("Missing non-empty string name");
  }
  if(!pack.road||typeof pack.road!=="object"||!pack.road.wide||!pack.road.medium||!pack.road.small){
    errors.push("Missing road color map {wide, medium, small}");
  }

  // Boundary: closed simple rectilinear polygon (>= 4 vertices, axis-aligned edges)
  let minX=Infinity, minY=Infinity, maxX=-Infinity, maxY=-Infinity, hasBounds=false;
  if(!Array.isArray(pack.boundary)||pack.boundary.length<4){
    errors.push("boundary must be an array of at least 4 [x, y] vertices");
  }else{
    for(let i=0;i<pack.boundary.length;i++){
      const a=pack.boundary[i], b=pack.boundary[(i+1)%pack.boundary.length];
      if(!isPoint2(a)){errors.push(`boundary[${i}] must be a finite [x, y] pair`);continue;}
      if(a[0]<minX)minX=a[0]; if(a[1]<minY)minY=a[1];
      if(a[0]>maxX)maxX=a[0]; if(a[1]>maxY)maxY=a[1];
      if(isPoint2(b)){
        const dx=Math.abs(b[0]-a[0]), dy=Math.abs(b[1]-a[1]);
        if(dx<=EPS&&dy<=EPS)errors.push(`boundary edge ${i} has zero length`);
        else if(dx>EPS&&dy>EPS)errors.push(`boundary edge ${i} is not axis-aligned`);
      }
    }
    if(!(maxX>minX+EPS&&maxY>minY+EPS)){
      errors.push("boundary must enclose positive width and height");
    }else{
      hasBounds=true;
    }
  }

  // Roads
  const roadIds=new Set();
  if(!Array.isArray(pack.roads)||!pack.roads.length){
    errors.push("roads must be a non-empty array");
  }else{
    for(let i=0;i<pack.roads.length;i++){
      const r=pack.roads[i];
      if(!isRect(r)||!ROAD_LEVELS.has(r.level)){
        errors.push(`roads[${i}] invalid rect or level`);
      }else if(roadIds.has(r.id)){
        errors.push(`Duplicate road id "${r.id}"`);
      }else roadIds.add(r.id);
    }
  }

  // Zones, shelves, barriers, terrains, waitZones, slots
  for(const field of ["zones","shelves","barriers","terrains","waitZones","slots"]){
    if(!Array.isArray(pack[field])){
      errors.push(`${field} must be an array`);
      continue;
    }
    const seen=new Set();
    for(let i=0;i<pack[field].length;i++){
      const item=pack[field][i];
      if(!isRect(item))errors.push(`${field}[${i}] must be a valid rectangle with id, x, y, w>0, h>0`);
      else if(seen.has(item.id))errors.push(`Duplicate ${field} id "${item.id}"`);
      else seen.add(item.id);
      if(field==="terrains"&&item&&typeof item==="object"){
        if(typeof item.kind!=="string"||!item.kind.trim())errors.push(`terrains[${i}] missing kind`);
        if(item.speedFactor!==undefined&&!isPositive(item.speedFactor))errors.push(`terrains[${i}] speedFactor must be > 0`);
        if(item.speedFactorByDirection&&typeof item.speedFactorByDirection==="object"){
          for(const [dir,val] of Object.entries(item.speedFactorByDirection)){
            if(!HEADINGS.has(dir)||!isPositive(val))errors.push(`terrains[${i}].speedFactorByDirection[${dir}] invalid`);
          }
        }
      }
    }
  }

  // Nominal dimensions & profiles
  if(!pack.nominal||typeof pack.nominal!=="object"||!isNonNegative(pack.nominal.couplerGap)){
    errors.push("nominal must be an object with non-negative couplerGap");
  }else{
    for(const t of ["S","M","L"]){
      const spec=pack.nominal[t];
      if(!spec||!isPositive(spec.length)||!isPositive(spec.width)){
        errors.push(`nominal.${t} must specify positive length and width`);
      }
    }
  }
  const transportKeys=new Set();
  if(!pack.transportProfiles||typeof pack.transportProfiles!=="object"){
    errors.push("transportProfiles must be an object");
  }else{
    for(const [k,p] of Object.entries(pack.transportProfiles)){
      transportKeys.add(k);
      if(!p||!isPositive(p.emptyMps)||!isPositive(p.fullMps)||!isPositive(p.maxKg)||
        !isPositive(p.maxL)||!isPositive(p.maxItemEdgeM)||!isNonNegative(p.turn90S)||!isPositive(p.dockReverseMps)){
        errors.push(`transportProfiles.${k} has invalid numeric parameters`);
      }
      if(!pack.nominal?.[k]||!isPositive(pack.nominal[k].length)||!isPositive(pack.nominal[k].width)){
        errors.push(`nominal.${k} missing for transportProfiles.${k}`);
      }
    }
    for(const req of ["S","M","L"]){
      if(!transportKeys.has(req))errors.push(`transportProfiles missing required profile "${req}"`);
    }
  }
  const towKeys=new Set();
  if(!pack.towProfiles||typeof pack.towProfiles!=="object"){
    errors.push("towProfiles must be an object");
  }else{
    for(const [k,p] of Object.entries(pack.towProfiles)){
      towKeys.add(k);
      if(!p||!isPositive(p.uncoupledMps)||!isPositive(p.coupledMps)||
        !isNonNegative(p.uncoupledTurn90S)||!isNonNegative(p.coupledTurn90S)){
        errors.push(`towProfiles.${k} has invalid numeric parameters`);
      }
    }
  }

  // Fleet & towHomes
  const vehicleIds=new Set();
  if(!Array.isArray(pack.fleet)||!pack.fleet.length){
    errors.push("fleet must be a non-empty array");
  }else{
    for(let i=0;i<pack.fleet.length;i++){
      const v=pack.fleet[i];
      if(!v||typeof v.id!=="string"||!v.id.trim()||!Number.isFinite(v.x)||!Number.isFinite(v.y)||
        !transportKeys.has(v.type)||!HEADINGS.has(v.heading)){
        errors.push(`fleet[${i}] invalid robot specification`);
      }else if(vehicleIds.has(v.id)){
        errors.push(`Duplicate vehicle id "${v.id}"`);
      }else vehicleIds.add(v.id);
    }
  }
  if(!Array.isArray(pack.towHomes)){
    errors.push("towHomes must be an array");
  }else{
    for(let i=0;i<pack.towHomes.length;i++){
      const t=pack.towHomes[i];
      if(!isRect(t)||!towKeys.has(t.type)||!isPoint2(t.center)||!HEADINGS.has(t.heading)){
        errors.push(`towHomes[${i}] invalid tow home specification`);
      }else if(!pack.nominal?.[t.type]||!isPositive(pack.nominal[t.type].length)||!isPositive(pack.nominal[t.type].width)){
        errors.push(`nominal.${t.type} missing for towHomes[${i}]`);
      }else if(vehicleIds.has(t.id)){
        errors.push(`Duplicate vehicle id "${t.id}"`);
      }else vehicleIds.add(t.id);
    }
  }
  if(pack.homeStagingOverrides!==undefined){
    if(!pack.homeStagingOverrides||typeof pack.homeStagingOverrides!=="object"||Array.isArray(pack.homeStagingOverrides)){
      errors.push("homeStagingOverrides must be an object mapping robotId -> [x, y]");
    }else{
      for(const [id,pt] of Object.entries(pack.homeStagingOverrides)){
        if(!isPoint2(pt))errors.push(`homeStagingOverrides.${id} must be a finite [x, y] pair`);
      }
    }
  }

  // Docks: charges, repairs, hubDocks
  const checkDocks=(field,requiredNonEmpty)=>{
    if(!Array.isArray(pack[field])||(requiredNonEmpty&&!pack[field].length)){
      errors.push(`${field} must be ${requiredNonEmpty?"a non-empty":"an"} array`);
      return;
    }
    const seen=new Set();
    for(let i=0;i<pack[field].length;i++){
      const d=pack[field][i];
      if(!isRect(d)||!isPoint2(d.port)||!isPoint2(d.target)||!isPoint2(d.approach)||!HEADINGS.has(d.heading)){
        errors.push(`${field}[${i}] invalid dock specification`);
      }else if(seen.has(d.id)){
        errors.push(`Duplicate ${field} id "${d.id}"`);
      }else seen.add(d.id);
    }
  };
  checkDocks("charges",true);
  checkDocks("repairs",false);
  checkDocks("hubDocks",false);

  // Inputs, outputs, rates & shares
  const portIds=new Set();
  for(const field of ["inputs","outputs"]){
    if(!Array.isArray(pack[field])||!pack[field].length){
      errors.push(`${field} must be a non-empty array`);
    }else{
      for(let i=0;i<pack[field].length;i++){
        const p=pack[field][i];
        if(!p||typeof p.id!=="string"||!p.id.trim()||!isPoint2(p.at)||!EDGES.has(p.edge)){
          errors.push(`${field}[${i}] invalid port specification`);
        }else if(hasBounds&&(p.at[0]<minX-EPS||p.at[0]>maxX+EPS||p.at[1]<minY-EPS||p.at[1]>maxY+EPS)){
          errors.push(`${field}[${i}] port "${p.id}" at [${p.at[0]}, ${p.at[1]}] is outside warehouse boundary`);
        }else if(portIds.has(p.id)){
          errors.push(`Duplicate port id "${p.id}"`);
        }else portIds.add(p.id);
      }
    }
  }
  if(!Array.isArray(pack.inletWeights)||pack.inletWeights.length!==(pack.inputs?.length??0)||!pack.inletWeights.every(isPositive)){
    errors.push("inletWeights must be positive numbers matching inputs.length");
  }
  if(!Array.isArray(pack.outputShares)||pack.outputShares.length!==(pack.outputs?.length??0)||!pack.outputShares.every(isPositive)){
    errors.push("outputShares must be positive numbers matching outputs.length");
  }
  if(!Array.isArray(pack.outputRates)||pack.outputRates.length!==(pack.outputs?.length??0)||!pack.outputRates.every(isPositive)){
    errors.push("outputRates must be positive numbers matching outputs.length");
  }
  if(!Array.isArray(pack.supplyRates)||!pack.supplyRates.length||!pack.supplyRates.every(isPositive)){
    errors.push("supplyRates must be a non-empty array of positive numbers");
  }
  if(!isPositive(pack.defaultInputRate))errors.push("defaultInputRate must be a positive number");
  if(!isPositive(pack.pickupLimitS))errors.push("pickupLimitS must be a positive number");
  if(!pack.arrivals||!isPositive(pack.arrivals.normal)||!isPositive(pack.arrivals.double11)){
    errors.push("arrivals must specify positive normal and double11 multipliers");
  }

  // Parcel classes
  if(!Array.isArray(pack.parcelClasses)||!pack.parcelClasses.length){
    errors.push("parcelClasses must be a non-empty array");
  }else{
    for(let i=0;i<pack.parcelClasses.length;i++){
      const c=pack.parcelClasses[i];
      if(!c||typeof c.id!=="string"||!c.id.trim()||!isPositive(c.minKg)||!isPositive(c.maxKg)||
        c.minKg>c.maxKg||!isPositive(c.chance)||!isPositive(c.pickupS)||
        !Array.isArray(c.sizeCm)||c.sizeCm.length!==3||
        !c.sizeCm.every(pair=>isPoint2(pair)&&pair[0]>0&&pair[0]<=pair[1])){
        errors.push(`parcelClasses[${i}] invalid parcel class`);
      }
    }
  }

  // Staging bays
  if(!Array.isArray(pack.stagingBays)||!pack.stagingBays.length){
    errors.push("stagingBays must be a non-empty array");
  }else{
    const bayIds=new Set();
    for(let i=0;i<pack.stagingBays.length;i++){
      const b=pack.stagingBays[i];
      if(!b||typeof b.id!=="string"||!b.id.trim()||!isPoint2(b.at)){
        errors.push(`stagingBays[${i}] invalid staging bay`);
      }else if(bayIds.has(b.id)){
        errors.push(`Duplicate stagingBay id "${b.id}"`);
      }else bayIds.add(b.id);
    }
  }

  // Narrow lanes
  if(!Array.isArray(pack.narrowLanes)){
    errors.push("narrowLanes must be an array");
  }else{
    const laneIds=new Set();
    for(let i=0;i<pack.narrowLanes.length;i++){
      const lane=pack.narrowLanes[i];
      if(!lane||typeof lane.id!=="string"||!lane.id.trim()||!roadIds.has(lane.road)||!isPositive(lane.widthM)){
        errors.push(`narrowLanes[${i}] must reference an existing road id and have positive widthM`);
      }else if(laneIds.has(lane.id)){
        errors.push(`Duplicate narrowLane id "${lane.id}"`);
      }else laneIds.add(lane.id);
    }
  }

  // Route nodes & route links
  const nodeIds=new Set();
  if(!Array.isArray(pack.routeNodes)||pack.routeNodes.length<2){
    errors.push("routeNodes must contain at least 2 [id, x, y] entries");
  }else{
    for(let i=0;i<pack.routeNodes.length;i++){
      const n=pack.routeNodes[i];
      if(!Array.isArray(n)||n.length!==3||typeof n[0]!=="string"||!n[0].trim()||
        !Number.isFinite(n[1])||!Number.isFinite(n[2])){
        errors.push(`routeNodes[${i}] must be [id, x, y]`);
      }else if(nodeIds.has(n[0])){
        errors.push(`Duplicate routeNode id "${n[0]}"`);
      }else nodeIds.add(n[0]);
    }
  }
  if(!Array.isArray(pack.routeLinks)||!pack.routeLinks.length){
    errors.push("routeLinks must be a non-empty array");
  }else{
    for(let i=0;i<pack.routeLinks.length;i++){
      const link=pack.routeLinks[i];
      if(!link||!nodeIds.has(link.from)||!nodeIds.has(link.to)||!isPositive(link.width)){
        errors.push(`routeLinks[${i}] must reference valid routeNodes with positive width`);
      }
      if(link&&link.via!==undefined&&(!Array.isArray(link.via)||!link.via.every(isPoint2))){
        errors.push(`routeLinks[${i}].via must be an array of [x, y] points`);
      }
    }
  }

  if(hasBounds&&errors.length===0)checkLayout(pack,errors);
  return {valid:errors.length===0,errors};
}

// A point on a wall can be a legitimate loading port. Test inclusively,
// including re-entrant corners; an enclosing rectangle loses the L cutout.
function checkLayout(pack,errors){
  const polygon=pack.boundary;
  const edges=polygon.map((a,i)=>[a,polygon[(i+1)%polygon.length]]);
  const between=(x,a,b)=>x>=Math.min(a,b)-EPS&&x<=Math.max(a,b)+EPS;
  for(let i=0;i<edges.length;i++){
    const [a,b]=edges[i];
    for(let j=i+2;j<edges.length;j++){
      if(i===0&&j===edges.length-1)continue;
      const [c,d]=edges[j];
      if([0,1].every(k=>between(a[k],c[k],d[k])||between(b[k],c[k],d[k])||
        between(c[k],a[k],b[k])||between(d[k],a[k],b[k]))){
        errors.push("boundary crosses or touches itself at edges "+i+" and "+j);
        return;
      }
    }
  }
  function check(label,p){
    if(!isPoint2(p)){errors.push(label+" requires a finite point");return}
    const [x,y]=p;
    let inside=false;
    for(const [[ax,ay],[bx,by]] of edges){
      if(between(x,ax,bx)&&between(y,ay,by))return; // rectilinear edge
      if((ay>y)!==(by>y)&&x<ax)inside=!inside;
    }
    if(!inside)errors.push(label+" outside warehouse boundary");
  }
  const ids=new Set();
  for(const key of ["inputs","outputs","fleet","towHomes","charges","repairs","hubDocks","narrowLanes"]){
    for(const item of pack[key]){
      if(ids.has(item.id))errors.push("Duplicate resource/vehicle id "+item.id);
      ids.add(item.id);
    }
  }
  for(const field of ["inputs","outputs","stagingBays"]){
    for(const p of pack[field])check(field+"."+p.id,p.at);
  }
  for(const v of pack.fleet)check("fleet."+v.id,[v.x,v.y]);
  for(const v of pack.towHomes)check("towHomes."+v.id,v.center);
  for(const [id,x,y] of pack.routeNodes)check("routeNodes."+id,[x,y]);
  for(const l of pack.routeLinks)for(const pt of l.via??[])check("routeLinks."+l.from,pt);
  for(const [id,pt] of Object.entries(pack.homeStagingOverrides??{}))check("homeStagingOverrides."+id,pt);
  for(const dock of [...pack.charges,...pack.repairs,...pack.hubDocks]){
    for(const k of ["port","target","approach"])check(dock.id+"."+k,dock[k]);
  }
  const recovery=pack.towRecovery;
  if(recovery?.towId&&!pack.towHomes.some(t=>t.id===recovery.towId))
    errors.push("Unknown towRecovery.towId");
  if(recovery?.couplingResource&&!pack.narrowLanes.some(l=>l.id===recovery.couplingResource))
    errors.push("Unknown towRecovery.couplingResource");
}
function seedRandom(seed){
  let state=seed>>>0;
  return ()=>{
    state=(state+0x6D2B79F5)>>>0;
    let value=Math.imul(state^(state>>>15),state|1);
    value^=value+Math.imul(value^(value>>>7),value|61);
    return ((value^(value>>>14))>>>0)/4294967296;
  };
}
function weightedIndex(value,weights){
  let remaining=value*weights.reduce((total,weight)=>total+weight,0);
  for(let i=0;i<weights.length-1;i++){
    remaining-=weights[i];
    if(remaining<0)return i;
  }
  return weights.length-1;
}
function cargoFits(profile,items){
  let kg=0, litres=0;
  for(const item of items){
    if(Math.max(item.dimensionsM.length,item.dimensionsM.width,item.dimensionsM.height)>profile.maxItemEdgeM)return false;
    kg+=item.weightKg;
    litres+=item.volumeM3*1000;
  }
  return kg<=profile.maxKg+1e-9&&litres<=profile.maxL+1e-9;
}

function buildWarehouseData(rawPack){
  const check=validateMapPack(rawPack);
  if(!check.valid){
    throw new Error("Invalid warehouse map pack: "+check.errors.join("; "));
  }
  const pack=cloneData(rawPack);
  const {
    road,boundary,roads,zones,shelves,barriers,terrains,nominal,fleet,
    charges,repairs,hubDocks,towHomes,inputs,outputs,
    transportProfiles,towProfiles,parcelClasses,
    inletWeights,supplyRates,defaultInputRate,outputShares,outputRates,arrivals,
    waitZones,stagingBays,narrowLanes,slots,routeNodes,routeLinks,pickupLimitS
  }=pack;
  const homeStagingOverrides=pack.homeStagingOverrides??{};
  const towRecovery=pack.towRecovery??null;
  const totalInletWeight=inletWeights.reduce((sum,weight)=>sum+weight,0);

  function movementSpeed(type,items){
    const v=transportProfiles[type];
    const kg=items.reduce((total,item)=>total+item.weightKg,0);
    // The 60% threshold is weight-based. Linear interpolation is the simulation assumption.
    const slowdown=Math.max(0,Math.min(1,(kg/v.maxKg-.6)/.4));
    return v.emptyMps+(v.fullMps-v.emptyMps)*slowdown;
  }
  function inletRate(index,total=defaultInputRate){
    return total*(inletWeights[index]/totalInletWeight);
  }
  function makeOrders(mode,seed,seconds,totalRate=defaultInputRate){
    const classWeights=parcelClasses.map(k=>k.chance);
    const orders=[];
    inputs.forEach((input,inletIndex)=>{
      const sample=seedRandom(seed^Math.imul(inletIndex+1,0x9e3779b9));
      // Keep parcel dimensions independent of the seeded arrival, destination, and weight sequence.
      const sampleSize=seedRandom(seed^Math.imul(inletIndex+1,0x85ebca6b));
      const interval=60/(inletRate(inletIndex,totalRate)*arrivals[mode]);
      let t=sample()*interval;
      let sequence=0;
      while(t<seconds){
        const box=parcelClasses[weightedIndex(sample(),classWeights)];
        const outputIndex=weightedIndex(sample(),outputShares);
        const weightKg=Number((box.minKg+(box.maxKg-box.minKg)*sample()).toFixed(2));
        const [length,width,height]=box.sizeCm.map(([min,max])=>
          (min+Math.floor(sampleSize()*(max-min+1)))/100);
        const item={classId:box.id,dimensionsM:{length,width,height},weightKg,
          volumeM3:Number((length*width*height).toFixed(6))};
        const id=input.id+"-"+String(++sequence).padStart(4,"0");
        orders.push({id,releaseAtS:Number(t.toFixed(6)),pickupPortId:input.id,deliveryPortId:outputs[outputIndex].id,
          ...item,pickupS:box.pickupS,dropoffS:60/outputRates[outputIndex],
          eligibleTypes:Object.keys(transportProfiles).filter(type=>cargoFits(transportProfiles[type],[item]))});
        t+=interval*(.65+.70*sample());
      }
    });
    return orders.sort((a,b)=>a.releaseAtS-b.releaseAtS||a.id.localeCompare(b.id));
  }
  // One monotone arrival clock shared by the browser, CLI and safety suite.
  // Warm-up orders are backlog released at t=0, not simulated earlier trips.
  function makeScenarioOrders(s,generate=makeOrders){
    const cutoff=s.orderCutoffS??s.durationS, warm=s.warmupS??0;
    const rate=s.inputRate??defaultInputRate, burst=s.burst;
    if(![cutoff,warm,rate].every(Number.isFinite)||cutoff<0||warm<0||rate<=0)
      throw new RangeError("Invalid scenario time or rate");
    if(burst&&(!Number.isFinite(burst.from)||!Number.isFinite(burst.to)||burst.from<0||burst.to<=burst.from))
      throw new RangeError("Invalid burst interval");
    const mult=burst?arrivals.double11:1;
    const extra=burst?(burst.to-burst.from)*(mult-1):0;
    const activeExtra=burst?Math.max(0,Math.min(cutoff,burst.to)-burst.from)*(mult-1):0;
    return generate("normal",s.seed,warm+cutoff+activeExtra,rate).map(o=>{
      let wall=o.releaseAtS-warm;
      if(burst&&wall>burst.from){
        const peakEnd=burst.from+(burst.to-burst.from)*mult;
        wall=wall<=peakEnd?burst.from+(wall-burst.from)/mult:wall-extra;
      }
      return {...o,releaseAtS:Math.max(0,wall)};
    }).filter(order=>order.releaseAtS<=cutoff);
  }
  function movementAllowed(from,to){
    const westward=from[0]-to[0];
    if(westward<=1e-7)return true;
    for(const area of this.terrains){
      if(!area.forbidWestbound)continue;
      const enter=Math.max(0,(from[0]-area.x-area.w)/westward);
      const leave=Math.min(1,(from[0]-area.x)/westward);
      if((leave-enter)*westward<=1e-7)continue;
      const y0=from[1]+(to[1]-from[1])*enter;
      const y1=from[1]+(to[1]-from[1])*leave;
      if(Math.max(y0,y1)>=area.y&&Math.min(y0,y1)<area.y+area.h)return false;
    }
    return true;
  }

  return {
    pickupLimitS,movementAllowed,road,boundary,roads,zones,shelves,barriers,terrains,nominal,fleet,
    charges,repairs,hubDocks,towHomes,inputs,outputs,transportProfiles,towProfiles,parcelClasses,
    inletRate,supplyRates,defaultInputRate,outputShares,outputRates,arrivals,waitZones,stagingBays,
    narrowLanes,slots,routeNodes,routeLinks,makeOrders,makeScenarioOrders,cargoFits,movementSpeed,
    mapId:pack.id,mapName:pack.name,mapDescription:pack.description??"",schemaVersion:pack.schemaVersion,
    inletWeights,homeStagingOverrides,towRecovery,
    validateMapPack,buildWarehouseData,loadMap,getMapPack:()=>cloneData(pack)
  };
}

// Fallback default pack used only when warehouse-data.js is evaluated standalone in a bare VM without map-packs.js.
// Kept in deterministic sync with maps/warehouse-l60x38.json by scripts/sync-map-packs.cjs.
const FALLBACK_DEFAULT_PACK=/* SYNC_DEFAULT_PACK_START */{"schemaVersion":"copatrol-map-v1","id":"warehouse-l60x38","name":"60m×38m L型标准整仓（50车）","description":"Canonical 60m×38m L-shaped warehouse with 10 inputs, 10 outputs, 10 chargers, 4 repairs, 2 transfer hub docks, 50 S/M/L robots, 2 tow vehicles, slow zone, one-way uphill ramp, S01 & F-SVC narrow lanes, and 22 staging bays.","road":{"wide":"#dad5ee","medium":"#d5eaf4","small":"#e2efe1"},"boundary":[[0,0],[44,0],[44,9],[60,9],[60,38],[0,38]],"roads":[{"id":"W01","x":0,"y":0,"w":44,"h":3.6,"level":"wide"},{"id":"W02","x":0,"y":3.6,"w":3.6,"h":30.8,"level":"wide"},{"id":"W03","x":0,"y":34.4,"w":60,"h":3.6,"level":"wide"},{"id":"W04","x":56.4,"y":9,"w":3.6,"h":25.4,"level":"wide"},{"id":"W05","x":40.4,"y":0,"w":3.6,"h":12.6,"level":"wide"},{"id":"W06","x":44,"y":9,"w":12.4,"h":3.6,"level":"wide"},{"id":"W07","x":28.2,"y":3.6,"w":3.6,"h":30.8,"level":"wide"},{"id":"W08","x":45.9,"y":29.5,"w":10.5,"h":4.9,"level":"wide"},{"id":"MID01","x":3.6,"y":21,"w":24.6,"h":3,"level":"medium"},{"id":"MID02","x":31.8,"y":21,"w":24.6,"h":3,"level":"medium"},{"id":"S01","x":39.8,"y":24,"w":2,"h":10.4,"level":"small"},{"id":"F-SVC","x":42.3,"y":29.5,"w":3.6,"h":1.6,"level":"small"}],"zones":[{"id":"A","x":4.6,"y":4.6,"w":22.6,"h":16.4},{"id":"B","x":32.6,"y":4.6,"w":7.8,"h":10.6},{"id":"C","x":44.1,"y":12.6,"w":12.3,"h":8.4},{"id":"D","x":14.2,"y":24.35,"w":13.4,"h":10.05},{"id":"E","x":32.4,"y":24.35,"w":7.4,"h":10.05},{"id":"F","x":41.8,"y":24.35,"w":4.1,"h":10.05}],"shelves":[{"id":"货架1","x":5.6,"y":4.6,"w":13.7,"h":1.6},{"id":"货架2","x":5.6,"y":7.8,"w":13.7,"h":1.6},{"id":"货架3","x":5.6,"y":11,"w":20.6,"h":1.6},{"id":"货架4","x":5.6,"y":14.2,"w":20.6,"h":1.6},{"id":"货架5","x":5.6,"y":17.4,"w":20.6,"h":1.6},{"id":"货架6","x":33.3,"y":5.1,"w":1.6,"h":9.6},{"id":"货架7","x":36.5,"y":5.1,"w":1.6,"h":9.6},{"id":"货架8","x":50.15,"y":14.85,"w":5.65,"h":1.6},{"id":"货架9","x":44.5,"y":17.85,"w":11.3,"h":1.4},{"id":"货架10","x":15.5,"y":24.9,"w":11.6,"h":1.6},{"id":"货架11","x":14.8,"y":28.1,"w":9.85,"h":1.6},{"id":"货架12","x":16.1,"y":31.3,"w":11.05,"h":1.6},{"id":"货架13","x":33.3,"y":24.7,"w":1.6,"h":9.2},{"id":"货架14","x":36.5,"y":24.7,"w":1.6,"h":9.2},{"id":"货架15","x":42.3,"y":24.7,"w":3.6,"h":1.6},{"id":"货架16","x":42.3,"y":27.9,"w":3.6,"h":1.6},{"id":"货架17","x":42.3,"y":31.1,"w":3.6,"h":1.6}],"barriers":[{"id":"禁行储物区","x":20,"y":4.6,"w":7.2,"h":5.6},{"id":"P-A1","x":24.45,"y":21.1,"w":0.86,"h":0.75},{"id":"P-A2","x":26.45,"y":23.18,"w":0.86,"h":0.82},{"id":"P-C1","x":44.55,"y":21,"w":0.88,"h":1.3},{"id":"P-C2","x":47.42,"y":22.72,"w":0.86,"h":1.28},{"id":"S01-W1","x":39.71,"y":24.22,"w":0.09,"h":4.21,"kind":"lane-barrier"},{"id":"S01-W2","x":39.71,"y":29.68,"w":0.09,"h":4.56,"kind":"lane-barrier"},{"id":"S01-E1","x":41.8,"y":24.22,"w":0.09,"h":5.27,"kind":"lane-barrier"},{"id":"S01-E2","x":41.8,"y":31.11,"w":0.09,"h":3.13,"kind":"lane-barrier"}],"terrains":[{"id":"G-慢速地面","x":3.6,"y":21,"w":16.4,"h":3,"kind":"rough","speedFactor":0.7},{"id":"G-上坡","x":44,"y":9,"w":12.4,"h":3.6,"kind":"slope","uphillDirection":"east","forbidWestbound":true,"speedFactorByDirection":{"east":0.5,"west":0.85}}],"nominal":{"S":{"length":0.5,"width":0.5},"M":{"length":0.75,"width":0.75},"L":{"length":1,"width":1},"towLarge":{"length":2.5,"width":1.5},"towSmall":{"length":0.8,"width":0.8},"couplerGap":0.1},"fleet":[{"zone":"A","x":8,"y":7,"id":"R01","type":"S","heading":"east"},{"zone":"A","x":13,"y":7,"id":"R02","type":"M","heading":"east"},{"zone":"A","x":17,"y":7,"id":"R03","type":"L","heading":"east"},{"zone":"A","x":8,"y":10.2,"id":"R04","type":"S","heading":"east"},{"zone":"A","x":13,"y":10.2,"id":"R05","type":"M","heading":"east"},{"zone":"A","x":17,"y":10.2,"id":"R06","type":"S","heading":"east"},{"zone":"A","x":10,"y":13.4,"id":"R07","type":"L","heading":"east"},{"zone":"A","x":17,"y":13.4,"id":"R08","type":"M","heading":"east"},{"zone":"A","x":10,"y":16.6,"id":"R09","type":"S","heading":"east"},{"zone":"A","x":21,"y":20,"id":"R10","type":"L","heading":"east"},{"zone":"B","x":35.7,"y":6.2,"id":"R11","type":"M","heading":"east"},{"zone":"B","x":39,"y":6.2,"id":"R12","type":"S","heading":"east"},{"zone":"B","x":35.7,"y":8.6,"id":"R13","type":"M","heading":"east"},{"zone":"B","x":39,"y":8.6,"id":"R14","type":"L","heading":"east"},{"zone":"B","x":35.7,"y":11,"id":"R15","type":"S","heading":"east"},{"zone":"B","x":39,"y":11,"id":"R16","type":"M","heading":"east"},{"zone":"B","x":35.7,"y":13.4,"id":"R17","type":"S","heading":"east"},{"zone":"B","x":39,"y":13.4,"id":"R18","type":"L","heading":"east"},{"zone":"C","x":50.6,"y":13.75,"id":"R19","type":"S","heading":"east"},{"zone":"C","x":52.6,"y":13.75,"id":"R20","type":"M","heading":"east"},{"zone":"C","x":54.6,"y":13.75,"id":"R21","type":"S","heading":"east"},{"zone":"C","x":50.6,"y":17.15,"id":"R22","type":"S","heading":"east"},{"zone":"C","x":52.6,"y":17.15,"id":"R23","type":"M","heading":"east"},{"zone":"C","x":54.6,"y":17.15,"id":"R24","type":"S","heading":"east"},{"zone":"C","x":48,"y":20.1,"id":"R25","type":"L","heading":"east"},{"zone":"C","x":52,"y":20.1,"id":"R26","type":"M","heading":"east"},{"zone":"D","x":16,"y":27.3,"id":"R27","type":"M","heading":"east"},{"zone":"D","x":19,"y":27.3,"id":"R28","type":"S","heading":"east"},{"zone":"D","x":22,"y":27.3,"id":"R29","type":"L","heading":"east"},{"zone":"D","x":25,"y":27.3,"id":"R30","type":"M","heading":"east"},{"zone":"D","x":16,"y":30.5,"id":"R31","type":"S","heading":"east"},{"zone":"D","x":19,"y":30.5,"id":"R32","type":"M","heading":"east"},{"zone":"D","x":22,"y":30.5,"id":"R33","type":"L","heading":"east"},{"zone":"D","x":25,"y":30.5,"id":"R34","type":"S","heading":"east"},{"zone":"E","x":35.7,"y":25.6,"id":"R35","type":"M","heading":"east"},{"zone":"E","x":38.95,"y":25.6,"id":"R36","type":"S","heading":"east"},{"zone":"E","x":35.7,"y":27.9,"id":"R37","type":"L","heading":"east"},{"zone":"E","x":38.95,"y":27.9,"id":"R38","type":"M","heading":"east"},{"zone":"E","x":35.7,"y":30.2,"id":"R39","type":"S","heading":"east"},{"zone":"E","x":38.95,"y":30.2,"id":"R40","type":"M","heading":"east"},{"zone":"E","x":35.7,"y":32.6,"id":"R41","type":"S","heading":"east"},{"zone":"E","x":38.95,"y":32.6,"id":"R42","type":"S","heading":"east"},{"zone":"F","x":42.65,"y":27.1,"id":"R43","type":"M","heading":"east"},{"zone":"F","x":44.05,"y":27.1,"id":"R44","type":"L","heading":"east"},{"zone":"F","x":45.45,"y":27.1,"id":"R45","type":"S","heading":"east"},{"zone":"F","x":43,"y":30.3,"id":"R46","type":"M","heading":"east"},{"zone":"F","x":44.4,"y":30.3,"id":"R47","type":"L","heading":"east"},{"zone":"F","x":42.65,"y":33.55,"id":"R48","type":"S","heading":"east"},{"zone":"F","x":44.05,"y":33.55,"id":"R49","type":"M","heading":"east"},{"zone":"F","x":45.45,"y":33.55,"id":"R50","type":"L","heading":"east"}],"homeStagingOverrides":{"R02":[10.9,0.88],"R03":[13.2,0.88],"R05":[21.8,0.88],"R06":[24.2,0.88],"R07":[26.3,0.88],"R13":[33.1,3.92],"R15":[36.9,3.92],"R23":[55.65,13.57],"R37":[32.32,28.46],"R39":[32.32,31],"R28":[16.4,33.74],"R29":[19,33.74],"R32":[22,33.74],"R33":[24.7,33.74],"R43":[55.7,33.05],"R44":[53.95,33.3],"R46":[46.7,32.75],"R47":[46.7,34.02]},"towRecovery":{"towId":"T-小","stageX":46.7,"clearY":31.8,"couplingResource":"F-SVC"},"charges":[{"id":"C01","kind":"charge","x":4.25,"y":24.64,"w":2.75,"h":1.32,"port":[4.65,25.3],"target":[5.15,25.3],"approach":[8.72,25.3],"heading":"west"},{"id":"C02","kind":"charge","x":4.25,"y":26.36,"w":2.75,"h":1.32,"port":[4.65,27.02],"target":[5.15,27.02],"approach":[8.72,27.02],"heading":"west"},{"id":"C03","kind":"charge","x":4.25,"y":28.080000000000002,"w":2.75,"h":1.32,"port":[4.65,28.740000000000002],"target":[5.15,28.740000000000002],"approach":[8.72,28.740000000000002],"heading":"west"},{"id":"C04","kind":"charge","x":4.25,"y":29.8,"w":2.75,"h":1.32,"port":[4.65,30.46],"target":[5.15,30.46],"approach":[8.72,30.46],"heading":"west"},{"id":"C05","kind":"charge","x":4.25,"y":31.52,"w":2.75,"h":1.32,"port":[4.65,32.18],"target":[5.15,32.18],"approach":[8.72,32.18],"heading":"west"},{"id":"C06","kind":"charge","x":10.45,"y":24.64,"w":2.75,"h":1.32,"port":[12.8,25.3],"target":[12.3,25.3],"approach":[8.72,25.3],"heading":"east"},{"id":"C07","kind":"charge","x":10.45,"y":26.36,"w":2.75,"h":1.32,"port":[12.8,27.02],"target":[12.3,27.02],"approach":[8.72,27.02],"heading":"east"},{"id":"C08","kind":"charge","x":10.45,"y":28.080000000000002,"w":2.75,"h":1.32,"port":[12.8,28.740000000000002],"target":[12.3,28.740000000000002],"approach":[8.72,28.740000000000002],"heading":"east"},{"id":"C09","kind":"charge","x":10.45,"y":29.8,"w":2.75,"h":1.32,"port":[12.8,30.46],"target":[12.3,30.46],"approach":[8.72,30.46],"heading":"east"},{"id":"C10","kind":"charge","x":10.45,"y":31.52,"w":2.75,"h":1.32,"port":[12.8,32.18],"target":[12.3,32.18],"approach":[8.72,32.18],"heading":"east"}],"repairs":[{"id":"R01-FIX","label":"M01","kind":"repair","x":47.92,"y":24.3,"w":1.96,"h":5.1,"port":[48.9,24.62],"target":[48.9,25.12],"approach":[48.9,30.12],"heading":"south","reverseEntry":true},{"id":"R02-FIX","label":"M02","kind":"repair","x":50.06,"y":24.3,"w":1.96,"h":5.1,"port":[51.04,24.62],"target":[51.04,25.12],"approach":[51.04,30.12],"heading":"south","reverseEntry":true},{"id":"R03-FIX","label":"M03","kind":"repair","x":52.2,"y":24.3,"w":1.96,"h":5.1,"port":[53.18,24.62],"target":[53.18,25.12],"approach":[53.18,30.12],"heading":"south","reverseEntry":true},{"id":"R04-FIX","label":"M04","kind":"repair","x":54.34,"y":24.3,"w":1.96,"h":5.1,"port":[55.32,24.62],"target":[55.32,25.12],"approach":[55.32,30.12],"heading":"south","reverseEntry":true}],"hubDocks":[{"id":"H01-I","kind":"hub-in","x":32.95,"y":17.15,"w":2.6,"h":3.55,"port":[34.25,17.46],"target":[34.25,17.96],"approach":[34.25,21.36],"heading":"north"},{"id":"H01-O","kind":"hub-out","x":36.6,"y":17.15,"w":2.6,"h":3.55,"port":[37.9,17.46],"target":[37.9,17.96],"approach":[37.9,21.36],"heading":"north"}],"towHomes":[{"id":"T-大","x":44.35,"y":12.85,"w":2.62,"h":4.65,"type":"towLarge","center":[45.66,15.25],"heading":"north"},{"id":"T-小","x":47.16,"y":12.85,"w":2.62,"h":4.65,"type":"towSmall","center":[48.47,15.25],"heading":"north"}],"inputs":[{"at":[8,0],"edge":"N","id":"IN01"},{"at":[16,0],"edge":"N","id":"IN02"},{"at":[28,0],"edge":"N","id":"IN03"},{"at":[0,10],"edge":"W","id":"IN04"},{"at":[0,17],"edge":"W","id":"IN05"},{"at":[50,9],"edge":"N","id":"IN06"},{"at":[0,29],"edge":"W","id":"IN07"},{"at":[60,12.8],"edge":"E","id":"IN08"},{"at":[39,38],"edge":"S","id":"IN09"},{"at":[37.5,0],"edge":"N","id":"IN10"}],"outputs":[{"at":[60,16],"edge":"E","id":"OUT01"},{"at":[60,20],"edge":"E","id":"OUT02"},{"at":[60,27],"edge":"E","id":"OUT03"},{"at":[60,31],"edge":"E","id":"OUT04"},{"at":[24,38],"edge":"S","id":"OUT05"},{"at":[30,38],"edge":"S","id":"OUT06"},{"at":[0,5.8],"edge":"W","id":"OUT07"},{"at":[0,24.3],"edge":"W","id":"OUT08"},{"at":[60,35],"edge":"E","id":"OUT09"},{"at":[12,38],"edge":"S","id":"OUT10"}],"inletWeights":[12,20,14,24,6,14,12,12,12,14],"supplyRates":[12,16,20,28],"defaultInputRate":12,"outputShares":[15,14,12,10,7,9,8,8,8,9],"outputRates":[13,12,11,10,6,9,9,9,8,9],"arrivals":{"normal":1,"double11":2.5},"pickupLimitS":90,"transportProfiles":{"S":{"name":"S 快速轻载","emptyMps":1.45,"fullMps":0.95,"maxKg":12,"maxL":42,"maxItemEdgeM":0.34,"turn90S":0.65,"dockReverseMps":0.27},"M":{"name":"M 均衡","emptyMps":1.2,"fullMps":0.78,"maxKg":30,"maxL":100,"maxItemEdgeM":0.42,"turn90S":0.8,"dockReverseMps":0.23},"L":{"name":"L 慢速重载","emptyMps":0.95,"fullMps":0.6,"maxKg":60,"maxL":185,"maxItemEdgeM":0.55,"turn90S":1.05,"dockReverseMps":0.18}},"towProfiles":{"towSmall":{"name":"小拖车","uncoupledMps":0.55,"coupledMps":0.36,"uncoupledTurn90S":1.1,"coupledTurn90S":1.75},"towLarge":{"name":"大拖车","uncoupledMps":0.45,"coupledMps":0.28,"uncoupledTurn90S":1.45,"coupledTurn90S":2.3}},"parcelClasses":[{"id":"XS","name":"小件","sizeCm":[[18,22],[14,17],[10,14]],"minKg":0.2,"maxKg":1.5,"chance":47,"pickupS":2},{"id":"S","name":"标准件","sizeCm":[[26,30],[22,25],[19,22]],"minKg":0.6,"maxKg":5.5,"chance":33,"pickupS":3},{"id":"M","name":"中件","sizeCm":[[32,39],[29,32],[27,29]],"minKg":2,"maxKg":10,"chance":15,"pickupS":4},{"id":"L","name":"大件","sizeCm":[[46,54],[40,46],[36,40]],"minKg":4,"maxKg":22,"chance":5,"pickupS":6}],"waitZones":[{"id":"Q-C","x":4.3,"y":33.03,"w":2.55,"h":1.22,"label":"充电待位"},{"id":"Q-H","x":32.05,"y":24.05,"w":1.15,"h":1.3,"label":"中转待位"},{"id":"Q-M","x":40.98,"y":18.63,"w":2.4,"h":1.75,"label":"维修待位（单车）"},{"id":"Y-EF","x":38.12,"y":28.43,"w":1.68,"h":1.25,"label":"普通车避让位"},{"id":"P-F","x":45.95,"y":24.45,"w":1.38,"h":3.85,"label":"小拖车准备位"}],"stagingBays":[{"id":"Q01","at":[3.9,5.6]},{"id":"Q02","at":[4,9.8]},{"id":"Q03","at":[3.75,20.05]},{"id":"Q04","at":[0.87,26.65]},{"id":"Q05","at":[3.3,31.95]},{"id":"Q06","at":[55.15,20.1]},{"id":"Q07","at":[59.12,18.05]},{"id":"Q08","at":[59.12,23.9]},{"id":"Q09","at":[59.12,29.05]},{"id":"Q10","at":[59.12,33.1]},{"id":"Q11","at":[59.12,37.1]},{"id":"Q12","at":[7.1,37.12]},{"id":"Q13","at":[15.2,37.12]},{"id":"Q14","at":[18.1,37.12]},{"id":"Q15","at":[21.1,37.12]},{"id":"Q16","at":[26.3,37.12]},{"id":"Q17","at":[33.05,37.12]},{"id":"Q18","at":[36.1,37.12]},{"id":"Q19","at":[42.8,37.12]},{"id":"Q20","at":[48.4,37.12]},{"id":"Q21","at":[52.15,37.12]},{"id":"Q22","at":[55.25,37.12]}],"narrowLanes":[{"id":"S01","road":"S01","widthM":2,"gates":{"north":[40.8,24],"south":[40.8,34.4]},"exitStops":{"north":[40.8,23.35],"south":[40.8,35.05]},"directions":["north","south"],"maxConcurrentVehicles":1,"vehicleTypes":["S","M","L"],"release":"entire-footprint-outside"},{"id":"F-SVC","road":"F-SVC","widthM":1.6,"gates":{"west":[42.3,30.3],"east":[45.9,30.3]},"directions":["west","east"],"maxConcurrentVehicles":1,"vehicleTypes":["S","M","L"],"recovery":{"entry":"east","towType":"towSmall","faultClosesOrdinaryAccess":true,"exclusiveUnit":"tow-consist"},"release":"entire-footprint-outside"}],"slots":[{"id":"B01","x":32.82,"y":15.6,"w":0.92,"h":1.07},{"id":"B02","x":33.92,"y":15.6,"w":0.92,"h":1.07},{"id":"B03","x":35.02,"y":15.6,"w":0.92,"h":1.07},{"id":"B04","x":36.12,"y":15.6,"w":0.92,"h":1.07},{"id":"B05","x":37.22,"y":15.6,"w":0.92,"h":1.07},{"id":"B06","x":38.32,"y":15.6,"w":0.92,"h":1.07}],"routeNodes":[["NW",1.8,1.8],["N0",30,1.8],["NE",42.2,1.8],["TOP",42.2,10.8],["E0",58.2,10.8],["L0",1.8,22.5],["X0",30,22.5],["E1",58.2,22.5],["SW",1.8,36.2],["S0",30,36.2],["SE",58.2,36.2],["MX",51.6,36.2],["MA",51.6,31.5],["HX",36.1,22.5],["EJ",40.8,22.5],["EF-N",40.8,24],["EF-S",40.8,34.4],["ES",40.8,36.2],["FC",47.48,30.3],["F0",44.4,30.3],["F-W",42.3,30.3],["F-E",45.9,30.3],["FJ",40.8,30.3],["CH",8.72,22.5],["CS",8.72,36.2]],"routeLinks":[{"from":"NW","to":"N0","width":3.6,"candidateOnly":true},{"from":"N0","to":"NE","width":3.6,"candidateOnly":true},{"from":"NE","to":"TOP","width":3.6,"candidateOnly":true},{"from":"TOP","to":"E0","width":3.6,"candidateOnly":true},{"from":"NW","to":"L0","width":3.6,"candidateOnly":true},{"from":"L0","to":"SW","width":3.6,"candidateOnly":true},{"from":"SE","to":"E1","width":3.6,"candidateOnly":true},{"from":"E1","to":"E0","width":3.6,"candidateOnly":true},{"from":"SW","to":"CS","width":3.6,"candidateOnly":true},{"from":"CS","to":"S0","width":3.6,"candidateOnly":true},{"from":"S0","to":"ES","width":3.6,"candidateOnly":true},{"from":"ES","to":"MX","width":3.6,"candidateOnly":true},{"from":"MX","to":"SE","width":3.6,"candidateOnly":true},{"from":"N0","to":"X0","width":3.6,"candidateOnly":true},{"from":"X0","to":"S0","width":3.6,"candidateOnly":true},{"from":"L0","to":"CH","width":3,"candidateOnly":true},{"from":"CH","to":"X0","width":3,"candidateOnly":true},{"from":"X0","to":"HX","width":3,"candidateOnly":true},{"from":"HX","to":"EJ","width":3,"candidateOnly":true},{"from":"EJ","to":"E1","width":3,"candidateOnly":true,"via":[[43.55,22.5],[43.55,23.16],[46.42,23.16],[46.42,21.85],[49.09,21.85],[49.09,22.5]]},{"from":"MX","to":"MA","width":3.6,"candidateOnly":true},{"from":"MA","to":"FC","width":3.6,"candidateOnly":true},{"from":"FC","to":"F-E","width":1.6,"candidateOnly":true},{"from":"F-E","to":"F0","width":1.6,"candidateOnly":true,"exclusiveResource":"F-SVC"},{"from":"F0","to":"F-W","width":1.6,"candidateOnly":true,"exclusiveResource":"F-SVC"},{"from":"F-W","to":"FJ","width":1.6,"candidateOnly":true,"exclusiveResource":"S01"},{"from":"CH","to":"CS","width":3.45,"candidateOnly":true},{"from":"EJ","to":"EF-N","width":2,"candidateOnly":true},{"from":"EF-N","to":"FJ","width":2,"candidateOnly":true,"exclusiveResource":"S01"},{"from":"FJ","to":"EF-S","width":2,"candidateOnly":true,"exclusiveResource":"S01"},{"from":"EF-S","to":"ES","width":2,"candidateOnly":true}]}/* SYNC_DEFAULT_PACK_END */;

function resolvePack(input){
  const registry=globalThis.WarehouseMapPacks;
  if(input&&typeof input==="object")return input;
  const id=typeof input==="string"&&input.trim()?input.trim():(registry?.defaultId??"warehouse-l60x38");
  const found=registry?.get?.(id)??registry?.packs?.[id]??(id==="warehouse-l60x38"?FALLBACK_DEFAULT_PACK:null);
  if(!found){
    throw new Error(`Unknown warehouse map pack "${id}"`);
  }
  return found;
}

function loadMap(nextPackOrId){
  const data=buildWarehouseData(resolvePack(nextPackOrId));
  globalThis.WarehouseData=data;
  if(typeof module==="object"&&module.exports)module.exports=data;
  return data;
}

const data=loadMap(packOrId);
globalThis.initWarehouseData=initWarehouseData;
return data;
}
initWarehouseData();
