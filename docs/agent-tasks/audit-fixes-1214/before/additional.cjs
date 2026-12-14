const {boot,rig,cases:old,engine,base}=require('./run.cjs'),{setup,small}=require('./other.cjs'),{two}=require('./coexist.cjs'),{probe}=require('./stress.cjs');
function native(on,tree){return setup.replace('eta2b:true','eta2b:'+on).replace('coordinationJointTree:false','coordinationJointTree:'+tree).replace('c.probeBlockers=()=>[];','')+`
 const list=[], fn=w.complete,run=w.planDeliveryEnd;
 const quota=[];w.planDeliveryEnd=function(v,...args){const result=run.apply(this,arguments);quota.push({id:v.id,at:w.time,out:result?.booking.start+result?.trip.events.find(e=>e.done?.kind==='delivery')?.t1});return result};
 w.complete=function(v,d){if(d)list.push([this.time,v.id,d.kind,d.order?.id]);return fn.apply(this,arguments)};
 w.nextSchedule=w.time;w.advance(60,false);return {quota,list,status:o.status,delivered:w.metrics.delivered,out:o.deliveredAtS,commits:c.metrics.committedPrefixes,activated:!!c[Symbol.for('copatrol.eta2b.closed-pair.v1')],twoB:c.twoBAudit?.length??0}
 })()`}
const charges=small+`
 const [a,b]=w.robots;a.energy=b.energy=26;
 function check(da,db){const x=w.buildCharge(a,da,true),y=w.buildCharge(b,db,true);if(!x.valid||!y.valid)return;
 const bx=w.findBooking(a,x),by=w.findBooking(b,y);if(!bx||!by)return;
 const tmp=new M.Reservations();tmp.add(bx.pathEntries,bx.start,a.id);
 const hits=by.pathEntries.filter(e=>tmp.overlappingOwners([e],by.start,b.id).size);
 return {x,y,bx,by,ids:[da.id,db.id],hits:hits.length,keys:hits.flatMap(e=>e.keys).slice(0,12)}}
 const tryPairs=D.charges.flatMap(da=>D.charges.map(db=>check(da,db))).filter(x=>x?.hits>0);
 const q=tryPairs.find(x=>(x.ids[0]===x.ids[1])===SAME_DOCK);
 if(!q)return {noCase:true,possible:tryPairs.map(x=>x.ids)};
 w.commitBooking(a,q.x,q.ids[0],q.bx);
 const stale=[...w.bookings.overlappingOwners(q.by.pathEntries,q.by.start,b.id)];
 const fresh=w.findBooking(b,q.y),conflict=fresh?[...w.bookings.overlappingOwners([...fresh.pathEntries,...fresh.parking],fresh.start,b.id)]:null;
 if(fresh){w.commitBooking(b,q.y,q.ids[1],fresh);w.nextSchedule=Infinity;w.advance(Math.max(a.plan.until,b.plan.until),false)}
 return {docks:q.ids,hits:q.hits,keys:q.keys,original:q.by.start,stale,after:fresh?.start,conflict,charged:w.metrics.charges}
 })()`;
const cases={nativeOff:native(false,false),nativeOn:native(true,false),nativeTree:native(true,true),sameCharger:charges.replace('SAME_DOCK','true'),diffCharger:charges.replace('SAME_DOCK','false'),off04:probe(old.normal.replace('eta2b:true','eta2b:false').replace('c.schedule();\nconst winning','c.schedule();\nconst winning')),
 newLease:probe(rig('newLease',`receiver.nextPlanPending=true;receiver.orderIds.push('other');`)),
 lockedCommit:probe(rig('lockedCommit',`const edit={kind:'reassign',donor:owner,vehicle:receiver,order:o,orders:[o]};
 const tr=w.buildDelivery(receiver,[o],false),p=w.prepareDeliveryPrefix(receiver,tr,tr.events.length,[o],{joint:true,dispatchEdit:edit,exactStart:w.time,horizonS:40,deadlineMs:ctx.deadlineMs});
 extra.valid=!!p;if(p)w.acceptDeliveryPrefix(receiver,[o],p);`).replace('eta2b:true','eta2b:true,coordinationOnlineDispatch:true')),
};
module.exports={boot,cases,native}
