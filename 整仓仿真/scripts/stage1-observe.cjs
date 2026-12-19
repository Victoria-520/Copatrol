#!/usr/bin/env node
"use strict";
// Side measurement only. Run as a separate process, never in an ABBA batch.
// Observer hooks do not choose a route or publish any reservation.
// Usage: from tested repo, node stage1-observe.cjs <post receipts directory> <output folder>.
const assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),cp=require("node:child_process");
const {performance}=require("node:perf_hooks");
const helper=path.join(__dirname,"stage1-pairs.cjs");
const {read,receipt,sha,arms,cases,seeds}=require(fs.existsSync(helper)?helper:path.join(process.cwd(),"整仓仿真/scripts/stage1-pairs.cjs"));
function dist(x){
  const a=x.sort((a,b)=>a-b);
  return {count:a.length,sumMs:a.reduce((s,n)=>s+n,0),p50Ms:a[Math.ceil(a.length*.50)-1]??null,p95Ms:a[Math.ceil(a.length*.95)-1]??null};
}
function observe(root,out,key,seed,arm){
  const r=require(path.join(process.cwd(),"整仓仿真/cli/experiment-runner.cjs"));
  const expected=read(receipt(root,"logical",key,seed,arm));
  const {workload:w,orders,provenance:p}=expected;
  const id=key+"-"+seed+"-"+arm;
  r.reloadEngineForMap(expected.mapInfo.mapId);
  const stamp=r.collectProvenance(process.argv.slice(2),sha(orders));
  assert.equal(stamp.gitDirty,false);assert.equal(stamp.gitHead,p.gitHead);
  assert.deepEqual(stamp.engineSha256,p.engineSha256);assert.deepEqual(stamp.cliSha256,p.cliSha256);
  const proto=WarehouseSimulation.World.prototype,M=WarehouseMotion,D=WarehouseData;
  const t={schedule:[],findPath:[],findPathCold:[],findPathRepair:[],findBooking:[]};
  const replacements=[],total=w.durationS+w.drainS;
  const docks=new Set([...D.inputs,...D.outputs].map(d=>"@"+d.id));
  const lanes=new Set(D.narrowLanes.map(d=>"@"+d.id));
  const counts={waitingToDepart:0,laneOverlap:0,portOverlap:0,both:0,neither:0,waitingNewPrefix:0};
  let previous=-Infinity,emptyM=0,travelM=0,netEnergy=0,charges=0,updating=false;
  const samples=[],clockResiduals=[];
  function wrap(target,k,f){
    const saved=target[k];assert.equal(typeof saved,"function");
    replacements.push(()=>{target[k]=saved});target[k]=f(saved);
  }
  for(const name of ["schedule","findBooking"]){
    wrap(proto,name,fn=>function(...args){
      const a=performance.now();try{return fn.apply(this,args)}finally{t[name].push(performance.now()-a)}
    });
  }
  wrap(M,"findPath",fn=>function(...args){
    const a=performance.now(),report=args[6];let mode=null;
    args[6]=kind=>{mode=kind;report?.(kind)};
    try{return fn.apply(this,args)}finally{
      const dt=performance.now()-a;t.findPath.push(dt);if(t[mode])t[mode].push(dt);
    }
  });
  wrap(proto,"updateVehicle",fn=>function(car){
    if(updating||!this.robots.includes(car))return fn.call(this,car);
    const before=car.meters,empty=!car.cargo.length;
    updating=true;
    try{return fn.call(this,car)}finally{
      const d=car.meters-before;travelM+=d;if(empty)emptyM+=d;updating=false;
    }
  });
  // Classify currently awaiting departure by resource overlap if its recorded
  // trip were shifted earlier to this tick. Inspect the one live calendar only.
  // Categories can overlap and are not a causal decomposition of delay.
  // A native event can finish a few ulps before the requested whole second.
  // Check the real world time, index samples by the requested observation clock,
  // and leave the engine, event times and every eligibility test untouched.
  function sample(world,target){
    const time=world.time;
    assert(Number.isFinite(time)&&Number.isFinite(target)&&Math.abs(time-target)<=M.EPS,
      "observation outside the simulation tolerance: "+time+" vs "+target);
    if(time!==target)clockResiduals.push({target,time,errorS:time-target});
    if(time<=previous+M.EPS)return;
    previous=time;
    if(target%2!==0)return;
    const b=world.summary();
    if(target%10===0)samples.push([target,b.released,b.delivered,b.pending,b.reserved,b.onboard]);
    if(time>=total-M.EPS){
      netEnergy=world.robots.reduce((v,car)=>v+100-car.energy,0);charges=b.charges;
      return;
    }
    for(const car of world.robots){
      if(car.phase==="awaitingPrefix"&&!car.plan)counts.waitingNewPrefix++;
      const plan=car.plan;
      if(!plan||time>=plan.start-M.EPS)continue;
      counts.waitingToDepart++;
      let port=false,lane=false;
      for(const a of plan.pathRecords??[]){
        if(a.box)continue;
        const shift=plan.start-time;
        for(const k of a.keys){
          if(!docks.has(k)&&!lanes.has(k))continue;
          if(!world.bookings.cells.get(k)?.some(b=>b.owner!==car.id&&b.t0<a.t1-shift-M.EPS&&b.t1>a.t0-shift+M.EPS))continue;
          if(docks.has(k))port=true;
          if(lanes.has(k))lane=true;
        }
      }
      if(lane)counts.laneOverlap++;if(port)counts.portOverlap++;if(lane&&port)counts.both++;if(!lane&&!port)counts.neither++;
    }
  }
  wrap(proto,"advance",fn=>function(...a){const x=fn.apply(this,a);sample(this,a[0]);return x});
  let x;
  try{
    x=r.runSingleExperiment({...w,runId:id,track:"logical",orders,armConfig:r.parseArmSpec(arm),audit:true,auditStepS:2});
  }finally{for(const revert of replacements.reverse())revert()}
  assert.equal(x.audit.passed,true,JSON.stringify(x.audit.violations.slice(0,1)));
  assert.equal(x.timing.instrumented,true);
  assert.equal(sha(x.orders),sha(expected.result.runs[0].orders),"observer perturbed order outcomes");
  assert.equal(samples.length,total/10+1);
  for(const [i,[sec,arrived,delivered,pending,reserved,onboard]] of samples.entries()){
    assert.equal(sec,10*i);
    assert.equal(arrived,delivered+pending+reserved+onboard);
    assert.equal(arrived,x.orders.filter(o=>o.releaseAtS<=sec+M.EPS).length);
    assert.equal(delivered,x.orders.filter(o=>o.deliveredAtS!=null&&o.deliveredAtS<=sec+M.EPS).length);
  }
  assert(Math.abs(travelM-Number(travelM))<1e-7&&emptyM<=travelM+1e-7);
  const times=Object.fromEntries(Object.entries(t).map(([k,v])=>[k,dist(v)]));
  const result={id,head:p.gitHead,gitDirty:false,observerOnly:true,orderResultsSha:sha(x.orders),times,travelM,emptyM,netEnergyPointsFromFull:netEnergy,
    charges,clockResiduals,driverSha:sha(fs.readFileSync(__filename,"utf8")),
    observedEveryS:2,waitVehicleSamples:counts,
    timeline10sColumns:["time","released","delivered","pending","reserved","onboard"],samples};
  const post=r.collectProvenance([]);assert(!post.gitDirty&&post.gitHead===p.gitHead);
  fs.writeFileSync(path.join(out,id+".json"),JSON.stringify(result,null,2)+"\n",{flag:"wx"});
  console.log(id,"orders match",x.worldSummary.delivered,"schedule",times.schedule.count,"paths",times.findPath.count);
}
const [root,out,key,seed,arm]=process.argv.slice(2);
if(!out)throw Error("node stage1-observe.cjs <post receipts> <new output directory>");
fs.mkdirSync(out,{recursive:true});
if(key)observe(root,out,key,Number(seed),arm);
else for(const s of seeds)for(const k of Object.keys(cases))for(const a of arms){
  const result=cp.spawnSync(process.execPath,[__filename,root,out,k,String(s),a],{stdio:"inherit"});
  if(result.error)throw result.error;
  assert.equal(result.status,0);
}
