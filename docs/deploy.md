[Codex Journal](../README.md) / 部署指南

# 部署自己的手账

只在本机体验时，使用本地 D1 即可。需要跨设备同步时，再把个人站部署到 Cloudflare Workers。只有想和访客分享统计时才需要第二个站点。

| 想做的事 | 从这里开始 |
| --- | --- |
| 在浏览器查看本机用量 | [本地运行](#本地运行) |
| 更改时区、语言或显示币种 | [显示偏好](#显示偏好) |
| 从多台电脑同步 | [个人站](#个人站) · [安装同步工具](../sync-tool/README.md) |
| 分享统计 | [公开站](#公开站) |

使用 Node.js 22.13+、npm 10+ 和 Python 3.10+。下文每个命令块都从仓库根目录开始，续接上一个终端时会单独说明。macOS 上如果没有 `python` 命令，建议先创建并激活 Python 虚拟环境。

## 本地运行

首次运行时，在仓库根目录安装个人站依赖、复制示例配置并初始化 D1。已有 `wrangler.jsonc` 时跳过复制命令。

```sh
cd apps/private
npm ci
node -e "const f=require('node:fs');f.copyFileSync('wrangler.jsonc.example','wrangler.jsonc',f.constants.COPYFILE_EXCL)"
npx wrangler d1 migrations apply codex-journal-private --local --persist-to .wrangler/state
npm run dev
```

打开 [127.0.0.1:5173](http://127.0.0.1:5173)。确认这个端口运行的是刚启动的个人站。在第二个终端的仓库根目录执行以下命令，先预览，再把用量导入本地 D1。

```sh
python sync-tool/sync.py --preview
python sync-tool/sync.py --local
```

刷新页面，点开热力图中有记录的一天。`--local` 指向本机的 5173 端口。导入包含项目名、任务标题和默认启用的工作摘要，使用前请阅读[数据说明](../SECURITY.md)。本地数据不会随部署自动复制到云端。

## 显示偏好

首次导入前，可以一次配置两个站点和同步工具。例如，在纽约时区显示英文界面，按每美元 0.92 欧元估算费用。

```sh
npm run configure -- --timezone=America/New_York --language=en-US --currency=EUR --rate=0.92
```

| 参数 | 默认值 | 说明 |
| --- | --- | --- |
| `--timezone` | `Asia/Hong_Kong` | IANA 时区，决定一天的起止 |
| `--language` | `zh-CN` | `en-US` 覆盖主要导航、报表和日期控件，部分提示仍为中文 |
| `--currency` | `CNY` | 人民币使用参考汇率，`USD` 使用原价 |
| `--rate` | 按币种决定 | 其他三字母大写币种需提供每美元兑换量，最多六位小数 |

运行 `npm run configure` 恢复默认配置。配置会写入源码，需重新构建站点和安装同步工具。已有数据需要切换时区时，请先备份，在新库重新导入，手记日期不会自动调整。

## 个人站

先规划访问控制，再导入真实数据。`SYNC_API_TOKEN` 只保护机器接口。请用 [Cloudflare Access](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/) 或同等网关保护整个私人界面及读写 API，检查所有可访问域名，包括默认域名。同步工具需要能够携带 Bearer 令牌访问同步接口。未登录的访客不应能读取个人站首页或 `/api/data?scope=home`。

在 `apps/private` 安装依赖并创建数据库。已完成本地运行步骤时可跳过 `npm ci`。

```sh
cd apps/private
npm ci
npx wrangler login
npx wrangler d1 create codex-journal-private
```

将 [wrangler.jsonc.example](../apps/private/wrangler.jsonc.example) 复制为同目录的 `wrangler.jsonc`，已有配置则直接编辑。把 `database_id` 替换为创建数据库时返回的 ID，保留 `DB` 绑定名。在刚才的终端继续执行。

```sh
npx wrangler d1 migrations apply codex-journal-private --remote
npm run build
npx wrangler secret put SYNC_API_TOKEN
npx wrangler deploy
```

输入单独生成的随机令牌，保存在密码管理器中。部署后确认访问控制生效，再按[同步工具指南](../sync-tool/README.md)安装 Windows 或 macOS 客户端，使用个人站地址和同一令牌。首次同步会读取所有可用历史日志。

## 公开站

公开站使用独立的 Worker 和 D1，请勿复用个人站的数据库。创建数据库后，把 [公开站配置示例](../apps/public/wrangler.jsonc.example) 复制为 `apps/public/wrangler.jsonc`，填入公开站的 `database_id`。

```sh
cd apps/public
npm ci
npx wrangler d1 create codex-journal-public
```

配置完成后，在刚才的终端继续执行。为两个站点之间的写入生成独立的 `PUBLIC_WRITE_KEY`。

```sh
npx wrangler d1 migrations apply codex-journal-public --remote
npm run build
npx wrangler secret put PUBLIC_WRITE_KEY
npx wrangler deploy
```

在个人站配置公开站地址与相同的写入密钥。`PUBLIC_SITE_URL` 填写完整 HTTPS 地址。

```sh
cd apps/private
npx wrangler secret put PUBLIC_SITE_URL
npx wrangler secret put PUBLIC_WRITE_KEY
```

打开个人站的「设置 → 公开用量」，触发同步。使用未登录窗口检查公开站的日历、模型统计和费用，确认看不到私人任务、项目名和手记。

更多参考见 [D1 迁移](https://developers.cloudflare.com/d1/reference/migrations/)、[Worker 密钥](https://developers.cloudflare.com/workers/configuration/secrets/) 和 [Vite 构建与部署](https://developers.cloudflare.com/workers/vite-plugin/get-started/)。
