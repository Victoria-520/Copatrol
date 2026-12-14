'use strict';
module.exports=function check(rows){
 const out=[],ok=(id,pass,why='')=>out.push({id,status:pass?'PASS':'FAIL',why});
 const near=(a,b)=>Math.abs(a-b)<1e-6;
 const armed=r=>r.observed?.some(e=>e.event==='seal'&&e.ready);
 const delivered=(r,id)=>r.out!=null&&r.trace?.filter(e=>e[2]==='delivery'&&e[1]===id&&e[4]===id&&e[5]===e[6]).length===1;
 for(const [id,r] of Object.entries(rows)){
  ok('runtime:'+id,!r.error&&!r.extra?.error,r.error||r.extra?.error||'');
  if(r.trace?.[0]?.length===7)ok('ownership:'+id,r.trace.every(e=>e[1]===e[4]&&(e[2]!=='delivery'||e[5]===e[6])));
 }
 for(const id of ['control','nativeOpen','nativeTree','tree','twoOptions','identity']){
  const r=rows[id];ok('publish:'+id,armed(r)&&r.writer===true&&r.quotes===1&&delivered(r,'Q1')&&near(r.out,23.302921291584823));
 }
 ok('one calendar',rows.identity.extra?.sameTable&&rows.identity.extra.donorParked&&rows.identity.extra.newParking&&rows.identity.extra.noConflict);
 ok('renewed locks',armed(rows.repeatedLock)&&rows.repeatedLock.extra.log.every(x=>x.plans[0].phase==='awaitingPrefix'&&x.status==='reserved')&&rows.repeatedLock.trace.length===0);
 ok('non-writable order retains donor',armed(rows.frozen)&&!rows.frozen.writer&&delivered(rows.frozen,'Q0'));
 ok('charge minimum',!rows.lowCharge.committed&&!rows.lowCharge.plan&&near(rows.lowCharge.before,rows.lowCharge.after));
 for(const id of ['same','cell','commitment','pickup','realBackupLock']){
  const r=rows[id];ok('prepared-veto:'+id,armed(r)&&r.writer===false&&delivered(r,'Q0')&&near(r.out,26.258093705377927));
 }
 for(const id of ['quoteTimeout','missing','noAltOut','noNativeOUT','differentPath','newPeerPath','triggerOff','disabled04','sharedBookings','alreadyStarted','backupActive','earlyTable']){
  const r=rows[id];ok('stock:'+id,!r.writer&&delivered(r,'Q0')&&near(r.out,26.258093705377927));
 }
 for(const id of ['alreadyStarted','stockEnergy','backupActive','noNativeOUT','triggerOff','disabled04'])ok('no-quote:'+id,rows[id].quotes===0);
 ok('stockBetter',rows.stockBetter.quotes===1&&!rows.stockBetter.writer&&delivered(rows.stockBetter,'Q1'));
 for(const id of ['owner','reassigned','battery','dest','fields']){
  const r=rows[id];ok('stale:'+id,armed(r)&&r.writer===false&&!r.extra?.first?.plans.some(p=>p.start!=null)&&r.trace.length===0&&r.deliveryCount===0);
 }
 ok('locked',armed(rows.locked)&&rows.locked.extra.first.plans[0].label==='LOCK'&&rows.locked.extra.oldEnd===4.5&&rows.locked.extra.log[0].at===4.5&&rows.locked.trace[0][0]>4.5);
 for(const id of ['late','expiry','crossed','expiryStock']){
  const r=rows[id];ok('veto-first:'+id,!r.extra.first.plans.some(p=>p.start!=null)&&r.trace?.length===2&&r.deliveryCount===1&&r.out>23.31);
 }
 ok('conflict during quote',rows.crossed.extra.baseConflict?.includes('X')&&rows.crossed.extra.same);
 ok('stock after hard deadline',delivered(rows.expiryStock,'Q0'));
 ok('onboard',!rows.onboard.quotes&&delivered(rows.onboard,'Q0'));
 ok('late scores',delivered(rows.oldLate,'Q1')&&delivered(rows.delayedStock,'Q1'));
 ok('already committed backup',rows.lockedCommit.extra.valid&&!rows.lockedCommit.writer&&delivered(rows.lockedCommit,'Q1'));
 for(const id of ['recoverDestination','recoverLock','recoverHandoff'])ok('resume:'+id,delivered(rows[id],id==='recoverHandoff'?'Q1':'Q0'));
 for(const id of ['atBay','atBayBlocked','atBayDependent','atBayOff']){
  const r=rows[id];ok('energy:'+id,r.commit===Number(id!=='atBayBlocked')&&r.calls.join()===(['atBay','atBayBlocked'].includes(id)?'1,0':'0,1'));
 }
 for(const id of ['current','beforeRelease','futureOff','futureOn','noRecovery']){
  const r=rows[id];ok('parking:'+id,r.unchanged&&r.committed===Number(id.startsWith('future'))&&(r.out!=null)===id.startsWith('future'));
 }
 for(const id of ['sameCharger','diffCharger']){
  const r=rows[id];ok('charger:'+id,r.stale?.includes('Q0')&&r.after>r.original&&!r.conflict.length&&r.charged===2);
 }
 const e=rows.energyTravel;
 ok('critical arrival',e.withWait<10&&!e.committed&&e.log[0].prepared&&e.detail.reject==='chargeUnconfirmed');
 ok('waiting debit',e.charge&&e.wait>0&&near(e.after-e.beforeStart,e.wait*.003)&&near(e.metered,e.arrivalWithWait));
 ok('no dock',rows.energyNoSlot.commit===0);
 ok('no double debit',near(rows.elapsed.predicted,.03)&&near(rows.elapsed.start-rows.elapsed.left,.99*.003)&&near(rows.elapsed.left-rows.elapsed.after,.03));
 ok('04 coexistence',rows.pairOff.bound04&&rows.pairOn.bound04&&!rows.pairOff.bound2&&rows.pairOn.bound2&&rows.pairOff.lockSame&&rows.pairOn.lockSame&&rows.pairOff.delivered===2&&rows.pairOn.delivered===2);
 for(const prefix of ['same','base_stockDirect']){
  const a=rows[prefix==='same'?'sameOn':prefix],b=rows[prefix+'Off'];
  ok('penalty:'+prefix,a.delivered===2&&b.delivered===2&&a.calendar&&b.calendar&&near(a.penalty,b.penalty)&&near(a.penalty,1203.489510015068));
 }
 const a=rows.secondOn,b=rows.secondOff;
 ok('second-only',a.stats?.second===1&&a.stats.selected===1&&a.bookingDigest===b.bookingDigest&&a.actual[0][2]===b.actual[0][2]&&a.actual[2][2]<b.actual[2][2]&&a.trace.length===6&&a.calls.map(r=>r.quotes.length).join()===b.calls.map(r=>r.quotes.length).join());
 const penalty=x=>Math.min(10,x)+2*Math.max(0,Math.min(x,15)-10)+3*Math.max(0,Math.min(x,60)-15)+5*Math.max(0,Math.min(x,120)-60)+8*Math.max(0,x-120)+10*Math.min(1,Math.max(0,(x-2)/3));
 const points=x=>[1,2].reduce((s,i)=>s+penalty(Math.max(0,x.actual[i][2]-[0,386,393][i]-300)),0);
 ok('second penalty',points(a)<points(b),JSON.stringify([points(b),points(a)]));
 ok('incomplete cross-batch',JSON.stringify(rows.old5.actual)===JSON.stringify(rows.old5off.actual));
 ok('service independently recovers',JSON.stringify(rows.bothOn.actual)===JSON.stringify(rows.onlyAtService.actual)&&rows.onlyAtService.stats.selected===0);
 ok('incomplete pair rollback',rows.pairBlocked.same&&rows.pairBlocked.noPlan&&rows.pairBlocked.decision==='keep-original');
 ok('direct trial rollback',rows.pairPreview.same&&rows.pairPreview.noPlan&&rows.pairPreview.reason==='no-single-out-to-rescue');
 ok('world re-init',rows.reinit0.writer&&!rows.reinit1.writer&&rows.reinit2.writer&&!rows.reinit3.controller&&!rows.reinit4.writer);
 for(const id of ['nativeOff','nativeOn','clockTree','base_plainCombined'])ok('native clock:'+id,rows[id].delivered===1&&rows[id].list.length===2);
 return out;
};
if(require.main===module){
 const data=JSON.parse(require('node:fs').readFileSync(process.argv[2],'utf8'));
 const r=module.exports(data.cases),bad=r.filter(x=>x.status!=='PASS');
 console.log(r.length,'checks, failures:',bad);if(bad.length)process.exitCode=1;
}
