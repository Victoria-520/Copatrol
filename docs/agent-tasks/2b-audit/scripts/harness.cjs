'use strict';
// Isolated harness: load Windows engine + 04/2B asset into a vm context.
const F=require('node:fs'),P=require('node:path'),V=require('node:vm');
const ROOT=process.env.CP_IMPL||'/tmp/cp_run/impl';
const E=P.join(ROOT,'Windows已核引擎'), A=P.join(ROOT,'ETA2B/warehouse-04-eta2b.opt-in.js');
const src=f=>F.readFileSync(f,'utf8');
function boot(order='simLast'){
  const ctx=V.createContext({performance,TextEncoder,console,structuredClone,setTimeout});
  ctx.globalThis=ctx;
  const eng=['warehouse-data','motion','coordination','coordination-parking','coordination-score','coordination-dispatch','coordination-relay','coordination-world'];
  for(const f of eng)V.runInContext(src(P.join(E,f+'.js')),ctx,{filename:f});
  if(order==='simFirst'){V.runInContext(src(P.join(E,'simulation.js')),ctx,{filename:'simulation'});V.runInContext(src(A)+'\ninitWarehouse04();',ctx,{filename:'asset'});}
  else {V.runInContext(src(A)+'\ninitWarehouse04();',ctx,{filename:'asset'});V.runInContext(src(P.join(E,'simulation.js')),ctx,{filename:'simulation'});}
  return ctx;
}
module.exports={boot,src,ROOT};
