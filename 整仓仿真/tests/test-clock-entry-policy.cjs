"use strict";
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process'),os=require('node:os');
const runner=require('../cli/experiment-runner.cjs');
runner.loadEngine();
test('native engine default is logical, rejects wall and invalid mode even with web flag on Node',()=>{
 const B=WarehouseBudgetClock;
 assert.equal(B.createBudgetClock().mode,'logical');
 assert.equal(B.activeClock().mode,'logical');
 for(const config of [{budgetMode:'wall'},{budgetMode:'wall',webWallClock:true},{budgetMode:'typo'}])
  assert.throws(()=>B.createBudgetClock(config),/wall-clock|invalid budgetmode/i);
 const w=new WarehouseSimulation.World({...runner.loadScenario('normal'),orderRecords:[],durationS:1});
 assert.equal(w.budgetClock.mode,'logical');assert.equal(w.scenario.budgetMode,'logical');
 assert.throws(()=>new WarehouseSimulation.World({...w.scenario,budgetMode:'wall'}),/web-demo only/);
});
test('CLI rejects wall flags before creating a checkpoint; benchmark rejects wall',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'copatrol-clock-'));
 try {
 const out=path.join(dir,'bad.json');
 for(const flags of [['--track=wall'],['--abba'],['--sequence=A,B'],['--post-audit']]){
   const r=cp.spawnSync(process.execPath,[path.join(__dirname,'../cli/experiment-runner.cjs'),...flags,'--out='+out],{encoding:'utf8'});
   assert.notEqual(r.status,0); assert.match(r.stderr,/require logical clock/); assert(!fs.existsSync(out));
 }
 const r=cp.spawnSync(process.execPath,[path.join(__dirname,'../cli/benchmark-warehouse.cjs'),'baseline','--budget-mode=wall'],{encoding:'utf8'});
 assert.notEqual(r.status,0);assert.match(r.stderr,/require logical clock/);
 } finally{fs.rmSync(dir,{recursive:true,force:true})}
});
test('GUI report refuses known different clock modes, labels old unmarked data',()=>{
 const ui=require('../web/view.js');const make=mode=>({schemaVersion:'copatrol-report-v1',config:mode?{budgetMode:mode}:{},summary:{},orders:[]});
 assert.throws(()=>ui.compareDiagnosticReports(make('logical'),make('wall')),/预算时钟不同/);
 assert.match(ui.compareDiagnosticReports(make('logical'),make()).clockWarning,/未标注/);
 assert.equal(ui.compareDiagnosticReports(make('logical'),make('logical')).clockWarning,'');
});
