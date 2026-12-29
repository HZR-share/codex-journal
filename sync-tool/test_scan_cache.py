import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import sync


class ScanCacheTest(unittest.TestCase):
    def test_metadata_edits_append_and_corrupt_tail(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            path = root / 'sessions' / 'sample.jsonl'
            path.parent.mkdir()
            cache = root / 'cache'
            row = {'type': 'token_usage_record', 'timestamp': '2026-12-01T01:00:00Z',
                   'payload': {'thread_id': 't', 'usage': {'input_tokens': 1},
                               'thread_token_usage': {'input_tokens': 1}}}
            path.write_text(json.dumps(row) + '\n')
            for title in ['old', 'old', 'new']:
                with patch.object(sync, 'metadata', return_value={'t': {'title': title}}):
                    rows, failures = sync.collect(root, cache_dir=cache)
                    self.assertEqual((rows[0]['title'], failures), (title, 0))
            with path.open('a') as output:
                output.write('{')
            self.assertEqual(sync.collect(root, cache_dir=cache)[1], 1)
            self.assertEqual(sync.collect(root, cache_dir=cache)[1], 1)
            path.unlink()
            self.assertEqual(sync.collect(root, cache_dir=cache), ([], 0))
            self.assertFalse(list(cache.glob('*.json')))

    def test_corrupt_incremental_checkpoint_recovers_and_cache_hit_stats_once(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            path = root / 'sessions' / 'sample.jsonl'
            path.parent.mkdir()
            cache = root / 'cache'
            row1 = {'type': 'token_usage_record', 'timestamp': '2026-12-01T01:00:00Z',
                    'payload': {'thread_id': 't', 'usage': {'input_tokens': 10},
                                'thread_token_usage': {'input_tokens': 10}}}
            row2 = {'type': 'token_usage_record', 'timestamp': '2026-12-01T01:05:00Z',
                    'payload': {'thread_id': 't', 'usage': {'input_tokens': 20},
                                'thread_token_usage': {'input_tokens': 30}}}
            path.write_text(json.dumps(row1) + '\n', encoding='utf-8')
            idx1 = sync.SessionIndex()
            rows1, fail1 = sync.collect(root, cache_dir=cache, include_summaries=False, index=idx1)
            self.assertEqual((len(rows1), fail1), (1, 0))
            # Warm cache hit must only stat path once (not twice).
            stat_calls = []
            real_sig = sync.file_signature
            def spy_sig(p):
                stat_calls.append(p)
                return real_sig(p)
            idx_warm = sync.SessionIndex(idx1.confirmed_files())
            with patch.object(sync, 'file_signature', side_effect=spy_sig):
                rows_warm, fail_warm = sync.collect(root, cache_dir=cache, include_summaries=False, index=idx_warm)
            self.assertEqual((len(rows_warm), fail_warm), (1, 0))
            self.assertEqual(len(stat_calls), 1)
            # Corrupt incremental checkpoint dict (missing prefix/cursor) while file grows -> recovers cleanly.
            cache_file = next(cache.glob('*.json'))
            record = json.loads(cache_file.read_bytes())
            record[-1] = {'broken': True}
            payload = json.dumps(record, separators=(',', ':')).encode('utf-8')
            cache_file.write_bytes(payload)
            with path.open('a', encoding='utf-8') as out:
                out.write(json.dumps(row2) + '\n')
            import hashlib
            idx2 = sync.SessionIndex([hashlib.sha256(payload).hexdigest()])
            rows2, fail2 = sync.collect(root, cache_dir=cache, include_summaries=False, index=idx2)
            self.assertEqual((len(rows2), fail2), (2, 0))
            self.assertEqual(sum(r['total'] for r in rows2), 30)
