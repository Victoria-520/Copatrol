#!/usr/bin/env node
"use strict";
// Explanatory control only. Does the historical reverse parking estimate
// restore 826a777's outputs on an otherwise corrected build?
const path=require("node:path"),fs=require("node:fs"),assert=require("node:assert/strict");
const root=process.cwd();
const file=path.join(__dirname,"stage1-pairs.cjs");
const {sha,read,receipt,arms,cases,seeds}=require(fs.existsSync(file)?file:path.join(root,"整仓仿真/scripts/stage1-pairs.cjs"));
const runner=require(path.join(root,"整仓仿真/cli/experiment-runner.cjs"));
const {comparePerOrderDiff}=require(path.join(root,"整仓仿真/cli/warehouse-score.cjs"));
const [parent,out,key,s]=process.argv.slice(2),seed=Number(s),arm=arms[1];
assert(Object.hasOwn(cases,key)&&seeds.includes(seed));
const [pre,post]=["pre","post"].map(dir=>read(receipt(path.join(parent,dir),"logical",key,seed,arm)));
assert.deepEqual(pre.orders,post.orders);assert(pre.result.passed&&post.result.passed);
const current=runner.collectProvenance(process.argv.slice(2),sha(post.orders));
assert.equal(current.gitDirty,false);
assert.equal(current.gitHead,post.provenance.gitHead);
assert.deepEqual(current.engineSha256,post.provenance.engineSha256);
assert.deepEqual(current.cliSha256,post.provenance.cliSha256);
const map=runner.reloadEngineForMap(post.mapInfo.mapId);assert.equal(map.mapSha256,post.mapInfo.mapSha256);
const M=WarehouseMotion,forward=M.staticRouteFrom;
let count=0,x;
try{
  // Same narrow diagnostic hook as in the archive compatibility test. Only
  // reverse the bay ranking estimate. Keep feasibility and booking untouched.
  M.staticRouteFrom=(type,origin)=>bay=>{
    count++;
    return M.staticRouteDistance(type,bay,origin);
  };
  x=runner.runSingleExperiment({...post.workload,orders:post.orders,runId:"old-ranking-only",track:"logical",
    armConfig:runner.parseArmSpec(arm),audit:true,auditStepS:2});
}finally{M.staticRouteFrom=forward}
function cmp(control){
  const a=control.result.runs[0],diff=comparePerOrderDiff(a.orders,x.orders,{epsilon:0});
  return {sameAll:sha(a.orders)===sha(x.orders),diffOut:diff.diffOrders,diffPick:diff.pickupDiffOrders,
    delivered:a.worldSummary.delivered,violations300:a.windows.window300.late300+a.windows.window300.overdueUnfinished300};
}
const result={key,seed,pre:cmp(pre),post:cmp(post),gitHead:current.gitHead,gitDirty:current.gitDirty,
  condition:"diagnostic: restore reverse parking cost only",count,orderSha256:current.orderSha256,run:x};
fs.mkdirSync(out,{recursive:true});
fs.writeFileSync(path.join(out,key+"-"+seed+".json"),JSON.stringify(result,null,2)+"\n",{flag:"wx"});
assert(x.audit.passed&&x.windows.hardConstraints.passed);
assert.equal(runner.collectProvenance([]).gitHead,current.gitHead);
assert.equal(runner.collectProvenance([]).gitDirty,false);
console.log(key,seed,"rankings",count,"pre/diagnostic/post",result.pre.delivered,x.worldSummary.delivered,
  result.post.delivered,"same as pre",result.pre.sameAll,"different OUT",result.pre.diffOut);
