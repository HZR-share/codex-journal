# Codex 手账 · 本机同步工具 (`sync-tool`)

支持 `sessions` 和 `archived_sessions` 中的 `.jsonl` 与 `.jsonl.zst`。压缩日志优先使用 Python 3.14+ 自带的 `compression.zstd`。Windows 和 macOS 安装程序会在缺少解码器时安装兼容的二进制包。手动安装可在运行同步的解释器中执行 `python -m pip install zstandard`。没有 Python 解码器时，也可以使用系统已安装的 `zstd` 命令。缺少解码器、文件损坏或写入未完成时，同步会报告读取失败并暂停推进覆盖日期。文件修复后会自动重试。

压缩日志只有在整份解码、逐行解析成功且读取期间文件未变动时才参与同步。同步前会检查用量的时间、字段编码、数值范围和计数关系。例如，输入和输出相加与记录的总数不符时，会跳过整份压缩文件，其他文件仍可上传。升级后首次扫描会重新校验旧版缓存对应的压缩文件。普通日志仍允许读取已写完的行。修正之前已写入的异常记录需要另行对账。

支持 macOS 和 Windows，需要 **Python 3.10+**，普通日志仅需 Python 标准库。

本工具读取本机 Codex（`~/.codex`）与 Antigravity（`~/.gemini/antigravity` / `~/.gemini/antigravity-ide`）会话中的 Token 用量与工作区信息，也会读取任务标题，默认从 Codex 最终回复中提取部分工作摘要，将其增量上报至你自部署的 `apps/private` 个人手账站。

---

## 快速安装

### Windows

在本目录打开 PowerShell 运行：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1
```

也可直接通过参数传入站点 URL：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1 -SiteUrl "https://your-journal.example.com"
```

- 安装程序会提示输入个人站 URL 与访问令牌（`SYNC_API_TOKEN`，输入时不回显），令牌保存在当前用户的 **Windows 凭据管理器** 中，不会写入配置文件或任务参数。
- 工具默认安装在 `%LOCALAPPDATA%\CodexJournal`，登录时通过启动项后台静默运行，每 5 分钟同步一次（使用进程锁防止并发冲突）。
- 卸载：`powershell -NoProfile -ExecutionPolicy Bypass -File .\uninstall.ps1`（追加 `-RemoveCredential` 可同时清除凭据）。

### macOS

在本目录打开终端运行：

```bash
bash 安装同步.command
```

- 安装程序会提示输入个人站 URL 与访问令牌（保存在 **macOS 钥匙串** 中）。
- 工具安装在 `~/Library/Application Support/CodexJournal`，通过用户级 `LaunchAgent`（`com.codex-journal.sync`）登录后及每 5 分钟自动同步一次。
- 卸载：`bash 卸载同步.command`（本地配置与钥匙串凭据默认保留）。

---

## 常用命令与配置

- **本机干跑预览（不发送网络请求）**：
  ```bash
  python sync.py --preview
  ```
- **手动触发一次同步**：
  - Windows：`python "$env:LOCALAPPDATA\CodexJournal\sync.py"`
  - macOS：`python3 "$HOME/Library/Application Support/CodexJournal/sync.py"`
- **查看同步日志**（日志仅含状态与错误类别，不含正文与凭据）：
  - Windows：`%LOCALAPPDATA%\CodexJournal\sync.log`
  - macOS：`~/Library/Application Support/CodexJournal/sync.log`

### 可选配置（`config.json`）

安装后可在数据目录编辑 `config.json`（参考 [config.example.json](config.example.json)）：

| 字段 | 说明 | 默认值 |
| --- | --- | --- |
| `site` | 个人手账站 URL（支持 `https://...` 或本机调试 `http://127.0.0.1:5173`） | 安装时填写 |
| `name` | 在「设置 → 本机同步」显示的设备名 | 本机主机名 |
| `codexHome` | 自定义 Codex 数据目录路径 | `%CODEX_HOME%` 或 `~/.codex` |
| `antigravityEnabled` | 是否采集本机 Antigravity 客户端用量 | `true` |
| `includeWorkSummaries` | 是否从当天最终答复提取脱敏工作结果摘要供 AI 手记参考 | `true` |
| `projectAliases` | 本地工作目录路径到自定义项目显示名的映射 | `{}` |

> **令牌配置**：若系统没有 Windows 凭据管理器或 macOS 钥匙串，可通过环境变量 `CODEX_JOURNAL_TOKEN`（或 `SYNC_API_TOKEN`）传入同步令牌，避免写入明文配置文件。

---

## 隐私与缓存机制

- **上传范围**：个人站会收到用量、设备名、任务标题、项目显示名与启用的工作摘要。过滤器无法识别所有敏感内容。请先检查项目别名和摘要配置，详见 [隐私说明](../SECURITY.md)。
- **稳定去重与断点续传**：每批最多上报 300 条记录，仅在收到服务端完整回执后推进本机进度；断网、休眠或临时限流会在下一轮自动补传。
- **本机增量同步**：新版个人站和同步工具配套使用时，回环地址会额外核对数据库回执。同库只发送新增或变化的用量，未变化时仍会确认覆盖日期。换库、恢复较早的备份或回执失效后会重发。旧站不支持协商时沿用全量发送。回执保存在 `local-receipts-v1/`，按站点、设备与时区隔离，与远端的 `state.json` 分开。首次本机协商会在本机数据库建立两条触发器。已有用量被更新或删除时，其他采集器的旧回执将失效，下一轮会重新核对全量。新增记录和原样重发不会使其他采集器的回执失效。Antigravity 的设备确认也会推进本机同步进度。上传中途换库或回滚时，请在冲突后重新同步。重发不会自动清除历史错误记录。
- **增量缓存**：`session-cache-*` 与 `antigravity-cache-*` 保存在本机数据目录，用于加速重复扫描；删除缓存不会影响网站已有数据。

## 运行单元测试

在仓库根目录执行：

```bash
python -B -m unittest discover -s sync-tool -p "test_*.py" -v
```

同步所有可读取的历史用量。切换站点、设备或时区后，客户端会重新检查历史记录。安装前请在仓库根目录运行所需的时区配置，确保服务器和客户端一致。请保留原始日志和数据库备份，只有汇总数据时无法推断项目名。

## 两种 Token 日志的历史对账

在配置好的同步目录执行 `python sync.py --repair-usage preview`。程序只核对原始日志里相邻、同一轮次、五项增量相符的记录。服务端再检查任务、模型、时间和用量。请备份数据库并核对预览结果。只有预览返回 eligible 大于零时才执行 `python sync.py --repair-usage archive`，再执行 `python sync.py` 刷新公开汇总。通过校验的重复记录会在私库中归档，重传不会恢复。保留本地 usage-repair-*.json 对账文件，需要撤销时用对应计划执行 `python sync.py --repair-usage restore` 并重新同步。计划按站点存放，执行归档时会保留对应的 rollback 文件，回滚前确认计划与批次一致。没有原始日志或证据不足的历史数据不自动删减。
