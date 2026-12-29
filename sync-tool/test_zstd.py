import json
import pathlib
import tempfile
import unittest
from unittest.mock import patch

import sync

try:
    from compression.zstd import compress
except ImportError:
    try:
        from zstandard import compress
    except ImportError:
        compress = None


class CompressedLogs(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = pathlib.Path(temp.name)
        (self.home / 'sessions').mkdir()
        folder = self.home / 'archived_sessions' / '2026'
        folder.mkdir(parents=True)
        self.path = folder / 'a.jsonl.zst'
        self.cache = self.home / 'cache'

    def test_missing_decoder_is_reported(self):
        self.path.write_bytes(b'archive')
        with patch.object(sync, '_zstd_decoder', side_effect=OSError('zstd_unavailable')):
            with self.assertLogs(level='WARNING') as log:
                self.assertEqual(sync.collect(self.home), ([], 1))
            self.assertIn('zstd_requires', str(log.output))

    @unittest.skipUnless(compress, 'needs a Zstandard decoder')
    def test_frames_cache_duplicates_and_repair(self):
        rows = [
            {'type': 'session_meta', 'payload': {'id': 'thread', 'cwd': '/example'}},
            {'type': 'event_msg', 'timestamp': '2026-11-01T00:00:00Z',
             'payload': {'type': 'token_count', 'info': {'total_token_usage': {
                 'input_tokens': 100, 'output_tokens': 10, 'total_tokens': 110}}}},
        ]
        raw = b'\n'.join(json.dumps(r).encode() for r in rows)
        archive = compress(raw[:9]) + compress(raw[9:])
        self.path.write_bytes(archive)
        self.assertEqual(list(sync.read_records(self.path)), rows)
        expected = sync.collect(self.home)
        self.assertEqual(expected[1], 0)
        self.assertEqual([r['total'] for r in expected[0]], [110])
        self.assertEqual(sync.collect(self.home, cache_dir=self.cache), expected)
        with patch.object(sync, '_zstd_decoder', side_effect=AssertionError('cache miss')):
            self.assertEqual(sync.collect(self.home, cache_dir=self.cache), expected)
        plain = self.home / 'sessions' / 'a.jsonl'
        plain.write_bytes(raw)
        self.assertEqual(sync.collect(self.home, cache_dir=self.cache), expected)
        plain.unlink()
        for broken in (b'', archive[:-1], b'not zstd', archive + b'junk'):
            self.path.write_bytes(broken)
            self.assertEqual(sync.collect(self.home, cache_dir=self.cache), ([], 1))
        self.path.write_bytes(archive)
        self.assertEqual(sync.collect(self.home, cache_dir=self.cache), expected)

