import unittest, tempfile, pathlib, json, os, sqlite3
from contextlib import closing
from unittest.mock import patch
from types import SimpleNamespace
import sync
from sync import parse_records, project_source, read_records, collect, collect_antigravity
def r(t,p,ts='2026-10-23T16:01:00Z'):return {'type':t,'payload':p,'timestamp':ts}
def usage(i=100,o=10):return {'input_tokens':i,'output_tokens':o,'cached_input_tokens':i//2,'reasoning_output_tokens':o//2,'total_tokens':i+o}
class ParserTests(unittest.TestCase):
 def base(self):return [r('session_meta',{'id':'thread-a','cwd':'C:\\Work\\Journal'}),r('turn_context',{'model':'codex-test'})]
 def test_canonical_and_legacy_not_added_twice(self):
  u=usage();rs=self.base()+[r('token_usage_record',{'thread_id':'thread-a','usage':u,'thread_token_usage':u}),r('event_msg',{'type':'token_count','info':{'total_token_usage':u,'last_token_usage':u}})]
  es=parse_records(rs);self.assertEqual(len(es),1);self.assertEqual(es[0]['total'],110);self.assertEqual(es[0]['day'],'2026-10-24')
 def test_legacy_deltas_and_repeated_counts(self):
  rs=self.base()+[r('event_msg',{'type':'token_count','info':{'total_token_usage':u}}) for u in [usage(),usage(),usage(250,30)]]
  es=parse_records(rs);self.assertEqual(sum(e['total'] for e in es),280);self.assertEqual(len(es),2)
 def test_counter_reset(self):
  rs=self.base()+[r('event_msg',{'type':'token_count','info':{'total_token_usage':usage(400,50)}}),r('event_msg',{'type':'token_count','info':{'total_token_usage':usage(100,10),'last_token_usage':usage(100,10)}})]
  self.assertEqual(sum(e['total'] for e in parse_records(rs)),560)
 def test_no_dialogue_or_path_in_payload(self):
  rs=self.base()+[r('response_item',{'type':'message','content':'SECRET'}),r('token_usage_record',{'thread_id':'thread-a','usage':usage(),'thread_token_usage':usage()})]
  es=parse_records(rs,{'thread-a':{'title':'Task title','cwd':'C:\\Private\\Project'}})
  self.assertEqual(es[0]['project'],'Project');self.assertEqual(es[0]['summary'],'');self.assertNotIn('SECRET',str(es));self.assertNotIn('Private',str(es))

 def test_work_summary_uses_only_final_reply_on_the_same_hong_kong_day(self):
  a,b=usage(100,10),usage(300,30)
  final='已完成同步程序的回归检查，所有测试均通过。特意记录了另一条用于验证单条截取的说明。'
  def message(role,phase,value,stamp):
   return r('response_item',{'type':'message','role':role,'phase':phase,'content':[{'type':'output_text','text':value}]},stamp)
  records=self.base()+[
   r('token_usage_record',{'thread_id':'thread-a','usage':a,'thread_token_usage':a},'2026-11-19T15:57:00Z'),
   message('user','final_answer','已完成未公开的工作记录，只限本机使用。还有足够长的一句说明。','2026-11-19T15:58:00Z'),
   message('assistant','commentary','已完成未公开的工作记录，只限本机使用。还有足够长的一句说明。','2026-11-19T15:59:00Z'),
   r('token_usage_record',{'thread_id':'thread-a','usage':b,'thread_token_usage':b},'2026-11-19T16:01:00Z'),
   message('assistant','final_answer',final+'已保存到 C:/Users/private/secret.txt，可以访问报告。','2026-11-19T16:02:00Z')
  ]
  first,second=parse_records(records)
  self.assertEqual(first['summary'],'')
  self.assertEqual(second['summary'],'已完成同步程序的回归检查，所有测试均通过。')
  self.assertNotIn('private',second['summary'])

 def test_macos_project_name_omits_parent_path(self):
  rs=[r('session_meta',{'id':'thread-a','cwd':'/Users/example/Private/Journal'}),r('token_usage_record',{'thread_id':'thread-a','usage':usage(),'thread_token_usage':usage()})]
  es=parse_records(rs)
  self.assertEqual(es[0]['project'],'Journal');self.assertNotIn('Private',str(es))
 def test_mixed_format_and_canonical_replaces_legacy(self):
  a,b=usage(100,10),usage(300,30)
  rs=self.base()+[r('event_msg',{'type':'token_count','info':{'total_token_usage':a}}),r('token_usage_record',{'thread_id':'thread-a','usage':usage(200,20),'thread_token_usage':b}),r('event_msg',{'type':'token_count','info':{'total_token_usage':b}})]
  self.assertEqual(sum(e['total'] for e in parse_records(rs)),330)

class AntigravityTests(unittest.TestCase):
    def test_collect_deduplicates_clients_and_keeps_transcript_content_local(self):
        conversation = 'a0000000-0000-0000-0000-000000000000'
        response = {'type':'PLANNER_RESPONSE', 'source':'MODEL', 'status':'DONE',
                    'step_index':1, 'created_at':'2026-12-01T16:15:00Z',
                    'model':'test-model', 'input_tokens':10, 'cache_read_tokens':50,
                    'output_tokens':5, 'content':'local answer', 'thinking':'local thinking'}
        with tempfile.TemporaryDirectory() as directory:
            home = pathlib.Path(directory)
            for client in ('antigravity','antigravity-ide'):
                path = home/client/'brain'/conversation/'.system_generated'/'logs'/'transcript.jsonl'
                path.parent.mkdir(parents=True)
                rows = [response, {**response,'type':'USER_INPUT'}, {**response,'status':'RUNNING'},
                        {**response,'step_index':False}, {**response,'step_index':2,'created_at':'2026-12-01'}]
                path.write_text(''.join(json.dumps(row)+'\n' for row in rows),encoding='utf-8')
            events, failures = collect_antigravity(home)
        self.assertEqual(failures,0)
        self.assertEqual(len(events),1)
        self.assertEqual((events[0]['day'],events[0]['input'],events[0]['cached'],events[0]['total']),
                         ('2026-12-02',60,50,65))
        self.assertEqual(events[0]['project'],'new-chat')
        for value in ('local answer','local thinking',conversation):
            self.assertNotIn(value,str(events))

    def test_collect_maps_workspace_uris_inherits_parent_and_matches_codex_cwd(self):
        import sqlite3
        from contextlib import closing
        from sync import normalize_cwd
        parent = 'b0000000-0000-0000-0000-000000000001'
        child = 'b0000000-0000-0000-0000-000000000002'
        standalone = 'b0000000-0000-0000-0000-000000000003'
        response = {'type':'PLANNER_RESPONSE', 'source':'MODEL', 'status':'DONE',
                    'step_index':1, 'created_at':'2026-12-05T08:00:00Z',
                    'model':'test-model', 'input_tokens':20, 'cache_read_tokens':0,
                    'output_tokens':5}
        codex_cwd = r'\\?\E:\Demo Workspace'
        known_cwds = {normalize_cwd(codex_cwd): codex_cwd}
        with tempfile.TemporaryDirectory() as directory:
            home = pathlib.Path(directory)
            ag = home / 'antigravity'
            ag.mkdir()
            db_path = ag / 'conversation_summaries.db'
            with closing(sqlite3.connect(db_path)) as con:
                con.execute('CREATE TABLE conversation_summaries (conversation_id text, title text, workspace_uris text, parent_conversation_id text)')
                con.executemany('INSERT INTO conversation_summaries VALUES (?,?,?,?)', [
                    (parent, 'Workspace Refactor', '["file:///e%3A/Demo%20Workspace"]', ''),
                    (child, 'Subagent Browser', '[]', parent),
                    (standalone, 'General Chat', '', ''),
                ])
                con.commit()
            for cid in (parent, child, standalone):
                p = ag / 'brain' / cid / '.system_generated' / 'logs' / 'transcript.jsonl'
                p.parent.mkdir(parents=True)
                p.write_text(json.dumps(response) + '\n', encoding='utf-8')
            cache_dir = home / 'cache'
            with patch('sync.subprocess.run', return_value=SimpleNamespace(stdout='')):
                expected = project_source(codex_cwd)
                events, failures = collect_antigravity(home, cache_dir=cache_dir, known_cwds=known_cwds)
        self.assertEqual(failures, 0)
        by_title = {e['title']: e for e in events}
        self.assertEqual(by_title['Workspace Refactor']['project'], 'Demo Workspace')
        self.assertEqual(by_title['Workspace Refactor']['sourceKey'], expected['sourceKey'])
        self.assertEqual(by_title['Subagent Browser']['project'], 'Demo Workspace')
        self.assertEqual(by_title['Subagent Browser']['sourceKey'], expected['sourceKey'])
        self.assertEqual(by_title['General Chat']['project'], 'new-chat')
        self.assertNotIn('sourceKey', by_title['General Chat'])
        self.assertNotIn('file://', str(events))
        self.assertNotIn('e:\\', str(events).lower())

class RecordReadTests(unittest.TestCase):
 def test_corrupt_middle_preserves_valid_records_and_reports_failure(self):
  with tempfile.TemporaryDirectory() as root:
   path=pathlib.Path(root)/'records.jsonl'
   path.write_bytes(b'{"type":"one"}\nBROKEN\n{"type":"two"}\n')
   failures=[]
   self.assertEqual([r['type'] for r in read_records(path,failures.append)],['one','two'])
   self.assertEqual(failures,['corrupt_line'])
 def test_unfinished_tail_is_deferred_then_recovered(self):
  with tempfile.TemporaryDirectory() as root:
   path=pathlib.Path(root)/'records.jsonl'
   path.write_bytes(b'{"type":"one"}\n{"type":')
   failures=[]
   self.assertEqual(len(list(read_records(path,failures.append))),1)
   self.assertEqual(failures,['incomplete_tail'])
   path.write_bytes(b'{"type":"one"}\n{"type":"two"}\n')
   failures=[]
   self.assertEqual(len(list(read_records(path,failures.append))),2)
   self.assertEqual(failures,[])
 def test_collect_keeps_usage_but_blocks_coverage(self):
  with tempfile.TemporaryDirectory() as root:
   home=pathlib.Path(root);(home/'sessions').mkdir()
   records=ParserTests().base()+[r('token_usage_record',{'thread_id':'thread-a','usage':usage(),'thread_token_usage':usage()})]
   (home/'sessions'/'test.jsonl').write_text('\n'.join(json.dumps(row) for row in records)+'\nBROKEN\n')
   with patch('sync.project_source',return_value={}):
    events,failures=collect(home)
   self.assertEqual(sum(e['total'] for e in events),110)
   self.assertEqual(failures,1)
class SourceTests(unittest.TestCase):
 def setUp(self):project_source.cache_clear()
 def test_hyphenated_repository(self):
  with tempfile.TemporaryDirectory(prefix='journal-source-') as root, patch('sync.subprocess.run',return_value=SimpleNamespace(stdout='git@github.com:owner-with-hyphens/sample-app-repo.git\n')):
   source=project_source(root)
  self.assertEqual(source['sourceName'],'sample-app-repo');self.assertTrue(source['sourceKey'].startswith('repo:'))
  self.assertNotIn(root,str(source));self.assertNotIn('owner-with',str(source))
 def test_missing_directory_skips_git(self):
  with tempfile.TemporaryDirectory() as root, patch('sync.subprocess.run') as run:
   source=project_source(str(pathlib.Path(root)/'DeletedProject'))
   self.assertTrue(source['sourceKey'].startswith('local:'))
   run.assert_not_called()
 def test_alias_is_explicit_metadata(self):
  with patch('sync.subprocess.run',return_value=SimpleNamespace(stdout='')):
   source=project_source('/Users/example/Private/VoiceBridge','我的语音工具')
  self.assertEqual(source['sourceName'],'我的语音工具');self.assertIs(source['sourceAlias'],True)
 def test_local_name_without_parent_path(self):
  with patch('sync.subprocess.run',return_value=SimpleNamespace(stdout='')):
   source=project_source('C:\\Private\\VoiceBridge')
  self.assertEqual(source['sourceName'],'VoiceBridge');self.assertNotIn('Private',str(source))
 def test_site_manifest_in_workspace(self):
  with tempfile.TemporaryDirectory(prefix='journal-source-') as root:
   folder=pathlib.Path(root)/'.openai';folder.mkdir()
   (folder/'hosting.json').write_text(json.dumps({'project_id':'appgprj_example1234567890'}))
   source=project_source(root)
   alias=project_source(root,'自定义手账')
  self.assertEqual(source['sourceKey'],'site:appgprj_example1234567890')
  self.assertEqual(alias['sourceName'],'自定义手账')
 def test_parser_passes_alias(self):
  rs=[r('session_meta',{'id':'thread-a','cwd':'/Users/example/Project'}),r('token_usage_record',{'thread_id':'thread-a','usage':usage(),'thread_token_usage':usage()})]
  with patch('sync.subprocess.run',return_value=SimpleNamespace(stdout='')):
   e=parse_records(rs,aliases={'/Users/example/Project':'项目别名'})[0]
  self.assertEqual(e['sourceName'],'项目别名');self.assertIs(e['sourceAlias'],True)

class RequestRetryTests(unittest.TestCase):
 def test_retries_once_on_url_error_but_not_http_error(self):
  import io, urllib.error, sync
  calls=[]
  class FakeResp:
   def __enter__(self):return io.BytesIO(b'{"ok":true}')
   def __exit__(self,*args):return False
  class FakeOpener:
   def open(self,req,timeout=60):
    calls.append(timeout)
    if len(calls)==1:raise urllib.error.URLError('temporary')
    return FakeResp()
  test_site='https://journal.example.com'
  with patch('sync.urllib.request.build_opener',return_value=FakeOpener()),patch('sync.time.sleep'):
   self.assertEqual(sync.request(test_site,'/api/sync','tok',{'events':[]}),{'ok':True})
  self.assertEqual(len(calls),2)
  http_calls=[]
  class HttpErrOpener:
   def open(self,req,timeout=60):
    http_calls.append(timeout)
    raise urllib.error.HTTPError(test_site+'/api/sync',401,'Unauthorized',{},None)
  with patch('sync.urllib.request.build_opener',return_value=HttpErrOpener()),patch('sync.time.sleep') as sleep_mock:
   with self.assertRaises(urllib.error.HTTPError):sync.request(test_site,'/api/sync','tok',{'events':[]})
  self.assertEqual(len(http_calls),1);sleep_mock.assert_not_called()

 def test_retry_delay_handles_naive_rfc2822_date(self):
  from datetime import datetime, timedelta, timezone
  from email.utils import format_datetime
  future = datetime.now(timezone.utc) + timedelta(seconds=5)
  header = format_datetime(future, usegmt=False).replace('+0000', '-0000')
  delay = sync.retry_delay(header, 1.5)
  self.assertIsNotNone(delay)
  self.assertGreaterEqual(delay, 1.5)
  self.assertLessEqual(delay, 15.0)
  self.assertIsNone(sync.retry_delay('60', 1.5))


class OptimizationAndReliabilityTests(unittest.TestCase):
 def test_metadata_sorts_state_dbs_numerically(self):
  with tempfile.TemporaryDirectory() as root:
   home = pathlib.Path(root)
   for version, title in [(9, 'Old V9'), (10, 'New V10')]:
    with closing(sqlite3.connect(home / f'state_{version}.sqlite')) as con:
     con.execute('CREATE TABLE threads(id TEXT, title TEXT, cwd TEXT, model TEXT, summary TEXT)')
     con.execute('INSERT INTO threads VALUES(?,?,?,?,?)', ('t1', title, r'C:\Work\App', 'gpt-5', ''))
     con.commit()
   meta = sync.metadata(home)
   self.assertEqual(meta['t1']['title'], 'New V10')

 def test_windows_project_alias_matches_extended_prefix_cwd(self):
  project_source.cache_clear()
  codex_cwd = r'\\?\E:\Demo Workspace'
  aliases = {r'E:\Demo Workspace': '我的演示项目'}
  rs = [r('session_meta', {'id': 'thread-a', 'cwd': codex_cwd}),
        r('token_usage_record', {'thread_id': 'thread-a', 'usage': usage(), 'thread_token_usage': usage()})]
  with patch('sync.subprocess.run', return_value=SimpleNamespace(stdout='')):
   event = parse_records(rs, aliases=aliases)[0]
  self.assertEqual(event['project'], '我的演示项目')
  self.assertEqual(event['sourceName'], '我的演示项目')
  self.assertIs(event['sourceAlias'], True)

 def test_antigravity_workspace_uri_edge_cases(self):
  self.assertEqual(sync.antigravity_workspace_path('file://c:/Work/Demo/'), r'C:\Work\Demo')
  self.assertEqual(sync.antigravity_workspace_path('file:///e%3A/Demo%20Workspace/'), r'E:\Demo Workspace')
  self.assertEqual(sync.antigravity_workspace_path(
      ['untitled:Untitled-1', 'https://example.invalid/private', 'vscode-remote://ssh-remote+box/app', 'file:///E:/RealProj/']
  ), r'E:\RealProj')
  self.assertEqual(sync.antigravity_workspace_path(b'["file:///E:/BlobProj"]'), r'E:\BlobProj')
  self.assertEqual(sync.antigravity_workspace_path('https://example.invalid/only-url'), '')
  self.assertEqual(sync.normalize_cwd(r'\\?\unc\Server\Share\\Sub\\'), r'\\server\share\sub')

 def test_antigravity_cache_fast_path_tamper_and_duplicate_steps(self):
  cid = 'c0000000-0000-0000-0000-000000000001'
  resp = {'type': 'PLANNER_RESPONSE', 'source': 'MODEL', 'status': 'DONE',
          'step_index': 1, 'created_at': '2026-12-05T08:00:00Z',
          'model': 'test-model', 'input_tokens': 20, 'cache_read_tokens': 5, 'output_tokens': 5}
  with tempfile.TemporaryDirectory() as directory:
   home = pathlib.Path(directory)
   cache_dir = home / 'ag-cache'
   transcript = home / 'antigravity' / 'brain' / cid / '.system_generated' / 'logs' / 'transcript.jsonl'
   transcript.parent.mkdir(parents=True)
   # Duplicate step_index in one transcript must deduplicate without marking file ambiguous.
   transcript.write_text(json.dumps(resp) + '\n' + json.dumps(resp) + '\n', encoding='utf-8')
   scan1 = sync.SessionIndex()
   events1, fail1 = collect_antigravity(home, cache_dir=cache_dir, scan=scan1)
   self.assertEqual((len(events1), fail1), (1, 0))
   self.assertEqual(len(scan1.confirmed_files()), 1)
   self.assertFalse(scan1.ambiguous)
   # Confirmed warm scan hits cache without re-reading transcript or calling antigravity_usage.
   scan2 = sync.SessionIndex(scan1.confirmed_files())
   with patch.object(sync, 'antigravity_usage', side_effect=AssertionError('must hit cache')):
    events2, fail2 = collect_antigravity(home, cache_dir=cache_dir, scan=scan2)
   self.assertEqual((events2, fail2), (events1, 0))
   # Tampering with cache invalidates confirmed raw_hash AND fails check digest -> re-reads transcript.
   cache_file = next(cache_dir.glob('*.json'))
   tampered = json.loads(cache_file.read_bytes())
   tampered[1][0]['total'] = 999999
   cache_file.write_bytes(json.dumps(tampered).encode('utf-8'))
   scan3 = sync.SessionIndex(scan1.confirmed_files())
   events3, fail3 = collect_antigravity(home, cache_dir=cache_dir, scan=scan3)
   self.assertEqual((events3[0]['total'], fail3), (30, 0))

 def test_antigravity_truncation_during_read_discards_unstable_rows(self):
  cid = 'c0000000-0000-0000-0000-000000000002'
  resp = {'type': 'PLANNER_RESPONSE', 'source': 'MODEL', 'status': 'DONE',
          'step_index': 1, 'created_at': '2026-12-05T08:00:00Z',
          'model': 'test-model', 'input_tokens': 20, 'cache_read_tokens': 0, 'output_tokens': 5}
  with tempfile.TemporaryDirectory() as directory:
   home = pathlib.Path(directory)
   cache_dir = home / 'ag-cache'
   transcript = home / 'antigravity' / 'brain' / cid / '.system_generated' / 'logs' / 'transcript.jsonl'
   transcript.parent.mkdir(parents=True)
   transcript.write_text(json.dumps(resp) + '\n', encoding='utf-8')
   orig_sig = sync.file_signature(transcript)
   truncated_sig = [orig_sig[0], orig_sig[1], orig_sig[2] - 10, orig_sig[3] + 1, orig_sig[4]]
   sigs = iter([orig_sig, truncated_sig])
   with patch.object(sync, 'file_signature', side_effect=lambda p: next(sigs)):
    events, failures = collect_antigravity(home, cache_dir=cache_dir)
   self.assertEqual(events, [])
   self.assertEqual(failures, 1)
   self.assertFalse(list(cache_dir.glob('*.json')))

 def test_sync_once_reuses_metadata_without_duplicate_sqlite_read(self):
  with tempfile.TemporaryDirectory() as root:
   home = pathlib.Path(root) / '.codex'
   (home / 'sessions').mkdir(parents=True)
   with patch.object(sync, 'metadata', return_value={}) as meta_mock, \
        patch.object(sync, 'collect_antigravity', return_value=([], 0)):
    sync.sync_once({'codexHome': str(home), 'antigravityEnabled': True}, preview=True)
   self.assertEqual(meta_mock.call_count, 1)

 def test_work_sentences_skips_indented_code_and_private_patterns(self):
  text = '\n'.join([
      '    已完成缩进代码块中的输出不应被提取出来保存。',
      '\t已验证制表符缩进代码也不应被提取到摘要。',
      '已更新 ~/Documents/private.txt 文件内容，可供后续查阅。',
      '已确认使用 sk-proj1234567890abcdef 测试接口通过。',
      '已修复本地同步工具的 Token 用量统计缓存和锁竞争问题。',
      '这是用于保留多句筛选门槛的一句普通背景说明文字。',
  ])
  sentences = sync.work_sentences(text)
  self.assertEqual(sentences, ['已修复本地同步工具的 Token 用量统计缓存和锁竞争问题。'])

 def test_write_json_retries_transient_windows_permission_error(self):
  with tempfile.TemporaryDirectory() as root:
   target = pathlib.Path(root) / 'state.json'
   real_replace = os.replace
   calls = {'n': 0}
   def flaky_replace(src, dst):
    calls['n'] += 1
    if calls['n'] < 3:
     err = PermissionError('in use')
     err.winerror = 32
     raise err
    return real_replace(src, dst)
   # Keep pathlib and tempfile on the native OS while simulating Windows retries.
   with patch.object(sync, 'os', wraps=os) as windows_os, patch.object(sync.time, 'sleep'):
    windows_os.name = 'nt'
    windows_os.replace.side_effect = flaky_replace
    sync.write_json(target, {'ok': True}, fsync=True)
   self.assertEqual(calls['n'], 3)
   self.assertEqual(json.loads(target.read_text(encoding='utf-8')), {'ok': True})
   self.assertEqual(list(pathlib.Path(root).iterdir()), [target])

 def test_sync_slot_serializes_concurrent_runs(self):
  with tempfile.TemporaryDirectory() as root:
   with patch.object(sync, 'ROOT', pathlib.Path(root)):
    with sync.sync_slot(True) as first:
     self.assertTrue(first)
     with sync.sync_slot(True) as second:
      self.assertFalse(second)
    with sync.sync_slot(True) as third:
     self.assertTrue(third)
    self.assertEqual((pathlib.Path(root) / 'sync.lock').stat().st_size, 0)

 def test_installer_scripts_parity_and_lf_endings(self):
  sync_dir = pathlib.Path(__file__).resolve().parent
  self.assertEqual((sync_dir / 'install.ps1').read_bytes(), (sync_dir / '安装同步.ps1').read_bytes())
  self.assertEqual((sync_dir / 'uninstall.ps1').read_bytes(), (sync_dir / '卸载同步.ps1').read_bytes())
  for name in ('安装同步.command', '卸载同步.command'):
   raw = (sync_dir / name).read_bytes()
   self.assertNotIn(b'\r\n', raw, f'{name} must use LF line endings for macOS')
   self.assertTrue(raw.startswith(b'#!/bin/bash\n'))

 def test_antigravity_full_history_cache(self):
  cid = 'c0000000-0000-0000-0000-000000000003'
  old_resp = {'type': 'PLANNER_RESPONSE', 'source': 'MODEL', 'status': 'DONE',
              'step_index': 1, 'created_at': '2025-06-15T08:00:00Z',
              'model': 'test-model', 'input_tokens': 15, 'cache_read_tokens': 0, 'output_tokens': 5}
  new_resp = {'type': 'PLANNER_RESPONSE', 'source': 'MODEL', 'status': 'DONE',
              'step_index': 2, 'created_at': '2026-11-05T08:00:00Z',
              'model': 'test-model', 'input_tokens': 25, 'cache_read_tokens': 0, 'output_tokens': 5}
  with tempfile.TemporaryDirectory() as directory:
   home = pathlib.Path(directory)
   cache_dir = home / 'ag-cache'
   transcript = home / 'antigravity' / 'brain' / cid / '.system_generated' / 'logs' / 'transcript.jsonl'
   transcript.parent.mkdir(parents=True)
   transcript.write_text(json.dumps(old_resp) + '\n' + json.dumps(new_resp) + '\n', encoding='utf-8')
   # Default mode (no cutoff) collects all historical dates including 2025-06-15.
   scan_all = sync.SessionIndex()
   events_all, fail_all = collect_antigravity(home, cache_dir=cache_dir, scan=scan_all)
   self.assertEqual((len(events_all), fail_all), (2, 0))
   self.assertEqual([e['day'] for e in events_all], ['2025-06-15', '2026-11-05'])
   again, errors = collect_antigravity(home, cache_dir=cache_dir)
   self.assertEqual((len(again), errors), (2, 0))

 def test_work_summaries_enabled_for_all_dates_by_default_and_env_token_fallback(self):
  a = usage(100, 10)
  final = '已完成历史工作摘要提取的兼容性修复并验证通过。特意补充了一条足够长的背景说明文字用于校验。'
  records = ParserTests().base() + [
   r('token_usage_record', {'thread_id': 'thread-a', 'usage': a, 'thread_token_usage': a}, '2025-06-15T04:00:00Z'),
   r('response_item', {'type': 'message', 'role': 'assistant', 'phase': 'final_answer',
                       'content': [{'type': 'output_text', 'text': final}]}, '2025-06-15T04:05:00Z'),
  ]
  events = parse_records(records)
  self.assertEqual(events[0]['summary'], '已完成历史工作摘要提取的兼容性修复并验证通过。')
  # Headless Linux fallback reads CODEX_JOURNAL_TOKEN when OS credential store is unavailable.
  seen_tokens = []
  def fake_upload(site, path, token, evs, dev, final=False, **extra):
   seen_tokens.append(token)
   return {'ok': True, 'accepted': len(evs), 'filtered': 0, 'complete': final, 'publication': 'published'}
  with tempfile.TemporaryDirectory() as root:
   with patch.object(sync, 'ROOT', pathlib.Path(root)), \
        patch.object(sync, 'collect', return_value=([dict(id='e1', day='2025-06-15', total=10)], 0)), \
        patch.object(sync, 'credential', side_effect=RuntimeError('no keychain')), \
        patch.object(sync, 'confirmed_upload', side_effect=fake_upload), \
        patch.dict(sync.os.environ, {'CODEX_JOURNAL_TOKEN': '  env-secret-tok  '}):
    sync.sync_once({'site': 'https://journal.example.com', 'antigravityEnabled': False})
  self.assertEqual(seen_tokens, ['env-secret-tok', 'env-secret-tok'])

 def test_iter_batches_splits_large_summaries_by_byte_budget(self):
  small = [{'id': f's{i}', 'summary': ''} for i in range(301)]
  self.assertEqual([len(b) for b in sync.iter_batches(small)], [300, 1])
  heavy = [{'id': f'h{i}', 'summary': '完' * 1500} for i in range(250)]
  batches = list(sync.iter_batches(heavy))
  self.assertGreater(len(batches), 1)
  self.assertEqual(sum(len(b) for b in batches), 250)
  for batch in batches:
   size = len(json.dumps(batch, ensure_ascii=False, separators=(',', ':')).encode('utf-8'))
   self.assertLessEqual(size, sync.MAX_BATCH_BYTES)
  oversized = [{'id': 'huge', 'summary': 'x' * (sync.MAX_BATCH_BYTES + 100)}]
  self.assertEqual(len(list(sync.iter_batches(oversized))), 1)

 def test_codex_incremental_resume_with_summaries_and_rewrite_fallback(self):
  with tempfile.TemporaryDirectory() as root:
   home = pathlib.Path(root) / '.codex'
   cache = pathlib.Path(root) / 'cache'
   sess = home / 'sessions' / '2026' / '12' / '29' / 'active.jsonl'
   sess.parent.mkdir(parents=True)
   u1, u2 = usage(100, 10), usage(250, 30)
   turn1 = [
       r('session_meta', {'id': 'thread-a', 'cwd': r'C:\FakeWork\Demo'}),
       r('turn_context', {'model': 'gpt-5'}),
       r('token_usage_record', {'thread_id': 'thread-a', 'usage': u1, 'thread_token_usage': u1}, '2026-12-29T01:00:00Z'),
       r('response_item', {'type': 'message', 'role': 'assistant', 'phase': 'final_answer',
                           'content': [{'type': 'output_text', 'text': '已完成第一轮本地缓存和增量解析检查，结果全部正常。这是配套的第二句完整背景说明文字，用于满足双句筛选门槛。'}]}, '2026-12-29T01:01:00Z'),
   ]
   sess.write_text('\n'.join(json.dumps(x) for x in turn1) + '\n', encoding='utf-8')
   with patch('sync.subprocess.run', return_value=SimpleNamespace(stdout='')):
    idx1 = sync.SessionIndex()
    es1, f1 = collect(home, cache_dir=cache, include_summaries=True, index=idx1)
    self.assertEqual((len(es1), f1), (1, 0))
    self.assertIn('第一轮', es1[0]['summary'])
    # Active-write incomplete tail without trailing newline: deferred and not checkpointed.
    with sess.open('ab') as out:
     out.write(b'{"type":"token_usage_record","partial":')
    idx_inc = sync.SessionIndex(idx1.confirmed_files())
    es_inc, f_inc = collect(home, cache_dir=cache, include_summaries=True, index=idx_inc)
    self.assertEqual((len(es_inc), f_inc), (1, 1))
    # Replace tail with clean Turn 2 append (including a second final_answer on the same HK day).
    turn2 = [
        r('token_usage_record', {'thread_id': 'thread-a', 'usage': usage(150, 20), 'thread_token_usage': u2}, '2026-12-29T02:00:00Z'),
        r('response_item', {'type': 'message', 'role': 'assistant', 'phase': 'final_answer',
                            'content': [{'type': 'output_text', 'text': '已修复增量解析跨条目摘要同步逻辑，所有回归测试均通过。这是第二句配套背景说明文字，用于满足双句筛选门槛。'}]}, '2026-12-29T02:01:00Z'),
    ]
    sess.write_text('\n'.join(json.dumps(x) for x in turn1 + turn2) + '\n', encoding='utf-8')
    idx2 = sync.SessionIndex(idx1.confirmed_files())
    es2, f2 = collect(home, cache_dir=cache, include_summaries=True, index=idx2)
    es_full, f_full = collect(home, cache_dir=None, include_summaries=True)
    self.assertEqual((f2, f_full), (0, 0))
    self.assertEqual(es2, es_full)
    self.assertIn('跨条目摘要', es2[0]['summary'])
    self.assertIn('第一轮', es2[0]['summary'])
    # Rewrite prefix in-place while making file larger -> prefix_hash mismatch falls back to full parse.
    rewritten = [
        r('session_meta', {'id': 'thread-a', 'cwd': r'C:\FakeWork\Demo'}),
        r('turn_context', {'model': 'gpt-5-mini'}),
        r('token_usage_record', {'thread_id': 'thread-a', 'usage': usage(900, 90), 'thread_token_usage': usage(900, 90)}, '2026-12-29T01:00:00Z'),
        r('response_item', {'type': 'message', 'role': 'assistant', 'phase': 'commentary',
                            'content': [{'type': 'output_text', 'text': 'p' * 2000}]}, '2026-12-29T01:02:00Z'),
    ]
    sess.write_text('\n'.join(json.dumps(x) for x in rewritten) + '\n', encoding='utf-8')
    idx3 = sync.SessionIndex(idx2.confirmed_files())
    es3, f3 = collect(home, cache_dir=cache, include_summaries=True, index=idx3)
    self.assertEqual((len(es3), f3, es3[0]['total'], es3[0]['model']), (1, 0, 990, 'gpt-5-mini'))

 def test_antigravity_incremental_resume_and_rewrite_fallback(self):
  cid = 'd0000000-0000-0000-0000-000000000001'
  step1 = {'type': 'PLANNER_RESPONSE', 'source': 'MODEL', 'status': 'DONE',
           'step_index': 1, 'created_at': '2026-12-29T08:00:00Z',
           'model': 'gemini-2.5-pro', 'input_tokens': 20, 'cache_read_tokens': 10, 'output_tokens': 5}
  step2 = {**step1, 'step_index': 2, 'created_at': '2026-12-29T08:05:00Z', 'output_tokens': 15}
  with tempfile.TemporaryDirectory() as directory:
   home = pathlib.Path(directory)
   cache = home / 'ag-cache'
   transcript = home / 'antigravity' / 'brain' / cid / '.system_generated' / 'logs' / 'transcript.jsonl'
   transcript.parent.mkdir(parents=True)
   transcript.write_text(json.dumps(step1) + '\n', encoding='utf-8')
   scan1 = sync.SessionIndex()
   ev1, f1 = collect_antigravity(home, cache_dir=cache, scan=scan1)
   self.assertEqual((len(ev1), f1), (1, 0))
   # Append step2 and verify prefix_hash incremental resume decodes ONLY the appended line.
   with transcript.open('ab') as out:
    out.write((json.dumps(step2) + '\n').encode('utf-8'))
   decoded_counts = []
   real_decode = sync.decode_records
   def spy_decode(lines, on_error):
    items = list(real_decode(lines, on_error))
    decoded_counts.append(len(items))
    return iter(items)
   scan2 = sync.SessionIndex(scan1.confirmed_files())
   with patch.object(sync, 'decode_records', side_effect=spy_decode):
    ev2, f2 = collect_antigravity(home, cache_dir=cache, scan=scan2)
   ev_full, _ = collect_antigravity(home, cache_dir=None)
   self.assertEqual((f2, decoded_counts), (0, [1]))
   self.assertEqual(ev2, ev_full)
   # Rewrite prefix while making file larger -> falls back cleanly to full parse.
   step1_mod = {**step1, 'output_tokens': 99}
   transcript.write_text(json.dumps(step1_mod) + '\n' + json.dumps({'type': 'TOOL', 'pad': 'z' * 500}) + '\n', encoding='utf-8')
   scan3 = sync.SessionIndex(scan2.confirmed_files())
   ev3, f3 = collect_antigravity(home, cache_dir=cache, scan=scan3)
   self.assertEqual((len(ev3), f3, ev3[0]['output']), (1, 0, 99))

 def test_request_retries_transient_ssl_eof_not_cert_error(self):
  import io, ssl
  test_site = 'https://journal.example.com'
  calls = []
  class FakeResp:
   def __enter__(self): return io.BytesIO(b'{"ok":true}')
   def __exit__(self, *args): return False
  class SslEofOpener:
   def open(self, req, timeout=60):
    calls.append(1)
    if len(calls) == 1: raise ssl.SSLEOFError('unexpected eof')
    return FakeResp()
  with patch('sync.urllib.request.build_opener', return_value=SslEofOpener()), patch('sync.time.sleep'):
   self.assertEqual(sync.request(test_site + '/', '/api/sync', '\ufeff tok ', {'events': []}), {'ok': True})
  self.assertEqual(len(calls), 2)
  cert_calls = []
  class CertErrOpener:
   def open(self, req, timeout=60):
    cert_calls.append(1)
    raise ssl.SSLCertVerificationError(1, 'cert mismatch')
  with patch('sync.urllib.request.build_opener', return_value=CertErrOpener()), patch('sync.time.sleep') as slp:
   with self.assertRaises(ssl.SSLCertVerificationError):
    sync.request(test_site, '/api/sync', 'tok', {'events': []})
  self.assertEqual(len(cert_calls), 1)
  slp.assert_not_called()

 def test_trim_launch_log_wait_interval_and_stdio_safety(self):
  with tempfile.TemporaryDirectory() as root:
   rpath = pathlib.Path(root)
   log = rpath / 'launch.log'
   log.write_bytes(b'x' * 2048)
   with patch.object(sync, 'ROOT', rpath):
    sync._trim_launch_log(max_bytes=1024)
   self.assertFalse(log.exists())
   self.assertEqual((rpath / 'launch.log.1').stat().st_size, 2048)
   # Simulate OS sleep: wall clock advances past target on first check.
   wall_values = iter([1000.0, 2000.0])
   with patch.object(sync, 'ROOT', rpath), patch.object(sync.time, 'time', side_effect=lambda: next(wall_values)), \
        patch.object(sync.time, 'sleep') as slp:
    self.assertTrue(sync._wait_interval(300))
   slp.assert_not_called()
  # pythonw.exe safety (None stdout/stderr) + TTY backslashreplace safety.
  reconfigured = []
  class FakeTty:
   def isatty(self): return True
   def reconfigure(self, **kwargs): reconfigured.append(kwargs)
  with patch.object(sync.sys, 'stdout', None), patch.object(sync.sys, 'stderr', FakeTty()):
   sync._configure_stdio()
  self.assertEqual(reconfigured, [{'errors': 'backslashreplace'}])

if __name__=='__main__':unittest.main()
