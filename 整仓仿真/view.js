(() => {
"use strict";
const D=WarehouseData, {LABELS}=WarehouseSimulation;
const $=id=>document.getElementById(id);
const svgNS="http://www.w3.org/2000/svg";
const hues={
  idle:"#5b6f7a",checkout:"#206c9e",planned:"#a66b27",pickupDrive:"#206c9e",pickup:"#2578a4",
  deliveryDrive:"#138478",delivery:"#0b6a5e",returning:"#655b91",stagingDrive:"#1b6965",
  chargeDrive:"#894198",charging:"#894198",fault:"#b63b36",towDrive:"#9b5114",
  coupling:"#9b5114",towing:"#9b5114",towed:"#d56837",repair:"#b63b36",standby:"#5b6f7a",clearRepair:"#9b5114"
};
const scenarios=CoPatrolScenarios;
const spatialVariants=new Map([
  ["dstar_lite","全程 D* Lite"],
  ["dijkstra_dstar","Dijkstra 初始化＋D* Lite 维护"]
]);
const shortCommitWindows=["20","25","30"];
const candidateOptions={
  selectConstructor:[
    ["sweep_savings","扫描分组＋节约合并"],
    ["sweep_2opt","扫描法＋2-opt"],
    ["sweep_oropt","扫描法＋Or-opt"],
    ["sweep_alternate","扫描法＋2-opt 与 Or-opt 交替"],
    ["savings_2opt","多 λ 节约法＋2-opt"]
  ],
  selectDispatch:[
    ["roulette_rrt","regret-2＋ALNS（轮盘／记录阈值）"],
    ["ucb_rrt","regret-2＋ALNS（UCB／记录阈值）"],
    ["roulette_sa","regret-2＋ALNS（轮盘／模拟退火）"],
    ["ucb_sa","regret-2＋ALNS（UCB／模拟退火）"]
  ],
  selectFaultRepair:[
    ["fault_local","受影响订单＋regret-2 局部重插"],
    ["fault_sisr","regret-2＋SISR 式连续片段修复"]
  ],
  selectCoordination:[
    ["lsrp_star_swap","LSRP*-SWAP（优先方案）"],
    ["lacam_star","LaCAM*（备用方案）"]
  ]
};
const fleet=[...D.fleet,...D.towHomes];
const fleetIndex=new Map(fleet.map((v,i)=>[v.id,i]));
const parcelClassNames=new Map(D.parcelClasses.map(({id,name})=>[id,name]));
const parcelLabels=new Map();
const outletCapacity=D.outputRates.reduce((sum,rate)=>sum+rate,0);
const inletTitles=[];
let shownArrivalRate=null;
let worker=null, config=null, playing=false, ready=false, requested=false, selectedId="R01";
let timeline=[], displayTime=0, lastFrame=null, lastPanel=-Infinity, stepUntil=null, routeKey="", info=null;
const markers=new Map(), rows=new Map();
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
    for(const id of ["moving","released","delivered","backlog","pending","activeRobots","servedRobots"])text(id,frame.stats[id]);
    if(config.burst)text("currentMode",["普通供包","双十一爆单","已恢复普通供包"][frame.burst]);
    renderQueueStatus(frame.stats,config.inputRate*(frame.burst===1?D.arrivals.double11:1));
    const history=info?.id===selectedId?info.history.filter(row=>row.time<=displayTime):[];
    renderDetail(fleet[fleetIndex.get(selectedId)],selectedPose,history);
    renderLogs($("worldLog"),info?.logs.filter(row=>row.time<=displayTime)??[]);
  }
}
function renderQueueStatus(stats,arrivalRate){
  if(shownArrivalRate!==arrivalRate){
    shownArrivalRate=arrivalRate;
    text("portFacts","供包 "+arrivalRate+" 件/分 · 名义卸货上限 "+outletCapacity+" 件/分");
    const excess=arrivalRate-outletCapacity;
    text("capacityStatus",excess>0?" · 供包均值高出名义上限 "+excess+" 件/分":"");
    inletTitles.forEach((title,index)=>{
      title.textContent=D.inputs[index].id+" · 供包 "+D.inletRate(index,arrivalRate).toFixed(2)+" 件/分";
    });
  }
  text("queueBreakdown",stats?
    "未送达 "+stats.backlog+" 件 · 待指派 "+stats.pending+" · 已派待取 "+stats.reserved+" · 已装车 "+stats.onboard+
    "　|　预约待发 "+stats.waitingToDepart+" 台 · 等待续规划 "+stats.waitingForPrefix+" 台"+
    "　|　近 60 仿真秒送达 "+stats.deliveredInLastMinute+" 件":"");
  text("handoffBreakdown",stats?
    "卸货后空驶 "+stats.emptyAfterDeliveryM.toFixed(1)+" 米 · 就近停靠 "+stats.localStops+
    " 次 · 从接单点再出发 "+stats.departuresFromStaging+" 次 · 返回原位 "+stats.homeStops+" 次":"");
}
function refreshControls(){
  $("play").disabled=!ready||stepUntil!==null;
  $("play").textContent=playing?"暂停":config&&displayTime>=config.durationS?"再运行":"开始";
  $("step").disabled=!ready||playing||stepUntil!==null||displayTime>=config.durationS;
}
function setPlaying(value){
  playing=value;lastFrame=null;refreshControls();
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
  const chosenWindow=$("commitWindow").value;
  config={
    ...scene,
    inputRate:Number($("inputRate").value),
    nearbyDispatch:$("handoffMode").value==="nearby",
    spatialVariant:selectedSpatial
  };
  if(chosenWindow)config.commitWindowS=Number(chosenWindow);
  $("bayLayer").style.display=config.nearbyDispatch?"":"none";
  ready=false;requested=false;stepUntil=null;displayTime=0;timeline=[];lastPanel=-Infinity;info=null;
  parcelLabels.clear();
  routeKey="reset";$("route").replaceChildren();$("hook").setAttribute("visibility","hidden");
  $("scenario").value=config.id;
  $("robot").value=selectedId;
  text("scenarioDescription",config.description);
  text("currentMode","普通供包");
  renderQueueStatus(null,config.inputRate);
  text("clock","00:00.0");
  for(const id of ["moving","released","delivered","backlog","pending","activeRobots","servedRobots"])text(id,0);
  text("engineStatus","正在初始化后台仿真");
  if(autoplay&&config.playback)$("scale").value=config.playback;
  setPlaying(autoplay);
  try{
    const next=createWarehouseWorker();
    worker=next;
    next.onmessage=event=>{
      if(next!==worker)return;
      const data=event.data;
      if(data.type==="error"){showError(data.message);return}
      if(data.type==="ready"){
        if(data.spatialVariant!==config.spatialVariant){
          next.terminate();
          showError("空间算法与当前选择不一致");
          return;
        }
        const appliedWindow=data.commitWindowS;
        const validWindow=appliedWindow===null||(Number.isFinite(appliedWindow)&&appliedWindow>0);
        const expectedWindow=Number.isFinite(config.commitWindowS)?config.commitWindowS:null;
        if(!validWindow||(config.commitWindowS!==undefined&&appliedWindow!==expectedWindow)){
          next.terminate();
          showError("承诺窗口与当前设置不一致");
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
        const commitLabel=appliedWindow===null?"整趟预约":appliedWindow+" 秒";
        text("engineStatus","· "+spatialVariants.get(data.spatialVariant)+" 已生效 · 承诺窗口 "+commitLabel);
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
  if(playing&&ready&&timeline.length){
    const delta=lastFrame===null?0:Math.min(.1,(now-lastFrame)/1000);
    displayTime=Math.min(bufferEnd(),displayTime+delta*Number($("scale").value));
    lastFrame=now;
    if(displayTime>=config.durationS)setPlaying(false);
    requestFrames();render(now);
  }
  requestAnimationFrame(runFrame);
}
for(const s of scenarios)$("scenario").add(new Option(s.name,s.id));
for(const [variant,label] of spatialVariants)$("selectSpatial").add(new Option(label,variant));
const query=new URLSearchParams(location.search);
const requestedSpatial=query.get("spatial");
let selectedSpatial=spatialVariants.has(requestedSpatial)?requestedSpatial:"dstar_lite";
$("commitWindow").add(new Option("场景设定",""));
for(const seconds of shortCommitWindows)$("commitWindow").add(new Option(seconds+" 秒（联调）",seconds));
const requestedWindow=query.get("commit");
$("commitWindow").value=shortCommitWindows.includes(requestedWindow)?requestedWindow:"";
const candidateStorageKey="copatrol.algorithmCandidates";
let savedCandidates={};
try{
  const stored=JSON.parse(localStorage.getItem(candidateStorageKey));
  if(stored&&typeof stored==="object")savedCandidates=stored;
}catch{}
for(const [id,entries] of Object.entries(candidateOptions)){
  for(const [value,label] of entries)$(id).add(new Option(label,value));
  if(!entries.some(([value])=>value===savedCandidates[id]))savedCandidates[id]=entries[0][0];
}
const algorithmDialog=$("algorithmOptions");
for(const option of $("commitWindow").options)$("selectCommit").add(new Option(option.text,option.value));
$("openAlgorithmOptions").addEventListener("click",()=>{
  $("selectSpatial").value=selectedSpatial;
  $("selectCommit").value=$("commitWindow").value;
  for(const id of Object.keys(candidateOptions))$(id).value=savedCandidates[id];
  algorithmDialog.showModal();
});
$("cancelAlgorithmOptions").addEventListener("click",()=>algorithmDialog.close());
$("algorithmForm").addEventListener("submit",event=>{
  event.preventDefault();
  savedCandidates=Object.fromEntries(Object.keys(candidateOptions).map(id=>[id,$(id).value]));
  try{localStorage.setItem(candidateStorageKey,JSON.stringify(savedCandidates))}catch{}
  const nextSpatial=$("selectSpatial").value;
  const nextCommit=$("selectCommit").value;
  const changed=nextSpatial!==selectedSpatial||nextCommit!==$("commitWindow").value;
  selectedSpatial=nextSpatial;
  $("commitWindow").value=nextCommit;
  algorithmDialog.close();
  if(changed)reset(config.id,playing);
});
for(const rate of D.supplyRates)$("inputRate").add(new Option(rate+" 件/分",rate));
$("inputRate").value=D.defaultInputRate;
$("scenario").addEventListener("change",()=>reset($("scenario").value));
$("commitWindow").addEventListener("change",()=>reset(config.id,playing));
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
drawGround();drawStagingBays();drawLegend();buildMarkers();
text("mapFacts",D.inputs.length+" 个投入口 · "+D.outputs.length+" 个投出口 · 10 个充电位 · 4 个维修工位");
const fromShortcut=location.hash.slice(1);
reset(fromShortcut,scenarios.some(s=>s.id===fromShortcut));
requestAnimationFrame(runFrame);
globalThis.CoPatrolView={get time(){return displayTime},get ready(){return ready},get bufferedThrough(){return bufferEnd()},
  get spatialVariant(){return ready?config.spatialVariant:null},get stats(){return timeline[0]?.stats},reset,select,render};
})();
