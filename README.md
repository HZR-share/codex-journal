<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/wordmark-dark.svg">
    <img src="docs/images/wordmark-light.svg" width="332" alt="Codex Journal">
  </picture>
</p>

<p align="center">
  <strong>Codex 与 Antigravity 的自托管编程手账</strong><br>
  按天回顾项目进展、Token 用量与预估费用。
</p>

<p align="center">
  <a href="#快速开始">快速开始</a> ·
  <a href="docs/deploy.md">部署</a> ·
  <a href="sync-tool/README.md">同步</a> ·
  <a href="SECURITY.md">隐私</a> ·
  <a href="README.en.md">English</a>
</p>

<p align="center">
  <a href="LICENSE"><img alt="MITNC-1.1" src="docs/badges/license.svg"></a>
  <img alt="Node.js 22.13+" src="docs/badges/node.svg">
  <img alt="Python 3.10+" src="docs/badges/python.svg">
  <img alt="Cloudflare Workers + D1" src="docs/badges/deploy.svg">
</p>

![Codex 手账总览，年度热力图下方展示当天的用量、手记与模型费用](docs/images/overview.png)

## 快速开始

想先看看本机记录了多少用量？安装 [Python 3.10+](https://www.python.org/downloads/) 后，在仓库根目录运行预览。读取 `.jsonl.zst` 压缩日志推荐 Python 3.14+。

```sh
git clone https://github.com/HZR-share/codex-journal.git
cd codex-journal
python sync-tool/sync.py --preview
```

预览只读本地日志，不上传数据。`tokens` 是 Codex 的 Token 总量，`antigravityEvents` 单独统计 Antigravity 事件数。若 `failures` 不为零，先检查日志和 [Zstandard 支持](sync-tool/README.md)。

**想打开完整手账？** [在本机运行](docs/deploy.md#本地运行) 或 [部署到 Cloudflare](docs/deploy.md#个人站)。个人站可以单独使用，自动同步支持 Windows 和 macOS。

## 从一天看到一个项目

点开热力图中的一天，查看当天的手记、模型用量和预估费用。切换到项目视图，沿着同一个仓库回看分散在不同会话里的工作。

| [用量分析 ↗](docs/images/usage.png) | [费用明细 ↗](docs/images/billing.png) |
| :--- | :--- |
| [![按日期与模型查看 Token 用量](docs/images/usage.png)](docs/images/usage.png) | [![费用趋势、模型排行和每日预估](docs/images/billing.png)](docs/images/billing.png) |
| 按项目、来源或模型筛选，查看输入、输出、推理和缓存命中。 | 按生效日期应用模型单价，对照每日趋势和模型排行。 |

费用按用量与参考价估算，实际支出以服务商账单为准。默认显示人民币，也可[配置时区、语言与币种](docs/deploy.md#显示偏好)。

## 数据放在哪里

- **[本机](sync-tool/README.md)** 读取 Codex 和 Antigravity 日志，按工作区归属项目，增量同步到你的个人站。
- **[个人站](apps/private/README.md)** 保存用量、项目名、任务标题与手记。默认还会提取部分工作摘要，可通过 `includeWorkSummaries` 关闭。联网部署前请[保护整个站点](SECURITY.md)。
- **[公开站](apps/public/README.md)** 可选，使用独立数据库。访客能看到日期、汇总统计、模型名称、用量和预估费用，不能浏览私人的项目、任务或手记。

## 参与项目

欢迎[报告问题](https://github.com/HZR-share/codex-journal/issues)或阅读[贡献指南](CONTRIBUTING.md)。提交截图和日志前，请移除任务内容、路径和密钥。

本项目采用源码可用许可 [MIT + No Capture（MITNC-1.1）](LICENSE)。第 2 条对实施不对等 AI 研究限制或特权访问的主体设有限制。第三方组件保留各自的许可。
