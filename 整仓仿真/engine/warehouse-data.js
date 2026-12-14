function initWarehouseData(){
"use strict";
const road = {wide:"#dad5ee",medium:"#d5eaf4",small:"#e2efe1"};
const boundary = [[0,0],[44,0],[44,9],[60,9],[60,38],[0,38]];
const roads = [
  ["W01",0,0,44,3.6,"wide"],["W02",0,3.6,3.6,30.8,"wide"],
  ["W03",0,34.4,60,3.6,"wide"],["W04",56.4,9,3.6,25.4,"wide"],
  ["W05",40.4,0,3.6,12.6,"wide"],["W06",44,9,12.4,3.6,"wide"],
  ["W07",28.2,3.6,3.6,30.8,"wide"],
  ["W08",45.9,29.5,10.5,4.9,"wide"],
  ["MID01",3.6,21,24.6,3,"medium"],["MID02",31.8,21,24.6,3,"medium"],
  ["S01",39.8,24,2,10.4,"small"],["F-SVC",42.3,29.5,3.6,1.6,"small"]
].map(([id,x,y,w,h,level])=>({id,x,y,w,h,level}));
const zones = [
  ["A",4.6,4.6,22.6,16.4],["B",32.6,4.6,7.8,10.6],["C",44.1,12.6,12.3,8.4],
  ["D",14.2,24.35,13.4,10.05],["E",32.4,24.35,7.4,10.05],["F",41.8,24.35,4.1,10.05]
].map(([id,x,y,w,h])=>({id,x,y,w,h}));
const shelves = [
  [5.6,4.6,13.7,1.6],[5.6,7.8,13.7,1.6],[5.6,11,20.6,1.6],
  [5.6,14.2,20.6,1.6],[5.6,17.4,20.6,1.6],
  [33.3,5.1,1.6,9.6],[36.5,5.1,1.6,9.6],
  [50.15,14.85,5.65,1.6],[44.5,17.85,11.3,1.4],
  [15.5,24.9,11.6,1.6],[14.8,28.1,9.85,1.6],[16.1,31.3,11.05,1.6],
  [33.3,24.7,1.6,9.2],[36.5,24.7,1.6,9.2],
  [42.3,24.7,3.6,1.6],[42.3,27.9,3.6,1.6],[42.3,31.1,3.6,1.6]
].map(([x,y,w,h],i)=>({id:"货架"+(i+1),x,y,w,h}));
const barriers = [
  {id:"禁行储物区",x:20,y:4.6,w:7.2,h:5.6},
  {id:"P-A1",x:24.45,y:21.1,w:.86,h:.75},{id:"P-A2",x:26.45,y:23.18,w:.86,h:.82},
  {id:"P-C1",x:44.55,y:21,w:.88,h:1.30},{id:"P-C2",x:47.42,y:22.72,w:.86,h:1.28},
  {id:"S01-W1",x:39.71,y:24.22,w:.09,h:4.21,kind:"lane-barrier"},
  {id:"S01-W2",x:39.71,y:29.68,w:.09,h:4.56,kind:"lane-barrier"},
  {id:"S01-E1",x:41.8,y:24.22,w:.09,h:5.27,kind:"lane-barrier"},
  {id:"S01-E2",x:41.8,y:31.11,w:.09,h:3.13,kind:"lane-barrier"}
];
const terrains = [
  {id:"G-慢速地面",x:3.6,y:21,w:16.4,h:3,kind:"rough",speedFactor:.7},
  {id:"G-上坡",x:44,y:9,w:12.4,h:3.6,kind:"slope",uphillDirection:"east",forbidWestbound:true,speedFactorByDirection:{east:.5,west:.85}}
];
const nominal = {S:{length:.5,width:.5},M:{length:.75,width:.75},L:{length:1,width:1},
  towLarge:{length:2.5,width:1.5},towSmall:{length:.8,width:.8},couplerGap:.1};
const normalStarts = {
  A:[[8,7],[13,7],[17,7],[8,10.2],[13,10.2],[17,10.2],[10,13.4],[17,13.4],[10,16.6],[21,20]],
  B:[[35.7,6.2],[39,6.2],[35.7,8.6],[39,8.6],[35.7,11],[39,11],[35.7,13.4],[39,13.4]],
  C:[[50.6,13.75],[52.6,13.75],[54.6,13.75],[50.6,17.15],[52.6,17.15],[54.6,17.15],[48,20.1],[52,20.1]],
  D:[[16,27.3],[19,27.3],[22,27.3],[25,27.3],[16,30.5],[19,30.5],[22,30.5],[25,30.5]],
  E:[[35.7,25.6],[38.95,25.6],[35.7,27.9],[38.95,27.9],[35.7,30.2],[38.95,30.2],[35.7,32.6],[38.95,32.6]],
  F:[[42.65,27.1],[44.05,27.1],[45.45,27.1],[43,30.3],[44.4,30.3],[42.65,33.55],[44.05,33.55],[45.45,33.55]]
};
const types = ["S","M","L","S","M","S","L","M","S","L","M","S","M","L","S","M","S","L",
"S","M","S","S","M","S","L","M","M","S","L","M","S","M","L","S","M","S","L","M","S","M",
"S","S","M","L","S","M","L","S","M","L"];
function pad(n){return String(n).padStart(2,"0")}
const fleet = Object.entries(normalStarts).flatMap(([zone,items])=>items.map(([x,y])=>({zone,x,y})))
  .map((p,i)=>({...p,id:"R"+pad(i+1),type:types[i],heading:"east"}));
const charges = Array.from({length:10},(_,i)=>{
  const left=i<5, y=25.3+(i%5)*1.72;
  return {id:"C"+pad(i+1),kind:"charge",x:left?4.25:10.45,y:y-.66,w:2.75,h:1.32,
    port:[left?4.65:12.8,y],target:[left?5.15:12.3,y],approach:[8.72,y],heading:left?"west":"east"};
});
const repairs = Array.from({length:4},(_,i)=>{
  const x=48.9+i*2.14;
  return {id:"R"+pad(i+1)+"-FIX",label:"M"+pad(i+1),kind:"repair",x:x-.98,y:24.3,w:1.96,h:5.1,
    port:[x,24.62],target:[x,25.12],approach:[x,30.12],heading:"south",reverseEntry:true};
});
const hubDocks = [
  {id:"H01-I",kind:"hub-in",x:32.95,y:17.15,w:2.6,h:3.55,port:[34.25,17.46],target:[34.25,17.96],approach:[34.25,21.36],heading:"north"},
  {id:"H01-O",kind:"hub-out",x:36.6,y:17.15,w:2.6,h:3.55,port:[37.9,17.46],target:[37.9,17.96],approach:[37.9,21.36],heading:"north"}
];
const towHomes = [
  {id:"T-大",x:44.35,y:12.85,w:2.62,h:4.65,type:"towLarge",center:[45.66,15.25],heading:"north"},
  {id:"T-小",x:47.16,y:12.85,w:2.62,h:4.65,type:"towSmall",center:[48.47,15.25],heading:"north"}
];
const inputs=[
  {at:[8,0],edge:"N"},{at:[16,0],edge:"N"},{at:[28,0],edge:"N"},
  {at:[0,10],edge:"W"},{at:[0,17],edge:"W"},{at:[50,9],edge:"N"},
  {at:[0,29],edge:"W"},{at:[60,12.8],edge:"E"},{at:[39,38],edge:"S"},{at:[37.5,0],edge:"N"}
].map((p,i)=>({...p,id:"IN"+pad(i+1)}));
const outputs=[
  {at:[60,16],edge:"E"},{at:[60,20],edge:"E"},{at:[60,27],edge:"E"},
  {at:[60,31],edge:"E"},{at:[24,38],edge:"S"},{at:[30,38],edge:"S"},
  {at:[0,5.8],edge:"W"},{at:[0,24.3],edge:"W"},{at:[60,35],edge:"E"},{at:[12,38],edge:"S"}
].map((p,i)=>({...p,id:"OUT"+pad(i+1)}));
const transportProfiles={
  S:{name:"S 快速轻载",emptyMps:1.45,fullMps:.95,maxKg:12,maxL:42,maxItemEdgeM:.34,turn90S:.65,dockReverseMps:.27},
  M:{name:"M 均衡",emptyMps:1.20,fullMps:.78,maxKg:30,maxL:100,maxItemEdgeM:.42,turn90S:.80,dockReverseMps:.23},
  L:{name:"L 慢速重载",emptyMps:.95,fullMps:.60,maxKg:60,maxL:185,maxItemEdgeM:.55,turn90S:1.05,dockReverseMps:.18}
};
const towProfiles={
  towSmall:{name:"小拖车",uncoupledMps:.55,coupledMps:.36,uncoupledTurn90S:1.10,coupledTurn90S:1.75},
  towLarge:{name:"大拖车",uncoupledMps:.45,coupledMps:.28,uncoupledTurn90S:1.45,coupledTurn90S:2.30}
};
const parcelClasses=[
  {id:"XS",name:"小件",sizeCm:[[18,22],[14,17],[10,14]],minKg:.2,maxKg:1.5,chance:47,pickupS:2},
  {id:"S",name:"标准件",sizeCm:[[26,30],[22,25],[19,22]],minKg:.6,maxKg:5.5,chance:33,pickupS:3},
  {id:"M",name:"中件",sizeCm:[[32,39],[29,32],[27,29]],minKg:2,maxKg:10,chance:15,pickupS:4},
  {id:"L",name:"大件",sizeCm:[[46,54],[40,46],[36,40]],minKg:4,maxKg:22,chance:5,pickupS:6}
];
const inletWeights=[12,20,14,24,6,14,12,12,12,14];
const totalInletWeight=inletWeights.reduce((sum,weight)=>sum+weight,0);
const supplyRates=[12,16,20,28];
const defaultInputRate=12;
const outputShares=[15,14,12,10,7,9,8,8,8,9];
const outputRates=[13,12,11,10,6,9,9,9,8,9];
const arrivals={normal:1,double11:2.5};
const waitZones = [
 {id:"Q-C",x:4.3,y:33.03,w:2.55,h:1.22,label:"充电待位"},
 {id:"Q-H",x:32.05,y:24.05,w:1.15,h:1.3,label:"中转待位"},
 {id:"Q-M",x:40.98,y:18.63,w:2.4,h:1.75,label:"维修待位（单车）"},
 {id:"Y-EF",x:38.12,y:28.43,w:1.68,h:1.25,label:"普通车避让位"},
 {id:"P-F",x:45.95,y:24.45,w:1.38,h:3.85,label:"小拖车准备位"}
];
const stagingBays = [
  [3.9,5.6],[4,9.8],[3.75,20.05],[.87,26.65],[3.3,31.95],
  [55.15,20.1],[59.12,18.05],[59.12,23.9],[59.12,29.05],[59.12,33.1],[59.12,37.1],
  [7.1,37.12],[15.2,37.12],[18.1,37.12],[21.1,37.12],[26.3,37.12],
  [33.05,37.12],[36.1,37.12],[42.8,37.12],[48.4,37.12],[52.15,37.12],[55.25,37.12]
].map((at,i)=>({id:"Q"+pad(i+1),at}));
const narrowLanes = [
  {id:"S01",road:"S01",widthM:2,gates:{north:[40.8,24],south:[40.8,34.4]},exitStops:{north:[40.8,23.35],south:[40.8,35.05]},
    directions:["north","south"],maxConcurrentVehicles:1,vehicleTypes:["S","M","L"]},
  {id:"F-SVC",road:"F-SVC",widthM:1.6,gates:{west:[42.3,30.3],east:[45.9,30.3]},
    directions:["west","east"],maxConcurrentVehicles:1,vehicleTypes:["S","M","L"],
    recovery:{entry:"east",towType:"towSmall",faultClosesOrdinaryAccess:true,exclusiveUnit:"tow-consist"}}
].map(lane=>({...lane,release:"entire-footprint-outside"}));
const eastWeave = [[43.55,22.5],[43.55,23.16],[46.42,23.16],[46.42,21.85],[49.09,21.85],[49.09,22.5]];
const dockMap=Object.fromEntries([...charges,...repairs,...hubDocks].map(d=>[d.id,d]));
const slots=Array.from({length:6},(_,i)=>({id:"B"+pad(i+1),x:32.82+i*1.1,y:15.6,w:.92,h:1.07}));
const routeNodes=[
 ["NW",1.8,1.8],["N0",30,1.8],["NE",42.2,1.8],["TOP",42.2,10.8],["E0",58.2,10.8],
 ["L0",1.8,22.5],["X0",30,22.5],["E1",58.2,22.5],["SW",1.8,36.2],["S0",30,36.2],
 ["SE",58.2,36.2],["MX",51.6,36.2],["MA",51.6,31.5],["HX",36.1,22.5],["EJ",40.8,22.5],
 ["EF-N",40.8,24],["EF-S",40.8,34.4],["ES",40.8,36.2],
 ["FC",47.48,30.3],["F0",44.4,30.3],["F-W",42.3,30.3],["F-E",45.9,30.3],["FJ",40.8,30.3],["CH",8.72,22.5],["CS",8.72,36.2]
];
const routeLinks=[
 ["NW","N0",3.6],["N0","NE",3.6],["NE","TOP",3.6],["TOP","E0",3.6],["NW","L0",3.6],
 ["L0","SW",3.6],["SE","E1",3.6],["E1","E0",3.6],["SW","CS",3.6],["CS","S0",3.6],["S0","ES",3.6],["ES","MX",3.6],
 ["MX","SE",3.6],["N0","X0",3.6],["X0","S0",3.6],["L0","CH",3],["CH","X0",3],
 ["X0","HX",3],["HX","EJ",3],["EJ","E1",3,null,eastWeave],["MX","MA",3.6],["MA","FC",3.6],
 ["FC","F-E",1.6],["F-E","F0",1.6,"F-SVC"],["F0","F-W",1.6,"F-SVC"],["F-W","FJ",1.6,"S01"],
 ["CH","CS",3.45],["EJ","EF-N",2],["EF-N","FJ",2,"S01"],["FJ","EF-S",2,"S01"],["EF-S","ES",2]
].map(([from,to,width,exclusiveResource,via])=>({from,to,width,candidateOnly:true,...(exclusiveResource?{exclusiveResource}:{}),...(via?{via}:{})}));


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
const pickupLimitS=90;
globalThis.WarehouseData = {pickupLimitS,movementAllowed,road,boundary,roads,zones,shelves,barriers,terrains,nominal,fleet,charges,repairs,hubDocks,towHomes,inputs,outputs,transportProfiles,towProfiles,parcelClasses,inletRate,supplyRates,defaultInputRate,outputShares,outputRates,arrivals,waitZones,stagingBays,narrowLanes,slots,routeNodes,routeLinks,makeOrders,cargoFits,movementSpeed};
}
initWarehouseData();
