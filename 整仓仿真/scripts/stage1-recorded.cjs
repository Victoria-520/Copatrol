#!/usr/bin/env node
"use strict";
// Original CLI on the checked-in, decimal-rounded CSV, separate from the
// native full-precision 20-scenario tape. Never pool these runs with that tape.
const path=require("node:path"),fs=require("node:fs"),cp=require("node:child_process");
const assert=require("node:assert/strict");
const {createHash}=require("node:crypto");
const [oldRoot,newRoot,out]=process.argv.slice(2);
if(!out)throw Error("node stage1-recorded.cjs <826a777 checkout> <current checkout> <new output dir>");
const hash=x=>createHash("sha256").update(x).digest("hex");
const roots={pre:path.resolve(oldRoot),post:path.resolve(newRoot)};
const versions=Object.keys(roots);
const target=path.resolve(out);assert(!fs.existsSync(target));fs.mkdirSync(target,{recursive:true});
const git=(cwd,...args)=>cp.execFileSync("git",args,{cwd,encoding:"utf8"}).trim();
const headers={},dataFile="整仓仿真/数据/CoPatrol_日常600秒包裹明细.csv";
let tape=null;
for(const [v,cwd] of Object.entries(roots)){
  const h=git(cwd,"rev-parse","HEAD");
  assert.equal(git(cwd,"status","--porcelain"),"");
  headers[v]={head:h,csvDigest:hash(fs.readFileSync(path.join(cwd,dataFile)))};
}
assert(headers.pre.head.startsWith("826a777"));assert.notEqual(headers.post.head,headers.pre.head);
assert.equal(headers.pre.csvDigest,headers.post.csvDigest);
const results=[];
function run(v,track,arm,repeat){
  const cwd=roots[v],h=headers[v].head;
  assert.equal(git(cwd,"status","--porcelain"),"");assert.equal(git(cwd,"rev-parse","HEAD"),h);
  const id=[v,track,arm,repeat].join("-"),file=path.join(target,id);
  const args=["整仓仿真/cli/experiment-runner.cjs","--scenario=normal","--orders-csv="+dataFile,
    "--duration=600","--drain=120","--seed=20261111","--track="+track,"--out="+file+".json","--csv="+file+".csv"];
  if(track==="logical")args.push("--aa","--audit","--arm-a="+arm);
  else args.push("--abba","--arm-a=baseline","--arm-b=combined+04+eta2b");
  const res=cp.spawnSync(process.execPath,args,{cwd,encoding:"utf8",maxBuffer:20*1024*1024});
  fs.writeFileSync(file+".log",res.stdout+"\n"+res.stderr);
  if(res.error)throw res.error;
  assert.equal(res.status,0,id+": "+res.stderr.slice(0,400));
  assert.equal(git(cwd,"rev-parse","HEAD"),h);assert.equal(git(cwd,"status","--porcelain"),"");
  const q=JSON.parse(fs.readFileSync(file+".json","utf8"));
  assert.equal(q.provenance.gitHead,h);assert.equal(q.provenance.gitDirty,false);
  assert(q.workload.ordersCsv?.endsWith("CoPatrol_日常600秒包裹明细.csv"));
  assert.equal(q.runs[0].orders.length,146);
  if(!tape)tape=q.workload.orderSha256;
  assert.equal(q.workload.orderSha256,tape);
  if(track==="logical"){
    assert.equal(q.aa.diffPct,0);assert.equal(q.postAudits.length,1);
    assert.deepEqual(q.runs[0].orders,q.runs[1].orders);
    assert.deepEqual(q.runs[0].orders,q.postAudits[0].orders);
    assert(q.passed&&q.postAudits[0].audit.passed);
  }else{
    assert.equal(q.runs.length,4);
    assert.deepEqual(q.runs.map(x=>x.armSpec),["baseline","combined+04+eta2b","combined+04+eta2b","baseline"]);
    for(const x of q.runs){
      assert.equal(x.timing.instrumented,false);assert.equal(x.windows.hardConstraints.audited,false);
      if(v==="post")assert.equal(x.windows.hardConstraints.passed,null);
    }
    if(v==="post")assert.equal(q.passed,null);
  }
  const scores=q.runs.map(x=>({arm:x.armSpec,delivered:x.worldSummary.delivered,
    over300:x.windows.window300.late300+x.windows.window300.overdueUnfinished300,totalMs:x.timing.totalWallMs}));
  console.log(new Date().toISOString(),id,scores.map(x=>x.delivered).join("/"));
  results.push({v,track,arm,repeat,scores});
  fs.writeFileSync(path.join(target,"summary.json"),JSON.stringify({headers,tape,results},null,2)+"\n");
}
for(const k of ["baseline","combined+04+eta2b"])for(const v of versions)run(v,"logical",k,1);
// Wall-clock historical reproduction is intentionally disabled here.
