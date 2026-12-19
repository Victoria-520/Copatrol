"use strict";
// This is a record of a specific clean revision, not a promise of future throughput.
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const {createHash}=require("node:crypto");
const read=name=>JSON.parse(fs.readFileSync(path.join(__dirname,"../cli/baselines/stage1-e57e2d6",name+".json"),"utf8"));
const recorded=read("summary");
const checks=read("independent");
const keys=["normal","double11","sustained_peak","compact"];
const seedList=[20261111,20261112,20261113,20261114,20261115];
test("Phase 1 archive covers the full paired grid without inflating sample counts",()=>{
  assert.equal(recorded.scope,"logical-and-wall");
  assert.deepEqual(recorded.heads,{pre:"826a777b467436e460ac0fb35c25bbc9a42623e8",post:"e57e2d6418af659e05bd087b66d3b8e191cba4f8"});
  assert.deepEqual(checks.heads,recorded.heads);
  assert.equal(checks.driverHash,recorded.environment.at(-1));
  assert.equal(checks.receiptCount,160);assert.equal(checks.scoredRuns,400);
  assert.equal(checks.streams,20);assert.equal(checks.actualOrders,4259);
  assert.equal(checks.unauditedPasses.post,0);
  assert.equal(recorded.comparison.length,16);
  assert.equal(recorded.groups.length,32);
  assert.equal(recorded.paired.length,80);
  for(const track of ["logical","wall"])for(const key of keys)for(const arm of ["D","A"]){
    const matches=g=>g.track===track&&g.key===key&&g.arm===arm;
    const pairs=recorded.paired.filter(matches);
    const c=recorded.comparison.filter(matches);
    assert.equal(c.length,1);
    assert.deepEqual(pairs.map(x=>x.seed).sort(),seedList);
    const rows=recorded.groups.filter(matches);
    assert.equal(rows.length,2);
    for(const revision of ["pre","post"]){
      const g=rows.find(x=>x.revision===revision);
      assert.equal(g.nSeeds,5);assert.equal(g.runs,track==="logical"?5:10);
      assert.equal(g.delivered,c[0][revision+"Delivered"]);
      assert.equal(g.over300,c[0][revision+"Over300"]);
      assert(Math.abs(g.arrived-g.delivered-g.backlog)<1e-7);
      assert(Math.abs(g.pending+g.reserved+g.onboard-g.backlog)<1e-7);
    }
    const independent=checks.groups.find(g=>g.round===(track==="wall"?"ABBA":"logical")&&g.key===key&&g.arm===arm);
    assert.deepEqual([c[0].win,c[0].tie,c[0].loss],independent.end);
  }
});
test("Archive keeps wall runs uncertified and the production trace distinct from the old parking control",()=>{
  const mirror=read("mirror"),supplement=read("supplement"),trace=read("trace180");
  assert.deepEqual(mirror.heads,recorded.heads);assert.deepEqual(supplement.heads,recorded.heads);
  assert.equal(mirror.groups.length,8);assert.equal(mirror.rounds.length,320);
  for(const a of recorded.audits){
    assert.equal(a.logicalPairs,40);
    assert.equal(a.ordersComparedWithRepeat,8518);
    assert.equal(a.snapshots,14740);
    assert.equal(a.wallRuns,80);
    if(a.revision==="post")assert.equal(a.rawUnauditedGreen,0);
  }
  assert.equal(trace.head,recorded.heads.post);assert.equal(trace.gitDirty,false);
  assert.equal(trace.tape,supplement.frozen180.sha);
  const digest=createHash("sha256").update(JSON.stringify(trace.orders)).digest("hex");
  assert.equal(digest,supplement.frozen180.scoreDigest);
  assert.equal(trace.delivered,trace.orders.filter(x=>x.deliveredAtS!=null).length);
  const plain=read("plain");
  assert.deepEqual(plain.filter(x=>x.track==="logical"&&x.logicalAudit).map(x=>x.seed),seedList);
  assert.equal(plain.filter(x=>x.track==="wall"&&x.logicalAudit===null).length,20);
});
