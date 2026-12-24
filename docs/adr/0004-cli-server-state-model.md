# 0004: CLI Server State Model

## Context

The CLI starts or reuses a local server so `roughdraft open <file.md>` works without manual process management.

## Decision

The server state file records the managed background process, port, URL, and start time. The CLI should reuse healthy managed servers, recover from stale state, and avoid claiming ownership of unrelated processes unless explicitly requested.

## Consequences

State handling must remain deterministic and testable. Stale-write protection and local-file boundary checks belong in the core server path.

## Clarification (2026-12-20): One Server, Never a Second

On 2026-12-20 four servers ran at once from one install (ports 7373 to 7376). A busy server (dozens of watchers) answered a status request later than the CLI's 750 ms timeout; the CLI read that as "no server", deleted `server.json` and started another on the next free port, whose record then replaced the first. Every `watch` without `--state-file` listened on the newest server and missed comments typed in tabs served by another.

The decision: a command never starts a server while one may be running.

- A recorded server whose process is alive is reused, or, if it does not answer after repeated, longer attempts, the command fails with an error. `server.json` is removed only when its process is gone, its port answers as something else, or it belongs to another checkout; never because one request was slow.
- With no recorded server, the CLI looks for a Roughdraft server of the same install on the preferred port and the 26 after it (7373 to 7399) and reuses the first. A discovery port that holds a listener which does not answer stops the command with an error.
- Starting takes a lock next to the state file (`server.json.lock`, a directory, stale after 60 s) and looks again inside it, so commands launched together start one server.
- The server is started from the filesystem root. It is not limited to a project directory: every request carries its own `projectPath`.
- `watch`, `open`, `changes`, `mode` and `tabs add` use the server whose tab list names the document, and the managed one otherwise. An explicit `--state-file` or `--state-dir` is a choice of server and skips that lookup.
- A watch ends with an error, at once, when its server dies or restarts or `server.json` stops naming it; `--timeout` always ends it.

## What This Explicitly Does Not Mean

The state file is not a project database, collaboration backend, sync system, or persistent document model.

## Clarification (2026-04-30): Remote Document Sessions

Remote document mode (see `docs/plans/2026-04-30-001-feat-remote-document-mode-plan.md`) introduces in-memory session state on the server: a map of registered remote-document sessions, each holding a CLI-supplied markdown file's bytes for the lifetime of the SSE connection.

This state is **deliberately not persisted in the state file**. Sessions live only in the running server process and are evicted on disconnect or server restart. The state file's role — managed background process, port, URL, start time — is unchanged. Treating remote-document sessions as transient in-memory state preserves the boundary above: the state file does not become a document model just because the server now hosts other machines' edits.

### Trust model and `ROUGHDRAFT_TOKEN`

The hosted Roughdraft is a write-capable peer for every connected CLI: a PUT to a session causes the CLI on the source machine to atomically rewrite the registered file on disk. Loopback-only deployments can rely on the OS for trust, but the moment the server binds to a non-loopback host (e.g. `ROUGHDRAFT_BIND_HOST=0.0.0.0` for Tailscale access), anyone reachable on that interface can register, read, or PUT.

The mitigation is a shared bearer token, `ROUGHDRAFT_TOKEN`:

- The server reads `ROUGHDRAFT_TOKEN` at startup. When set, all `/api/remote-document/*` endpoints require it (Authorization: Bearer header, or `?token=` query for the SSE endpoint specifically since `EventSource` can't set headers).
- `createServer()` refuses to bind to any non-loopback host without a token, returning a clear actionable error before listening.
- The CLI sends the same token via `Authorization: Bearer` on its register POST and SSE GET, and surfaces a 401 explicitly (suggesting the user set `ROUGHDRAFT_TOKEN`).
- The viewerUrl printed by the CLI includes `?token=...` so the browser tab can authenticate. The frontend forwards the token as a header on fetches and as `?token=` on the EventSource.

Loopback-only deployments stay back-compatible: no token required, no behavior change. The token is the contract that lets non-loopback deployments be safe; the secure-by-default startup guard is the contract that lets us ship the feature without expecting users to read documentation before exposing the endpoints.

## Clarification (2026-11-28): Tab Windows and the Batch Queue

Roughdraft shows review documents as tabs of one window (see `.context/roughdraft-tabs-plan.md`, Part C). The server keeps two kinds of state for it, and neither makes the state file a document model.

- **The window registry is in memory**, like remote document sessions: each tab window reports its tabs on every poll (`POST /api/tab-windows/poll`), and a window that stops polling is forgotten after a few seconds. It is empty after a restart until a window polls again, and a reloaded window re-registers itself from its URL.
- **The batch queue is a separate small file**, `<stateDir>/tab-queue.json`, written atomically (temp file and rename). It holds only paths, labels, times and the Orca target a queuing CLI saved (`{ batchOpenedAt, queued: [{ path, label, queuedAt, orcaTarget? }] }`), so a document waiting for the next batch survives a server restart and its release timer is re-armed at start. It stores no document content, review state or window layout, and `server.json` (the managed process record) is unchanged.
- **HTML tabs' servers** are one small file, `<stateDir>/tab-pages.json` (`{ "<page path>": "<backend URL>" }`, private to the user because the URL carries the page's token), so a queued tab, a reloaded window and a restarted server still know where an HTML page loads from. Roughdraft never proxies it: the frame is the page's own server, on loopback only and never Roughdraft's port. A page with none is served by `GET /api/tab-page` under a CSP sandbox with no network.
- **The editing mode of each document** is one small file per document under `<stateDir>/document-modes/` (`{ documentPath, mode }`), read and written by the page, `roughdraft mode` and the MCP `roughdraft_document_mode` tool, so a reload opens the document as it was left. It holds no document content.

## Clarification (2026-12-24): Page Rounds, and Who May Call the API

**The rounds of HTML pages** are one small file per page under `<stateDir>/page-rounds/`, named by a hash of the page's absolute path, so `x.md` and `x.html` never share one and nothing is written next to the page. A file holds the current round, the earlier ones, how the last one ended and a sequence that grows with every change. The sequence is on disk because a `watch` must be able to go on after a server restart. The file holds no answer and no page content, only the state, one line and the answer file's path.

- Reopening goes on with the same round; only `--new-round` adds one. A finished round is view-only.
- `saved` and `partly-saved` come only from `POST /api/page-round/result`, which refuses every request a browser sends, Roughdraft's own pages included. The tab window can report a press, a failure, a sign of work and a closed tab.
- A press that nobody answers becomes `not-saved` 30 s after the last sign of work. It is worked out when the record is read, so it also holds across a restart. A later result replaces it.
- A tab closed by the reviewer is `dismissed`; one closed by a command is not. A tab closed while its answer is being saved waits for the result, and is `dismissed` only when none comes.

**The API refuses other origins.** The server listens on loopback without a password, and any web page can send requests there. Every `/api` route now refuses a request whose `Sec-Fetch-Site` or `Origin` names another origin, and, without `ROUGHDRAFT_TOKEN`, one whose `Host` is a name other than localhost (DNS rebinding). Only the two routes that serve a file for a frame or an image can be loaded from elsewhere, and what they serve runs in a sandbox. Requests with no browser headers, such as the CLI's, pass: a process of the user can already read the files. This is a check of where a request comes from, not of who sends it.
