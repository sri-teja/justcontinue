import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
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
