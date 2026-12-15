import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseSetupArgs, runSetup } from "../scripts/setup.js";
import type { PackageManager } from "../scripts/setup-lib.js";

const tempDirs: string[] = [];

function makeTempDir(prefix = "sleeper-setup-cli-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe("parseSetupArgs", () => {
  it("parses flags, repeatable/comma-separated clients, and overrides", () => {
    expect(parseSetupArgs([
      "--", "--user", "joscaz", "--client", "antigravity,cursor", "--client=claude-code",
      "--espn", "--print", "-y", "--skip-build", "--skip-verify", "--server-name=my-sleeper", "--node=/usr/local/bin/node",
    ])).toEqual({
      user: "joscaz", clients: ["antigravity", "cursor", "claude-code"],
      selectAllClients: false, selectNoClients: false, espn: true, printOnly: true,
      yes: true, skipBuild: true, skipVerify: true, serverName: "my-sleeper",
      nodePath: "/usr/local/bin/node", help: false,
    });
  });

  it("handles --client all/none, --no-espn, --help, and rejects invalid input", () => {
    expect(parseSetupArgs(["--client", "all"]).selectAllClients).toBe(true);
    expect(parseSetupArgs(["--client=none"]).selectNoClients).toBe(true);
    expect(parseSetupArgs(["--no-espn"]).espn).toBe(false);
    expect(parseSetupArgs(["-h"]).help).toBe(true);
    expect(() => parseSetupArgs(["--bogus"])).toThrow(/Unknown option/);
    expect(() => parseSetupArgs(["--user"])).toThrow(/Missing value for --user/);
    expect(() => parseSetupArgs(["--client", "unknown"])).toThrow(/Unknown client/);
  });
});

describe("runSetup CLI (offline)", () => {
  it("prints help and exits cleanly without touching files", async () => {
    const out: string[] = [];
    expect(await runSetup({ argv: ["--help"], stdout: (s) => out.push(s), stderr: () => {} })).toBeNull();
    expect(out.join("")).toContain("pnpm run setup");
  });

  it("supports --print dry-run without running build or writing files", async () => {
    const repoRoot = makeTempDir("repo-");
    const homeDir = makeTempDir("home-");
    mkdirSync(join(homeDir, ".gemini", "config"), { recursive: true });
    const out: string[] = [];
    let built = false;

    const result = await runSetup({
      argv: ["--yes", "--print", "--skip-verify", "--user", "joscaz", "--client", "antigravity,claude-code"],
      repoRoot,
      homeDir,
      platform: "darwin",
      env: { npm_config_user_agent: "pnpm/10.0.0 npm/? node/v22.0.0" },
      execPath: "/Users/dev/.nvm/versions/node/v24.15.0/bin/node",
      execBuild: () => { built = true; },
      stdout: (s) => out.push(s),
      stderr: () => {},
      isTTY: false,
    });

    expect(built).toBe(false);
    expect(result!.packageManager).toBe("pnpm");
    expect(result!.printedOnly).toBe(true);
    expect(result!.written).toEqual([]);
    expect(result!.claudeCodeCommand).toContain("claude mcp add sleeper");
    expect(existsSync(join(homeDir, ".gemini", "config", "mcp_config.json"))).toBe(false);
    expect(out.join("")).toContain("pnpm run build");
  });

  it("builds with the detected package manager and writes client config in --yes mode", async () => {
    const repoRoot = makeTempDir("repo-");
    const homeDir = makeTempDir("home-");
    mkdirSync(join(homeDir, ".gemini", "config"), { recursive: true });
    const builtWith: PackageManager[] = [];
    const out: string[] = [];

    const result = await runSetup({
      argv: ["--yes", "--user", "joscaz", "--espn", "--client", "antigravity"],
      repoRoot,
      homeDir,
      platform: "darwin",
      env: { npm_config_user_agent: "bun/1.2.0 node/v22.0.0", PATH: "" },
      execPath: "/Users/dev/.nvm/versions/node/v24.15.0/bin/node",
      fetchImpl: (async () => new Response(JSON.stringify({ user_id: "42", username: "joscaz", display_name: "Jose" }), { status: 200 })) as typeof fetch,
      execBuild: (pm) => { builtWith.push(pm); },
      stdout: (s) => out.push(s),
      stderr: () => {},
      isTTY: false,
    });

    expect(builtWith).toEqual(["bun"]);
    expect(result!.written).toHaveLength(1);
    const saved = JSON.parse(readFileSync(join(homeDir, ".gemini", "config", "mcp_config.json"), "utf8"));
    expect(saved.mcpServers.sleeper).toEqual({
      command: "/Users/dev/.nvm/versions/node/v24.15.0/bin/node",
      args: [join(repoRoot, "dist", "index.js"), "--read-only"],
      env: { SLEEPER_USERNAME: "joscaz", SLEEPER_MCP_INJURY_SOURCE: "espn" },
    });
    expect(out.join("")).toContain("Verified Sleeper user: joscaz (Jose)");
  });

  it("respects interactive cancellation without writing files", async () => {
    const repoRoot = makeTempDir("repo-");
    const homeDir = makeTempDir("home-");
    mkdirSync(join(homeDir, ".cursor"), { recursive: true });
    const answers = ["joscaz", "n", "", "n"];
    let idx = 0;

    const result = await runSetup({
      argv: ["--skip-build", "--skip-verify"],
      repoRoot,
      homeDir,
      platform: "darwin",
      env: {},
      execPath: "/usr/local/bin/node",
      prompt: { ask: async () => answers[idx++] ?? "" },
      stdout: () => {},
      stderr: () => {},
      isTTY: true,
    });

    expect(result!.printedOnly).toBe(true);
    expect(result!.written).toEqual([]);
    expect(existsSync(join(homeDir, ".cursor", "mcp.json"))).toBe(false);
  });
});
