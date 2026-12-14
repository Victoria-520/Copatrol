"""Receipt classifier. FAIL means a counterexample, not a failed harness. Reads stored JSON; never starts the scheduler."""
from pathlib import Path
import json,csv
def read(name):return json.loads(Path(name+'.json').read_text(encoding='utf-8-sig'))
def raw(name,key):return next(x for x in read(name)['out'] if x['name']==key)
def seal(x):return any(e.get('ready') for e in x.get('observed',[]))
def actual(x,car):return len([e for e in x.get('trace',[]) if e[2]=='delivery' and e[1]==car])==1 and x.get('out') is not None and not x.get('extra',{}).get('error')
rows=[]
def check(f,k,expect,fn,need=lambda x:True):
 x=raw(f,k)
 try:status=('OK' if fn(x) else 'FAIL') if need(x) else 'UNKNOWN'
 except (KeyError,TypeError,IndexError):status='UNKNOWN'
 rows.append([status,f+'.json',k,expect,x.get('out'),x.get('writer'),seal(x) if x.get('observed') else '',x.get('extra',{}).get('error',x.get('error',''))])
for k in ['same','cell','commitment','pickup']:
 check('chrome',k,'已准备后拒换，Q0 实卸',lambda x:x['writer']==False and actual(x,'Q0'),seal)
for k in ['off','missing','quoteTimeout']:
 check('chrome',k,'原车 Q0 实卸',lambda x:actual(x,'Q0') and not x['writer'])
check('chrome','normal','更优备车 Q1 实卸',lambda x:x['writer'] and actual(x,'Q1'),seal)
check('chrome','stockBetter','原车更优，有报价，保留本例原车 Q1',lambda x:x['quotes']==1 and actual(x,'Q1') and not x['writer'])
check('edges','twoOptions','两个备选只报 Q1 一次',lambda x:x['quotes']==1 and actual(x,'Q1'),seal)
check('stress','reassigned','已转移货权后不得由 Q0 取卸或异常',lambda x:not x['extra'].get('error') and all(e[1]==e[4] for e in x['trace']),lambda x:seal(x) and x['extra']['valid'])
check('coexist','locked','保留 LOCK',lambda x:x['extra']['lockKept'],seal)
check('stress','battery','1 点电不能按旧准备出车',lambda x:not x['extra']['first']['plans'][0].get('start'),seal)
check('stress','dest','改站后不得写入旧预约',lambda x:not x['writer'] and not x['extra'].get('error'),seal)
check('stress','crossed','原车报价失效须退回重核',lambda x:not x['writer'],lambda x:x['extra'].get('baseConflict')==['X'])
for k in ['tree','nativeOpen','nativeTree']:
 check('stress',k,'缓存维护不应独自否决已封存的更优备车',lambda x:x['writer'] and actual(x,'Q1'),seal)
for k in ['late','expiry']:
 check('stress',k,'本轮未提交，下轮原车实卸',lambda x:not any(i.get('start') for i in x['extra']['first']['plans']) and actual(x,'Q0'),seal)
for k in ['noAltOut','noNativeOUT','alreadyStarted','realBackupLock']:
 check('stress',k,'保留原车并实卸',lambda x:not x['writer'] and actual(x,'Q0'))
for k in ['pairOn','pairOff']:
 check('edges',k,'两单实卸且已锁动作保持',lambda x:x['lockSame'] and x['delivered']==2)
for k,n in [('atBay',[1,0]),('atBayBlocked',[1,0]),('atBayDependent',[0,1]),('atBayOff',[0,1])]:
 check('edges',k,'15A 调用与占用判定',lambda x:x['calls']==n and x['commit']==int(k!='atBayBlocked'))
for k in ['futureOn','futureOff','current','beforeRelease','noRecovery']:
 check('boundary',k,'未来预约与实际冲突分开',lambda x:x['unchanged'] and x['committed']==int(k.startswith('future')) and (x.get('out')!=None)==k.startswith('future'))
for k in ['sameCharger','diffCharger']:
 check('additional',k,'后车重排且实充',lambda x:x['stale']==['Q0'] and not x['conflict'] and x['charged']==2)
check('coexist','energyTravel','预测使用候桩等待后 10 点底线，实账扣等位',lambda x:not x['committed'] or x['withWait']>=10 and x['after']>x['beforeStart'])
check('other','sameOn','同站换序不提高合计罚分',lambda x:x['penalty']<=raw('other','sameOff')['penalty']+1e-7)
with open('checks.csv','w',encoding='utf-8-sig',newline='') as f:
 w=csv.writer(f);w.writerow(['本次观察','文件','用例','验收条件','单件实卸秒','最后一次writer','曾ready','异常']);w.writerows(rows)
for state in ['OK','FAIL','UNKNOWN']:print(state,[r[2] for r in rows if r[0]==state])
