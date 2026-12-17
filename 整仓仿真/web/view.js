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
const CoPatrolViewHelpers={
  LTM_STORAGE_KEY,
  revisedOptions,
  formatQueueBreakdown,
  formatHandoffBreakdown,
  renderQueueStatus:renderQueueStatusHelper,
  checkStartupRevisedGuard,
  loadLtmPreference,
  saveLtmPreference
};
globalThis.CoPatrolViewHelpers=CoPatrolViewHelpers;
if(typeof module!=="undefined"&&module.exports)module.exports=CoPatrolViewHelpers;
if(typeof document==="undefined"||typeof WarehouseData==="undefined")return;

const D=WarehouseData, {LABELS}=WarehouseSimulation;
const $=id=>document.getElementById(id);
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
const fleet=[...D.fleet,...D.towHomes];
const fleetIndex=new Map(fleet.map((v,i)=>[v.id,i]));
const parcelClassNames=new Map(D.parcelClasses.map(({id,name})=>[id,name]));
const parcelLabels=new Map();
const outletCapacity=D.outputRates.reduce((sum,rate)=>sum+rate,0);
const inletTitles=[];
let shownArrivalRate=null;
let worker=null, config=null, playing=false, ready=false, requested=false, selectedId="R01", rafId=null;
let timeline=[], displayTime=0, lastFrame=null, lastPanel=-Infinity, stepUntil=null, routeKey="", info=null;
const markers=new Map(), rows=new Map();
const queueDetails=$("queueBreakdown")?.closest("details")??null;
const worldLogDetails=$("worldLog")?.closest("details")??null;
const fleetDetails=$("robotTable")?.closest("details")??null;
function svg(tag,parent,attributes,text){
  const node=document.createElementNS(svgNS,tag);
  for(const [key,value] of Object.entries(attributes))node.setAttribute(key,value);
  if(text!==undefined)node.textContent=text;
  parent.append(node);return node;
}
function box(parent,r,attributes){
  return svg("rect",parent,{x:r.x,y:r.y,width:r.w,height:r.h,...attributes});
}
function label(parent,at,text,options={}){
  return svg("text",parent,{x:at[0],y:at[1],fill:"#25434f","font-size":.59,
    "font-weight":650,"text-anchor":"middle",...options},text);
}
function drawGround(){
  const g=$("ground");
  const outline=D.boundary.map(p=>p.join(",")).join(" ");
  svg("polygon",g,{points:outline,fill:"#fbfdfc",stroke:"#465f6e","stroke-width":.14});
  for(const z of D.zones)box(g,z,{fill:"#e2ece8",stroke:"#a7b9b4","stroke-width":.07,"stroke-dasharray":".27 .16"});
  for(const r of D.roads)box(g,r,{fill:r.level==="small"?"#f6dfa8":D.road[r.level],stroke:"#bdced4","stroke-width":.06});
  for(const t of D.terrains){
    box(g,t,{fill:"#f7daa6",opacity:.58});
    label(g,[t.x+t.w*.43,t.y+.9],t.uphillDirection?"东行上坡 →":"低速地面",{fill:"#775022"});
  }
  svg("polygon",g,{points:outline,fill:"url(#grid)","pointer-events":"none"});
  for(const s of D.shelves)box(g,s,{fill:"#839891",stroke:"#59766d","stroke-width":.075,rx:.09});
  for(const o of D.barriers)box(g,o,{fill:o.kind?"#987c54":"#665954",rx:.05});
  for(const z of D.zones)label(g,[z.x+.7,z.y<22?z.y-.26:34.94],z.id+" 区",{"font-size":.67});
  for(const n of D.narrowLanes){
    for(const [x,y] of Object.values(n.gates)){
      box(g,{x:x-.16,y:y-.16,w:.32,h:.32},{fill:"#b67529",stroke:"white","stroke-width":.06});
    }
  }
  label(g,[41.14,27.59],"S01",{fill:"#815110"});
  label(g,[44.3,29.36],"F-SVC",{fill:"#815110"});
  for(const [list,fill,stroke] of [[D.charges,"#d1eaf3","#2a7c98"],[D.repairs,"#ede1f4","#704f94"],
    [D.hubDocks,"#d0eade","#217868"]]){
    for(const d of list){
      box(g,d,{fill,stroke,"stroke-width":.10,rx:.07});
      svg("circle",g,{cx:d.port[0],cy:d.port[1],r:.13,fill:stroke});
      label(g,[d.x+d.w/2,d.y+(d.kind==="charge"?.82:d.h*.57)],d.label||d.id,{fill:stroke});
    }
  }
  for(const s of D.slots)box(g,s,{fill:"#b6d7c6",stroke:"#6f9d89","stroke-width":.06});
  label(g,[36.1,15.16],"H01 中转站",{fill:"#167064"});
  label(g,[51.7,23.76],"维修区",{fill:"#704f94"});
  for(const p of [...D.inputs,...D.outputs]){
    const [x,y]=p.at, incoming=p.id.startsWith("IN"), color=incoming?"#205e80":"#2d7757";
    const mark=svg("circle",g,{cx:x,cy:y,r:.23,fill:color,stroke:"white","stroke-width":.07,"data-port":p.id});
    const index=Number(p.id.slice(-2))-1;
    const title=svg("title",mark,{});
    if(incoming)inletTitles[index]=title;
    else title.textContent=p.id+" · 卸货 "+D.outputRates[index]+" 件/分";
    const offset={N:[0,1],E:[-1.05,.2],W:[1.08,.2],S:[0,-.57]}[p.edge];
    label(g,[x+offset[0],y+offset[1]],p.id,{fill:color});
  }
  for(const dock of D.towHomes)box(g,dock,{fill:"#e9e0f2",stroke:"#735584","stroke-width":.1,rx:.06});
}
function drawStagingBays(){
  const layer=$("bayLayer");
  for(const {id,at:[x,y]} of D.stagingBays){
    const bay=svg("g",layer,{"data-bay":id});
    box(bay,{x:x-.55,y:y-.55,w:1.10,h:1.10},{fill:"#edf7ea",stroke:"#629582","stroke-width":.085,"stroke-dasharray":".14 .085",rx:.09});
    label(bay,[x,y+.13],id,{"font-size":.36,fill:"#427466"});
    svg("title",bay,{},id+" · 送达后就近接单点");
  }
}
function buildMarkers(){
  const table=$("robotTable").tBodies[0];
  for(const v of fleet){
    const g=svg("g",$("markers"),{class:"vehicle","data-vehicle":v.id,tabindex:0,role:"button","aria-label":"查看 "+v.id});
    const {length,width}=D.nominal[v.type];
    const body=box(g,{x:-length/2,y:-width/2,w:length,h:width},{rx:.07,stroke:"#fff","stroke-width":.07});
    const nose=svg("path",g,{d:"M"+(length*.12)+" 0 H"+(length*.42),stroke:"#fff","stroke-width":.09});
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
    $("robot").add(new Option(v.id+" · "+(D.transportProfiles[v.type]?.name??D.towProfiles[v.type].name),v.id));
    markers.set(v.id,{g,body,nose,badge,title});
    rows.set(v.id,row);
  }
}
function drawLegend(){
  const key=[
    ["前往取件 / 上线检查",hues.pickupDrive],["运送 / 卸货",hues.deliveryDrive],["等待 / 待命",hues.idle],
    ["充电",hues.charging],["救援",hues.towing],["故障 / 维修",hues.fault]
  ];
  for(const [title,color] of key){
    const span=document.createElement("span"), chip=document.createElement("i");
    chip.className="swatch";chip.style.background=color;
    span.append(chip,title);$("legend").append(span);
  }
}
function select(id){
  selectedId=id;$("robot").value=id;lastPanel=-Infinity;
  if(ready)worker.postMessage({type:"inspect",selected:id});
  render();
}
function clock(seconds){
  const tenths=Math.floor(seconds*10+1e-6);
  const minutes=String(Math.floor(tenths/600)).padStart(2,"0");
  return minutes+":"+((tenths%600)/10).toFixed(1).padStart(4,"0");
}
function renderLogs(target,logs){
  target.replaceChildren();
  for(const record of logs.slice(0,9)){
    const row=document.createElement("li");
    row.textContent=clock(record.time)+" · "+record.event+(record.detail?" · "+record.detail:"");
    target.append(row);
  }
}
function setDetail(pairs){
  const detail=$("vehicleDetail");
  detail.replaceChildren();
  for(const [key,value] of pairs){
    const dt=document.createElement("dt"), dd=document.createElement("dd");
    dt.textContent=key;dd.textContent=value;detail.append(dt,dd);
  }
}

function renderDetail(v,pose,history){
  const type=D.transportProfiles[v.type];
  const bay=D.stagingBays.find(b=>Math.hypot(b.at[0]-pose.at[0],b.at[1]-pose.at[1])<.05);
  const task=pose.task||(pose.phase==="towed"?"前往 M01":pose.phase==="repair"?"M01":"—");
  const wait=pose.phase==="planned"&&pose.start!==null?Math.max(0,pose.start-displayTime):0;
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
  const string=String(value);
  if(node.getAttribute(key)!==string)node.setAttribute(key,string);
}
function text(id,value){
  const node=$(id), string=String(value);
  if(node.textContent!==string)node.textContent=string;
}
function interpolateFrame(a,b,fraction){
  if(a===b||fraction<=0)return a;
  const delta=(b.angle-a.angle+540)%360-180;
  return {...a,at:[a.at[0]+(b.at[0]-a.at[0])*fraction,a.at[1]+(b.at[1]-a.at[1])*fraction],angle:a.angle+delta*fraction};
}
function render(now=performance.now()){
  if(!timeline.length)return;
  while(timeline.length>1&&timeline[1].time<=displayTime)timeline.shift();
  const frame=timeline[0], next=timeline[1]||frame;
  const fraction=next===frame?0:(displayTime-frame.time)/(next.time-frame.time);
  const updatePanel=now-lastPanel>=180||!playing;
  const fleetOpen=updatePanel&&(!fleetDetails||fleetDetails.open);
  const queueOpen=updatePanel&&(!queueDetails||queueDetails.open);
  const worldLogOpen=updatePanel&&(!worldLogDetails||worldLogDetails.open);
  const poses=[];
  for(let i=0;i<fleet.length;i++){
    const v=fleet[i], pose=interpolateFrame(frame.cars[i],next.cars[i],fraction);
    const entry=markers.get(v.id), selected=v.id===selectedId;
    poses.push(pose);
    entry.g.classList.toggle("selected",selected);
    setAttribute(entry.g,"transform","translate("+pose.at.map(n=>n.toFixed(3)).join(" ")+")");
    const turn="rotate("+pose.angle.toFixed(2)+")";
    setAttribute(entry.body,"transform",turn);
    setAttribute(entry.nose,"transform",turn);
    setAttribute(entry.body,"fill",hues[pose.phase]||"#4d6570");
    const display=$("showLabels").checked||selected?"":"none";
    if(entry.badge.style.display!==display)entry.badge.style.display=display;
    if(!updatePanel)continue;
    const title=v.id+" · "+LABELS[pose.phase];
    if(entry.title.textContent!==title)entry.title.textContent=title;
    if(!fleetOpen)continue;
    const row=rows.get(v.id), type=D.transportProfiles[v.type];
    row.classList.toggle("active",selected);
    [v.type,LABELS[pose.phase],pose.speed.toFixed(2)+" m/s",type?pose.energy.toFixed(1)+"%":"—",
      pose.task||"—",pose.load+" 件",pose.delivered].forEach((value,i)=>{
      const cell=row.cells[i+1], string=String(value);
      if(cell.textContent!==string)cell.textContent=string;
    });
  }
  const hook=$("hook"), damaged=poses[fleetIndex.get(frame.faultId)];
  const attached=damaged?.phase==="towed";
  setAttribute(hook,"visibility",attached?"visible":"hidden");
  if(attached){
    const [x1,y1]=poses[fleetIndex.get("T-小")].at, [x2,y2]=damaged.at;
    for(const [key,value] of Object.entries({x1,y1,x2,y2}))setAttribute(hook,key,value);
  }
  const selectedPose=poses[fleetIndex.get(selectedId)];
  const plan=$("showRoute").checked&&info?.id===selectedId&&info.start===selectedPose.start?info.route:null;
  const key=plan?selectedId+":"+info.start:"";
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
    text("clock",clock(displayTime));
    for(const id of ["released","delivered","backlog","pending"])text(id,frame.stats[id]);
    if(queueOpen){
      for(const id of ["moving","activeRobots","servedRobots"])text(id,frame.stats[id]);
    }
    if(config.burst)text("currentMode",["普通供包","双十一爆单","已恢复普通供包"][frame.burst]);
    renderQueueStatus(frame.stats,config.inputRate*(frame.burst===1?D.arrivals.double11:1),queueOpen);
    const history=info?.id===selectedId?info.history.filter(row=>row.time<=displayTime):[];
    renderDetail(fleet[fleetIndex.get(selectedId)],selectedPose,history);
    if(worldLogOpen)renderLogs($("worldLog"),info?.logs.filter(row=>row.time<=displayTime)??[]);
  }
}
function renderQueueStatus(stats,arrivalRate,updateDetails=true){
  if(shownArrivalRate!==arrivalRate){
    shownArrivalRate=arrivalRate;
    text("portFacts","供包 "+arrivalRate+" 件/分 · 名义卸货上限 "+outletCapacity+" 件/分");
    const excess=arrivalRate-outletCapacity;
    text("capacityStatus",excess>0?" · 供包均值高出名义上限 "+excess+" 件/分":"");
    inletTitles.forEach((title,index)=>{
      title.textContent=D.inputs[index].id+" · 供包 "+D.inletRate(index,arrivalRate).toFixed(2)+" 件/分";
    });
  }
  if(!updateDetails)return;
  text("queueBreakdown",stats?
    "未送达 "+stats.backlog+" 件 · 待指派 "+stats.pending+" · 已派待取 "+stats.reserved+" · 已装车 "+stats.onboard+
    "　|　预约待发 "+stats.waitingToDepart+" 台　|　近 60 仿真秒送达 "+stats.deliveredInLastMinute+" 件"+
    (stats.firstPickup?"　|　首次取货未在 "+stats.firstPickup.limitS+" 秒内开始 "+stats.firstPickup.violations+" 件":""):"");
  text("handoffBreakdown",stats?
    "卸货后空驶 "+stats.emptyAfterDeliveryM.toFixed(1)+" 米 · 就近停靠 "+stats.localStops+
    " 次 · 从接单点再出发 "+stats.departuresFromStaging+" 次 · 返回原位 "+stats.homeStops+" 次":"");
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
  if(rafId===null&&playing&&ready&&(!config||displayTime<config.durationS)){
    rafId=requestAnimationFrame(runFrame);
  }
}
function setPlaying(value){
  playing=Boolean(value);lastFrame=null;refreshControls();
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
function reset(id,autoplay=false){
  worker?.terminate();
  const scene=scenarios.find(s=>s.id===id)||scenarios[0];
  config={
    ...scene,
    durationS:scene.id==="normal"?1800:scene.durationS,
    ...revisedConfig(selectedCoordination,selectedWindow,scene),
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
    commitWindowS:selectedCoordination==="baseline"&&selectedWindow?Number(selectedWindow):null
  };
  $("bayLayer").style.display=config.nearbyDispatch?"":"none";
  stopLoop();
  ready=false;requested=false;stepUntil=null;displayTime=0;timeline=[];lastPanel=-Infinity;info=null;
  parcelLabels.clear();
  routeKey="reset";$("route").replaceChildren();$("hook").setAttribute("visibility","hidden");
  $("scenario").value=config.id;
  $("robot").value=selectedId;
  text("scenarioDescription",scene.id==="normal"?config.description+" 可运行 30 仿真分钟。":config.description);
  text("currentMode","普通供包");
  renderQueueStatus(null,config.inputRate);
  text("clock","00:00.0");
  for(const id of ["moving","released","delivered","backlog","pending","activeRobots","servedRobots"])text(id,0);
  text("engineStatus","正在初始化后台仿真");
  if(autoplay&&config.playback)$("scale").value=config.playback;
  setPlaying(autoplay);
  try{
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
        for(const {id,classId,dimensionsM,weightKg,volumeM3} of data.parcels){
          const {length,width,height}=dimensionsM;
          const dimensions=[length,width,height].map(m=>Math.round(m*100)).join(" × ");
          parcelLabels.set(id,id+" · "+parcelClassNames.get(classId)+" · "+dimensions+
            " cm · "+weightKg.toFixed(2)+" kg · "+(volumeM3*1000).toFixed(3)+" L");
        }
        ready=true;
        refreshControls();
        if(playing)startLoop();
        const mode=data.coordinationVariant==="combined"?
          "整仓组合 · "+data.prefixHorizonS+" 仿真秒 · LLLG "+(data.coordinationLocalGuidance?"开启":"关闭")+
            " · LTM "+(data.coordinationTraffic?"开启":"关闭")+(data.coordinationBatchPriority?" · 限时合单":"")+(data.coordinationJointTree?" · 联合树续搜":"")+(data.coordinationCertifiedHomes?" · 原车位扩充":""):
          data.commitWindowS===null?"新版整仓 · 场景设定":"旧版滚动联调 · "+data.commitWindowS+" 仿真秒";
        const enabledRevised=revisedOptions.filter(([id, , , key])=>id!=="old5Pen"&&expectedRevised.includes(key)).map(([,label])=>label.split(" ")[0]);
        text("engineStatus","· "+spatialVariants.get(data.spatialVariant)+" 已生效 · "+mode+
          (expectedRevised.includes("old5SecondPenQuote")?" · 旧 5 已启用":"")+
          (enabledRevised.length?" · 高级实验 "+enabledRevised.join("、")+" 已开启":""));
      }
      if(data.type==="frames")requested=false;
      if(data.frames)timeline.push(...data.frames);
      if(data.info?.id===selectedId)info=data.info;
      finishStep();requestFrames();
      if(!playing||data.type==="ready"){lastPanel=-Infinity;render()}
    };
    next.onerror=event=>{if(next===worker)showError(event.message||"请通过 Chrome 或 Edge 启动")};
    next.postMessage({type:"init",config,selected:selectedId});
  }catch(error){showError(error.message)}
}
function runFrame(now){
  rafId=null;
  if(!playing||!ready)return;
  if(timeline.length){
    const delta=lastFrame===null?0:Math.min(.1,(now-lastFrame)/1000);
    displayTime=Math.min(bufferEnd(),displayTime+delta*Number($("scale").value));
    lastFrame=now;
    if(displayTime>=config.durationS)setPlaying(false);
    requestFrames();render(now);
  }
  if(playing&&ready&&(!config||displayTime<config.durationS)){
    rafId=requestAnimationFrame(runFrame);
  }
}
for(const s of scenarios)$("scenario").add(new Option(s.id==="normal"?"持续供包":"双十一 · 定时爆单",s.id));
for(const [variant,label] of spatialVariants)$("selectSpatial").add(new Option(label,variant));
for(const [value,label] of coordinationModes)$("selectCoordination").add(new Option(label,value));
const query=new URLSearchParams(location.search);
const certifiedHomes=query.get("certifiedHomes")==="1";
const jointTree=query.get("jointTree")==="1";
const commitTreeAnchors=query.get("commitTreeAnchors")==="1";
const requestedSpatial=query.get("spatial"), requestedWindow=query.get("commit");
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
function revisedApplicable(scope,mode,window,scene){
  if(scope==="normal8")return mode==="baseline"&&!window&&scene?.id==="normal"&&!scene?.burst&&Number($("inputRate").value)===8&&$("handoffMode").value==="nearby";
  return scope==="joint"?mode==="combined":
    mode==="baseline"&&!window&&(scope!=="burst"||Boolean(scene?.burst));
}
function revisedConfig(mode,window,scene){
  return Object.fromEntries(revisedOptions.flatMap(([id,label,scope,key])=>
    id==="old5Pen"?[[key,revisedSelected.has(id)&&revisedApplicable(scope,mode,window,scene)]]:
    revisedSelected.has(id)&&revisedApplicable(scope,mode,window,scene)?[[key,revisedValues[id]??true]]:[]));
}
function updateRevisedFields(){
  const mode=$("selectCoordination").value, window=$("selectCommit").value, scene=scenarios.find(s=>s.id===config?.id);
  for(const [id,,scope] of revisedOptions){
    const applicable=revisedApplicable(scope,mode,window,scene);
    $(id).disabled=!applicable;
    $(id+"Label").hidden=!applicable;
  }
  $("revisionNotice").textContent=mode==="combined"?"仅适用于原有联合；不自动切入。原试验 3、6 已撤出演示入口。":
    mode!=="baseline"||window?"旧版联调和独立模块不支持这些开关。":
    scene?.burst?"直连整仓；第 11 条只在爆单结束后且满足安全条件时生效。":
    "第 1 条仅可在日常、就近交接、8 件/分的直连整仓启用。";
}
for(const [id,label] of revisedOptions){
  const row=document.createElement("label");
  row.id=id+"Label";row.className="algorithm-field";
  const span=document.createElement("span"), input=document.createElement("input");
  input.type="checkbox";input.id=id;
  span.append(input," "+label);row.append(span);$("revisionOptions").append(row);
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
  $("selectSpatial").value=selectedSpatial;
  $("selectCoordination").value=selectedCoordination;
  $("selectLegacy").checked=selectedCoordination==="baseline"&&Boolean(selectedWindow);
  for(const [id] of revisedOptions)$(id).checked=revisedSelected.has(id);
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
  const nextSpatial=$("selectSpatial").value, nextWindow=$("selectCommit").value;
  const beforeRevised=JSON.stringify(revisedConfig(selectedCoordination,selectedWindow,config));
  for(const [id] of revisedOptions){
    if($(id).disabled)continue;
    if($(id).checked)revisedSelected.add(id);
    else revisedSelected.delete(id);
  }
  const revisedChanged=beforeRevised!==JSON.stringify(revisedConfig(nextCoordination,nextWindow,config));
  const changed=revisedChanged||nextSpatial!==selectedSpatial||nextWindow!==selectedWindow||nextCoordination!==selectedCoordination||
    nextLllg!==enabledLllg||nextLtm!==enabledLtm||nextBatchPriority!==enabledBatchPriority;
  selectedSpatial=nextSpatial;
  selectedWindow=nextWindow;
  selectedCoordination=nextCoordination;
  enabledLllg=nextLllg;
  enabledLtm=nextLtm;
  enabledBatchPriority=nextBatchPriority;
  algorithmDialog.close();
  if(changed)reset(config.id,playing);
});
for(const rate of [...new Set([8,...D.supplyRates])])$("inputRate").add(new Option(rate===8?"8 件/分（复现实验）":rate+" 件/分",rate));
$("inputRate").value=D.defaultInputRate;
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
  stepUntil=Math.min(config.durationS,displayTime+1);
  refreshControls();finishStep();requestFrames();
});
$("scale").addEventListener("change",requestFrames);
$("robot").addEventListener("change",()=>select($("robot").value));
$("showLabels").addEventListener("change",()=>render());
$("showRoute").addEventListener("change",()=>render());
for(const panel of [queueDetails,worldLogDetails,fleetDetails]){
  panel?.addEventListener("toggle",()=>{
    if(panel.open){lastPanel=-Infinity;render()}
  });
}
drawGround();drawStagingBays();drawLegend();buildMarkers();
text("mapFacts",D.inputs.length+" 个投入口 · "+D.outputs.length+" 个投出口 · 10 个充电位 · 4 个维修工位");
const fromShortcut=location.hash.slice(1);
reset(fromShortcut,scenarios.some(s=>s.id===fromShortcut));
globalThis.__copatrolDebug={isLoopRunning:()=>rafId!==null,isPlaying:()=>playing,isReady:()=>ready};
globalThis.CoPatrolView={get time(){return displayTime},get ready(){return ready},get playing(){return playing},
  get loopRunning(){return rafId!==null},get bufferedThrough(){return bufferEnd()},
  get spatialVariant(){return ready?config.spatialVariant:null},
  get coordinationVariant(){return ready?config.coordinationVariant:null},
  get commitWindowS(){return ready?config.commitWindowS:null},get stats(){return timeline.at(-1)?.stats},reset,select,render};
})();
