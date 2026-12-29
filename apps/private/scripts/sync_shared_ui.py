"""Copy the canonical, data-free journal visuals into the paired public Site."""
from pathlib import Path
import argparse,hashlib,json,re
source=Path(__file__).resolve().parents[1]
parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument('--target',type=Path,default=source.parent/'public')
target=parser.parse_args().target.resolve()
private_id='codex-journal-private'
public_id='codex-journal-public'
assert json.loads((source/'.openai/hosting.json').read_text(encoding='utf-8'))['project_id']==private_id
assert json.loads((target/'.openai/hosting.json').read_text(encoding='utf-8'))['project_id']==public_id
files=['lib/locale.ts','lib/preferences.ts','lib/presentation.ts','tailwind.config.cjs','components/journal-shared.tsx','components/journal-charts.tsx','components/journal-date-picker.tsx','components/journal-controls.tsx','app/globals.css','hooks/use-journal-refresh.ts','hooks/use-reading-day.ts','lib/utils.ts','lib/live-fx.ts','lib/journal-location.ts','lib/journal-request.ts','lib/initial-reading.ts','lib/tab-cache.ts','lib/usage-cache.ts','lib/public-text-policy.ts','lib/public-model.ts']
# Preserve the existing guard set while discovering newly used primitives.
files += list(json.loads((source/'.openai/shared-ui.json').read_text(encoding='utf-8'))['files'])
# Track only the presentation primitives actually used by these two adapters.
# Follow local UI imports so adding a dependency also extends the hash guard.
pending=[path for root in (source,target) for folder in ('app','components') for path in (root/folder).glob('*.tsx')]
seen=set()
while pending:
 path=pending.pop().resolve()
 if path in seen:continue
 seen.add(path)
 for module in re.findall(r"from\s+['\"]([^'\"]+)['\"]",path.read_text(encoding='utf-8')):
  resolved=(source/module[2:]) if module.startswith('@/') else (path.parent/module)
  if not (module.startswith('@/') or module.startswith('.')):continue
  for suffix in ['.tsx','.ts']:
   dependency=resolved.with_suffix(suffix).resolve()
   # Public-only adapters still resolve to the canonical primitive copy.
   if dependency.is_relative_to(target):dependency=source/dependency.relative_to(target)
   try:name=dependency.relative_to(source).as_posix()
   except ValueError:break
   if dependency.is_file() and (name.startswith('components/ui/') or name=='lib/utils.ts'):
    if name not in files:files.append(name)
    pending.append(dependency)
    break
files=sorted(set(files))
def write_if_changed(path, content):
    if path.is_file() and path.read_bytes() == content:
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(content)


hashes = {}
for name in [*files, 'scripts/check-shared-ui.mjs']:
    content = (source / name).read_bytes().replace(b'\r\n', b'\n')
    write_if_changed(source / name, content)
    write_if_changed(target / name, content)
    if name in files:
        hashes[name] = hashlib.sha256(content).hexdigest()

manifest = {'canonical_project': private_id, 'files': hashes}
encoded = (json.dumps(manifest, indent=2) + '\n').encode()
for root in (source, target):
    write_if_changed(root / '.openai/shared-ui.json', encoded)
print('Synchronized shared components and styles to both Sites.')
