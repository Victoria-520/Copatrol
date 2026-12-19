// @ts-check
"use strict";
function runWarehouseWorker(isNative=false){
  /** @type {WarehouseInstance|null} */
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
  function latePenalty300(late){
    const d=Math.max(0,Number(late)||0);
    return Math.min(d,10)+
      2*Math.max(0,Math.min(d,15)-10)+
      3*Math.max(0,Math.min(d,60)-15)+
      5*Math.max(0,Math.min(d,120)-60)+
      8*Math.max(0,d-120)+
      10*Math.min(1,Math.max(0,(d-2)/3));
  }
  function percentileSorted(sorted,frac){
    if(!sorted.length)return null;
    const idx=Math.max(0,Math.min(sorted.length-1,Math.ceil(sorted.length*frac)-1));
    return sorted[idx];
  }
  function resolveTargetPoint(targetId){
    const D=globalThis.WarehouseData;
    if(!D||!targetId)return null;
    const port=world?.portMap?.get?.(targetId);
    if(port?.at)return port.at;
    for(const list of [D.charges,D.repairs,D.hubDocks]){
      if(!Array.isArray(list))continue;
      const dock=list.find(d=>d.id===targetId||d.label===targetId);
      if(dock)return dock.port??dock.target??[dock.x+dock.w/2,dock.y+dock.h/2];
    }
    const bay=D.stagingBays?.find(b=>b.id===targetId);
    if(bay?.at)return bay.at;
    return null;
  }
  // Full snapshots remain the public default. The workbench opts into an
  // ordered stream for this Worker only. Never retain mutable World objects.
  let stream=null;
  /**
   * @template {Record<string,unknown>} T
   * @param {T[]} previous
   * @param {T[]} rows
   * @returns {Array<[number,T]>}
   */
  function emitChanges(previous,rows){
    /** @type {Array<[number,T]>} */
    const changes=[];
    for(let i=0;i<rows.length;i++){
      const next=rows[i], last=previous[i];
      if(last&&Object.keys(next).every(key=>{
        const value=next[key], before=last[key];
        return value===before||(Array.isArray(value)&&Array.isArray(before)&&
          value.length===before.length&&value.every((part,j)=>part===before[j]));
      }))continue;
      previous[i]=next;
      changes.push([i,next]);
    }
    previous.length=rows.length;
    return changes;
  }
  function sample(selected){
    const D=globalThis.WarehouseData;
    const eps=globalThis.WarehouseMotion?.EPS??1e-7;
    const now=world.time;
    const heatStep=[];
    const cars=world.vehicles.map(v=>{
      const pose=world.pose(v);
      let kg=0,litres=0;
      for(const order of v.cargo){kg+=order.weightKg;litres+=order.volumeM3*1000}
      if(pose.speed>0.01){
        heatStep.push([Math.floor(pose.at[0]/2),Math.floor(pose.at[1]/2)]);
      }
      return {at:pose.at.slice(),angle:pose.angle,phase:pose.phase,speed:pose.speed,energy:world.energyAt(v),meters:v.meters,
        delivered:v.delivered,task:v.destination,orders:v.orderIds.slice(),load:v.cargo.length,kg,litres,
        start:v.plan?.start??null};
    });
    const stats=world.summary();
    if(world.pickupSummary)stats.firstPickup=world.pickupSummary();

    const limitS=D?.pickupLimitS??90;
    const ledger=world.burstFirstLoadLedger?.firstComplete;
    const releasedCount=world.orderIndex??0;
    const orders=[];
    const deliveredLatencies=[];
    let viol90=0, late300=0, pen300=0, firstLoad600=0;
    for(let i=0;i<releasedCount;i++){
      const o=world.orders[i];
      if(!o)continue;
      const ledgerEntry=ledger?.get?.(o.id);
      const firstPickupStartS=Number.isFinite(o.firstPickupStartS)?o.firstPickupStartS:null;
      const pickupS=Number.isFinite(o.pickupS)?o.pickupS:0;
      let firstLoadCompleteS=null;
      if(ledgerEntry&&Number.isFinite(ledgerEntry.completedAt)&&ledgerEntry.completedAt<=now+eps){
        firstLoadCompleteS=ledgerEntry.completedAt;
      }else if(firstPickupStartS!==null){
        const est=firstPickupStartS+pickupS;
        if(o.status==="onboard"||o.status==="delivered"||est<=now+eps){
          firstLoadCompleteS=est;
        }
      }
      const deliveredAtS=Number.isFinite(o.deliveredAtS)&&o.deliveredAtS<=now+eps?o.deliveredAtS:null;
      if(firstPickupStartS!==null){
        if(firstPickupStartS>o.releaseAtS+limitS+eps)viol90++;
      }else if(now>=o.releaseAtS+limitS-eps){
        viol90++;
      }
      if(firstLoadCompleteS!==null&&firstLoadCompleteS<=o.releaseAtS+600+eps){
        firstLoad600++;
      }
      if(deliveredAtS!==null){
        deliveredLatencies.push(deliveredAtS-o.releaseAtS);
        if(deliveredAtS>o.releaseAtS+300+eps){
          late300++;
          pen300+=latePenalty300(deliveredAtS-(o.releaseAtS+300));
        }
      }else if(now>o.releaseAtS+300+eps){
        late300++;
        pen300+=latePenalty300(now-(o.releaseAtS+300));
      }
      orders.push({
        id:o.id,
        pickupPortId:o.pickupPortId,
        deliveryPortId:o.deliveryPortId,
        releaseAtS:o.releaseAtS,
        status:o.status,
        carrier:o.carrier??null,
        firstPickupStartS,
        firstLoadCompleteS,
        deliveredAtS,
        pickupS,
        dropoffS:Number.isFinite(o.dropoffS)?o.dropoffS:0,
        weightKg:Number.isFinite(o.weightKg)?o.weightKg:0,
        volumeL:Number((((o.volumeM3??0)*1000)).toFixed(3))
      });
    }
    deliveredLatencies.sort((a,b)=>a-b);

    const portQueues={};
    if(world.pending instanceof Map){
      for(const [portId,queue] of world.pending){
        if(queue?.length)portQueues[portId]=queue.length;
      }
    }
    const cells=world.bookings?.cells;
    if(cells instanceof Map){
      for(const out of D?.outputs??[]){
        const recs=cells.get("@"+out.id);
        if(!recs?.length)continue;
        const owners=new Set();
        for(let i=0;i<recs.length;i++){
          const r=recs[i];
          if(r&&r.t1>now-eps)owners.add(r.owner);
        }
        if(owners.size)portQueues[out.id]=owners.size;
      }
      for(const dock of D?.charges??[]){
        const recs=cells.get("@"+dock.id);
        if(!recs?.length)continue;
        const owners=new Set();
        for(let i=0;i<recs.length;i++){
          const r=recs[i];
          if(r&&r.t1>now-eps)owners.add(r.owner);
        }
        if(owners.size)portQueues[dock.id]=owners.size;
      }
    }

    const narrowBusy={};
    for(const lane of D?.narrowLanes??[]){
      const recs=cells?.get?.("@"+lane.id);
      const owners=[];
      if(recs?.length){
        const seen=new Set();
        for(let i=0;i<recs.length;i++){
          const r=recs[i];
          if(r&&r.t0<=now+eps&&r.t1>now-eps&&!seen.has(r.owner)){
            seen.add(r.owner);
            owners.push(r.owner);
          }
        }
      }
      narrowBusy[lane.id]=owners;
    }

    const chargerBusy={};
    for(const dock of D?.charges??[]){
      let occupant=null;
      const recs=cells?.get?.("@"+dock.id);
      if(recs?.length){
        for(let i=0;i<recs.length;i++){
          const r=recs[i];
          if(r&&r.t0<=now+eps&&r.t1>now-eps){occupant=r.owner;break}
        }
      }
      if(!occupant){
        const chargingCar=world.vehicles.find(v=>v.destination===dock.id&&world.pose(v).phase==="charging");
        if(chargingCar)occupant=chargingCar.id;
      }
      chargerBusy[dock.id]=occupant;
    }

    const cm=world.coordinationMetrics;
    const defer15=world.energyDefer15AStats;
    const p50Raw=percentileSorted(deliveredLatencies,0.50);
    const p95Raw=percentileSorted(deliveredLatencies,0.95);
    const diagnostics={
      p50S:p50Raw===null?null:Number(p50Raw.toFixed(2)),
      p95S:p95Raw===null?null:Number(p95Raw.toFixed(2)),
      viol90:stats.firstPickup?stats.firstPickup.violations:viol90,
      late300,
      pen300:Number(pen300.toFixed(1)),
      firstLoad600,
      corridorBypasses:world.metrics?.corridorBypasses??0,
      multiOutBatches:world.metrics?.multiOutBatches??0,
      etaObs:world.etaTracker?.observations??0,
      inTransitSplices:cm?.inTransitSplices??0,
      coordTimeouts:cm?.timeouts??0,
      coordRounds:cm?.rounds??0,
      coordRejections:cm?.validationFailures??0,
      defer15AHits:defer15?.lookupHit??0,
      defer15ADefers:defer15?.defer??0,
      defer15ANative:defer15?.nativeCalls??0
    };

    return {
      time:now,
      stats,
      ...(stream?{
        seq:stream.seq++,
        carDelta:emitChanges(stream.cars,cars),carCount:cars.length,
        orderDelta:emitChanges(stream.orders,orders),orderCount:orders.length,
        inspection:inspect(selected,true)
      }:{cars,orders}),
      burst:world.burstPhase,
      faultId:world.fault?.v.id??null,
      portQueues,
      narrowBusy,
      chargerBusy,
      diagnostics,
      heatStep
    };
  }
  function findConflictPeers(car){
    const M=globalThis.WarehouseMotion;
    const D=globalThis.WarehouseData;
    const eps=M?.EPS??1e-7;
    if(!car||!world)return [];
    const now=world.time;
    const peers=new Map();
    const addPeer=(peer,reason)=>{
      if(!peer||peer.id===car.id||peers.size>=8)return;
      if(!peers.has(peer.id)){
        const pose=world.pose(peer);
        peers.set(peer.id,{id:peer.id,reason,at:pose.at});
      }
    };
    // 1) Shared destination port/dock
    if(car.destination){
      for(const other of world.vehicles){
        if(other.id!==car.id&&other.destination===car.destination){
          addPeer(other,"同目标 "+car.destination);
        }
      }
    }
    // 2) Shared planned narrow lane or planned corridor overlap
    const plan=car.plan;
    if(plan&&Array.isArray(plan.trip?.events)){
      const endIdx=Math.min(plan.committedTo??plan.trip.events.length,plan.trip.events.length);
      const events=plan.trip.events.slice(plan.index,endIdx);
      const narrowIds=new Set();
      const boxes=[];
      for(let i=0;i<events.length;i++){
        const ev=events[i];
        if(ev.resources){
          for(const res of ev.resources)narrowIds.add(res);
        }
        if(ev.boxes?.length){
          const t0=plan.start+ev.t0, t1=plan.start+ev.t1;
          if(t1>=now-eps){
            for(let j=0;j<ev.boxes.length;j++){
              boxes.push({box:ev.boxes[j],t0,t1});
            }
          }
        }
      }
      const laneSet=new Set((D?.narrowLanes??[]).map(l=>l.id));
      const cells=world.bookings?.cells;
      if(cells instanceof Map){
        for(const res of narrowIds){
          if(!laneSet.has(res))continue;
          const recs=cells.get("@"+res)||[];
          for(let i=0;i<recs.length;i++){
            const r=recs[i];
            if(r.owner!==car.id&&r.t1>now-eps){
              const other=world.byId?.get?.(r.owner);
              if(other)addPeer(other,"窄道 "+res);
            }
          }
        }
      }
      if(boxes.length&&M?.intersects){
        for(const other of world.vehicles){
          if(other.id===car.id||peers.has(other.id)||!other.plan)continue;
          const oPlan=other.plan;
          const oEnd=Math.min(oPlan.committedTo??oPlan.trip.events.length,oPlan.trip.events.length);
          const oEvents=oPlan.trip.events.slice(oPlan.index,oEnd);
          let hit=false;
          for(let oi=0;oi<oEvents.length&&!hit;oi++){
            const oe=oEvents[oi];
            const ot0=oPlan.start+oe.t0, ot1=oPlan.start+oe.t1;
            if(ot1<now-eps||!oe.boxes?.length)continue;
            for(let bi=0;bi<boxes.length&&!hit;bi++){
              const b=boxes[bi];
              // Corridor contention window: within 6s of each other
              if(b.t1+6<ot0||ot1+6<b.t0)continue;
              for(let oj=0;oj<oe.boxes.length;oj++){
                if(M.intersects(b.box,oe.boxes[oj])){
                  addPeer(other,"走廊交汇");
                  hit=true;
                  break;
                }
              }
            }
          }
        }
      }
    }
    return [...peers.values()];
  }
  function inspect(id,brief=false){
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
    return {
      time:world.time,
      id:car?.id??id,
      history:(car?.history??[]).slice(0,brief?9:undefined),
      logs:(world.logs??[]).slice(0,brief?9:undefined),
      route,
      start:plan?.start??null,
      destination:car?.destination??null,
      destinationAt:resolveTargetPoint(car?.destination??null),
      conflictPeers:findConflictPeers(car)
    };
  }
  self.__getWorld=()=>world;
  self.onmessage=event=>{
    const {type,config,until,selected}=event.data;
    try{
      if(type==="init"){
        switchMapIfNeeded(config);
        const effective={...config};
        if(isNative){
          effective.budgetMode=effective.budgetMode??"logical";
          if(!["logical","wall"].includes(effective.budgetMode))throw new Error("Invalid budgetMode");
          effective.webWallClock=effective.budgetMode==="wall";
        }
        stream=effective.frameDeltas===true?{seq:0,cars:[],orders:[]}:null;
        delete effective.frameDeltas;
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
        const D=globalThis.WarehouseData;
        const parcels=world.orders.map(({id,classId,dimensionsM,weightKg,volumeM3})=>
          ({id,classId,dimensionsM,weightKg,volumeM3}));
        const mapMeta=D?{
          id:D.mapId??"warehouse-l60x38",
          name:D.mapName??"",
          inputs:D.inputs?.length??0,
          outputs:D.outputs?.length??0,
          charges:D.charges?.length??0,
          repairs:D.repairs?.length??0,
          fleet:D.fleet?.length??0,
          tows:D.towHomes?.length??0
        }:null;
        self.postMessage({type:"ready",mapId:D?.mapId??"warehouse-l60x38",mapName:D?.mapName??"",mapMeta,
          budgetMode:isNative?world.budgetClock.mode:"legacy-unbudgeted",
          spatialVariant:world.spatialVariant,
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
          commitWindowS:Number.isFinite(world.windowS)?world.windowS:null,frames:[sample(selected)],info:stream?undefined:inspect(selected),parcels});
      }else if(type==="advance"){
        const begin=world.time, end=Math.min(world.scenario.durationS,until);
        const count=Math.ceil((end-begin)/.20);
        const frames=[];
        for(let i=1;i<=count;i++){
          world.advance(begin+(end-begin)*i/count,false);
          frames.push(sample(selected));
        }
        self.postMessage({type:"frames",frames,info:stream?undefined:inspect(selected)});
      }else if(type==="inspect"){
        self.postMessage({type:"details",info:inspect(selected)});
      }
    }catch(error){
      self.postMessage({type:"error",message:error.message});
    }
  };
}
// Load the two unmodified, self-starting legacy scripts in a throw-away realm.
// A same-origin about:blank document also works when opened directly via file://.
// Only function source is retained; no legacy code overwrites the main globals.
let legacyLoad=null, legacySources=null;
function loadLegacyWarehouse(){
  if(!legacyLoad){
    legacyLoad=(async()=>{
      const frame=document.createElement("iframe");
      frame.hidden=true;
      document.body.appendChild(frame);
      try{
        const doc=frame.contentDocument, scope=frame.contentWindow;
        scope.WarehouseData=globalThis.WarehouseData;
        for(const name of ["motion","simulation"]){
          await new Promise((resolve,reject)=>{
            const script=doc.createElement("script");
            script.src=new URL("../engine/legacy/"+name+".js",document.baseURI).href;
            script.onload=resolve;
            script.onerror=()=>reject(new Error("旧版引擎加载失败 "+name));
            doc.head.appendChild(script);
          });
        }
        legacySources=[scope.initWarehouseMotion.toString(),scope.initWarehouseSimulation.toString()];
      }finally{frame.remove()}
    })().catch(error=>{legacyLoad=null;throw error});
  }
  return legacyLoad;
}
function createWarehouseWorker(useLegacy=false){
  if(useLegacy&&!legacySources)throw new Error("请先加载旧版滚动联调模块");
  // Keep file:// launches offline by composing the single canonical engine modules into a local Blob.
  const modules=useLegacy
    ?[initWarehouseMapPacks,initWarehouseData,...legacySources]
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
