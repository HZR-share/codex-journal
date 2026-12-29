"""Preview reviewed private project names; --apply backs up and applies the preview."""
import argparse, importlib.util, json, pathlib, sys
from datetime import datetime, timezone
sys.dont_write_bytecode = True
root = pathlib.Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('journal_sync', root/'sync'/'sync.py')
sync = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sync)
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--apply', action='store_true')
args = parser.parse_args()
# The service credential remains in process memory and Keychain only.
token = sync.credential()
preview = sync.request(sync.SITE, '/api/projects', token, {'action':'previewNames'})
print(json.dumps({'changes':[{'id':p['id'],'before':p['name'],'after':p['next']['name']} for p in preview['changes']]}, ensure_ascii=False))
if args.apply:
    before = sync.request(sync.SITE, '/api/projects', token)
    folder = root/'outputs'/'project-names'
    folder.mkdir(parents=True, exist_ok=True)
    folder.chmod(0o700)
    stamp = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S%fZ')
    def save(name, value):
        path = folder/(stamp+'-'+name+'.json')
        with path.open('x', encoding='utf-8') as f:
            path.chmod(0o600)
            json.dump(value, f, ensure_ascii=False, indent=2)
    save('before', before)
    save('preview', preview)
    result = sync.request(sync.SITE, '/api/projects', token, {'action':'applyNames','fingerprint':preview['fingerprint']})
    save('after', result)
    signature = lambda projects: sorted((p['id'],p['tasks'],p['total']) for p in projects)
    print(json.dumps({'changed':result['changed'],'statisticsUnchanged':signature(before['projects'])==signature(result['projects']),'backupDirectory':str(folder)}, ensure_ascii=False))
