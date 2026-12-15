/**
 * Interactive and non-interactive setup CLI for sleeper-mcp.
 * Works with npm, pnpm (`pnpm run setup`), yarn, and bun.
 */
import { spawnSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  buildServerEntry, detectInstalledClients, detectPackageManager, formatClaudeCodeCommand,
  getClientDefinitions, getPackageManagerCommands, resolveNodeBinary, VALID_CLIENTS,
  verifySleeperUsername, writeMcpConfigFile,
  type ClientDefinition, type ClientId, type McpServerEntry, type PackageManager, type WriteConfigResult,
} from "./setup-lib.js";

export interface SetupCliArgs {
  user?: string; clients?: ClientId[]; selectAllClients: boolean; selectNoClients: boolean;
  espn?: boolean; printOnly: boolean; yes: boolean; skipBuild: boolean; skipVerify: boolean;
  serverName: string; nodePath?: string; help: boolean;
}

export interface SetupPromptIO { ask(question: string): Promise<string>; close?(): void; }

export interface RunSetupOptions {
  argv?: string[]; repoRoot?: string; homeDir?: string; platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv; execPath?: string; fetchImpl?: typeof fetch;
  execBuild?: (pm: PackageManager, repoRoot: string) => void;
  prompt?: SetupPromptIO; stdout?: (text: string) => void; stderr?: (text: string) => void; isTTY?: boolean;
}

export interface RunSetupResult {
  packageManager: PackageManager; nodePath: string; distEntryPath: string; serverName: string;
  entry: McpServerEntry; written: WriteConfigResult[]; claudeCodeCommand: string | null; printedOnly: boolean;
}

const HELP = `sleeper-mcp setup — build and configure sleeper-mcp for your MCP client

Usage:
  npm run setup [-- options]    | pnpm run setup [-- options]
  yarn run setup [-- options]   | bun run setup [-- options]

Options:
  --user <name>          Your Sleeper username (sets SLEEPER_USERNAME)
  --client <list>        antigravity, claude-desktop, claude-code, cursor, windsurf, all, none
  --espn / --no-espn     Enable or disable optional read-only ESPN injury context
  --print                Dry-run: print config without writing any files
  -y, --yes              Non-interactive mode using flags and safe defaults
  --skip-build           Skip running the package manager build step
  --skip-verify          Skip live Sleeper username verification
  --server-name <name>   MCP server key name (default: sleeper)
  --node <path>          Override the Node.js binary path written to config
  -h, --help             Show this help
`;

function parseClientValues(raw: string, state: SetupCliArgs): void {
  const tokens = raw.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (tokens.length === 0) throw new Error("Missing value for --client");
  for (const token of tokens) {
    if (token === "all") { state.selectAllClients = true; state.selectNoClients = false; continue; }
    if (token === "none") { state.selectNoClients = true; state.selectAllClients = false; state.clients = []; continue; }
    if (!(VALID_CLIENTS as readonly string[]).includes(token)) {
      throw new Error(`Unknown client "${token}". Valid values: ${VALID_CLIENTS.join(", ")}, all, none`);
    }
    state.selectNoClients = false;
    state.clients ??= [];
    const id = token as ClientId;
    if (!state.clients.includes(id)) state.clients.push(id);
  }
}

function requireVal(value: string | undefined, flag: string): string {
  const trimmed = value?.trim();
  if (!trimmed) throw new Error(`Missing value for ${flag}`);
  return trimmed;
}

export function parseSetupArgs(argv: string[]): SetupCliArgs {
  const args: SetupCliArgs = {
    selectAllClients: false, selectNoClients: false, printOnly: false, yes: false,
    skipBuild: false, skipVerify: false, serverName: "sleeper", help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === undefined || arg === "--") continue;
    switch (arg) {
      case "--user": args.user = requireVal(argv[++i], "--user"); break;
      case "--client": parseClientValues(requireVal(argv[++i], "--client"), args); break;
      case "--espn": args.espn = true; break;
      case "--no-espn": args.espn = false; break;
      case "--print": args.printOnly = true; break;
      case "-y": case "--yes": args.yes = true; break;
      case "--skip-build": args.skipBuild = true; break;
      case "--skip-verify": args.skipVerify = true; break;
      case "--server-name": args.serverName = requireVal(argv[++i], "--server-name"); break;
      case "--node": args.nodePath = requireVal(argv[++i], "--node"); break;
      case "-h": case "--help": args.help = true; break;
      default:
        if (arg.startsWith("--user=")) args.user = requireVal(arg.slice(7), "--user");
        else if (arg.startsWith("--client=")) parseClientValues(arg.slice(9), args);
        else if (arg.startsWith("--server-name=")) args.serverName = requireVal(arg.slice(14), "--server-name");
        else if (arg.startsWith("--node=")) args.nodePath = requireVal(arg.slice(7), "--node");
        else throw new Error(`Unknown option: ${arg}\n\n${HELP}`);
    }
  }
  return args;
}

export function runPackageBuild(pm: PackageManager, repoRoot: string, platform: NodeJS.Platform = process.platform): void {
  const res = spawnSync(pm, ["run", "build"], { cwd: repoRoot, stdio: "inherit", shell: platform === "win32" });
  if (res.error) throw new Error(`Failed to run "${pm} run build": ${res.error.message}`);
  if (res.status !== 0) throw new Error(`"${pm} run build" exited with status ${res.status ?? 1}`);
}

function parseYesNo(answer: string, defaultValue: boolean): boolean {
  const s = answer.trim().toLowerCase();
  return s ? s === "y" || s === "yes" : defaultValue;
}

async function selectClientsInteractive(
  allDefs: ClientDefinition[],
  detected: ClientDefinition[],
  promptIO: SetupPromptIO,
  stdout: (text: string) => void,
): Promise<ClientDefinition[]> {
  stdout("\nAvailable MCP clients:\n");
  allDefs.forEach((def, idx) => {
    const tag = detected.some((d) => d.id === def.id) ? " [detected]" : "";
    stdout(`  ${idx + 1}. ${def.label} (${def.id})${tag} — ${def.configPath ?? "CLI command"}\n`);
  });
  const hint = detected.length > 0 ? detected.map((d) => d.id).join(", ") : "none";
  const trimmed = (await promptIO.ask(`Select clients (name/number, comma-separated, "all", or "none") [${hint}]: `)).trim();
  if (!trimmed) return detected;
  if (trimmed.toLowerCase() === "all") return allDefs;
  if (trimmed.toLowerCase() === "none") return [];

  const picked: ClientDefinition[] = [];
  for (const token of trimmed.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean)) {
    const num = Number(token);
    const match = Number.isInteger(num) && num >= 1 && num <= allDefs.length
      ? allDefs[num - 1]
      : allDefs.find((d) => d.id === token);
    if (!match) throw new Error(`Unknown client selection "${token}".`);
    if (!picked.some((d) => d.id === match.id)) picked.push(match);
  }
  return picked;
}

export async function runSetup(options: RunSetupOptions = {}): Promise<RunSetupResult | null> {
  const argv = options.argv ?? process.argv.slice(2);
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const repoRoot = resolve(options.repoRoot ?? resolve(dirname(fileURLToPath(import.meta.url)), ".."));
  const home = options.homeDir ?? homedir();
  const stdout = options.stdout ?? ((t: string) => process.stdout.write(t));
  const stderr = options.stderr ?? ((t: string) => process.stderr.write(t));
  const isTTY = options.isTTY ?? Boolean(process.stdin.isTTY && process.stdout.isTTY);

  const args = parseSetupArgs(argv);
  if (args.help) { stdout(HELP); return null; }

  const pm = detectPackageManager({ userAgent: env.npm_config_user_agent, repoRoot });
  const pmCommands = getPackageManagerCommands(pm);
  const distEntryPath = join(repoRoot, "dist", "index.js");
  const nodePath = args.nodePath ?? resolveNodeBinary({ execPath: options.execPath, env, platform });
  const interactive = !args.yes && isTTY;
  const promptIO = interactive
    ? (options.prompt ?? (() => { const rl = createInterface({ input: process.stdin, output: process.stdout }); return { ask: (q: string) => rl.question(q), close: () => rl.close() }; })())
    : undefined;

  try {
    stdout(`sleeper-mcp setup (${pm})\n`);
    if (!args.skipBuild && !args.printOnly) {
      stdout(`Building server with \`${pmCommands.build}\`...\n`);
      (options.execBuild ?? ((m, cwd) => runPackageBuild(m, cwd, platform)))(pm, repoRoot);
    } else if (args.printOnly && !existsSync(distEntryPath)) {
      stdout(`Note: ${distEntryPath} does not exist yet. Run \`${pmCommands.build}\` before starting the server.\n`);
    }

    let username = args.user;
    if (username === undefined && interactive && promptIO) {
      username = (await promptIO.ask("Sleeper username (optional, Enter to skip): ")).trim() || undefined;
    }
    if (username && !args.skipVerify) {
      const check = await verifySleeperUsername(username, options.fetchImpl);
      if (check.status === "found") stdout(`Verified Sleeper user: ${check.username} (${check.displayName})\n`);
      else if (check.status === "not_found") stderr(`Warning: Sleeper user "${username}" was not found. Continuing anyway.\n`);
      else stderr(`Warning: Could not verify Sleeper user "${username}" (${check.message}). Continuing anyway.\n`);
    }

    let espn = args.espn;
    if (espn === undefined) {
      espn = interactive && promptIO ? parseYesNo(await promptIO.ask("Enable optional read-only ESPN injury context? [y/N]: "), false) : false;
    }

    const entry = buildServerEntry({ nodePath, distEntryPath, username, espn });
    const allDefs = getClientDefinitions({ homeDir: home, platform, env });
    const detected = detectInstalledClients(allDefs);
    const selectedDefs = args.selectNoClients ? []
      : args.selectAllClients ? allDefs
      : args.clients && args.clients.length > 0 ? allDefs.filter((d) => args.clients!.includes(d.id))
      : interactive && promptIO ? await selectClientsInteractive(allDefs, detected, promptIO, stdout)
      : detected;

    const jsonTargets = selectedDefs.filter((d) => d.kind === "json" && d.configPath !== null);
    const claudeCodeCommand = selectedDefs.some((d) => d.id === "claude-code")
      ? formatClaudeCodeCommand({ serverName: args.serverName, entry })
      : null;
    const snippet = JSON.stringify({ mcpServers: { [args.serverName]: entry } }, null, 2);

    if (args.printOnly || jsonTargets.length === 0) {
      stdout(`\nMCP server configuration (--read-only):\n${snippet}\n`);
      if (jsonTargets.length > 0) {
        stdout("\nTarget config file(s) (dry run, not modified):\n");
        for (const t of jsonTargets) stdout(`  - ${t.label}: ${t.configPath}\n`);
      }
      if (claudeCodeCommand) stdout(`\nClaude Code command:\n  ${claudeCodeCommand}\n`);
      return { packageManager: pm, nodePath, distEntryPath, serverName: args.serverName, entry, written: [], claudeCodeCommand, printedOnly: true };
    }

    if (interactive && promptIO) {
      stdout("\nWill update:\n");
      for (const t of jsonTargets) stdout(`  - ${t.label}: ${t.configPath}\n`);
      if (!parseYesNo(await promptIO.ask("Write these config file(s)? [Y/n]: "), true)) {
        stdout(`\nNo files written. Paste this snippet manually:\n${snippet}\n`);
        if (claudeCodeCommand) stdout(`\nClaude Code command:\n  ${claudeCodeCommand}\n`);
        return { packageManager: pm, nodePath, distEntryPath, serverName: args.serverName, entry, written: [], claudeCodeCommand, printedOnly: true };
      }
    }

    const written: WriteConfigResult[] = [];
    for (const target of jsonTargets) {
      const res = writeMcpConfigFile(target.configPath!, args.serverName, entry);
      written.push(res);
      stdout(`${res.replaced ? "Updated" : "Added"} ${target.label}: ${res.configPath}${res.backupPath ? ` (backup: ${res.backupPath})` : ""}\n`);
    }
    if (claudeCodeCommand) stdout(`\nRun this to register with Claude Code:\n  ${claudeCodeCommand}\n`);
    stdout("\nDone! Restart or reload your MCP client to load sleeper-mcp.\n");
    stdout("Safety: configured with --read-only (no login required). See README.md for optional account tools.\n");
    return { packageManager: pm, nodePath, distEntryPath, serverName: args.serverName, entry, written, claudeCodeCommand, printedOnly: false };
  } finally {
    promptIO?.close?.();
  }
}

export function isMainModule(metaUrl: string, argv1: string | undefined): boolean {
  if (!argv1) return false;
  try { return realpathSync(fileURLToPath(metaUrl)) === realpathSync(resolve(argv1)); }
  catch { return metaUrl === pathToFileURL(resolve(argv1)).href; }
}

if (isMainModule(import.meta.url, process.argv[1])) {
  runSetup().catch((err) => { console.error(`[sleeper-mcp setup] ${(err as Error).message}`); process.exit(1); });
}
