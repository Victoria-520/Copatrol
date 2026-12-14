from pathlib import Path
from hashlib import sha256
import json, csv, sys
z=Path(sys.argv[1]) if len(sys.argv)>1 else None
root=Path('input')
def sha(f):return sha256(f.read_bytes()).hexdigest()
def read(f):return json.loads(f.read_text(encoding='utf-8-sig'))
ev=root/'evidence'
manifest={name:dig for dig,name in (x.split('  ',1) for x in (root/'SHA256SUMS.txt').read_text(encoding='utf-8-sig').splitlines() if x)}
actual={f.relative_to(root).as_posix():sha(f) for f in root.rglob('*') if f.is_file() and f.name!='SHA256SUMS.txt'}
pins=read(next(ev.glob('15*/*.json')))
report={'archive':sha(z) if z else None,'files':len(actual),'manifest':len(manifest),'diff':[n for n in actual.keys()|manifest.keys() if actual.get(n)!=manifest.get(n)],'engines':{k:sha(root/'实现/Windows已核引擎'/k)==v['after'] for k,v in pins.items()},'hashes':actual}
Path('versions.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf8')
print(report['diff'],len(manifest),report['engines'])
def cost(t):
 d=max(0,t)
 return min(d,10)+2*max(0,min(d,15)-10)+3*max(0,min(d,60)-15)+5*max(0,min(d,120)-60)+8*max(0,d-120)+10*max(0,min(1,(d-2)/3))
def metric(data,at,limit=300):
 complete=[(r,t) for r,p,t in data.values() if t is not None and t<=at]
 mature=[(r,t) for r,p,t in data.values() if r+limit<=at]
 first=[(r,p) for r,p,t in data.values() if r+600<=at]
 v=dict(orders=len(data),stop=at,out=len(complete),open=len(data)-len(complete),mature=len(mature),onTime=sum(t is not None and t<=r+limit for r,t in mature),lateObserved=sum(t is not None and r+limit<t<=at for r,t in mature),unserved=sum(t is None or t>at for r,t in mature),penaltyFloor=round(sum(cost((at if t is None or t>at else t)-r-limit) for r,p,t in data.values()),6))
 v.update(loadMature=len(first),loadOnTime=sum(t is not None and t<=r+600 for r,t in first),loadLate=sum(t is not None and r+600<t<=at for r,t in first),loadUnserved=sum(t is None or t>at for r,t in first),loadedUndelivered=sum(p!=None and p<=at and (t==None or t>at) for r,p,t in data.values()),last600=sum(t>at-600 for r,t in complete))
 return v
out={};detail=[]
for key,arms in [('117','DA'),('119','AB')]:
 base=ev/'02_03'/('seed'+key);pair=read(base/'terminal.json')
 p=out[key]={'pairHash':sha(base/'terminal.json'),'pair':pair['pair'],'host':pair['host']['bootId']};both=[]
 for arm in arms:
  d=base/arm;n=read(d/'native.json');t=read(d/'terminal.json');q=read(d/'physical-first.json')
  load={o['id']:o['end'] for o in q}
  data={o['id']:(o['releaseAtS'],load.get(o['id']),o['deliveredAtS']) for o in n['orders']};both.append(data)
  assert len(load)==len(q) and len(data)==len(n['orders']) and all(data[x['id']][0]==x['release'] for x in q)
  assert all(t0<=t1<=t2 for t0,t1,t2 in data.values() if t2!=None)
  cap=t.get('capture') or t['nativeCapture']; m=(t.get('score') or t['metric'])['metric'];report=m['checkpoints'][-1]
  a=metric(data,1800);a.update(ordersSHA=n['config']['orderSha256'],rawMatch=m['rawSha']==sha(d/'native.json'),exit=cap['exitCode'],gap=cap['unexplainedGaps'],run=t['runId'],start=int(cap['wallStartNs']),wall=int(cap['monoElapsedNs']))
  a['checkpointsOK']=all((ck['delivered'],ck['firstIN600']['onTime'],ck['finalOUTDue']['300']['onTime'])==(v['out'],v['loadOnTime'],v['onTime']) for ck in m['checkpoints'] for v in [metric({i:r for i,r in data.items() if r[0]<=ck['time']},ck['time'])])
  p[arm]=a
  for i,(r,h,o) in data.items():detail.append([key,arm,i,r,h,o,1800,round(cost((o if o!=None else 1800)-r-300),6)])
 l,r=both
 p['sameIdRelease']={i:v[0] for i,v in l.items()}=={i:v[0] for i,v in r.items()};p['sameTapeHash']=p[arms[0]]['ordersSHA']==p[arms[1]]['ordersSHA']
 common=[(a,b) for i,a in l.items() if (b:=r[i])[2]!=None and a[2]!=None]
 p.update(common=len(common),secondLoadEarlier=sum(a[1]>b[1] for a,b in common),earlyButLater=sum(a[1]>b[1] and a[2]<b[2] for a,b in common))
d=ev/'04_旧5'
p=out['2590895781']={};rows=[]
for arm in ['original','one-swap']:
 t=read(d/(arm+'.terminal.json'));data={o['id']:(o['release'],o['actualFirstPickup'],o['actualOut']) for o in t['rows']}
 assert len(data)==len(t['rows'])==393 and all(o['status']=='delivered' for o in t['rows'])
 rows.append(data)
 def view(at,k):
  m=metric(data,at,k);return {i:m[i] for i in ['stop','out','open','mature','onTime','lateObserved','unserved','penaltyFloor']}
 p[arm]={**{k:t[k] for k in ['boot','seed','runner','limit','tapeSha','at','reason']},'shared1800':view(1800,300),'drained':{k:view(2262,k) for k in [240,300,360]},'physicalMatches':len(t['physical'])==393 and {x['order']:x['at'] for x in t['physical']}=={i:v[2] for i,v in data.items()}}
 for i,(r,h,o) in data.items():detail.append(['2590895781',arm,i,r,'',o,2262,round(cost(o-r-300),6)])
l,r=rows
p.update(sameIdRelease={i:v[0] for i,v in l.items()}=={i:v[0] for i,v in r.items()},earlier=sum(l[i][2]>r[i][2] for i in l),later=sum(l[i][2]<r[i][2] for i in l),newLate=sum(l[i][2]<=l[i][0]+300<r[i][2] for i in l),rescued=sum(r[i][2]<=l[i][0]+300<l[i][2] for i in l))
Path('counts.json').write_text(json.dumps(out,indent=2),encoding='utf8')
with open('orders.csv','w',newline='',encoding='utf-8-sig') as f:
 wr=csv.writer(f);wr.writerow(['订单种子','臂','原件','到单秒','实装完成秒(旧5未代填)','实卸秒','核对时点秒','300秒参考罚分下界']);wr.writerows(detail)
print(json.dumps(out))
