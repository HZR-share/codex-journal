import handler from "vinext/server/fetch-handler";
import { runWithConnectorBinding } from "../lib/connector-context";
import type { ConnectorBinding } from "../lib/connector-contract.mjs";

const NO_STORE = { "Cache-Control": "no-store" };

async function constantTimeEqual(a: string, b: string): Promise<boolean> {
  const enc = new TextEncoder();
  const [x, y] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(a)),
    crypto.subtle.digest("SHA-256", enc.encode(b)),
  ]);
  const u = new Uint8Array(x);
  const v = new Uint8Array(y);
  let diff = 0;
  for (let i = 0; i < u.length; i++) diff |= u[i] ^ v[i];
  return diff === 0;
}

function extractBearer(header: string | null): string | null {
  if (!header) return null;
  const match = header.match(/^Bearer\s+(.+)$/i);
  const token = match?.[1]?.trim();
  return token ? token : null;
}

function isMachineEndpoint(pathname: string): boolean {
  return (
    pathname === "/api/sync" ||
    pathname.startsWith("/api/sync/") ||
    pathname === "/api/automation" ||
    pathname === "/api/history" ||
    pathname.startsWith("/api/history/") ||
    pathname === "/api/schedule" ||
    pathname === "/mcp"
  );
}

const worker = {
  async fetch(request: Request, env: Cloudflare.Env, ctx: ExecutionContext<{ CONNECTORS?: ConnectorBinding }>) {
    // Optional standalone Bearer token protection for machine-to-machine endpoints
    // (/api/sync*, /api/automation, /api/history*, /api/schedule, /mcp) when deployed
    // directly on Cloudflare Workers without an upstream access proxy.
    const envMap = env as unknown as Record<string, unknown>;
    const syncToken = typeof envMap.SYNC_API_TOKEN === "string" ? envMap.SYNC_API_TOKEN.trim() : "";
    if (syncToken) {
      const url = new URL(request.url);
      if (isMachineEndpoint(url.pathname)) {
        const provided = extractBearer(request.headers.get("Authorization"));
        if (!provided || !(await constantTimeEqual(provided, syncToken))) {
          return Response.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE });
        }
      }
    }

    let binding = ctx.props?.CONNECTORS;
    // Local preview emulates the same request-scoped capability. This branch and
    // the auxiliary service binding are absent from production builds.
    if (import.meta.env.DEV && !binding && env.CONNECTORS) {
      const preview = env.CONNECTORS;
      const expiresAt = Date.now() + 60_000;
      binding = {
        async getContext() {
          if (Date.now() >= expiresAt) return { status: "request_context_expired" };
          return preview.getContext?.() ?? { status: "binding_unavailable" };
        },
        async invoke(connectorId, actionName, args) {
          if (Date.now() >= expiresAt) {
            return { status: "request_context_expired", message: "This request has expired. Please try again." };
          }
          return preview.invoke(connectorId, actionName, args);
        },
      };
    }
    return runWithConnectorBinding(binding, () => handler.fetch(request, env, ctx));
  },
};

export default worker;
