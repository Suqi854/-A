"""Regression tests for original interfaces, no data service or database access."""
import unittest
from unittest.mock import patch
from aq5 import cli,backtest

class Legacy(unittest.TestCase):
    def test_unmatured_last_entry(self):
        rows=[dict(date=str(i),open=10,close=10,high=10.1,low=9.9) for i in range(120)]
        with patch.object(backtest.market,'kline',return_value=rows), \
             patch.object(backtest,'raw_factors',return_value=({},dict(atr=[1.0]))), \
             patch.object(backtest,'detect',side_effect=lambda hist,*a:
                          [dict(id='fixture',why='test')] if hist[-1]['date']=='118' else []):
            r=backtest.run('600000','fixture')
        self.assertEqual(r['n'],0)
        self.assertEqual(r['unresolved_t1'],['119'])
    def test_page_export_only(self):
        from pathlib import Path
        from tempfile import TemporaryDirectory
        from aq5 import publisher
        with TemporaryDirectory() as d:
            root=Path(d)
            publisher._site(root)
            self.assertIn('href="screen.html"',(root/'index.html').read_text('utf8'))
            self.assertEqual((root/'screen.html').read_bytes(),(publisher.WEB/'screen.html').read_bytes())
            self.assertFalse((root/'data').exists())
            self.assertFalse(list(root.rglob('*.sqlite')))
    def test_block(self):
        p=dict(protocol='strict-a-v1',quality_blocked=True,mode='observe',status='insufficient')
        r=dict(research=dict(selection=p),items=[],picks=0)
        self.assertIn('报价质量阻断',cli.md_picks(r))
        p['quality_blocked']=False
        self.assertIn('证据不足',cli.md_picks(r))
        r.update(picks=1,items=[dict(code='sh600001',eligible=True,tier='A')])
        self.assertIn('冲突',cli.md_picks(r))
if __name__=='__main__':
    unittest.main()
