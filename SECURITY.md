# Security & Privacy Policy

## Privacy Architecture

The private app receives project and device names, task titles, identifiers, model names, timestamps and token counts. The collector can extract selected sentences from Codex final answers. This is enabled by default. Set `includeWorkSummaries` to `false` in the collector configuration before importing if these excerpts should stay local. Filters cannot detect every secret. Treat both the database and local sync state as sensitive.

1. **Local processing**: The collector parses logs locally and does not send the raw log files. Check titles and summaries for sensitive information before enabling automatic sync.
2. **Hashed project attribution**: `sync-tool/sync.py` computes SHA-256 fingerprints (`repo:<hash>` / `local:<hash>`) from Git remote URLs or workspace directories rather than uploading absolute paths.
3. **OS-native credential storage**: Access tokens are stored in Windows Credential Manager or macOS Keychain — never written in plaintext into `config.json`, scheduled task arguments, or logs.
4. **Public showcase allowlist**: `apps/public/app/api/calendar/publish/route.ts` enforces strict schema and regex validation so private titles, project names, devices, paths, or credentials cannot enter the public database.
5. **Production authentication**:
   - Set `SYNC_API_TOKEN` on `apps/private` to protect machine endpoints such as `/api/sync` and `/api/history`. The [endpoint list](apps/private/worker/index.ts) does not include ordinary web pages or data reads.
   - Protect the `apps/private` web UI behind Cloudflare Access (Zero Trust) or an equivalent authentication gateway when hosting on the public internet.
   - Set a strong random `PUBLIC_WRITE_KEY` shared between `apps/private` and `apps/public`.

## Reporting a Vulnerability

If you discover a security or privacy issue, please do **not** open a public issue with exploit details. Contact the repository maintainer privately via GitHub Security Advisories on this repository.
