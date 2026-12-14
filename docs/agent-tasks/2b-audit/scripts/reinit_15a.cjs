'use strict';
// Repro: 15A state (records, byVehicle, lastDefer) lives on the loaded engine,
// not on a World; a second World in the same Worker realm inherits it.
const {boot,src,ROOT}=require('./harness.cjs');const V=require('node:vm'),P=require('node:path');
const ctx=boot('simLast');const rig=src(P.join(ROOT,'ETA2B/scheduler-fixture.js'));
const snap=()=>V.runInContext(`(()=>{const s=WarehouseSimulation.energyDefer15A.stats;return {records:s.records.length,byVehicle:Object.keys(s.byVehicle),lastDefer:JSON.stringify(s.lastDefer)};})()`,ctx);
const rows=[];
rows.push({at:'fresh realm',...snap()});
for(const [k,warm] of [['run1 eta2b actual',true],['run2 new World, same realm',true]]){
 ctx.fixtureWarm2b=warm;ctx.fixtureMutate2b=false;
 const r=V.runInContext(rig,ctx);rows.push({at:k,writer:r.writer,out:r.out,...snap()});
}
console.log(JSON.stringify(rows,null,1));
