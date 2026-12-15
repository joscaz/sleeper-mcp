/**
 * Core helpers for sleeper-mcp's multi-package-manager setup CLI.
 * Pure Node.js built-ins only; defaults to --read-only and never writes credentials.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, posix, win32 } from "node:path";

export type PackageManager = "npm" | "pnpm" | "yarn" | "bun";
export type ClientId = "antigravity" | "claude-desktop" | "claude-code" | "cursor" | "windsurf";

export const VALID_CLIENTS: readonly ClientId[] = ["antigravity", "claude-desktop", "claude-code", "cursor", "windsurf"];

export interface PackageManagerCommands { pm: PackageManager; install: string; build: string; setup: string; test: string; typecheck: string; smoke: string; }
export interface ClientDefinition { id: ClientId; label: string; kind: "json" | "cli"; configPath: string | null; detectDir: string; }
export interface McpServerEntry { command: string; args: string[]; env?: Record<string, string>; }
export interface MergeResult { content: string; replaced: boolean; }
export interface WriteConfigResult { configPath: string; backupPath: string | null; replaced: boolean; }
export type VerifyUserResult =
  | { status: "found"; userId: string; username: string; displayName: string }
  | { status: "not_found" }
  | { status: "error"; message: string };

export function detectPackageManager(options?: {
  userAgent?: string;
  repoRoot?: string;
  exists?: (path: string) => boolean;
}): PackageManager {
  const raw = options && "userAgent" in options
    ? (options.userAgent ?? "")
    : (process.env.npm_config_user_agent ?? "");
  const ua = raw.toLowerCase();

  // Check specific managers before npm because pnpm/yarn user-agents include "npm/?".
  if (ua.includes("pnpm/")) return "pnpm";
  if (ua.includes("yarn/")) return "yarn";
  if (ua.includes("bun/")) return "bun";
  if (ua.includes("npm/")) return "npm";

  const root = options?.repoRoot;
  const checkExists = options?.exists ?? existsSync;
  if (root) {
    if (checkExists(join(root, "pnpm-lock.yaml"))) return "pnpm";
    if (checkExists(join(root, "yarn.lock"))) return "yarn";
    if (checkExists(join(root, "bun.lock")) || checkExists(join(root, "bun.lockb"))) return "bun";
    if (checkExists(join(root, "package-lock.json"))) return "npm";
  }
  return "npm";
}

export function getPackageManagerCommands(pm: PackageManager): PackageManagerCommands {
  const install = pm === "npm" ? "npm ci" : `${pm} install`;
  const test = pm === "npm" ? "npm test" : `${pm} run test`;
  return {
    pm,
    install,
    build: `${pm} run build`,
    setup: `${pm} run setup`,
    test,
    typecheck: `${pm} run typecheck`,
    smoke: `${pm} run smoke`,
  };
}

export function resolveNodeBinary(options?: {
  execPath?: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  exists?: (path: string) => boolean;
}): string {
  const execPath = options?.execPath ?? process.execPath;
  const platform = options?.platform ?? process.platform;
  const env = options?.env ?? process.env;
  const checkExists = options?.exists ?? existsSync;

  const base = platform === "win32" ? win32.basename(execPath) : posix.basename(execPath);
  if (/^node(\.exe)?$/i.test(base)) return execPath;

  const rawPath = env.PATH ?? env.Path ?? "";
  const sep = platform === "win32" ? ";" : ":";
  const binName = platform === "win32" ? "node.exe" : "node";
  const pathJoin = platform === "win32" ? win32.join : posix.join;

  for (const dir of rawPath.split(sep)) {
    const trimmed = dir.trim();
    if (!trimmed) continue;
    const candidate = pathJoin(trimmed, binName);
    if (checkExists(candidate)) return candidate;
  }
  return "node";
}

export function getClientDefinitions(options?: {
  homeDir?: string;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
}): ClientDefinition[] {
  const home = options?.homeDir ?? homedir();
  const platform = options?.platform ?? process.platform;
  const env = options?.env ?? process.env;
  const pathJoin = platform === "win32" ? win32.join : posix.join;

  let claudeDesktopDir: string;
  if (platform === "darwin") {
    claudeDesktopDir = pathJoin(home, "Library", "Application Support", "Claude");
  } else if (platform === "win32") {
    const appData = env.APPDATA?.trim() || pathJoin(home, "AppData", "Roaming");
    claudeDesktopDir = pathJoin(appData, "Claude");
  } else {
    const configHome = env.XDG_CONFIG_HOME?.trim() || pathJoin(home, ".config");
    claudeDesktopDir = pathJoin(configHome, "Claude");
  }

  const antigravityDir = pathJoin(home, ".gemini", "config");
  const cursorDir = pathJoin(home, ".cursor");
  const windsurfDir = pathJoin(home, ".codeium", "windsurf");
  const claudeCodeDir = pathJoin(home, ".claude");

  return [
    { id: "antigravity", label: "Antigravity", kind: "json", configPath: pathJoin(antigravityDir, "mcp_config.json"), detectDir: antigravityDir },
    { id: "claude-desktop", label: "Claude Desktop", kind: "json", configPath: pathJoin(claudeDesktopDir, "claude_desktop_config.json"), detectDir: claudeDesktopDir },
    { id: "cursor", label: "Cursor", kind: "json", configPath: pathJoin(cursorDir, "mcp.json"), detectDir: cursorDir },
    { id: "windsurf", label: "Windsurf", kind: "json", configPath: pathJoin(windsurfDir, "mcp_config.json"), detectDir: windsurfDir },
    { id: "claude-code", label: "Claude Code", kind: "cli", configPath: null, detectDir: claudeCodeDir },
  ];
}

export function detectInstalledClients(
  defs: readonly ClientDefinition[],
  exists: (path: string) => boolean = existsSync,
): ClientDefinition[] {
  return defs.filter((def) => (def.configPath !== null && exists(def.configPath)) || exists(def.detectDir));
}

export function buildServerEntry(options: {
  nodePath: string;
  distEntryPath: string;
  username?: string;
  espn?: boolean;
}): McpServerEntry {
  const env: Record<string, string> = {};
  const trimmedUser = options.username?.trim();
  if (trimmedUser) env.SLEEPER_USERNAME = trimmedUser;
  if (options.espn) env.SLEEPER_MCP_INJURY_SOURCE = "espn";

  const entry: McpServerEntry = {
    command: options.nodePath,
    args: [options.distEntryPath, "--read-only"],
  };
  if (Object.keys(env).length > 0) entry.env = env;
  return entry;
}

function shellQuote(arg: string): string {
  if (/^[A-Za-z0-9_./:=+-]+$/.test(arg)) return arg;
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

export function formatClaudeCodeCommand(options: { serverName: string; entry: McpServerEntry }): string {
  const parts = ["claude", "mcp", "add", shellQuote(options.serverName)];
  if (options.entry.env) {
    for (const [key, value] of Object.entries(options.entry.env)) {
      parts.push("-e", shellQuote(`${key}=${value}`));
    }
  }
  parts.push("--", shellQuote(options.entry.command));
  for (const arg of options.entry.args) parts.push(shellQuote(arg));
  return parts.join(" ");
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function mergeMcpConfig(existingContent: string | null, serverName: string, entry: McpServerEntry): MergeResult {
  if (existingContent === null || existingContent.trim() === "") {
    return { content: `${JSON.stringify({ mcpServers: { [serverName]: entry } }, null, 2)}\n`, replaced: false };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(existingContent);
  } catch (err) {
    throw new Error(`Existing MCP config is not valid JSON: ${(err as Error).message}`);
  }
  if (!isPlainObject(parsed)) throw new Error("Existing MCP config root must be a JSON object.");

  const rawServers = parsed.mcpServers;
  if (rawServers !== undefined && !isPlainObject(rawServers)) {
    throw new Error('Existing MCP config field "mcpServers" must be a JSON object.');
  }

  const servers: Record<string, unknown> = { ...(rawServers ?? {}) };
  const replaced = Object.prototype.hasOwnProperty.call(servers, serverName);
  servers[serverName] = entry;
  return { content: `${JSON.stringify({ ...parsed, mcpServers: servers }, null, 2)}\n`, replaced };
}

export function writeMcpConfigFile(configPath: string, serverName: string, entry: McpServerEntry): WriteConfigResult {
  const dir = dirname(configPath);
  mkdirSync(dir, { recursive: true });

  const existed = existsSync(configPath);
  const existingContent = existed ? readFileSync(configPath, "utf8") : null;
  const { content, replaced } = mergeMcpConfig(existingContent, serverName, entry);

  let backupPath: string | null = null;
  if (existed) {
    backupPath = `${configPath}.bak`;
    copyFileSync(configPath, backupPath);
  }

  const tempPath = join(dir, `.${basename(configPath)}.${process.pid}.${Date.now()}.tmp`);
  try {
    writeFileSync(tempPath, content, "utf8");
    renameSync(tempPath, configPath);
  } catch (err) {
    try {
      if (existsSync(tempPath)) unlinkSync(tempPath);
    } catch {
      // Best-effort cleanup only.
    }
    throw err;
  }
  return { configPath, backupPath, replaced };
}

export async function verifySleeperUsername(
  username: string,
  fetchImpl: typeof fetch = fetch,
): Promise<VerifyUserResult> {
  const trimmed = username.trim();
  if (!trimmed) return { status: "not_found" };

  try {
    const res = await fetchImpl(
      `https://api.sleeper.app/v1/user/${encodeURIComponent(trimmed)}`,
      { signal: AbortSignal.timeout(5000) },
    );
    if (res.status === 404) return { status: "not_found" };
    if (!res.ok) return { status: "error", message: `HTTP ${res.status}` };
    const data = (await res.json()) as { user_id?: string; username?: string; display_name?: string } | null;
    if (!data?.user_id) return { status: "not_found" };
    return {
      status: "found",
      userId: data.user_id,
      username: data.username ?? trimmed,
      displayName: data.display_name ?? data.username ?? trimmed,
    };
  } catch (err) {
    return { status: "error", message: (err as Error).message };
  }
}
