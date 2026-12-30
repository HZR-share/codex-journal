import json
import pathlib
import subprocess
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
        try:
            executable = sync._zstd_executable()
        except OSError:
            compress = None
        else:
            def compress(data):
                return subprocess.check_output([str(executable), '-qc'], input=data)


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


    @unittest.skipUnless(compress, 'needs a Zstandard decoder')
    def test_corrupt_reset_cannot_leave_phantom_usage_after_repair(self):
        def count(n):
            return {'type': 'event_msg', 'timestamp': '2026-05-13T12:00:00Z',
                    'payload': {'type': 'token_count', 'info': {
                        'total_token_usage': {'input_tokens': n, 'total_tokens': n}}}}
        def encoded(*rows):
            return b''.join(json.dumps(r).encode() + b'\n' for r in rows)
        start = encoded({'type': 'session_meta', 'payload': {'id': 'a'}}, count(100))
        end = encoded(count(120))
        other = self.home / 'sessions' / 'ok.jsonl'
        other.write_bytes(encoded({'type': 'session_meta', 'payload': {'id': 'b'}}, count(5)))
        stored = {}
        def send(site, path, token, payload):
            stored.update((row['id'], row['total']) for row in payload['events'])
            return dict(ok=True, accepted=len(payload['events']), complete=payload['final'])
        cfg = dict(site='https://journal.example', codexHome=str(self.home), antigravityEnabled=False)
        with patch.object(sync, 'ROOT', self.home / 'client'), patch.object(sync, 'request', send):
            reset = encoded(count(10))
            malformed = [b'bad!\n', b'[]\n', b'{"broken":"\xff"}\n', b'{"broken":"\xed\xa0\x80"}\n',
                         reset.replace(b'10', b'NaN'), reset.replace(b'10', b'true')]
            for value in ([], None, '10', 10, {},
                          dict(input_tokens=11, output_tokens=0, total_tokens=10),
                          dict(input_tokens=10, output_tokens=1, total_tokens=10),
                          dict(input_tokens=10, cached_input_tokens=11),
                          dict(input_tokens=10, output_tokens=1, reasoning_output_tokens=2),
                          dict(input_tokens=2**53), dict(input_tokens=2**53-1, output_tokens=1)):
                row = count(10)
                row['payload']['info']['total_token_usage'] = value
                malformed.append(encoded(row))
            for invalid in [start + b'{', *(start + line + end for line in malformed)]:
                self.path.write_bytes(compress(invalid))
                preview = sync.sync_once(cfg, preview=True)
                self.assertEqual([e['total'] for e in preview['events']], [5])
                self.assertEqual(preview['failures'], 1)
                result = sync.sync_once(cfg, token='')
                self.assertFalse(result['coverageAdvanced'])
                self.assertEqual(sum(stored.values()), 5)
            self.path.write_bytes(compress(start + encoded(count(10)) + end))
            self.assertTrue(sync.sync_once(cfg, token='')['ok'])
            self.assertEqual(sorted(stored.values()), [5, 10, 100, 110])
            self.assertEqual(sync.sync_once(cfg, token='')['uploaded'], 0)

    @unittest.skipUnless(compress, 'needs a Zstandard decoder')
    def test_archive_growth_is_not_a_plain_append(self):
        self.path.write_bytes(compress(b'{"type":"session_meta","payload":{"id":"a"}}\n'
            b'{"type":"event_msg","timestamp":"2026-05-13T12:00:00Z","payload":{"type":"token_count",'
            b'"info":{"total_token_usage":{"input_tokens":10,"total_tokens":10}}}}\n'))
        before = sync.file_signature(self.path)
        after = before.copy()
        after[2] += 42
        with patch.object(sync, 'file_signature', side_effect=[before, after]):
            self.assertEqual(sync.collect(self.home, cache_dir=self.cache), ([], 1))
        self.assertFalse(list(self.cache.glob('*.json')))
        self.assertEqual(len(sync.collect(self.home, cache_dir=self.cache)[0]), 1)
        with patch.object(sync, 'file_signature', side_effect=[before, after]), \
             patch.object(sync, 'read_records', side_effect=AssertionError('expected cached archive')):
            self.assertEqual(sync.collect(self.home, cache_dir=self.cache), ([], 1))

    @unittest.skipUnless(compress, 'needs a Zstandard decoder')
    def test_antigravity_archive_is_atomic(self):
        path = self.home / 'antigravity/brain/00000000-0000-4000-8000-000000000001/.system_generated/logs/transcript.jsonl.zst'
        path.parent.mkdir(parents=True)
        row = dict(type='PLANNER_RESPONSE', source='MODEL', status='DONE', step_index=0,
                   input_tokens=25, cache_read_tokens=0, output_tokens=1, created_at='2026-05-13T12:00:00Z')
        raw = json.dumps(row).encode() + b'\n'
        raw += json.dumps(dict(type='PLANNER_RESPONSE', status='PENDING', source='MODEL')).encode() + b'\n'
        for overrides in (dict(input_tokens='broken'), dict(cache_read_tokens=-1),
                          dict(input_tokens=2**53-1), dict(created_at='0001-01-01T00:00:00Z')):
            invalid = json.dumps(dict(row, step_index=1, **overrides)).encode()
            path.write_bytes(compress(raw + invalid))
            self.assertEqual(sync.collect_antigravity(self.home, cache_dir=self.cache), ([], 1))
        for bad in [compress(raw + b'bad!\n'), compress(raw)[:-1]]:
            path.write_bytes(bad)
            self.assertEqual(sync.collect_antigravity(self.home, cache_dir=self.cache), ([], 1))
        path.write_bytes(compress(raw))
        rows, failures = sync.collect_antigravity(self.home, cache_dir=self.cache)
        self.assertEqual((failures, [r['total'] for r in rows]), (0, [26]))
        before = sync.file_signature(path)
        after = before.copy()
        after[2] += 42
        with patch.object(sync, 'file_signature', side_effect=[before, after]), \
             patch.object(sync, 'read_records', side_effect=AssertionError('expected cached archive')):
            self.assertEqual(sync.collect_antigravity(self.home, cache_dir=self.cache), ([], 1))

    @unittest.skipUnless(compress, 'needs a Zstandard decoder')
    def test_out_of_contract_archive_isolated_from_normal_uploads(self):
        def data(thread='archived', model='model', when='2026-05-13T12:00:00Z'):
            usage = dict(input_tokens=20, output_tokens=2, total_tokens=22)
            rows = [dict(type='session_meta', payload=dict(id=thread)),
                    dict(type='turn_context', payload=dict(model=model)),
                    dict(type='token_usage_record', timestamp=when,
                         payload=dict(usage=usage, thread_token_usage=usage))]
            return b''.join(json.dumps(r).encode() + b'\n' for r in rows)
        (self.home / 'sessions' / 'ok.jsonl').write_bytes(data('good'))
        for case in (dict(model='\ud800'), dict(model='  '), dict(model=' \ufeff '),
                     dict(thread='antigravity:bad'),
                     dict(when='0001-01-01T00:00:00Z'), dict(when='2999-01-01T00:00:00Z')):
            with self.subTest(case=case):
                self.path.write_bytes(compress(data(**case)))
                for cache in (None, self.cache, self.cache):
                    events, failures = sync.collect(self.home, cache_dir=cache)
                    self.assertEqual((failures, [e['thread'] for e in events]), (1, ['good']))
        self.path.write_bytes(compress(data()))
        events, failures = sync.collect(self.home, cache_dir=self.cache)
        self.assertEqual((failures, sorted(e['thread'] for e in events)), (0, ['archived', 'good']))

    def test_archive_checks_both_formats_without_requiring_optional_counts(self):
        at = '2026-05-13T12:00:00Z'
        sparse = dict(input_tokens=10)
        bad = dict(input_tokens=10, output_tokens=1, total_tokens=10)
        for usage, cumulative in ((sparse, bad), (bad, sparse), (sparse, sparse)):
            row = dict(type='token_usage_record', timestamp=at,
                       payload=dict(usage=usage, thread_token_usage=cumulative))
            lines = [json.dumps(row).encode()]
            if usage == cumulative:
                self.assertEqual(list(sync.archive_records(lines)), [row])
            else:
                with self.assertRaises(ValueError):
                    list(sync.archive_records(lines))
        row = dict(type='event_msg', timestamp=at, payload=dict(type='token_count',
                   info=dict(total_token_usage=sparse, last_token_usage=bad)))
        with self.assertRaises(ValueError):
            list(sync.archive_records([json.dumps(row).encode()]))

    def test_quota_only_token_events_are_valid(self):
        row = dict(type='event_msg', payload=dict(type='token_count', info=None))
        self.assertEqual(list(sync.archive_records([json.dumps(row).encode()])), [row])
