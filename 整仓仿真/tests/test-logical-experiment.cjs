"use strict";
const assert=require("node:assert/strict"),{test}=require("node:test");
const {run}=require("../cli/experiment-runner.cjs");
test("native Worker joint short same workload ignores speed of wall clock",async()=>{
 let a=0,b=0;
 const cfg={seconds:12,seed:617,rate:30,mode:"combined"};
 const x=await run({...cfg,wallNow:()=>++a});
 const y=await run({...cfg,wallNow:()=>b+=50000});
 assert.equal(x.horizonS,40);assert.equal(x.roundBudgetMs,200);
 assert.ok(x.budget.units>0);assert.notEqual(x.wallMs,y.wallMs);
 assert.equal(x.orderTapeSha256,y.orderTapeSha256);
 assert.equal(x.stateSha256,y.stateSha256);
 assert.deepEqual(x.budget,y.budget);
 assert.equal(x.actual.orders.length>0,true);
});
test("native Worker direct initializes with logical budget",async()=>{
 const x=await run({seconds:1,seed:619,mode:"baseline",rate:1});
 assert.equal(x.budget.mode,"logical");
});
test("must not enter any wall-budget track",async()=>{
 await assert.rejects(run({budgetMode:"wall"}),/Wall budgets/);
});
