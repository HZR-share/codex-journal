# Codex Journal — Private Workspace (`apps/private`)

个人手账核心应用，基于 **Next.js 16 / Vinext + React 19 + Tailwind CSS v4 + Cloudflare Workers + D1**，同时也是与公开站（`apps/public`）共有 UI 与样式的唯一源文件目录。

## 本地开发

```bash
npm ci
node -e "const f=require('node:fs');f.copyFileSync('wrangler.jsonc.example','wrangler.jsonc',f.constants.COPYFILE_EXCL)"
npx wrangler d1 migrations apply codex-journal-private --local --persist-to .wrangler/state
npm run dev
```

## 常用脚本

- `npm run dev` — 启动本地开发服务器（`http://127.0.0.1:5173`）
- `npm run build` — 校验共有 UI 同步状态并构建生产产物（`dist/`）
- `npm run lint` — 运行 ESLint（React 19 规则）
- `npx tsc --noEmit` — TypeScript 静态类型检查
- `python scripts/sync_shared_ui.py` — 将共有 UI 同步复制到 `../public` 并更新 `.openai/shared-ui.json`

## 生产部署

请参考仓库根目录的 [部署指南](../../docs/deploy.md) 及 [wrangler.jsonc.example](wrangler.jsonc.example)。
