// @ts-check
(() => {
"use strict";
const LTM_STORAGE_KEY="copatrol.algorithmCandidates";
const revisedOptions=[
  ["rev1","1 接货 ETA 选车（已验：日常 8 件/分）","normal8","experimentalSinglePendingPickupEta"],
  ["rev2","2 锁单前两车换派","direct","directTwoOrderSwap"],
  ["old5Pen","旧 5 第二笔 · 复用完整报价","direct","old5SecondPenQuote"],
  ["rev4","4 同车先送还是先取","joint","coordinationSafeTakeSend"],
  ["rev5","5 给可救紧单留一个名额","joint","experimentalUrgentSlot"],
  ["rev7","7 不重复核算未变的阻塞","joint","coordinationKnownBlockerMemo"],
  ["rev11","11 爆单恢复后优先卸旧单","burst","burstQueuePriority"]
];
function formatQueueBreakdown(stats){
  if(!stats)return "";
  return "未送达 "+stats.backlog+" 件 · 待指派 "+stats.pending+" · 已派待取 "+stats.reserved+" · 已装车 "+stats.onboard+
    "　|　预约待发 "+stats.waitingToDepart+" 台　|　近 60 仿真秒送达 "+stats.deliveredInLastMinute+" 件"+
    (stats.firstPickup?"　|　首次取货未在 "+stats.firstPickup.limitS+" 秒内开始 "+stats.firstPickup.violations+" 件":"");
}
function formatHandoffBreakdown(stats){
  if(!stats||stats.emptyAfterDeliveryM==null)return "";
  return "卸货后空驶 "+stats.emptyAfterDeliveryM.toFixed(1)+" 米 · 就近停靠 "+stats.localStops+
    " 次 · 从接单点再出发 "+stats.departuresFromStaging+" 次 · 返回原位 "+stats.homeStops+" 次";
}
function renderQueueStatusHelper(state,el){
  const stats=state&&Object.hasOwn(state,"stats")?state.stats:state;
  const queueBreakdown=formatQueueBreakdown(stats);
  const handoffBreakdown=formatHandoffBreakdown(stats);
  if(el){
    if("queueBreakdown" in el||"handoffBreakdown" in el){
      if(el.queueBreakdown&&el.queueBreakdown.textContent!==queueBreakdown)el.queueBreakdown.textContent=queueBreakdown;
      if(el.handoffBreakdown&&el.handoffBreakdown.textContent!==handoffBreakdown)el.handoffBreakdown.textContent=handoffBreakdown;
    }else if(el.textContent!==queueBreakdown){
      el.textContent=queueBreakdown;
    }
  }
  return {queueBreakdown,handoffBreakdown};
}
function checkStartupRevisedGuard(ready,configOrOptions,options=revisedOptions){
  let data=ready, config=configOrOptions, list=options;
  if(Array.isArray(configOrOptions)){
    list=configOrOptions;
    if(ready&&typeof ready==="object"&&"ready" in ready&&"config" in ready){
      data=ready.ready;config=ready.config;
    }else{
      config=ready?.config??null;
    }
  }
  if(!data||!Array.isArray(data.revisedKeys))return false;
  if(!config){
    const known=new Set(list.map(([, , , key])=>key));
    return data.revisedKeys.every(key=>known.has(key));
  }
  const expectedRevised=list.filter(([, , , key])=>Boolean(config[key])).map(([, , , key])=>key);
  if(data.revisedKeys.length!==expectedRevised.length||
    expectedRevised.some(key=>!data.revisedKeys.includes(key)))return false;
  if(config.budgetMode!==undefined&&data.budgetMode!==config.budgetMode)return false;
  if(config.spatialVariant!==undefined&&data.spatialVariant!==config.spatialVariant)return false;
  if(config.commitWindowS!==undefined&&data.commitWindowS!==config.commitWindowS)return false;
  if(config.coordinationVariant!==undefined&&data.coordinationVariant!==config.coordinationVariant)return false;
  if(config.prefixHorizonS!==undefined&&data.prefixHorizonS!==config.prefixHorizonS)return false;
  if(config.coordinationVariant==="combined"&&(
    (config.coordinationLocalGuidance!==undefined&&data.coordinationLocalGuidance!==config.coordinationLocalGuidance)||
    (config.coordinationTraffic!==undefined&&data.coordinationTraffic!==config.coordinationTraffic)||
    (config.coordinationBatchPriority!==undefined&&data.coordinationBatchPriority!==config.coordinationBatchPriority)||
    (config.coordinationJointTree!==undefined&&data.coordinationJointTree!==config.coordinationJointTree)||
    (config.coordinationCertifiedHomes!==undefined&&data.coordinationCertifiedHomes!==config.coordinationCertifiedHomes)
  ))return false;
  return true;
}
function readStoredPreferences(storage){
  try{
    const raw=storage?.getItem?.(LTM_STORAGE_KEY);
    if(!raw)return {};
    const parsed=JSON.parse(raw);
    return parsed&&typeof parsed==="object"?{...parsed}:{};
  }catch{
    return {};
  }
}
/** @param {Storage} storage @param {string | URLSearchParams} [search] */
function loadLtmPreference(storage,search=""){
  const stored=readStoredPreferences(storage);
  const params=search instanceof URLSearchParams?search:new URLSearchParams(search??"");
  const fromUrl=params.has("ltm");
  const persisted=typeof stored.combinedLtm==="boolean"?stored.combinedLtm:undefined;
  const enabled=fromUrl?params.get("ltm")!=="0":persisted!==false;
  const batchPriority=params.has("batchPriority")?
    params.get("batchPriority")==="1":stored.enableBatchPriority===true;
  return {enabled,persisted,fromUrl,batchPriority,stored};
}
function saveLtmPreference(storage,prefs={}){
  const current=prefs.stored&&typeof prefs.stored==="object"?{...prefs.stored}:readStoredPreferences(storage);
  const next={};
  if(typeof current.combinedLtm==="boolean")next.combinedLtm=current.combinedLtm;
  if(typeof current.enableBatchPriority==="boolean")next.enableBatchPriority=current.enableBatchPriority;
  const mode=prefs.mode;
  if((mode===undefined||mode==="combined")&&typeof prefs.enabled==="boolean"){
    next.combinedLtm=prefs.enabled;
  }
  if((mode===undefined||mode==="combined")&&typeof prefs.batchPriority==="boolean"){
    next.enableBatchPriority=prefs.batchPriority;
  }
  try{storage?.setItem?.(LTM_STORAGE_KEY,JSON.stringify(next))}catch{}
  return next;
}

// ===== Phase 3B Pure Testable Helpers =====
function lateDeliveryPenaltyS(late){
  const d=Math.max(0,Number(late)||0);
  return Math.min(d,10)+
    2*Math.max(0,Math.min(d,15)-10)+
    3*Math.max(0,Math.min(d,60)-15)+
    5*Math.max(0,Math.min(d,120)-60)+
    8*Math.max(0,d-120)+
    10*Math.min(1,Math.max(0,(d-2)/3));
}
function percentileFromSorted(sorted,frac){
  if(!sorted.length)return null;
  const idx=Math.max(0,Math.min(sorted.length-1,Math.ceil(sorted.length*frac)-1));
  return sorted[idx];
}
function parseCsvLine(line){
  const out=[];
  let cur="", inQuote=false;
  for(let i=0;i<line.length;i++){
    const ch=line[i];
    if(inQuote){
      if(ch==='"'){
        if(line[i+1]==='"'){cur+='"';i++;}
        else inQuote=false;
      }else cur+=ch;
    }else if(ch==='"'){
      inQuote=true;
    }else if(ch===','){
      out.push(cur);cur="";
    }else cur+=ch;
  }
  out.push(cur);
  return out;
}
function parseOrdersCsvText(csvText,data=globalThis.WarehouseData){
  const errors=[];
  if(typeof csvText!=="string"||!csvText.trim()){
    return {valid:false,orders:[],errors:["CSV 内容为空"]};
  }
  if(!data||!Array.isArray(data.inputs)||!Array.isArray(data.outputs)||!data.transportProfiles){
    return {valid:false,orders:[],errors:["缺少有效的地图数据上下文 (WarehouseData)"]};
  }
  const lines=csvText.replace(/^\uFEFF/,"").split(/\r?\n/).filter(line=>line.trim().length>0);
  if(lines.length<2){
    return {valid:false,orders:[],errors:["CSV 至少需要表头和 1 条订单记录"]};
  }
  const rawHeaders=parseCsvLine(lines[0]).map(h=>h.trim());
  if(new Set(rawHeaders).size!==rawHeaders.length){
    return {valid:false,orders:[],errors:["CSV 表头存在重复列名"]};
  }
  const headerAliases={
    id:["包裹号","id","order_id"],
    releaseAtS:["仿真进件_s","releaseAtS","release_s"],
    pickupPortId:["投入口","pickupPortId","pickup_port"],
    deliveryPortId:["投出口","deliveryPortId","delivery_port"],
    classId:["货类","classId","class_id"],
    lengthCm:["长_cm","lengthCm","length_cm"],
    widthCm:["宽_cm","widthCm","width_cm"],
    heightCm:["高_cm","heightCm","height_cm"],
    weightKg:["重量_kg","weightKg","weight_kg"],
    volumeL:["体积_L","volumeL","volume_l"],
    pickupS:["装货_s","pickupS","pickup_s"],
    dropoffS:["卸货_s","dropoffS","dropoff_s"],
    eligibleTypes:["可装车型","eligibleTypes","eligible_types"]
  };
  const colIndex={};
  for(const [key,aliases] of Object.entries(headerAliases)){
    const idx=rawHeaders.findIndex(h=>aliases.includes(h));
    if(idx>=0)colIndex[key]=idx;
  }
  const requiredKeys=["id","releaseAtS","pickupPortId","deliveryPortId","lengthCm","widthCm","heightCm","weightKg","pickupS","dropoffS"];
  const missing=requiredKeys.filter(k=>colIndex[k]===undefined);
  if(missing.length){
    return {valid:false,orders:[],errors:["CSV 缺少必要列: "+missing.join(", ")]};
  }
  const inputSet=new Set(data.inputs.map(p=>p.id));
  const outputSet=new Set(data.outputs.map(p=>p.id));
  const parcelClassIds=new Set((data.parcelClasses??[]).map(c=>c.id));
  const defaultClassId=data.parcelClasses?.[0]?.id??"S";
  const seenIds=new Set();
  const orders=[];
  const positive=v=>Number.isFinite(v)&&v>0;
  for(let r=1;r<lines.length;r++){
    const values=parseCsvLine(lines[r]);
    if(values.length!==rawHeaders.length){
      errors.push("第 "+(r+1)+" 行列数不匹配（期望 "+rawHeaders.length+"，实际 "+values.length+"）");
      continue;
    }
    const str=key=>colIndex[key]===undefined?"":values[colIndex[key]].trim();
    const num=key=>{const s=str(key);return s===""?NaN:Number(s)};
    const id=str("id");
    const releaseAtS=num("releaseAtS");
    const pickupPortId=str("pickupPortId");
    const deliveryPortId=str("deliveryPortId");
    const classId=str("classId")||defaultClassId;
    const length=num("lengthCm")/100;
    const width=num("widthCm")/100;
    const height=num("heightCm")/100;
    const weightKg=num("weightKg");
    const volumeL=colIndex.volumeL===undefined?null:num("volumeL");
    const pickupS=num("pickupS");
    const dropoffS=num("dropoffS");
    const declaredRaw=str("eligibleTypes");
    const rowLabel="第 "+(r+1)+" 行 ("+(id||"无编号")+")";
    if(!id){errors.push(rowLabel+"：缺少包裹号");continue}
    if(seenIds.has(id)){errors.push(rowLabel+"：包裹号重复");continue}
    if(!Number.isFinite(releaseAtS)||releaseAtS<0){errors.push(rowLabel+"：进件时间必须为非负数字");continue}
    if(!inputSet.has(pickupPortId)){errors.push(rowLabel+"：投入口 "+pickupPortId+" 不在当前地图中");continue}
    if(!outputSet.has(deliveryPortId)){errors.push(rowLabel+"：投出口 "+deliveryPortId+" 不在当前地图中");continue}
    if(parcelClassIds.size&&!parcelClassIds.has(classId)){errors.push(rowLabel+"：未知货类 "+classId);continue}
    if(!positive(length)||!positive(width)||!positive(height)){errors.push(rowLabel+"：长宽高必须大于 0");continue}
    if(!positive(weightKg)||!positive(pickupS)||!positive(dropoffS)){errors.push(rowLabel+"：重量与装卸时间必须大于 0");continue}
    const dimensionsM={length,width,height};
    const volumeM3=Number((length*width*height).toFixed(6));
    if(volumeL!==null){
      if(!positive(volumeL)||Math.abs(length*width*height*1000-volumeL)>0.01){
        errors.push(rowLabel+"：体积_L 与长宽高不一致");continue;
      }
    }
    const eligibleTypes=Object.keys(data.transportProfiles).filter(type=>
      data.cargoFits(data.transportProfiles[type],[{dimensionsM,weightKg,volumeM3}]));
    if(!eligibleTypes.length){
      errors.push(rowLabel+"：尺寸或重量超出当前地图所有车型承载上限");continue;
    }
    if(declaredRaw){
      const declared=declaredRaw.split(/[\/|,;]+/).map(s=>s.trim()).filter(Boolean);
      if(declared.length!==eligibleTypes.length||!eligibleTypes.every(t=>declared.includes(t))){
        errors.push(rowLabel+"：可装车型 ("+declaredRaw+") 与当前地图车型约束 ("+eligibleTypes.join("/")+") 不一致");continue;
      }
    }
    seenIds.add(id);
    orders.push({id,releaseAtS,pickupPortId,deliveryPortId,classId,dimensionsM,weightKg,volumeM3,eligibleTypes,pickupS,dropoffS});
  }
  if(errors.length){
    return {valid:false,orders:[],errors};
  }
  orders.sort((a,b)=>a.releaseAtS-b.releaseAtS||a.id.localeCompare(b.id));
  return {valid:true,orders,errors:[]};
}

// A decoder belongs to one reset only. Replace changed rows, never edit rows
// already referenced by a sampled frame. Reject dropped or malformed packets.
function createFrameDecoder(){
  let seq=0, orders=[], cars=[];
  function apply(previous,delta,count){
    if(!Number.isSafeInteger(count)||count<0||!Array.isArray(delta)||
      count>previous.length+delta.length)throw new Error("无效的帧大小");
    if(!delta.length&&count===previous.length)return previous;
    const rows=previous.slice(0,count);
    let last=-1;
    for(const [i,row] of delta){
      if(!Number.isSafeInteger(i)||i<=last||i>rows.length||i>=count||!row||typeof row!=="object"){
        throw new Error("无效的帧增量");
      }
      rows[i]=row;last=i;
    }
    if(rows.length!==count)throw new Error("帧数据缺失");
    return rows;
  }
  return frame=>{
    if(frame.seq===undefined)return frame;
    if(frame.seq!==seq)throw new Error("帧编号不连续，请重新运行");
    const {orderDelta,orderCount,carDelta,carCount,...rest}=frame;
    const nextOrders=apply(orders,orderDelta,orderCount);
    cars=apply(cars,carDelta,carCount);
    orders=nextOrders;seq++;
    return {...rest,orders,cars};
  };
}

// Keep 5 Hz heat samples even between the sparser scrub snapshots. Prefetched
// frames must not contribute until the corresponding frame is displayed.
function createHeatTimeline(){
  const samples=[], counts=new Map();
  let cursor=0, max=0;
  function adjust(sample,sign){
    const cells=sample.cells;
    for(let i=0;i<cells.length;i+=2){
      const key=cells[i]+","+cells[i+1];
      const n=(counts.get(key)??0)+sign;
      if(n)counts.set(key,n);else counts.delete(key);
      if(n>max)max=n;
    }
  }
  return {
    record(frame){
      if(frame.time<=(samples.at(-1)?.time??-Infinity))return;
      const src=frame.heatStep??[];
      const cells=new Int32Array(src.length*2);
      for(let i=0;i<src.length;i++){
        cells[i*2]=src[i][0];
        cells[i*2+1]=src[i][1];
      }
      samples.push({time:frame.time,cells});
    },
    seek(time){
      const before=cursor;
      while(cursor>0&&samples[cursor-1].time>time)adjust(samples[--cursor],-1);
      if(cursor<before){
        max=0;
        for(const n of counts.values())if(n>max)max=n;
      }
      while(cursor<samples.length&&samples[cursor].time<=time)adjust(samples[cursor++],1);
    },
    get counts(){return counts},
    get max(){return max}
  };
}

function createRingBuffer(capacity=1200){
  const cap=Math.max(1,Math.floor(Number(capacity)||1200));
  const slots=new Array(cap);
  let head=0, count=0;
  return {
    get capacity(){return cap},
    get length(){return count},
    push(item){
      if(count<cap){
        slots[(head+count)%cap]=item;
        count++;
      }else{
        slots[head]=item;
        head=(head+1)%cap;
      }
      return count;
    },
    get(index){
      if(!Number.isInteger(index)||index<0||index>=count)return undefined;
      return slots[(head+index)%cap];
    },
    latest(){
      return count?slots[(head+count-1)%cap]:null;
    },
    clear(){
      head=0;count=0;slots.fill(undefined);
    },
    toArray(){
      const out=new Array(count);
      for(let i=0;i<count;i++)out[i]=slots[(head+i)%cap];
      return out;
    },
    findByTime(targetS){
      if(!count)return -1;
      let lo=0, hi=count-1, ans=0;
      while(lo<=hi){
        const mid=(lo+hi)>>1;
        const item=slots[(head+mid)%cap];
        const t=item?.time??0;
        if(t<=targetS+1e-7){ans=mid;lo=mid+1}
        else hi=mid-1;
      }
      return ans;
    }
  };
}

function summarizeOrderLifecycles(orders,nowS=0,pickupLimitS=90){
  const list=Array.isArray(orders)?orders:[];
  const eps=1e-7;
  const tNow=Number.isFinite(nowS)?nowS:0;
  const limitS=Number.isFinite(pickupLimitS)&&pickupLimitS>0?pickupLimitS:90;
  const deliveredLatencies=[];
  const items=[];
  let delivered=0, pending=0, reserved=0, onboard=0;
  let within90=0, viol90=0, within300=0, late300=0, pen300=0, firstLoad600=0;
  for(let i=0;i<list.length;i++){
    const o=list[i];
    if(!o||!Number.isFinite(o.releaseAtS)||o.releaseAtS>tNow+eps)continue;
    const pickupStart=Number.isFinite(o.firstPickupStartS)?o.firstPickupStartS:null;
    const pickupS=Number.isFinite(o.pickupS)?o.pickupS:0;
    const dropoffS=Number.isFinite(o.dropoffS)?o.dropoffS:0;
    const loadDone=Number.isFinite(o.firstLoadCompleteS)?o.firstLoadCompleteS:
      (pickupStart!==null&&(o.status==="onboard"||o.status==="delivered"||pickupStart+pickupS<=tNow+eps)?pickupStart+pickupS:null);
    const delivAt=Number.isFinite(o.deliveredAtS)&&o.deliveredAtS<=tNow+eps?o.deliveredAtS:null;
    const status=delivAt!==null?"delivered":(o.status||"waiting");
    if(status==="delivered")delivered++;
    else if(status==="onboard")onboard++;
    else if(status==="reserved")reserved++;
    else pending++;

    let isLate90=false;
    if(pickupStart!==null){
      if(pickupStart<=o.releaseAtS+limitS+eps)within90++;
      else{viol90++;isLate90=true}
    }else if(tNow>=o.releaseAtS+limitS-eps){
      viol90++;isLate90=true;
    }
    const within600FirstLoad=loadDone!==null&&loadDone<=o.releaseAtS+600+eps;
    if(within600FirstLoad)firstLoad600++;

    let isLate300=false;
    const latencyS=delivAt!==null?Math.max(0,delivAt-o.releaseAtS):Math.max(0,tNow-o.releaseAtS);
    if(delivAt!==null){
      deliveredLatencies.push(latencyS);
      if(delivAt<=o.releaseAtS+300+eps)within300++;
      else{
        isLate300=true;
        late300++;
        pen300+=lateDeliveryPenaltyS(delivAt-(o.releaseAtS+300));
      }
    }else if(tNow>o.releaseAtS+300+eps){
      isLate300=true;
      late300++;
      pen300+=lateDeliveryPenaltyS(tNow-(o.releaseAtS+300));
    }

    const waitPickupS=pickupStart!==null?Math.max(0,pickupStart-o.releaseAtS):Math.max(0,tNow-o.releaseAtS);
    const loadS=pickupStart!==null?(loadDone!==null?Math.max(0,loadDone-pickupStart):Math.max(0,tNow-pickupStart)):0;
    const transitTotalS=loadDone!==null?(delivAt!==null?Math.max(0,delivAt-loadDone):Math.max(0,tNow-loadDone)):0;
    const dropS=delivAt!==null?Math.min(dropoffS,transitTotalS):0;
    const transitS=Math.max(0,transitTotalS-dropS);

    let diagnosis="履约中";
    if(status==="delivered"){
      if(!isLate90&&!isLate300)diagnosis="正常准时";
      else if(isLate90&&waitPickupS>=transitTotalS)diagnosis="待派/取货延误";
      else diagnosis="在途阻塞";
    }else if(status==="waiting"&&(isLate90||waitPickupS>45)){
      diagnosis="待派积压";
    }else if(status==="reserved"&&isLate90){
      diagnosis="已派取货慢";
    }else if(isLate300||transitS>180){
      diagnosis="在途阻塞";
    }else if(isLate90){
      diagnosis="取货延误";
    }

    items.push({
      ...o,
      status,
      firstPickupStartS:pickupStart,
      firstLoadCompleteS:loadDone,
      deliveredAtS:delivAt,
      latencyS:Number(latencyS.toFixed(2)),
      waitPickupS:Number(waitPickupS.toFixed(2)),
      loadS:Number(loadS.toFixed(2)),
      transitS:Number(transitS.toFixed(2)),
      dropS:Number(dropS.toFixed(2)),
      late90:isLate90,
      late300:isLate300,
      within600FirstLoad,
      diagnosis
    });
  }
  deliveredLatencies.sort((a,b)=>a-b);
  const released=items.length;
  const meanS=deliveredLatencies.length?deliveredLatencies.reduce((s,x)=>s+x,0)/deliveredLatencies.length:null;
  const p50Raw=percentileFromSorted(deliveredLatencies,0.50);
  const p95Raw=percentileFromSorted(deliveredLatencies,0.95);
  const maxRaw=deliveredLatencies.length?deliveredLatencies[deliveredLatencies.length-1]:null;
  return {
    released,
    delivered,
    pending,
    reserved,
    onboard,
    p50S:p50Raw===null?null:Number(p50Raw.toFixed(2)),
    p95S:p95Raw===null?null:Number(p95Raw.toFixed(2)),
    meanS:meanS===null?null:Number(meanS.toFixed(2)),
    maxS:maxRaw===null?null:Number(maxRaw.toFixed(2)),
    within90,
    viol90,
    rate90:released?Number((within90/released).toFixed(4)):null,
    within300,
    late300,
    pen300:Number(pen300.toFixed(1)),
    firstLoad600,
    items
  };
}

function findJumpTimestamp(frames,kind,options={}){
  const list=typeof frames?.toArray==="function"?frames.toArray():Array.isArray(frames)?frames:[];
  for(let i=0;i<list.length;i++){
    const f=list[i];
    if(!f)continue;
    if(kind==="burst"&&f.burst===1)return {found:true,time:f.time,index:i};
    if(kind==="late90"&&(f.diagnostics?.viol90??f.stats?.firstPickup?.violations??0)>0)return {found:true,time:f.time,index:i};
    if(kind==="late300"&&(f.diagnostics?.late300??0)>0)return {found:true,time:f.time,index:i};
    if(kind==="bypass"&&(f.diagnostics?.corridorBypasses??0)>0)return {found:true,time:f.time,index:i};
  }
  if(kind==="burst"&&Number.isFinite(options?.burstFromS)){
    const idx=list.findIndex(f=>f&&f.time>=options.burstFromS-1e-7);
    if(idx>=0)return {found:true,time:list[idx].time,index:idx};
  }
  return {found:false,time:null,index:-1};
}

function buildTimeSeriesFromOrders(orders,durationS){
  const list=Array.isArray(orders)?orders:[];
  let maxT=Number.isFinite(durationS)&&durationS>0?durationS:0;
  if(!maxT){
    for(const o of list){
      if(Number.isFinite(o.releaseAtS)&&o.releaseAtS>maxT)maxT=o.releaseAtS;
      if(Number.isFinite(o.deliveredAtS)&&o.deliveredAtS>maxT)maxT=o.deliveredAtS;
    }
  }
  if(maxT<=0)return [{t:0,delivered:0,backlog:0,moving:0}];
  const step=Math.max(2,Math.ceil(maxT/60));
  const series=[];
  for(let t=0;t<=maxT+1e-7;t+=step){
    const cur=Math.min(maxT,t);
    let rel=0, del=0;
    for(let i=0;i<list.length;i++){
      const o=list[i];
      if(Number.isFinite(o.releaseAtS)&&o.releaseAtS<=cur+1e-7){
        rel++;
        if(Number.isFinite(o.deliveredAtS)&&o.deliveredAtS<=cur+1e-7)del++;
      }
    }
    series.push({t:Number(cur.toFixed(1)),delivered:del,backlog:rel-del,moving:0});
    if(cur>=maxT-1e-7)break;
  }
  return series;
}

/** @param {{mapId?:string,mapName?:string,scenario?:any,config?:Record<string,any>,
 * frame?:any,frames?:any[],orders?:EstimateOrder[],timeSeries?:any[],label?:string}} [options] */
function buildDiagnosticReport({mapId,mapName,scenario,config,frame,frames,orders,timeSeries,label}={}){
  const timeS=Number.isFinite(frame?.time)?frame.time:0;
  const orderList=Array.isArray(orders)?orders:(Array.isArray(frame?.orders)?frame.orders:[]);
  const lifecycle=summarizeOrderLifecycles(orderList,timeS,config?.pickupLimitS??90);
  const diag=frame?.diagnostics??{};
  const rounds=diag.coordRounds??0;
  const timeouts=diag.coordTimeouts??0;
  const timeoutRate=rounds>0?Number((100*timeouts/rounds).toFixed(2)):0;
  const stats=frame?.stats??{};
  const sourceSeries=Array.isArray(timeSeries)&&timeSeries.length
    ?timeSeries.map(p=>({t:p.t,delivered:p.delivered,backlog:p.backlog,moving:p.moving??0}))
    :(Array.isArray(frames)&&frames.length
      ?frames.map(f=>({t:f.time??0,delivered:f.stats?.delivered??0,backlog:f.stats?.backlog??0,moving:f.stats?.moving??0}))
      :buildTimeSeriesFromOrders(orderList,timeS));
  const series=sourceSeries.filter(p=>Number.isFinite(p.t)&&p.t<timeS);
  series.push({t:timeS,delivered:stats.delivered??lifecycle.delivered,
    backlog:stats.backlog??(lifecycle.released-lifecycle.delivered),moving:stats.moving??0});
  const scenarioId=typeof scenario==="string"?scenario:(scenario?.id??config?.id??"normal");
  const modeTag=config?.coordinationVariant==="combined"
    ?"combined(ph"+(config?.prefixHorizonS??30)+")"
    :(config?.commitWindowS!=null?"legacy("+config.commitWindowS+"s)":"baseline");
  const clockTag=config?.budgetMode??"unknown";
  const resolvedLabel=label||((mapId??"warehouse-l60x38")+" · "+scenarioId+" · "+modeTag+" · "+clockTag+" @"+timeS.toFixed(1)+"s");
  return {
    schemaVersion:"copatrol-report-v1",
    generatedAt:new Date().toISOString(),
    label:resolvedLabel,
    mapId:mapId??"warehouse-l60x38",
    mapName:mapName??"",
    scenario:scenarioId,
    timeS,
    config:{
      id:scenarioId,
      budgetMode:clockTag,
      logicalUnitsPerMs:clockTag==="logical"?(config?.logicalUnitsPerMs??250):null,
      inputRate:config?.inputRate??null,
      durationS:config?.durationS??null,
      nearbyDispatch:config?.nearbyDispatch??true,
      spatialVariant:config?.spatialVariant??"dstar_lite",
      coordinationVariant:config?.coordinationVariant??"baseline",
      prefixHorizonS:config?.prefixHorizonS??null,
      commitWindowS:config?.commitWindowS??null,
      coordinationLocalGuidance:config?.coordinationLocalGuidance??null,
      coordinationTraffic:config?.coordinationTraffic??null,
      coordinationBatchPriority:config?.coordinationBatchPriority??null,
      customOrders:Boolean(config?.orderRecords?.length)
    },
    summary:{
      released:stats.released??lifecycle.released,
      delivered:stats.delivered??lifecycle.delivered,
      backlog:stats.backlog??(lifecycle.released-lifecycle.delivered),
      pending:stats.pending??lifecycle.pending,
      reserved:stats.reserved??lifecycle.reserved,
      onboard:stats.onboard??lifecycle.onboard,
      moving:stats.moving??0,
      p50S:diag.p50S??lifecycle.p50S,
      p95S:diag.p95S??lifecycle.p95S,
      viol90:diag.viol90??lifecycle.viol90,
      rate90:lifecycle.rate90,
      within300:lifecycle.within300,
      late300:diag.late300??lifecycle.late300,
      pen300:diag.pen300??lifecycle.pen300,
      firstLoad600:diag.firstLoad600??lifecycle.firstLoad600,
      timeoutRate
    },
    diagnostics:{
      p50S:diag.p50S??lifecycle.p50S,
      p95S:diag.p95S??lifecycle.p95S,
      viol90:diag.viol90??lifecycle.viol90,
      late300:diag.late300??lifecycle.late300,
      pen300:diag.pen300??lifecycle.pen300,
      firstLoad600:diag.firstLoad600??lifecycle.firstLoad600,
      corridorBypasses:diag.corridorBypasses??0,
      multiOutBatches:diag.multiOutBatches??0,
      etaObs:diag.etaObs??0,
      inTransitSplices:diag.inTransitSplices??0,
      coordTimeouts:timeouts,
      coordRounds:rounds,
      coordRejections:diag.coordRejections??0,
      defer15AHits:diag.defer15AHits??0,
      defer15ADefers:diag.defer15ADefers??0,
      defer15ANative:diag.defer15ANative??0
    },
    timeSeries:series,
    orders:orderList.map(o=>({
      id:o.id,
      pickupPortId:o.pickupPortId??"",
      deliveryPortId:o.deliveryPortId??"",
      releaseAtS:o.releaseAtS,
      status:o.status??o.lastStatus??"waiting",
      carrier:o.carrier??null,
      firstPickupStartS:o.firstPickupStartS??null,
      firstLoadCompleteS:o.firstLoadCompleteS??null,
      deliveredAtS:o.deliveredAtS??null,
      pickupS:o.pickupS??0,
      dropoffS:o.dropoffS??0
    }))
  };
}

function normalizeReportForCompare(raw,fallbackLabel){
  if(!raw||typeof raw!=="object")throw new Error("无效的对比报告对象");
  if(raw.schemaVersion==="copatrol-report-v1"){
    const s=raw.summary||{};
    const rounds=raw.diagnostics?.coordRounds??0;
    const timeouts=raw.diagnostics?.coordTimeouts??0;
    const timeoutRate=s.timeoutRate??(rounds>0?Number((100*timeouts/rounds).toFixed(2)):0);
    return {
      schema:"copatrol-report-v1",
      label:raw.label||fallbackLabel,
      budgetMode:raw.config?.budgetMode??"unknown",
      timeS:raw.timeS??0,
      metrics:{
        delivered:s.delivered??0,
        p50S:s.p50S??null,
        p95S:s.p95S??null,
        viol90:s.viol90??0,
        pen300:s.pen300??0,
        backlog:s.backlog??0,
        timeoutRate
      },
      orders:Array.isArray(raw.orders)?raw.orders:[],
      series:Array.isArray(raw.timeSeries)&&raw.timeSeries.length
        ?raw.timeSeries
        :buildTimeSeriesFromOrders(raw.orders,raw.timeS)
    };
  }
  // Support CLI experiment-runner.cjs copatrol-experiment-v1 (either full file or single run object)
  const isCliDoc=raw.provenance?.schemaVersion==="copatrol-experiment-v1"||raw.schemaVersion==="copatrol-experiment-v1"||Array.isArray(raw.runs);
  const run=isCliDoc?(raw.runs?.find(r=>r?.status==="completed")??raw.runs?.[0]):(raw.windows?raw:null);
  if(run&&run.windows){
    const w=run.windows;
    const rounds=run.coordination?.rounds??0;
    const timeouts=run.coordination?.timeouts??0;
    const timeoutRate=rounds>0?Number((100*timeouts/rounds).toFixed(2)):0;
    const orders=Array.isArray(run.orders)?run.orders:[];
    return {
      schema:"copatrol-experiment-v1",
      label:run.runId||run.armSpec||fallbackLabel,
      budgetMode:run.config?.budgetMode??run.track??"unknown",
      timeS:w.timeS??run.config?.totalS??0,
      metrics:{
        delivered:w.deliveredCount??0,
        p50S:w.latency?.p50S!=null?Number(w.latency.p50S.toFixed(2)):null,
        p95S:w.latency?.p95S!=null?Number(w.latency.p95S.toFixed(2)):null,
        viol90:w.window90?.violations90??0,
        pen300:Number((w.window300?.lateDeliveryPenaltyTotal??0).toFixed(1)),
        backlog:w.backlog?.total??w.unfinishedCount??0,
        timeoutRate
      },
      orders,
      series:buildTimeSeriesFromOrders(orders,w.timeS??run.config?.totalS)
    };
  }
  throw new Error("不支持的报告格式（仅支持 copatrol-report-v1 与 copatrol-experiment-v1）");
}

function compareDiagnosticReports(rawA,rawB){
  const a=normalizeReportForCompare(rawA,"方案 A");
  const b=normalizeReportForCompare(rawB,"方案 B");
  if(a.budgetMode!=="unknown"&&b.budgetMode!=="unknown"&&a.budgetMode!==b.budgetMode)throw new Error("预算时钟不同，禁止直接比较实验结果");
  const specs=[
    ["delivered","送达单数","higher"],
    ["p50S","P50 时延 (s)","lower"],
    ["p95S","P95 时延 (s)","lower"],
    ["viol90","90s 违例","lower"],
    ["pen300","300s 罚分","lower"],
    ["backlog","期末积压","lower"],
    ["timeoutRate","联合超时率 (%)","lower"]
  ];
  const metrics=specs.map(([key,label,better])=>{
    const va=a.metrics[key], vb=b.metrics[key];
    const delta=va!=null&&vb!=null?Number((vb-va).toFixed(2)):null;
    return {key,label,a:va,b:vb,delta,better};
  });
  const mapA=new Map(a.orders.map(o=>[o.id,o]));
  const mapB=new Map(b.orders.map(o=>[o.id,o]));
  const ids=[...new Set([...mapA.keys(),...mapB.keys()])];
  let common=0, fasterB=0, slowerB=0, tie=0, onlyDeliveredA=0, onlyDeliveredB=0, deltaSum=0, bothDelivered=0;
  for(const id of ids){
    const oa=mapA.get(id), ob=mapB.get(id);
    if(!oa||!ob)continue;
    common++;
    const da=Number.isFinite(oa.deliveredAtS)?oa.deliveredAtS-oa.releaseAtS:null;
    const db=Number.isFinite(ob.deliveredAtS)?ob.deliveredAtS-ob.releaseAtS:null;
    if(da!==null&&db!==null){
      bothDelivered++;
      const diff=db-da;
      deltaSum+=diff;
      if(diff<-0.05)fasterB++;
      else if(diff>0.05)slowerB++;
      else tie++;
    }else if(da!==null&&db===null){
      onlyDeliveredA++;
    }else if(da===null&&db!==null){
      onlyDeliveredB++;
    }else{
      tie++;
    }
  }
  return {
    clockWarning:a.budgetMode==="unknown"||b.budgetMode==="unknown"?"历史报告未标注预算时钟，不作正式收益依据":a.budgetMode==="wall"?"真实时钟仅供演示，不作正式收益依据":a.budgetMode==="legacy-unbudgeted"?"旧版对照，不作正式收益依据":"",
    labelA:a.label,
    labelB:b.label,
    schemaA:a.schema,
    schemaB:b.schema,
    metrics,
    perOrder:{
      total:ids.length,
      common,
      bothDelivered,
      fasterB,
      slowerB,
      tie,
      onlyDeliveredA,
      onlyDeliveredB,
      avgDeltaS:bothDelivered?Number((deltaSum/bothDelivered).toFixed(2)):null
    },
    seriesA:a.series,
    seriesB:b.series
  };
}

const CoPatrolViewHelpers={
  LTM_STORAGE_KEY,
  revisedOptions,
  formatQueueBreakdown,
  formatHandoffBreakdown,
  renderQueueStatus:renderQueueStatusHelper,
  checkStartupRevisedGuard,
  loadLtmPreference,
  saveLtmPreference,
  parseOrdersCsvText,
  buildDiagnosticReport,
  compareDiagnosticReports,
  createRingBuffer,
  createFrameDecoder,
  createHeatTimeline,
  summarizeOrderLifecycles,
  findJumpTimestamp
};
globalThis.CoPatrolViewHelpers=CoPatrolViewHelpers;
if(typeof module!=="undefined"&&module.exports)module.exports=CoPatrolViewHelpers;
if(typeof document==="undefined"||typeof WarehouseData==="undefined")return;

let D=WarehouseData;
const {LABELS}=WarehouseSimulation;
/** @template {string} K @param {K} id @returns {WorkbenchElement<K>} */
const $=id=>/** @type {WorkbenchElement<K>} */(document.getElementById(id));
const svgNS="http://www.w3.org/2000/svg";
const hues={
  idle:"#5b6f7a",checkout:"#206c9e",planned:"#a66b27",pickupDrive:"#206c9e",pickup:"#2578a4",
  deliveryDrive:"#138478",delivery:"#0b6a5e",returning:"#655b91",stagingDrive:"#1b6965",
  chargeDrive:"#894198",charging:"#894198",fault:"#b63b36",towDrive:"#9b5114",
  coupling:"#9b5114",towing:"#9b5114",towed:"#d56837",repair:"#b63b36",standby:"#5b6f7a",clearRepair:"#9b5114"
};
const scenarios=["normal","double11"].map(id=>CoPatrolScenarios.find(scene=>scene.id===id)).filter(Boolean);
const spatialVariants=new Map([
  ["dstar_lite","全程 D* Lite"],
  ["dijkstra_dstar","Dijkstra 初始化＋D* Lite 维护"]
]);
const shortCommitWindows=(globalThis.CoPatrolPrefixOptions?.warehouseWindows??[20,25,30]).map(String);
const combinedCommitWindows=["20","25","30","35","40"];
const coordinationModes=[
  ["baseline","直连（默认）"],
  ["combined","联合调度"]
];
let fleet=[], fleetIndex=new Map(), parcelClassNames=new Map(), outletCapacity=0, inletTitles=[];
const parcelLabels=new Map();
const customMapPacks=new Map();
let activeMapId=D.mapId??globalThis.WarehouseMapPacks?.defaultId??"warehouse-l60x38";
let activeCustomPack=null;
let customOrderRecords=null;
let shownArrivalRate=null;
let worker=null, config=null, playing=false, ready=false, requested=false, selectedId="R01", rafId=null;
let timeline=[], displayTime=0, lastFrame=null, lastPanel=-Infinity, stepUntil=null, routeKey="", generation=0;
const historyPeriodS=0.5;
let ringBuffer=createRingBuffer(1), decodeFrame=createFrameDecoder();
let liveTimeSeries=[];
let scrubIndex=null;
let selectedOrderId=null;
let pinnedReportA=null, compareReportA=null, compareReportB=null;
let heat=createHeatTimeline();
let baseBox={x:-1.2,y:-1.2,w:62.4,h:40.4};
let viewBox={x:-1.2,y:-1.2,w:62.4,h:40.4};
let zoomFactor=1;
const markers=new Map(), rows=new Map();
const queueDetails=$("queueBreakdown")?.closest("details")??null;
const worldLogDetails=$("worldLog")?.closest("details")??null;
const fleetDetails=$("robotTable")?.closest("details")??null;
const orderTrackerDetails=$("orderTrackerDetails");
const abCompareDetails=$("abCompareDetails");

function syncMapReferences(){
  fleet=[...D.fleet,...D.towHomes];
  fleetIndex=new Map(fleet.map((v,i)=>[v.id,i]));
  parcelClassNames=new Map(D.parcelClasses.map(({id,name})=>[id,name]));
  outletCapacity=D.outputRates.reduce((sum,rate)=>sum+rate,0);
  inletTitles=[];
  if(!fleetIndex.has(selectedId))selectedId=fleet[0]?.id??"R01";
  let minX=Infinity, minY=Infinity, maxX=-Infinity, maxY=-Infinity;
  for(const [x,y] of D.boundary){
    if(x<minX)minX=x; if(y<minY)minY=y;
    if(x>maxX)maxX=x; if(y>maxY)maxY=y;
  }
  const pad=1.2;
  baseBox={x:minX-pad,y:minY-pad,w:(maxX-minX)+pad*2,h:(maxY-minY)+pad*2};
  resetViewport(false);
}
function applyViewBox(){
  const mapEl=$("map");
  if(mapEl){
    setAttribute(mapEl,"viewBox",[viewBox.x,viewBox.y,viewBox.w,viewBox.h].map(n=>n.toFixed(3)).join(" "));
  }
  text("zoomLevel",zoomFactor.toFixed(1)+"×");
  drawHeatmap();
}
function clampViewBox(){
  const maxX=baseBox.x+baseBox.w-viewBox.w;
  const maxY=baseBox.y+baseBox.h-viewBox.h;
  viewBox.x=Math.max(baseBox.x,Math.min(maxX,viewBox.x));
  viewBox.y=Math.max(baseBox.y,Math.min(maxY,viewBox.y));
}
function resetViewport(redraw=true){
  zoomFactor=1;
  viewBox={...baseBox};
  if(redraw)applyViewBox();
}
function zoomAround(nextZoom,anchorRatioX=0.5,anchorRatioY=0.5){
  const clamped=Math.max(1,Math.min(5,nextZoom));
  if(Math.abs(clamped-zoomFactor)<1e-4)return;
  const wx=viewBox.x+viewBox.w*anchorRatioX;
  const wy=viewBox.y+viewBox.h*anchorRatioY;
  zoomFactor=clamped;
  viewBox.w=baseBox.w/zoomFactor;
  viewBox.h=baseBox.h/zoomFactor;
  viewBox.x=wx-viewBox.w*anchorRatioX;
  viewBox.y=wy-viewBox.h*anchorRatioY;
  clampViewBox();
  applyViewBox();
}
function svg(tag,parent,attributes,textContent){
  const node=document.createElementNS(svgNS,tag);
  for(const [key,value] of Object.entries(attributes))node.setAttribute(key,value);
  if(textContent!==undefined)node.textContent=textContent;
  parent.append(node);return node;
}
function box(parent,r,attributes){
  return svg("rect",parent,{x:r.x,y:r.y,width:r.w,height:r.h,...attributes});
}
function label(parent,at,textContent,options={}){
  return svg("text",parent,{x:at[0],y:at[1],fill:"#25434f","font-size":.59,
    "font-weight":650,"text-anchor":"middle",...options},textContent);
}
function drawGround(){
  const g=$("ground");
  if(!g)return;
  g.replaceChildren();
  const outline=D.boundary.map(p=>p.join(",")).join(" ");
  svg("polygon",g,{points:outline,fill:"#fbfdfc",stroke:"#465f6e","stroke-width":.14});
  for(const z of D.zones)box(g,z,{fill:"#e2ece8",stroke:"#a7b9b4","stroke-width":.07,"stroke-dasharray":".27 .16"});
  for(const r of D.roads)box(g,r,{fill:r.level==="small"?"#f6dfa8":D.road[r.level],stroke:"#bdced4","stroke-width":.06});
  for(const t of D.terrains){
    box(g,t,{fill:"#f7daa6",opacity:.58});
    label(g,[t.x+t.w*.45,t.y+Math.min(1.1,t.h*.58)],t.uphillDirection?"东行上坡 →":"低速地面",{fill:"#775022"});
  }
  svg("polygon",g,{points:outline,fill:"url(#grid)","pointer-events":"none"});
  for(const s of D.shelves)box(g,s,{fill:"#839891",stroke:"#59766d","stroke-width":.075,rx:.09});
  for(const o of D.barriers)box(g,o,{fill:o.kind?"#987c54":"#665954",rx:.05});
  const midY=baseBox.y+baseBox.h*0.55;
  for(const z of D.zones){
    const ly=z.y<midY?z.y-.26:z.y+z.h+.54;
    label(g,[z.x+.8,ly],z.id+" 区",{"font-size":.65});
  }
  for(const n of D.narrowLanes){
    if(n.gates){
      for(const [x,y] of Object.values(n.gates)){
        box(g,{x:x-.16,y:y-.16,w:.32,h:.32},{fill:"#b67529",stroke:"white","stroke-width":.06});
      }
    }
    const road=D.roads.find(r=>r.id===n.road);
    if(road){
      label(g,[road.x+road.w/2,road.y+road.h/2+.2],n.id,{fill:"#815110","font-size":.55});
    }
  }
  for(const [list,fill,stroke] of [[D.charges,"#d1eaf3","#2a7c98"],[D.repairs,"#ede1f4","#704f94"],
    [D.hubDocks,"#d0eade","#217868"]]){
    for(const d of list){
      box(g,d,{fill,stroke,"stroke-width":.10,rx:.07});
      svg("circle",g,{cx:d.port[0],cy:d.port[1],r:.13,fill:stroke});
      label(g,[d.x+d.w/2,d.y+(d.kind==="charge"?.82:d.h*.57)],d.label||d.id,{fill:stroke});
    }
  }
  for(const s of D.slots)box(g,s,{fill:"#b6d7c6",stroke:"#6f9d89","stroke-width":.06});
  if(D.hubDocks.length){
    const hx=D.hubDocks.reduce((s,d)=>s+d.x+d.w/2,0)/D.hubDocks.length;
    const hy=Math.min(...D.hubDocks.map(d=>d.y))-1.9;
    label(g,[hx,Math.max(1.2,hy)],"H01 中转站",{fill:"#167064"});
  }
  if(D.repairs.length){
    const rx=D.repairs.reduce((s,d)=>s+d.x+d.w/2,0)/D.repairs.length;
    const ry=Math.min(...D.repairs.map(d=>d.y))-.54;
    label(g,[rx,Math.max(1.0,ry)],"维修区",{fill:"#704f94"});
  }
  inletTitles=[];
  for(const p of [...D.inputs,...D.outputs]){
    const [x,y]=p.at, incoming=p.id.startsWith("IN"), color=incoming?"#205e80":"#2d7757";
    const mark=svg("circle",g,{cx:x,cy:y,r:.23,fill:color,stroke:"white","stroke-width":.07,"data-port":p.id});
    const index=Number(p.id.slice(-2))-1;
    const title=svg("title",mark,{});
    if(incoming)inletTitles[index]=title;
    else title.textContent=p.id+" · 卸货 "+(D.outputRates[index]??0)+" 件/分";
    const offset={N:[0,1],E:[-1.05,.2],W:[1.08,.2],S:[0,-.57]}[p.edge]||[0,1];
    label(g,[x+offset[0],y+offset[1]],p.id,{fill:color});
  }
  for(const dock of D.towHomes)box(g,dock,{fill:"#e9e0f2",stroke:"#735584","stroke-width":.1,rx:.06});
}
function drawStagingBays(){
  const layer=$("bayLayer");
  if(!layer)return;
  layer.replaceChildren();
  for(const {id,at:[x,y]} of D.stagingBays){
    const bay=svg("g",layer,{"data-bay":id});
    box(bay,{x:x-.55,y:y-.55,w:1.10,h:1.10},{fill:"#edf7ea",stroke:"#629582","stroke-width":.085,"stroke-dasharray":".14 .085",rx:.09});
    label(bay,[x,y+.13],id,{"font-size":.36,fill:"#427466"});
    svg("title",bay,{},id+" · 送达后就近接单点");
  }
}
function buildMarkers(){
  const markerLayer=$("markers");
  const table=$("robotTable").tBodies[0];
  const robotSelect=$("robot");
  markerLayer.replaceChildren();
  table.replaceChildren();
  if(Array.isArray(table.rows))table.rows.length=0;
  robotSelect.replaceChildren();
  markers.clear();
  rows.clear();
  for(const v of fleet){
    const g=svg("g",markerLayer,{class:"vehicle","data-vehicle":v.id,tabindex:0,role:"button","aria-label":"查看 "+v.id});
    const {length,width}=D.nominal[v.type];
    const body=box(g,{x:-length/2,y:-width/2,w:length,h:width},{class:"veh-body",rx:.07,stroke:"#fff","stroke-width":.07});
    const nose=svg("path",g,{d:"M"+(length*.12)+" 0 H"+(length*.42),stroke:"#fff","stroke-width":.09});
    const isTransport=Boolean(D.transportProfiles[v.type]);
    const battW=Math.max(0.55,length*0.95), battH=0.14, battY=width/2+0.12;
    let battBg=null, battFill=null;
    if(isTransport){
      battBg=box(g,{x:-battW/2,y:battY,w:battW,h:battH},{fill:"#1e293b",opacity:.72,rx:.04,"pointer-events":"none"});
      battFill=box(g,{x:-battW/2,y:battY,w:battW,h:battH},{fill:"#16a34a",rx:.04,"pointer-events":"none"});
    }
    const badge=label(g,[0,-width/2-.14],v.id,{"font-size":.52,"pointer-events":"none"});
    const title=svg("title",g,{},v.id);
    const detail=document.createElement("button");
    detail.type="button";detail.textContent=v.id;
    const row=table.insertRow();
    row.dataset.vehicleRow=v.id;
    row.insertCell().append(detail);
    for(let i=0;i<7;i++)row.insertCell();
    const choose=()=>select(v.id);
    detail.addEventListener("click",choose);g.addEventListener("click",choose);
    g.addEventListener("keydown",e=>{if(e.key==="Enter"||e.key===" "){e.preventDefault();choose()}});
    robotSelect.add(new Option(v.id+" · "+(D.transportProfiles[v.type]?.name??D.towProfiles[v.type].name),v.id));
    markers.set(v.id,{g,body,nose,badge,title,battBg,battFill,battW});
    rows.set(v.id,row);
  }
}
function drawLegend(){
  const el=$("legend");
  if(!el)return;
  el.replaceChildren();
  const key=[
    ["前往取件 / 上线检查",hues.pickupDrive],["运送 / 卸货",hues.deliveryDrive],["等待 / 待命",hues.idle],
    ["充电",hues.charging],["救援",hues.towing],["故障 / 维修",hues.fault]
  ];
  for(const [title,color] of key){
    const span=document.createElement("span"), chip=document.createElement("i");
    chip.className="swatch";chip.style.background=color;
    span.append(chip,title);el.append(span);
  }
}
function populateInputRates(keepValue=null){
  const el=$("inputRate");
  if(!el)return;
  const rates=[...new Set([8,...D.supplyRates])].sort((a,b)=>a-b);
  el.replaceChildren();
  for(const rate of rates){
    el.add(new Option(rate===8?"8 件/分（复现实验）":rate+" 件/分",rate));
  }
  const desired=keepValue!==null&&rates.includes(Number(keepValue))?Number(keepValue):D.defaultInputRate;
  el.value=String(desired);
}
function updateMapHeaderFacts(){
  text("mapFacts",D.inputs.length+" 个投入口 · "+D.outputs.length+" 个投出口 · "+D.charges.length+" 个充电位 · "+
    D.repairs.length+" 个维修工位 · "+D.fleet.length+" 台运载车");
  const titleEl=$("pageTitle");
  if(titleEl){
    titleEl.textContent="CoPatrol · "+(D.mapName||D.fleet.length+" 车整仓仿真");
  }
}
function rebuildMapScene(){
  syncMapReferences();
  applyViewBox();
  drawGround();
  drawStagingBays();
  buildMarkers();
  populateInputRates();
  updateMapHeaderFacts();
  $("portOverlay")?.replaceChildren();
  $("bottleneckOverlay")?.replaceChildren();
  $("conflictOverlay")?.replaceChildren();
  shownArrivalRate=null;
}
function setImportStatus(message,isError=false){
  const el=$("importStatus");
  if(!el)return;
  el.textContent=message;
  el.classList.toggle("err",Boolean(isError));
}
function select(id){
  if(!fleetIndex.has(id))return;
  selectedId=id;
  if($("robot"))$("robot").value=id;
  lastPanel=-Infinity;
  if(ready&&scrubIndex===null)worker?.postMessage({type:"inspect",selected:id});
  render();
}
function clock(seconds){
  const tenths=Math.floor(Math.max(0,seconds)*10+1e-6);
  const minutes=String(Math.floor(tenths/600)).padStart(2,"0");
  return minutes+":"+((tenths%600)/10).toFixed(1).padStart(4,"0");
}
function renderLogs(target,logs){
  if(!target)return;
  target.replaceChildren();
  for(const record of logs.slice(0,9)){
    const row=document.createElement("li");
    row.textContent=clock(record.time)+" · "+record.event+(record.detail?" · "+record.detail:"");
    target.append(row);
  }
}
function setDetail(pairs){
  const detail=$("vehicleDetail");
  if(!detail)return;
  detail.replaceChildren();
  for(const [key,value] of pairs){
    const dt=document.createElement("dt"), dd=document.createElement("dd");
    dt.textContent=key;dd.textContent=value;detail.append(dt,dd);
  }
}
function renderDetail(v,pose,history,atTime){
  if(!v||!pose)return;
  const type=D.transportProfiles[v.type];
  const bay=D.stagingBays.find(b=>Math.hypot(b.at[0]-pose.at[0],b.at[1]-pose.at[1])<.05);
  const task=pose.task||(pose.phase==="towed"?"前往 M01":pose.phase==="repair"?"M01":"—");
  const wait=pose.phase==="planned"&&pose.start!==null?Math.max(0,pose.start-atTime):0;
  setDetail([
    ["状态",LABELS[pose.phase]+(wait>0?" · 剩 "+wait.toFixed(1)+" 秒":"")],
    ["位置",pose.at.map(n=>n.toFixed(2)).join(", ")+" m"+(bay?" · "+bay.id:"")],
    ["当前速度",pose.speed.toFixed(2)+" m/s"],["电量",type?pose.energy.toFixed(1)+"%":"—"],
    ["当前任务",task],["关联订单",pose.orders.map(id=>parcelLabels.get(id)??id).join("\n")||"—"],
    ["实际车载",type?pose.load+" 件 · "+pose.kg.toFixed(1)+"/"+type.maxKg+" kg · "+pose.litres.toFixed(1)+"/"+type.maxL+" L":"—"],
    ["累计送达",pose.delivered+" 件"],["累计行驶",pose.meters.toFixed(1)+" m"]
  ]);
  renderLogs($("robotLog"),history);
}
function setAttribute(node,key,value){
  if(!node)return;
  const string=String(value);
  if(node.getAttribute(key)!==string)node.setAttribute(key,string);
}
function text(id,value){
  const node=$(id);
  if(!node)return;
  const string=String(value);
  if(node.textContent!==string)node.textContent=string;
}
function interpolateFrame(a,b,fraction){
  if(!a||a===b||fraction<=0)return a;
  const delta=(b.angle-a.angle+540)%360-180;
  return {...a,at:[a.at[0]+(b.at[0]-a.at[0])*fraction,a.at[1]+(b.at[1]-a.at[1])*fraction],angle:a.angle+delta*fraction};
}

// ===== Spatial Overlays Rendering =====
function renderPortBadgesOverlay(frame){
  const layer=$("portOverlay");
  if(!layer)return;
  const enabled=$("overlayPortBadges")?.checked!==false;
  layer.replaceChildren();
  if(!enabled||!frame?.portQueues)return;
  const ports=[...D.inputs,...D.outputs];
  for(const p of ports){
    const count=frame.portQueues[p.id];
    if(!count||count<=0)continue;
    const [x,y]=p.at;
    const incoming=p.id.startsWith("IN");
    const off={N:[0.65,0.45],S:[0.65,-0.55],W:[0.55,-0.5],E:[-0.6,-0.5]}[p.edge]||[0.5,-0.5];
    const bx=x+off[0], by=y+off[1];
    const bg=incoming?(count>=4?"#dc2626":count>=2?"#d97706":"#0369a1"):"#0f766e";
    const g=svg("g",layer,{});
    svg("rect",g,{x:bx-0.52,y:by-0.36,width:1.04,height:0.72,rx:0.32,fill:bg,stroke:"#fff","stroke-width":0.06});
    svg("text",g,{x:bx,y:by+0.19,fill:"#fff","font-size":0.48,"font-weight":700,"text-anchor":"middle"},String(count));
  }
}
function renderBottlenecksOverlay(frame){
  const layer=$("bottleneckOverlay");
  if(!layer)return;
  const enabled=$("overlayBottlenecks")?.checked!==false;
  layer.replaceChildren();
  if(!enabled||!frame)return;
  if(frame.narrowBusy){
    for(const lane of D.narrowLanes){
      const owners=frame.narrowBusy[lane.id];
      if(!owners||!owners.length)continue;
      const road=D.roads.find(r=>r.id===lane.road);
      if(!road)continue;
      const busyColor=owners.length>1?"#dc2626":"#d97706";
      box(layer,road,{fill:busyColor,opacity:.28,stroke:busyColor,"stroke-width":.16,"stroke-dasharray":".35 .18"});
      svg("text",layer,{x:road.x+road.w/2,y:road.y+0.72,fill:"#9a3412","font-size":.48,"font-weight":750,"text-anchor":"middle"},
        owners.join(","));
    }
  }
  if(frame.chargerBusy){
    for(const dock of D.charges){
      const owner=frame.chargerBusy[dock.id];
      if(!owner)continue;
      box(layer,dock,{fill:"#9333ea",opacity:.24,stroke:"#7e22ce","stroke-width":.16,rx:.08});
      svg("text",layer,{x:dock.x+dock.w/2,y:dock.y+dock.h-0.2,fill:"#581c87","font-size":.42,"font-weight":700,"text-anchor":"middle"},
        "⚡"+owner);
    }
  }
}
function renderConflictLinksOverlay(selectedPose,poses,info){
  const layer=$("conflictOverlay");
  if(!layer)return;
  const enabled=$("overlayConflictLinks")?.checked!==false;
  layer.replaceChildren();
  if(!enabled||!selectedPose||!info||info.id!==selectedId)return;
  const [sx,sy]=selectedPose.at;
  if(Array.isArray(info.destinationAt)){
    const [tx,ty]=info.destinationAt;
    svg("line",layer,{x1:sx,y1:sy,x2:tx,y2:ty,stroke:"#0ea5e9","stroke-width":.12,"stroke-dasharray":".35 .25",opacity:.75});
    svg("circle",layer,{cx:tx,cy:ty,r:.38,fill:"none",stroke:"#0ea5e9","stroke-width":.12});
  }
  const peers=Array.isArray(info.conflictPeers)?info.conflictPeers:[];
  for(const peer of peers){
    const idx=fleetIndex.get(peer.id);
    const pAt=(idx!==undefined&&poses[idx]?.at)?poses[idx].at:peer.at;
    if(!Array.isArray(pAt))continue;
    svg("line",layer,{x1:sx,y1:sy,x2:pAt[0],y2:pAt[1],stroke:"#ea580c","stroke-width":.14,"stroke-dasharray":".22 .18",opacity:.85});
    const mx=(sx+pAt[0])/2, my=(sy+pAt[1])/2;
    svg("rect",layer,{x:mx-1.35,y:my-0.36,width:2.7,height:0.64,rx:0.2,fill:"#fff7ed",stroke:"#ea580c","stroke-width":0.06,opacity:0.92});
    svg("text",layer,{x:mx,y:my+0.12,fill:"#9a3412","font-size":0.36,"font-weight":700,"text-anchor":"middle"},
      peer.id+" · "+peer.reason);
  }
}
function drawHeatmap(){
  const {counts:heatCounts,max:heatMax}=heat;
  const canvas=$("heatmapCanvas");
  const toggle=$("overlayHeatmap");
  if(!canvas||!toggle)return;
  const on=Boolean(toggle.checked);
  canvas.hidden=!on;
  if(!on)return;
  const ctx=canvas.getContext?.("2d");
  if(!ctx)return;
  const mapEl=$("map");
  const rect=mapEl?.getBoundingClientRect?.();
  const w=Math.max(1,Math.round(rect?.width||canvas.clientWidth||640));
  const h=Math.max(1,Math.round(rect?.height||canvas.clientHeight||400));
  if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h;}
  ctx.clearRect(0,0,w,h);
  if(!heatMax)return;
  const sx=w/viewBox.w, sy=h/viewBox.h;
  const scale=Math.min(sx,sy);
  const offX=(w-viewBox.w*scale)/2;
  const offY=(h-viewBox.h*scale)/2;
  const cellW=2*scale, cellH=2*scale;
  for(const [key,val] of heatCounts){
    const [gx,gy]=key.split(",").map(Number);
    const wx=gx*2, wy=gy*2;
    const px=offX+(wx-viewBox.x)*scale;
    const py=offY+(wy-viewBox.y)*scale;
    if(px+cellW<0||py+cellH<0||px>w||py>h)continue;
    const ratio=Math.min(1,val/Math.max(6,heatMax));
    const r=Math.round(234+(220-234)*ratio);
    const g=Math.round(179*(1-ratio)+38*ratio);
    const b=Math.round(8*(1-ratio)+38*ratio);
    const alpha=0.14+0.48*ratio;
    ctx.fillStyle="rgba("+r+","+g+","+b+","+alpha.toFixed(2)+")";
    ctx.fillRect(px,py,cellW,cellH);
  }
}

// ===== Diagnostics KPI Strip =====
function renderDiagnosticsStrip(frame){
  const d=frame?.diagnostics;
  if(!d)return;
  text("diagLatency",(d.p50S!=null?d.p50S.toFixed(1)+"s":"—")+" / "+(d.p95S!=null?d.p95S.toFixed(1)+"s":"—"));
  text("diagSla",d.viol90+" 件 · 迟到 "+d.late300+" ("+d.pen300.toFixed(1)+")");
  if(config?.coordinationVariant==="combined"){
    const pct=d.coordRounds>0?(100*d.coordTimeouts/d.coordRounds).toFixed(1)+"%":"0.0%";
    text("diagCoord",d.coordTimeouts+"/"+d.coordRounds+" ("+pct+") · 拼接 "+d.inTransitSplices);
  }else{
    text("diagCoord","直连模式 · ETA观测 "+d.etaObs);
  }
  text("diagOpt","15A "+d.defer15ADefers+"/"+(d.defer15AHits||0)+" · 绕行 "+d.corridorBypasses+" · 拼单 "+d.multiOutBatches);
}

// ===== Order End-to-End Lifecycle Tracker =====
function renderOrderLifecycleDetail(item){
  const boxEl=$("orderLifecycleDetail");
  if(!boxEl)return;
  if(!item){boxEl.hidden=true;return}
  boxEl.hidden=false;
  boxEl.replaceChildren();
  const head=document.createElement("div");
  head.className="toolbar";
  const title=document.createElement("strong");
  title.textContent=item.id+" · "+item.pickupPortId+" → "+item.deliveryPortId;
  head.append(title);
  const addPill=(labelText,cls)=>{
    const sp=document.createElement("span");
    sp.className="pill"+(cls?" "+cls:"");
    sp.textContent=labelText;
    head.append(sp);
  };
  addPill(item.late90?"90s 超时":"90s 达标",item.late90?"bad":"ok");
  addPill(item.late300?"300s 迟到":"300s 达标",item.late300?"bad":"ok");
  addPill(item.within600FirstLoad?"600s 首装完成":"未完成首装",item.within600FirstLoad?"ok":"warn");
  addPill("诊断："+item.diagnosis,item.diagnosis==="正常准时"?"ok":(item.late90||item.late300)?"bad":"warn");
  if(item.carrier&&fleetIndex.has(item.carrier)){
    const btn=document.createElement("button");
    btn.type="button";btn.className="btn-sm primary";
    btn.textContent="定位车辆 "+item.carrier;
    btn.addEventListener("click",()=>select(item.carrier));
    head.append(btn);
  }
  boxEl.append(head);

  const total=Math.max(0.1,item.waitPickupS+item.loadS+item.transitS+item.dropS);
  const bar=document.createElement("div");
  bar.className="lifecycle-bar";
  const segs=[
    ["wait","等派/等车",item.waitPickupS,"seg-wait"],
    ["load","装车",item.loadS,"seg-load"],
    ["transit","在途运输",item.transitS,"seg-transit"],
    ["drop","卸货",item.dropS,"seg-drop"]
  ];
  for(const [,name,sec,cls] of segs){
    if(sec<=0)continue;
    const seg=document.createElement("div");
    seg.className="lifecycle-seg "+cls;
    const pct=100*sec/total;
    seg.style.width=pct.toFixed(1)+"%";
    seg.title=name+" "+sec.toFixed(1)+"s";
    if(pct>=12)seg.textContent=name+" "+sec.toFixed(0)+"s";
    bar.append(seg);
  }
  boxEl.append(bar);

  const meta=document.createElement("p");
  meta.className="subtle";
  meta.textContent="进件 "+clock(item.releaseAtS)+
    " → 开始取货 "+(item.firstPickupStartS!=null?clock(item.firstPickupStartS):"未开始")+
    " → 装车完成 "+(item.firstLoadCompleteS!=null?clock(item.firstLoadCompleteS):"未完成")+
    " → 最终卸货 "+(item.deliveredAtS!=null?clock(item.deliveredAtS):"未送达")+
    "　|　总耗时 "+item.latencyS.toFixed(1)+"s · 重量 "+(item.weightKg??0)+" kg · 体积 "+(item.volumeL??0)+" L";
  boxEl.append(meta);
}
function renderOrderTracker(frame){
  if(!orderTrackerDetails?.open||!frame)return;
  const summaryEl=$("orderTrackerSummary");
  const tableEl=$("orderTrackerTable");
  if(!summaryEl||!tableEl)return;
  const sum=summarizeOrderLifecycles(frame.orders??[],frame.time,D.pickupLimitS??90);
  summaryEl.replaceChildren();
  const makePill=(txt,cls)=>{
    const el=document.createElement("span");
    el.className="pill"+(cls?" "+cls:"");
    el.textContent=txt;
    summaryEl.append(el);
  };
  makePill("P50 "+(sum.p50S!=null?sum.p50S.toFixed(1)+"s":"—"));
  makePill("P95 "+(sum.p95S!=null?sum.p95S.toFixed(1)+"s":"—"));
  makePill("90s 达标率 "+(sum.rate90!=null?(sum.rate90*100).toFixed(1)+"%":"—"),sum.viol90>0?"warn":"ok");
  makePill("300s 达标 "+sum.within300+" / 迟到 "+sum.late300,sum.late300>0?"bad":"ok");
  makePill("600s 首装 "+sum.firstLoad600);

  const filter=$("orderFilter")?.value||"all";
  const queryText=($("orderSearch")?.value||"").trim().toLowerCase();
  const matched=sum.items.filter(item=>{
    if(filter==="late90"&&!item.late90)return false;
    if(filter==="late300"&&!item.late300)return false;
    if(filter==="pending"&&item.status!=="waiting"&&item.status!=="reserved")return false;
    if(filter==="onboard"&&item.status!=="onboard")return false;
    if(filter==="delivered"&&item.status!=="delivered")return false;
    if(queryText){
      const hay=(item.id+" "+item.pickupPortId+" "+item.deliveryPortId+" "+(item.carrier||"")+" "+item.diagnosis).toLowerCase();
      if(!hay.includes(queryText))return false;
    }
    return true;
  });
  matched.sort((a,b)=>(Number(b.late300)-Number(a.late300))||(Number(b.late90)-Number(a.late90))||(b.latencyS-a.latencyS));
  const capped=matched.slice(0,80);
  text("orderMatchMeta","匹配 "+matched.length+" 条"+(matched.length>80?"（显示前 80 条最耗时/异常订单）":""));
  const tbody=tableEl.tBodies[0];
  tbody.replaceChildren();
  const statusLabels={waiting:"待指派",reserved:"已派待取",onboard:"在途运输",delivered:"已送达"};
  for(const item of capped){
    const tr=tbody.insertRow();
    tr.style.cursor="pointer";
    if(item.id===selectedOrderId)tr.classList.add("active");
    const cells=[
      item.id,
      item.pickupPortId+"→"+item.deliveryPortId,
      statusLabels[item.status]||item.status,
      item.carrier||"—",
      clock(item.releaseAtS),
      item.waitPickupS.toFixed(1)+"s",
      item.latencyS.toFixed(1)+"s",
      item.diagnosis
    ];
    for(const val of cells){
      const td=tr.insertCell();
      td.textContent=val;
    }
    tr.addEventListener("click",()=>{
      selectedOrderId=item.id;
      renderOrderTracker(frame);
    });
  }
  const activeOrder=sum.items.find(i=>i.id===selectedOrderId)||null;
  renderOrderLifecycleDetail(activeOrder);
}

// ===== Timeline Scrubber =====
function updateTimelineControls(){
  const scrub=$("timelineScrub");
  if(!scrub)return;
  const len=ringBuffer.length;
  scrub.max=String(Math.max(0,len-1));
  const idx=scrubIndex===null?Math.max(0,len-1):Math.min(scrubIndex,Math.max(0,len-1));
  scrub.value=String(idx);
  const f=len?ringBuffer.get(idx):null;
  const isLive=scrubIndex===null;
  text("timelineMeta",(isLive?"实况":"回放")+" · "+(len?idx+1:0)+" / "+len+" 帧"+(f?" ("+clock(f.time)+")":""));
  const liveBtn=$("timelineLive");
  if(liveBtn){
    liveBtn.disabled=isLive;
    liveBtn.classList.toggle("live-badge",!isLive);
  }
  if($("timelinePrev"))$("timelinePrev").disabled=len<=1||idx<=0;
  if($("timelineNext"))$("timelineNext").disabled=len<=1||idx>=len-1;
}
function enterScrub(index){
  if(!ringBuffer.length)return;
  const clamped=Math.max(0,Math.min(ringBuffer.length-1,index));
  setPlaying(false);
  scrubIndex=clamped;
  lastPanel=-Infinity;
  updateTimelineControls();
  render();
}
function exitScrub(){
  if(scrubIndex===null)return;
  scrubIndex=null;
  lastPanel=-Infinity;
  updateTimelineControls();
  render();
}

// ===== Export & A/B Comparison =====
function getCurrentFrameForExport(){
  if(scrubIndex!==null&&ringBuffer.length)return ringBuffer.get(scrubIndex);
  return timeline[0]??null;
}
function buildCurrentReport(){
  const frame=getCurrentFrameForExport();
  return buildDiagnosticReport({
    mapId:activeMapId,
    mapName:D.mapName,
    scenario:config?.id??"normal",
    config,
    frame,
    timeSeries:liveTimeSeries
  });
}
function triggerDownload(filename,content,mime){
  if(typeof Blob==="undefined"||typeof URL==="undefined"||!URL.createObjectURL)return;
  const blob=new Blob([content],{type:mime});
  const href=URL.createObjectURL(blob);
  const a=document.createElement("a");
  a.href=href;a.download=filename;
  document.body?.append?.(a);
  a.click?.();
  a.remove?.();
  setTimeout(()=>URL.revokeObjectURL(href),1000);
}
function renderAbChart(seriesA,seriesB){
  const chart=$("abCompareChart");
  if(!chart)return;
  chart.replaceChildren();
  const W=520, H=220, padL=44, padR=14, padT=16, padB=28;
  const plotW=W-padL-padR, plotH=H-padT-padB;
  const all=[...(seriesA||[]),...(seriesB||[])];
  if(!all.length){
    svg("text",chart,{x:W/2,y:H/2,fill:"#64748b","font-size":13,"text-anchor":"middle"},"暂无曲线数据");
    return;
  }
  const maxT=Math.max(10,...all.map(p=>p.t??0));
  const maxY=Math.max(5,...all.map(p=>Math.max(p.delivered??0,p.backlog??0)));
  const px=t=>padL+(t/maxT)*plotW;
  const py=v=>padT+plotH-(v/maxY)*plotH;
  for(let i=0;i<=4;i++){
    const gy=padT+(plotH*i)/4;
    const val=Math.round(maxY*(1-i/4));
    svg("line",chart,{x1:padL,y1:gy,x2:W-padR,y2:gy,stroke:"#e2ecee","stroke-width":1});
    svg("text",chart,{x:padL-6,y:gy+4,fill:"#64748b","font-size":10,"text-anchor":"end"},String(val));
  }
  for(let i=0;i<=4;i++){
    const gx=padL+(plotW*i)/4;
    const sec=Math.round((maxT*i)/4);
    svg("text",chart,{x:gx,y:H-8,fill:"#64748b","font-size":10,"text-anchor":"middle"},sec+"s");
  }
  const drawPath=(series,field,color,dashed)=>{
    if(!series?.length)return;
    const pts=series.map(p=>px(p.t??0).toFixed(1)+","+py(p[field]??0).toFixed(1)).join(" ");
    svg("polyline",chart,{
      points:pts,fill:"none",stroke:color,"stroke-width":dashed?1.5:2.2,
      ...(dashed?{"stroke-dasharray":"5 3",opacity:.8}:{})
    });
  };
  drawPath(seriesA,"delivered","#2563eb",false);
  drawPath(seriesB,"delivered","#0f766e",false);
  drawPath(seriesA,"backlog","#60a5fa",true);
  drawPath(seriesB,"backlog","#34d399",true);
}
function renderAbComparison(){
  if(!abCompareDetails?.open)return;
  const tbody=$("abMetricsTable")?.tBodies?.[0];
  if(!tbody)return;
  if(!compareReportA||!compareReportB){
    text("abStatus","请准备两份方案（当前已加载："+(compareReportA?"A ✓":"A ✗")+" / "+(compareReportB?"B ✓":"B ✗")+"）。");
    return;
  }
  try{
    const res=compareDiagnosticReports(compareReportA,compareReportB);
    text("abStatus","方案 A："+res.labelA+"  VS  方案 B："+res.labelB+(res.clockWarning?" · "+res.clockWarning:""));
    tbody.replaceChildren();
    const fmt=v=>v==null?"—":String(v);
    for(const row of res.metrics){
      const tr=tbody.insertRow();
      tr.insertCell().textContent=row.label;
      tr.insertCell().textContent=fmt(row.a);
      tr.insertCell().textContent=fmt(row.b);
      const tdDelta=tr.insertCell();
      if(row.delta==null){
        tdDelta.textContent="—";tdDelta.className="delta-flat";
      }else{
        const sign=row.delta>0?"+":"";
        tdDelta.textContent=sign+row.delta;
        const improved=row.better==="higher"?row.delta>0:row.delta<0;
        tdDelta.className=Math.abs(row.delta)<1e-6?"delta-flat":(improved?"delta-good":"delta-bad");
      }
    }
    const po=res.perOrder;
    text("abOrderDiffSummary","逐单对比（共 "+po.common+" 共同订单）：B 更快 "+po.fasterB+" 单 · B 更慢 "+po.slowerB+
      " 单 · 持平 "+po.tie+" 单 · 仅 A 送达 "+po.onlyDeliveredA+" · 仅 B 送达 "+po.onlyDeliveredB+
      (po.avgDeltaS!=null?" · 平均耗时差 "+(po.avgDeltaS>0?"+":"")+po.avgDeltaS+"s":""));
    renderAbChart(res.seriesA,res.seriesB);
  }catch(err){
    text("abStatus","对比失败："+err.message);
  }
}

// ===== Main Render Loop (0 RAF when paused/finished/scrubbing) =====
function render(now=performance.now()){
  const scrubbing=scrubIndex!==null&&ringBuffer.length>0;
  let frame=null, next=null, fraction=0, shownTime=displayTime;
  if(scrubbing){
    frame=ringBuffer.get(scrubIndex);
    next=frame;
    shownTime=frame?.time??displayTime;
  }else{
    if(!timeline.length)return;
    while(timeline.length>1&&timeline[1].time<=displayTime){
      rememberFrame(timeline.shift());
    }
    rememberFrame(timeline[0]);
    frame=timeline[0]; next=timeline[1]||frame;
    fraction=next===frame?0:(displayTime-frame.time)/(next.time-frame.time);
  }
  if(!frame)return;
  const info=frame.inspection?.time===frame.time?frame.inspection:null;
  const updatePanel=now-lastPanel>=180||!playing||scrubbing;
  const fleetOpen=updatePanel&&(!fleetDetails||fleetDetails.open);
  const queueOpen=updatePanel&&(!queueDetails||queueDetails.open);
  const worldLogOpen=updatePanel&&(!worldLogDetails||worldLogDetails.open);
  const showBattery=$("overlayBattery")?.checked!==false;
  const poses=[];
  for(let i=0;i<fleet.length;i++){
    const v=fleet[i], pose=interpolateFrame(frame.cars[i],next.cars[i],fraction);
    const entry=markers.get(v.id), selected=v.id===selectedId;
    poses.push(pose);
    if(!entry||!pose)continue;
    entry.g.classList.toggle("selected",selected);
    setAttribute(entry.g,"transform","translate("+pose.at.map(n=>n.toFixed(3)).join(" ")+")");
    const turn="rotate("+pose.angle.toFixed(2)+")";
    setAttribute(entry.body,"transform",turn);
    setAttribute(entry.nose,"transform",turn);
    setAttribute(entry.body,"fill",hues[pose.phase]||"#4d6570");
    if(entry.battBg&&entry.battFill){
      const bDisp=showBattery?"":"none";
      if(entry.battBg.style.display!==bDisp)entry.battBg.style.display=bDisp;
      if(entry.battFill.style.display!==bDisp)entry.battFill.style.display=bDisp;
      if(showBattery){
        const pct=Math.max(0,Math.min(100,pose.energy??100));
        setAttribute(entry.battFill,"width",(entry.battW*pct/100).toFixed(3));
        setAttribute(entry.battFill,"fill",pct>50?"#16a34a":pct>=25?"#d97706":"#dc2626");
      }
    }
    const display=$("showLabels").checked||selected?"":"none";
    if(entry.badge.style.display!==display)entry.badge.style.display=display;
    if(!updatePanel)continue;
    const title=v.id+" · "+LABELS[pose.phase];
    if(entry.title.textContent!==title)entry.title.textContent=title;
    if(!fleetOpen)continue;
    const row=rows.get(v.id), type=D.transportProfiles[v.type];
    row.classList.toggle("active",selected);
    [v.type,LABELS[pose.phase],pose.speed.toFixed(2)+" m/s",type?pose.energy.toFixed(1)+"%":"—",
      pose.task||"—",pose.load+" 件",pose.delivered].forEach((value,idx)=>{
      const cell=row.cells[idx+1], string=String(value);
      if(cell.textContent!==string)cell.textContent=string;
    });
  }
  const hook=$("hook"), damaged=poses[fleetIndex.get(frame.faultId)];
  const towId=D.towRecovery?.towId??D.towHomes[0]?.id??"T-小";
  const towPose=poses[fleetIndex.get(towId)];
  const attached=damaged?.phase==="towed"&&Boolean(towPose);
  setAttribute(hook,"visibility",attached?"visible":"hidden");
  if(attached){
    const [x1,y1]=towPose.at, [x2,y2]=damaged.at;
    for(const [key,value] of Object.entries({x1,y1,x2,y2}))setAttribute(hook,key,value);
  }
  const selectedPose=poses[fleetIndex.get(selectedId)];
  const plan=$("showRoute").checked&&info?.id===selectedId&&info.start===selectedPose?.start?info.route:null;
  const key=plan?selectedId+":"+info.start+":"+info.time:"";
  if(key!==routeKey){
    routeKey=key;
    const layer=$("route");
    layer.replaceChildren();
    if(plan){
      const points=plan.map(p=>p.join(",")).join(" ");
      svg("polyline",layer,{points,fill:"none",stroke:"white","stroke-width":.40});
      svg("polyline",layer,{points,fill:"none",stroke:"#176b86","stroke-width":.18,"stroke-dasharray":".33 .22","stroke-linejoin":"round"});
    }
  }
  if(updatePanel){
    lastPanel=now;
    text("clock",clock(shownTime));
    for(const id of ["released","delivered","backlog","pending"])text(id,frame.stats[id]);
    if(queueOpen){
      for(const id of ["moving","activeRobots","servedRobots"])text(id,frame.stats[id]);
    }
    if(config.burst)text("currentMode",["普通供包","双十一爆单","已恢复普通供包"][frame.burst]);
    renderQueueStatus(frame.stats,config.inputRate*(frame.burst===1?D.arrivals.double11:1),queueOpen);
    renderDiagnosticsStrip(frame);
    renderPortBadgesOverlay(frame);
    renderBottlenecksOverlay(frame);
    renderConflictLinksOverlay(selectedPose,poses,info);
    heat.seek(frame.time);
    drawHeatmap();
    const history=info?.id===selectedId?info.history.filter(row=>row.time<=frame.time):[];
    renderDetail(fleet[fleetIndex.get(selectedId)],selectedPose,history,shownTime);
    if(worldLogOpen)renderLogs($("worldLog"),(info?.logs??[]).filter(row=>row.time<=frame.time)??[]);
    if(orderTrackerDetails?.open)renderOrderTracker(frame);
    updateTimelineControls();
  }
}
function renderQueueStatus(stats,arrivalRate,updateDetails=true){
  if(shownArrivalRate!==arrivalRate){
    shownArrivalRate=arrivalRate;
    text("portFacts","供包 "+arrivalRate+" 件/分 · 名义卸货上限 "+outletCapacity+" 件/分");
    const excess=arrivalRate-outletCapacity;
    text("capacityStatus",excess>0?" · 供包均值高出名义上限 "+excess+" 件/分":"");
    inletTitles.forEach((title,index)=>{
      if(title&&D.inputs[index])title.textContent=D.inputs[index].id+" · 供包 "+D.inletRate(index,arrivalRate).toFixed(2)+" 件/分";
    });
  }
  if(!updateDetails)return;
  text("queueBreakdown",stats?formatQueueBreakdown(stats):"");
  text("handoffBreakdown",stats?formatHandoffBreakdown(stats):"");
}
function refreshControls(){
  $("play").disabled=!ready||stepUntil!==null;
  $("play").textContent=playing?"暂停":config&&displayTime>=config.durationS?"再运行":"开始";
  $("step").disabled=!ready||playing||stepUntil!==null||displayTime>=config.durationS;
}
function stopLoop(){
  if(rafId!==null){cancelAnimationFrame(rafId);rafId=null}
}
function startLoop(){
  if(rafId===null&&playing&&ready&&scrubIndex===null&&(!config||displayTime<config.durationS)){
    rafId=requestAnimationFrame(runFrame);
  }
}
function setPlaying(value){
  playing=Boolean(value);lastFrame=null;
  if(playing&&scrubIndex!==null){
    scrubIndex=null;
    updateTimelineControls();
  }
  refreshControls();
  if(playing)startLoop();else stopLoop();
}
function bufferEnd(){return timeline.at(-1)?.time??0}
function finishStep(){
  if(stepUntil!==null&&bufferEnd()>=stepUntil){
    displayTime=stepUntil;stepUntil=null;lastPanel=-Infinity;
    refreshControls();render();
  }
}
function requestFrames(){
  if(!ready||requested)return;
  const rate=Number($("scale").value), end=bufferEnd();
  const desired=stepUntil??(playing&&end-displayTime<rate*.60?displayTime+rate*1.10:null);
  if(desired===null||end>=config.durationS||desired<=end)return;
  requested=true;
  worker.postMessage({type:"advance",until:Math.min(desired,config.durationS),selected:selectedId});
}
function showError(message){
  ready=false;stepUntil=null;setPlaying(false);
  text("engineStatus","仿真后台未能运行 · "+message);
}
function rememberFrame(frame){
  if(frame.time<=lastRecordedTime)return;
  lastRecordedTime=frame.time;
  heat.record(frame);
  // Heat owns a compact copy from here on.
  delete frame.heatStep;
  const prev=ringBuffer.latest();
  const final=frame.time>=config.durationS-1e-6;
  if(!prev||frame.time-prev.time>=historyPeriodS-1e-6||final)ringBuffer.push(frame);
  const prevTs=liveTimeSeries.at(-1);
  if(!prevTs||frame.time-prevTs.t>=2-1e-6||final){
    liveTimeSeries.push({t:frame.time,delivered:frame.stats?.delivered??0,backlog:frame.stats?.backlog??0,moving:frame.stats?.moving??0});
  }
}
let lastRecordedTime=-Infinity;
async function reset(id,autoplay=false){
  const ticket=++generation;
  worker?.terminate();
  worker=null;
  const scene=scenarios.find(s=>s.id===id)||scenarios[0];
  const isDefaultMap=activeMapId===(globalThis.WarehouseMapPacks?.defaultId??"warehouse-l60x38")&&!activeCustomPack;
  const effectiveCommitWindow=selectedCoordination==="baseline"&&selectedWindow&&isDefaultMap?Number(selectedWindow):null;
  config={
    ...scene,
    budgetMode:effectiveCommitWindow!==null?"legacy-unbudgeted":selectedBudgetMode,
    durationS:scene.id==="normal"?1800:scene.durationS,
    ...revisedConfig(selectedCoordination,effectiveCommitWindow?String(effectiveCommitWindow):"",scene),
    mapId:activeMapId,
    ...(activeCustomPack?{mapPack:activeCustomPack}:{}),
    ...(customOrderRecords?{orderRecords:customOrderRecords}:{}),
    inputRate:Number($("inputRate").value),
    nearbyDispatch:$("handoffMode").value==="nearby",
    spatialVariant:selectedSpatial,
    coordinationVariant:selectedCoordination,
    coordinationLocalGuidance:enabledLllg,
    coordinationTraffic:enabledLtm,
    coordinationBatchPriority:selectedCoordination==="combined"&&enabledBatchPriority,
    coordinationOnlineDispatch:selectedCoordination==="combined"&&query.get("onlineDispatch")==="1",
    coordinationRelay:selectedCoordination==="combined"&&query.get("relay")==="1",
    coordinationJointParkingRepair:selectedCoordination==="combined"&&jointTree&&commitTreeAnchors&&query.get("parkingRepair")==="1",
    coordinationJointTree:selectedCoordination==="combined"&&jointTree,
    coordinationCommitAnchors:selectedCoordination==="combined"&&jointTree&&commitTreeAnchors,
    coordinationCertifiedHomes:selectedCoordination==="combined"&&certifiedHomes,
    prefixHorizonS:selectedCoordination==="combined"?Number(selectedWindow||30):null,
    commitWindowS:effectiveCommitWindow,
    frameDeltas:true
  };
  $("bayLayer").style.display=config.nearbyDispatch?"":"none";
  stopLoop();
  ready=false;requested=false;stepUntil=null;displayTime=0;timeline=[];lastPanel=-Infinity;
  ringBuffer=createRingBuffer(Math.ceil(config.durationS/historyPeriodS)+3);
  liveTimeSeries=[];scrubIndex=null;selectedOrderId=null;
  lastRecordedTime=-Infinity;heat=createHeatTimeline();decodeFrame=createFrameDecoder();
  parcelLabels.clear();
  routeKey="reset";$("route").replaceChildren();$("hook").setAttribute("visibility","hidden");
  $("portOverlay")?.replaceChildren();$("bottleneckOverlay")?.replaceChildren();$("conflictOverlay")?.replaceChildren();
  $("scenario").value=config.id;
  $("robot").value=selectedId;
  text("scenarioDescription",scene.id==="normal"?config.description+" 可运行 30 仿真分钟。":config.description);
  text("currentMode","普通供包");
  renderQueueStatus(null,config.inputRate);
  text("clock","00:00.0");
  for(const statId of ["moving","released","delivered","backlog","pending","activeRobots","servedRobots"])text(statId,0);
  text("diagLatency","— / —");
  text("diagSla","0 件 · 迟到 0 (0.0)");
  text("diagCoord",config.coordinationVariant==="combined"?"0/0 (0.0%) · 拼接 0":"直连模式 · ETA观测 0");
  text("diagOpt","15A 0/0 · 绕行 0 · 拼单 0");
  updateTimelineControls();
  text("engineStatus","正在初始化后台仿真");
  if(autoplay&&config.playback)$("scale").value=String(config.playback);
  setPlaying(autoplay);
  try{
    if(config.commitWindowS!==null)await loadLegacyWarehouse();
    if(ticket!==generation)return;
    const next=createWarehouseWorker(config.commitWindowS!==null);
    worker=next;
    next.onmessage=event=>{
      if(next!==worker)return;
      const data=event.data;
      if(data.type==="error"){showError(data.message);return}
      if(data.type==="ready"){
        const expectedRevised=revisedOptions.filter(([, , , key])=>Boolean(config[key])).map(([, , , key])=>key);
        if(!checkStartupRevisedGuard(data,config,revisedOptions)){
          next.terminate();
          showError("后台配置与当前选择不一致");
          return;
        }
        for(const {id:parcelId,classId,dimensionsM,weightKg,volumeM3} of data.parcels){
          const {length,width,height}=dimensionsM;
          const dimensions=[length,width,height].map(m=>Math.round(m*100)).join(" × ");
          parcelLabels.set(parcelId,parcelId+" · "+parcelClassNames.get(classId)+" · "+dimensions+
            " cm · "+weightKg.toFixed(2)+" kg · "+(volumeM3*1000).toFixed(3)+" L");
        }
        ready=true;
        refreshControls();
        if(playing)startLoop();
        const mode=data.coordinationVariant==="combined"?
          "整仓组合 · "+data.prefixHorizonS+" 仿真秒 · LLLG "+(data.coordinationLocalGuidance?"开启":"关闭")+
            " · LTM "+(data.coordinationTraffic?"开启":"关闭")+(data.coordinationBatchPriority?" · 限时合单":"")+(data.coordinationJointTree?" · 联合树续搜":"")+(data.coordinationCertifiedHomes?" · 原车位扩充":""):
          data.commitWindowS===null?"新版整仓 · 场景设定":"旧版滚动联调 · "+data.commitWindowS+" 仿真秒";
        const enabledRevised=revisedOptions.filter(([optId, , , key])=>optId!=="old5Pen"&&expectedRevised.includes(key)).map(([,lbl])=>lbl.split(" ")[0]);
        text("engineStatus","· "+spatialVariants.get(data.spatialVariant)+" 已生效 · "+mode+
          " · "+(data.budgetMode==="logical"?"逻辑时钟":data.budgetMode==="wall"?"真实时钟（演示）":"旧版无预算钟")+
          (expectedRevised.includes("old5SecondPenQuote")?" · 旧 5 已启用":"")+
          (enabledRevised.length?" · 高级实验 "+enabledRevised.join("、")+" 已开启":"")+
          (customOrderRecords?" · 自定义订单 "+customOrderRecords.length+" 条":""));
      }
      if(data.type==="frames")requested=false;
      if(data.frames){
        try{for(const packet of data.frames)timeline.push(decodeFrame(packet))}
        catch(error){next.terminate();showError(error.message);return}
      }
      const tail=timeline.at(-1);
      // A full-frame producer can attach legacy details to the end of a
      // batch. A separate reply must explicitly match its frame timestamp.
      if(tail&&data.info?.id===selectedId&&(data.info.time===tail.time||
        (data.info.time===undefined&&data.frames?.length))){
        tail.inspection={...data.info,time:tail.time};
      }
      finishStep();requestFrames();
      if(!playing||data.type==="ready"){lastPanel=-Infinity;render()}
    };
    next.onerror=event=>{if(next===worker)showError(event.message||"请通过 Chrome 或 Edge 启动")};
    next.postMessage({type:"init",config,selected:selectedId});
  }catch(error){if(ticket===generation)showError(error.message)}
}
function runFrame(now){
  rafId=null;
  if(!playing||!ready||scrubIndex!==null)return;
  if(timeline.length){
    const delta=lastFrame===null?0:Math.min(.1,(now-lastFrame)/1000);
    displayTime=Math.min(bufferEnd(),displayTime+delta*Number($("scale").value));
    lastFrame=now;
    if(displayTime>=config.durationS)setPlaying(false);
    requestFrames();render(now);
  }
  if(playing&&ready&&scrubIndex===null&&(!config||displayTime<config.durationS)){
    rafId=requestAnimationFrame(runFrame);
  }
}

// ===== Map Pack Switcher & Import Handlers =====
function populateMapPackSelector(){
  const sel=$("selectMapPack");
  if(!sel)return;
  const registry=globalThis.WarehouseMapPacks;
  const ids=registry?.list?.()??[activeMapId];
  sel.replaceChildren();
  const preferredOrder=["warehouse-l60x38","warehouse-compact"];
  const ordered=[...preferredOrder.filter(id=>ids.includes(id)),...ids.filter(id=>!preferredOrder.includes(id))];
  for(const id of ordered){
    const pack=registry?.get?.(id);
    const labelText=id==="warehouse-l60x38"?"标准 L 型仓 60×38m (50车)":
      id==="warehouse-compact"?"紧凑演示仓 36×24m (18车)":(pack?.name||id);
    sel.add(new Option(labelText,id));
  }
  for(const [id,pack] of customMapPacks){
    sel.add(new Option("自定义 · "+(pack.name||id),id));
  }
  sel.value=activeMapId;
}
function switchActiveMap(packOrId,isCustom=false){
  const registry=globalThis.WarehouseMapPacks;
  const pack=typeof packOrId==="object"?packOrId:(customMapPacks.get(packOrId)??registry?.get?.(packOrId));
  if(!pack){
    setImportStatus("未找到地图包："+String(packOrId),true);
    return false;
  }
  if(typeof D.validateMapPack==="function"){
    const check=D.validateMapPack(pack);
    if(!check.valid){
      setImportStatus("地图校验失败："+check.errors.slice(0,3).join("；"),true);
      return false;
    }
  }
  D=WarehouseData.loadMap(pack);
  activeMapId=D.mapId;
  activeCustomPack=isCustom?pack:(customMapPacks.has(activeMapId)?customMapPacks.get(activeMapId):null);
  if(customOrderRecords){
    const inputSet=new Set(D.inputs.map(p=>p.id));
    const outputSet=new Set(D.outputs.map(p=>p.id));
    const compatible=customOrderRecords.every(o=>inputSet.has(o.pickupPortId)&&outputSet.has(o.deliveryPortId));
    if(!compatible){
      customOrderRecords=null;
      if($("clearOrdersCsv"))$("clearOrdersCsv").hidden=true;
      setImportStatus("已切换地图「"+D.mapName+"」，原自定义订单端口不兼容已自动清除。");
    }
  }
  rebuildMapScene();
  populateMapPackSelector();
  reset(config?.id??scenarios[0]?.id??"normal",false);
  return true;
}

// ===== Algorithm Dialog & Event Bindings =====
for(const s of scenarios)$("scenario").add(new Option(s.id==="normal"?"持续供包":"双十一 · 定时爆单",s.id));
for(const [variant,lbl] of spatialVariants)$("selectSpatial").add(new Option(lbl,variant));
for(const [value,lbl] of coordinationModes)$("selectCoordination").add(new Option(lbl,value));
const query=new URLSearchParams(location.search);
const certifiedHomes=query.get("certifiedHomes")==="1";
const jointTree=query.get("jointTree")==="1";
const commitTreeAnchors=query.get("commitTreeAnchors")==="1";
const requestedSpatial=query.get("spatial"), requestedWindow=query.get("commit");
let selectedBudgetMode=query.get("budgetMode")==="wall"?"wall":"logical";
let selectedSpatial=spatialVariants.has(requestedSpatial)?requestedSpatial:"dstar_lite";
let selectedCoordination=query.get("coordination")==="combined"?"combined":"baseline";
let selectedWindow=(selectedCoordination==="combined"?combinedCommitWindows:shortCommitWindows).includes(requestedWindow)?
  requestedWindow:selectedCoordination==="combined"?"30":"";
let enabledLllg=query.get("lllg")!=="0";
const initialPrefs=loadLtmPreference(localStorage,query);
let savedCandidates=initialPrefs.stored;
let enabledLtm=initialPrefs.enabled;
let enabledBatchPriority=initialPrefs.batchPriority;
const revisedSelected=new Set(query.get("old5")==="0"?[]:["old5Pen"]);
const revisedValues={
  rev2:{finalOutLimitS:300,minSlackS:15,budgetMs:200},
  rev11:{enabled:true,finalOutLimitS:300,maxSlackDeltaS:60,minSlackS:15}
};
function revisedApplicable(scope,mode,win,scene){
  if(scope==="normal8")return mode==="baseline"&&!win&&scene?.id==="normal"&&!scene?.burst&&Number($("inputRate").value)===8&&$("handoffMode").value==="nearby";
  return scope==="joint"?mode==="combined":
    mode==="baseline"&&!win&&(scope!=="burst"||Boolean(scene?.burst));
}
function revisedConfig(mode,win,scene){
  return Object.fromEntries(revisedOptions.flatMap(([optId, ,scope,key])=>
    optId==="old5Pen"?[[key,revisedSelected.has(optId)&&revisedApplicable(scope,mode,win,scene)]]:
    revisedSelected.has(optId)&&revisedApplicable(scope,mode,win,scene)?[[key,revisedValues[optId]??true]]:[]));
}
function updateRevisedFields(){
  const mode=$("selectCoordination").value, win=$("selectCommit").value, scene=scenarios.find(s=>s.id===config?.id);
  for(const [optId,,scope] of revisedOptions){
    const applicable=revisedApplicable(scope,mode,win,scene);
    $(optId).disabled=!applicable;
    $(optId+"Label").hidden=!applicable;
  }
  $("revisionNotice").textContent=mode==="combined"?"仅适用于原有联合；不自动切入。原试验 3、6 已撤出演示入口。":
    mode!=="baseline"||win?"旧版联调和独立模块不支持这些开关。":
    scene?.burst?"直连整仓；第 11 条只在爆单结束后且满足安全条件时生效。":
    "第 1 条仅可在日常、就近交接、8 件/分的直连整仓启用。";
}
for(const [optId,lbl] of revisedOptions){
  const row=document.createElement("label");
  row.id=optId+"Label";row.className="algorithm-field";
  const span=document.createElement("span"), input=document.createElement("input");
  input.type="checkbox";input.id=optId;
  span.append(input," "+lbl);row.append(span);$("revisionOptions").append(row);
}
$("selectCommit").addEventListener("change",updateRevisedFields);

function renderAutomaticAlgorithms(){
  const mode=$("selectCoordination").value,legacy=mode==="baseline"&&$("selectLegacy").checked;
  const scene=scenarios.find(s=>s.id===(config?.id??$("scenario").value));
  const list=$("automaticAlgorithmList");
  const lines=[];
  let note;
  if(legacy){
    note="旧版滚动联调仅作历史对照，不加载当前版本的自动增强。";
  }else if(mode==="combined"){
    note="按联合模式自动配置；仅在各自条件满足时才会尝试。";
    const late04=scene?.lateRecovery04!==false;
    lines.push(
      "04 第二条 · 后段追回："+(late04?"仅在候选仍有效且有预算时尝试":"此场景关闭"),
      "ETA 2B V3 · 已派未装换车："+(late04&&scene?.eta2b!==false?"仅对有合格备车的候选尝试":"此场景关闭"),
      "15A · 延后查桩："+(scene?.energyDefer15A!==false?"仅在路线安全复核通过且电量足够时延后":"此场景关闭"),
      "未来停位 · 障碍处置："+(scene?.coordinationFutureParkingRecovery!==false?"正常方案未能提交且符合条件时尝试":"此场景关闭"));
  }else{
    const enabled=$("old5Pen").checked;
    note="按直连模式自动配置；不加载联合调度专用增强。";
    lines.push("旧 5 第二笔 · 复用完整报价："+(enabled?"已启用，仅在对应报价可用时尝试":"当前关闭，可在高级实验中检查"));
  }
  $("automaticAlgorithmNote").textContent=note;
  list.replaceChildren(...lines.map(line=>{
    const item=document.createElement("li");item.textContent=line;return item;
  }));
}
const algorithmDialog=$("algorithmOptions");
function updateCoordinationOptions(){
  const combined=$("selectCoordination").value==="combined";
  const legacy=!combined&&$("selectLegacy").checked;
  $("jointComposition").hidden=!combined;
  $("legacyField").hidden=combined;
  $("selectBudgetMode").disabled=legacy;
  $("windowField").hidden=!combined&&!legacy;
  $("enableLllgField").hidden=!combined;
  $("enableBatchPriorityField").hidden=!combined;
  $("enableLtmField").hidden=!combined;
  $("enableBatchPriority").checked=enabledBatchPriority;
  $("enableLtm").disabled=!combined;
  $("enableLtm").checked=enabledLtm;
  $("enableLllg").checked=enabledLllg;
  text("coordinationHelp",combined?"只用联合模式，不会自动从直连切换。":legacy?"当前选择旧版对照。":"使用新版直连和场景默认设置。");
  text("ltmHelp","仅联合调度生效：根据近期实际通行记录对候选路线排序，不替代预约检查。");
  text("windowTitle",combined?"联合每次最多提交多少秒的路线":"旧版滚动窗口");
  text("commitHelp",combined?"单位为仿真秒。":"仅用于旧版对照。");
  const commit=$("selectCommit"), prior=commit.value;
  commit.replaceChildren();
  const choices=combined?combinedCommitWindows:legacy?shortCommitWindows:[];
  if(!choices.length)commit.add(new Option("场景设定（新版整仓）",""));
  else for(const seconds of choices)commit.add(new Option(seconds+" 秒",seconds));
  commit.value=choices.includes(prior)?prior:choices.includes(selectedWindow)?selectedWindow:combined?"30":legacy?"20":"";
  updateRevisedFields();
  renderAutomaticAlgorithms();
}
$("selectLegacy").addEventListener("change",updateCoordinationOptions);
$("selectCoordination").addEventListener("change",updateCoordinationOptions);
$("old5Pen").addEventListener("change",renderAutomaticAlgorithms);
$("openAlgorithmOptions").addEventListener("click",()=>{
  $("selectBudgetMode").value=selectedBudgetMode;
  $("selectSpatial").value=selectedSpatial;
  $("selectCoordination").value=selectedCoordination;
  $("selectLegacy").checked=selectedCoordination==="baseline"&&Boolean(selectedWindow);
  for(const [optId] of revisedOptions)$(optId).checked=revisedSelected.has(optId);
  $("advancedCoordination").open=false;
  updateCoordinationOptions();
  $("selectCommit").value=selectedWindow;
  updateRevisedFields();
  algorithmDialog.showModal();
});
$("cancelAlgorithmOptions").addEventListener("click",()=>algorithmDialog.close());
$("algorithmForm").addEventListener("submit",event=>{
  event.preventDefault();
  const nextCoordination=$("selectCoordination").value==="combined"?"combined":"baseline";
  const nextLllg=nextCoordination==="combined"?$("enableLllg").checked:enabledLllg;
  const nextLtm=nextCoordination==="combined"?$("enableLtm").checked:enabledLtm;
  const nextBatchPriority=nextCoordination==="combined"?$("enableBatchPriority").checked:enabledBatchPriority;
  savedCandidates=saveLtmPreference(localStorage,{
    mode:nextCoordination,
    enabled:nextLtm,
    batchPriority:nextBatchPriority,
    stored:savedCandidates
  });
  const nextBudgetMode=$("selectBudgetMode").value==="wall"?"wall":"logical";
  const nextSpatial=$("selectSpatial").value, nextWindow=$("selectCommit").value;
  const beforeRevised=JSON.stringify(revisedConfig(selectedCoordination,selectedWindow,config));
  for(const [optId] of revisedOptions){
    if($(optId).disabled)continue;
    if($(optId).checked)revisedSelected.add(optId);
    else revisedSelected.delete(optId);
  }
  const revisedChanged=beforeRevised!==JSON.stringify(revisedConfig(nextCoordination,nextWindow,config));
  const changed=revisedChanged||nextBudgetMode!==selectedBudgetMode||nextSpatial!==selectedSpatial||nextWindow!==selectedWindow||nextCoordination!==selectedCoordination||
    nextLllg!==enabledLllg||nextLtm!==enabledLtm||nextBatchPriority!==enabledBatchPriority;
  selectedBudgetMode=nextBudgetMode;
  selectedSpatial=nextSpatial;
  selectedWindow=nextWindow;
  selectedCoordination=nextCoordination;
  enabledLllg=nextLllg;
  enabledLtm=nextLtm;
  enabledBatchPriority=nextBatchPriority;
  algorithmDialog.close();
  if(changed)reset(config.id,playing);
});

$("scenario").addEventListener("change",()=>reset($("scenario").value));
$("inputRate").addEventListener("change",()=>reset(config.id,playing));
$("handoffMode").addEventListener("change",()=>reset(config.id,playing));
$("play").addEventListener("click",()=>{
  if(displayTime>=config.durationS){reset(config.id,true);return}
  setPlaying(!playing);requestFrames();
});
$("restart").addEventListener("click",()=>reset(config.id,playing));
$("step").addEventListener("click",()=>{
  if(playing||!ready||stepUntil!==null)return;
  if(scrubIndex!==null)exitScrub();
  stepUntil=Math.min(config.durationS,displayTime+1);
  refreshControls();finishStep();requestFrames();
});
$("scale").addEventListener("change",requestFrames);
$("robot").addEventListener("change",()=>select($("robot").value));
$("showLabels").addEventListener("change",()=>render());
$("showRoute").addEventListener("change",()=>render());

// Map Pack & File Imports
$("selectMapPack")?.addEventListener("change",()=>{
  const nextId=$("selectMapPack").value;
  if(nextId!==activeMapId){
    setImportStatus("已切换地图包："+nextId);
    switchActiveMap(nextId,customMapPacks.has(nextId));
  }
});
$("importMapJson")?.addEventListener("change",async e=>{
  const input=/** @type {HTMLInputElement} */(e.target), file=input.files?.[0];
  if(!file)return;
  try{
    const rawText=await file.text();
    const pack=JSON.parse(rawText);
    const check=WarehouseData.validateMapPack(pack);
    if(!check.valid){
      setImportStatus("地图 JSON 校验失败："+check.errors.slice(0,3).join("；"),true);
      return;
    }
    customMapPacks.set(pack.id,pack);
    if(switchActiveMap(pack,true)){
      setImportStatus("已导入自定义地图「"+pack.name+"」("+pack.fleet.length+" 车)");
    }
  }catch(err){
    setImportStatus("读取地图 JSON 失败："+err.message,true);
  }finally{
    input.value="";
  }
});
$("importOrdersCsv")?.addEventListener("change",async e=>{
  const input=/** @type {HTMLInputElement} */(e.target), file=input.files?.[0];
  if(!file)return;
  try{
    const rawText=await file.text();
    const parsed=parseOrdersCsvText(rawText,D);
    if(!parsed.valid){
      setImportStatus("订单 CSV 校验失败："+parsed.errors.slice(0,3).join("；"),true);
      return;
    }
    customOrderRecords=parsed.orders;
    if($("clearOrdersCsv"))$("clearOrdersCsv").hidden=false;
    setImportStatus("已导入 "+parsed.orders.length+" 条自定义订单（"+file.name+"）");
    reset(config.id,false);
  }catch(err){
    setImportStatus("读取订单 CSV 失败："+err.message,true);
  }finally{
    input.value="";
  }
});
$("clearOrdersCsv")?.addEventListener("click",()=>{
  customOrderRecords=null;
  if($("clearOrdersCsv"))$("clearOrdersCsv").hidden=true;
  setImportStatus("已清除自定义订单，恢复场景默认订单流。");
  reset(config.id,false);
});

// Overlays & Pan/Zoom
for(const ovId of ["overlayPortBadges","overlayBottlenecks","overlayBattery","overlayHeatmap","overlayConflictLinks"]){
  $(ovId)?.addEventListener("change",()=>{lastPanel=-Infinity;render()});
}
$("zoomIn")?.addEventListener("click",()=>zoomAround(zoomFactor*1.25));
$("zoomOut")?.addEventListener("click",()=>zoomAround(zoomFactor/1.25));
$("zoomReset")?.addEventListener("click",()=>resetViewport(true));
const mapViewport=$("mapViewport");
if(mapViewport){
  mapViewport.addEventListener("wheel",e=>{
    e.preventDefault();
    const rect=mapViewport.getBoundingClientRect?.();
    const rx=rect?.width?(e.clientX-rect.left)/rect.width:0.5;
    const ry=rect?.height?(e.clientY-rect.top)/rect.height:0.5;
    zoomAround(zoomFactor*(e.deltaY<0?1.18:1/1.18),rx,ry);
  },{passive:false});
  let dragState=null;
  mapViewport.addEventListener("pointerdown",e=>{
    if(e.button!==0||zoomFactor<=1.001)return;
    dragState={x:e.clientX,y:e.clientY,vx:viewBox.x,vy:viewBox.y,moved:false};
  });
  mapViewport.addEventListener("pointermove",e=>{
    if(!dragState)return;
    const dx=e.clientX-dragState.x, dy=e.clientY-dragState.y;
    if(!dragState.moved&&Math.hypot(dx,dy)<4)return;
    dragState.moved=true;
    mapViewport.classList.toggle("dragging",true);
    const rect=mapViewport.getBoundingClientRect?.();
    const w=Math.max(1,rect?.width||640), h=Math.max(1,rect?.height||400);
    viewBox.x=dragState.vx-(dx/w)*viewBox.w;
    viewBox.y=dragState.vy-(dy/h)*viewBox.h;
    clampViewBox();
    applyViewBox();
  });
  const endDrag=()=>{
    dragState=null;
    mapViewport.classList.toggle("dragging",false);
  };
  mapViewport.addEventListener("pointerup",endDrag);
  mapViewport.addEventListener("pointercancel",endDrag);
}

// Ring-Buffer Timeline Scrubber & Event Jumps
$("timelineScrub")?.addEventListener("input",()=>enterScrub(Number($("timelineScrub").value)));
$("timelinePrev")?.addEventListener("click",()=>{
  const cur=scrubIndex===null?ringBuffer.length-1:scrubIndex;
  enterScrub(cur-1);
});
$("timelineNext")?.addEventListener("click",()=>{
  const cur=scrubIndex===null?ringBuffer.length-1:scrubIndex;
  if(cur+1>=ringBuffer.length-1)exitScrub();
  else enterScrub(cur+1);
});
$("timelineLive")?.addEventListener("click",exitScrub);
for(const [btnId,kind,labelName] of [
  ["jumpBurst","burst","爆单阶段"],
  ["jumpLate90","late90","首个 90s 超时"],
  ["jumpLate300","late300","首个 300s 迟到"],
  ["jumpBypass","bypass","首次拥堵绕行"]
]){
  $(btnId)?.addEventListener("click",()=>{
    const hit=findJumpTimestamp(ringBuffer,kind,{burstFromS:config?.burst?.from});
    if(hit.found){
      enterScrub(hit.index);
      setImportStatus("已跳转到"+labelName+"（"+clock(hit.time)+"）");
    }else{
      setImportStatus("当前已录制片段中尚未发生「"+labelName+"」");
    }
  });
}

// Order Tracker filters
$("orderFilter")?.addEventListener("change",()=>{lastPanel=-Infinity;render()});
$("orderSearch")?.addEventListener("input",()=>{lastPanel=-Infinity;render()});

// Export JSON / CSV + A/B Comparison
$("exportReportJson")?.addEventListener("click",()=>{
  const report=buildCurrentReport();
  const stamp=Math.round(report.timeS);
  triggerDownload("copatrol-report-"+report.mapId+"-"+report.scenario+"-"+stamp+"s.json",
    JSON.stringify(report,null,2),"application/json;charset=utf-8");
  setImportStatus("已导出 JSON 诊断报告（"+report.orders.length+" 单）");
});
$("exportReportCsv")?.addEventListener("click",()=>{
  const report=buildCurrentReport();
  const cols=["budget_mode","order_id","pickup_port","delivery_port","release_s","first_pickup_start_s","first_load_complete_s","delivered_at_s","latency_s","status","carrier"];
  const lines=[cols.join(",")];
  for(const o of report.orders){
    const lat=o.deliveredAtS!=null?(o.deliveredAtS-o.releaseAtS).toFixed(2):"";
    const row=[
      report.config.budgetMode,o.id,o.pickupPortId,o.deliveryPortId,o.releaseAtS,
      o.firstPickupStartS??"",o.firstLoadCompleteS??"",o.deliveredAtS??"",
      lat,o.status,o.carrier??""
    ];
    lines.push(row.map(v=>/[",\r\n]/.test(String(v))?'"'+String(v).replace(/"/g,'""')+'"':String(v)).join(","));
  }
  triggerDownload("copatrol-orders-"+report.mapId+"-"+report.scenario+"-"+Math.round(report.timeS)+"s.csv",
    "\uFEFF"+lines.join("\n")+"\n","text/csv;charset=utf-8");
  setImportStatus("已导出订单明细 CSV（"+report.orders.length+" 单）");
});
$("pinBaselineA")?.addEventListener("click",()=>{
  pinnedReportA=buildCurrentReport();
  compareReportA=pinnedReportA;
  text("pinStatus","基线 A 已固定："+pinnedReportA.label);
  if(abCompareDetails?.open)renderAbComparison();
});
$("compareCurrentB")?.addEventListener("click",()=>{
  if(!compareReportA&&pinnedReportA)compareReportA=pinnedReportA;
  compareReportB=buildCurrentReport();
  if(abCompareDetails)abCompareDetails.open=true;
  renderAbComparison();
});
function bindAbLoader(inputId,slot){
  $(inputId)?.addEventListener("change",async e=>{
    const input=/** @type {HTMLInputElement} */(e.target), file=input.files?.[0];
    if(!file)return;
    try{
      const parsed=JSON.parse((await file.text()).replace(/^\uFEFF/,""));
      if(slot==="A")compareReportA=parsed;
      else compareReportB=parsed;
      if(abCompareDetails)abCompareDetails.open=true;
      renderAbComparison();
    }catch(err){
      text("abStatus","加载方案 "+slot+" 失败："+err.message);
    }finally{
      input.value="";
    }
  });
}
bindAbLoader("loadReportA","A");
bindAbLoader("loadReportB","B");

// Collapsed <details> toggle listeners (immediate redraw on open, 0 new RAF while paused)
for(const panel of [queueDetails,worldLogDetails,fleetDetails,orderTrackerDetails]){
  panel?.addEventListener("toggle",()=>{
    if(panel.open){lastPanel=-Infinity;render()}
  });
}
abCompareDetails?.addEventListener("toggle",()=>{
  if(abCompareDetails.open)renderAbComparison();
});

// Boot sequence
syncMapReferences();
drawGround();drawStagingBays();drawLegend();buildMarkers();
populateInputRates();
populateMapPackSelector();
updateMapHeaderFacts();
const fromShortcut=location.hash.slice(1);
reset(fromShortcut,scenarios.some(s=>s.id===fromShortcut));
globalThis.__copatrolDebug={isLoopRunning:()=>rafId!==null,isPlaying:()=>playing,isReady:()=>ready};
globalThis.CoPatrolView={get time(){return scrubIndex===null?displayTime:getCurrentFrameForExport()?.time??0},get ready(){return ready},get playing(){return playing},
  get loopRunning(){return rafId!==null},get bufferedThrough(){return bufferEnd()},
  get mapId(){return activeMapId},
  get budgetMode(){return ready?config.budgetMode:null},
  get spatialVariant(){return ready?config.spatialVariant:null},
  get coordinationVariant(){return ready?config.coordinationVariant:null},
  get commitWindowS(){return ready?config.commitWindowS:null},get stats(){return getCurrentFrameForExport()?.stats},
  reset,select,render,switchActiveMap};
})();
