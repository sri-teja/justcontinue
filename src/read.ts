import { closeSync, fstatSync, openSync, readFileSync, readSync } from 'node:fs';
import type { Client, Command, PlanStep, Session } from './types.ts';
import { pausedTimes } from './store.ts';
import { clipStart } from './text.ts';

type Obj = Record<string, any>;

const MB = 1024 * 1024;

/** Long sessions reach hundreds of MB. The start holds the goal and the end holds the current state. */
export function readEnds(path: string, head = 2 * MB, tail = 30 * MB): string {
  const fd = openSync(path, 'r');
  try {
    const { size } = fstatSync(fd);
    if (size <= head + tail) return readFileSync(fd, 'utf8');
    const part = (start: number, length: number) => {
      const buf = Buffer.alloc(length);
      return buf.toString('utf8', 0, readSync(fd, buf, 0, length, start));
    };
    return `${part(0, head)}\n${part(size - tail, tail)}`;
  } finally {
    closeSync(fd);
  }
}

function* rows(path: string): Generator<Obj> {
  const paused = pausedTimes();
  for (const line of readEnds(path).split('\n')) {
    if (!line) continue;
    try {
      const row = JSON.parse(line);
      if (!row || typeof row !== 'object') continue;
      const at = paused.length ? Date.parse(row.timestamp) : NaN;
      if (paused.some(([from, to]) => at >= from && at <= to)) continue;
      yield row;
    } catch {
      // The client may still be writing the last line.
    }
  }
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((b) => (b && typeof b.text === 'string' ? b.text : '')).filter(Boolean).join('\n');
}

/** Removes wrappers the client adds, returning '' when the user typed nothing themselves. */
export function userText(raw: string): string {
  let t = raw.replace(/<(system-reminder|local-command-caveat|artifact-view-context)\b[^>]*>[\s\S]*?<\/\1\b[^>]*>/g, '');
  const ide = t.match(/## My request for Codex:?\s*([\s\S]*)$/);
  if (ide) t = ide[1]!;
  t = t.replace(/<\/?pasted_content\b[^>]*>/g, '').trim();
  if (/^<(task-notification|scheduled-task|ci-monitor-event|command-name|command-message|local-command-stdout|bash-input|bash-stdout|environment_context|user_instructions|artifact-content)/.test(t)) return '';
  if (t.startsWith('[Request interrupted')) return '';
  return t;
}

function pushNew(list: string[], text: string): void {
  if (text && list.at(-1) !== text) list.push(text);
}

function newTurn(s: Session): void {
  if (!s.turns.length || s.turns.at(-1)!.reply || s.turns.at(-1)!.work) s.turns.push({ reply: '', work: 0 });
}

function reply(s: Session, text: string): void {
  pushNew(s.replies, text);
  if (text && !s.turns.length) newTurn(s);
  if (text) s.turns.at(-1)!.reply = text;
}

function worked(s: Session): void {
  if (!s.turns.length) newTurn(s);
  s.turns.at(-1)!.work++;
}

/** Most recently touched file last. */
function touch(files: string[], path: unknown): void {
  if (typeof path !== 'string' || !path) return;
  const i = files.indexOf(path);
  if (i >= 0) files.splice(i, 1);
  files.push(path);
}

/** The first line load_work prints, which tells us what this session picked up. */
function noteLoaded(s: Session, text: string): void {
  const id = text.match(/^Work id: ([A-Za-z0-9_-]+)$/m)?.[1];
  if (id) s.loadedId = id;
}

function planFrom(items: unknown): PlanStep[] | null {
  if (!Array.isArray(items) || !items.length) return null;
  const steps = items
    .map((i) => ({ step: String(i?.step ?? i?.content ?? ''), status: String(i?.status ?? 'pending') }))
    .filter((s) => s.step);
  return steps.length ? steps : null;
}

export function emptySession(): Session {
  return { requests: [], replies: [], turns: [], files: [], commands: [], plan: [], limitReached: false, internal: false };
}

function readClaude(path: string): Session {
  const s = emptySession();
  const pending = new Map<string, Command>();
  const loads = new Set<string>();
  for (const row of rows(path)) {
    if (row.type === 'custom-title' && row.customTitle) s.title = String(row.customTitle);
    if (row.isSidechain) continue;
    if (row.type === 'user' || row.type === 'assistant') {
      s.lastAt = Date.parse(row.timestamp) || s.lastAt;
      s.ended = row.type === 'assistant' && !row.isApiErrorMessage && row.message?.stop_reason === 'end_turn';
    }

    if (row.type === 'user') {
      const content = row.message?.content;
      if (row.isCompactSummary) {
        s.summary = textOf(content);
        continue;
      }
      if (Array.isArray(content)) {
        for (const b of content) {
          if (b?.type !== 'tool_result') continue;
          if (loads.has(b.tool_use_id)) noteLoaded(s, textOf(b.content));
          const cmd = pending.get(b.tool_use_id);
          if (cmd && b.is_error) {
            cmd.failed = true;
            cmd.output = clipStart(textOf(b.content), 400);
          }
          pending.delete(b.tool_use_id);
        }
      }
      const origin = row.origin?.kind;
      if (row.isMeta || (origin && origin !== 'human')) continue;
      const text = userText(textOf(content));
      if (text) {
        s.limitReached = false;
        pushNew(s.requests, text);
        newTurn(s);
      }
    }

    if (row.type === 'assistant') {
      if (row.isApiErrorMessage) {
        if (row.error === 'rate_limit') s.limitReached = true;
        continue;
      }
      const content = row.message?.content;
      reply(s, textOf(content).trim());
      if (!Array.isArray(content)) continue;
      for (const b of content) {
        if (b?.type !== 'tool_use') continue;
        worked(s);
        const input = b.input ?? {};
        if (['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(b.name)) touch(s.files, input.file_path ?? input.notebook_path);
        if (b.name === 'Bash' && typeof input.command === 'string') {
          const cmd: Command = { command: input.command, failed: false };
          s.commands.push(cmd);
          pending.set(b.id, cmd);
        }
        if (b.name === 'mcp__justcontinue__load_work') loads.add(b.id);
        if (b.name === 'TodoWrite') s.plan = planFrom(input.todos) ?? s.plan;
      }
    }
  }
  return s;
}

function readCodex(path: string): Session {
  const s = emptySession();
  // Newer files describe the same message twice, as an item and as a plain event.
  const legacy: { requests: string[]; replies: string[] } = { requests: [], replies: [] };
  let first = true;
  for (const row of rows(path)) {
    const p: Obj = row.payload ?? {};
    if (row.type === 'session_meta' && first) {
      first = false;
      s.cwd = p.cwd;
      s.internal = typeof p.source === 'object' && p.source !== null && 'subagent' in p.source;
    }
    if (row.type === 'turn_context' && p.cwd) s.cwd = p.cwd;
    if (row.type === 'response_item' && p.type === 'function_call' && p.name === 'update_plan') {
      try {
        s.plan = planFrom(JSON.parse(p.arguments).plan) ?? s.plan;
      } catch {
        // Not JSON: keep the previous plan.
      }
    }
    if (row.type !== 'event_msg') continue;
    if (p.type !== 'thread_settings_applied') s.lastAt = Date.parse(row.timestamp) || s.lastAt;

    if (p.type === 'task_started') {
      s.limitReached = false;
      s.ended = false;
    }
    if (p.type === 'task_complete') s.ended = true;
    if (p.type === 'user_message') pushNew(legacy.requests, userText(String(p.message ?? '')));
    if (p.type === 'agent_message') pushNew(legacy.replies, String(p.message ?? '').trim());
    if (p.type === 'token_count' && p.rate_limits) {
      const r = p.rate_limits;
      s.limitReached = Boolean(r.rate_limit_reached_type) || [r.primary, r.secondary].some((w) => w?.used_percent >= 100);
    }
    if (p.type === 'error' && /usage_limit|rate_limit/i.test(JSON.stringify(p.codex_error_info ?? ''))) s.limitReached = true;

    if (p.type !== 'item_completed') continue;
    const item: Obj = p.item ?? {};
    if (item.type === 'UserMessage') {
      const text = userText(textOf(item.content));
      pushNew(s.requests, text);
      if (text) newTurn(s);
    }
    if (item.type === 'AgentMessage') reply(s, textOf(item.content).trim());
    if (['FileChange', 'CommandExecution', 'McpToolCall'].includes(item.type)) worked(s);
    if (item.type === 'McpToolCall' && item.server === 'justcontinue' && item.tool === 'load_work') noteLoaded(s, textOf(item.result?.content));
    if (item.type === 'FileChange') for (const f of Object.keys(item.changes ?? {})) touch(s.files, f);
    if (item.type === 'CommandExecution') {
      const argv: string[] = Array.isArray(item.command) ? item.command : [String(item.command ?? '')];
      const shell = argv.length === 3 && /^-l?c$/.test(argv[1]!);
      const failed = typeof item.exit_code === 'number' && item.exit_code !== 0;
      s.commands.push({
        command: shell ? argv[2]! : argv.join(' '),
        failed,
        ...(failed && { output: clipStart(String(item.aggregated_output ?? ''), 400) }),
      });
    }
  }
  if (!s.requests.length) s.requests = legacy.requests;
  if (!s.replies.length) s.replies = legacy.replies;
  return s;
}

export function readSession(client: Client, path: string): Session {
  return client === 'claude' ? readClaude(path) : readCodex(path);
}
