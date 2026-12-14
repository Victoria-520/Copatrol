'use strict';
// Repro: the 2B comparator approves a swap on any strictly earlier final OUT (no epsilon / threshold).
// Copies 评分参考 into the directory layout final-score.cjs expects, then calls it with the
// same deadlineFor / approvedEarlyOutPoints that warehouse-04-eta2b.opt-in.js binds.
const F=require('node:fs'),P=require('node:path'),O=require('node:os');
const ROOT=process.env.CP_IMPL||'/tmp/cp_run/impl', S=P.join(ROOT,'ETA2B/评分参考');
const tmp=F.mkdtempSync(P.join(O.tmpdir(),'cp2b-score-'));
F.mkdirSync(P.join(tmp,'actual-round-v1'));F.mkdirSync(P.join(tmp,'x'));
F.copyFileSync(P.join(S,'common-evaluation.cjs'),P.join(tmp,'actual-round-v1/common-evaluation.cjs'));
F.copyFileSync(P.join(S,'final-score.cjs'),P.join(tmp,'x/final-score.cjs'));
const {makeFinalScore}=require(P.join(tmp,'x/final-score.cjs'));
const order={id:'one',releaseAtS:1};
const s=makeFinalScore({deadlineFor:o=>o.releaseAtS+300,approvedEarlyOutPoints:({dueS,outS})=>dueS-outS});
for(const [k,a,b] of [['on-time, backup 1e-9 s earlier',100,100-1e-9],['on-time, backup 0.001 s earlier',100,99.999],
 ['on-time equal',100,100],['late 20 s vs late 20-1e-9 s',321,321-1e-9],['late 9.5 s vs on-time',310.5,300.5]]){
 const r=s.record([{order,out:a}],[{order,out:b}]);
 console.log(JSON.stringify({case:k,stockOut:a,backupOut:b,status:r.status,swap:s.approvedCompare([{order,out:a}],[{order,out:b}])}));
}
