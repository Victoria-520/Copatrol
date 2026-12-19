"use strict";
const fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const assert=require("node:assert/strict"),{createHash}=require("node:crypto");
const {parseArgs}=require("node:util"),{performance:wall}=require("node:perf_hooks");
const root=path.join(__dirname,".."), web=path.join(root,"web");
const hash=data=>createHash("sha256").update(JSON.stringify(data)).digest("hex");
async function run({scenario="normal",mode="combined",seconds=8,seed=12345,rate=12,orders=null,
  logicalUnitsPerMs=250,prefixHorizonS=40,roundBudgetMs=200,audit=false,wallNow=()=>wall.now(),featureOptions={},budgetMode="logical"}={}){
  assert.equal(budgetMode,"logical","Wall budgets are not an experiment mode");
  assert(["baseline","combined"].includes(mode),"invalid coordination mode");
  assert(Number.isFinite(seconds)&&seconds>0&&Number.isFinite(rate)&&rate>0);
  assert(Number.isInteger(seed)&&seed>=0&&seed<=0xffffffff);
  assert(Number.isFinite(logicalUnitsPerMs)&&logicalUnitsPerMs>0);
  assert(Number.isFinite(prefixHorizonS)&&prefixHorizonS>0&&Number.isFinite(roundBudgetMs)&&roundBudgetMs>0);
  let blob;
  const clockReport={now:wallNow};
  const read=name=>fs.readFileSync(path.join(web,name),"utf8");
  const page=vm.createContext({performance:clockReport,Blob,URL:{createObjectURL(b){blob=b;return "native:worker";},revokeObjectURL(){}},Worker:class{}});
  for(const [,attrs,body] of read("index.html").matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)){
    const file=attrs.match(/src="([^"]+)"/)?.[1];if(file==="view.js")break;
    if(file?.endsWith("prefix-trial-ui.js"))continue;
    vm.runInContext(file?read(file):body,page);
  }
  const preset=page.CoPatrolScenarios.find(x=>x.id===scenario);
  assert(preset,"Unknown scenario");
  vm.runInContext("createWarehouseWorker(false)",page);
  const worker=vm.createContext({performance:clockReport,self:{postMessage:x=>worker.last=x}});
  const src=await blob.text(), anchor="  self.onmessage=event=>{";
  assert.equal(src.split(anchor).length,2);
  vm.runInContext(src.replace(anchor,"  self.experimentWorld=()=>world;\n"+anchor).replace("message:error.message","message:error.stack"),worker);
  const config={...preset,...featureOptions,seed,inputRate:rate,nearbyDispatch:true,spatialVariant:"dstar_lite",
    durationS:seconds,orderCutoffS:seconds,orderRecords:orders,coordinationVariant:mode,
    budgetMode,logicalUnitsPerMs,prefixHorizonS:mode==="combined"?prefixHorizonS:null,coordinationBudgetMs:roundBudgetMs};
  const t=wallNow();
  const send=(type,extra,expect)=>{
    worker.self.onmessage({data:{type,selected:"R01",...extra}});
    assert.equal(worker.last.type,expect,worker.last.message);
    assert.equal(worker.last.budget.mode,"logical");
    return worker.last;
  };
  const ready=send("init",{config},"ready");
  if(mode==="combined")assert.equal(ready.prefixHorizonS,prefixHorizonS);
  const w=worker.self.experimentWorld();
  const initial=w.orders.map(o=>[o.id,o.releaseAtS,o.pickupPortId,o.deliveryPortId,o.weightKg,o.volumeM3,o.dimensionsM,o.eligibleTypes]);
  const initialWorld={time:w.time,nextSchedule:w.nextSchedule,orderIndex:w.orderIndex,burstPhase:w.burstPhase,vehicles:w.vehicles.map(v=>[v.id,v.at,v.heading,v.phase,v.energy,v.orderIds,v.hold.map(h=>[h.owner,h.t0,h.t1===Infinity?"Infinity":h.t1,h.keys,h.box])])};
  const inspected=new Set(), actions=[], rounds=[], actualOut=[], firstLoad=new Map();
  const orderId=o=>(o?.parcel??o)?.id;
  const encoded=value=>JSON.stringify(value,(_k,x)=>x===Infinity?"Infinity":x);
  const complete=w.complete;
  w.complete=function(v,done,at){
    const prev=done?.order?.status, r=complete.apply(this,arguments);
    const o=done?.order, root=o?.parcel??o;
    if(done?.kind==="pickup"&&o.status==="onboard"&&o.leg!==2&&!firstLoad.has(orderId(o)))firstLoad.set(orderId(o),this.burstFirstLoadLedger?.firstComplete.get(orderId(o))?.completedAt??Math.max(this.time,at));
    if(done?.kind==="delivery"&&root.status==="delivered"&&prev!=="delivered"&&done.port===root.deliveryPortId)
      actualOut.push([root.id,v.id,done.port,root.deliveredAtS]);
    return r;
  };
  const logAction=(world,v,trip,booking,source)=>actions.push(encoded([source,world.time,v.id,booking.start,trip.events.map(e=>[
    e.from,e.to,e.heading,e.t0,e.t1,e.state,e.done?.kind??null,orderId(e.done?.order),e.done?.port??null]),
    booking.pathEntries,booking.parking]));
  const nativePair=w.reviewDirectPairPublication;
  w.reviewDirectPairPublication=function(bookings,rows){
    const result=nativePair.apply(this,arguments), stamp=rows.map(({vehicle,trip,booking})=>[vehicle,trip,booking]);
    return ()=>{result?.();for(const row of stamp)logAction(this,...row,"atomic-direct-pair");};
  };
  const commit=w.commitBooking;
  w.commitBooking=function(v,trip,label,booking){
    const r=commit.apply(this,arguments);
    logAction(this,v,trip,booking,"commitBooking");
    return r;
  };
  // Only the audited arm samples snapshots and independently checks native physical invariants.
  if(audit){
    const auditSrc=fs.readFileSync(path.join(__dirname,"scenario-checks.cjs"),"utf8");
    const check=vm.runInContext("(function(assert){"+auditSrc.slice(auditSrc.indexOf("function inspect("),auditSrc.indexOf("module.exports"))+";return inspect;})",worker)(assert);
    worker.auditCheck=check;
    check(w);
  }
  const schedule=w.schedule;
  w.schedule=function(){
    const r=schedule.apply(this,arguments);
    // Captures after-round booking changes even on atomic writers that bypass
    // commitBooking, without changing the before-publish candidates.
    const records=new Set();
    for(const span of this.bookings.cells.values())for(const x of span)records.add(x);
    const reservations=[...records].map(x=>encoded([x.owner,x.t0,x.t1,x.keys,x.box])).sort();
    rounds.push([this.time,actions.length,hash(reservations),
      hash(this.vehicles.map(v=>[v.id,v.plan?.start??null,v.plan?.until??null,v.orderIds,v.cargo.map(orderId)]))]);
    if(audit&&!inspected.has(this.time)){
      worker.auditCheck(this);inspected.add(this.time);
      for(const v of this.vehicles)assert(Number.isFinite(v.energy)&&v.energy>=0,"invalid native energy");
    }
    return r;
  };
  const frames=send("advance",{until:seconds},"frames");
  assert.equal(frames.frames.at(-1)?.time,seconds);
  if(audit)worker.auditCheck(w);
  const rows=w.orders.map(o=>[o.id,o.status,o.carrier??null,o.firstPickupStartS??null,firstLoad.get(o.id)??null,o.deliveredAtS??null]);
  const vehicles=w.vehicles.map(v=>[v.id,v.at,v.heading,v.phase,v.energy,v.orderIds,v.plan?.start??null]);
  const actual={orders:rows,vehicles,actualOut};
  const byId=new Map(actualOut.map(r=>[r[0],r]));
  assert.equal(byId.size,actualOut.length,"duplicate real OUT");
  for(const row of rows)if(row[1]==="delivered")assert.equal(byId.get(row[0])?.[3],row[5],"missing native OUT event");
  const duration=wallNow()-t;
  return {mode,scenario,seed,seconds,horizonS:ready.prefixHorizonS,roundBudgetMs,
    budget:{...frames.budget},sourceSha256:hash(src),configSha256:hash(config),initSha256:hash(initialWorld),
    orderTapeSha256:hash(initial),stateSha256:hash(actual),realCommitSha256:hash(actions),
    commitCount:actions.length,roundCount:rounds.length,roundSha256:hash(rounds),delivered:actualOut.length,actual,
    audit:audit?{kind:"native snapshots and physical event invariants",checkedRounds:inspected.size}:null,wallMs:duration};
}
async function main(){
  const {values}=parseArgs({options:{scenario:{type:"string"},mode:{type:"string"},seconds:{type:"string"},duration:{type:"string"},
    seed:{type:"string"},rate:{type:"string"},orders:{type:"string"},track:{type:"string",default:"logical"},repeat:{type:"string"},
    aa:{type:"boolean"},audit:{type:"boolean"},out:{type:"string"},synthetic:{type:"boolean"},"arm-a":{type:"string"},
    "prefix-horizon":{type:"string"},"coordination-budget-ms":{type:"string"},"logical-units-per-ms":{type:"string"}},strict:true});
  assert.equal(values.track,"logical","--track wall is disabled; wall time is report-only");
  assert(!(values.duration&&values.seconds),"use only one duration flag");
  assert(!(values.aa&&values.repeat),"use --aa or --repeat, not both");
  assert(!(values.mode&&values["arm-a"]),"use --mode or --arm-a, not both");
  const arm=values["arm-a"]??values.mode??"combined";
  assert(["baseline","combined","combined+04","combined+04+eta2b"].includes(arm),"unsupported arm");
  const cfg={scenario:values.scenario,mode:arm.split("+")[0],
    featureOptions:arm.includes("+")?{lateRecovery04:true,eta2b:arm.includes("+eta2b")}:{},
    ...(values.duration||values.seconds?{seconds:Number(values.duration??values.seconds)}:{}),
    ...(values.seed?{seed:Number(values.seed)}:{}),...(values.rate?{rate:Number(values.rate)}:{}),
    ...(values["prefix-horizon"]?{prefixHorizonS:Number(values["prefix-horizon"])}:{}),
    ...(values["coordination-budget-ms"]?{roundBudgetMs:Number(values["coordination-budget-ms"])}:{}),
    ...(values["logical-units-per-ms"]?{logicalUnitsPerMs:Number(values["logical-units-per-ms"])}:{}),
    ...(values.orders?{orders:JSON.parse(fs.readFileSync(values.orders,"utf8"))}:{}),
  };
  const repeat=Number(values.repeat??2);assert(Number.isInteger(repeat)&&repeat>0&&repeat<=8,"--repeat must be 1..8");
  const runs=[];
  for(let n=0;n<repeat;n++)runs.push(await run(cfg));
  const check=values.audit?await run({...cfg,audit:true}):null;
  const pins=["sourceSha256","configSha256","initSha256","orderTapeSha256","stateSha256","realCommitSha256","roundSha256"];
  const same=[...runs,...(check?[check]:[])].every(r=>pins.every(k=>r[k]===runs[0][k])&&r.budget.units===runs[0].budget.units);
  const result=JSON.stringify({track:"logical",same,runs,audit:check},null,2);
  if(values.out){const temp=values.out+".tmp";fs.writeFileSync(temp,result+"\n",{flag:"wx"});fs.renameSync(temp,values.out);}
  console.log(JSON.stringify({same,logical:true,runs:runs.map(({stateSha256,commitCount,delivered,budget})=>({stateSha256,commitCount,delivered,budget})),
    audit:check?.audit??null,out:values.out??null}));if(!same)process.exitCode=1;
}
module.exports={run};
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=1;});
