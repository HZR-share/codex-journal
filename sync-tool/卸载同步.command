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
if [[ -z "$python_bin" ]] && command -v /usr/bin/python3 >/dev/null 2>&1; then
  python_bin='/usr/bin/python3'
fi
if [[ -z "$python_bin" ]]; then
  echo '需要 Python 3。' >&2
  exit 1
fi

if [[ -e "$agent" || -L "$agent" ]]; then
  "$python_bin" - "$agent" "$label" "$root" <<'PY'
import pathlib, plistlib, sys
path, label, root = pathlib.Path(sys.argv[1]), sys.argv[2], pathlib.Path(sys.argv[3])
if path.is_symlink():
    raise SystemExit('LaunchAgent 为符号链接；未修改。')
data = plistlib.loads(path.read_bytes())
args = data.get('ProgramArguments') if isinstance(data, dict) else None
if (not isinstance(data, dict) or data.get('Label') != label
        or not isinstance(args, list) or len(args) != 2
        or args[1] != str(root / 'sync.py')):
    raise SystemExit('LaunchAgent 标识或目标程序不符；未修改。')
PY
fi

launchctl bootout "gui/$(id -u)/$label" 2>/dev/null || true
if [[ -f "$agent" ]]; then
  rm -f "$agent"
fi
if [[ "${1:-}" == '--remove-credential' ]]; then
  script_path="$root/sync.py"
  if [[ ! -f "$script_path" ]]; then
    script_path="$source_dir/sync.py"
  fi
  "$python_bin" "$script_path" --remove-credential
fi
echo '已停止自动同步。本地文件和网站数据已保留。'
