# Justcontinue

![Claude Code stops at its usage limit. In Codex, the user types "continue" and the work is finished.](https://raw.githubusercontent.com/sri-teja/justcontinue/main/site/og.png?v=2)

Hit your limit in Claude Code? Open Codex and say **continue**. It works the other way round too.

```bash
npx justcontinue init
```

Your unfinished work moves with you: what you asked for, what's done, what failed and which files changed. You don't have to explain it again.

## How it works

1. **Setup** adds a few hooks and a small local MCP server to Claude Code and Codex. It shows every change first and backs up your hook settings.
2. **While you work**, a short note is saved after every turn. If a turn is cut off by a limit, a crash or Esc, the note is brought up to date from the session file when the next client opens.
3. **When you switch**, open the other client in the same project and say "continue".

It also works from a parent folder that holds several projects, such as `~/code`.

Opened it somewhere else? Name the task: "continue the login fix". Codex or Claude finds it in your recent work.

The two clients read different instruction files (`CLAUDE.md` and `AGENTS.md`), so the notes also say where yours are, including ones in parent folders.

Nothing starts by itself. The next client gets the notes, and waits until you ask.

## Setup

You need Node 22.18 or newer, and Claude Code or Codex (both, if you want to switch between them).

```bash
npx justcontinue init
```

Codex asks you to approve new hooks once. Open Codex, type `/hooks`, and trust the three that run `~/.justcontinue/app/cli.js`. Then restart any open sessions.

To update, run `npx justcontinue@latest init`.

## Commands

| Command | What it does |
|---|---|
| `init` | Connect Claude Code and Codex (`--dry-run` only shows the changes) |
| `status` | Show saved work |
| `show <id>` | Show exactly what the next client would get |
| `pause`, `resume` | Stop or restart saving and loading |
| `ignore [folder]`, `unignore [folder]` | Never save or load work in a folder |
| `forget <id>`, `forget --all` | Delete saved notes |
| `uninstall` | Remove the hooks and MCP server |

Run them as `npx justcontinue <command>`.

## Privacy

- Everything stays on your computer, in `~/.justcontinue`. Justcontinue has no server, account or analytics and makes no network requests.
- The next client does send the notes to its own AI provider, like anything else in a chat. Use `ignore` for projects where that isn't OK.
- Common key and password formats are hidden before saving. This can't catch everything, so don't paste secrets into chats.
- What you say while paused is skipped, even after you resume.
- Notes are plain files only your user account can read. They are deleted after 14 days.

## What it costs

Saving uses no AI. The next client reads up to about 2,000 tokens of notes when it opens in a project with unfinished work. Opening a chat takes up to about a second longer.

## Limits

- Tested on macOS with the Claude Code and Codex command-line tools. The desktop apps, Linux and Windows haven't been tested by hand yet.
- Notes load by themselves for 24 hours. After that, ask for the work by name, for up to 14 days.
- Notes are picked by rules, not written by AI, so a detail can be missing. The next client is told to check the real files.
- Permission you gave in one client doesn't carry over to the other.
- Claude Code and Codex can change their session files at any time, which may need an update here.

Something didn't carry over? [Open an issue](https://github.com/sri-teja/justcontinue/issues) and say what was missing. Please don't paste private notes.

## Development

```bash
npm install
npm test
npm run build
```

There are no runtime dependencies.

## Licence

MIT. Justcontinue is an independent project, not affiliated with Anthropic, OpenAI or Continue.
