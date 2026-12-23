# One review system instead of two: what Roughdraft can do (2026-12-23)

**Answer: from this repo I found no good reason for two systems.** Roughdraft can already show an interactive page, and its button already works: the page's own server does the work and the page shows the result. What is missing is that Roughdraft never learns the outcome. For HTML there is no done, no saved / not saved, no `watch`, no follow-up and no automatic close.

**Recommendation:** Roughdraft becomes the one place, the one done signal and the one set of commands. The script that creates tasks or moves events stays a separate process that reports its result to Roughdraft. Roughdraft itself should not run those scripts.

Paths are short: `server/` = `packages/server/src/`, `app/` = `packages/app/src/`. **[ran]** = I also checked it on a built server with a real headless browser or the real CLI. The rest is from reading the code.

## 1. What this side does today

| Capability | Markdown | HTML page |
|---|---|---|
| Open | `roughdraft open`, several files, batch queue | Only `roughdraft tabs add page.html [--backend <url>]`, always at once (`server/cli.ts:3725-3734`). `open` refuses it **[ran]** (`server/cli.ts:2063-2074`). The HTTP API can queue it (`server/index.ts:1825-1908`); no command does. The MCP tools open `.md` only (`server/mcp.ts:499-501`, `533`, `748-753`). |
| Show, page **with** its own server | n/a | The frame loads straight from that server. Scripts, forms, storage and calls to its own `/api/...` work **[ran]** (`app/TabWindow.tsx:124-139`). The URL must be plain http on this machine and not Roughdraft's port (`server/tab-pages.ts:35-50`). |
| Show, page **without** a server | n/a | Roughdraft serves the file in a sandbox: scripts run, but `fetch`, form posts and storage are blocked **[ran]** (`server/tab-pages.ts:19-23`, `server/index.ts:1802-1823`). Images and scripts beside the file are not served (`README.md:51`). |
| Answer controls | Comments, suggestions, tick boxes | Whatever the page draws. Roughdraft has no comment layer for it (`server/tab-pages.ts:4-8`). |
| Save | Autosave to the file, with a conflict check (`server/index.ts:1034-1080`) | The page's own server only. Roughdraft stores nothing. |
| Confirm saved | Save state, and `<name>-status.json` after done (`server/review-status.ts:20-42`) | Only inside the page **[ran: the page showed the server's reply]**. The tab list cannot show it. |
| Done button | "I'm done", shown once an agent watches (`app/DocumentWorkspace.tsx:1049-1056`) | None. The page's own button means nothing to Roughdraft. |
| Close by itself | 1.2 s after a delivered done (`app/TabWindow.tsx:35`, `294-317`) | Not after done. A script can close it: `roughdraft tabs close page.html` took 1.9 s **[ran]** (`server/tab-windows.ts:555-576`). |
| Wait from a script | `roughdraft watch`, `open --loop`, MCP | No. `watch page.html` stops with an uncaught error **[ran]** (`server/cli.ts:3076`), and the API answers 404 **[ran]** (`server/index.ts:664-667`). |
| Follow-up | `roughdraft unanswered`, `reply` | No **[ran]** (`server/unanswered.ts:294`, `server/cli.ts:4182-4185`). |
| Replay | `watch --replay`: last 100 events, in memory, lost on restart (`server/review-events.ts:95`, `105`) | No. |
| Ids | Comment and suggestion ids; a tick gets a hash (`server/unanswered.ts:21`) | None. The tab is known by its file path only. |
| Auth / token | None on this computer; a token only for remote documents (`server/index.ts:569-597`) | The page server's token stays in its URL, kept in a private file (`server/tab-pages.ts:56-86`) and left out of `GET /api/tabs` (test: `server/tab-pages.test.ts:82`). |
| Opened by a scheduled job, nobody there | Queued on disk and survives a restart; a failed open goes back in the queue (`server/tab-windows.ts:614-639`) | `tabs add` skips the queue. If no window really opens, the tab is forgotten after 30 s and is not queued **[ran]** (`server/tab-windows.ts:22`, `690-694`). |

Also true today:
- The list shows the page's `<title>` and the blocking mark from the `review-batch` ledger (`server/tab-metadata.ts:125-168`).
- Roughdraft remembers the page's server across its own restart, and a new `tabs add --backend` reloads the open tab (`app/TabWindow.tsx:340-343`; the repo's e2e test passes).

### Could it host a page whose button creates tasks or moves events and shows the verified result?

**Yes, today, for the page itself**, using `--backend`. I ran a stand-in: click, the page's server answers, and the page shows "verified 3" inside the tab. No real task or calendar was touched. Around it, everything in section 2 is missing.

## 2. What it cannot do that the other side needs

1. **Learn that a page is done.** The tab window accepts messages only from Roughdraft's own origin (`app/tab-protocol.ts:22-23`), and a page has another origin. A done message sent by a page was ignored **[ran]**. The event endpoint takes `.md` only (`server/index.ts:821-823`).
2. **Carry "saved / not saved".** A tab reports only `done` and `openThreads` (`server/tab-windows.ts:49-55`). The done event has comment counts, with no place for answers or results (`server/review-events.ts:4-26`).
3. **Tell finished from dismissed.** The X and a finished review both just remove the tab; the `_finished` flag is unused (`app/TabWindow.tsx:277`).
4. **Wait for, replay or follow up a page.** See the table. Events live in memory, which is too weak for something that moves calendar events.
5. **Notice a dead page server.** The saved URL is trusted without a check (`server/index.ts:1942-1946`). With the server stopped, `tabs add` said "added" and the tab had no page and no Roughdraft message **[ran]**.
6. **Say why a page is blank when it forbids framing.** A server sending `X-Frame-Options: DENY` gives an empty tab **[ran]**. Links in markdown already have that check (`server/link-frame.ts:55-78`); tabs do not use it.
7. **Queue a page with the normal batch from the CLI** (`server/cli.ts:3734`).
8. **Protect its own API well enough for actions.** Two problems exist now, before any unification:
   - **A page from another origin can finish a markdown review.** A plain cross-origin POST to `/api/review-events` was accepted; the waiting `watch` returned done and the status file said `done: true` **[ran]**. The path is read from the URL and there is no origin check (`server/index.ts:656-662`, `821-871`).
   - **A local HTML file opened from a markdown link gets full access to Roughdraft's API.** It runs with Roughdraft's own origin and no sandbox **[ran]** (`app/LinkSplitView.tsx:268-279`, `server/index.ts:1672-1688`). The same file opened as a tab is isolated.

## 3. Reasons to keep two systems

**Real:** none that justifies two places, two ways to answer or two sets of commands. Two real limits shape the design:
- **The script that acts must stay outside Roughdraft.** Roughdraft has no token on this computer and the holes in 2.8, so a "run this command" endpoint would be unsafe. This separates processes, not what the reviewer sees.
- **Text review and action forms are different documents.** Comments suit text; pickers and an Apply button suit actions. Both can be tabs of one window with one done signal.

**Look real, but are not:**
- "HTML pages need their own server and token": the tab already loads from that server with its token.
- "Roughdraft cannot show the verified result": the page shows it inside the tab.
- "`watch` and follow-up are markdown only": missing code, not a conflict.
- "Meeting pages cannot wait for a 2-hour batch": `tabs add` already skips the queue.
- "A Roughdraft failure would block everything": the page's own URL still works directly.
- "HTML has no comments": action pages need answers; add a text box where a remark is useful.

## 4. Smallest design that gives one system

One record per page round, kept on disk by Roughdraft: page path, round id, state, answers, results per item, times. States: `open`, `saving`, `saved`, `partly saved`, `not saved`, `dismissed`.

1. A script runs `roughdraft open page.html --backend <url>`.
2. The reviewer presses the page's one button.
3. The page's server acts, checks the result, and reports it with `roughdraft result page.html ...`. The report comes from the server, never from the browser page, so a page cannot claim a save that did not happen.
4. The tab shows the state. `saved` closes it; `partly saved` and `not saved` keep it open with the reason.
5. `roughdraft watch page.html` returns the same record, also later or after a restart.

| Order | Change here | Size |
|---|---|---|
| 1 | Close the two holes in 2.8: refuse changes from other origins; serve local HTML links in the same sandbox as tabs | Small |
| 2 | The record on disk, a `result` command and its endpoint; a repeated report with the same round id changes nothing | Medium |
| 3 | `watch`, `--replay` and the MCP tools accept `.html` and read the record | Medium |
| 4 | Tab states saved / partly / not saved; close only on `saved`; X means `dismissed` | Small to medium |
| 5 | `open` accepts `.html` with `--backend`, uses the queue, and re-queues a tab nobody saw | Medium |
| 6 | Clear message for a dead or unframeable page server, checked when the tab is shown | Small |
| 7 | `unanswered` also lists pages that are `not saved`, `partly saved` or answered with no result | Small to medium |
| 8 | Update ADR 0001 and 0004: both describe a markdown-only tool with no stored review state | Small |

Items 1 to 4 are enough to move one page as a trial. Move the rest after 5 to 7.

**Watch out for:**
- Installing the fork reloads the Orca tabs (`scripts/install-fork.sh:111-132`), so half-filled answers are lost unless the page saves drafts.
- Browser drafts belong to the server's address. A page server on a new port each time will not find its old drafts.
- `x.md` and `x.html` in one folder would share `x-status.json` (`server/review-status.ts:21-24`). The new record needs the full file name.
- The 1.2 s before a finished tab closes is too short to read a list of created tasks.

**Not in the smallest design:** removing the per-page servers. Roughdraft could later pass answers to a waiting script and send the result back, but every page's code would change and the reviewer would see no difference.

## 5. Open questions

1. Does `lib/review_page` allow framing, and does it check `Origin`, `Host` or cookies? The frame's top page is `localhost:7373`.
2. Does its server stop after Apply? If so, it must report first, and a reloaded tab will be blank.
3. Is its port fixed? That decides whether drafts survive.
4. Can its actions be repeated safely after a partial failure? Roughdraft can store a round id, but only the script can avoid duplicate tasks.
5. Do any pages need to stay open after Apply, or take a second Apply?
6. Does `review-batch` accept `.html` paths and read a result other than `<name>-status.json`? Here I only see Roughdraft reading its ledger.
7. How do scheduled jobs open pages today: do they wait for the reviewer, or open them on screen at once?
8. Decision for the user: after `saved`, should the tab close by itself or stay until the result has been read? My suggestion: close when all went well and the page has nothing to read, otherwise stay.

## What I did not read or test

- Not available here: the claude-globals repo (`lib/review_page`, post-weekly, pre-weekly, events, commitments, nest-tasks, workspace-cleanup), `review-batch`, `roughdraft-focus`. What I say about them comes from the task text.
- Not tested: macOS, Orca tabs, a phone, real tasks or calendars, a real scheduled job.
- Read only in part: `server/cli.ts`, `server/mcp.ts`, `server/orca.ts`, `app/DocumentWorkspace.tsx`. Not read: most of the markdown editor and `packages/rfm`.
- The size estimates come from reading the code; nothing was prototyped.
