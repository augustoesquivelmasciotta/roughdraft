# Decisions (roughdraft fork)

> Append-only log: entries are not edited after the fact; a later change gets a new entry.
> First filled on 2026-12-26 from what the repo records (commit bodies, `docs/`, `AGENTS.md`). A missing reason means none was recorded.

## Upstream decisions (by pointer)

- `docs/adr/0001-single-local-markdown-file.md`: one Markdown file is the unit of work.
- `docs/adr/0002-criticmarkup-as-review-format.md`: CriticMarkup is the review format.
- `docs/adr/0003-markdown-roundtrip-contract.md`: user-authored Markdown is preserved.
- `docs/adr/0004-cli-server-state-model.md`: the CLI and server state model (its 2026-11-28 and 2026-12-20 clarifications are the fork's).
- `docs/plans/2026-04-30-001-feat-remote-document-mode-plan.md`, `docs/brainstorms/remote-document-mode-requirements.md`: remote document mode.

## Fork decisions

### 2026-10-03: review waits are bounded polls
- Context: a review longer than five minutes crashed the CLI (Node's fetch gives up after 300 s without headers).
- Decision: a wait is a series of polls of at most 240 s, each continuing from the previous event sequence.
- Source: `ebff157`

### 2026-10-03: a save keeps untouched Markdown
- Context: saving rewrote the whole document, changing content nobody touched.
- Decision: each save writes back the original Markdown of unchanged blocks and serializes only edited ones.
- Source: `164258a`

### 2026-10-04: Orca tabs, and polling instead of event streams
- Context: each tab held two event streams and the pool allows six, so a few tabs left the page stuck on Saving.
- Decision: inside Orca, documents open as worktree tabs; tabs poll with short requests; paths are compared NFC-normalized.
- Source: `1fbd7df`, `923759f`

### 2026-10-07: install only from origin/main (recorded 2026-10-09)
- Context: a feature branch without the polling fix was installed and nothing noticed.
- Decision: `pnpm install:fork` refuses a dirty tree or any commit but `origin/main`; a daily check compares the installed commit with it.
- Source: `a697928`, `c8e963e`

### 2026-11-26: typed CriticMarkup is escaped
- Context: port of kudzuweb/roughdraftplus #58.
- Decision: a backslash makes a review delimiter literal; a single-line body with delimiters stays inline.
- Reason (for staying inline): the earlier endmatter rule wrote the body twice once escaped bodies could be read inline.
- Source: `ba2b2ee`

### 2026-11-27: rail Accept and Reject wait for "I'm done"
- Context: they used to rewrite the file at once.
- Decision: rail decisions apply with "I'm done"; the in-document right-click menu still applies at once.
- Reason: chosen by the user on 2026-11-27.
- Source: `2d124f1`

### 2026-11-28: no counts in the tab strip
- Decision: the strip drops the waiting label and done counter; CLI and MCP still report counts.
- Reason: the user does not want to know how many documents wait before reviewing.
- Source: `a6d15d8`

### 2026-11-28: tab window, batch queue and editing mode are not a document model
- Decision: the window registry is in memory; the batch queue, HTML tab servers and editing modes are small separate files.
- Source: `docs/adr/0004-cli-server-state-model.md` (clarification), `d93351b`, `d7349cb`

### 2026-11-28: agent replies show only after a reload (reversed 2026-12-14)
- Reason: the user wanted replies to appear only on Cmd+R.
- Source: `bd9158f`

### 2026-11-30: outside changes show only after a reload
- Context: the page re-rendered while the user was typing a comment and an agent edited the file.
- Decision: outside writes are not applied until Cmd+R; saves do a three-way merge with the disk version.
- Source: `930b330`

### 2026-12-09: a tab window is reused only in the caller's Orca worktree
- Context: a document went to a window the caller could not see, and nothing visible showed it.
- Decision: reuse only windows Orca lists in the caller's worktree; otherwise open a new one.
- Reason: a second window is cheaper than an invisible document.
- Source: `5e74b51`, `docs/solutions/integration-issues/tab-window-reused-out-of-the-callers-sight.md`

### 2026-12-12: every change landing on main is installed right away
- Reason: the user's rule.
- Source: `f85fc55`, `AGENTS.md` § Install After Landing

### 2026-12-14: agent replies show live, each document keeps its editing mode
- Decision: replies join the open rail at once; text changes and new outside threads still wait for Cmd+R. Reverses `bd9158f`.
- Reason: the user's request.
- Source: `791f0c5`

### 2026-12-16: a save conflict merges instead of discarding
- Context: "Overwrite disk file" wrote a stale draft over every change on disk; "Reload" dropped unsaved edits.
- Decision: lines changed on both sides merge word by word; both buttons only choose whose words win.
- Source: `45cb240`, `7417ee1`

### 2026-12-20: one server, never a second
- Context: four servers ran at once and watches missed comments.
- Decision: a command never starts a server while one may be running.
- Source: `b712264`, `docs/adr/0004-cli-server-state-model.md`

### 2026-12-20: e2e stays off the user's screen and Orca
- Decision: Playwright headless unless `ROUGHDRAFT_E2E_HEADED=1`; test servers run with no open and `ROUGHDRAFT_ORCA=0`.
- Source: `b6be073`, `AGENTS.md`

### 2026-12-30: full suites and browser runs take turns with the rest of the Mac
- Decision: `test`, `test:coverage`, `test:e2e` and `test:smoke` run through `scripts/queued.sh`, the Mac's queue (one heavy job at a time, 4 workers, limits doubled for the low priority). In CI it only runs the command.
- Reason: the user's canon, `~/.claude/rules/one-heavy-job.md`.

### 2026-12-31: what was new on one reload is plain on the next
- Context: colors compared with the last Done Reviewing, so a review with many small rounds never cleared them (137 changes colored, one or two of them new).
- Decision: the page colors against the document as the reader last saw it, kept per document in `document-seen/`, apart from the review-round snapshot that restore uses. `--since last-review` keeps the old comparison.
- Decision: the page confirms a load after one second on screen with its colors showing, and only with the reader at it: window focus, or their pointer, wheel or keys. Automated browsers never confirm, and no read (CLI, MCP, API) does. Reason: Orca reports every background tab as `visible`, so visibility alone would have used up colors nobody saw.
- Decision: the reader's own edits travel with each save, merged into what they had seen. Where an edit and an unseen outside change touch the same words, it stays colored: a change is never hidden to avoid a false one.
- Decision: `install:fork` marks its tab reloads as automatic (`sessionStorage`), and the page keeps the colors that were on screen. An Orca restart cannot be told apart from opening the document, so it counts as a load.
- Decision: code view shows no colors, and a page opened with `--since` colors a different comparison, so a load seen only there does not count.
- Decision: Done Reviewing starts a clean round from what the page showed; an outside edit it had not loaded is still new on the next load.
- Reason: the user's request, 2026-12-31 ("if that was new on a previous reload, stops being new").
- Source: `packages/app/src/seen-baseline.ts`, `packages/app/src/load-in-view.ts`, `packages/server/src/document-seen.ts`

### 2026-12-31: what the reader writes is plain text, and the server remembers it was theirs
- Context: every document opened in Suggesting, so the user's own edits came back as suggestions on every reload.
- Decision: a document with no saved mode opens in Editing. A saved mode still wins. The website's preview keeps Suggesting, since it shows what suggesting is.
- Decision: on a reload the reader has seen (same signal as the colors), their own pending suggestions go into the text, unless the document was left in Suggesting. Only `by: user` counts as theirs: an unsigned suggestion is somebody else's, since the page always signs. So the page reads, shows and saves an unsigned one as `AI`; it used to sign it `user`, which the next reload would have taken in.
- Decision: a suggestion of theirs with comments waits while accepting it would lose something: a comment they have not seen on an earlier load, or a last word of theirs nobody answered.
- Decision: accepting them stays out of the undo history, and does not run on the reload `install:fork` makes nor in an automated browser.
- Decision: the server records what the page saves with the reader at it, block by block, in `hand-edits/`: `roughdraft changes --by-user`, the MCP's `byUser`, and `handEdits` in the Done Reviewing event. `--since last-review` was not enough: it mixes in the agent's edits, and Done Reviewing empties it right when the agent reads.
- Decision: `unanswered` does not list these edits. They are final text and ask for no answer. Suggestions still pending are listed as before.
- Reason: the user's request, 2026-12-31 ("this changes should also get accepted from reload to reload and stop showing up as suggestions when im the one writing it").
- Source: `packages/app/src/own-suggestions.ts`, `packages/app/src/seen-baseline.ts`, `packages/server/src/hand-edits.ts`
