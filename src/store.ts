import { mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, sep } from 'node:path';
import type { Checkpoint, Client } from './types.ts';

const KEEP_DAYS = 14;

export function dataDir(): string {
  return process.env.JUSTCONTINUE_HOME || join(homedir(), '.justcontinue');
}

const workDir = () => join(dataDir(), 'work');
const pauseFile = () => join(dataDir(), 'paused');
const pauseLog = () => join(dataDir(), 'pauses.json');

export function checkpointId(client: Client, sessionId: string): string {
  return `${client}-${sessionId.replace(/[^A-Za-z0-9_-]/g, '')}`;
}

export function save(checkpoint: Checkpoint): void {
  mkdirSync(workDir(), { recursive: true, mode: 0o700 });
  const file = join(workDir(), `${checkpoint.id}.json`);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(checkpoint, null, 2), { mode: 0o600 });
  renameSync(tmp, file);
}

export function find(id: string): Checkpoint | undefined {
  try {
    return JSON.parse(readFileSync(join(workDir(), `${id}.json`), 'utf8'));
  } catch {
    return undefined;
  }
}

/** Newest first. Anything older than two weeks is deleted. */
export function list(now = Date.now()): Checkpoint[] {
  let names: string[];
  try {
    names = readdirSync(workDir()).filter((n) => n.endsWith('.json'));
  } catch {
    return [];
  }
  const found: Checkpoint[] = [];
  for (const name of names) {
    const file = join(workDir(), name);
    try {
      const c = JSON.parse(readFileSync(file, 'utf8')) as Checkpoint;
      if (c.version !== 1) continue;
      if (now - Date.parse(c.updatedAt) > KEEP_DAYS * 86_400_000) rmSync(file, { force: true });
      else found.push(c);
    } catch {
      // Unreadable file: leave it alone and carry on.
    }
  }
  return found.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
}

export function forget(ids?: string[]): number {
  const all = list().filter((c) => !ids || ids.includes(c.id));
  for (const c of all) rmSync(join(workDir(), `${c.id}.json`), { force: true });
  return all.length;
}

const ignoreFile = () => join(dataDir(), 'ignored.json');

export function ignored(): string[] {
  try {
    return JSON.parse(readFileSync(ignoreFile(), 'utf8'));
  } catch {
    return [];
  }
}

function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/** True for an ignored folder and everything inside it. */
export function isIgnored(paths: (string | null | undefined)[], folders = ignored()): boolean {
  if (!folders.length) return false;
  return paths.some((p) => p && folders.some((f) => (real(p) + sep).startsWith(f.endsWith(sep) ? f : f + sep)));
}

export const touchesIgnored = (c: Checkpoint, folders = ignored()) =>
  isIgnored([c.cwd, c.root, c.projectId, ...(c.folders ?? []).flatMap((f) => [f.root, f.id])], folders);

/** Returns how many saved notes were deleted because they belong to the folder. */
export function setIgnored(path: string, on: boolean): number {
  const folder = real(path);
  const rest = ignored().filter((f) => f !== folder);
  mkdirSync(dataDir(), { recursive: true, mode: 0o700 });
  writeFileSync(ignoreFile(), JSON.stringify(on ? [...rest, folder] : rest, null, 2), { mode: 0o600 });
  if (!on) return 0;
  const gone = list().filter((c) => touchesIgnored(c)).map((c) => c.id);
  return gone.length ? forget(gone) : 0;
}

export const isPaused = () => existsSync(pauseFile());

export function setPaused(paused: boolean): void {
  mkdirSync(dataDir(), { recursive: true, mode: 0o700 });
  if (paused) {
    if (!isPaused()) writeFileSync(pauseFile(), String(Date.now()), { mode: 0o600 });
    return;
  }
  if (!isPaused()) return;
  writeFileSync(pauseLog(), JSON.stringify(pausedTimes()), { mode: 0o600 });
  rmSync(pauseFile(), { force: true });
}

/** Session files keep growing while we are paused, so what was said then must be skipped later too. */
export function pausedTimes(now = Date.now()): [number, number][] {
  let times: [number, number][] = [];
  try {
    times = JSON.parse(readFileSync(pauseLog(), 'utf8'));
  } catch {
    // Never paused before.
  }
  try {
    times.push([Number(readFileSync(pauseFile(), 'utf8')) || now, now]);
  } catch {
    // Not paused now.
  }
  return times;
}
