"""Synthetic conformance tests only. Every price, fact and date in this module is invented."""
import unittest, json, tempfile, sqlite3
from copy import deepcopy
from datetime import date,timedelta
from pathlib import Path
from contextlib import closing
try:
    from aq5 import screen as api
    from aq5.screen import ledger, outcomes, rules
    from aq5.screen.__main__ import execute, unique
except ModuleNotFoundError:
    import screen as api
    from screen import ledger, outcomes, rules
    from screen.__main__ import execute, unique

S='sz001111'
days=[str(date(2025,1,1)+timedelta(days=d)) for d in range(115)
      if (date(2025,1,1)+timedelta(days=d)).weekday()<5]
def clock(t='16:00',i=64):
    return days[i]+'T'+t+':00+08:00'
def proof(source='fixture'):
    return dict(source=source,version='fixture-1',published_at=clock('15:40'),received_at=clock())
def bar(i,o=10,c=10,h=10.1,l=9.9,v=100):
    return dict(date=days[i],open=o,close=c,high=h,low=l,volume_shares=v,complete=True,calendar_completion=True)
def request(a=False):
    rows=[bar(i) for i in range(65)]
    rows[62:]=[bar(62,10,10.4,10.45,10,200),bar(63,10.38,10.3,10.41,10.1,80),bar(64,10.32,10.48,10.5,10.25,120)]
    if a:
        rows[50]=bar(50,10,11,12,9.9)
        for i in range(56,62):
            rows[i]=bar(i,9.4,9.4,9.5,9.2)
        rows[62:]=[bar(62,9.4,9.8,9.9,9.3,180),bar(63,9.6,9.55,9.69,9.28,60),bar(64,9.6,9.83,9.85,9.53,140)]
    e=dict(**proof(),symbol=S,session=days[64],cap_cny=8e9,float_cny=3e9,capacity_cny=100000,
           required_cny=2000,capacity_basis='fixture',market_phase='range',theme_phase='early',
           tradable=True,non_st=True,clean_actions_65=True,no_material_risk=True,catalyst_confirmed=True)
    for k in ('market','leader','industry'):
        e[k]=dict(proof(),id=k,basis='frozen',return5=.01,to=days[64],**{'from':days[59]})
    doc=dict(proof('https://www.cninfo.com.cn/fixture'),symbol=S,page='1',verified=True,sha256='1'*64)
    e['catalyst_reference']=dict(doc,event_at=clock('10:00',70),event='fixture')
    business=dict(**proof(),symbol=S,documents=[doc],
        bindings={k:doc['version'] for k in ('scope','ownership','sales_profit','orders','catalyst','valuation','no_warning')},
        chain='example',segment='segment',issuer='issuer',period='FY',counterevidence='delay',
        consolidation='yes',stake_pct=75,relationship='controlled',segment_sales=5e6,total_sales=2e7,
        attributable_segment_profit=1e6,net_profit=8e6,currency='CNY',order_cny=300,customer='test',binding=True,
        event_at=clock('10:00',70),event_active=True,event='test',diluted_shares=5e6,conservative_profit_cny=6e6,
        benchmark_pe=12,scenario_basis='illustration',material_warning=False)
    stock=dict(symbol=S,origin='system',context=e,business=business,series=dict(symbol=S,interval='1d',
        adjustment='none',source='tencent',bars=rows,started_at=clock('15:45'),fetched_at=clock(),cache={'used':False}))
    return dict(schema='screen-input-v1',as_of=clock('16:30'),session=days[64],scope=dict(proof(),symbols=[S]),
         calendar=dict(proof(),sessions=days),skills_used=['fixture only'],stocks=[stock])

def obs(i):
    return dict(date=days[i],symbol=S,source="tencent",adjustment="none",complete=True,open=10.53,close=10.58,
                high=10.70,low=10.45,volume=1000,trade_verified=True,suspended=False,action=False,
                locked_open=False,locked_close=False,new_veto=False,limit_down=9.5,limit_up=11.5)

class Screen(unittest.TestCase):
    def setUp(self):
        self.q=request()
        self.s=self.q['stocks'][0]
        self.e=self.s['context']
        self.v=self.s['series']
        self.b=self.s['business']
    def result(self):
        return api.screen(self.q)
    def item(self):
        return self.result()['records'][0]
    def test_distinct(self):
        r=self.result()
        self.assertEqual(r['ranking'],dict(A=[],B=[S],C=[S]))
        self.assertEqual(r['unique'],[S])
        self.assertFalse(r['orders'])
        self.assertEqual(self.item()['business']['profit_share'],.125)
        self.assertIs(self.item()['factors']['small_preference'],False)
    def test_A_before_break(self):
        q=request(True)
        r=api.screen(q)
        self.assertEqual(r['ranking']['A'],[S])
        self.assertTrue(r['records'][0]['factors']['second_test'])
        self.assertFalse(r['records'][0]['legacy_formula']['emerging']['breakout_prior20'])
        q['stocks'][0]['context'].pop('catalyst_reference')
        self.assertEqual(api.screen(q)['records'][0]['lanes']['A']['state'],'RESEARCH')
    def test_wait_after_first_push(self):
        self.v['bars'][62:]=[bar(62),bar(63),bar(64,10,10.4,10.45,10,200)]
        self.assertEqual(self.item()['lanes']['B']['state'],'WAIT')
    def test_downside(self):
        self.v['bars'][-1]=bar(64,10.7,9.75,10.9,9.75,400)
        self.assertTrue({'lost_support','heavy_red','failed_at_low'}<=set(self.item()['hard']))
        self.assertEqual(self.result()['verdict'],'暂无合适标的')
    def test_manual(self):
        self.s['origin']='manual'
        self.assertIn('manual_evidence',self.item()['downgrade'])
        self.s['manual']=dict(proof('different'),reason='fixture',risk='loss',counterevidence='delay',symbol=S)
        self.assertEqual(self.item()['lanes']['B']['state'],'MANUAL_REVIEW')
        self.assertFalse(self.result()['unique'])
        self.e['no_material_risk']=False
        self.assertEqual(self.item()['lanes']['B']['state'],'EXCLUDED')
    def test_missing_context(self):
        self.e['received_at']=clock('17:00')
        self.assertFalse(self.result()['unique'])
        self.assertIn('liquid',self.item()['unknown'])
    def test_weak_vs_leader(self):
        self.e['leader']['return5']=.2
        self.assertIn('relative_leader',self.item()['downgrade'])
        self.e['leader']['id']='market'
        self.assertIn('relative_leader',self.item()['unknown'])
    def test_phase(self):
        self.e['theme_phase']='climax'
        self.assertFalse(self.result()['unique'])
        self.e['theme_phase']='early'
        self.e['capacity_cny']=1
        self.assertIn('liquid',self.item()['downgrade'])
    def test_warning(self):
        self.b['material_warning']=True
        self.assertIn('no_adverse',self.item()['hard'])
    def test_future_doc(self):
        self.b['documents'][0]['received_at']=clock('17:00')
        self.assertEqual(self.item()['lanes']['C']['state'],'UNKNOWN')
    def test_value(self):
        self.b['conservative_profit_cny']=100
        self.assertEqual(self.item()['lanes']['C']['checks']['valuation'],'FAIL')
        self.b['bindings'].pop('orders')
        self.assertEqual(self.item()['lanes']['C']['state'],'UNKNOWN')
    def test_bad_inputs(self):
        for field,value in [('adjustment','qfq'),('symbol','sz001112'),('cache',{'used':True}),('fetched_at',clock('17:00'))]:
            with self.subTest(field):
                old=self.v[field];self.v[field]=value
                self.assertEqual(self.item()['state'],'UNKNOWN')
                self.v[field]=old
        for key,val in [('low',15),('action',True),('complete',False),('date',days[65]),('volume_shares',0)]:
            self.v['bars'][-1]=dict(bar(64),**{key:val})
            self.assertEqual(self.item()['state'],'UNKNOWN')
    def test_scope(self):
        self.q['scope']['symbols'].append('sz301538')
        self.assertEqual(self.result()['coverage']['pending'],1)
        self.q['scope']['symbols'].append(S)
        self.assertRaises(ValueError,self.result)
        self.assertRaises(ValueError,unique,[('a',1),('a',2)])
    def test_require_route(self):
        self.q.pop('skills_used')
        self.assertRaises(ValueError,self.result)
    def test_price_unaffected_by_future(self):
        p=self.item()['lanes']['B']['plan']
        b=obs(65)
        first=outcomes.trigger(p,b)
        b.update(close=1,high=100,low=1)
        self.assertEqual(first,outcomes.trigger(p,b))
    def test_priority(self):
        r=json.loads(json.dumps(self.s).replace(S,'sz001112'))
        r['context']['industry']['return5']=-.01
        self.q['stocks'].append(r)
        self.q['scope']['symbols'].append('sz001112')
        self.assertEqual(self.result()['ranking']['B'],['sz001112',S])
        r['context']['theme_phase']='fading'
        self.assertEqual(self.result()['ranking']['B'],[S])
    def test_board(self):
        self.q=json.loads(json.dumps(self.q).replace(S,'sz301538'))
        self.assertIn('in_scope',self.item()['hard'])
        self.q['scope']['boards']=['GEM']
        self.assertEqual(self.item()['board'],'GEM')
        self.assertTrue(self.result()['unique'])
    def test_cutoff(self):
        self.q['as_of']=clock('10:00',65)
        self.assertRaises(ValueError,self.result)
        self.q['audit_only']=True
        self.assertFalse(self.result()['unique'])
        self.q['as_of']='2025-01-01'
        self.assertRaises(ValueError,self.result)

class Ledger(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.db=Path(self.tmp.name)/'test.sqlite'
        self.q=request()
        self.r=execute(self.q,self.db)
        self.key=self.r['result_id']
        self.p=self.r['records'][0]['lanes']['B']['plan']
        self.rows=[obs(i) for i in range(65,75)]
        self.dd=days[65:75]
    def test_seal(self):
        self.assertEqual(execute(self.q,self.db)['result_id'],self.key)
        with closing(ledger.database(self.db)) as c:
            self.assertRaises(sqlite3.IntegrityError,c.execute,"UPDATE evidence SET raw='bad'")
    def test_invalidation(self):
        ledger.invalidate(self.db,self.key,S,clock('17:00'),'fixture-veto')
        self.assertFalse(ledger.status(self.db,self.key,clock('17:01'))['active'])
        self.assertRaises(ValueError,execute,self.q,self.db)
        self.q['as_of']=clock('17:05')
        self.assertRaises(ValueError,execute,self.q,self.db)
        s=self.q['stocks'][0]
        s.update(supersedes=self.key,new_evidence='independent evidence')
        self.assertRaises(ValueError,execute,self.q,self.db)
        s['series']['fetched_at']=clock('17:02')
        self.assertRaises(ValueError,execute,self.q,self.db)
        s['context']['received_at']=clock('17:03')
        self.assertNotEqual(execute(self.q,self.db)['result_id'],self.key)
    def test_expiry(self):
        self.assertEqual(ledger.status(self.db,self.key,clock('09:30',65))['status'][S],'EXPIRED')
    def test_retire(self):
        t=ledger.transition
        self.assertRaises(ValueError,t,self.db,rules.RULE,'FORWARD',clock('17:00'),'no')
        for i,k in enumerate(['VALIDATING','FORWARD','REVIEW','DISABLED','ROLLED_BACK']):
            t(self.db,rules.RULE,k,clock('17:0'+str(i)),'fixture')
        self.assertRaises(ValueError,execute,self.q,self.db)
        self.assertFalse(ledger.status(self.db,self.key,clock('17:15'))['active'])
    def test_path(self):
        r=self.rows
        r[0].update(low=9.8,high=11.2)
        self.assertEqual(outcomes.path(self.p,r,self.dd,1)['first'],'UNKNOWN')
        r[0].update(open=9.85)
        self.assertEqual(outcomes.path(self.p,r,self.dd,1)['first'],'STOP')
        self.assertIsNone(outcomes.path(self.p,r[:3],self.dd,5)['gross'])
    def test_cost(self):
        def sim(k,c=None):
            return outcomes.paper(self.p,self.rows,self.dd,k,c)
        self.assertEqual(sim(1)['reason'],'T_PLUS_ONE')
        self.assertEqual(sim(3)['reason'],'COST_UNKNOWN')
        cost=dict(buy_bps=3,sell_bps=8,slip_bps=1,minimum_cny=5,shares=100,source='fixture')
        self.assertLess(sim(3,cost)['net'],0)
        self.rows[2]['locked_close']=True
        self.assertEqual(sim(3,cost)['reason'],'LIMIT_OR_QUEUE')
        self.rows[0]['suspended']=True
        self.assertEqual(sim(3,cost)['reason'],'BLOCKED')
    def test_readback(self):
        self.assertRaises(ValueError,outcomes.fills,dict(ledger="REAL"))
        self.assertEqual(outcomes.fills(dict(ledger="REAL",status="COMMITTED",receipt='fixture'))['net'],'UNKNOWN')
    def test_bound_review(self):
        q=dict(operation='review',symbol=S,route='B',result_id=self.key,calendar_hash=self.r['calendar_hash'],
               sessions=self.dd,rows=self.rows,session_proof='fixture',source='tencent',adjustment='none',
               observed_at=clock('17:00',74))
        self.assertEqual(execute(q,self.db)['trigger'],'TOUCHED')
        self.rows[0]['symbol']='sz002222'
        self.assertRaises(ValueError,execute,q,self.db)
        self.rows[0]['symbol']=S
        q['sessions']=q['sessions'][1:]
        self.assertRaises(ValueError,execute,q,self.db)

if __name__=='__main__':
    unittest.main()
