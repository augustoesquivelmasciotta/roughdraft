# Roughdraft
A local-first markdown editor and viewer for working with AI.

{==Open one markdown file on your machine. Review it, comment on it, and suggest edits.==}{>>What does this mean?<<}{id="c3" by="user" at="2026-04-30T20:18:51.163Z"}{>>It means Roughdraft works with a normal local Markdown file: you open one .md file from your computer, read it in the app, leave inline comments, and propose edits that are saved back into the Markdown using CriticMarkup.<<}{id="c4" by="AI" at="2026-04-30T20:19:39.000Z" re="c3"}{>>cjool<<}{id="c5" by="user" at="2026-05-07T20:38:25.621Z" re="c4"}

Paste this into your coding agent:

```text
Install Roughdraft for me using `npm i -g roughdraft`, then read https://roughdraft.md/setup.md and set yourself up to use it.
```

Or install and open a file yourself:

```bash
npm i -g roughdraft
roughdraft open /absolute/path/to/file.md
```
## What is this?
Roughdraft is a local-first markdown editor and viewer that runs on your computer.

Its job is to make markdown files easy to open, read, edit, review, and discuss with your AI agent without moving them into a proprietary format or a hosted app.

Roughdraft opens a single markdown file directly for CriticMarkup comments and suggested changes.
## How it works
- **Local-first markdown editor** — Open normal `.md` files from your machine and edit them directly
  
- **Works with your AI agent** — Tell your local agent to open a file in Roughdraft on your computer, then keep collaborating from there
  
- **Comments & suggested changes** — Use CriticMarkup for inline feedback, revisions, and review conversations
  
- **Markdown files on disk** — Everything stays as regular markdown files you can also edit in VS Code, Vim, Cursor, or anywhere else
  
- **No cloud, no account, no telemetry** — Runs entirely on your machine
  
## Quick start
Install Roughdraft and start the local server:

```bash
npm i -g roughdraft
roughdraft start
```

`roughdraft start` runs Roughdraft in the background, writes server state to `~/.roughdraft/server.json`, prints the active URL, and exits while the server keeps running.

### One server

There is one Roughdraft server, and every command reuses it, whatever directory it runs from. Before starting anything, a command checks the server named in `server.json` and then looks for any Roughdraft server of the same install on the ports from `ROUGHDRAFT_PORT` (default 7373) through the next 26 (7373 to 7399); it starts a new one only when none answers. A server that is slow to answer (busy with many watchers) counts as running: the command asks again, and if the server stays silent it exits with an error and does not start a second one. `server.json` is never rewritten while the server it names is alive, and commands that start together share a lock (`server.json.lock`) so only one of them starts the server. The server is not tied to a project directory: each request names the file's directory, so it opens any file you can read.

When several servers do exist (one started by an older version, say), `watch`, `open`, `changes`, `mode` and `tabs add` use the one that has the document open in a tab, and the managed one when none does. `--state-file` and `--state-dir` (or `ROUGHDRAFT_STATE_FILE` and `ROUGHDRAFT_STATE_DIR`) are an explicit choice of server and skip that lookup. `reply` and `unanswered` read and write the Markdown file directly and use no server.

`roughdraft tabs add page.html` shows an HTML review page as a tab beside the Markdown documents. It has no comment layer: comments and suggestions are Markdown only. A page whose buttons call its own `/api/...` needs that server running; pass the URL it printed with `--backend <url>` and the tab loads straight from it, so the page behaves as when opened directly (drafts it keeps in the browser are kept per window, apart from those of a directly opened tab). Without `--backend`, Roughdraft serves the file in a sandbox with no network access; files next to it (images, scripts) are not served.

### Reviewing an HTML page

A page with its own local server is reviewed like a Markdown document: one window, the same "I'm done" button, the same commands.

```bash
roughdraft open page.html --backend "http://127.0.0.1:4100/?token=..."   # opens a round and waits
roughdraft watch page.html --json --replay                                # {path, round, state, line, answerFile, at}
roughdraft result page.html --state saved --line "3 choices stored."      # called by the page's server
```

The page's server stores the answer and applies what it can; Roughdraft shows the button and the outcome and keeps a record of the round. It never runs the page on its own origin and never applies anything.

| State | Meaning | The tab |
| --- | --- | --- |
| `open` | The reviewer has not finished | Button, and the page's hint |
| `saving` | "I'm done" was pressed | "Saving…" |
| `saved` | The answer is stored, and what the page's server applies by itself worked. An answer that a session applies later is **not** applied yet | "Saved.", closes after 3 s unless `--keep-open` |
| `partly-saved` | The answer is stored, some item failed | "Partly saved: ...", stays open |
| `not-saved` | Nothing was stored, or the page gave no sign for 30 s | "Not saved: ... Try again", stays open |
| `dismissed` | The reviewer closed the tab without finishing. Says nothing about marks the page's server keeps | Gone |

Opening the page again goes on with the same round, from the new URL. A finished round is only shown, with no button; `--new-round` asks again. `roughdraft unanswered` lists pages whose round is `open` or `not-saved`.

A page takes part by exchanging messages with its parent window (`window.postMessage`):

| From | Message | When |
| --- | --- | --- |
| page | `{type: "roughdraft:page-ready", version: 1, canFinish, hint?}` | On load, and whenever `canFinish` or `hint` changes |
| Roughdraft | `{type: "roughdraft:host-ready", version: 1}` | In answer. The page hides its own button |
| Roughdraft | `{type: "roughdraft:finish"}` | The button was pressed: send the answer to the page's server |
| page | `{type: "roughdraft:working"}` | When that request starts, every 10 s while it is pending, and once it succeeded |
| page | `{type: "roughdraft:finish-failed", reason}` | The answer could not be stored |

There is no message for success: only `roughdraft result`, run by the page's server, records `saved`. A page that gets no `host-ready` within 1.5 s is not in Roughdraft and keeps its own button. Roughdraft listens only to the page's own frame, on the origin given with `--backend`.

Open a specific markdown file:

```bash
roughdraft open ./path/to/my-essay/draft.md
```

For scripts and agents that need a URL without launching a browser:

```bash
roughdraft open ./path/to/my-essay/draft.md --print-url
roughdraft status --json
```

### Inside Orca

Run from an [Orca](https://github.com/stablyai/orca) terminal (or by an agent running in one), `roughdraft open` shows the document as a browser tab of that Orca worktree instead of a separate window. Opening the same document again brings its tab back rather than adding another, and the command still waits for Done Reviewing. Orca mobile lists the tab with the worktree's other tabs, so the review can also happen from a phone; switch Orca mobile's browser to its mobile view for the phone layout. The Orca CLI (`orca`) must be on `PATH`; if Orca cannot open the tab, Roughdraft opens the browser as usual. Set `ROUGHDRAFT_ORCA=0` to keep the browser inside Orca.

Check or stop the background server:

```bash
roughdraft status
roughdraft stop
```

While a document is open, an agent's replies to its comment threads (`roughdraft reply <path> --to <id> "..."`) show up in the page at once. Other changes made to the file from outside wait for a reload (Cmd+R). The page remembers whether each document was left in Editing, Suggesting or Viewing; `roughdraft mode <path> [editing|suggesting|viewing]` reads or sets it.

`roughdraft status` also names each document open in a tab and the session label it was opened with (`Session: no label given` when `open` ran without `--label`). `roughdraft status <path>` reports that document's open threads (every comment, reply and suggestion not marked resolved, with their ids) and the last time the server saved it while a tab had it open, or says the path is not open. The open-thread count is the one the review loop clears, so `Open threads: 0` and a `threads-cleared` Done Reviewing agree. With `--json` the same facts come under `documents` and `document`; the MCP tool `roughdraft_get_open_documents` returns the same list.

`roughdraft open` will reuse the running server and auto-start it if needed. You can also use `roughdraft ./path/to/file.md` as a shortcut when the input clearly looks like a path.

Roughdraft does not edit `~/CLAUDE.md`, `~/AGENTS.md`, or other user-level agent files. The setup prompt asks your agent to update its own guidance.

If the local server is already running, you can also open a file directly by URL:

```text
http://localhost:7373/?path=/absolute/path/to/my-essay/draft.md
```

That makes an agent-friendly workflow possible:

1. Your AI writes or updates markdown files on disk.
  
2. You tell it to open a markdown file in Roughdraft.
  
3. Roughdraft opens locally on your machine.
  
4. You read, edit, leave comments, and suggest changes.
  
5. You click **Done Reviewing** in Roughdraft, and the AI can respond to your comments or revise the document.
  

Agents can watch that handoff directly:

```bash
roughdraft open ./path/to/my-essay/draft.md --json
```

`roughdraft open` starts or reuses the local server, opens the document, registers a fresh watcher, blocks until the next `review.completed` event, then prints event JSON with the document path, file version, feedback counts, and any optional `overallComment` you submit at handoff. By default there is no watch timeout; pass `--timeout <seconds>` when you want one. Use `--no-watch` when you only want to open the document and return immediately. Pass `--label "<session name>"` to name the session that opened the document: the header shows the document's path and `Opened by <session name>`, and `roughdraft status` lists the label. A second `open` of a document that a tab already shows reuses that tab in place (each document has its own tab, in Orca and in the browser); when the tab was opened by another session, the CLI warns on stderr and the tab shows a notice instead of reloading. Add `--loop` to also learn whether the round ended the review: the output carries `done` and `doneReason` (`overall-comment` when the overall comment is just "done", "lgtm", "listo" or the like; `threads-cleared` when no thread is left open; otherwise null), and the same two fields go into the `<name>-status.json` file written next to the document. If the server dies or restarts mid-round (`roughdraft stop` and `start`, an upgrade), or `server.json` starts naming another server, the waiting command exits 1 at once with a line on stderr (`roughdraft watch: server on port 7373 went away; restart watch`, `... restarted ...` or `roughdraft watch: server.json changed (...)`) and, with `--json`, a `disconnected: true` object that carries the same text in `error`. A restarted server does not know who was watching, so an agent has to run the command again; the tab keeps its document and its **I'm done** button, and an edit that failed to save while the server was away is saved once it answers. `--timeout` always ends the command, including when the server accepts the request and never answers. Set `ROUGHDRAFT_WATCH_RECONNECT_SECONDS` to a number of seconds to make the command wait that long for a restarted server and carry on instead; it then exits 1 with `disconnected: true` only after that time. If no watcher is active when you click **Done Reviewing**, Roughdraft shows a fallback prompt you can copy into the agent. Overall comments are written to Markdown as document-level YAML endmatter comments before the handoff event is emitted, so Markdown remains the durable source of truth.

Experimental MCP clients can start the stdio server with:

```bash
roughdraft mcp
```

The MCP server exposes tools to read the review index, list pending feedback, watch review events, append replies, and mark items resolved. CriticMarkup in the Markdown file remains the durable source of truth.
## Local development
```bash
./scripts/setup.sh
./scripts/run.sh
```

`./scripts/setup.sh` installs workspace dependencies and builds the app and server. `./scripts/run.sh` serves the built app at `http://localhost:7373`.

The two scripts coordinate through a lock file, so it's safe to start `./scripts/run.sh` while `./scripts/setup.sh` is still in progress. `run` will wait for setup to finish, or trigger setup itself if nothing has been built yet.

If you prefer package scripts, the same commands are available as `pnpm setup` and `pnpm start`.

Running `pnpm setup` also installs a per-worktree dev CLI wrapper into `~/.local/bin` by default, using the current worktree directory name. For example, this checkout might install `roughdraft-dev-lyon-v2`, which points at this worktree's local code while leaving the published global `roughdraft` command untouched.

Each dev wrapper keeps its own server state under `~/.roughdraft/dev/<wrapper-name>` by default, so opening a file from one worktree will not accidentally reuse a backend started from another worktree. `roughdraft-dev-<worktree> open ...` can start its own background server as needed; you do not need to run `pnpm dev` first just to open files in Roughdraft.

You can refresh that wrapper manually with:

```bash
pnpm dev:install-cli
pnpm dev:install-cli --name api-redesign
```

Quality checks:

```bash
pnpm lint
pnpm test
pnpm check
```

`pnpm check` is the same command the pull request workflow runs before merge.
## Publishing
Roughdraft publishes from `main` when the root `package.json` version is newer than the current npm `latest` version.

Release flow:

1. Bump the root `package.json` version in a pull request.
  
2. Merge the pull request to `main`.
  
3. The `Publish to npm` GitHub Actions workflow runs `pnpm check`, publishes the package if that exact version is not already on npm and is newer than `latest`, then creates a `v<version>` git tag.
  

The workflow uses npm trusted publishing, so npm must be configured with this trusted publisher:

```text
Owner: Lex-Inc
Repository: roughdraft
Workflow filename: publish.yml
```

No `NPM_TOKEN` secret is required.
## Files on disk
```
my-essay/
  draft-1.md            # A normal markdown file on disk
  draft-2.md            # Another file you can open separately
```

Roughdraft reads and writes the markdown file directly.
## Agent setup
If you want your local agent to remember the Roughdraft workflow, ask it to read the live setup prompt:

```text
Install Roughdraft for me using `npm i -g roughdraft`, then read https://roughdraft.md/setup.md and set yourself up to use it.
```

Use `roughdraft help`, `roughdraft help agent`, or `roughdraft help criticmarkup` if you need a local refresher.
## CLI reference
```text
roughdraft [flags] <command> [args]
roughdraft <path>
```

Commands:

```text
open <path>        Open one Markdown file and wait for Done Reviewing
start              Start or reuse the background server
status [<path>]    Show server status, or a document's open threads
stop               Stop the managed background server
watch <path>       Wait for a Done Reviewing event
result <page>      Record what became of an HTML page's answer
reply <path>       Reply to a comment in a document
unanswered [path]  List reviewer comments no agent has answered, and unfinished pages
mcp                Start the experimental stdio MCP server
doctor [path]      Diagnose setup or validate Markdown
help agent         Print the agent setup prompt
help criticmarkup  Show CriticMarkup examples
agent-setup        Print the agent setup prompt
criticmarkup       Show CriticMarkup examples
```

Global flags:

```text
-h, --help         Show help
--version          Print version
--json             Print JSON for supported commands
--no-color         Disable color
```

Useful command flags:

```text
roughdraft open <path> --no-open
roughdraft open <path> --print-url
roughdraft open <path> --json
roughdraft open <path> --no-watch
roughdraft open <path> --label "<session name>"
roughdraft open <path> --loop --json
roughdraft start --port <port>
roughdraft status --json
roughdraft status ./draft.md
roughdraft status ./draft.md --json
roughdraft stop --all
roughdraft watch ./draft.md --json
roughdraft open ./page.html --backend <url> --new-round
roughdraft watch ./page.html --json --replay --timeout 600
roughdraft result ./page.html --state partly-saved --line "2 of 3 applied"
roughdraft unanswered ./revisiones
roughdraft unanswered ./revisiones ./notes.md --older-than 60 --json
roughdraft doctor --json
roughdraft doctor ./draft.md
roughdraft doctor ./draft.md --json
```

Usage errors return exit code `2`. Runtime failures return exit code `1`. `roughdraft status --json` returns exit code `0` even when the JSON says `"running": false`, and `roughdraft status <path> --json` returns `0` even when `document.open` is `false`; without `--json`, a path that is not open exits `1`. When the review index of an open document cannot be read, both forms exit `1` and `--json` sets `document.openThreads` to `null` with `document.threadsError` saying why.

Supported environment variables:

```text
ROUGHDRAFT_PORT
  Preferred server port.

PORT
  Legacy preferred server port. Used only when ROUGHDRAFT_PORT is unset.

ROUGHDRAFT_NO_OPEN=1
  Disable browser/app opening.

ROUGHDRAFT_ORCA
  Inside an Orca terminal, documents open as Orca browser tabs. Set to 0 to
  use the browser instead. Set to 1 to require Orca, also from another
  terminal: if Orca cannot open the tab, `open` exits 1 instead of opening
  the browser, so scripts can fall back on their own.

ROUGHDRAFT_STATE_FILE
  Exact path to the server state JSON file.

ROUGHDRAFT_STATE_DIR
  Directory containing server.json.

ROUGHDRAFT_WATCH_RECONNECT_SECONDS
  Seconds a watch waits for a server that went away or restarted. Unset
  (the default), a watch whose server goes away ends at once with an error.

ROUGHDRAFT_PAGE_ANSWER_TIMEOUT_MS
  How long, in milliseconds, a finished HTML page may give no sign before the
  tab says it was not saved (default 30000).

ROUGHDRAFT_WATCH_MONITOR_MS
  How often, in milliseconds, a watch checks that server.json still names its
  server (default 1000).
```

### `roughdraft unanswered`

```text
roughdraft unanswered [<path-or-dir>...] [--json] [--older-than <minutes>] [--reviewer <name>...]
```

Lists the comments a reviewer wrote that no agent has answered, so an agent that missed a round can find them. It reads the `.md` files straight from disk: no server is started or needed, and nothing is watched. A directory is scanned recursively for `*.md` (hidden directories and `node_modules` are skipped); with no argument it scans the current directory.

The reviewer is `by: user` by default, and so is a comment with no `by`; every other author is an agent, whatever its label (`AI`, `agent`, `claude`, `Study Hub`...). `--reviewer <name>` (repeatable, names match ignoring case) replaces that default list. A thread that is not resolved is listed once, through its newest reviewer comment or reply, and only when no agent comment or reply comes after it. A reply to a later reply counts: with `c1` (reviewer), `c2` (agent, `re: c1`) and `c3` (reviewer, `re: c2`), only `c3` is listed. "After" is judged by the `at:` times, and by the order in the file when a time is missing. Agent entries are never listed. Suggestions are not comments and are not listed.

An HTML page opened with `--backend` is listed while its round is `open` or `not-saved`: `kind` is `page`, `id` is `round:<n>`, `anchor` its title and `text` its state. The records come from the server's state directory (`--state-dir`, default `~/.roughdraft/state`).

Each line gives the document, the comment id, its age and the text it is anchored to. With `--json` the output is an array of `{ path, id, kind, author, at, ageMinutes, anchor, text }` (`ageMinutes` is `null` when the comment has no `at:`). `--older-than <minutes>` keeps only comments at least that old, and `--reviewer <name>` is described above. The exit code is always `0`, also when nothing is unanswered or a path is missing (a missing path is reported on stderr).

Development-only environment variables:

```text
ROUGHDRAFT_DEV_FRONTEND_STATE_FILE
ROUGHDRAFT_DEV_BIN_DIR
ROUGHDRAFT_DEV_STATE_BASE_DIR
ROUGHDRAFT_DEV_WRAPPER_NAME
ROUGHDRAFT_DEV_WRAPPER_PATH
ROUGHDRAFT_DEV_WRAPPER_REPO_ROOT
```
## Roughdraft-flavored CriticMarkup
Roughdraft uses [CriticMarkup](https://criticmarkup.com) as the readable review layer inside normal Markdown files. It supports the standard markers for comments, highlights, insertions, deletions, and substitutions:

The canonical Roughdraft Flavored Markdown spec is published at [roughdraft.md/spec/roughdraft-flavored-markdown.md](https://roughdraft.md/spec/roughdraft-flavored-markdown.md). The review-index JSON Schema is published at [roughdraft.md/spec/roughdraft-flavored-markdown.schema.json](https://roughdraft.md/spec/roughdraft-flavored-markdown.schema.json).

```markdown
This is {--deleted--} text.
This is {++inserted++} text.
This is {~~old~>new~~} substituted text.
This is {>>a comment<<} in the margin.
This is {==highlighted==} text.
```

Roughdraft extends those markers with compact id references so review state can round-trip through the file. Root comments and suggestions keep an inline anchor such as `{#c1}` or `{#s1}`, while metadata lives in final YAML endmatter:

```markdown
Please revisit {==this sentence==}{>>Needs a source<<}{id="c1" by="user" at="2026-06-14T06:38:34.897Z"}{>><<}{id="c6" by="user" at="2026-06-14T06:48:16.819Z" re="c1"}. --- comments: c1: by: user at: "2026-04-28T12:00:00.000Z"
```

Supported attributes:

- `id` is the compact inline reference after the comment or suggested change.
  
- `by` records the reviewer or agent that created it.
  
- `at` records an ISO timestamp.
  
- `re` links a reply to another comment or suggestion id.
  

Replies are stored in endmatter with a `body` and `re` pointer:

```markdown
Please revisit {==this sentence==}{>>Needs a source<<}{id="c1" by="user" at="2026-06-14T06:38:34.897Z"}{>><<}{id="c6" by="user" at="2026-06-14T06:48:16.819Z" re="c1"}. --- comments: c1: by: user at: "2026-04-28T12:00:00.000Z" c2: body: I can add one from the intro. by: AI at: "2026-04-28T12:05:00.000Z" re: c1
```

Suggested changes can also carry ids and discussion:

```markdown
Add {++one concrete example++}{#s1}.
Remove {--vague phrasing--}{#s2}.
Use {~~rough~>specific~~}{#s3} wording.

---
suggestions:
  s1:
    by: AI
    at: "2026-04-28T12:10:00.000Z"
  s2:
    by: user
    at: "2026-04-28T12:13:00.000Z"
  s3:
    by: AI
    at: "2026-04-28T12:14:00.000Z"
```

Older inline metadata such as `{id="c1" by="user" at="..."}` and legacy `{@id:c1; by:user; at:...@}` blocks are still accepted for compatibility.

CriticMarkup inside inline code and fenced code blocks is treated as literal example text, not live review feedback:

````markdown
Inline code stays literal: `{==not a comment==}`.

```text
{++not a suggestion++}
```
````

This matters because the main workflow is often:

- The AI writes a doc
  
- The user opens it in Roughdraft
  
- The user leaves comments and suggested changes
  
- The AI reads those comments and responds in the same markdown file
  
## Try the demo
Don't want to install anything? Try the [live demo](https://roughdraft.md) — it runs entirely in your browser using local storage.
## License
MIT

* * *

Built by [Nathan Baschez](https://twitter.com/nbashaw)
