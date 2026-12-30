"""Offline verification of frozen replay inputs and published totals, no market fetch."""
import csv,json,hashlib,sys,statistics
from pathlib import Path
try:
    from aq5.screen.replay import rows_from_file,features,trigger,plan,risk_free
    from aq5.screen.gate import digest
except ModuleNotFoundError:
    from screen.replay import rows_from_file,features,trigger,plan,risk_free
    from screen.gate import digest

def must(ok,why):
    if not ok:
        raise ValueError(why)

def verify(root,out):
    read=lambda p:json.loads(p.read_bytes())
    def rows(name):
        with (out/name).open(encoding='utf-8-sig',newline='') as f:
            return list(csv.DictReader(f))
    scope=read(root/'scope.json')
    protocol=read(root/'protocol.json')
    summary=read(out/'summary.json')
    must(digest(protocol)==summary['protocol'],'protocol changed')
    must(hashlib.sha256((root/'scope.json').read_bytes()).hexdigest()==protocol['scope_sha256'],'scope changed')
    names=set(scope['preselected'])
    must(not (names & set(scope['excluded'])),'excluded case')
    files={s:root/'daily'/(s+'.json') for s in names|{'sh000300'}}
    must(digest({s:hashlib.sha256(f.read_bytes()).hexdigest() for s,f in files.items() if f.exists()})==
         summary['files_hash'],'daily data changed')
    cal=scope['sessions']
    coverage=rows('coverage.csv')
    for r in coverage:
        must(int(r['total'])==len(names)==sum(int(r[k]) for k in ('eligible','gap','action')),'coverage')
        if r['partition'] in ('TRAIN','SELECT'):
            stop=protocol['train_to' if r['partition']=='TRAIN' else 'select_to']
            must(cal[cal.index(r['day'])+10]<=stop,'purge error')
    metrics=rows('metrics.csv')
    for r in metrics:
        if r['valid']=='UNKNOWN':
            continue
        must(int(r['valid'])+int(r['missing'])==int(r['observed']),'missing count')
        must(sum(int(r[k]) for k in ('target_first','stop_first','neither','order_unknown'))==
             int(r['observed']),'path counts')
        must(r['cost_net']==r['actual_fills']=='UNKNOWN','unsupported performance')
    sig=rows('signals.csv')
    for r in metrics:
        if r['part']!='OOS' or r['group'] not in ('HIGH20','V1','V1_VETO','A_TECH','B_TECH') or r['ledger']!='ALL':
            continue
        k='obs'+r['horizon']
        y=[float(t[k]) for t in sig if t['partition'] not in ('TRAIN','SELECT') and t['group']==r['group'] and t[k]!='UNKNOWN']
        must(len(y)==int(r['valid']),'aggregate count')
        if y:must(abs(statistics.mean(y)-float(r['gross_pct']))<.000011,'aggregate mean')
    # Rebuild technical entries using only an exact ending slice and a single opening value.
    data={}
    for r in sig:
        s=r['code']
        must(s in names,'out-of-scope signal')
        if s not in data:
            data[s]=rows_from_file(files[s],s,protocol.get('provider','tencent'))
        i=cal.index(r['date'])
        h=[data[s][d] for d in cal[i-64:i+1]]
        must(not any(x['action'] for x in h),'action contaminated window')
        f=features(h)
        a=r['group']
        if a in ('A_TECH','B_TECH'):
            must(risk_free(f) and all(f['checks'][a[0]].values()),'signal not reproducible')
        if a.startswith('V1'):must(bool(f['legacy']['phase']),'v1 mismatch')
        if a=='HIGH20':must(f['reference']>f['values']['high20'],'high20')
        nextday=cal[i+1]
        bar=data[s].get(nextday)
        mini={k:bar[k] for k in ('date','open','action')} if bar else None
        p=plan(f,a[0] if a in ('A_TECH','B_TECH') else 'base',nextday)
        must(trigger(p,mini)==r['trigger'],'open used later values')
        for n in (1,3,5,10):
            y=r['obs'+str(n)]
            if y!='UNKNOWN':
                must(cal[i+n]<=protocol['label_to'],'future label')
                actual=100*(data[s][cal[i+n]]['close']/float(r['reference'])-1)
                must(abs(actual-float(y))<.000006,'return drift')
    print('PASS',len(names),'securities',len(sig),'signal rows',len(metrics),'metric rows',len(coverage),'sessions')
if __name__=='__main__':
    verify(Path(sys.argv[1]),Path(sys.argv[2]))
