const {boot,cases,show}=require('./run.cjs'),fs=require('fs'),os=require('os'),path=require('path');
const {chromium}=require(require.resolve('playwright',{paths:[__dirname,path.join(os.homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/node')]}));
(async()=>{
 const b=await chromium.launch({channel:'chrome',headless:true,args:['--disable-background-networking']});
 try{const p=await b.newPage();const test=process.argv[2]?require('./'+process.argv[2]):{cases,boot};
 const res=await p.evaluate(async ({boot,cases})=>{
 const src=boot+'\nself.onmessage=e=>{try{self.postMessage((0,eval)(e.data))}catch(err){self.postMessage({error:String(err)+" "+err.stack})}};';
 const w=new Worker(URL.createObjectURL(new Blob([src],{type:'text/javascript'})));let out=[];
 for(const [name,c] of Object.entries(cases)){const r=await new Promise((yes,no)=>{w.onmessage=e=>yes(e.data);w.onerror=e=>no(Error(e.message+' '+e.lineno));w.postMessage(c)});out.push({...r,name})}w.terminate();return out
 },{boot:test.boot,cases:test.cases});fs.writeFileSync((process.argv[3]||'chrome')+'.json',JSON.stringify({chrome:b.version(),out:res},null,2));res.forEach(show)
 }finally{await b.close()}
})()
