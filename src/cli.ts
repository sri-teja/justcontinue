import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { currentWork, renderList, renderWork } from './checkpoint.ts';
import { logError, runHook } from './hook.ts';
import { serve } from './mcp.ts';
import { describe, findClients, install, uninstall } from './setup.ts';
import { dataDir, forget, ignored, isPaused, setIgnored, setPaused } from './store.ts';
import type { Client } from './types.ts';
import { VERSION } from './version.ts';

const HELP = `justcontinue: hit your limit in one coding agent, continue in another.

  init [--yes] [--dry-run]   connect Claude Code and Codex
  status                     show saved work
  show <id>                  show exactly what the next client would get
  pause | resume             stop or restart saving and loading
  ignore [folder]            never save or load work in a folder (default: this one)
  unignore [folder]          undo that
  forget <id> | --all        delete saved notes
  uninstall [--yes]          remove the hooks and MCP server

Everything stays on this computer, in ${dataDir()}`;

const [command, ...args] = process.argv.slice(2);
const client = (c?: string): Client | undefined => (c === 'claude' || c === 'codex' ? c : undefined);

async function confirm(question: string): Promise<boolean> {
  if (args.includes('--yes')) return true;
  if (!process.stdin.isTTY) throw new Error('Run this in a terminal, or add --yes.');
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(`${question} [y/N] `);
  rl.close();
  return /^y(es)?$/i.test(answer.trim());
}

async function main(): Promise<void> {
  switch (command) {
    case 'hook':
      try {
        const who = client(args[0]);
        const out = who && runHook(who, JSON.parse(readFileSync(0, 'utf8')));
        if (out) process.stdout.write(JSON.stringify(out));
      } catch (e) {
        logError(e);
      }
      return;
    case 'mcp':
      return serve(client(args[0]));
    case 'init': {
      const targets = findClients();
      if (!targets.length) throw new Error('Neither Claude Code nor Codex was found.');
      console.log(`This will:\n${describe(targets)}`);
      if (args.includes('--dry-run')) return;
      if (!(await confirm('Go ahead?'))) return console.log('Nothing changed.');
      const problems = install(targets);
      for (const p of problems) console.log(`Problem: ${p}`);
      if (targets.some((t) => t.client === 'codex')) console.log('One step left in Codex: open its hooks review (/hooks in the CLI) and trust the new hooks.');
      console.log('Done. Restart open sessions to start saving.');
      return;
    }
    case 'uninstall': {
      if (!(await confirm('Remove the hooks and MCP server?'))) return console.log('Nothing changed.');
      for (const p of uninstall(findClients())) console.log(`Problem: ${p}`);
      return console.log(`Removed. Your saved work is still in ${dataDir()}; delete that folder if you no longer want it.`);
    }
    case 'status': {
      if (isPaused()) console.log('Paused. Run "justcontinue resume" to start again.');
      for (const f of ignored()) console.log(`Ignoring ${f}`);
      return console.log(renderList(currentWork().slice(0, 10)) || 'No saved work yet.');
    }
    case 'show': {
      const work = currentWork().find((c) => c.id === args[0]);
      if (!work) throw new Error('No saved work with that id. Run "justcontinue status".');
      return console.log(renderWork(work, work.root));
    }
    case 'pause':
    case 'resume':
      setPaused(command === 'pause');
      return console.log(command === 'pause' ? 'Paused.' : 'Saving again.');
    case 'ignore':
    case 'unignore': {
      const folder = resolve(args[0] ?? '.');
      const gone = setIgnored(folder, command === 'ignore');
      if (command === 'unignore') return console.log(`Saving again in ${folder}.`);
      return console.log(`Ignoring ${folder} and everything inside it.${gone ? ` Deleted ${gone} saved note${gone > 1 ? 's' : ''} about it.` : ''}`);
    }
    case 'forget': {
      if (!args[0]) throw new Error('Say which one: "justcontinue forget <id>", or --all.');
      const n = forget(args[0] === '--all' ? undefined : [args[0]]);
      return console.log(`Deleted ${n} saved note${n === 1 ? '' : 's'}.`);
    }
    case '--version':
    case '-v':
      return console.log(VERSION);
    default:
      console.log(HELP);
      if (command && !['help', '--help', '-h'].includes(command)) process.exitCode = 1;
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
