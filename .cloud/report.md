# HTML review pages as first-class reviews: report

Branch `cloud/unify-build-rd`. Nothing was installed, merged or published.

## Result

An HTML page with its own local server is now reviewed like a Markdown document: same window, same "I'm done" button, same `open` / `watch` / `unanswered`. All six steps are built and tested. `pnpm check` passes. The full browser suite passes except one test that already failed on `origin/main` before any change (`stale-write.spec.ts:244`).

The contract is built as amended (v1.1). The amendment arrived before any code of the parts it changes was committed, so nothing had to be migrated.

## What changed

1. **The two holes.** Any web page could send requests to `/api/...`; now a request from another origin gets 403, on every `/api` route. A local HTML file opened from a Markdown link ran with Roughdraft's own rights; it now runs in a sandbox.
2. **Rounds on disk**, `<stateDir>/page-rounds/<hash of the path>.json`, and `roughdraft result`.
3. **`open`, `watch`, `status`, `unanswered` and the MCP tools** accept a page. Commands about comments refuse one with a clear message. `watch` on a wrong path no longer crashes.
4. **The tab**: a bar above the page with the hint, the state line and the button. Finished reviews close after 3 s, Markdown included.
5. **A page that cannot be shown** (server down, or it refuses to be framed): one sentence and "Try again" in the tab, and the same sentence on stderr from `open` and `tabs add`.
6. **Docs**: ADR 0001 and 0004, README, help text, the UI screenshot guide.

## Commands as built

```text
roughdraft open <page.html> --backend <url> [--new-round] [--no-focus] [--now] [--no-watch] [--timeout S] [--json]
roughdraft tabs add <page.html> --backend <url> [--new-round] [--no-focus]
roughdraft result <page.html> --state saved|partly-saved|not-saved [--line TEXT] [--answer-file PATH] [--keep-open] [--json]
roughdraft watch <page.html> [--json] [--replay] [--timeout S]
roughdraft status <page.html> [--json]
roughdraft unanswered [<path-or-dir>...] [--json]
```

- `watch` prints `{"path","round","state","line","answerFile","at"}` and exits 0. On a timeout with `--json` it prints `{"path","timedOut":true}` and exits 1.
- `result` exits 0 when recorded, 1 when Roughdraft is not running or no open round takes it, 2 on wrong usage.
- `unanswered --json` lists a page as `{path, id: "round:1", kind: "page", author: null, at, ageMinutes, anchor: <title>, text: <state>}`.

## Messages as built

| From | Message |
| --- | --- |
| page | `{type:"roughdraft:page-ready", version:1, canFinish, hint?}` |
| host | `{type:"roughdraft:host-ready", version:1}` |
| host | `{type:"roughdraft:finish"}` |
| page | `{type:"roughdraft:working"}` |
| page | `{type:"roughdraft:finish-failed", reason}` |

These are the contract's shapes, unchanged. `host-ready` is also sent for a view-only page, so the page hides its own button there too.

## Where the contract left room

- **`dismissed` and `watch`.** As the contract says, `watch --replay` answers at once only for `saved` and `partly-saved`. So a page closed between `open --no-watch` and the start of `watch` is not reported. Plain `open`, which waits by itself, does not have this gap.
- **Closing the tab while saving** does not record `dismissed` at once: the result wins if it comes. `dismissed` follows only after 30 s of silence.
- **Closing the whole browser window** is not recorded as `dismissed`, only the X of a tab is. The round stays open and `unanswered` lists it.
- **A second result.** `partly-saved` can be replaced by a later `saved`. A `saved` round takes no more results.
- **A view-only `open` does not wait**: there is nothing left to finish.
- **Pages that do not speak the protocol** keep their own button, with no bar. `result` works for them too.
- **The Markdown button** still reads "Approve" while the document is unchanged; a page's button always reads "I'm done".
- **The line** is cut at 300 characters. `<stem>-status.json` and its 120 characters belong to the page server and are not in this repo.
- **Extra setting:** `ROUGHDRAFT_PAGE_ANSWER_TIMEOUT_MS` changes the 30 s.

## A change that may be noticed

Without `ROUGHDRAFT_TOKEN`, the API now also refuses requests that reach it under a host name other than localhost (a protection against DNS rebinding). IP addresses still work. Someone who opens Roughdraft through a machine name must set the token.

## Try it by hand

Save this as `demo.mjs`. It is a minimal page server.

```js
import { execFile } from "node:child_process";
import { writeFileSync } from "node:fs";
import { createServer } from "node:http";
const page = process.argv[2]; // the .html file's path
const html = `<title>Demo</title><label><input type=checkbox id=a> Option A</label><button id=b>Save</button><script>
const say = (m) => parent !== window && parent.postMessage(m, "*");
const ready = () => say({ type: "roughdraft:page-ready", version: 1, canFinish: a.checked, hint: a.checked ? undefined : "Pick an option" });
a.onchange = ready; ready();
onmessage = async (e) => {
  if (e.source !== parent) return;
  if (e.data.type === "roughdraft:host-ready") b.hidden = true;
  if (e.data.type === "roughdraft:finish") {
    say({ type: "roughdraft:working" });
    const r = await fetch("/answer", { method: "POST", body: String(a.checked) });
    say(r.ok ? { type: "roughdraft:working" } : { type: "roughdraft:finish-failed", reason: "the server refused" });
  }
};</script>`;
writeFileSync(page, html);
const server = createServer((req, res) => {
  if (req.method !== "POST") return res.setHeader("Content-Type", "text/html").end(html);
  req.resume().on("end", () => {
    res.end("ok");
    const args = ["result", page, "--state", process.argv[3] ?? "saved", "--line", "1 choice stored."];
    execFile(process.env.ROUGHDRAFT_CLI, args, (_error, out, err) => console.log(out || err));
  });
});
server.listen(0, "127.0.0.1", () => console.log(`http://127.0.0.1:${server.address().port}/`));
```

```bash
export ROUGHDRAFT_CLI="$PWD/packages/server/bin/roughdraft.mjs"   # after `pnpm build`
node demo.mjs /tmp/demo.html              # prints a URL; add partly-saved or not-saved to see those
node "$ROUGHDRAFT_CLI" open /tmp/demo.html --backend <that URL>
```

Run this way in the build session (built CLI, headless browser, `partly-saved`), it showed the hint, then "Partly saved: 1 choice stored.", and `watch --replay` returned that state.

## Not done, not tested

- macOS and Orca: nothing here could run there. `--no-focus` with Orca tabs is covered by unit tests only.
- The real page servers: only the fixture (`packages/app/e2e/page-server.ts`) and the demo above were used.
- `pnpm test:e2e` as committed could not run: the Playwright version the repo pins does not find its browser in this machine. The same tests ran with the installed Chromium through a local config that is not committed.
- Roughdraft's own pages can still be framed by another site (clickjacking). Refusing that could break existing embeds, so it is left as it was.
- `packages/app/e2e/stale-write.spec.ts:244` fails, before and after this work.
