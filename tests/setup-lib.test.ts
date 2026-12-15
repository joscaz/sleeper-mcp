import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildServerEntry,
  detectInstalledClients,
  detectPackageManager,
  formatClaudeCodeCommand,
  getClientDefinitions,
  getPackageManagerCommands,
  mergeMcpConfig,
  resolveNodeBinary,
  verifySleeperUsername,
  writeMcpConfigFile,
} from "../scripts/setup-lib.js";

const tempDirs: string[] = [];

function makeTempDir(prefix = "sleeper-setup-lib-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe("detectPackageManager", () => {
  it("matches pnpm, yarn, and bun before npm/? in user-agent", () => {
    expect(detectPackageManager({ userAgent: "pnpm/10.0.0 npm/? node/v22.0.0 darwin arm64" })).toBe("pnpm");
    expect(detectPackageManager({ userAgent: "yarn/4.5.0 npm/? node/v22.0.0 darwin arm64" })).toBe("yarn");
    expect(detectPackageManager({ userAgent: "bun/1.2.0 node/v22.0.0 darwin arm64" })).toBe("bun");
    expect(detectPackageManager({ userAgent: "npm/10.9.0 node/v22.0.0 darwin arm64" })).toBe("npm");
  });

  it("falls back to lockfile detection when userAgent is explicitly empty", () => {
    for (const [lockfile, expected] of [
      ["pnpm-lock.yaml", "pnpm"],
      ["yarn.lock", "yarn"],
      ["bun.lock", "bun"],
    ] as const) {
      const dir = makeTempDir();
      writeFileSync(join(dir, lockfile), "", "utf8");
      expect(detectPackageManager({ userAgent: "", repoRoot: dir })).toBe(expected);
    }
    expect(detectPackageManager({ userAgent: "", repoRoot: makeTempDir() })).toBe("npm");
  });

  it("uses explicit `run` scripts to avoid pnpm setup and bun test collisions", () => {
    expect(getPackageManagerCommands("pnpm").setup).toBe("pnpm run setup");
    expect(getPackageManagerCommands("bun").test).toBe("bun run test");
    expect(getPackageManagerCommands("yarn").build).toBe("yarn run build");
    expect(getPackageManagerCommands("npm").install).toBe("npm ci");
  });
});

describe("resolveNodeBinary", () => {
  it("preserves exact nvm/custom node paths across platforms", () => {
    const nvmNode = "/Users/dev/.nvm/versions/node/v24.15.0/bin/node";
    expect(resolveNodeBinary({ execPath: nvmNode, platform: "darwin" })).toBe(nvmNode);
    expect(resolveNodeBinary({ execPath: "C:\\Program Files\\nodejs\\node.exe", platform: "win32" }))
      .toBe("C:\\Program Files\\nodejs\\node.exe");
  });

  it("resolves node from PATH when invoked under bun, or falls back to bare node", () => {
    const binDir = makeTempDir();
    const fakeNode = join(binDir, "node");
    writeFileSync(fakeNode, "", "utf8");
    expect(resolveNodeBinary({ execPath: "/Users/dev/.bun/bin/bun", platform: "darwin", env: { PATH: `/nope:${binDir}` } }))
      .toBe(fakeNode);
    expect(resolveNodeBinary({ execPath: "/Users/dev/.bun/bin/bun", platform: "linux", env: { PATH: "/nope" }, exists: () => false }))
      .toBe("node");
  });
});

describe("client definitions, entries, and Claude Code formatting", () => {
  it("resolves OS-specific paths and detects installed clients", () => {
    const mac = getClientDefinitions({ homeDir: "/Users/alice", platform: "darwin", env: {} });
    expect(mac.find((c) => c.id === "claude-desktop")?.configPath)
      .toBe("/Users/alice/Library/Application Support/Claude/claude_desktop_config.json");
    expect(mac.find((c) => c.id === "antigravity")?.configPath)
      .toBe("/Users/alice/.gemini/config/mcp_config.json");

    const linux = getClientDefinitions({ homeDir: "/home/alice", platform: "linux", env: { XDG_CONFIG_HOME: "/xdg" } });
    expect(linux.find((c) => c.id === "claude-desktop")?.configPath).toBe("/xdg/Claude/claude_desktop_config.json");

    const win = getClientDefinitions({ homeDir: "C:\\Users\\alice", platform: "win32", env: { APPDATA: "C:\\Users\\alice\\AppData\\Roaming" } });
    expect(win.find((c) => c.id === "claude-desktop")?.configPath)
      .toBe("C:\\Users\\alice\\AppData\\Roaming\\Claude\\claude_desktop_config.json");

    const homeDir = makeTempDir("home-");
    mkdirSync(join(homeDir, ".cursor"), { recursive: true });
    expect(detectInstalledClients(getClientDefinitions({ homeDir, platform: "darwin", env: {} })).map((d) => d.id))
      .toEqual(["cursor"]);
  });

  it("always enables --read-only and quotes Claude Code commands safely", () => {
    expect(buildServerEntry({ nodePath: "/usr/bin/node", distEntryPath: "/repo/dist/index.js" }))
      .toEqual({ command: "/usr/bin/node", args: ["/repo/dist/index.js", "--read-only"] });

    const entry = buildServerEntry({
      nodePath: "/Users/me/My Node/node",
      distEntryPath: "/repo/dist/index.js",
      username: "joscaz",
      espn: true,
    });
    expect(entry.env).toEqual({ SLEEPER_USERNAME: "joscaz", SLEEPER_MCP_INJURY_SOURCE: "espn" });
    expect(formatClaudeCodeCommand({ serverName: "sleeper", entry })).toBe(
      "claude mcp add sleeper -e SLEEPER_USERNAME=joscaz -e SLEEPER_MCP_INJURY_SOURCE=espn -- '/Users/me/My Node/node' /repo/dist/index.js --read-only",
    );
  });
});

describe("mergeMcpConfig, writeMcpConfigFile, and verifySleeperUsername", () => {
  const entry = buildServerEntry({ nodePath: "/usr/bin/node", distEntryPath: "/repo/dist/index.js", username: "alice" });

  it("merges without clobbering existing keys and rejects invalid JSON", () => {
    const merged = mergeMcpConfig(JSON.stringify({ theme: "dark", mcpServers: { other: { command: "x" } } }), "sleeper", entry);
    expect(merged.replaced).toBe(false);
    expect(JSON.parse(merged.content)).toEqual({ theme: "dark", mcpServers: { other: { command: "x" }, sleeper: entry } });
    expect(() => mergeMcpConfig("{ broken", "sleeper", entry)).toThrow(/not valid JSON/);
    expect(() => mergeMcpConfig('{"mcpServers": []}', "sleeper", entry)).toThrow(/"mcpServers" must be a JSON object/);
  });

  it("writes atomically and creates a .bak backup on overwrite", () => {
    const configPath = join(makeTempDir(), ".gemini", "config", "mcp_config.json");
    expect(writeMcpConfigFile(configPath, "sleeper", entry).backupPath).toBeNull();
    expect(existsSync(configPath)).toBe(true);

    const updated = buildServerEntry({ nodePath: "/usr/bin/node", distEntryPath: "/repo/dist/index.js", username: "bob" });
    const second = writeMcpConfigFile(configPath, "sleeper", updated);
    expect(second.replaced).toBe(true);
    expect(JSON.parse(readFileSync(second.backupPath!, "utf8")).mcpServers.sleeper.env.SLEEPER_USERNAME).toBe("alice");
    expect(JSON.parse(readFileSync(configPath, "utf8")).mcpServers.sleeper.env.SLEEPER_USERNAME).toBe("bob");
  });

  it("verifies usernames offline with injected fetch", async () => {
    const ok = (async () => new Response(JSON.stringify({ user_id: "123", username: "joscaz", display_name: "Jose" }), { status: 200 })) as typeof fetch;
    expect(await verifySleeperUsername("joscaz", ok)).toEqual({ status: "found", userId: "123", username: "joscaz", displayName: "Jose" });
    expect(await verifySleeperUsername("nobody", (async () => new Response("null", { status: 200 })) as typeof fetch)).toEqual({ status: "not_found" });
    expect(await verifySleeperUsername("joscaz", (async () => { throw new Error("offline"); }) as typeof fetch)).toEqual({ status: "error", message: "offline" });
  });
});
