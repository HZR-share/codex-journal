"""A local endpoint may be reused by a completely different database."""
import json
import pathlib
import tempfile
import unittest
import urllib.error
import uuid
from unittest.mock import patch

import sync


class LocalSyncTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = pathlib.Path(tmp.name)
        self.cfg = dict(site='http://127.0.0.1:5175', deviceId='a', antigravityEnabled=False)
        self.rows = [dict(id=str(i), day='2026-12-01', total=1) for i in range(610)]
        self.db = {}
        self.calls = []
        self.fault = None
        self.errors = 0
        self.other = []
        for mock in (patch.object(sync, 'ROOT', self.root),
                     patch.object(sync, 'collect', side_effect=lambda *a, **k: (self.rows, self.errors)),
                     patch.object(sync, 'collect_antigravity', side_effect=lambda *a, **k: (self.other, 0)),
                     patch.object(sync, 'request', self.request)):
            mock.start()
            self.addCleanup(mock.stop)

    def request(self, site, path, token, payload):
        if payload.get('action') == 'beginLocalSync':
            if self.fault in (400, 401, 403, 404, 405):
                raise urllib.error.HTTPError(site, self.fault, 'fixture', None, None)
            if self.fault == 'bad-handshake':
                return {'resume': True}
            key = payload['scope']
            resume = bool(payload['previous'] and self.db.get(key) == payload['previous'])
            session = self.db[key] if resume and payload['idle'] else str(uuid.uuid4())
            self.db[key] = session
            return dict(localSyncVersion=1, resume=resume, session=session)
        rows = payload['events']
        if rows:
            self.calls.append(len(rows))
        reply = dict(ok=True, accepted=len(rows), complete=payload['final'], publication='disabled')
        if payload.get('localCheckpoint'):
            self.assertFalse(payload['final'])
            self.assertFalse(rows)
            reply['localCheckpoint'] = True
        if 'localSync' in payload:
            identity = payload['localSync']
            self.assertEqual(self.db[identity['scope']], identity['session'])
            reply['session'] = identity['session']
            reply['batch'] = identity['batch'] + int(self.fault == 'wrong-batch')
            if rows:
                self.assertEqual(identity['batch'], len(self.calls)-1)
        if path.endswith('/antigravity'):
            reply['source'] = 'antigravity'
        if self.fault == 'lost-final' and payload['final']:
            raise OSError('lost ack')
        if self.fault == 'short' and rows:
            reply['accepted'] -= 1
        if self.fault == 'switched':
            reply['session'] = str(uuid.uuid4())
        if self.fault == 'legacy-response':
            reply.pop('session', None)
        return reply

    def send(self):
        self.calls.clear()
        return sync.sync_once(self.cfg, token='')

    def test_replay_changes_replacement_rollback_and_scope(self):
        production = self.root / 'state.json'
        production.write_text('{"remote":true}')
        self.assertEqual(self.send()['uploaded'], 610)
        self.assertEqual(self.calls, [300, 300, 10])
        old = self.db.copy()
        with patch.object(sync, 'write_json', side_effect=AssertionError('rewrote idle receipt')):
            self.assertEqual(self.send()['uploaded'], 0)
        self.rows.append(dict(id='extra', day='2026-12-01', total=1))
        self.assertEqual(self.send()['uploaded'], 1)
        self.rows[1]['total'] = 20
        self.assertEqual(self.send()['uploaded'], 1)
        self.db = old
        self.assertEqual(self.send()['uploaded'], 611)
        self.db.clear()
        self.assertEqual(self.send()['uploaded'], 611)
        self.assertEqual(self.send()['uploaded'], 0)
        for name, value in [('deviceId','b'), ('site','http://localhost:5175/')]:
            self.cfg[name] = value
            self.assertEqual(self.send()['uploaded'], 611)
            self.assertEqual(self.send()['uploaded'], 0)
        with patch.object(sync, 'JOURNAL_ZONE', 'UTC'):
            self.assertEqual(self.send()['uploaded'], 611)
        self.assertEqual(json.loads(production.read_text()), {'remote': True})

    def test_failed_handshake_and_unconfirmed_uploads_cannot_checkpoint(self):
        for failure in ['bad-handshake','lost-final','short','wrong-batch','switched','legacy-response',401,403]:
            with self.subTest(failure=failure):
                self.db.clear()
                self.fault = failure
                with self.assertRaises((RuntimeError, OSError)):
                    self.send()
                self.fault = None
                self.assertEqual(self.send()['uploaded'], 610)
                self.assertEqual(self.send()['uploaded'], 0)

    def test_old_server_always_receives_full_replay(self):
        self.assertEqual(self.send()['uploaded'], 610)
        self.assertEqual(self.send()['uploaded'], 0)
        for status in (400, 404, 405):
            self.fault = status
            self.assertEqual(self.send()['uploaded'], 610)
            self.assertEqual(self.send()['uploaded'], 610)
        self.assertFalse((self.root / 'state.json').exists())
        self.fault = None
        self.assertEqual(self.send()['uploaded'], 610)
        self.assertEqual(self.send()['uploaded'], 0)

    def test_incomplete_and_antigravity(self):
        self.errors = 1
        self.assertFalse(self.send()['coverageAdvanced'])
        self.assertEqual(self.send()['uploaded'], 0)
        self.errors = 0
        self.rows.append(dict(id='recovered', day='2026-12-01', total=10))
        self.assertEqual(self.send()['uploaded'], 1)
        self.cfg['antigravityEnabled'] = True
        self.other = [dict(id='other', day='2026-12-01', total=2)]
        self.assertEqual(self.send()['antigravityUploaded'], 1)
        self.assertEqual(self.send()['antigravityUploaded'], 0)
        self.db.clear()
        self.assertEqual(self.send()['antigravityUploaded'], 1)
        self.assertEqual(self.calls, [300, 300, 11, 1])

    def test_antigravity_device_confirmation_advances_before_codex_seal(self):
        self.cfg['antigravityEnabled'] = True
        self.rows = [dict(id='one', day='2026-12-01', total=5)]
        self.other = [dict(id='two', day='2026-12-01', total=26)]
        positions = []
        def observe(site, path, token, payload):
            if 'localSync' in payload:
                positions.append((path, payload['final'], payload['localSync']['batch']))
            return self.request(site, path, token, payload)
        with patch.object(sync, 'request', side_effect=observe):
            self.assertTrue(self.send()['ok'])
        self.assertEqual(positions, [('/api/sync', False, 0), ('/api/sync/antigravity', False, 1),
                                     ('/api/sync/antigravity', True, 2), ('/api/sync', True, 3)])
        self.assertEqual(self.send()['antigravityUploaded'], 0)
