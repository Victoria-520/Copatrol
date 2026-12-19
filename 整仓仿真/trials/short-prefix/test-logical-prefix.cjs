"use strict";
const assert=require("node:assert/strict");
const fs=require("node:fs");
const vm=require("node:vm");
const path=require("node:path");
const {test}=require("node:test");
const engine=path.join(__dirname,"../../engine");
function fixture(speed){
  let wall=0;
  const page=vm.createContext({performance:{now:()=>wall+=speed},assert});
  for(const f of ["map-packs","warehouse-data","budget-clock","motion","coordination-parking","simulation"])
    vm.runInContext(fs.readFileSync(path.join(engine,f+".js"),"utf8"),page);
  for(const f of ["prefix-parking","prefix-transit","prefix-trial-engine"])
    vm.runInContext(fs.readFileSync(path.join(__dirname,f+".js"),"utf8"),page);
  return JSON.parse(vm.runInContext(
    'JSON.stringify(runPrefixTrial(["adaptive","32","617","24","west","1",".40","--prefix-seconds=30"],{assert,auditParking:initPrefixParking().auditParking,transitGuidance}))',page
  ));
}
test("short-prefix native fixture uses logical work, not the reporting clock",()=>{
  const a=fixture(1),b=fixture(1e5);
  assert.equal(a.budgetMode,"logical");
  assert.ok(a.logicalUnits>0);
  assert.ok(a.selections.length>0);
  assert.notEqual(a.schedule.wallMs,b.schedule.wallMs);
  assert.equal(a.schedule.timeouts,b.schedule.timeouts);
  const {schedule:sa,...ra}=a,{schedule:sb,...rb}=b;
  // setupMs is an explicitly measured report field; west has no timed setup.
  assert.deepEqual(ra,rb);
});
