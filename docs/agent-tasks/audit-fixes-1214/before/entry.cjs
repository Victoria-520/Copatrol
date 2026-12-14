const fs=require('fs'),vm=require('vm'),path=require('path'),hash=x=>require('crypto').createHash('sha256').update(x).digest('hex');
const root='input/实现/ETA2B/';
const a=fs.readFileSync(root+'release-worker.cjs','utf8').split('\n').find(x=>x.includes('if(configure04&&config.')).trim().split("'")[1].split('\\n')[0];
const cases=[];for(const [boot,mode,lateRecovery04,eta2b] of [[true,'combined'],[true,'combined',true,false],[true,'combined',false],[true,'baseline'],[false,'combined'],[true,'combined',false,true],[true,'baseline',true,true]]){
 const config={coordinationVariant:mode,lateRecovery04,eta2b},before={...config};
 vm.runInNewContext(a,{configure04:boot?()=>{}:null,config});
 cases.push({boot,before,after:config,added:eta2b===undefined&&config.eta2b===true})
}
const asset=fs.readFileSync(root+'warehouse-04-eta2b.opt-in.js');
const report={node:process.version,platform:process.platform,guard:a,cases,asset:hash(asset),pin:require('./'+root+'release-worker.cjs').pin};
if(process.argv[2]){const bytes=fs.readFileSync(process.argv[2]);report.aux=hash(bytes);
if(report.aux!=='d9b516c44e955f999e00af21e684dc157dc4d0a8fcd5e4b0dc78659c68cdb4c9')try{require('./'+root+'release-worker.cjs').release(bytes,asset)}catch(e){report.refusal=String(e)}}
console.log(JSON.stringify(report,null,2))
