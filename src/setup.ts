import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CLIENT_NAMES, type Client } from './types.ts';
import { dataDir } from './store.ts';

const EVENTS: Record<Client, string[]> = {
  claude: ['SessionStart', 'UserPromptSubmit', 'Stop', 'StopFailure'],
  codex: ['SessionStart', 'UserPromptSubmit', 'Stop'],
};
const OURS = /cli\.js" hook (claude|codex)$/;

const APP_CLIS: Record<Client, string[]> = {
  claude: [join(homedir(), '.local/bin/claude')],
  codex: ['/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex', '/Applications/Codex.app/Contents/Resources/codex'],
};

export interface Target {
  client: Client;
  settings: string;
  cli?: string;
}

export function appCli(): string {
  return join(dataDir(), 'app', 'cli.js');
}

function onPath(name: string): string | undefined {
  return (process.env.PATH ?? '').split(delimiter).filter(Boolean).map((d) => join(d, name)).find((p) => existsSync(p));
}

export function findClients(): Target[] {
  const dirs: Record<Client, [string, string]> = {
    claude: [process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'settings.json'],
    codex: [process.env.CODEX_HOME || join(homedir(), '.codex'), 'hooks.json'],
  };
  return (Object.keys(dirs) as Client[])
    .filter((c) => existsSync(dirs[c][0]))
    .map((client) => {
      const cli = onPath(client) ?? APP_CLIS[client].find((p) => existsSync(p));
      return { client, settings: join(...dirs[client]), ...(cli && { cli }) };
    });
}

type Settings = Record<string, any>;

/** Removes only the hooks this tool added. */
export function withoutHooks(settings: Settings): Settings {
  const out = structuredClone(settings);
  if (!out.hooks) return out;
  for (const [event, groups] of Object.entries(out.hooks)) {
    if (!Array.isArray(groups)) continue;
    const kept = groups
      .map((g: any) => {
        if (!Array.isArray(g?.hooks) || !g.hooks.some((h: any) => OURS.test(h?.command ?? ''))) return g;
        const hooks = g.hooks.filter((h: any) => !OURS.test(h?.command ?? ''));
        return hooks.length ? { ...g, hooks } : null;
      })
      .filter(Boolean);
    if (kept.length) out.hooks[event] = kept;
    else delete out.hooks[event];
  }
  if (!Object.keys(out.hooks).length) delete out.hooks;
  return out;
}

export function withHooks(settings: Settings, client: Client, cli = appCli(), node = process.execPath): Settings {
  const out = withoutHooks(settings);
  out.hooks ??= {};
  for (const event of EVENTS[client]) {
    const hook = { type: 'command', command: `"${node}" "${cli}" hook ${client}`, timeout: 15 };
    (out.hooks[event] ??= []).push({ hooks: [hook] });
  }
  return out;
}

function readSettings(path: string): Settings {
  if (!existsSync(path)) return {};
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    throw new Error(`${path} is not valid JSON, so nothing was changed there. Fix it and run this again.`);
  }
}

function writeSettings(path: string, settings: Settings): void {
  const existed = existsSync(path);
  const file = existed ? realpathSync(path) : path;
  // Installing again must not replace the original backup.
  if (existed && !existsSync(`${file}.before-justcontinue`)) copyFileSync(file, `${file}.before-justcontinue`);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(settings, null, 2) + '\n', { mode: existed ? statSync(file).mode : 0o600 });
  renameSync(tmp, file);
}

function mcp(target: Target, action: 'add' | 'remove'): string | null {
  const scope = target.client === 'claude' ? ['-s', 'user'] : [];
  const args =
    action === 'add'
      ? ['mcp', 'add', ...scope, 'justcontinue', '--', process.execPath, appCli(), 'mcp', target.client]
      : ['mcp', 'remove', ...scope, 'justcontinue'];
  if (!target.cli) return `${CLIENT_NAMES[target.client]} command not found, so the MCP server was not changed.`;
  try {
    execFileSync(target.cli, args, { stdio: 'pipe', timeout: 30_000 });
    return null;
  } catch (e: any) {
    return `${CLIENT_NAMES[target.client]} could not ${action} the MCP server: ${String(e.stderr || e.message).trim()}`;
  }
}

export function describe(targets: Target[]): string {
  const lines = [`Copy this tool to ${dirname(appCli())}`];
  for (const t of targets) {
    lines.push(`${CLIENT_NAMES[t.client]}: add ${EVENTS[t.client].length} hooks to ${t.settings} (backup kept next to it)`);
    lines.push(`${CLIENT_NAMES[t.client]}: ${t.cli ? 'add the local "justcontinue" MCP server' : 'command not found, so "continue" will only work inside the same project'}`);
  }
  return lines.map((l) => `  - ${l}`).join('\n');
}

export function install(targets: Target[]): string[] {
  const here = dirname(fileURLToPath(import.meta.url));
  if (!existsSync(join(here, 'cli.js'))) throw new Error('Run "npm run build" first, then use dist/bin.cjs.');
  // Read everything first, so a broken file stops us before any change.
  const next = targets.map((t) => ({ t, settings: withHooks(readSettings(t.settings), t.client) }));
  const app = dirname(appCli());
  if (here !== app) {
    mkdirSync(dataDir(), { recursive: true, mode: 0o700 });
    rmSync(app, { recursive: true, force: true });
    cpSync(here, app, { recursive: true });
    writeFileSync(join(app, 'package.json'), '{"type":"module"}\n');
  }
  const problems: string[] = [];
  for (const { t, settings } of next) {
    writeSettings(t.settings, settings);
    mcp(t, 'remove');
    const problem = mcp(t, 'add');
    if (problem) problems.push(problem);
  }
  return problems;
}

/** Keeps saved work; the caller tells the user where it is. */
export function uninstall(targets: Target[]): string[] {
  const next = targets.map((t) => ({ t, before: readSettings(t.settings) }));
  const problems: string[] = [];
  for (const { t, before } of next) {
    const after = withoutHooks(before);
    if (JSON.stringify(after) !== JSON.stringify(before)) writeSettings(t.settings, after);
    const problem = mcp(t, 'remove');
    if (problem) problems.push(problem);
  }
  rmSync(dirname(appCli()), { recursive: true, force: true });
  return problems;
}
