#!/usr/bin/env node
"use strict";
// A new, order-reversed wall replication. The ABBA receipts remain untouched.
// Only the order and output labels change. The scheduler and recorded tapes do not.
const path=require("node:path"),fs=require("node:fs");
const assert=require("node:assert/strict");
const loc=path.join(__dirname,"stage1-pairs.cjs");
const src=fs.existsSync(loc)?loc:path.join(process.cwd(),"整仓仿真/scripts/stage1-pairs.cjs");
const {read,receipt,arms,cases,seeds,sha}=require(src);
const {verifyBatch,metrics}=require("./stage1-summary.cjs");
const [mode,root,oldPath]=process.argv.slice(2);
const help="node stage1-mirror.cjs run <new-folder> <826a777> <corrected> | verify <evidence root> <analysis folder>";
if(!root||!oldPath)throw Error(help);
if(mode==="run"){
  throw Error("Historical wall-clock reproduction disabled; verify existing receipts only");
}else if(mode==="verify"){
  verify(path.resolve(root),path.resolve(oldPath));
}else throw Error(help);
function verify(parent,out){
  const mirror=path.join(parent,"mirror"),original=path.join(parent,"paired");
  const rounds=[],groups=[],pairs=[],drivers={ABBA:new Set(),BAAB:new Set()};
  const ref=JSON.parse(fs.readFileSync(path.join(out,"summary.json"),"utf8"));
  assert.equal(ref.scope,"logical-and-wall");
  const mean=a=>a.reduce((s,n)=>s+n,0)/a.length;
  const med=a=>{const b=a.slice().sort((x,y)=>x-y);return (b[b.length/2-1]+b[b.length/2])/2};
  function sample(g){
    assert(g.length===2||g.length===4||g.length===10||g.length===20);
    const ns=g.map(x=>x.delivered);
    return {delivered:mean(ns),over300:mean(g.map(x=>x.over300)),msMedian:med(g.map(x=>x.totalMs)),
      range:Math.max(...ns)-Math.min(...ns)};
  }
  for(const key of Object.keys(cases))for(const seed of seeds)for(const v of ["pre","post"]){
    const a=read(receipt(path.join(original,v),"wall",key,seed,"ABBA"));
    const f=receipt(path.join(mirror,v),"wall",key,seed,"BAAB");
    const b=read(f);
    drivers.ABBA.add(a.provenance.driverHash);drivers.BAAB.add(b.provenance.driverHash);
    assert.equal(b.provenance.gitHead,ref.heads[v]);
    for(const k of ["gitHead","gitDirty","orderSha256","engineSha256","cliSha256","nodeVersion","platform","arch","osRelease","cpuModel","logicalCpus"]){
      assert.deepEqual(b.provenance[k],a.provenance[k],k);
    }
    for(const k of ["orders","workload","mapInfo","cliOrderSha256"])assert.deepEqual(a[k],b[k],k);
    for(const batch of [a,b]){
      verifyBatch(batch,v,"wall",key,seed,batch===a?"ABBA":"BAAB");
      for(const [index,x] of batch.result.runs.entries()){
        assert.equal(x.timing.instrumented,false);assert.equal(x.windows.hardConstraints.audited,false);
        const m=metrics(x.orders,x.config.totalS);
        rounds.push({key,seed,arm:x.armSpec,v,sequence:batch.arm,index:index+1,delivered:m.delivered,over300:m.over300,
          totalMs:x.timing.totalWallMs,recordsHash:sha(x.orders)});
      }
    }
  }
  assert.equal(rounds.length,320);
  for(const key of Object.keys(cases))for(const arm of arms){
    const g=rounds.filter(x=>x.key===key&&x.arm===arm);
    const select=(arr,v,seq)=>arr.filter(x=>x.v===v&&(!seq||x.sequence===seq));
    const compare=(arr,seq)=>{
      const pre=sample(select(arr,"pre",seq)),post=sample(select(arr,"post",seq));
      return {pre,post,deltaDelivered:post.delivered-pre.delivered,deltaOver300:post.over300-pre.over300,
        sign:Math.sign(pre.over300-post.over300)||Math.sign(post.delivered-pre.delivered)};
    };
    const changes=g=>({ABBA:compare(g,"ABBA"),BAAB:compare(g,"BAAB"),together:compare(g)});
    const sub=seeds.map(seed=>{
      const rows=g.filter(x=>x.seed===seed),result=changes(rows);
      return {key,arm,seed,...result,opposite:result.ABBA.sign*result.BAAB.sign<0,
        oldUnique:new Set(select(rows,"pre").map(x=>x.recordsHash)).size,
        newUnique:new Set(select(rows,"post").map(x=>x.recordsHash)).size};
    });
    groups.push({key,arm,...changes(g),oppositeSeeds:sub.filter(x=>x.opposite).length,
      repeatableSeeds:sub.filter(x=>x.newUnique===1).length,maxSpreadPost:Math.max(...sub.map(x=>x.together.post.range))});
    pairs.push(...sub);
  }
  assert.equal(drivers.ABBA.size,1);assert.equal(drivers.BAAB.size,1);
  const result={heads:ref.heads,drivers:{ABBA:[...drivers.ABBA][0],BAAB:[...drivers.BAAB][0]},groups,pairs,rounds};
  fs.writeFileSync(path.join(out,"mirror.json"),JSON.stringify(result,null,2)+"\n");
  console.table(groups.map(x=>({key:x.key,arm:x.arm,ABBA:x.ABBA.deltaDelivered,BAAB:x.BAAB.deltaDelivered,
    flip:x.oppositeSeeds,maxSpreadPost:x.maxSpreadPost})));
  console.log("Verified 160 new BAAB wall runs against 160 primary ABBA runs.");
}
