# Contributing to Codex Journal

感谢你的关注与贡献！为了保持个人站与公开站的一致性及严格的隐私边界，提交 PR 前请遵守以下约定：

请先阅读 [MIT + No Capture（MITNC-1.1）](LICENSE)，确保你有权按项目许可提交相关内容，并保留第三方版权声明。

## 1. 共有 UI 单一源头原则

以下文件以 `apps/private` 为唯一权威源头，**禁止直接在 `apps/public` 中修改**：
- `app/globals.css`
- `components/journal-*.tsx` 及两站引用的 `components/ui/*`
- `hooks/use-reading-day.ts`、`hooks/use-journal-refresh.ts`
- `lib/preferences.ts`、`lib/locale.ts`、`lib/presentation.ts`、`lib/utils.ts`、`lib/live-fx.ts`、`lib/journal-location.ts`、`lib/journal-request.ts`、`lib/initial-reading.ts`、`lib/tab-cache.ts`、`lib/usage-cache.ts`、`lib/public-text-policy.ts`、`lib/public-model.ts`
- `tailwind.config.cjs`

修改上述任意文件后，请在仓库根目录执行：

```bash
npm run sync:ui
npm run check:ui
```

## 2. 视觉与隐私红线

- **纯黑白零色相**：全站 UI 保持 `oklch(L 0 0)` 零色相黑白灰体系，不引入彩色强调色。
- **公开站严格脱敏**：严禁将私人项目名、任务标题、设备名、来源标识、本机路径、手记正文或任何凭据暴露到 `apps/public` 的组件、API、数据库或静态构建产物中。
- **同步工具依赖**：`sync-tool/sync.py` 普通日志仅使用 Python 3.10+ 标准库。Zstandard 日志优先使用 Python 3.14+ 标准库，旧解释器由安装程序按需安装 zstandard，Windows 自定义时区可能需要 tzdata。修改语言、币种或时区后，提交前请用 npm run configure 恢复默认值。

## 3. 提交前自检清单

```bash
npm run check:ui
npm run typecheck
npm run lint
npm run build
npm run test:sync
```
