import json
import os
import pathlib
import tempfile
import unittest
from unittest.mock import patch

import sync

TEST_SITE = 'https://journal.example.com'


class ConfigureTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        root = patch.object(sync, 'ROOT', pathlib.Path(directory.name))
        root.start()
        self.addCleanup(root.stop)
        credentials = patch.object(sync, 'credential')
        self.credential = credentials.start()
        self.addCleanup(credentials.stop)
        self.path = sync.ROOT / 'config.json'
        self.previous = dict(site=TEST_SITE, deviceId='stable', name='Workstation-A',
                             includeWorkSummaries=False, antigravityEnabled=False,
                             projectAliases={'example': 'Project-A'}, codexHome='sessions',
                             custom={'enabled': False})

    def test_fresh_registration_and_credential_only_rotation(self):
        sync.configure(dict(site=TEST_SITE + '/', token='fixture-one'))
        settings = sync.read_config()
        self.assertTrue(settings['deviceId'] and settings['name'])
        self.assertEqual(settings['site'], TEST_SITE)
        self.assertNotIn('token', settings)
        self.credential.assert_called_once_with('fixture-one')
        self.path.write_text(json.dumps(self.previous), encoding='utf-8-sig')
        with patch.object(sync, 'write_json') as write:
            sync.configure(dict(site=TEST_SITE, token='fixture-two'))
            write.assert_not_called()
        self.assertEqual(sync.read_config(), self.previous)
        self.credential.assert_called_with('fixture-two')

    def test_upgrade_preserves_settings_and_removes_plaintext_token(self):
        old = dict(self.previous, token='old-fixture')
        self.path.write_text(json.dumps(old), encoding='utf-8')
        sync.configure(dict(site=TEST_SITE, token='new-fixture'))
        self.assertEqual(sync.read_config(), self.previous)
        self.credential.assert_called_once_with('new-fixture')

    def test_invalid_config_does_not_rotate_credentials(self):
        for old in ['[', '[]']:
            self.path.write_text(old, encoding='utf-8')
            with self.subTest(old=old), self.assertRaises((ValueError, RuntimeError)):
                sync.configure(dict(site=TEST_SITE, token='fixture'))
            self.assertEqual(self.path.read_text(encoding='utf-8'), old)
        self.path.unlink()
        for cfg in [dict(site='http://remote.example.com', token='fixture'), dict(site='', token='fixture')]:
            with self.assertRaises(RuntimeError):
                sync.configure(cfg)
        self.credential.assert_not_called()
        self.assertFalse(self.path.exists())

    def test_failed_credential_or_file_write_preserves_existing_config(self):
        self.path.write_text(json.dumps(self.previous), encoding='utf-8')
        self.credential.side_effect = OSError('credential store unavailable')
        with self.assertRaises(OSError):
            sync.configure(dict(site=TEST_SITE, name='changed', token='fixture'))
        self.assertEqual(sync.read_config(), self.previous)
        self.credential.side_effect = None
        with patch.object(sync.os, 'replace', side_effect=OSError('locked')), self.assertRaises(OSError):
            sync.configure(dict(site=TEST_SITE, name='changed', token='fixture'))
        self.assertEqual(sync.read_config(), self.previous)
        self.assertEqual(list(sync.ROOT.iterdir()), [self.path])

    def test_configure_sanitizes_bom_whitespace_and_rejects_control_chars(self):
        self.path.write_text(json.dumps({**self.previous, 'site': TEST_SITE + '/'}), encoding='utf-8')
        sync.configure(dict(site=' ' + TEST_SITE + '/ ', token='\ufeff  clean-token \r\n'))
        self.credential.assert_called_once_with('clean-token')
        self.assertEqual(sync.read_config()['site'], TEST_SITE)
        self.credential.reset_mock()
        for bad in ['line1\nline2', 'tok\x00en']:
            with self.subTest(bad=bad), self.assertRaises(RuntimeError):
                sync.configure(dict(site=TEST_SITE, token=bad))
        self.credential.assert_not_called()


@unittest.skipUnless(os.name == 'nt', 'Windows Credential Manager')
class CredentialRemovalTests(unittest.TestCase):
    def test_already_absent_is_allowed_but_denied_is_reported(self):
        with patch.object(sync.ctypes, 'WinDLL') as library, patch.object(sync.ctypes, 'get_last_error') as error:
            delete = library.return_value.CredDeleteW
            delete.return_value = 0
            error.return_value = 1168
            sync.credential(remove=True)
            self.assertEqual(delete.call_args.args[0].value, sync.CREDENTIAL)
            error.return_value = 5
            with self.assertRaises(OSError):
                sync.credential(remove=True)
            delete.return_value = 1
            sync.credential(remove=True)
