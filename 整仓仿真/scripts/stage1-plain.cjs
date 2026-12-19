#!/usr/bin/env node
"use strict";
// A second check of the unqualified --mode=combined option. This is a
// separate baseline, never pooled with combined+04+eta2b.
const fs=require("node:fs"),path=require("node:path"),cp=require("node:child_process"),assert=require("node:assert/strict");
const helper=path.join(__dirname,"stage1-pairs.cjs");
const {read,receipt,seeds,arms}=require(fs.existsSync(helper)?helper:path.join(process.cwd(),"整仓仿真/scripts/stage1-pairs.cjs"));
const {metrics}=require("./stage1-summary.cjs");
const [mode,evidence,output]=process.argv.slice(2);
if(!["run","verify"].includes(mode)||!evidence||!output)throw new Error("node stage1-plain.cjs run|verify <evidence root> <analysis folder>");
const dir=path.resolve(evidence,"plain"),script="整仓仿真/cli/experiment-runner.cjs";
if(mode==="run")throw Error("Historical dual-track reproduction disabled; use experiment-runner --track=logical for new studies");
const rows=[];
for(const t of ["logical","wall"])for(const seed of seeds){
  const p=read(receipt(path.resolve(evidence,"paired/post"),"logical","double11",seed,arms[1]));
  const name=path.join(dir,t+"-"+seed);
  if(mode==="run"){
    const args=[script,"--track="+t,"--duration=660","--drain=120","--synthetic","--rate=12",
      "--seed="+seed,"--scenario=double11","--out="+name+".json","--csv="+name+".csv"];
    if(t==="logical")args.push("--aa","--audit","--arm-a=combined");
    else args.push("--abba","--arm-a=baseline","--arm-b=combined");
    const result=cp.spawnSync(process.execPath,args,{encoding:"utf8"});
    fs.writeFileSync(name+".log",result.stdout+"\n"+result.stderr);
    if(result.error)throw result.error;
    assert.equal(result.status,0,result.stderr.slice(0,500));
  }
  const s=JSON.parse(fs.readFileSync(name+".json","utf8"));
  assert.equal(s.provenance.gitHead,p.provenance.gitHead);assert.equal(s.provenance.gitDirty,false);
  assert.deepEqual(s.provenance.engineSha256,p.provenance.engineSha256);
  assert.deepEqual(s.provenance.cliSha256,p.provenance.cliSha256);
  assert.equal(s.workload.mapSha256,p.mapInfo.mapSha256);assert.equal(s.workload.orderSha256,p.provenance.orderSha256);
  assert.deepEqual([s.track,s.workload.seed,s.workload.durationS,s.workload.drainS,s.workload.orderCount],
    [t,seed,660,120,p.orders.length]);
  const logical=t==="logical",a=logical?s.postAudits[0]:null;
  if(logical){
    assert(s.passed&&s.aa.diffPct===0&&s.aa.exactRecords&&s.auditMatches);
    assert(a.audit.passed&&a.audit.sampledSnapshots===391&&a.windows.hardConstraints.totalViolations===0);
    assert.deepEqual(s.runs.map(x=>x.armSpec),["combined","combined"]);
    assert.deepEqual(s.runs[0].orders,s.runs[1].orders);assert.deepEqual(a.orders,s.runs[0].orders);
  }else{
    assert.equal(s.passed,null);
    assert.deepEqual(s.runs.map(x=>x.armSpec),["baseline","combined","combined","baseline"]);
  }
  for(const [i,x] of s.runs.entries()){
    assert.equal(x.timing.instrumented,false);
    if(!logical){
      assert.equal(x.windows.hardConstraints.audited,false);assert.equal(x.windows.hardConstraints.passed,null);
    }
    if(x.armSpec==="combined"){
      const c=x.config;
      assert.deepEqual([c.coordinationVariant,c.lateRecovery04,c.eta2b,c.prefixHorizonS,c.coordinationBudgetMs],
        ["combined",false,false,30,200]);
    }
    const z=metrics(x.orders,780);
    assert.equal(z.arrived,p.orders.length);assert.equal(z.delivered,x.worldSummary.delivered);
    assert.equal(z.over300,x.windows.window300.late300+x.windows.window300.overdueUnfinished300);
    if(!logical||!i)rows.push({seed,track:t,arm:x.armSpec,slot:i+1,delivered:z.delivered,over300:z.over300,
      logicalAudit:logical?a.audit.passed:null,totalMs:x.timing.totalWallMs});
  }
  console.log(t,seed,s.runs.map(x=>x.worldSummary.delivered).join("/"),"audit",a?.audit.passed??"unobserved");
}
assert.equal(rows.length,25);
fs.mkdirSync(output,{recursive:true});
fs.writeFileSync(path.resolve(output,"plain.json"),JSON.stringify(rows,null,2)+"\n");
