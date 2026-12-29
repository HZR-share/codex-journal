import json
import pathlib
import tempfile
import unittest
from unittest.mock import patch
import sync


class ReceiptTests(unittest.TestCase):
    def setUp(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.root = pathlib.Path(root.name)
        self.rows = [dict(id=str(i), day='2026-11-01', total=10) for i in range(301)]
        self.cfg = dict(site='https://journal.example.com', antigravityEnabled=False, deviceId='fixture')
        self.received = {}
        self.calls = []
        self.payloads = []
        self.failed = None
        self.incomplete = 0
        self.cutoff = ''

    def request(self, site, path, token, payload):
        self.payloads.append(payload)
        self.calls.append((len(payload['events']), payload['final']))
        if self.failed == 'second' and len(self.calls) == 2:
            raise OSError('offline')
        filtered = 0
        for row in payload['events']:
            if self.cutoff and row['day'] < self.cutoff:
                filtered += 1
            else:
                self.received[row['id']] = row['total']
        if self.failed == 'final' and payload['final']:
            raise OSError('lost response')
        return dict(ok=True, accepted=len(payload['events'])-filtered-int(self.failed=='short'),
                    filtered=filtered, complete=payload['final'] and self.failed != 'unconfirmed',
                    publication='retry')

    def upload(self):
        with patch.object(sync, 'ROOT', self.root), patch.object(sync, 'request', self.request), \
             patch.object(sync, 'collect', return_value=(self.rows, self.incomplete)):
            return sync.sync_once(self.cfg, 'fixture')

    def test_partial_batches_and_lost_final_are_replayable(self):
        state = self.root / 'state.json'
        for failure in ['second', 'short', 'final', 'unconfirmed']:
            with self.subTest(failure=failure):
                self.failed = failure
                self.calls.clear()
                self.received.clear()
                state.unlink(missing_ok=True)
                with self.assertRaises((RuntimeError, OSError)):
                    self.upload()
                self.assertFalse(state.exists())
                if failure in ('second','short'):
                    self.assertFalse(any(final for _,final in self.calls))
                self.failed = None
                self.calls.clear()
                result = self.upload()
                self.assertEqual(self.calls, [(300,False),(1,False),(0,True)])
                self.assertEqual(result['publication'], 'retry')
                self.assertEqual(len(self.received),301)
                self.assertEqual(sum(self.received.values()),3010)
                self.assertEqual(self.upload()['uploaded'],0)

    def test_default_mode_syncs_full_history_without_filtering(self):
        self.rows = [
            dict(id='old-2025', day='2025-06-15', total=100),
            dict(id='old-2026', day='2026-10-27', total=50),
            dict(id='new-2026', day='2026-11-01', total=25),
        ]
        with patch.dict(sync.os.environ, {}, clear=False):
            sync.os.environ.pop('CODEX_JOURNAL_DETAILS_FROM', None)
            result = self.upload()
        self.assertEqual((result['uploaded'], result['filtered']), (3, 0))
        self.assertEqual(set(self.received), {'old-2025', 'old-2026', 'new-2026'})
        self.assertEqual(self.payloads[-1]['device']['coverage_start'], '2025-06-15')

    def test_switch_destination_and_legacy_checkpoint(self):
        self.rows = [dict(id='old', day='2024-01-01', total=100)]
        (self.root/'state.json').write_text(json.dumps({'hashes': {'old': sync.digest(self.rows[0])}}))
        self.assertEqual(self.upload()['uploaded'], 1)
        self.assertEqual(self.upload()['uploaded'], 0)
        self.cfg['site']='https://fresh.example'
        self.assertEqual(self.upload()['uploaded'], 1)
        self.assertEqual(self.upload()['uploaded'], 0)
        self.incomplete=1
        self.assertFalse(self.upload()['coverageAdvanced'])

    def test_midnight_deltas_and_old_configuration(self):
        records=[dict(type='session_meta',payload=dict(id='fixture'))]
        for stamp,n in [('2026-10-27T15:59:59Z',100),('2026-10-27T16:00:00Z',130)]:
            records.append(dict(type='event_msg',timestamp=stamp,payload=dict(type='token_count',info=dict(total_token_usage=dict(input_tokens=n,total_tokens=n)))))
        self.cfg['detailsFrom']='2026-10-28'
        self.rows=sync.parse_records(records)
        result=self.upload()
        self.assertEqual((result['uploaded'],result['filtered']),(2,0))
        self.assertEqual(sorted(self.received.values()),[30,100])

    def test_future_clock_skew_event_keeps_coverage_start_le_end(self):
        self.rows = [dict(id='future-1', day='2099-12-31', total=10)]
        self.upload()
        device = self.payloads[-1]['device']
        self.assertEqual(device['coverage_start'], '2099-12-31')
        self.assertEqual(device['coverage_end'], '2099-12-31')
        self.assertLessEqual(device['coverage_start'], device['coverage_end'])

    def test_trailing_slash_site_and_corrupted_state_json_self_heal(self):
        self.rows = [dict(id='e1', day='2026-11-01', total=10)]
        self.cfg['site'] = 'https://journal.example.com/'
        state = self.root / 'state.json'
        state.write_text('{truncated corrupt json', encoding='utf-8')
        result = self.upload()
        self.assertEqual(result['uploaded'], 1)
        self.assertEqual(json.loads(state.read_text(encoding='utf-8'))['hashes'].keys(), {'e1'})
        # Second upload sees saved state (despite trailing slash) and uploads 0.
        self.assertEqual(self.upload()['uploaded'], 0)

    def test_heavy_summary_events_split_under_byte_budget(self):
        self.rows = [dict(id=f'heavy-{i}', day='2026-11-01', total=10, summary='摘' * 1500) for i in range(250)]
        result = self.upload()
        self.assertEqual(result['uploaded'], 250)
        # 250 * ~4.6KB > 700KB -> must split into multiple batches before final=True.
        data_calls = [n for n, final in self.calls if not final]
        self.assertGreater(len(data_calls), 1)
        self.assertEqual(sum(data_calls), 250)

