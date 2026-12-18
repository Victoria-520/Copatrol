"use strict";
function runWarehouseWorker(isNative=false){
  let world=null;
  let customMapActive=false;
  function switchMapIfNeeded(config){
    if(!isNative)return;
    const defaultId=globalThis.WarehouseMapPacks?.defaultId??"warehouse-l60x38";
    const hasCustomPack=Boolean(config?.mapPack&&typeof config.mapPack==="object");
    const requestedId=hasCustomPack?config.mapPack.id:(config?.mapId??defaultId);
    const currentId=globalThis.WarehouseData?.mapId??defaultId;
    if(!hasCustomPack&&!customMapActive&&requestedId===currentId)return;
    const pack=hasCustomPack?config.mapPack:globalThis.WarehouseMapPacks?.get?.(requestedId);
    if(!pack)throw new Error("Unknown map pack: "+requestedId);
    initWarehouseData(pack);
    initWarehouseMotion();
    initWarehouseCoordination();
    initWarehouseCoordinationParking();
    initWarehouseCoordinationScore();
    initWarehouseCoordinationDispatch();
    initWarehouseRelay();
    initWarehouse04();
    initWarehouseEta2b();
    initWarehouseCoordinationWorld();
    initWarehouseSimulation();
    customMapActive=hasCustomPack;
  }
  function sample(){
    const cars=world.vehicles.map(v=>{
      const pose=world.pose(v);
      let kg=0,litres=0;
      for(const order of v.cargo){kg+=order.weightKg;litres+=order.volumeM3*1000}
      return {at:pose.at,angle:pose.angle,phase:pose.phase,speed:pose.speed,energy:world.energyAt(v),meters:v.meters,
        delivered:v.delivered,task:v.destination,orders:v.orderIds,load:v.cargo.length,kg,litres,
        start:v.plan?.start??null};
    });
    const stats=world.summary();
    if(world.pickupSummary)stats.firstPickup=world.pickupSummary();
    return {time:world.time,stats,cars,burst:world.burstPhase,
      faultId:world.fault?.v.id??null};
  }
  function inspect(id){
    const M=globalThis.WarehouseMotion;
    const car=world.byId.get(id)??world.vehicles[0];
    const plan=car?.plan;
    let route=null;
    if(plan){
      const events=plan.trip.events.slice(plan.index,plan.committedTo);
      const points=events.length?[events[0].from,...events.map(event=>event.to)]:[];
      const unique=points.filter((p,i)=>!i||!M.same(p,points[i-1]));
      route=unique.filter((p,i)=>i===0||i===unique.length-1||M.direction(unique[i-1],p)!==M.direction(p,unique[i+1]));
    }
    return {id:car?.id??id,history:car?.history??[],logs:world.logs,route,start:plan?.start??null};
  }
  self.__getWorld=()=>world;
  self.onmessage=event=>{
    const {type,config,until,selected}=event.data;
    try{
      if(type==="init"){
        switchMapIfNeeded(config);
        const effective={...config};
        if(isNative&&effective.coordinationVariant==="combined"&&effective.lateRecovery04!==false){
          if(effective.lateRecovery04===undefined)effective.lateRecovery04=true;
          if(effective.eta2b===undefined)effective.eta2b=true;
          if(effective.eta2b===true&&effective.eta2bPreTailReject===undefined)effective.eta2bPreTailReject=true;
        }
        // This Worker clamps every advance to durationS; plain World does not.
        // Only the native GUI mode can enable the same-OUT stop safeguard.
        if(isNative&&effective.coordinationVariant==="baseline"&&effective.commitWindowS==null&&
          effective.etaSameOutRespectFixedStop===undefined){
          effective.etaSameOutRespectFixedStop=true;
        }
        world=new WarehouseSimulation.World(effective);
        const parcels=world.orders.map(({id,classId,dimensionsM,weightKg,volumeM3})=>
          ({id,classId,dimensionsM,weightKg,volumeM3}));
        self.postMessage({type:"ready",mapId:globalThis.WarehouseData?.mapId??"warehouse-l60x38",spatialVariant:world.spatialVariant,
          revisedKeys:["experimentalSinglePendingPickupEta","directTwoOrderSwap","old5SecondPenQuote",
            "coordinationSafeTakeSend","experimentalUrgentSlot",
            "coordinationKnownBlockerMemo","burstQueuePriority"].filter(key=>Boolean(world.scenario[key])),
          coordinationVariant:world.coordinationVariant??"baseline",prefixHorizonS:world.coordination?.horizonS??null,
          coordinationLocalGuidance:world.coordinationMetrics?.localGuidance??null,
          coordinationTraffic:world.coordinationMetrics?.traffic??null,
          coordinationBatchPriority:world.coordinationMetrics?.batchPriority??null,
          coordinationJointTree:world.coordinationMetrics?world.coordinationMetrics.jointTreeLimit>0:null,
          coordinationCommitAnchors:world.coordinationMetrics?.jointCommitAnchors??null,
          coordinationCertifiedHomes:world.coordinationMetrics?.certifiedHomes??null,
          commitWindowS:Number.isFinite(world.windowS)?world.windowS:null,frames:[sample()],info:inspect(selected),parcels});
      }else if(type==="advance"){
        const begin=world.time, end=Math.min(world.scenario.durationS,until);
        const count=Math.ceil((end-begin)/.20);
        const frames=[];
        for(let i=1;i<=count;i++){
          world.advance(begin+(end-begin)*i/count,false);
          frames.push(sample());
        }
        self.postMessage({type:"frames",frames,info:inspect(selected)});
      }else if(type==="inspect"){
        self.postMessage({type:"details",info:inspect(selected)});
      }
    }catch(error){
      self.postMessage({type:"error",message:error.message});
    }
  };
}
function createWarehouseWorker(useLegacy=false){
  // Keep file:// launches offline by composing the single canonical engine modules into a local Blob.
  const modules=useLegacy
    ?[initWarehouseMapPacks,initWarehouseData,legacyWarehouseMotion,legacyWarehouseSimulation]
    :[
      initWarehouseMapPacks,
      initWarehouseData,
      initWarehouseBudgetClock,
      initWarehouseMotion,
      initWarehouseCoordination,
      initWarehouseCoordinationParking,
      initWarehouseCoordinationScore,
      initWarehouseCoordinationDispatch,
      initWarehouseRelay,
      initWarehouse04,
      initWarehouseEta2b,
      initWarehouseCoordinationWorld,
      initWarehouseStaticBudgetTable,
      initWarehouseSimulation
    ];
  const program=(useLegacy
    ?modules.map(module=>"("+module.toString()+")();")
    :modules.map(module=>module.toString()+"\n"+module.name+"();")).join("\n")+
    "\n("+runWarehouseWorker.toString()+")("+String(!useLegacy)+");";
  const href=URL.createObjectURL(new Blob([program],{type:"text/javascript"}));
  try{return new Worker(href)}finally{URL.revokeObjectURL(href)}
}
