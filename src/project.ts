import { execFileSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, sep } from 'node:path';

import type { Client, Command, Folder } from './types.ts';

export interface Project {
  /** Same for every worktree and subfolder of a repository. Null for places like the home folder. */
  id: string | null;
  name: string;
  root: string;
  branch?: string;
}

function git(cwd: string, args: string[]): string | null {
  try {
    return execFileSync('git', ['--no-optional-locks', ...args], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 2000,
    }).trimEnd();
  } catch {
    return null;
  }
}

function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

export function findProject(cwd: string): Project {
  const here = real(cwd);
  const out = git(here, ['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir']);
  if (out) {
    const [top, common] = out.split('\n') as [string, string];
    const commonDir = real(common);
    const main = basename(commonDir) === '.git' ? dirname(commonDir) : top;
    const branch = git(here, ['symbolic-ref', '--short', '-q', 'HEAD']);
    return { id: commonDir, name: basename(main), root: real(top), ...(branch && { branch }) };
  }
  // The home folder and everything above it hold too much to count as one project.
  const general = (real(homedir()) + sep).startsWith(here.endsWith(sep) ? here : here + sep);
  return { id: general ? null : here, name: basename(here) || here, root: here };
}

const RULE_FILES: Record<Client, string[]> = {
  claude: ['CLAUDE.md', '.claude/CLAUDE.md', 'CLAUDE.local.md'],
  codex: ['AGENTS.md'],
};

/** Instruction files one client reads by itself and the other does not, from each folder up to the home folder. */
export function ruleFiles(client: Client, roots: string[]): string[] {
  const home = real(homedir());
  const found = new Set<string>();
  for (const root of roots) {
    for (let dir = root; dir !== home && dir !== dirname(dir); dir = dirname(dir)) {
      for (const name of RULE_FILES[client]) if (existsSync(join(dir, name))) found.add(join(dir, name));
    }
  }
  return [...found];
}

export function changedFiles(root: string): string[] {
  const out = git(root, ['status', '--porcelain']);
  return out ? out.split('\n').filter(Boolean) : [];
}

/** Nearest folder at or above this path that holds a repository, without starting git. */
function repoRoot(path: string): string | null {
  for (let dir = path; dir !== dirname(dir); dir = dirname(dir)) if (existsSync(join(dir, '.git'))) return dir;
  return null;
}

/** Sessions often work outside the folder they were opened in, so look at where commands ran and files changed. */
export function otherFolders(commands: Command[], files: string[], openedId: string | null, max = 3, minUses = 2): Folder[] {
  const uses = new Map<string, number>();
  const count = (path: string, weight: number) => {
    const p = path.replace(/^(~|\$HOME|\$\{HOME\})(?=\/|$)/, homedir());
    if (isAbsolute(p)) uses.set(p, (uses.get(p) ?? 0) + weight);
  };
  for (const c of commands) {
    const seen = new Set<string>();
    for (const m of c.command.matchAll(/(?:^|[\n;&|(]\s*)(?:cd|git -C)\s+(?:"([^"\n]+)"|'([^'\n]+)'|([^\s;&|)"']+))/g)) seen.add(m[1] ?? m[2] ?? m[3]!);
    for (const p of seen) count(p, 1);
  }
  for (const f of files) count(dirname(f), 2);

  const temp = [real(tmpdir()), '/tmp', '/private/tmp'];
  const roots = new Map<string, number>();
  for (const [path, n] of uses) {
    const root = repoRoot(real(path));
    if (root && !temp.some((t) => root.startsWith(t + '/'))) roots.set(root, (roots.get(root) ?? 0) + n);
  }
  return [...roots]
    .filter(([, n]) => n >= minUses)
    .sort((a, b) => b[1] - a[1])
    .slice(0, max + 1)
    .map(([root]) => findProject(root))
    .filter((p): p is Project & { id: string } => p.id !== null && p.id !== openedId)
    .slice(0, max)
    .map(({ id, name, root }) => ({ id, name, root }));
}
