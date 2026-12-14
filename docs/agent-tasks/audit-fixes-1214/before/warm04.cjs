const {two}=require('./coexist.cjs'),{boot}=require('./trace.cjs');
function early(on){
 const x=two(on).replace('eta2b:true','eta2b:'+on).replace('w.time=270','w.time=285').replace('const history=[];',`
 const history=[]; const ag=c.agent(owner,[o,b],0), init=ag.state;
 // Single prewarm of native service geometry. No plan is installed.
 const seen=[];
 for(const dst of [o,b]){
  const port=w.portMap.get(dst===o?o.deliveryPortId:b.pickupPortId);
  const target={port,pickup:dst===b,order:dst,approach:M.portApproach(port)};
  const candidate=c.candidates(ag,init,w.time,performance.now()+200,[],target,true).next().value;
  if(!candidate)continue;
  const tr=candidate.trip;
  seen.push(w.canRechargeFrom(owner,tr,candidate.state.cargo,w.time+tr.seconds,owner.energy-w.predictEnergy(tr),performance.now()+200));
 }
 globalThis.why=[];
 `).replace('return {history,','return {seen,why,log04,history,');
 return x
}
module.exports={boot,cases:{warm04off2B:early(false),warm04on2B:early(true)}}
