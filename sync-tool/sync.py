"""Codex Journal: local metadata-only collector. Python 3.10+, optional Zstandard support."""
import tempfile
import http.client
import ssl
from email.utils import parsedate_to_datetime
import argparse, ctypes, functools, re, subprocess, urllib.parse, hashlib, json, logging, os, pathlib, socket, sqlite3, sys, time, urllib.error, urllib.request
from contextlib import closing, contextmanager
from datetime import datetime, timezone, timedelta
from logging.handlers import RotatingFileHandler

ROOT = (pathlib.Path(os.environ['LOCALAPPDATA']) / 'CodexJournal') if os.name == 'nt' else pathlib.Path.home() / 'Library' / 'Application Support' / 'CodexJournal'
SITE = os.environ.get('CODEX_JOURNAL_SITE', '').rstrip('/')
JOURNAL_ZONE = "Asia/Hong_Kong"
if JOURNAL_ZONE in ('Asia/Hong_Kong', 'Asia/Shanghai'):
    HK = timezone(timedelta(hours=8))
else:
    from zoneinfo import ZoneInfo
    HK = ZoneInfo(JOURNAL_ZONE)
CREDENTIAL = 'CodexJournal/default'
FIELDS = ('input_tokens','cached_input_tokens','output_tokens','reasoning_output_tokens','total_tokens')


def valid_day(value):
    if not isinstance(value, str):
        return ''
    text = value.strip()
    if not re.fullmatch(r'\d{4}-\d{2}-\d{2}', text):
        return ''
    try:
        datetime.strptime(text, '%Y-%m-%d')
    except ValueError:
        return ''
    return text


def valid_site_url(value):
    if not isinstance(value, str):
        return ''
    url = value.strip().rstrip('/')
    if not url:
        return ''
    parsed = urllib.parse.urlsplit(url)
    if parsed.query or parsed.fragment or parsed.username or parsed.password or not parsed.hostname:
        return ''
    if parsed.scheme == 'https':
        return url
    if parsed.scheme == 'http' and parsed.hostname in ('127.0.0.1', 'localhost'):
        return url
    return ''

def digest(value):
    return hashlib.sha256(json.dumps(value,sort_keys=True,ensure_ascii=False,separators=(',',':')).encode()).hexdigest()

def normalize(u):
    get=lambda k:max(0,int(u.get(k,0) or 0))
    i,o=get('input_tokens'),get('output_tokens')
    return {'input':i,'cached':min(i,get('cached_input_tokens')),'output':o,'reasoning':min(o,get('reasoning_output_tokens')),'total':i+o}

def stamp(s):
    return datetime.fromisoformat(s.replace('Z','+00:00'))

def _state_db_key(path):
    match = re.fullmatch(r'state_(\d+)\.sqlite', path.name)
    return (1, int(match.group(1)), path.name) if match else (0, 0, path.name)


def _open_ro_sqlite(path):
    con = sqlite3.connect(path.resolve().as_uri() + '?mode=ro', uri=True, timeout=5)
    try:
        con.execute('PRAGMA query_only = ON')
    except sqlite3.Error:
        con.close()
        raise
    return closing(con)


def metadata(home):
    result={}
    for path in sorted(home.glob('state_*.sqlite'), key=_state_db_key, reverse=True):
        if not path.is_file():
            continue
        try:
            with _open_ro_sqlite(path) as con:
                con.row_factory=sqlite3.Row
                cols={r[1] for r in con.execute('pragma table_info(threads)')}
                selected=[k for k in ('id','title','cwd','model','summary') if k in cols]
                if 'id' in selected:
                    for r in con.execute('SELECT '+','.join(selected)+' FROM threads'):
                        thread_id = r['id']
                        if not thread_id or thread_id in result:
                            continue
                        item = dict(r)
                        summary = item.get('summary')
                        if isinstance(summary, str) and summary.strip() and not PRIVATE_DETAIL.search(summary):
                            item['summary'] = summary.strip()[:1500]
                        else:
                            item.pop('summary', None)
                        result[thread_id] = item
        except sqlite3.Error:
            # Do not turn a transient lock into a mass rename and re-upload.
            raise OSError('metadata_unavailable') from None
    return result

@functools.lru_cache(maxsize=512)
def project_source(cwd, alias=''):
    if not cwd:
        return {}
    label=pathlib.PureWindowsPath(cwd).name if '\\' in cwd else pathlib.PurePosixPath(cwd).name
    # Read only this workspace's hosting manifest, not parent/private contents.
    site_id=''
    try:
        manifest=pathlib.Path(cwd)/'.openai'/'hosting.json'
        if cwd and manifest.is_file():
            settings = json.loads(manifest.read_text(encoding='utf-8'))
            candidate = settings.get('project_id', '') if isinstance(settings, dict) else ''
            if re.fullmatch(r'appgprj_[a-z0-9]+',candidate,re.I):site_id=candidate
    except (OSError,ValueError,TypeError):pass
    site=re.search(r'appgprj_[a-z0-9]+',site_id or cwd,re.I)
    explicit={'sourceName':alias[:60],'sourceAlias':True} if alias else {}
    if site:
        result={'sourceKey':'site:'+site.group(0)}
        result.update(explicit)
        return result
    if re.match(r'^(new-chat|referenced-chatgpt|\d+-.*library|work|tmp|desktop|downloads)',label,re.I):return {}
    def local_source():
        return {'sourceKey':'local:'+digest([socket.gethostname(),cwd])[:24],'sourceName':label[:60],**explicit}
    try:
        # Removed temporary workspaces cannot have a reachable repository.
        if not pathlib.Path(cwd).is_dir():
            return local_source()
        remote=subprocess.run(
            ['git','-C',cwd,'config','--get','remote.origin.url'],
            capture_output=True,text=True,timeout=2,check=False,
            creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0),
        ).stdout.strip()
        if remote:
            if '://' in remote:
                url=urllib.parse.urlsplit(remote);host=url.hostname or '';repo=url.path.strip('/')
            else:
                host,repo=remote.split(':',1);host=host.split('@')[-1]
            repo=re.sub(r'\.git$','',repo)
            return {'sourceKey':'repo:'+digest([host.lower(),repo.lower()])[:24],'sourceName':repo.split('/')[-1][:60],**explicit}
    except (OSError,ValueError,subprocess.TimeoutExpired):pass
    return local_source()

# Summaries extract concise work outcomes and never include complete final replies.
WORK_SUMMARIES_FROM = ''  # Optional YYYY-MM-DD cutoff; empty extracts for all dates when enabled
WORK_RESULT = re.compile(
    r'已(?:完成|生成|更新|修复|整理|确认|检查|验证|实现|修改|保存|通过)|未(?:确认|证实|验证|完成|复现)|'
    r'排查|复核|补充|报告|测试|检查|发现|结论|交付|仍(?:待|未)|'
    r'\b(?:fixed|implemented|updated|added|verified|confirmed|found|tested|passed|remains|generated|completed)\b',
    re.I,
)
PRIVATE_DETAIL = re.compile(
    r'(?:[a-z][a-z0-9+.-]*://|www\.|[a-z]:[\\/]|\\\\|(?<![\w])/(?:[\w.@~-]+/)+|(?<![\w])~/|'
    r'[\w.+-]+@[\w.-]+\.[a-z]{2,}|\b(?:\d{1,3}\.){3}\d{1,3}\b|'
    r'\b(?:bearer|api[_ -]?key|password|cookie|(?:access|refresh|auth|id|session)[_ -]?token|private[_ -]?key|secret)\b|'
    r'\bauthorization\s*[:=]|(?:sk-|hf_|gh[pousr]_|github_pat_|AKIA)[A-Za-z0-9_-]{12,}|'
    r'\b[A-Za-z0-9_-]{32,}\b|账号|密码|凭据|身份证|手机号|密钥|令牌|[<>])',
    re.I,
)
_FENCED_CODE = re.compile(r'(?ms)^[ \t]*(?:\x60{3,}|~{3,}).*?(?:^[ \t]*(?:\x60{3,}|~{3,})[^\n]*|\Z)')
_MD_LINK = re.compile(r'!?\[([^\]\n]*)\]\((?:[^()\n]|\([^()\n]*\))*\)')
_INLINE_CODE = re.compile(r'\x60[^\x60\n]*\x60')
_LIST_PREFIX = re.compile(r'^\s*(?:[-*+]|\d+[.)])\s+')
_SENTENCE_SPLIT = re.compile(r'(?<=[。！？])\s*|(?<=[.!?])\s+')


def work_sentences(answer):
    answer = _FENCED_CODE.sub('', answer)
    answer = _MD_LINK.sub(r'\1', answer)
    answer = _INLINE_CODE.sub('', answer)
    sentences = []
    for line in answer.splitlines():
        if line.startswith(('    ', '\t')) or line.lstrip().startswith(('>', '#', '|', '<', '::')):
            continue
        line = _LIST_PREFIX.sub('', line).replace('**', '')
        for part in _SENTENCE_SPLIT.split(line):
            part = ' '.join(part.split())
            if 18 <= len(part) <= 210 and not PRIVATE_DETAIL.search(part):
                sentences.append(part)
    # Preserve a small number of concrete outcome sentences per completed turn.
    if len(sentences) < 2:
        return []
    return list(dict.fromkeys(s for s in sentences if WORK_RESULT.search(s)))[:min(3, len(sentences)-1)]


def final_answer(payload):
    if (payload.get('type'), payload.get('role'), payload.get('phase')) != ('message', 'assistant', 'final_answer'):
        return ''
    content = payload.get('content')
    if not isinstance(content, list):
        return ''
    return '\n'.join(
        item['text'] for item in content
        if isinstance(item, dict) and item.get('type') == 'output_text' and isinstance(item.get('text'), str)
    )


def _valid_checkpoint(checkpoint):
    if not isinstance(checkpoint, dict):
        return False
    prefix = checkpoint.get('prefix')
    cursor = checkpoint.get('cursor')
    if not (isinstance(prefix, str) and isinstance(cursor, dict)
            and isinstance(cursor.get('session'), dict)
            and isinstance(cursor.get('cumulative'), dict)
            and isinstance(cursor.get('epochs'), dict)
            and isinstance(cursor.get('streams'), dict)
            and isinstance(cursor.get('pending_usage'), dict)
            and isinstance(cursor.get('responses'), dict)
            and isinstance(cursor.get('turn_index'), int)):
        return False
    outcomes = cursor.get('outcomes')
    if outcomes is not None:
        if not (isinstance(outcomes, list) and all(
            isinstance(item, list) and len(item) == 3
            and isinstance(item[0], str) and isinstance(item[1], str)
            and isinstance(item[2], list) and all(isinstance(s, str) for s in item[2])
            for item in outcomes
        )):
            return False
    return True


def _normalize_aliases(aliases):
    if not aliases:
        return {}
    normalized = {}
    for key, value in aliases.items():
        norm = normalize_cwd(key)
        if norm and norm not in normalized:
            normalized[norm] = value
    return normalized


def lookup_alias(aliases, cwd, normalized_aliases=None):
    if not aliases or not cwd:
        return ''
    alias = aliases.get(cwd)
    if alias:
        return alias
    norm = normalize_cwd(cwd)
    if not norm:
        return ''
    if normalized_aliases is not None:
        return normalized_aliases.get(norm, '')
    for key, value in aliases.items():
        if normalize_cwd(key) == norm:
            return value
    return ''


def parse_records(records, meta=None, aliases=None, source_dirs=None, include_summaries=True, *, audit=None, cursor=None, existing=(), normalized_aliases=None, summaries_from=None):
    """Keep historical storage keys stable, but measure the two streams independently."""
    meta = meta or {}
    aliases = aliases or {}
    summary_cutoff = valid_day(WORK_SUMMARIES_FROM) if summaries_from is None else summaries_from
    if aliases and normalized_aliases is None:
        normalized_aliases = _normalize_aliases(aliases)
    start = cursor or {}
    session = start.get('session', {})
    model = start.get('model', '未知模型')
    cumulative = start.get('cumulative', {})
    epochs = start.get('epochs', {})
    streams = start.get('streams', {})
    responses = start.get('responses', {})
    pending_usage = start.get('pending_usage', {})
    turn = start.get('turn', '')
    turn_index = start.get('turn_index', 0)
    events = {row['id']: dict(row) for row in existing}
    outcomes = {}
    if include_summaries:
        for item in start.get('outcomes') or ():
            if isinstance(item, list) and len(item) == 3:
                outcomes[(item[0], item[1])] = list(item[2])
    cwd_cache={}
    for r in records:
        p=r.get('payload') or {};typ=r.get('type')
        if typ=='session_meta':
            session=p
            continue
        if typ=='turn_context' or (typ=='event_msg' and p.get('type')=='task_started'):
            turn_index += 1
            turn = p.get('turn_id') or f'local:{turn_index}'
        if typ=='turn_context':
            model=p.get('model') or model
            continue
        if typ=='response_item':
            answer=final_answer(p) if include_summaries else ''
            if answer:
                thread=str(session.get('id') or session.get('session_id') or '')
                try:day=stamp(r.get('timestamp') or '').astimezone(HK).date().isoformat()
                except (TypeError,ValueError):continue
                if thread and (not summary_cutoff or day >= summary_cutoff):
                    sentences=work_sentences(answer)
                    if sentences:
                        key=(thread,day)
                        outcomes[key]=list(dict.fromkeys(sentences+outcomes.get(key,[])))[:5]
            continue
        canonical=typ=='token_usage_record'
        legacy=typ=='event_msg' and p.get('type')=='token_count'
        if not(canonical or legacy):continue
        thread=str(p.get('thread_id') or session.get('id') or session.get('session_id') or '')
        if not thread:continue
        info=p.get('info') or {}
        total=p.get('thread_token_usage') if canonical else info.get('total_token_usage')
        if not isinstance(total,dict):continue
        in_total=int(total.get('input_tokens',0) or 0)
        out_total=int(total.get('output_tokens',0) or 0)
        # Reproduce former IDs for existing installations only. Never use
        # the mixed high-water mark to calculate a response's token delta.
        prev=cumulative.get(thread,{})
        if prev and (in_total<int(prev.get('input_tokens',0) or 0) or out_total<int(prev.get('output_tokens',0) or 0)):epochs[thread]=epochs.get(thread,0)+1
        key='u-'+digest([thread,epochs.get(thread,0),in_total,out_total])
        if canonical and not isinstance(p.get('usage'),dict):continue
        cumulative[thread]=total
        rawtime=r.get('timestamp')
        if not rawtime:continue
        try:t=stamp(rawtime)
        except (TypeError,ValueError):continue
        stream = streams.setdefault(thread, {})
        kind = 'new' if canonical else 'old'
        before = stream.get(kind)
        counts = [int(total.get(k) or 0) for k in FIELDS]
        response = p.get('response_id') if canonical else None
        rid = digest([thread,response]) if response else None
        if rid and rid in responses:
            # Replays must not advance either stream or claim a second slot.
            continue
        if not canonical and counts == before:
            continue
        stream[kind] = counts
        delta = [x-y for x,y in zip(counts,before)] if before is not None else None
        reset = delta is not None and (delta[0]<0 or delta[2]<0)
        last = info.get('last_token_usage')
        if canonical:
            u = p['usage']
        elif reset:
            u = last if isinstance(last,dict) else total
        else:
            u = dict(zip(FIELDS,delta)) if delta is not None else total
        n=normalize(u)
        if not n['total']:continue
        # Only adjacent opposite records can pair. Match the complete vector
        # against the independent legacy delta (and last usage when supplied).
        # The first slot survives even on a later append or reverse ordering.
        item = dict(kind=kind, turn=p.get('turn_id') or turn, time=t.timestamp(),
                    counts=counts, delta=delta, usage=n, key=key, reset=reset,
                    last=normalize(last) if isinstance(last,dict) else None)
        other = pending_usage.pop(thread,None)
        matched = False
        if other and other['kind']!=kind and item['turn']==other['turn']:
            new,old = (item,other) if canonical else (other,item)
            same = new['counts']==old['counts']
            vector = [new['usage'][field] for field in ('input','cached','output','reasoning','total')]
            aligned = (old['delta']==vector and old['last'] in (None,new['usage'])
                       and new['delta'] in (None,vector) and not new['reset'])
            if same or (aligned and abs(new['time']-old['time'])<=3):
                matched = True
                if audit is not None and key!=other['key'] and aligned and item['turn']:
                    def iso(ts):
                        return datetime.fromtimestamp(ts,timezone.utc).isoformat(timespec='milliseconds').replace('+00:00','Z')
                    audit.append(dict(keep=other['key'],drop=key,at=iso(other['time']),
                                      otherAt=iso(item['time']),**new['usage']))
                key = other['key']
                if not canonical:
                    continue
        if not matched:
            if rid and key in events:
                key = 'u-'+rid
                item['key'] = key
            pending_usage[thread] = item
        if rid:responses[rid]=key
        m=meta.get(thread,{})
        cwd=m.get('cwd') or session.get('cwd') or ''
        if source_dirs is not None:
            source_dirs.add(cwd)
        resolved=cwd_cache.get(cwd)
        if resolved is None:
            alias=lookup_alias(aliases, cwd, normalized_aliases)
            project=alias or (pathlib.PureWindowsPath(cwd).name if '\\' in cwd else pathlib.PurePosixPath(cwd).name) or '未分类项目'
            if len(project)>100:project=project[:100]
            resolved=(project, project_source(cwd, alias))
            cwd_cache[cwd]=resolved
        project, source = resolved
        title=m.get('title') or '未命名任务'
        summary=m.get('summary') or ''
        events[key]={'id':key,'thread':thread,'occurred':t.astimezone(timezone.utc).isoformat().replace('+00:00','Z'),'day':t.astimezone(HK).date().isoformat(),'title':title[:300],'summary':summary[:1500],'project':project,'model':model if model!='未知模型' else (m.get('model') or model),**source,**n}
    if include_summaries and outcomes:
        for event in events.values():
            db_summary = meta.get(event['thread'], {}).get('summary') or ''
            if not db_summary:
                extracted = '\n'.join(outcomes.get((event['thread'], event['day']), []))
                if extracted:
                    event['summary'] = extracted
    if cursor is not None:
        # Never persist the full session_meta or a response. Save only the
        # previously seen identity, counters, model, and filtered outcomes required for a delta.
        cursor.clear()
        session_id = str(session.get('id') or session.get('session_id') or '')
        cwd = session.get('cwd') or ''
        if (events and (not session_id or session_id in cumulative)
                and (not cwd or (source_dirs and cwd in source_dirs)) and isinstance(model, str)
                and all(u.get(k) is None or type(u[k]) is int for u in cumulative.values() for k in FIELDS)):
            state = dict(
                session={'id': session_id, 'cwd': cwd}, model=model, epochs=epochs,
                streams=streams, responses=responses, pending_usage=pending_usage,
                turn=turn, turn_index=turn_index,
                cumulative={key: {k: u.get(k) or 0 for k in FIELDS} for key, u in cumulative.items()},
            )
            if include_summaries and outcomes:
                state['outcomes'] = [[t_id, d_key, sents] for (t_id, d_key), sents in outcomes.items()]
            cursor.update(state)
    return list(events.values())

def _zstd_executable():
    # Do not let Windows search the working directory or run a .bat/.cmd shim.
    paths = os.get_exec_path()
    if sys.platform == 'darwin':  # launchd often omits Homebrew from PATH.
        paths += ['/opt/homebrew/bin', '/usr/local/bin']
    for directory in paths:
        candidate = pathlib.Path(directory) / ('zstd.exe' if os.name == 'nt' else 'zstd')
        if candidate.is_absolute() and candidate.is_file() and os.access(candidate, os.X_OK):
            return candidate
    raise OSError('zstd_unavailable')


def _zstd_cli_lines(stream):
    with subprocess.Popen([str(_zstd_executable()), '-qdc'], stdin=stream, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL, bufsize=1024 * 1024) as process:
        try:
            yield from process.stdout
            if process.wait():
                raise ValueError('invalid_zstd')
        finally:
            if process.poll() is None:
                process.kill()


def _zstd_decoder():
    try:
        from compression import zstd
    except ImportError:
        try:
            import zstandard
        except ImportError:
            return None
        return zstandard.ZstdDecompressor().decompressobj, zstandard.ZstdError
    return zstd.ZstdDecompressor, zstd.ZstdError


def _zstd_lines(stream):
    # Frame boundaries can occur inside a JSON line. Require a complete final
    # frame even when a truncated archive ends just after a valid record.
    backend = _zstd_decoder()
    if backend is None:
        yield from _zstd_cli_lines(stream)
        return
    decoder, error = backend
    frame = None
    tail = bytearray()
    complete = False
    try:
        while chunk := stream.read(4096):
            while chunk:
                if frame is None:
                    frame = decoder()
                data = frame.decompress(chunk)
                start = 0
                while (end := data.find(b'\n', start)) != -1:
                    tail.extend(data[start:end + 1])
                    yield bytes(tail)
                    tail.clear()
                    start = end + 1
                tail.extend(data[start:])
                complete = frame.eof
                chunk = frame.unused_data if complete else b''
                if complete:
                    frame = None
    except error:
        raise ValueError('invalid_zstd') from None
    if not complete:
        raise ValueError('incomplete_zstd')
    if tail:
        yield bytes(tail)


def read_records(path, on_error=None):
    """Keep valid records while making corrupt and unfinished lines observable.

    An invalid unterminated final line is an active-write candidate, not confirmed
    corruption. Neither case can establish complete coverage until reread succeeds.
    No line contents or local paths are written to logs.
    """
    with open(path, 'rb', buffering=1024 * 1024) as f:
        if str(path).endswith('.jsonl.zst'):
            # A compressed archive is indivisible. Never salvage individual lines.
            with closing(_zstd_lines(f)) as lines:
                yield from archive_records(lines)
        else:
            yield from decode_records(f, on_error)


def _invalid_constant(_):
    raise ValueError('invalid_json_number')


# A cached archive must have passed this version of the validation rules.
ARCHIVE_VERSION = 'strict-zstd-v2'
MAX_SAFE_COUNT = 2**53 - 1
MIN_USAGE_TIME = datetime(2000, 1, 1, tzinfo=timezone.utc)


def _archive_time(raw):
    # Match cleanUsage in apps/private/lib/store.ts before combining files.
    t = stamp(raw or '')
    if t.tzinfo is None or not MIN_USAGE_TIME <= t <= datetime.now(timezone.utc) + timedelta(minutes=10):
        raise ValueError('invalid_usage_time')
    return t


def _check_usage(value):
    if not isinstance(value, dict) or not ('input_tokens' in value or 'output_tokens' in value):
        raise ValueError('invalid_usage')
    for field in FIELDS:
        n = value.get(field, 0)
        if type(n) is not int or not 0 <= n <= MAX_SAFE_COUNT:
            raise ValueError('invalid_usage')
    # Check the raw counters before normalize() can hide contradictions.
    inputs, outputs = value.get('input_tokens', 0), value.get('output_tokens', 0)
    total = inputs + outputs
    if (total > MAX_SAFE_COUNT or value.get('total_tokens', total) != total
            or value.get('cached_input_tokens', 0) > inputs
            or value.get('reasoning_output_tokens', 0) > outputs):
        raise ValueError('inconsistent_usage')


def _check_archive_event(row):
    # A JSON escape can introduce an unpaired surrogate even in valid UTF-8.
    # Validate the outgoing fields after enrichment, before any row is merged.
    for field in ('id', 'thread', 'title', 'project', 'model'):
        text = row.get(field)
        # JavaScript trim() also removes U+FEFF.
        if not isinstance(text, str) or not text.replace('\ufeff', '').strip():
            raise ValueError('invalid_usage_field')
    if row['thread'].startswith('antigravity:') and not row['id'].startswith('antigravity:'):
        raise ValueError('invalid_usage_source')
    json.dumps(row, ensure_ascii=False, allow_nan=False).encode('utf-8')


def archive_records(lines):
    """Validate archives before allowing a parser to skip a bad counter reset."""
    for line in lines:
        record = json.loads(line.decode('utf-8'), parse_constant=_invalid_constant)
        if not isinstance(record, dict):
            raise ValueError('invalid_record')
        kind, payload = record.get('type'), record.get('payload')
        if kind == 'event_msg' and isinstance(payload, dict) and payload.get('type') == 'token_count':
            # Codex also emits quota-only token_count events with null info.
            info = payload.get('info')
            if info is not None:
                if not isinstance(info, dict):
                    raise ValueError('invalid_token_info')
                _check_usage(info.get('total_token_usage'))
                if info.get('last_token_usage') is not None:
                    _check_usage(info['last_token_usage'])
                _archive_time(record.get('timestamp'))
        elif kind == 'token_usage_record':
            if not isinstance(payload, dict):
                raise ValueError('invalid_token_record')
            _check_usage(payload.get('usage'))
            _check_usage(payload.get('thread_token_usage'))
            _archive_time(record.get('timestamp'))
        yield record


def decode_records(lines, on_error):
    for line in lines:
        try:
            record = json.loads(line)
            if not isinstance(record, dict):
                raise ValueError('Invalid record')
            yield record
        except (ValueError, UnicodeError):
            category = 'corrupt_line' if line.endswith(b'\n') else 'incomplete_tail'
            if on_error is None:
                raise ValueError(category) from None
            on_error(category)


def file_signature(path):
    stat = path.stat()
    return [stat.st_dev, stat.st_ino, stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns]


def context_signature(threads, dirs, meta, aliases, normalized_aliases=None):
    items = []
    for cwd in dirs:
        alias = lookup_alias(aliases, cwd, normalized_aliases)
        items.append([alias or None, project_source(cwd, alias)])
    return digest([[meta.get(thread) for thread in threads], items])


def write_json(path, value, *, fsync=False):
    """Replace a complete, owner-only file. Never truncate a live checkpoint."""
    payload = json.dumps(value, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    temp = None
    try:
        with tempfile.NamedTemporaryFile(dir=path.parent, prefix=path.name + '.', suffix='.tmp', delete=False) as handle:
            temp = pathlib.Path(handle.name)
            handle.write(payload)
            if fsync:
                handle.flush()
                os.fsync(handle.fileno())
        for attempt in range(4):
            try:
                os.replace(temp, path)
                temp = None
                break
            except PermissionError as err:
                if os.name != 'nt' or getattr(err, 'winerror', None) not in (5, 32) or attempt == 3:
                    raise
                time.sleep(0.05 * (attempt + 1))
    finally:
        if temp is not None:
            try:
                temp.unlink(missing_ok=True)
            except OSError:
                pass
    return payload


def cache_directory(path):
    if path is not None:
        try:
            path.mkdir(parents=True, mode=0o700, exist_ok=True)
            return path
        except OSError:
            pass
    return None


def prune_cache(directory, active):
    if not directory:
        return
    try:
        for entry in directory.glob('*.json'):
            if entry.name not in active and re.fullmatch(r'[0-9a-f]{64}\.json', entry.name):
                try:
                    entry.unlink()
                except OSError:
                    pass
    except OSError:
        pass


class SessionIndex:
    """Link confirmed hashes to exact cache bytes, independent of scan order."""
    def __init__(self, confirmed=(), had_metadata=False):
        self.had_metadata = had_metadata
        self.confirmed = set(confirmed)
        self.owners = {}
        self.files = set()
        self.ambiguous = set()

    def add(self, rows, payload=None, fingerprint=None):
        if payload is not None:
            fingerprint = hashlib.sha256(payload).hexdigest()
        if fingerprint and rows:
            self.files.add(fingerprint)
        for row in rows:
            key = row['id']
            if key in self.owners:
                # Copies in live and archived folders can disagree. Recompute
                # both files even on the scan following removal of one copy.
                self.ambiguous.update((self.owners[key], fingerprint))
            self.owners[key] = fingerprint

    def confirmed_files(self):
        return self.files - self.ambiguous

    def event_hashes(self, events, previous, failures):
        reusable = self.confirmed_files() & self.confirmed if not failures else set()
        return {row['id']: previous[row['id']]
                if row['id'] in previous and self.owners.get(row['id']) in reusable
                else digest(row) for row in events}


def prefix_hash(stream, size):
    """Check every byte of the old prefix without decoding old JSON or retaining it."""
    result = hashlib.sha256()
    while size:
        block = stream.read(min(size, 1024 * 1024))
        if not block:
            return None
        result.update(block)
        size -= len(block)
    return result


def read_session(path, failed, meta, aliases, dirs, resume, include_summaries=False, normalized_aliases=None, summaries_from=None):
    # A complete final line is required to checkpoint, since a valid JSON value
    # without a trailing newline can still be actively written.
    with path.open('rb', buffering=1024 * 1024) as stream:
        checksum = None
        state, existing = {}, ()
        if resume:
            size, saved_dirs, saved_rows, checkpoint = resume
            checksum = prefix_hash(stream, size)
            if checksum is not None and checksum.hexdigest() == checkpoint['prefix']:
                dirs.update(saved_dirs)
                existing = saved_rows
                state = checkpoint['cursor']
            else:
                stream.seek(0)
                checksum = None
        if checksum is None:
            checksum = hashlib.sha256()

        complete = False

        def lines():
            nonlocal complete
            for line in stream:
                checksum.update(line)
                complete = line.endswith(b'\n')
                yield line

        rows = parse_records(decode_records(lines(), failed), meta, aliases, dirs, include_summaries,
                             cursor=state, existing=existing, normalized_aliases=normalized_aliases,
                             summaries_from=summaries_from)
        checkpoint = {'prefix': checksum.hexdigest(), 'cursor': state} if complete and state else None
        return rows, checkpoint


def read_usage_session(path, failed, meta, aliases, dirs, resume, normalized_aliases=None):
    return read_session(path, failed, meta, aliases, dirs, resume, False, normalized_aliases)


def _walk_jsonl(root, failed):
    stack = [root]
    while stack:
        current = stack.pop()
        subdirs = []
        files = []
        try:
            with os.scandir(current) as entries:
                for entry in entries:
                    try:
                        if entry.is_dir(follow_symlinks=False):
                            subdirs.append(entry.name)
                        elif entry.name.endswith(('.jsonl', '.jsonl.zst')):
                            files.append(entry.name)
                    except OSError:
                        failed('directory_unreadable')
        except OSError:
            failed('directory_unreadable')
            continue
        # Read plain siblings last so their current metadata wins for shared event IDs.
        files.sort(key=lambda name: (not name.endswith('.zst'), name))
        for name in files:
            yield current / name
        subdirs.sort(reverse=True)
        for name in subdirs:
            stack.append(current / name)


def collect(home, aliases=None, cache_dir=None, include_summaries=True, index=None, meta_out=None, summaries_from=None):
    aliases = aliases or {}
    norm_aliases = _normalize_aliases(aliases)
    summary_cutoff = valid_day(WORK_SUMMARIES_FROM) if summaries_from is None else summaries_from
    events = {}
    failures = 0
    project_source.cache_clear()
    cache_dir = cache_directory(cache_dir)

    def failed(category):
        nonlocal failures
        failures += 1
        logging.warning('Session read deferred (%s); coverage will not advance', category)

    try:
        meta = metadata(home)
        if meta_out is not None:
            meta_out['meta'] = meta
        if index is not None:
            if index.had_metadata and not meta:
                raise OSError('metadata_missing')
            index.had_metadata = bool(meta)
    except OSError:
        if meta_out is not None:
            meta_out['meta'] = None
        failed('metadata_unavailable')
        return [], failures
    active = set()

    def session_paths():
        for folder in ('sessions', 'archived_sessions'):
            root = home / folder
            try:
                root.stat()
            except FileNotFoundError:
                if folder == 'sessions':
                    failed('sessions_missing')
                continue
            except OSError:
                failed('directory_unreadable')
                continue
            yield from _walk_jsonl(root, failed)

    for path in session_paths():
        # Keep the old cache available until the entire file is stable.
        try:
            entry = cache_dir / (digest(str(path.absolute())) + '.json') if cache_dir else None
            signature = [file_signature(path), include_summaries, summary_cutoff] if summary_cutoff else [file_signature(path), include_summaries]
            signature.append('dual-stream-v1')
            if path.suffix == '.zst':
                signature.append(ARCHIVE_VERSION)
            rows = fingerprint = resume = checkpoint = None
            if entry:
                active.add(entry.name)
                try:
                    data = entry.read_bytes()
                    raw_hash = hashlib.sha256(data).hexdigest()
                    cached, threads, saved_dirs, context, saved, *extra = json.loads(data)
                    same_sig = cached == signature
                    confirmed_data = index is not None and raw_hash in index.confirmed
                    can_resume = (
                        not same_sig and confirmed_data
                        and isinstance(cached, list) and len(cached) == len(signature)
                        and cached[1:] == signature[1:]
                        and isinstance(cached[0], list) and len(cached[0]) >= 3
                        and len(extra) == 1 and _valid_checkpoint(extra[0])
                        and cached[0][:2] == signature[0][:2]
                        and 0 < cached[0][2] < signature[0][2]
                    )
                    if ((same_sig or can_resume) and isinstance(saved, list)
                            and context == context_signature(threads, saved_dirs, meta, aliases, norm_aliases)):
                        if same_sig and confirmed_data:
                            rows, fingerprint = saved, raw_hash
                        elif all(isinstance(row, dict) and isinstance(row.get('id'), str)
                                 and 'day' in row and 'occurred' in row for row in saved):
                            if same_sig:
                                rows, fingerprint = saved, raw_hash
                            else:
                                resume = (cached[0][2], saved_dirs, saved, extra[0])
                except (OSError, ValueError, TypeError, KeyError, IndexError, AttributeError):
                    pass
            before = failures
            if rows is not None and path.suffix == '.zst' and file_signature(path) != signature[0]:
                failed('changed_during_read')
                continue
            if rows is None:
                dirs = set()
                # Compressed byte offsets cannot resume a plain JSON parser.
                if entry and path.suffix != ".zst":
                    rows, checkpoint = read_session(path, failed, meta, aliases, dirs, resume,
                                                    include_summaries, norm_aliases, summaries_from=summary_cutoff)
                else:
                    rows = parse_records(read_records(path, failed), meta, aliases, dirs, include_summaries,
                                         normalized_aliases=norm_aliases, summaries_from=summary_cutoff)
                after = file_signature(path)
                if after != signature[0]:
                    if before == failures:
                        failed('changed_during_read')
                    # Appends can contribute fully decoded lines. If a file was
                    # replaced, truncated or rewritten, none of this read is stable.
                    if path.suffix == '.zst' or after[:2] != signature[0][:2] or after[2] <= signature[0][2]:
                        continue
            if path.suffix == '.zst' and not (index and fingerprint and fingerprint in index.confirmed):
                for row in rows:
                    _check_archive_event(row)
            events.update((row['id'], row) for row in rows)
            if entry and fingerprint is None and before == failures:
                threads = sorted({row['thread'] for row in rows})
                dirs = sorted(dirs)
                record = [signature, threads, dirs, context_signature(threads, dirs, meta, aliases, norm_aliases), rows]
                if checkpoint:
                    record.append(checkpoint)
                try:
                    payload = write_json(entry, record)
                    fingerprint = hashlib.sha256(payload).hexdigest()
                except OSError:
                    pass
            if index is not None:
                index.add(rows, fingerprint=fingerprint)
        except (OSError, ValueError, TypeError, AttributeError, OverflowError, RecursionError) as exc:
            if path.suffix == '.zst':
                failed('zstd_requires_python_3.14_or_zstandard_or_cli' if exc.args == ('zstd_unavailable',) else 'unreadable_zstd')
                continue
            # A malformed token record must not prevent other sessions syncing.
            failed('unreadable_file')
    if index is not None and not failures and not events:
        failed('empty_scan')
    if not failures:
        prune_cache(cache_dir, active)
    return sorted(events.values(), key=lambda e: (e['occurred'], e['id'])), failures


def credential(value=None,remove=False):
    if sys.platform=='darwin':return mac_credential(value,remove)
    if os.name!='nt':raise RuntimeError('Windows Credential Manager or macOS Keychain is required')
    from ctypes import wintypes
    class CRED(ctypes.Structure):
        _fields_=[('Flags',wintypes.DWORD),('Type',wintypes.DWORD),('TargetName',wintypes.LPWSTR),('Comment',wintypes.LPWSTR),('LastWritten',wintypes.FILETIME),('CredentialBlobSize',wintypes.DWORD),('CredentialBlob',ctypes.POINTER(ctypes.c_ubyte)),('Persist',wintypes.DWORD),('AttributeCount',wintypes.DWORD),('Attributes',ctypes.c_void_p),('TargetAlias',wintypes.LPWSTR),('UserName',wintypes.LPWSTR)]
    adv=ctypes.WinDLL('Advapi32.dll',use_last_error=True)
    adv.CredDeleteW.argtypes=[wintypes.LPCWSTR,wintypes.DWORD,wintypes.DWORD];adv.CredDeleteW.restype=wintypes.BOOL
    adv.CredWriteW.argtypes=[ctypes.POINTER(CRED),wintypes.DWORD];adv.CredWriteW.restype=wintypes.BOOL
    adv.CredReadW.argtypes=[wintypes.LPCWSTR,wintypes.DWORD,wintypes.DWORD,ctypes.POINTER(ctypes.POINTER(CRED))];adv.CredReadW.restype=wintypes.BOOL
    adv.CredFree.argtypes=[ctypes.c_void_p];adv.CredFree.restype=None
    if remove:
        if not adv.CredDeleteW(wintypes.LPCWSTR(CREDENTIAL), 1, 0):
            error = ctypes.get_last_error()
            if error != 1168:  # ERROR_NOT_FOUND: already removed
                raise ctypes.WinError(error)
        return
    if value is not None:
        raw=value.encode('utf-16-le');blob=(ctypes.c_ubyte*len(raw)).from_buffer_copy(raw)
        c=CRED();c.Type=1;c.TargetName=CREDENTIAL;c.UserName='CodexJournal';c.CredentialBlobSize=len(raw);c.CredentialBlob=blob;c.Persist=2
        if not adv.CredWriteW(ctypes.byref(c),0):raise ctypes.WinError(ctypes.get_last_error())
        return
    ptr=ctypes.POINTER(CRED)()
    if not adv.CredReadW(wintypes.LPCWSTR(CREDENTIAL),1,0,ctypes.byref(ptr)):raise RuntimeError('Service credential missing; run setup again')
    try:return ctypes.string_at(ptr.contents.CredentialBlob,ptr.contents.CredentialBlobSize).decode('utf-16-le')
    finally:adv.CredFree(ptr)

def mac_credential(value=None,remove=False):
    """Use Keychain APIs so the secret never appears in a process argument or file."""
    sec=ctypes.CDLL('/System/Library/Frameworks/Security.framework/Security')
    account=b'CodexJournal';service=CREDENTIAL.encode();item=ctypes.c_void_p();data=ctypes.c_void_p();length=ctypes.c_uint32()
    sec.SecKeychainFindGenericPassword.argtypes=[ctypes.c_void_p,ctypes.c_uint32,ctypes.c_char_p,ctypes.c_uint32,ctypes.c_char_p,ctypes.POINTER(ctypes.c_uint32),ctypes.POINTER(ctypes.c_void_p),ctypes.POINTER(ctypes.c_void_p)]
    sec.SecKeychainAddGenericPassword.argtypes=[ctypes.c_void_p,ctypes.c_uint32,ctypes.c_char_p,ctypes.c_uint32,ctypes.c_char_p,ctypes.c_uint32,ctypes.c_void_p,ctypes.POINTER(ctypes.c_void_p)]
    sec.SecKeychainItemModifyAttributesAndData.argtypes=[ctypes.c_void_p,ctypes.c_void_p,ctypes.c_uint32,ctypes.c_void_p]
    sec.SecKeychainItemDelete.argtypes=[ctypes.c_void_p]
    sec.SecKeychainItemFreeContent.argtypes=[ctypes.c_void_p,ctypes.c_void_p]
    status=sec.SecKeychainFindGenericPassword(None,len(service),service,len(account),account,ctypes.byref(length),ctypes.byref(data),ctypes.byref(item))
    try:
        if remove:
            if status==0 and sec.SecKeychainItemDelete(item)!=0:raise RuntimeError('Could not remove Keychain credential')
            return
        if value is not None:
            raw=value.encode();buf=ctypes.create_string_buffer(raw)
            if status==0:result=sec.SecKeychainItemModifyAttributesAndData(item,None,len(raw),buf)
            else:result=sec.SecKeychainAddGenericPassword(None,len(service),service,len(account),account,len(raw),buf,None)
            if result!=0:raise RuntimeError('Could not save Keychain credential')
            return
        if status!=0:raise RuntimeError('Service credential missing; run setup again')
        return ctypes.string_at(data,length.value).decode()
    finally:
        if status==0:
            sec.SecKeychainItemFreeContent(None,data)
            core=ctypes.CDLL('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation')
            core.CFRelease.argtypes=[ctypes.c_void_p]
            core.CFRelease(item)

# Only these collectors use stable event IDs and replayable completion receipts.
UPLOAD_PATHS = frozenset(('/api/sync', '/api/sync/antigravity'))
RETRY_STATUS = frozenset((408, 429, 502, 503, 504))
MAX_BATCH_EVENTS = 300
MAX_BATCH_BYTES = 700_000


def _normalize_site(raw, default=SITE):
    if not isinstance(raw, str):
        return valid_site_url(default) if default else ''
    return valid_site_url(raw) or (valid_site_url(default) if default else '')


def _clean_token(token):
    if not isinstance(token, str):
        return ''
    return token.lstrip('\ufeff').strip()


def iter_batches(records, max_count=MAX_BATCH_EVENTS, max_bytes=MAX_BATCH_BYTES):
    """Split uploads by both item count and UTF-8 JSON size to stay under Worker/D1 limits."""
    batch = []
    batch_bytes = 2  # []
    for record in records:
        size = len(json.dumps(record, ensure_ascii=False, separators=(',', ':'), allow_nan=False).encode('utf-8')) + 1
        if batch and (len(batch) >= max_count or batch_bytes + size > max_bytes):
            yield batch
            batch = []
            batch_bytes = 2
        batch.append(record)
        batch_bytes += size
    if batch:
        yield batch


# Never forward bearer credentials through redirects.
class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs):return None


def retry_delay(header, fallback):
    if not header:
        return fallback
    try:
        value = header.strip()
        if value.isascii() and value.isdigit():
            seconds = int(value)
        else:
            dt = parsedate_to_datetime(value)
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=timezone.utc)
            seconds = (dt - datetime.now(timezone.utc)).total_seconds()
        # Leave longer or invalid backoffs for the next scheduled run.
        return max(seconds, fallback) if seconds <= 15 else None
    except (ValueError, TypeError, OverflowError, AttributeError):
        return None


def request(site,path,token,payload=None):
    base = valid_site_url(site)
    if not base or not path.startswith('/'):
        raise RuntimeError('Unexpected destination')
    url = base + path
    headers={'Content-Type':'application/json'}
    clean_tok = _clean_token(token)
    if clean_tok:
        headers['Authorization']='Bearer '+clean_tok
        if urllib.parse.urlsplit(base).hostname.endswith('.chatgpt.site'):
            headers['OAI-Sites-Authorization']='Bearer '+clean_tok
    body=None if payload is None else json.dumps(payload,ensure_ascii=False,separators=(',',':'),allow_nan=False).encode('utf-8')
    opener = urllib.request.build_opener(_NoRedirect())
    # A lost response can mean the server already committed the upload.
    # Never replay arbitrary POSTs, credentials errors or invalid receipts.
    attempts = 3 if path in UPLOAD_PATHS else (2 if payload is None else 1)
    deadline = time.monotonic() + 80
    for attempt in range(attempts):
        delay = 1.5 if attempt == 0 else 4.0
        try:
            req = urllib.request.Request(url, data=body, headers=headers)
            timeout = min(60, max(1, deadline - time.monotonic()))
            with opener.open(req, timeout=timeout) as resp:
                return json.load(resp)
        except urllib.error.HTTPError as error:
            if error.code not in RETRY_STATUS:
                error.close()
                raise
            delay = retry_delay(error.headers.get('Retry-After') if error.headers else None, delay)
            if delay is None or attempt + 1 == attempts or time.monotonic() + delay >= deadline:
                error.close()
                raise
            error.close()
        except (urllib.error.URLError, ConnectionError, TimeoutError, http.client.IncompleteRead, ssl.SSLError) as error:
            if isinstance(error, ssl.SSLCertVerificationError) or isinstance(getattr(error, 'reason', None), ssl.SSLCertVerificationError):
                raise
            if attempt + 1 == attempts or time.monotonic() + delay >= deadline:
                if isinstance(error, http.client.IncompleteRead):
                    raise ConnectionError('Incomplete usage receipt') from None
                raise
        except http.client.HTTPException:
            # Never log raw status lines or forward them into the collector log.
            raise ConnectionError('Invalid usage response') from None
        time.sleep(delay)
    raise RuntimeError('Request did not complete')


def read_config():
    # Windows PowerShell 5.1 writes a BOM with -Encoding UTF8.
    return json.loads((ROOT / 'config.json').read_text(encoding='utf-8-sig'))


def _load_state(path, label):
    if not path.exists():
        return {}
    raw = path.read_text(encoding='utf-8-sig')
    try:
        data = json.loads(raw)
        if not isinstance(data, dict):
            raise ValueError('not a dict')
        hashes = data.get('hashes')
        if hashes is not None and not isinstance(hashes, dict):
            raise ValueError('invalid hashes')
        return data
    except (ValueError, UnicodeError):
        logging.warning('%s corrupted; rebuilding from idempotent replay.', label)
        return {}


def configure(cfg):
    target_site = valid_site_url(cfg.get('site') or SITE)
    if not target_site:
        raise RuntimeError('Invalid or missing site URL (use https://... or http://127.0.0.1:...)')
    token_raw = cfg.get('token', '')
    if not isinstance(token_raw, str):
        raise RuntimeError('Invalid credential value')
    token = _clean_token(token_raw)
    if any(ord(c) < 32 or ord(c) == 127 for c in token):
        raise RuntimeError('Invalid credential value')
    path = ROOT / 'config.json'
    try:
        previous = read_config()
    except FileNotFoundError:
        previous = {}
    if not isinstance(previous, dict):
        raise RuntimeError('Cannot update an invalid configuration')
    # Preserve explicit opt-outs and source identities when credentials rotate.
    settings = {**previous, **cfg, 'site': target_site}
    settings.pop('token', None)
    if not settings.get('deviceId'):
        settings['deviceId'] = digest([socket.gethostname(), str(pathlib.Path.home())])[:24]
    if not settings.get('name'):
        settings['name'] = socket.gethostname()
    ROOT.mkdir(parents=True, mode=0o700, exist_ok=True)
    if token:
        credential(token)
    if settings != previous:
        write_json(path, settings, fsync=True)


def begin_local_sync(site, token, scope, state, idle):
    """An address alone cannot distinguish an existing DB from a reset or restored one."""
    previous = state.get('receipt')
    if not isinstance(previous, str) or not _UUID_RE.fullmatch(previous):
        previous = None
    try:
        reply = request(site, '/api/sync', token, dict(action='beginLocalSync',
                        scope=scope, previous=previous, idle=bool(previous and idle)))
    except urllib.error.HTTPError as error:
        # Pre-receipt servers reject a POST without an events array. Never
        # trust the old checkpoint in that case, and never ignore auth errors.
        if error.code in (400, 404, 405):
            return {}, False
        raise
    if (not isinstance(reply, dict) or reply.get('localSyncVersion') != 1
            or type(reply.get('resume')) is not bool
            or not isinstance(reply.get('session'), str) or not _UUID_RE.fullmatch(reply['session'])
            or (reply['resume'] and not previous)):
        raise RuntimeError('Invalid local sync acknowledgement')
    return {'localSync': dict(scope=scope, session=reply['session'], batch=0)}, reply['resume']


def confirmed_upload(site, path, token, events, device, final=False, **extra):
    """Checkpoint only a fully acknowledged batch; publication is independent."""
    local = extra.get('localSync')
    if local:
        extra['localSync'] = local.copy()
    reply = request(site, path, token, dict(events=events, device=device, final=final, **extra))
    if not isinstance(reply, dict) or reply.get('ok') is not True or reply.get('complete') is not final:
        raise RuntimeError('Usage batch was not confirmed')
    if local and (reply.get('session') != local['session'] or type(reply.get('batch')) is not int
                  or reply['batch'] != local['batch']):
        raise RuntimeError('Local sync session or batch changed')
    accepted = reply.get('accepted')
    filtered = reply.get('filtered', 0)
    expected = 0
    if (type(accepted) is not int or type(filtered) is not int
            or filtered != expected or accepted != len(events) - expected):
        raise RuntimeError('Usage batch count mismatch')
    if path == '/api/sync/antigravity' and reply.get('source') != 'antigravity':
        raise RuntimeError('Antigravity usage import was not confirmed')
    # Antigravity's empty final commits device coverage. A later Codex seal
    # must be able to tell whether that transaction survived a DB rollback.
    if local and (events or (final and path == '/api/sync/antigravity')):
        local['batch'] += 1
    return reply



_AG_MODEL_RE = re.compile(r'[a-zA-Z0-9][a-zA-Z0-9_.:/-]{0,99}')
_UUID_RE = re.compile(r'[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}')


def _iter_antigravity_records(records, conversation, seen=None, *, archive=False):
    seen = set() if seen is None else seen
    for row in records:
        if row.get('type') != 'PLANNER_RESPONSE' or row.get('source') != 'MODEL' or row.get('status') != 'DONE':
            continue
        step, uncached, cached, output = (row.get(k) for k in ('step_index', 'input_tokens', 'cache_read_tokens', 'output_tokens'))
        if not all(type(n) is int and 0 <= n <= MAX_SAFE_COUNT for n in (step, uncached, cached, output)):
            if archive:
                raise ValueError('invalid_antigravity_usage')
            continue
        total = uncached + cached + output
        if archive:
            timestamp = _archive_time(row.get('created_at'))
            if total > MAX_SAFE_COUNT:
                raise ValueError('invalid_antigravity_total')
        else:
            try:
                timestamp = stamp(row.get('created_at') or '')
                if timestamp.tzinfo is None:
                    continue
            except (ValueError, TypeError, AttributeError):
                continue
        if not 0 < total <= MAX_SAFE_COUNT:
            continue
        day = timestamp.astimezone(HK).date().isoformat()
        event_id = 'antigravity:' + digest([conversation, step])
        if event_id in seen:
            continue
        seen.add(event_id)
        model = row.get('model')
        if not isinstance(model, str) or not _AG_MODEL_RE.fullmatch(model):
            model = '未知模型'
        yield {
            'id': event_id, 'model': model,
            'occurred': timestamp.astimezone(timezone.utc).isoformat().replace('+00:00', 'Z'),
            'day': day, 'input': uncached + cached, 'cached': cached,
            'output': output, 'reasoning': 0, 'total': total,
        }


def antigravity_usage(path, conversation, failed):
    """Yield usage only. The title and thread are attached outside the cache."""
    yield from _iter_antigravity_records(read_records(path, failed), conversation,
                                        archive=str(path).endswith('.jsonl.zst'))


def read_antigravity_session(path, conversation, failed, resume=None):
    with path.open('rb', buffering=1024 * 1024) as stream:
        checksum = None
        rows = []
        seen = set()
        if resume:
            size, saved_rows, saved_prefix = resume
            checksum = prefix_hash(stream, size)
            if checksum is not None and checksum.hexdigest() == saved_prefix:
                rows = list(saved_rows)
                seen = {row['id'] for row in rows}
            else:
                stream.seek(0)
                checksum = None
        if checksum is None:
            checksum = hashlib.sha256()

        complete = False

        def lines():
            nonlocal complete
            for line in stream:
                checksum.update(line)
                complete = line.endswith(b'\n')
                yield line

        rows.extend(_iter_antigravity_records(decode_records(lines(), failed), conversation, seen))
        prefix = checksum.hexdigest() if complete else None
        return rows, prefix


ANTIGRAVITY_FIELDS = frozenset(('id', 'model', 'occurred', 'day', 'input', 'cached', 'output', 'reasoning', 'total'))


def _load_antigravity_cache(entry, signature, scan=None, fp_context=None):
    try:
        data = entry.read_bytes()
        raw_hash = hashlib.sha256(data).hexdigest()
        fingerprint = digest([*fp_context, raw_hash]) if fp_context is not None else raw_hash
        cached, rows, check, *extra = json.loads(data)
        if not isinstance(rows, list):
            return None, None
        confirmed = scan is not None and fp_context is not None and fingerprint in scan.confirmed
        if cached == signature:
            if confirmed or (all(isinstance(row, dict) and row.keys() == ANTIGRAVITY_FIELDS for row in rows)
                             and check == digest([cached, rows])):
                return (rows, fingerprint), None
            return None, None
        sig_file = signature[0] if isinstance(signature, list) and len(signature) == 2 and isinstance(signature[0], list) else signature
        sig_tail = signature[1:] if sig_file is not signature else None
        cached_file = cached[0] if isinstance(cached, list) and len(cached) == 2 and isinstance(cached[0], list) else cached
        cached_tail = cached[1:] if cached_file is not cached else None
        if (sig_tail == cached_tail
                and isinstance(cached_file, list) and len(cached_file) >= 3
                and isinstance(sig_file, list) and len(sig_file) >= 3
                and cached_file[:2] == sig_file[:2] and 0 < cached_file[2] < sig_file[2]
                and len(extra) == 1 and isinstance(extra[0], str)):
            if confirmed or (all(isinstance(row, dict) and row.keys() == ANTIGRAVITY_FIELDS for row in rows)
                             and check == digest([cached, rows])):
                return None, (cached_file[2], rows, extra[0])
    except (OSError, ValueError, TypeError):
        pass
    return None, None


def cached_antigravity(entry, signature, *, scan=None, fp_context=None):
    hit, _ = _load_antigravity_cache(entry, signature, scan=scan, fp_context=fp_context)
    return hit


def normalize_cwd(cwd):
    if not cwd or not isinstance(cwd, str):
        return ''
    path = cwd.strip()
    if path[:8].upper() == '\\\\?\\UNC\\':
        path = '\\\\' + path[8:]
    elif path.startswith('\\\\?\\'):
        path = path[4:]
    if '\\' in path or re.match(r'^[a-zA-Z]:', path):
        path = path.replace('/', '\\')
        if path.startswith('\\\\'):
            path = '\\\\' + re.sub(r'\\{2,}', r'\\', path[2:])
        else:
            path = re.sub(r'\\{2,}', r'\\', path)
        while len(path) > 3 and path.endswith('\\'):
            path = path[:-1]
        return path.lower()
    while len(path) > 1 and path.endswith('/'):
        path = path[:-1]
    return path


def _trim_workspace_path(path):
    if '\\' in path or re.match(r'^[a-zA-Z]:', path):
        while len(path) > 3 and path.endswith('\\'):
            path = path[:-1]
    else:
        while len(path) > 1 and path.endswith('/'):
            path = path[:-1]
    return path


def antigravity_workspace_path(raw_uris):
    if not raw_uris:
        return ''
    if isinstance(raw_uris, bytes):
        raw_uris = raw_uris.decode('utf-8', errors='ignore')
    candidates = []
    if isinstance(raw_uris, str):
        text = raw_uris.strip()
        if not text:
            return ''
        if text.startswith('['):
            try:
                parsed = json.loads(text)
                if isinstance(parsed, list):
                    candidates = [item for item in parsed if isinstance(item, str)]
            except ValueError:
                candidates = []
        else:
            candidates = [text]
    elif isinstance(raw_uris, (list, tuple)):
        candidates = [item for item in raw_uris if isinstance(item, str)]
    for item in candidates:
        uri = item.strip()
        if not uri:
            continue
        if uri.lower().startswith('file://'):
            parsed = urllib.parse.urlsplit(uri)
            decoded = urllib.parse.unquote(parsed.path or '')
            netloc = urllib.parse.unquote(parsed.netloc or '')
            if re.fullmatch(r'[a-zA-Z]:', netloc):
                path = netloc[0].upper() + ':' + decoded.replace('/', '\\')
            elif netloc and netloc.lower() != 'localhost':
                path = '\\\\' + netloc + decoded.replace('/', '\\')
            elif re.match(r'^/[a-zA-Z]:', decoded):
                path = decoded[1].upper() + decoded[2:].replace('/', '\\')
            else:
                path = decoded
        elif re.match(r'^[a-zA-Z][a-zA-Z0-9+.-]+:', uri):
            continue
        else:
            path = uri
        path = _trim_workspace_path(path)
        if path:
            return path
    return ''


def antigravity_project(cwd, aliases=None, known_cwds=None, normalized_aliases=None):
    if not cwd:
        return {'project': 'new-chat'}
    aliases = aliases or {}
    norm = normalize_cwd(cwd)
    alias = lookup_alias(aliases, cwd, normalized_aliases)
    matched_cwd = (known_cwds or {}).get(norm, cwd)
    label = (pathlib.PureWindowsPath(matched_cwd).name if ('\\' in matched_cwd or re.match(r'^[a-zA-Z]:', matched_cwd))
             else pathlib.PurePosixPath(matched_cwd).name)
    project = (alias or label or '未分类项目')[:100]
    source = project_source(matched_cwd, alias)
    return {'project': project, **source}


def collect_antigravity(gemini_home, cache_dir=None, scan=None, aliases=None, known_cwds=None):
    """Read desktop and IDE usage without importing prompts, replies or tool data."""
    cache_dir = cache_directory(cache_dir)
    norm_aliases = _normalize_aliases(aliases)
    active = set()
    events = {}
    failures = 0

    def failed(category):
        nonlocal failures
        failures += 1
        logging.warning('Antigravity record read deferred (%s); will retry.', category)

    for folder in ('antigravity', 'antigravity-ide'):
        root = gemini_home / folder
        titles = {}
        workspaces = {}
        parents = {}
        index = root / 'conversation_summaries.db'
        if index.is_file():
            try:
                with _open_ro_sqlite(index) as db:
                    cols = {r[1] for r in db.execute('PRAGMA table_info(conversation_summaries)')}
                    if 'conversation_id' in cols and 'title' in cols:
                        selected = ['conversation_id', 'title']
                        if 'workspace_uris' in cols:
                            selected.append('workspace_uris')
                        if 'parent_conversation_id' in cols:
                            selected.append('parent_conversation_id')
                        for row in db.execute('SELECT ' + ','.join(selected) + ' FROM conversation_summaries'):
                            rec = dict(zip(selected, row))
                            cid = str(rec['conversation_id'] or '').lower()
                            if not cid:
                                continue
                            titles[cid] = rec.get('title')
                            if 'workspace_uris' in rec and rec['workspace_uris']:
                                workspaces[cid] = rec['workspace_uris']
                            if 'parent_conversation_id' in rec and rec['parent_conversation_id']:
                                parents[cid] = str(rec['parent_conversation_id']).lower()
            except sqlite3.Error:
                failed('conversation_index')
                continue

        def resolve_workspace(cid):
            seen = set()
            cur = cid
            while cur and cur not in seen:
                seen.add(cur)
                path = antigravity_workspace_path(workspaces.get(cur))
                if path:
                    return path
                cur = parents.get(cur, '')
            return ''

        brain = root / 'brain'
        if not brain.is_dir():
            continue
        proj_cache = {}
        conv_paths = []
        try:
            with os.scandir(brain) as dirs:
                for d_entry in dirs:
                    cid = d_entry.name.lower()
                    if not _UUID_RE.fullmatch(cid):
                        continue
                    try:
                        if not d_entry.is_dir():
                            continue
                    except OSError:
                        continue
                    transcript = pathlib.Path(d_entry.path) / '.system_generated' / 'logs' / 'transcript.jsonl'
                    if not transcript.is_file():
                        transcript = transcript.with_suffix('.jsonl.zst')
                    if transcript.is_file():
                        conv_paths.append((cid, transcript))
        except OSError:
            failed('transcript')
            continue
        conv_paths.sort(key=lambda pair: pair[0])

        for conversation, path in conv_paths:
            thread = 'antigravity:' + digest(['conversation', conversation])
            title = ' '.join(str(titles.get(conversation) or '').split())
            if not title or PRIVATE_DETAIL.search(title):
                title = 'Antigravity 会话'
            short_title = title[:300]
            ws_cwd = resolve_workspace(conversation)
            proj = proj_cache.get(ws_cwd)
            if proj is None:
                proj = antigravity_project(ws_cwd, aliases=aliases,
                                           known_cwds=known_cwds, normalized_aliases=norm_aliases)
                proj_cache[ws_cwd] = proj
            fp_context = (thread, short_title, proj,)
            try:
                entry = cache_dir / (digest([folder, conversation]) + '.json') if cache_dir else None
                signature = file_signature(path)
                cache_signature = [signature, ARCHIVE_VERSION if path.suffix == '.zst' else 'full']
                before = failures
                if entry:
                    active.add(entry.name)
                cached, resume = _load_antigravity_cache(entry, cache_signature, scan=scan, fp_context=fp_context) if entry else (None, None)
                if cached is None:
                    prefix = None
                    if entry and path.suffix != '.zst':
                        rows, prefix = read_antigravity_session(path, conversation, failed, resume=resume)
                    else:
                        rows = list(antigravity_usage(path, conversation, failed))
                    after = file_signature(path)
                    if after != signature:
                        if before == failures:
                            failed('changed_during_read')
                        if path.suffix == '.zst' or after[:2] != signature[:2] or after[2] <= signature[2]:
                            continue
                    fingerprint = None
                    if entry and before == failures:
                        check = digest([cache_signature, rows])
                        record = [cache_signature, rows, check, prefix] if prefix else [cache_signature, rows, check]
                        try:
                            payload = write_json(entry, record)
                            fingerprint = digest([*fp_context, hashlib.sha256(payload).hexdigest()])
                        except OSError:
                            pass
                else:
                    if path.suffix == '.zst' and file_signature(path) != signature:
                        failed('changed_during_read')
                        continue
                    rows, fingerprint = cached
                if path.suffix == '.zst' and not (scan and fingerprint and fingerprint in scan.confirmed):
                    for row in rows:
                        _check_archive_event({**row, 'thread': thread, 'title': short_title, **proj})
                for row in rows:
                    events.setdefault(row['id'], {**row, 'thread': thread, 'title': short_title, **proj})
                if scan is not None:
                    scan.add(rows, fingerprint=fingerprint)
            except (OSError, ValueError, TypeError, AttributeError, OverflowError, RecursionError):
                failed('transcript')
    if not failures and (active or not scan or not scan.confirmed):
        prune_cache(cache_dir, active)
    return sorted(events.values(), key=lambda e: (e['occurred'], e['id'])), failures


def sync_antigravity(config, site, token, previous, events, failures, hashes, retry_final, defer, **identity):
    pending = [event for event in events if previous.get(event['id']) != hashes[event['id']]]
    if not events or (not pending and (not retry_final or failures)):
        return previous, 0, retry_final
    device = {
        'id': 'antigravity:' + digest(config.get('deviceId') or socket.gethostname()),
        'coverage_start': min(event['day'] for event in events),
        'coverage_end': max(event['day'] for event in events),
    }
    for batch in iter_batches(pending):
        confirmed_upload(site, '/api/sync/antigravity', token, batch, device, **identity)
    # Record fully acknowledged rows separately from coverage. A subsequent
    # clean scan can finalize even if there are no changed rows to upload.
    needs_final = True
    if not failures:
        try:
            reply = confirmed_upload(site, '/api/sync/antigravity', token, [], device,
                                     final=True, deferPublication=defer, **identity)
            needs_final = reply.get('publication') == 'retry' and not defer
        except (OSError, ValueError, RuntimeError) as error:
            logging.warning('Antigravity final confirmation deferred (%s)', type(error).__name__)
    return {**previous, **hashes}, len(pending), needs_final


def log_sync(result):
    if result.get('publication') == 'retry':
        logging.warning('Usage confirmed; public totals will retry on the next sync.')
    if result.get('ok'):
        logging.info('Sync complete: %s', result)
    else:
        logging.warning('Sync incomplete; will retry: %s', result)


def sync_once(config,token=None,preview=False):
    home=pathlib.Path(config.get('codexHome') or os.environ.get('CODEX_HOME') or pathlib.Path.home()/'.codex').expanduser()
    site = valid_site_url(config.get('site') or SITE)
    if not preview and not site:
        raise RuntimeError('Site URL is not configured; run the installer or set site in config.json')
    local = urllib.parse.urlsplit(site).hostname in ('127.0.0.1', 'localhost', '::1')
    destination = digest([site, config.get('deviceId', 'local-preview'), JOURNAL_ZONE])
    statepath = ROOT / 'local-receipts-v1' / (destination + '.json') if local else ROOT / 'state.json'
    state = {} if preview else _load_state(statepath, 'Sync state')
    # An old, unscoped checkpoint is not proof of delivery to this server.
    if state.get('destination') != destination:
        state = {}
    session_files = state.get('sessionFiles') if isinstance(state.get('sessionFiles'), list) else ()
    anti_saved_files = state.get('antigravityFiles') if isinstance(state.get('antigravityFiles'), list) else ()
    index = None if preview else SessionIndex(session_files, bool(state.get('hadMetadata', False)))
    meta_box = {}
    es, failures = collect(home, config.get('projectAliases'), None if preview else ROOT / ('session-cache-' + digest(JOURNAL_ZONE)[:12]),
                           config.get('includeWorkSummaries', True), index=index, meta_out=meta_box,
                           summaries_from=valid_day(config.get('workSummariesFrom', '')) if 'workSummariesFrom' in config else None)
    antigravity, antigravity_failures = [], 0
    anti_enabled = config.get('antigravityEnabled', True)
    anti_scan = None if (preview or not anti_enabled) else SessionIndex(anti_saved_files)
    if anti_enabled:
        known_cwds = {}
        if 'meta' in meta_box:
            meta_items = meta_box['meta']
        else:
            try:
                meta_items = metadata(home)
            except OSError:
                meta_items = None
        if meta_items:
            for item in meta_items.values():
                cwd = item.get('cwd') or ''
                norm = normalize_cwd(cwd)
                if norm and norm not in known_cwds:
                    known_cwds[norm] = cwd
        antigravity, antigravity_failures = collect_antigravity(
            pathlib.Path.home() / '.gemini', None if preview else ROOT / ('antigravity-cache-' + digest(JOURNAL_ZONE)[:12]), anti_scan,
            aliases=config.get('projectAliases'), known_cwds=known_cwds)
    if preview:
        return {'events': es, 'failures': failures, 'antigravity': antigravity, 'antigravityReadFailures': antigravity_failures}
    if token is None:
        try:
            token = credential()
        except RuntimeError:
            token = (os.environ.get('CODEX_JOURNAL_TOKEN') or os.environ.get('SYNC_API_TOKEN') or '').strip()
    today = datetime.now(HK).date().isoformat()
    if es:
        first_day = min(e['day'] for e in es)
        last_day = max(e['day'] for e in es)
    else:
        first_day = last_day = today
    device={'id':config.get('deviceId','local-preview'),'name':config.get('name',socket.gethostname()),'coverage_start':first_day,'coverage_end':max(today,last_day)}
    previous = (state.get('hashes') if isinstance(state.get('hashes'), dict) else {})
    hashes = index.event_hashes(es, previous, failures)
    antigravity_hashes = (state.get('antigravityHashes') if isinstance(state.get('antigravityHashes'), dict) else {})
    anti_current = anti_scan.event_hashes(antigravity, antigravity_hashes, antigravity_failures) if anti_enabled else {}
    identity = {}
    if local:
        idle = (hashes == previous and (not anti_enabled or
                (anti_current == antigravity_hashes and not state.get('antigravityPendingFinal'))))
        identity, resume = begin_local_sync(site, token, destination, state, idle)
        if not identity and state:
            # A legacy server cannot certify its writes. Retire this collector's
            # receipt before sending any data, including a failed downgrade run.
            statepath.unlink(missing_ok=True)
        if not resume:
            # All rows, including cached rows, must reach a replacement DB.
            previous, antigravity_hashes, state, anti_saved_files = {}, {}, {}, ()
    pending = [event for event in es if previous.get(event['id']) != hashes[event['id']]]
    accepted = filtered = 0
    for batch in iter_batches(pending):
        reply = confirmed_upload(site, '/api/sync', token, batch, device, **identity)
        accepted += reply['accepted']
        filtered += reply.get('filtered', 0)
    antigravity_status = {'antigravityEvents': len(antigravity), 'antigravityReadFailures': antigravity_failures}
    anti_final = bool(state.get('antigravityPendingFinal', False))
    anti_files = list(anti_saved_files)
    if anti_enabled:
        try:
            antigravity_hashes, count, anti_final = sync_antigravity(
                config, site, token, antigravity_hashes, antigravity, antigravity_failures,
                anti_current, anti_final, defer=not failures, **identity)
            anti_files = sorted(anti_scan.confirmed_files()) if not antigravity_failures else []
            antigravity_status['antigravityPendingFinal'] = anti_final
            antigravity_status['antigravityUploaded'] = count
        except (OSError, ValueError, RuntimeError) as error:
            logging.warning('Antigravity sync failed (%s); will retry.', type(error).__name__)
            antigravity_status['antigravitySyncFailed'] = True
    else:
        antigravity_status['antigravityUploaded'] = 0
    publication = 'pending'
    if not failures:
        reply = confirmed_upload(site, '/api/sync', token, [], device, final=True, **identity)
        publication = reply.get('publication', 'unknown')
    else:
        # Seal acknowledged rows only. A bad file must not force a full replay
        # of all good files, or finalize coverage for the incomplete scan.
        if identity:
            reply = confirmed_upload(site, '/api/sync', token, [], device, localCheckpoint=True, **identity)
            if reply.get('localCheckpoint') is not True:
                raise RuntimeError('Local checkpoint was not confirmed')
        hashes = {**previous, **hashes}
    if not local or (identity and not antigravity_status.get('antigravitySyncFailed')):
        statepath.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        checkpoint = {
            'destination': destination,
            'hashes': hashes, 'hadMetadata': index.had_metadata,
            'sessionFiles': sorted(index.confirmed_files()) if not failures else ([] if pending else state.get('sessionFiles', [])),
            'antigravityHashes': antigravity_hashes,
            'antigravityPendingFinal': anti_final, 'antigravityFiles': anti_files,
        }
        if local:
            checkpoint['receipt'] = identity['localSync']['session']
        # Heartbeats are recorded by the server and the log. Avoid rewriting
        # thousands of hashes every five minutes when no progress changed.
        if any(state.get(key) != value for key, value in checkpoint.items()):
            checkpoint['lastSync'] = state.get('lastSync') if failures else datetime.now(timezone.utc).isoformat()
            write_json(statepath, checkpoint, fsync=True)
    complete = not (failures or antigravity_failures or (anti_enabled and anti_final)
                    or antigravity_status.get('antigravitySyncFailed'))
    return {'ok':complete, 'events':len(es),'uploaded':accepted,'filtered':filtered,'publication':publication,'readFailures':failures,'coverageAdvanced':not failures,**antigravity_status}

def hidden_line(prompt):
    handle=None;mode=None
    if os.name=='nt':
        from ctypes import wintypes
        k=ctypes.WinDLL('kernel32',use_last_error=True)
        k.GetStdHandle.argtypes=[wintypes.DWORD];k.GetStdHandle.restype=wintypes.HANDLE
        k.GetConsoleMode.argtypes=[wintypes.HANDLE,ctypes.POINTER(wintypes.DWORD)];k.GetConsoleMode.restype=wintypes.BOOL
        k.SetConsoleMode.argtypes=[wintypes.HANDLE,wintypes.DWORD];k.SetConsoleMode.restype=wintypes.BOOL
        handle=k.GetStdHandle(wintypes.DWORD(-10 & 0xFFFFFFFF));old=wintypes.DWORD()
        if k.GetConsoleMode(handle,ctypes.byref(old)):
            mode=old.value;k.SetConsoleMode(handle,mode & ~4)
    print(prompt,flush=True)
    try:return sys.stdin.readline()
    finally:
        if mode is not None:k.SetConsoleMode(handle,mode)


def _configure_stdio():
    for stream in (sys.stdout, sys.stderr):
        if stream is None or not hasattr(stream, 'reconfigure'):
            continue
        try:
            if stream.isatty():
                stream.reconfigure(errors='backslashreplace')
            else:
                stream.reconfigure(encoding='utf-8', errors='replace')
        except (OSError, ValueError, AttributeError):
            pass


def _trim_launch_log(max_bytes=2_000_000):
    log_path = ROOT / 'launch.log'
    try:
        if log_path.is_file() and not log_path.is_symlink() and log_path.stat().st_size > max_bytes:
            os.replace(log_path, ROOT / 'launch.log.1')
    except OSError:
        pass


def _wait_interval(seconds, done=None):
    """Wake promptly after OS sleep/hibernate while bounding backward clock jumps."""
    wall_target = time.time() + seconds
    mono_target = time.monotonic() + seconds
    while time.monotonic() < mono_target and time.time() < wall_target:
        if (ROOT / 'stop').exists():
            return False
        if done is not None:
            if done.wait(1):
                return False
        else:
            time.sleep(1)
    return not (ROOT / 'stop').exists()


@contextmanager
def sync_slot(enabled):
    """Serialize scheduled and manual collectors sharing the same local state."""
    if not enabled:
        yield True
        return
    if os.name == 'nt':
        import msvcrt
        fd = os.open(ROOT / 'sync.lock', os.O_CREAT | os.O_RDWR)
        locked = False
        try:
            try:
                msvcrt.locking(fd, msvcrt.LK_NBLCK, 1)
                locked = True
            except OSError:
                yield False
                return
            yield True
        finally:
            if locked:
                try:
                    msvcrt.locking(fd, msvcrt.LK_UNLCK, 1)
                except OSError:
                    pass
            os.close(fd)
        return
    import fcntl
    # Ownership is tied to the open descriptor, not the presence of the file.
    # An interrupted process therefore never leaves a permanent lock.
    fd = os.open(ROOT / 'sync.lock', os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    try:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            yield False
            return
        yield True
    finally:
        os.close(fd)


mac_sync_slot = sync_slot


def usage_pairs(home):
    """Build a local repair plan. Never send paths, turn IDs or response IDs."""
    def failed(reason):
        raise RuntimeError('Incomplete usage scan: '+reason)
    candidates = {}
    present = set()
    for folder in ('sessions','archived_sessions'):
        path = home / folder
        if not path.is_dir():
            continue
        for file in _walk_jsonl(path,failed):
            audit = []
            signature = file_signature(file) if file.suffix == '.zst' else None
            rows = parse_records(read_records(file,failed),include_summaries=False,audit=audit)
            if signature is not None and signature != file_signature(file):
                failed('changed_during_read')
            present.update(row['id'] for row in rows)
            for pair in audit:
                candidates[pair['drop']] = pair
    return [p for p in candidates.values() if p['drop'] not in present and p['keep'] in present]


def repair_usage(config,action):
    site = valid_site_url(config.get('site') or SITE)
    token = credential()
    plan = ROOT / ('usage-repair-'+digest(site)[:16]+'.json')
    rollback = plan.with_suffix('.rollback.json')
    if action=='preview':
        home=pathlib.Path(config.get('codexHome') or os.environ.get('CODEX_HOME') or pathlib.Path.home()/'.codex').expanduser()
        pairs = usage_pairs(home)
    else:
        pairs = json.loads((rollback if action=='restore' else plan).read_bytes())
        if action=='archive' and pairs:
            if rollback.exists() and json.loads(rollback.read_bytes())!=pairs:
                rollback.rename(rollback.with_name(rollback.stem+'-'+str(time.time_ns())+'.json'))
            write_json(rollback,pairs,fsync=True)
    eligible = []
    restored = 0
    for i in range(0,len(pairs),100):
        batch = pairs[i:i+100]
        result = request(site,'/api/history?mode=dual-usage',token,dict(action=action,pairs=batch))
        if action=='preview':
            ids = {row['id'] for row in result['eligible']}
            eligible.extend(p for p in batch if p['drop'] in ids)
        elif action=='archive':
            if {row['id'] for row in result['archived']}!={p['drop'] for p in batch}:
                raise RuntimeError('Incomplete archive receipt')
        else:
            restored += result['restored']
    if action=='preview':
        write_json(plan,eligible,fsync=True)
        return dict(candidates=len(pairs),eligible=len(eligible),tokens=sum(p['total'] for p in eligible))
    return dict(archived=len(pairs)) if action=='archive' else dict(restored=restored)


def main():
    _configure_stdio()
    p=argparse.ArgumentParser();p.add_argument('--configure-stdin',action='store_true');p.add_argument('--request-stdin',action='store_true');p.add_argument('--preview',action='store_true');p.add_argument('--local',action='store_true');p.add_argument('--remove-credential',action='store_true');p.add_argument('--watch',action='store_true');p.add_argument('--data-dir');p.add_argument('--repair-usage',choices=['preview','archive','restore']);a=p.parse_args()
    global ROOT
    if a.data_dir:ROOT=pathlib.Path(a.data_dir).resolve()
    ROOT.mkdir(parents=True,exist_ok=True)
    if sys.platform == 'darwin':
        _trim_launch_log()
    handler=RotatingFileHandler(ROOT/'sync.log',maxBytes=2_000_000,backupCount=2,encoding='utf-8')
    logging.basicConfig(handlers=[handler],level=logging.INFO,format='%(asctime)s %(levelname)s %(message)s',force=True)
    if a.configure_stdin:
        configure(json.loads(hidden_line('Ready for configuration JSON on stdin (input is hidden).')));print(json.dumps({'configured':True}));return
    if a.request_stdin:
        b=json.loads(hidden_line('Ready for request JSON on stdin (input is hidden).'));print(json.dumps(request(b.get('site',SITE),b['path'],b.get('token',''),b.get('payload')),ensure_ascii=False));return
    if a.remove_credential:credential(remove=True);return
    if a.watch:
        if os.name!='nt':raise RuntimeError('Windows watch mode only; macOS uses launchd')
        import msvcrt
        lock_fd = os.open(ROOT/'watch.lock', os.O_CREAT | os.O_RDWR)
        try:
            try:msvcrt.locking(lock_fd, msvcrt.LK_NBLCK, 1)
            except OSError:return
            try:
                while not (ROOT/'stop').exists():
                    try:
                        with sync_slot(True) as acquired:
                            if acquired:
                                cfg=read_config()
                                log_sync(sync_once(cfg))
                            else:
                                logging.info('Background sync skipped: another collector is already running.')
                    except Exception as e:logging.error('Background sync failed (%s); retry in five minutes.',type(e).__name__)
                    if not _wait_interval(300):
                        return
            finally:
                try:msvcrt.locking(lock_fd, msvcrt.LK_UNLCK, 1)
                except OSError:pass
        finally:
            os.close(lock_fd)
        return
    if sys.platform == 'darwin' and not a.local and not a.preview and not (sys.stdin is not None and sys.stdin.isatty()):
        # Give foreground work precedence on scheduled Mac runs. This only
        # applies to the current collector, never to other apps or launchd.
        try:
            os.nice(8)
        except (AttributeError, OSError):
            pass
    with sync_slot((sys.platform == 'darwin' or os.name == 'nt') and not a.local and not a.preview) as acquired:
        if not acquired:
            logging.info('Sync skipped: another collector is already running.')
            print(json.dumps({'ok': False, 'skipped': 'already-running'}))
            return
        cfg=read_config() if (ROOT/'config.json').exists() else {}
        if a.repair_usage:
            if a.local or a.preview:raise ValueError('Conflicting repair options')
            print(json.dumps(repair_usage(cfg,a.repair_usage)))
            return
        if a.local:cfg={**cfg,'site':'http://127.0.0.1:5173'}
        result=sync_once(cfg,token='' if a.local else None,preview=a.preview)
    if a.preview:print(json.dumps({'events':len(result['events']),'days':len({e['day'] for e in result['events']}),'tokens':sum(e['total'] for e in result['events']),'failures':result['failures'],'antigravityEvents':len(result['antigravity']),'antigravityReadFailures':result['antigravityReadFailures']},ensure_ascii=False))
    else:
        log_sync(result)
        print(json.dumps(result))

if __name__=='__main__':
    try:main()
    except Exception as e:
        # No exception body or request headers are logged: either may contain private data.
        logging.error('Sync failed (%s). Retry on next run.',type(e).__name__)
        print('Sync failed ('+type(e).__name__+'). Check connection and service credential.',file=sys.stderr);sys.exit(1)
