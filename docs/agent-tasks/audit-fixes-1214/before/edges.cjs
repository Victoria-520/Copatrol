const {boot,rig,cases:old,rep,engine}=require('./run.cjs'),{setup,energy}=require('./other.cjs'),{two,recovery,validity}=require('./coexist.cjs'),{probe}=require('./stress.cjs');
const bay=x=>x.replace('w.scenario.verifiedPrefixHolds=holds;', 'holds[0].at=[3.9,5.6];holds[0].heading="east";w.scenario.verifiedPrefixHolds=holds;');
function future(on,mode){
 let x=recovery(on,mode).replace('e.t0>0','e.t0>0');
 x=x.replace('const result=c.recoverFutureParking',`
 let info=[],f=w.prepareDeliveryPrefix;w.prepareDeliveryPrefix=function(...args){args[4].onReject=m=>info.push(m);return f.apply(this,args)};
 const cand=c.candidates;c.candidates=function*(...args){for(const a of cand.apply(this,args)){info.push([a.durationS,[...book.overlappingOwners([...a.entries,...a.parking],w.time,owner.id)]]);yield a}};
 const result=c.recoverFutureParking`).replace('return {ordinary:','return {info,box:obstacle.box,ordinary:');
 return x
}
const ready= x=>bay(x).replace('return {calls,','return {reason:stat.records.at(-1)?.reasons,endpoint:t.point,calls,');
const cases={atBay:ready(validity(false,false)),atBayBlocked:ready(validity(false,true)),atBayDependent:ready(validity(true,false)),
 atBayOff:ready(validity(false,false)).replace('const stat=', 'w.scenario.energyDefer15A=false;const stat='),
 obstacle:future(true,'future'),obstacleBay:bay(future(true,'future')),
 pairOff:two(false).replace('eta2b:true','eta2b:false'),pairOn:two(true),
 beforeStart:probe(rig('beforeStart','', 'o.firstPickupStartS=w.time;')),
 differentPath:probe(old.normal.replace('op.seal(r);','r.paths=r.paths.map(p=>({...p}));op.seal(r);')),
 newPeerPath:probe(old.normal.replace('op.seal(r);','const old=r.paths;r.paths=[...old,{...old[0],id:"peer"}];op.seal(r);r.paths=old;')),
 triggerOff:probe(old.normal.replace('eta2b:true','eta2b:false')),
 sharedBookings:probe(rig('booking','','','const t=w.bookings;const row=w.tripEntries(r.trip).find(e=>e.box&&e.t0>0);t.add([row],w.time,"X");extra.same=t===w.bookings;extra.altConflict=[...t.overlappingOwners(w.tripEntries(r.trip),w.time,receiver.id)];')),
 twoOptions:probe(old.normal.replace("{id:'Q1',type:'S',x:4,y:9.8,heading:'east'}","{id:'Q1',type:'S',x:4,y:9.8,heading:'east'},{id:'Q2',type:'S',x:3.75,y:20.05,heading:'north'}").replace('if(args[0]===receiver)','if(args[0]!==owner)').replace('quotes++;','quotes++;extra.chosen=args[0].id;')),
 stockEnergy:probe(rig('low','','owner.energy=1;')),
};
module.exports={boot,cases,future,bay}
