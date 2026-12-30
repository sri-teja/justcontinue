import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, test } from 'node:test';
import { renderWork } from '../src/checkpoint.ts';
import { runHook } from '../src/hook.ts';
import { handle } from '../src/mcp.ts';
import { withHooks, withoutHooks } from '../src/setup.ts';
import { readEnds } from '../src/read.ts';
import { otherFolders } from '../src/project.ts';
import { VERSION } from '../src/version.ts';
import { list, setIgnored, setPaused } from '../src/store.ts';
import { redact } from '../src/text.ts';

delete process.env.CLAUDE_PROJECT_DIR;
let dir: string;
let repo: string;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'jc-')));
  process.env.JUSTCONTINUE_HOME = join(dir, 'data');
  repo = join(dir, 'shop');
  mkdirSync(join(repo, 'src'), { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
});

const jsonl = (name: string, rows: object[]) => {
  const p = join(dir, name);
  writeFileSync(p, rows.map((r) => JSON.stringify(r)).join('\n') + '\n{"half');
  return p;
};
const user = (content: unknown, extra = {}) => ({ type: 'user', message: { role: 'user', content }, ...extra });
const assistant = (content: unknown[], extra = {}) => ({ type: 'assistant', message: { role: 'assistant', content }, ...extra });

const claudeFile = () =>
  jsonl('claude.jsonl', [
    user('Fix the login redirect. Keep cookies, no localStorage.', { origin: { kind: 'human' } }),
    user('hidden note', { isMeta: true }),
    user('<task-notification>x</task-notification>', { origin: { kind: 'task-notification' } }),
    assistant([{ type: 'text', text: 'I will fix session.ts first.' }, { type: 'tool_use', id: 'a', name: 'Edit', input: { file_path: join(repo, 'src/session.ts') } }]),
    assistant([{ type: 'tool_use', id: 'b', name: 'Bash', input: { command: 'npm test' } }]),
    user([{ type: 'tool_result', tool_use_id: 'b', is_error: true, content: '2 failing: redirect.test.ts' }]),
    assistant([{ type: 'text', text: 'Two tests still fail in redirect.test.ts.' }]),
    assistant([{ type: 'text', text: 'You have hit your limit' }], { isApiErrorMessage: true, error: 'rate_limit' }),
  ]);

const hitLimit = () =>
  runHook('claude', { hook_event_name: 'StopFailure', error: 'rate_limit', session_id: 's1', transcript_path: claudeFile(), cwd: repo, last_assistant_message: 'API Error' });
const start = (client: 'claude' | 'codex', cwd: string, source = 'startup') =>
  runHook(client, { hook_event_name: 'SessionStart', session_id: 'n', cwd, source });

test('Claude limit is handed to Codex in the same project', () => {
  hitLimit();
  assert.equal(list()[0]!.status, 'limit');
  const out = start('codex', join(repo, 'src'))!;
  const text = out.hookSpecificOutput.additionalContext;
  for (const s of ['no localStorage', 'Two tests still fail', 'src/session.ts', '2 failing', 'usage limit']) assert.match(text, new RegExp(s));
  assert.doesNotMatch(text, /hidden note|task-notification|API Error|hit your limit/);
  assert.match(out.systemMessage!, /Say "continue"/);
});

test('another worktree of the same repository also matches', () => {
  hitLimit();
  execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'x']);
  const wt = join(dir, 'wt');
  execFileSync('git', ['-C', repo, 'worktree', 'add', '-q', wt, '-b', 'other']);
  const text = start('codex', wt)!.hookSpecificOutput.additionalContext;
  assert.match(text, /Two tests still fail/);
  assert.match(text, /different folder/);
});

test('elsewhere only a short list is shown, and load_work gives the rest', () => {
  hitLimit();
  const other = join(dir, 'other');
  mkdirSync(other);
  const text = start('codex', other)!.hookSpecificOutput.additionalContext;
  assert.match(text, /\[claude-s1\]/);
  assert.doesNotMatch(text, /Two tests still fail/);
  const res: any = handle({ id: 1, method: 'tools/call', params: { name: 'load_work', arguments: { id: 'claude-s1' } } }, 'codex', other);
  assert.match(res.result.content[0].text, /Two tests still fail/);
  assert.match(res.result.content[0].text, /different folder/);
});

test('nothing is loaded for resumed sessions, the same client, or once the other client has taken over', () => {
  runHook('claude', { hook_event_name: 'Stop', session_id: 's1', transcript_path: claudeFile(), cwd: repo });
  assert.equal(start('codex', repo, 'resume'), null);
  hitLimit();
  runHook('codex', { hook_event_name: 'UserPromptSubmit', session_id: 'c1', cwd: repo, prompt: 'continue' });
  const again = start('codex', repo)!;
  assert.equal(again.systemMessage, undefined);
  assert.match(start('claude', repo)!.systemMessage!, /from Codex/);
});

test('Codex sessions are read, including the usage limit', () => {
  const ev = (payload: object) => ({ type: 'event_msg', payload });
  const p = jsonl('codex.jsonl', [
    { type: 'session_meta', payload: { cwd: repo, source: 'vscode' } },
    ev({ type: 'item_completed', item: { type: 'UserMessage', content: [{ type: 'text', text: 'Add a cart page' }] } }),
    ev({ type: 'user_message', message: 'Add a cart page' }),
    ev({ type: 'item_completed', item: { type: 'FileChange', changes: { [join(repo, 'cart.ts')]: { type: 'add' } } } }),
    ev({ type: 'item_completed', item: { type: 'CommandExecution', command: ['/bin/zsh', '-lc', 'npm test'], exit_code: 1, aggregated_output: 'cart fails' } }),
    ev({ type: 'item_completed', item: { type: 'AgentMessage', content: [{ type: 'Text', text: 'Cart page added.' }] } }),
    ev({ type: 'token_count', rate_limits: { primary: { used_percent: 100 } } }),
  ]);
  runHook('codex', { hook_event_name: 'Stop', session_id: 'c1', transcript_path: p, cwd: repo });
  const c = list()[0]!;
  assert.deepEqual([c.status, c.requests, c.replies, c.commands[0]!.command], ['limit', ['Add a cart page'], ['Cart page added.'], 'npm test']);
  assert.match(start('claude', repo)!.hookSpecificOutput.additionalContext, /cart fails/);
});

test('internal Codex sessions are not saved', () => {
  const p = jsonl('g.jsonl', [
    { type: 'session_meta', payload: { source: { subagent: { other: 'guardian' } } } },
    { type: 'event_msg', payload: { type: 'user_message', message: 'review this' } },
  ]);
  runHook('codex', { hook_event_name: 'Stop', session_id: 'g', transcript_path: p, cwd: repo });
  assert.equal(list().length, 0);
});

test('secrets are hidden and files are private', () => {
  const key = 'sk-ant-' + 'a1B2'.repeat(8);
  runHook('claude', { hook_event_name: 'UserPromptSubmit', session_id: 's2', cwd: repo, prompt: `use ${key} and DB_PASSWORD=hunter22 at postgres://me:pw123@db/x` });
  const file = join(dir, 'data/work/claude-s2.json');
  assert.doesNotMatch(readFileSync(file, 'utf8'), /a1B2|hunter22|pw123/);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(redact('the token count is 5 and max_tokens is fine'), 'the token count is 5 and max_tokens is fine');
});

test('the text stays within its budget', () => {
  const long = 'word '.repeat(5000);
  const p = jsonl('l.jsonl', Array.from({ length: 20 }, (_, i) => [user(`${i} ${long}`), assistant([{ type: 'text', text: `${i} ${long}` }])]).flat());
  runHook('claude', { hook_event_name: 'Stop', session_id: 'l', transcript_path: p, cwd: repo });
  const text = renderWork(list()[0]!, repo);
  assert.ok(text.length <= 7500, String(text.length));
  assert.match(text, /19 word/);
});

test('pause stops saving and loading', () => {
  hitLimit();
  setPaused(true);
  assert.equal(start('codex', repo), null);
  setPaused(false);
  assert.ok(start('codex', repo));
});

test('setup keeps other hooks, does not duplicate, and undoes itself', () => {
  const mine = { theme: 'dark', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'say done' }] }] } };
  const once = withHooks(mine, 'claude', '/x/cli.js', '/n');
  assert.deepEqual(withHooks(once, 'claude', '/x/cli.js', '/n'), once);
  assert.equal(once.hooks.Stop.length, 2);
  assert.deepEqual(withoutHooks(once), mine);
});

test('a broken hook call never fails the client', () => {
  const r = spawnSync(process.execPath, ['src/cli.ts', 'hook', 'claude'], { input: 'not json', encoding: 'utf8', env: process.env });
  assert.deepEqual([r.status, r.stdout], [0, '']);
});

test('only the start and end of a huge session file are read', () => {
  const p = join(dir, 'big');
  writeFileSync(p, 'first\n' + 'x'.repeat(1000) + '\nlast');
  assert.equal(readEnds(p, 5, 4), 'first\nlast');
  assert.equal(readEnds(p).length, 1011);
});

test('the original goal survives a handoff there and back', () => {
  hitLimit();
  runHook('codex', { hook_event_name: 'UserPromptSubmit', session_id: 'c1', cwd: repo, prompt: 'ok, continue' });
  runHook('codex', { hook_event_name: 'Stop', session_id: 'c1', cwd: repo, last_assistant_message: 'Redirect fixed, docs left.' });
  const c = list()[0]!;
  assert.equal(c.status, 'turn_done');
  assert.match(c.title, /Fix the login redirect/);
  const text = start('claude', repo)!.hookSpecificOutput.additionalContext;
  assert.match(text, /no localStorage/);
  assert.match(text, /docs left/);
});

test('an unrelated first request is not linked to older work', () => {
  hitLimit();
  runHook('codex', { hook_event_name: 'UserPromptSubmit', session_id: 'c1', cwd: repo, prompt: 'Add a dark theme' });
  assert.equal(list()[0]!.origin, undefined);
});

test('a long session keeps its real progress, not the small talk after it', () => {
  const report = 'The prototype works. Not tested yet: the desktop apps. ' + 'Details. '.repeat(60);
  const tool = (i: number) => assistant([{ type: 'tool_use', id: `t${i}`, name: 'Bash', input: { command: 'ls' } }]);
  const p = jsonl('long.jsonl', [
    user('Build a sync tool'),
    assistant([{ type: 'text', text: 'Some name ideas. '.repeat(100) }]),
    user('Start prototype'),
    ...Array.from({ length: 12 }, (_, i) => tool(i)),
    assistant([{ type: 'text', text: report }]),
    ...Array.from({ length: 6 }, (_, i) => [user(`pasted output ${i}`), assistant([{ type: 'text', text: `That is the old output, all fine ${i}.` }])]).flat(),
  ]);
  runHook('claude', { hook_event_name: 'Stop', session_id: 'long', transcript_path: p, cwd: repo });
  const text = start('codex', repo)!.hookSpecificOutput.additionalContext;
  assert.match(text, /Not tested yet: the desktop apps/);
  assert.match(text, /all fine 5/);
});

test('work done in another repository through shell commands is found', () => {
  // Folders under the system temp folder are ignored on purpose, so use this repository.
  const here = process.cwd();
  const cmd = (command: string) => ({ command, failed: false });
  const found = otherFolders([cmd(`cd ${here}/src && ls`), cmd(`echo hi; cd "${here}"\nnpm test`), cmd(`cd ${repo} && ls`), cmd(`cd ${repo} && ls`)], [], 'opened-elsewhere');
  assert.deepEqual(found.map((f) => f.root), [here]);
  assert.deepEqual(otherFolders([cmd(`cd ${here}`)], [], 'x'), []);

  const p = jsonl('two.jsonl', [
    user('Start prototype'),
    ...[1, 2].map((i) => assistant([{ type: 'tool_use', id: `x${i}`, name: 'Bash', input: { command: `cd ${here}\nls` } }])),
  ]);
  runHook('claude', { hook_event_name: 'Stop', session_id: 'two', transcript_path: p, cwd: repo });
  assert.match(start('codex', repo)!.hookSpecificOutput.additionalContext, new RegExp(`other projects.*\\n- .*${here}`));
  assert.match(start('codex', repo)!.hookSpecificOutput.additionalContext, new RegExp(`Latest work was in: .*${here}\\nThe chat was opened in: shop`));
  assert.ok(start('codex', here)!.systemMessage, 'opening the other project loads it too');
});

const at = (ms: number) => ({ timestamp: new Date(Date.now() + ms).toISOString() });

test('a turn that was cut off is read again when the next client opens', () => {
  const rows = [user('Fix the parser', at(-9000))];
  const p = jsonl('cut.jsonl', rows);
  runHook('claude', { hook_event_name: 'UserPromptSubmit', session_id: 'cut', transcript_path: p, cwd: repo, prompt: 'Fix the parser' });
  jsonl('cut.jsonl', [...rows, assistant([{ type: 'text', text: 'Found it: the bug is in tokenize().' }], at(1000))]);
  const text = start('codex', repo)!.hookSpecificOutput.additionalContext;
  assert.match(text, /bug is in tokenize/);
  assert.match(text, /middle of a turn/);
});

test('a Codex limit is noticed even if no hook ran', () => {
  const ev = (payload: object, ms: number) => ({ type: 'event_msg', payload, ...at(ms) });
  const rows = [ev({ type: 'user_message', message: 'Add a cart page' }, -9000)];
  const p = jsonl('cx.jsonl', rows);
  runHook('codex', { hook_event_name: 'UserPromptSubmit', session_id: 'cx', transcript_path: p, cwd: repo, prompt: 'Add a cart page' });
  jsonl('cx.jsonl', [...rows, ev({ type: 'token_count', rate_limits: { primary: { used_percent: 100 } } }, 1000)]);
  assert.match(start('claude', repo)!.hookSpecificOutput.additionalContext, /usage limit/);
});

test('what was said while paused is never picked up later', async () => {
  const p = jsonl('pz.jsonl', [user('Public task', at(-9000))]);
  const stop = () => runHook('claude', { hook_event_name: 'Stop', session_id: 'pz', transcript_path: p, cwd: repo });
  stop();
  setPaused(true);
  const secret = user('Private salary talk', at(0));
  await new Promise((r) => setTimeout(r, 20));
  setPaused(false);
  await new Promise((r) => setTimeout(r, 5));
  jsonl('pz.jsonl', [user('Public task', at(-9000)), secret, assistant([{ type: 'text', text: 'Public answer' }], at(1000))]);
  const text = start('codex', repo)!.hookSpecificOutput.additionalContext;
  assert.match(text, /Public answer/);
  assert.doesNotMatch(text, /salary/);
  stop();
  assert.doesNotMatch(readFileSync(join(dir, 'data/work/claude-pz.json'), 'utf8'), /salary/);
});

const loadFrom = (cwd: string, id: string): string =>
  (handle({ id: 1, method: 'tools/call', params: { name: 'load_work', arguments: { id } } }, 'codex', cwd) as any).result.content[0].text;

test('work continued from another folder is saved under the original project', () => {
  hitLimit();
  const other = join(dir, 'other');
  mkdirSync(other);
  const p = jsonl('mcp.jsonl', [
    { type: 'event_msg', payload: { type: 'item_completed', item: { type: 'UserMessage', content: [{ type: 'text', text: 'continue the login fix' }] } } },
    { type: 'event_msg', payload: { type: 'item_completed', item: { type: 'McpToolCall', server: 'justcontinue', tool: 'load_work', result: { content: [{ type: 'text', text: loadFrom(other, 'claude-s1') }] } } } },
    { type: 'event_msg', payload: { type: 'item_completed', item: { type: 'AgentMessage', content: [{ type: 'text', text: 'Redirect fixed.' }] } } },
  ]);
  runHook('codex', { hook_event_name: 'Stop', session_id: 'm1', transcript_path: p, cwd: other });
  const c = list().find((x) => x.id === 'codex-m1')!;
  assert.deepEqual([c.projectName, c.root], ['shop', repo]);
  assert.match(c.title, /Fix the login redirect/);
  const text = start('claude', repo)!.hookSpecificOutput.additionalContext;
  assert.match(text, /Redirect fixed/);
  assert.match(text, /no localStorage/);
});

test('the same link is found in Claude session files', () => {
  runHook('codex', { hook_event_name: 'UserPromptSubmit', session_id: 'c9', cwd: repo, prompt: 'Build the cart' });
  const other = join(dir, 'other');
  mkdirSync(other);
  const p = jsonl('cm.jsonl', [
    user('continue the cart'),
    assistant([{ type: 'tool_use', id: 'q', name: 'mcp__justcontinue__load_work', input: { id: 'codex-c9' } }]),
    user([{ type: 'tool_result', tool_use_id: 'q', content: [{ type: 'text', text: loadFrom(other, 'codex-c9') }] }]),
  ]);
  runHook('claude', { hook_event_name: 'Stop', session_id: 'm2', transcript_path: p, cwd: other });
  assert.equal(list().find((x) => x.id === 'claude-m2')!.projectName, 'shop');
});

test('other recent chats in the project are offered', () => {
  runHook('claude', { hook_event_name: 'UserPromptSubmit', session_id: 'old', cwd: repo, prompt: 'Write the docs' });
  hitLimit();
  const text = start('codex', repo)!.hookSpecificOutput.additionalContext;
  assert.match(text, /Other recent chats[\s\S]*\[claude-old\] "Write the docs"/);
});

test('ignored folders are never saved or loaded, and old notes about them are deleted', () => {
  hitLimit();
  assert.equal(setIgnored(dir, true), 1);
  hitLimit();
  assert.equal(list().length, 0);
  assert.equal(start('codex', repo), null);
  setIgnored(dir, false);
  hitLimit();
  assert.equal(list().length, 1);
  // Only whole folder names count.
  assert.equal(setIgnored(repo.slice(0, -1), true), 0);
});

test('version matches package.json', () => {
  assert.equal(JSON.parse(readFileSync('package.json', 'utf8')).version, VERSION);
});

test('a finished turn is not reported as cut off when the client writes a last line after the hook', () => {
  const ev = (payload: object, ms: number) => ({ type: 'event_msg', payload, ...at(ms) });
  const codex = [ev({ type: 'task_started' }, -9000), ev({ type: 'user_message', message: 'Add a cart' }, -9000), ev({ type: 'agent_message', message: 'Cart added.' }, -5000)];
  const p = jsonl('done.jsonl', codex);
  runHook('codex', { hook_event_name: 'Stop', session_id: 'done', transcript_path: p, cwd: repo });
  jsonl('done.jsonl', [...codex, ev({ type: 'task_complete' }, 1000)]);
  assert.match(start('claude', repo)!.hookSpecificOutput.additionalContext, /last turn finished/);
  jsonl('done.jsonl', [...codex, ev({ type: 'task_complete' }, 1000), ev({ type: 'task_started' }, 2000)]);
  assert.match(start('claude', repo)!.hookSpecificOutput.additionalContext, /middle of a turn/);
});

test('the same holds for Claude', () => {
  const said = (text: string, stop_reason: string, ms: number) => ({ type: 'assistant', message: { content: [{ type: 'text', text }], stop_reason }, ...at(ms) });
  const p = jsonl('cd.jsonl', [user('Add a cart', at(-9000))]);
  runHook('claude', { hook_event_name: 'Stop', session_id: 'cd', transcript_path: p, cwd: repo, last_assistant_message: 'Cart added.' });
  jsonl('cd.jsonl', [user('Add a cart', at(-9000)), said('Cart added.', 'end_turn', 1000)]);
  assert.match(start('codex', repo)!.hookSpecificOutput.additionalContext, /last turn finished/);
  jsonl('cd.jsonl', [user('Add a cart', at(-9000)), said('Working on it', 'tool_use', 1000)]);
  assert.match(start('codex', repo)!.hookSpecificOutput.additionalContext, /middle of a turn/);
});

test('a parent folder picks up work from the projects inside it, and rules are pointed to', () => {
  const second = join(dir, 'blog');
  execFileSync('git', ['init', '-q', second]);
  runHook('claude', { hook_event_name: 'UserPromptSubmit', session_id: 'b1', cwd: second, prompt: 'Write the post' });
  writeFileSync(join(dir, 'CLAUDE.md'), 'Use tabs.');
  writeFileSync(join(repo, 'CLAUDE.md'), 'Run tests.');
  hitLimit();
  const out = start('codex', dir)!;
  assert.match(out.systemMessage!, /Fix the login/);
  const text = out.hookSpecificOutput.additionalContext;
  assert.ok(text.includes(`- ${join(dir, 'CLAUDE.md')}`) && text.includes(`- ${join(repo, 'CLAUDE.md')}`));
  assert.doesNotMatch(text, /Use tabs/);
  assert.match(text, /Other recent chats[\s\S]*Write the post/);
  // Continuing from the parent keeps the work under its own project.
  runHook('codex', { hook_event_name: 'UserPromptSubmit', session_id: 'p1', cwd: dir, prompt: 'continue' });
  assert.equal(list().find((c) => c.id === 'codex-p1')!.root, repo);
  // A folder whose name only starts the same is not a parent.
  const near = repo.slice(0, -1);
  mkdirSync(near);
  assert.equal(start('codex', near)!.systemMessage, undefined);
});

test('a brief visit to another project does not make it the main one', () => {
  const here = process.cwd();
  const cmd = (i: number, command: string) => assistant([{ type: 'tool_use', id: `v${i}`, name: 'Bash', input: { command } }]);
  const p = jsonl('visit.jsonl', [user('Fix it'), cmd(1, `cd ${here}`), cmd(2, `cd ${here}`), ...Array.from({ length: 10 }, (_, i) => cmd(i + 3, 'npm test'))]);
  runHook('claude', { hook_event_name: 'Stop', session_id: 'visit', transcript_path: p, cwd: repo });
  assert.equal(list()[0]!.activeRoot, undefined);
  assert.equal(list()[0]!.folders!.length, 1);
});
