#!/usr/bin/env node
"use strict";
// Cross-check of the extra phase-one observations against the primary paired receipts.
// Does not read or modify simulation code, select an arm or measure a wall run.
const assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const file=path.join(__dirname,"stage1-pairs.cjs");
const {sha,read,receipt,arms,cases,seeds}=require(fs.existsSync(file)?file:path.join(process.cwd(),"整仓仿真/scripts/stage1-pairs.cjs"));
const [root,out]=process.argv.slice(2);
if(!out)throw Error("node stage1-evidence.cjs <evidence root> <directory already containing summary.json>");
const pick=(...p)=>JSON.parse(fs.readFileSync(path.join(...p),"utf8"));
const sum=values=>values.reduce((s,n)=>s+n,0),mean=values=>sum(values)/values.length;
function median(values){
  const a=values.slice().sort((x,y)=>x-y);
  return(a[Math.floor(a.length/2)]+a[Math.ceil(a.length/2)-1])/2;
}
const report=pick(out,"summary.json"),browser={},base="paired";
assert.equal(report.scope,"logical-and-wall");
const heads=report.heads;
for(const v of ["pre","post"]){
  const samples=[1,2,3].map(i=>pick(root,base,"browser",v+i+".json"));
  const rows=samples.map(x=>{
    assert.equal(x.head,heads[v]);assert.equal(x.completed,true);assert.equal(x.gitDirty,false);
    assert.equal(x.errors.length,0);assert.equal(x.samples.length,7);
    assert.deepEqual(x.samples.map(t=>t.last),[0,300,600,900,1200,1500,1800]);
    const r=x.samples.at(-1);
    assert.deepEqual([r.mode,r.rate,r.seed,r.orders,r.delivered,r.frameCount],["baseline",12,20261111,386,341,9001]);
    assert(r.rendererHeapBytes>0&&r.jsonBytes>0);
    if(v==="post")assert.equal(r.first,0);
    return r;
  });
  assert.equal(new Set(samples.map(x=>x.browser)).size,1);
  browser[v]={version:samples[0].browser,raw:rows,heap:median(rows.map(x=>x.rendererHeapBytes)),
    json:median(rows.map(x=>x.jsonBytes)),first:rows[0].first,last:rows[0].last,count:rows[0].history};
}
assert.equal(browser.pre.version,browser.post.version);
const profiles=[],rankings=[],differentOrders={},wallVariation=[];
for(const key of Object.keys(cases))for(const arm of arms){
  const group=[],changes=[];
  const counter=differentOrders[arm]??={pairs:0,pairsChanged:0,rows:0,rowsChanged:0};
  for(const seed of seeds){
    const [old,cur]=["pre","post"].map(v=>read(receipt(path.join(root,base,v),"logical",key,seed,arm)));
    const a=old.result.runs[0].orders,b=cur.result.runs[0].orders;
    assert.deepEqual(a.map(x=>x.id),b.map(x=>x.id));
    counter.pairs++;counter.pairsChanged+=Number(sha(a)!==sha(b));counter.rows+=a.length;
    for(let j=0;j<a.length;j++)if(sha(a[j])!==sha(b[j]))counter.rowsChanged++;
    const obs=pick(root,"extras","observer",key+"-"+seed+"-"+arm+".json");
    assert(obs.observerOnly&&obs.gitDirty===false&&obs.head===heads.post&&obs.orderResultsSha===sha(b));
    const w=obs.waitVehicleSamples;
    assert.equal(w.waitingToDepart,w.portOverlap+w.laneOverlap-w.both+w.neither);
    assert(obs.travelM>=obs.emptyM&&obs.emptyM>=0&&Number.isFinite(obs.netEnergyPointsFromFull));
    assert.equal(obs.samples.length,(cur.workload.durationS+cur.workload.drainS)/10+1);
    for(const [j,[t,released,delivered,pending,reserved,onboard]] of obs.samples.entries()){
      assert.equal(t,j*10);assert.equal(delivered+pending+reserved+onboard,released);
      assert.equal(released,b.filter(o=>o.releaseAtS<=t+1e-7).length);
      assert.equal(delivered,b.filter(o=>o.deliveredAtS!=null&&o.deliveredAtS<=t+1e-7).length);
    }
    group.push(obs);
    if(arm===arms[1]){
      const r=pick(root,"extras","reverse-rank",key+"-"+seed+".json");
      assert.equal(r.gitHead,heads.post);assert.equal(r.gitDirty,false);
      assert.equal(r.orderSha256,cur.provenance.orderSha256);
      assert.equal(r.run.audit.passed,true);
      assert.equal(r.run.windows.hardConstraints.totalViolations,0);
      assert.equal(r.pre.sameAll,sha(a)===sha(r.run.orders));
      assert.equal(r.post.sameAll,sha(b)===sha(r.run.orders));
      assert.equal(r.pre.delivered,old.result.runs[0].worldSummary.delivered);
      assert.equal(r.post.delivered,cur.result.runs[0].worldSummary.delivered);
      changes.push({key,seed,count:r.count,sameAsOriginal:r.pre.sameAll,sameAsCurrent:r.post.sameAll,
        original:r.pre.delivered,diagnostic:r.run.worldSummary.delivered,current:r.post.delivered,
        diffOriginalOut:r.pre.diffOut,diffCurrentOut:r.post.diffOut});
    }
    for(const v of ["pre","post"]){
      const pack=read(receipt(path.join(root,base,v),"wall",key,seed,"ABBA"));
      const pair=pack.result.runs.filter(x=>x.armSpec===arm);
      assert.equal(pair.length,2);
      const [first,again]=pair.map(x=>x.worldSummary.delivered);
      wallVariation.push({key,seed,arm,v,first,again,absoluteDiff:Math.abs(again-first),
        recordsChanged:sha(pair[0].orders)!==sha(pair[1].orders)});
    }
  }
  rankings.push(...changes);
  const sums=(fn)=>sum(group.map(fn));
  profiles.push({key,arm,n:group.length,
    scheduleCount:sums(x=>x.times.schedule.count),scheduleSumMs:sums(x=>x.times.schedule.sumMs),
    scheduleP50MeanMs:mean(group.map(x=>x.times.schedule.p50Ms)),
    scheduleP95MeanMs:mean(group.map(x=>x.times.schedule.p95Ms)),
    pathCount:sums(x=>x.times.findPath.count),coldCount:sums(x=>x.times.findPathCold.count),
    repairCount:sums(x=>x.times.findPathRepair.count),
    distanceMeanM:mean(group.map(x=>x.travelM)),emptyMeanM:mean(group.map(x=>x.emptyM)),
    netEnergyPointsMean:mean(group.map(x=>x.netEnergyPointsFromFull)),chargeCount:sums(x=>x.charges),
    waits:Object.fromEntries(Object.keys(group[0].waitVehicleSamples).map(k=>[k,sums(x=>x.waitVehicleSamples[k])]))});
}
const taped=pick(root,"recorded","summary.json");
assert.equal(taped.results.length,10);
for(const v of ["pre","post"]){
  assert.equal(taped.headers[v].head,heads[v]);
  for(const q of taped.results.filter(r=>r.v===v)){
    const f=[q.v,q.track,q.arm,q.repeat].join("-")+".json";
    const y=pick(root,"recorded",f);
    assert.equal(y.provenance.gitHead,heads[v]);assert.equal(y.provenance.gitDirty,false);
    assert.equal(taped.tape,y.workload.orderSha256);assert.equal(y.workload.orderSource,"csv");
    assert.equal(y.workload.durationS,600);assert.equal(y.workload.drainS,120);
    assert.equal(y.workload.orderCount,146);
    assert.equal(q.scores.length,y.runs.length);
    for(const [idx,x] of y.runs.entries()){
      assert.equal(q.scores[idx].delivered,x.worldSummary.delivered);
      assert.equal(q.scores[idx].over300,x.windows.window300.late300+x.windows.window300.overdueUnfinished300);
      assert.equal(q.scores[idx].totalMs,x.timing.totalWallMs);
      if(q.track==="wall"){
        assert(!x.windows.hardConstraints.audited&&!x.timing.instrumented);
        if(v==="post")assert.equal(x.windows.hardConstraints.passed,null);
      }else{
        assert.deepEqual(x.orders,y.postAudits[0].orders);
        assert(y.postAudits[0].audit.passed&&y.aa.diffPct===0);
      }
    }
  }
}
const frozen=pick(root,"post","frozen180.json");
assert.equal(frozen.provenance.gitDirty,false);assert.equal(frozen.provenance.gitHead,heads.post);
assert(frozen.aa.exactRecords&&frozen.auditMatches&&frozen.postAudits[0].audit.passed);
const extra={heads,browser,profiles,rankings,differentOrders,wallVariation,recorded:taped,frozen180:{
  sha:frozen.workload.orderSha256,orderCount:frozen.workload.orderCount,delivered:frozen.runs[0].worldSummary.delivered,
  scoreDigest:sha(frozen.runs[0].orders),audit:frozen.postAudits[0].audit.passed}};
fs.writeFileSync(path.join(out,"supplement.json"),JSON.stringify(extra,null,2)+"\n");
console.log("Cross-checked 6 browser replays, 40 diagnostic runs, 20 ranking controls, 10 CSV reports and the 180s regression.");
console.log("Matches after restoring historical ranking:",rankings.filter(r=>r.sameAsOriginal).length,"/20");
console.log("Unchanged between revisions:",differentOrders);
