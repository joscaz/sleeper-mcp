# AGENTS.md — sleeper-mcp

Instructions for AI coding assistants working in or onboarding users to this repository.

## Quick path: onboarding a user from a fresh clone or fork

When a user asks you to use this MCP server on a fresh checkout (no `node_modules/` or `dist/` yet):

1. **Install dependencies** using the user's preferred package manager (`npm`, `pnpm`, `yarn`, or `bun`).
2. **Build and configure** with the repo's setup script (always `--read-only` by default):
   - Preview first (no files written): `<pm> run setup -- --yes --print --user <sleeper_username>`
   - Write detected client config (ask the user before modifying user-level config files): `<pm> run setup -- --yes --user <sleeper_username> --client <client>`
   - Supported `--client` values: `antigravity`, `claude-desktop`, `claude-code`, `cursor`, `windsurf`, `all`, `none`.
3. **Reload/restart** the MCP client so it discovers the `sleeper` tools, or verify locally with `SLEEPER_USERNAME=<name> <pm> run smoke`.

## Package manager commands

Any of `npm`, `pnpm`, `yarn`, or `bun` works for local development. `package-lock.json` remains the canonical lockfile for CI and Docker.

| Action | npm | pnpm | yarn | bun |
| --- | --- | --- | --- | --- |
| Install | `npm ci` | `pnpm install` | `yarn install` | `bun install` |
| Interactive setup | `npm run setup` | `pnpm run setup` | `yarn run setup` | `bun run setup` |
| Build | `npm run build` | `pnpm run build` | `yarn run build` | `bun run build` |
| Typecheck | `npm run typecheck` | `pnpm run typecheck` | `yarn run typecheck` | `bun run typecheck` |
| Unit tests | `npm test` | `pnpm run test` | `yarn run test` | `bun run test` |
| Live smoke test | `npm run smoke` | `pnpm run smoke` | `yarn run smoke` | `bun run smoke` |

> **Watch out for built-in subcommands:** Always run `pnpm run setup` (not `pnpm setup`, which configures pnpm's own `PNPM_HOME`) and `bun run test` (not `bun test`, which runs Bun's built-in test runner instead of Vitest).

## Security guardrails

- **Default to `--read-only`:** The 28 public Sleeper tools need no login—only an optional `SLEEPER_USERNAME`. Never enable account writes unless the user explicitly asks and understands the risks.
- **Never store or log secrets:** Never write `SLEEPER_TOKEN`, `SLEEPER_EMAIL`, or `SLEEPER_PASSWORD` into tracked files, test fixtures, logs, or default setup configs. See [SECURITY.md](SECURITY.md).
- **Confirm user-level writes:** Ask before modifying global client configs (`~/.gemini/config/mcp_config.json`, `claude_desktop_config.json`, `~/.cursor/mcp.json`, `~/.codeium/windsurf/mcp_config.json`). The setup script backs up existing files to `<config>.bak` and refuses to overwrite invalid JSON.

## Repository layout

| Path | Responsibility |
| --- | --- |
| `src/index.ts` | CLI entry point (stdio and `--http` modes) |
| `src/server.ts` | MCP server wiring (tools, prompts, resources) |
| `src/http.ts` | Stateless Streamable HTTP host, bearer auth, `/healthz` |
| `src/context.ts` | Shared context and team/league/season/week resolvers |
| `src/format.ts` | Scoring summaries, standings, slot eligibility, formatting |
| `src/sleeper/` | Sleeper REST/GraphQL clients, TTL cache, rate limiter, player store |
| `src/injuries/` | Optional read-only ESPN injury enrichment and conflict handling |
| `src/tools/` | MCP tool registrations grouped by domain |
| `scripts/setup.ts` | Multi-package-manager interactive/CLI MCP setup helper (`scripts/setup-lib.ts`) |
| `scripts/smoke.ts` | Live end-to-end check against the real Sleeper API |
| `tests/` | Vitest suites (recorded fixtures, fake `fetch`, network-free) |

## Contributor invariants

- **Distribution stays source-first:** Keep `"private": true` in `package.json` and no `prepublishOnly` script (`tests/distribution.test.ts` enforces this).
- **README JSON contract:** `tests/distribution.test.ts` parses **every** ```` ```json ```` block in `README.md` with `JSON.parse()` and checks that the first `mcpServers.sleeper` block uses `"command": "node"` and `"args": ["/absolute/path/to/sleeper-mcp/dist/index.js", "--read-only"]`.
- **Resolved names everywhere:** Every MCP tool must resolve Sleeper player IDs to names/positions/teams—never return bare IDs.
- **Minimal runtime footprint:** Do not add runtime dependencies beyond `@modelcontextprotocol/sdk` and `zod` without discussion.
- **Network-free unit tests:** All `tests/*.test.ts` suites must run offline; live checks belong in `scripts/smoke.ts`.
- **Verification before finishing:** Run `typecheck`, `test`, and `build` (matching CI on Node 20 & 22) and record user-facing changes under `## [Unreleased]` in `CHANGELOG.md`.
