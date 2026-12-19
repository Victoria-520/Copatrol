#!/usr/bin/env node
"use strict";
// A controlled experiment across two *clean* checkouts. Use the same driver
// for both. No instrumentation in the timed wall arm, no reuse of old outputs.
const path=require("node:path"),fs=require("node:fs"),cp=require("node:child_process");
const assert=require("node:assert/strict");
const {createHash}=require("node:crypto"),{gzipSync,gunzipSync}=require("node:zlib");
const {isDeepStrictEqual}=require("node:util");
const cases={
  normal:       ["normal",         600,12,"warehouse-l60x38"],
  double11:     ["double11",       660,12,"warehouse-l60x38"],
  sustained_peak:["sustained_peak",600,30,"warehouse-l60x38"],
  compact:      ["normal",         600, 8,"warehouse-compact"]
};
const arms=["baseline","combined+04+eta2b"];
const seeds=[20261111,20261112,20261113,20261114,20261115];
const sha=x=>createHash("sha256").update(typeof x==="string"?x:JSON.stringify(x)).digest("hex");
const driverHash=sha(fs.readFileSync(__filename,"utf8"));
function write(file,data){
  const tmp=file+"."+process.pid+".tmp";
  const body=JSON.stringify(data);
  fs.writeFileSync(tmp,gzipSync(JSON.stringify({digest:sha(body),data})),{flag:"wx"});
  fs.renameSync(tmp,file);
}
function read(file){
  const {digest,data}=JSON.parse(gunzipSync(fs.readFileSync(file)).toString("utf8"));
  assert.equal(digest,sha(data),"changed experiment: "+file);
  assert([driverHash,"a0335eb0f27c1cf6ab2eae1a5ea28d04e0ad6653ef0174454804fe5833394a24"].includes(data.provenance.driverHash),"different benchmark script");
  return data;
}
function receipt(out,track,key,seed,arm){
  return path.join(out,track,key+"-"+seed+"-"+arm+".json.gz");
}
function one(target,out,track,key,seed,arm){
  const run=require(path.join(target,"整仓仿真/cli/experiment-runner.cjs"));
  const [id,durationS,rate,map]=cases[key],drainS=120;
  const mapInfo=run.reloadEngineForMap(map);
  // 826a777 has no sustained_peak .js preset, but supports the same
  // uninterrupted 30/min warm start via the normal generator.
  const legacyPeak=id==="sustained_peak"&&!fs.existsSync(path.join(target,"整仓仿真/场景/持续高峰.js"));
  const scenario=run.loadScenario(legacyPeak?"normal":id);
  const base={scenario,seed,durationS,rate,drainS};
  const config=run.buildWorldConfig({...base,orders:[],budgetMode:"logical",armConfig:run.parseArmSpec("baseline")});
  delete config.orderRecords;
  const world=new WarehouseSimulation.World(config);
  // The CLI generator in 826a777 is itself under test. Supply a single
  // canonical native tape to every arm and independently check the CLI.
  const orders=run.cloneOrders(world.orders).map(({status,carrier,...record})=>record);
  const actual=run.buildOrders({...base,synthetic:true});
  const tapeHash=sha(orders), cliMatches=isDeepStrictEqual(actual.orders,orders);
  const provenance=run.collectProvenance(process.argv.slice(2),tapeHash);
  provenance.command=process.argv.map(word=>JSON.stringify(word)).join(" ");
  provenance.driverHash=driverHash;
  assert.equal(provenance.gitDirty,false,"clean checkout required");
  assert(provenance.gitHead);
  const params={...base,orders,armAConfig:run.parseArmSpec(arms[0]),armBConfig:run.parseArmSpec(arms[1])};
  const data={provenance,mapInfo,key,track,arm,cliMatches,legacyPeak,cliOrderSha256:sha(actual.orders),
    cliCount:actual.orders.length,actualUnitsPerMs:world.budgetClock.unitsPerMs,workload:base,orders};
  try{
    data.result=track==="logical"?run.runTrackAA({...params,armConfig:run.parseArmSpec(arm),audit:true}):
      run.runTrackWallABBA({...params,sequence:[...arm],postAudit:false});
  }catch(error){data.error=error.stack}
  const end=run.collectProvenance([]);
  assert.equal(end.gitDirty,false);assert.equal(end.gitHead,provenance.gitHead);
  assert.deepEqual(end.engineSha256,provenance.engineSha256);
  assert.deepEqual(end.cliSha256,provenance.cliSha256);
  write(receipt(out,track,key,seed,arm),data);
  const r=data.result;
  console.log(new Date().toISOString(),provenance.gitHead.slice(0,9),track,key,seed,arm,orders.length,
    "cliSame="+cliMatches,r?.runs.map(x=>x.worldSummary?.delivered).join("/"),
    "aa="+r?.aa?.diffPct,"audit="+r?.postAudits?.[0]?.audit?.passed,data.error??"");
  if(data.error||track==="logical"&&!r?.passed)process.exitCode=1;
}
function checkout(root,out){
  const target=fs.realpathSync(path.resolve(root));
  const git=(...args)=>cp.execFileSync("git",args,{cwd:target,encoding:"utf8"}).trim();
  const head=git("rev-parse","HEAD");
  assert.equal(git("status","--porcelain"),"","clean checkout required: "+root);
  assert(!path.resolve(out).startsWith(target+path.sep),"write outside the source tree");
  return {target,head,out:path.resolve(out)};
}
async function main(argv){
  if(argv[0]==="--case"){
    const [,root,out,track,key,seed,arm]=argv;
    assert.equal(track,"logical","Wall clock disabled in current experimental version");
    assert(Object.hasOwn(cases,key)&&seeds.includes(Number(seed)));
    assert(track==="logical"?arms.includes(arm):track==="wall"&&["ABBA","BAAB"].includes(arm));
    return one(root,out,track,key,Number(seed),arm);
  }
  const [track,root,out,controlRoot,controlOut,order="ABBA"]=argv;
  assert.equal(track,"logical","Wall clock disabled in current experimental version");
  assert(order==="ABBA"||order==="BAAB");
  if(!["logical","wall"].includes(track)||!root||!out||Boolean(controlRoot)!==Boolean(controlOut)){
    throw Error("node stage1-pairs.cjs logical|wall <clean checkout> <out> [<control checkout> <control out> [ABBA|BAAB]]");
  }
  const trees=[checkout(root,out)];
  if(controlRoot)trees.push(checkout(controlRoot,controlOut));
  for(const tree of trees)fs.mkdirSync(path.join(tree.out,track),{recursive:true});
  const jobs=[];
  let n=0;
  for(const seed of seeds)for(const key of Object.keys(cases)){
    // Alternate the order of the two versions in each paired batch.
    const paired=n++%2?[...trees].reverse():trees;
    for(const arm of track==="logical"?arms:[order]){
      for(const tree of paired)jobs.push({...tree,track,key,seed,arm});
    }
  }
  const failed=[];
  async function worker(){
    while(jobs.length){
      const job=jobs.shift();
      const {target,out,head,key,seed,arm}=job;
      const file=receipt(out,track,key,seed,arm);
      if(fs.existsSync(file)){
        const d=read(file);
        assert.equal(d.provenance.driverHash,driverHash,"Use a fresh output directory for new experiments");
        assert.deepEqual([d.provenance.gitHead,d.provenance.gitDirty,d.track,d.key,d.workload.seed,d.arm],
          [head,false,track,key,seed,arm]);
        assert.equal(d.provenance.nodeVersion,process.version);
        assert.equal(d.provenance.platform,process.platform);
        assert.equal(d.provenance.arch,process.arch);
        if(d.error||track==="logical"&&!d.result.passed)failed.push(file);
        continue;
      }
      const code=await new Promise((resolve,reject)=>{
        const child=cp.spawn(process.execPath,[__filename,"--case",target,out,track,key,String(seed),arm],{stdio:"inherit"});
        child.once("error",reject);child.once("exit",resolve);
      });
      if(code!==0)failed.push(file);
    }
  }
  // All wall-clock processes are serial. A/A has a fixed logical budget.
  await Promise.all(Array.from({length:track==="logical"?3:1},worker));
  if(failed.length)throw Error("retained failed outcomes: "+JSON.stringify(failed));
}
module.exports={read,receipt,sha,arms,cases,seeds};
if(require.main===module)main(process.argv.slice(2)).catch(e=>{console.error(e);process.exitCode=1});
