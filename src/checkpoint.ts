import { statSync } from 'node:fs';
import { relative, isAbsolute, sep } from 'node:path';
import { CLIENT_NAMES, type Checkpoint, type Client, type Origin, type Session, type Status, type Turn } from './types.ts';
import { changedFiles, findProject, otherFolders, ruleFiles } from './project.ts';
import { readSession } from './read.ts';
import { checkpointId, list, touchesIgnored } from './store.ts';
import { clip, oneLine, redact } from './text.ts';

const HOUR = 3_600_000;

interface Input {
  client: Client;
  sessionId: string;
  cwd: string;
  status: Status;
  session: Session;
  transcript?: string;
  origin?: Origin;
  now?: number;
}

/** Long answers from turns that did a lot of work, favouring recent ones. The latest reply is kept separately. */
export function bestReports(turns: Turn[], max = 2): string[] {
  return turns
    .slice(0, -1)
    .map((t, i, all) => ({ i, text: t.reply, score: Math.min(t.reply.length, 2500) * Math.log2(1 + t.work) * 0.5 ** ((all.length - i) / 12) }))
    .filter((t) => t.text.length >= 300 && t.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, max)
    .sort((a, b) => a.i - b.i)
    .map((t) => t.text);
}

export function buildCheckpoint({ client, sessionId, cwd, status, session, transcript, origin, now = Date.now() }: Input): Checkpoint | null {
  if (session.internal || !session.requests.length) return null;
  const opened = findProject(cwd);
  // Opened somewhere else but continuing known work: it belongs to that work's project.
  const project = origin?.root ? findProject(origin.root) : opened;
  const safe = (t: string, max: number) => clip(redact(t), max);
  const reports = bestReports(session.turns);
  const folders = otherFolders(session.commands, session.files, project.id);
  // Commands that don't name a folder ran in the opened one, so ask for a clear share of the latest ones.
  const latest = session.commands.slice(-30);
  const active = latest.length ? otherFolders(latest, [], project.id, 1, Math.max(2, latest.length * 0.4))[0] : undefined;
  if (origin?.root && opened.id && opened.id !== project.id && !folders.some((f) => f.id === opened.id)) {
    folders.push({ id: opened.id, name: opened.name, root: opened.root });
  }
  const first = session.requests[0]!;
  // The first request usually states the goal; the latest ones hold the decisions.
  const requests = [first, ...session.requests.slice(1).slice(-7)];
  return {
    version: 1,
    id: checkpointId(client, sessionId),
    client,
    status: status === 'turn_done' && session.limitReached ? 'limit' : status,
    updatedAt: new Date(now).toISOString(),
    cwd,
    title: oneLine(redact(session.title ?? origin?.title ?? first), 70),
    projectId: project.id,
    projectName: project.name,
    root: project.root,
    ...(project.branch && { branch: project.branch }),
    ...(transcript && { transcript }),
    ...(origin && { origin }),
    requests: requests.map((r) => safe(r, 1500)),
    replies: session.replies.slice(-1).map((r) => safe(r, 3000)),
    ...(reports.length && { reports: reports.map((r) => safe(r, 3000)) }),
    ...(folders.length && { folders }),
    ...(active && folders.some((f) => f.root === active.root) && { activeRoot: active.root }),
    ...(session.summary && { summary: safe(session.summary, 5000) }),
    files: session.files.slice(-20),
    commands: session.commands.slice(-8).map((c) => ({
      command: safe(c.command, 300),
      failed: c.failed,
      ...(c.output && { output: safe(c.output, 400) }),
    })),
    plan: session.plan.map((p) => ({ step: safe(p.step, 200), status: p.status })),
  };
}

/** What to remember about earlier work when a session starts with "continue". */
export function originFrom(c: Checkpoint, openedId: string | null = c.projectId): Origin {
  const all = [...(c.origin?.requests ?? []), ...c.requests];
  return { id: c.id, title: c.title, ...(openedId !== c.projectId && { root: c.root }), requests: [all[0]!, ...all.slice(1).slice(-4)].map((r) => clip(r, 800)) };
}

const CONTINUE = /^(?:(?:please|pls|ok|okay|just|let'?s|can you)[\s,]+)*(?:continue|carry on|keep going|go on|resume|pick up)\b/i;
export const asksToContinue = (text: string) => CONTINUE.test(text.trim());

export function ago(iso: string, now = Date.now()): string {
  const min = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`;
}

/**
 * A turn that was cut off (limit, crash, Esc) never told us it ended, but the session file has everything up to
 * that point. Reads it again when it is newer than what we saved. Nothing is written, as that session may be live.
 */
export function refresh(c: Checkpoint): Checkpoint {
  if (!c.transcript) return c;
  const savedAt = Date.parse(c.updatedAt);
  try {
    if (statSync(c.transcript).mtimeMs <= savedAt) return c;
    const session = readSession(c.client, c.transcript);
    if (!session.lastAt || session.lastAt <= savedAt) return c;
    return (
      buildCheckpoint({
        client: c.client,
        sessionId: c.id.slice(c.client.length + 1),
        cwd: c.cwd,
        status: session.limitReached ? 'limit' : session.ended ? 'turn_done' : 'working',
        session,
        transcript: c.transcript,
        ...(c.origin && { origin: c.origin }),
        now: session.lastAt,
      }) ?? c
    );
  } catch {
    return c;
  }
}

/** Saved work, newest first, with the latest few brought up to date. */
export function currentWork(now = Date.now(), max = 3): Checkpoint[] {
  return list(now)
    .filter((c) => !touchesIgnored(c))
    .map((c, i) => (i < max && now - Date.parse(c.updatedAt) < 48 * HOUR ? refresh(c) : c))
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
}

const STATUS_TEXT: Record<Status, string> = {
  limit: 'stopped by a usage limit',
  error: 'stopped by an error',
  working: 'was in the middle of a turn, or may still be running',
  turn_done: 'last turn finished',
};

/** Same project, one it also worked in, or any project inside a plain parent folder such as ~/code. */
function belongs(c: Checkpoint, projectId: string): boolean {
  const roots = [c.root, ...(c.folders ?? []).map((f) => f.root)];
  return c.projectId === projectId || (c.folders ?? []).some((f) => f.id === projectId) || roots.some((r) => r.startsWith(projectId + sep));
}

/** Work in this project that the other client touched last. */
export function autoLoad(all: Checkpoint[], client: Client, projectId: string | null, now = Date.now()): Checkpoint | undefined {
  if (!projectId) return undefined;
  const newest = all.find((c) => belongs(c, projectId));
  if (!newest || newest.client === client) return undefined;
  return now - Date.parse(newest.updatedAt) < 24 * HOUR ? newest : undefined;
}

export function recent(all: Checkpoint[], client: Client | undefined, now = Date.now(), max = 3): Checkpoint[] {
  return all
    .filter((c) => now - Date.parse(c.updatedAt) < 48 * HOUR)
    .filter((c) => !client || c.client !== client || c.status === 'limit')
    .slice(0, max);
}

function placeNames(c: Checkpoint): string {
  const names = [{ name: c.projectName, root: c.root }, ...(c.folders ?? [])];
  return names.sort((a, b) => Number(b.root === c.activeRoot) - Number(a.root === c.activeRoot)).map((f) => f.name).join(', ');
}

export function renderList(items: Checkpoint[], now = Date.now()): string {
  return items
    .map((c) => `- [${c.id}] "${c.title}" in ${placeNames(c)} (${CLIENT_NAMES[c.client]}, ${ago(c.updatedAt, now)}, ${STATUS_TEXT[c.status]})`)
    .join('\n');
}

/** Other chats about the same project, in case the newest is not the one the user means. */
export function siblings(all: Checkpoint[], chosen: Checkpoint, client: Client, openedId: string | null, now = Date.now()): Checkpoint[] {
  return all
    .filter((c) => c.id !== chosen.id && c.id !== chosen.origin?.id && c.client !== client && (c.projectId === chosen.projectId || (openedId !== null && belongs(c, openedId))))
    .filter((c) => now - Date.parse(c.updatedAt) < 24 * HOUR)
    .slice(0, 3);
}

function shortPath(path: string, root: string): string {
  if (!isAbsolute(path)) return path;
  const r = relative(root, path);
  return r && !r.startsWith('..') ? r : path;
}

/** Details in order of importance; whatever does not fit in the budget is dropped from the end. */
export function renderWork(c: Checkpoint, hereRoot: string, budget = 7500, now = Date.now()): string {
  const from = CLIENT_NAMES[c.client];
  const live = findProject(c.root);
  const dirty = changedFiles(c.root);
  const per = Math.floor(budget / 6);
  const quote = (t: string) => t.replace(/\n/g, '\n  ');

  const active = c.folders?.find((f) => f.root === c.activeRoot);
  const place = `${c.projectName}, folder ${c.root}${live.branch ? `, branch ${live.branch}` : ''}`;
  const head = [
    `Unfinished work from ${from}: "${c.title}"`,
    `Saved ${ago(c.updatedAt, now)}; ${STATUS_TEXT[c.status]}.`,
    ...(active ? [`Latest work was in: ${active.name}, folder ${active.root}`, `The chat was opened in: ${place}`] : [`Project: ${place}`]),
  ];
  if (c.branch && live.branch && c.branch !== live.branch) head.push(`Note: it was on branch ${c.branch} when this was saved.`);
  const inOther = c.folders?.some((f) => f.root === hereRoot);
  if (hereRoot !== c.root && !inOther) head.push(`This session is in a different folder (${hereRoot}). Work in the folder named above, and tell the user to reopen there if you lack access.`);

  const parts: string[] = [];
  // "yes" or "continue" means little alone, so show what came before it too.
  const shown = c.requests.at(-1)!.length < 60 ? Math.min(3, c.requests.length) : 1;
  parts.push(`Latest from the user${shown > 1 ? ' (newest last)' : ''}:\n${c.requests.slice(-shown).map((r) => `- ${quote(clip(r, per / shown))}`).join('\n')}`);
  const reply = c.replies.at(-1);
  if (reply) parts.push(`Last thing ${from} said:\n  ${quote(clip(reply, c.reports ? per * 0.7 : per * 1.5))}`);
  const rules = ruleFiles(c.client, [c.root, ...(c.folders ?? []).map((f) => f.root)]);
  if (rules.length) parts.push(`The user's own instruction files, which ${from} loads by itself. Read them before changing anything:\n${rules.map((r) => `- ${r}`).join('\n')}`);
  if (c.folders?.length) {
    const lines = c.folders.map((f) => {
      const changes = changedFiles(f.root);
      return `- ${f.name}, folder ${f.root}${changes.length ? `, uncommitted: ${changes.slice(0, 8).map((x) => x.trim()).join(', ')}${changes.length > 8 ? ` and ${changes.length - 8} more` : ''}` : ''}`;
    });
    parts.push(`It also worked in these other projects, most used first:\n${lines.join('\n')}`);
  }
  // Newest first, so an older report is the one dropped when space runs out.
  for (const r of [...(c.reports ?? [])].reverse()) parts.push(`Progress report ${from} gave earlier (later steps may have changed this):\n  ${quote(clip(r, per * 1.4))}`);
  if (c.requests.length > shown) parts.push(`First request in that session:\n  ${quote(clip(c.requests[0]!, per / 2))}`);
  if (c.origin) parts.push(`This work came from an earlier session. What the user asked for there:\n${c.origin.requests.map((r) => `- ${quote(clip(r, per / 2))}`).join('\n')}`);
  if (c.plan.length) parts.push(`Plan:\n${c.plan.map((p) => `- [${p.status}] ${p.step}`).join('\n')}`);
  const failed = c.commands.filter((x) => x.failed).slice(-3);
  if (failed.length) parts.push(`Recent commands that failed (may be fixed since):\n${failed.map((x) => `- ${oneLine(x.command, 160)}\n  ${quote(x.output ?? '')}`).join('\n')}`);
  if (dirty.length) parts.push(`Uncommitted changes right now:\n${dirty.slice(0, 20).join('\n')}${dirty.length > 20 ? `\n(${dirty.length - 20} more)` : ''}`);
  if (c.files.length) parts.push(`Files it edited:\n${c.files.map((f) => `- ${shortPath(f, c.root)}`).join('\n')}`);
  const middle = c.requests.slice(1, -shown);
  if (middle.length) parts.push(`Earlier requests, oldest first:\n${middle.map((r) => `- ${oneLine(r, 250)}`).join('\n')}`);
  if (c.summary) parts.push(`Summary of older conversation:\n  ${quote(clip(c.summary, per * 1.5))}`);
  const ran = c.commands.filter((x) => !x.failed).slice(-5);
  if (ran.length) parts.push(`Other recent commands:\n${ran.map((x) => `- ${oneLine(x.command, 160)}`).join('\n')}`);

  const tail = c.transcript ? `Full history, only if something is missing: ${c.transcript}` : '';
  let text = head.join('\n');
  for (const p of parts) {
    if (text.length + p.length + tail.length + 4 > budget) continue;
    text += `\n\n${p}`;
  }
  return tail ? `${text}\n\n${tail}` : text;
}
