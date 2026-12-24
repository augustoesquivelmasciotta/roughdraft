# Independent review of the hosted review pages branch

Reviewed: `git diff origin/main...a4bb8b0`. Fixes are on `cloud/unify-check-rd`. The build session's own report is this file at `a4bb8b0`.

**Verdict: I would land it with these fixes, not without them.**

## Proven bugs, all fixed

Each one has a test that failed before the fix. Line numbers are those of `a4bb8b0`.

| # | Where | What the user would see | Fix |
| --- | --- | --- | --- |
| 1 | `packages/server/src/network.ts:37`, used by `request-guard.ts:35` and `tab-pages.ts:46` | A web site on a domain such as `127.evil.example`, pointed at this computer (DNS rebinding), passed the /api protection: it could read files and finish reviews. Such a domain was also accepted as a page's `--backend`. | `99a5627`, test for the backend in `08ed4d2` |
| 2 | `packages/server/src/page-rounds.ts:234` | You press "I'm done", the page's server is slow, the tab says "no answer from the page" and you close it. The result `saved` that came later was refused, the round stayed `dismissed`, and the page would be asked again. | `1e40128` |
| 3 | `packages/server/src/page-rounds.ts:270` | You press "I'm done" and close the tab while it saves; the save then fails. The round became `not-saved` with no tab, and `watch` never returned. It is now `dismissed`, with the reason as its line. | `1e40128` |
| 4 | `packages/server/src/review-watch.ts:153` | The server restarts during the first poll of a page's `watch` and the result is recorded before the watch reconnects: the watch never saw it. This applies to the MCP watch, and to the CLI when `ROUGHDRAFT_WATCH_RECONNECT_SECONDS` is set. | `649cef3` |
| 5 | `packages/app/src/HtmlTab.tsx:143` | The finish button stayed enabled until Roughdraft answered, so a double press told the page to send its answer twice. | `357f21e` |
| 6 | `packages/app/src/TabWindow.tsx:419` | An agent reopens a just-finished document or page with `--no-focus` during the 3 s: it is told "Already open", then the tab closes and the agent waits for a review nobody sees. | `8d2e6e9` |
| 7 | `packages/server/src/index.ts:1979` | A page tab from before the update has a server but no round. The page hides its own button and every press of "I'm done" fails with "the page has no round". | `05bcc58` |
| 8 | `packages/app/src/TabWindow.tsx:530`, `tab-windows.ts` | You close the last tab, `watch` returns `dismissed`, and the agent opens the page again within 10 s: the server gave it to the closed window, so nothing appeared. The cause is older than this branch, but returning on `dismissed` makes it likely. Inside Orca the visible-tab check already avoids it. | `373ca5e` |

Fix 8 is the largest: a window with no tabs left now tells the server before it closes (`closing: true` on the existing poll), and stays if a document arrived in the meantime.

## Unproven, or left as they are

- **`watch` after a server restart, default CLI.** It exits with "restart watch". A new `watch` without `--replay` does not report a result recorded in between. That is what the contract says; callers should restart it with `--replay`.
- **DNS rebinding when `ROUGHDRAFT_TOKEN` is set.** Any host name is then accepted, and most of `/api` does not ask for the token. An existing test requires accepting any name, so closing this is a design decision.
- **Plain http on a network address.** Browsers send no `Sec-Fetch-Site` there and no `Origin` on a simple GET, so another site could trigger `GET /api/open-requests/poll`. From reading only; it needs the token set-up.
- **Symlinks.** Rounds are keyed by the path as given. If a page server calls `result` with `/private/tmp/x.html` for a page opened as `/tmp/x.html`, it is refused with exit 1. From reading only.
- **Typing during the 3 s before a markdown tab closes.** Autosave waits 0.5 s, so the last keystrokes could be lost. `main` had the same gap with 1.2 s. Not reproduced.
- **Closing the whole window with its X** and opening again within 10 s can still reach the closed window. Fix 8 covers only a window whose last tab closed.
- **Two copies of one window** (a duplicated browser tab): closing the page in one records `dismissed` while the other still shows it. A finish from the other copy is still accepted.
- No way past the postMessage checks was found, and no other blocked caller beyond the one the build report names (a machine name without a token).

## Checks

| Command | Result |
| --- | --- |
| `pnpm check` | exit 0: 65 + 696 + 557 = 1318 tests passed, build and packaging passed |
| `page-review.spec.ts` | 10 of 10 passed |
| Full e2e suite, two shards side by side | 127 passed, 1 skipped, 1 failed (`stale-write.spec.ts:244`) |
| `stale-write.spec.ts:244` on `origin/main` | fails there too, with the same error |
| Built CLI: `open`, `watch`, kill and restart the server, `result` (with `ROUGHDRAFT_WATCH_RECONNECT_SECONDS=60`) | before: `watch` timed out; after: it returned `saved` |
| Built server, `Host: 127.evil.example` | before: 200; after: 403 |

The browser tests ran with the installed Chromium through a config that is not committed, because the pinned Playwright version does not find its browser here.

Not tested: macOS, Orca and the real page servers.
