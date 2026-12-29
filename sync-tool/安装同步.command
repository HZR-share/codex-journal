#!/bin/bash
set -euo pipefail

PATH="/opt/homebrew/bin:/usr/local/bin:/Library/Frameworks/Python.framework/Versions/Current/bin:$PATH"
label='com.codex-journal.sync'
root="$HOME/Library/Application Support/CodexJournal"
agent="$HOME/Library/LaunchAgents/$label.plist"
source_dir="$(cd "$(dirname "$0")" && pwd)"

python_bin=''
for candidate in python3.15 python3.14 python3.13 python3.12 python3.11 python3.10 python3; do
  if command -v "$candidate" >/dev/null 2>&1 && "$candidate" -c 'import sys; sys.exit(sys.version_info < (3, 10))'; then
    python_bin="$(command -v "$candidate")"
    break
  fi
done
if [[ -z "$python_bin" ]]; then
  echo '需要 Python 3.10 或更新版本。' >&2
  exit 1
fi

mkdir -p "$root" "$HOME/Library/LaunchAgents"
chmod 700 "$root"
if ! (cd "$root" && "$python_bin" -c 'import importlib.util as u,sys;sys.exit(0 if u.find_spec("zstandard") or (sys.version_info>=(3,14) and u.find_spec("compression.zstd")) else 1)'); then
  "$python_bin" -m pip install --disable-pip-version-check --only-binary=:all: --target "$root" 'zstandard>=0.23,<1'
fi
if ! [ "$source_dir/sync.py" -ef "$root/sync.py" ]; then
  cp "$source_dir/sync.py" "$root/sync.py"
fi
chmod 600 "$root/sync.py"
xattr -d com.apple.quarantine "$root/sync.py" 2>/dev/null || true

if [[ "${1:-}" != '--configured' ]]; then
  read -r -p '请输入你的 Codex 手账站点 URL（如 https://journal.example.com）：' site_url
  site_url="${site_url#"${site_url%%[![:space:]]*}"}"
  site_url="${site_url%"${site_url##*[![:space:]]}"}"
  if [[ -z "$site_url" ]]; then echo '未输入站点 URL。' >&2; exit 1; fi
  read -r -s -p '请输入访问凭据（SYNC_API_TOKEN，留空则不设置）：' token
  echo
  SITE_URL="$site_url" "$python_bin" -c 'import json,os,sys; print(json.dumps({"site":os.environ["SITE_URL"].strip(),"token":sys.stdin.read().lstrip("\ufeff").strip()}))' <<< "$token" | "$python_bin" "$root/sync.py" --configure-stdin
  unset token site_url
fi

"$python_bin" - "$agent" "$label" "$root" "$python_bin" <<'PY'
import os, pathlib, plistlib, sys, tempfile
path, label, root, python = sys.argv[1:]
path = pathlib.Path(path)
expected_script = str(pathlib.Path(root) / 'sync.py')
if path.is_symlink():
    raise SystemExit('同名 LaunchAgent 为符号链接；未覆盖。')
if path.exists():
    existing = plistlib.loads(path.read_bytes())
    args = existing.get('ProgramArguments') if isinstance(existing, dict) else None
    if not isinstance(args, list) or len(args) != 2 or args[1] != expected_script:
        raise SystemExit('同名 LaunchAgent 属于其他程序；未覆盖。')
data = {
    'Label': label,
    'ProgramArguments': [python, expected_script],
    'RunAtLoad': True,
    'StartInterval': 300,
    'StandardOutPath': str(pathlib.Path(root) / 'launch.log'),
    'StandardErrorPath': str(pathlib.Path(root) / 'launch.log'),
}
payload = plistlib.dumps(data)
with tempfile.NamedTemporaryFile(dir=path.parent, prefix=path.name + '.', suffix='.tmp', delete=False) as tmp:
    tmp_path = pathlib.Path(tmp.name)
    tmp.write(payload)
try:
    os.chmod(tmp_path, 0o600)
    os.replace(tmp_path, path)
except BaseException:
    tmp_path.unlink(missing_ok=True)
    raise
PY
chmod 600 "$agent"
launchctl bootout "gui/$(id -u)/$label" 2>/dev/null || true
launchctl enable "gui/$(id -u)/$label" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$agent"
echo '安装完成。登录后每 5 分钟自动同步一次，也可以随时手动运行。'
