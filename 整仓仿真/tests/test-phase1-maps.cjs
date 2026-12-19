"use strict";
const assert=require("node:assert/strict");
const {test}=require("node:test");
const run=require("../cli/experiment-runner.cjs");
run.loadEngine();
const standard="warehouse-l60x38",compact="warehouse-compact";
const clone=id=>structuredClone(WarehouseMapPacks.get(id));

test("Offline schema and polygon validation reject unexpected keys and the L-shaped cutout",()=>{
  const p=clone(standard);
  assert.equal(WarehouseMapPacks.validateSchema(p),true);
  assert.equal(WarehouseData.validateMapPack({...p,unknownKey:true}).valid,false);
  assert.equal(WarehouseData.validateMapPack({...p,routeLinks:[null]}).valid,false);
  assert.equal(WarehouseData.validateMapPack({...p,routeLinks:[{from:"NW",to:"N0",width:1,candidateOnly:true,via:[[44,9]]}]}).valid,true);
  for(const f of ["inputs","outputs","fleet","routeNodes","stagingBays"]){
    for(const point of [[55,4],[61,4]]){
      const map=clone(standard);
      if(f==="fleet")Object.assign(map.fleet[0],{x:point[0],y:point[1]});
      else if(f==="routeNodes")map.routeNodes[0]=[map.routeNodes[0][0],...point];
      else map[f][0].at=point;
      assert.equal(WarehouseData.validateMapPack(map).valid,false,f+" "+point);
    }
  }
});

test("15A lookup is map-bound, fresh per world, and usable on both built-in warehouses",()=>{
  try{
    for(const m of [standard,compact,standard]){
      run.reloadEngineForMap(m);
      const t=WarehouseStaticBudgetTable,api=WarehouseSimulation.energyDefer15A;
      assert.deepEqual(api.staleReasons(t),[]);
      assert(api.staleReasons({...t,versions:{...t.versions,mapHash:"wrong"}}).length);
      assert(api.staleReasons(WarehouseStaticBudgets.get(m===standard?compact:standard)).length);
      const make=()=>new WarehouseSimulation.World({...run.loadScenario("normal"),coordinationVariant:"combined",
        prefixHorizonS:30,budgetMode:"logical",nearbyDispatch:true,seed:20261111});
      const w=make();
      const initial=w.energyDefer15AStats.records.length;
      assert.equal(api.rowsFor(w),t.rows);
      w.advance(25,false);
      assert(w.energyDefer15AStats.lookupHit>0,m+" has no static hits");
      const fresh=make();
      assert.notEqual(fresh.energyDefer15AStats,w.energyDefer15AStats);
      assert.equal(fresh.energyDefer15AStats.records.length,initial);
      assert.notEqual(fresh.energyDefer15AStats.records,w.energyDefer15AStats.records);
    }
    const renamed=clone(standard);
    renamed.stagingBays[0].at[0]+=.01;
    run.reloadEngineForMap(renamed);
    assert.equal(globalThis.WarehouseStaticBudgetTable,null);
    assert.equal(WarehouseSimulation.energyDefer15A.rowsFor({time:0}),null);
  }finally{run.reloadEngineForMap(standard)}
});

test("Relay reads hub kinds rather than names and falls back when the map lacks a pair",()=>{
  try{
    const map=clone(standard);
    map.hubDocks.forEach(d=>d.id="custom-"+d.kind);
    for(const pack of [map,clone(compact)]){
      run.reloadEngineForMap(pack);
      const w=new WarehouseSimulation.World({...run.loadScenario("normal"),coordinationVariant:"combined",
        coordinationRelay:true,prefixHorizonS:30,budgetMode:"logical",nearbyDispatch:true});
      assert.equal(w.pending.has("H01-O"),false);
      if(pack===map){
        assert.equal(w.relay.inlet,"custom-hub-in");
        assert(w.pending.has("custom-hub-out"));
      }else{
        assert.equal(w.relay.enabled,false);
        assert.equal(w.relay.release(w.orders[0]),w.orders[0]);
        w.advance(12,false);
      }
    }
  }finally{run.reloadEngineForMap(standard)}
});

test("One directed origin search matches per-target reverse Dijkstra, including the ramp",()=>{
  for(const id of [compact,standard]){
    run.reloadEngineForMap(id);
    const M=WarehouseMotion,D=WarehouseData;
    for(const type of ["S","M","L"]){
      const origins=[D.stagingBays[0].at,...(id===standard?[[45,10.75],[46,10.75]]:[])];
      for(const from of origins){
        const field=M.staticRouteFrom(type,from);
        for(const to of [...origins,...D.stagingBays.map(h=>h.at)]){
          const forward=field(to),reference=M.staticRouteDistance(type,from,to);
          assert(forward===reference||Math.abs(forward-reference)<1e-6,
            JSON.stringify({id,type,from,to,forward,reference}));
        }
      }
      if(id===standard)assert(M.staticRouteFrom(type,origins[1])(origins[2])<M.staticRouteFrom(type,origins[2])(origins[1]));
    }
  }
});
