import fs from "node:fs";
import path from "node:path";
import vinext from "vinext";
import { defineConfig } from "vite";
import hostingConfig from "./.openai/hosting.json";
import { readExecutionProfile } from "./scripts/execution-profile.mjs";
import { configureToolEnvironment } from "./scripts/tool-environment.mjs";
import { sites } from "./scripts/vite/sites-vite-plugin";
import { connectorPreview } from "./scripts/vite/connector-preview-plugin.mjs";

const PLACEHOLDER_DATABASE_ID = "00000000-0000-4000-8000-000000000000";

const { d1, r2 } = hostingConfig;

// macOS Seatbelt blocks FSEvents, so Codex previews need polling for HMR.
const isCodexSeatbeltSandbox = process.env.CODEX_SANDBOX === "seatbelt";
const managedLinux = readExecutionProfile() === "managed-linux";

const devConnectorService = {
  binding: "CONNECTORS",
  service: "sites-connector-preview",
  entrypoint: "ConnectorPreview",
};

const fallbackBindingConfig = {
  main: "./worker/index.ts",
  compatibility_flags: ["nodejs_compat"],
  d1_databases: d1
    ? [
        {
          binding: d1,
          database_name: "codex-journal-private",
          database_id: PLACEHOLDER_DATABASE_ID,
          migrations_dir: "drizzle",
        },
      ]
    : [],
  r2_buckets: r2
    ? [
        {
          binding: r2,
          bucket_name: "codex-journal-private-r2",
        },
      ]
    : [],
};

export default defineConfig(async ({ command }) => {
  const cwd = process.cwd();
  configureToolEnvironment(cwd);

  // Respect user-provided wrangler.jsonc/json/toml (e.g. production D1 database_id
  // & vars) when present; fall back to local defaults for CI or fresh checkouts.
  const hasWranglerConfig = ["wrangler.jsonc", "wrangler.json", "wrangler.toml"].some((file) =>
    fs.existsSync(path.join(cwd, file)),
  );

  // Wrangler snapshots its log path while the Cloudflare plugin is imported.
  const { cloudflare } = await import("@cloudflare/vite-plugin");

  return {
    server: {
      ...(managedLinux
        ? { host: "0.0.0.0", allowedHosts: ["terminal.local"] }
        : {}),
      ...(isCodexSeatbeltSandbox
        ? { watch: { useFsEvents: false, usePolling: true } }
        : {}),
    },
    plugins: [
      vinext(),
      sites({ mockAuth: !managedLinux }),
      connectorPreview(),
      cloudflare({
        viteEnvironment: { name: "rsc", childEnvironments: ["ssr"] },
        inspectorPort: false,
        ...(hasWranglerConfig
          ? command === "serve"
            ? {
                config: (userConfig) => ({
                  services: [...(userConfig.services ?? []), devConnectorService],
                }),
              }
            : {}
          : {
              config: {
                ...fallbackBindingConfig,
                ...(command === "serve" ? { services: [devConnectorService] } : {}),
              },
            }),
        ...(command === "serve"
          ? {
              auxiliaryWorkers: [
                {
                  config: {
                    name: "sites-connector-preview",
                    main: "./scripts/connector-preview/worker.mjs",
                    compatibility_date: "2026-05-15",
                  },
                },
              ],
            }
          : {}),
      }),
    ],
  };
});
