<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/wordmark-dark.svg">
    <img src="docs/images/wordmark-light.svg" width="332" alt="Codex Journal">
  </picture>
</p>

<p align="center">
  <strong>A self-hosted journal for Codex and Antigravity.</strong><br>
  See what you built, how many tokens you used, and what they cost.
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="docs/deploy.md">Self-host</a> ·
  <a href="sync-tool/README.md">Sync</a> ·
  <a href="SECURITY.md">Privacy</a> ·
  <a href="README.md">简体中文</a>
</p>

<p align="center">
  <a href="LICENSE"><img alt="MITNC-1.1" src="docs/badges/license.svg"></a>
  <img alt="Node.js 22.13+" src="docs/badges/node.svg">
  <img alt="Python 3.10+" src="docs/badges/python.svg">
  <img alt="Cloudflare Workers + D1" src="docs/badges/deploy.svg">
</p>

![A year of activity, a daily entry and model costs in Codex Journal](docs/images/overview.png)

## Quick start

With [Python 3.10+](https://www.python.org/downloads/) installed, run a local count before setting up a server. Python 3.14+ includes the decoder for compressed `.jsonl.zst` logs.

```sh
git clone https://github.com/HZR-share/codex-journal.git
cd codex-journal
python sync-tool/sync.py --preview
```

Preview reads local files without uploading them. `tokens` counts Codex tokens. `antigravityEvents` reports Antigravity events separately. Check any nonzero `failures` before relying on the totals.

[Run locally](docs/deploy.md#本地运行) or [deploy to Cloudflare](docs/deploy.md#个人站). The private app works on its own. Background sync supports Windows and macOS. The detailed installation guides are in Chinese.

## Explore your work

Pick a day on the heatmap to read your journal alongside model usage and cost. Switch to a project to follow work across sessions.

| [Usage ↗](docs/images/usage.png) | [Costs ↗](docs/images/billing.png) |
| :--- | :--- |
| [![Usage by day and model](docs/images/usage.png)](docs/images/usage.png) | [![Cost trends and model rankings](docs/images/billing.png)](docs/images/billing.png) |
| Filter by project, source or model. Inspect input, output, reasoning and cache hits. | Compare daily estimates using the model price in effect on each date. |

Estimates may differ from provider invoices. [Configure the time zone, language and display currency](docs/deploy.md#显示偏好) before importing data.

## Where your data goes

- The [desktop collector](sync-tool/README.md) reads local logs and sends incremental usage records to your private app.
- The [private app](apps/private/README.md) stores usage, task titles, project names and journal entries. Selected work summaries are enabled by default. Set `includeWorkSummaries` to `false` to disable extraction. [Protect the entire app](SECURITY.md) before connecting it to the internet.
- The optional [public app](apps/public/README.md) uses a separate database for aggregate statistics, model names, usage and estimated costs. It excludes private tasks, projects and notes.

## Contribute

Read the [contributing guide](CONTRIBUTING.md) or [report an issue](https://github.com/HZR-share/codex-journal/issues). Remove private content and secrets from screenshots and logs.

[MIT + No Capture (MITNC-1.1)](LICENSE) is a source-available license that defines exclusions based on asymmetric AI research restrictions or preferential access under Section 2. Third-party components retain their own terms.
