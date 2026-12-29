# Codex Journal — Public Showcase (`apps/public`)

可选配对的匿名公开展示站，仅接收并展示由 `apps/private` 推送的脱敏聚合统计（日期汇总、模型名称、用量占比与人民币预估费用），严格隔离所有私人项目名、任务标题、路径、设备与手记正文。

> **注意**：本目录中的共有组件与样式（见 `.openai/shared-ui.json`）由 `apps/private` 自动同步生成，请勿在此处直接编辑共有文件。

## 本地开发

```bash
npm ci
node -e "const f=require('node:fs');f.copyFileSync('wrangler.jsonc.example','wrangler.jsonc',f.constants.COPYFILE_EXCL)"
npx wrangler d1 migrations apply codex-journal-public --local --persist-to .wrangler/state
npm run dev
```

## 生产部署

请参考仓库根目录的 [部署指南](../../docs/deploy.md) 及 [wrangler.jsonc.example](wrangler.jsonc.example)。
