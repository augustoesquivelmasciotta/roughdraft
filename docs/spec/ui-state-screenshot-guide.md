# Roughdraft UI State Screenshot Guide
This file is a reusable checklist for capturing Roughdraft's major UI states. It is meant to support periodic visual review, not to replace automated tests.
## Screenshot Folder Convention
Put each run in a timestamped directory:

```bash
mkdir -p .context/ui-state-screenshots/$(date +%Y%m%d-%H%M%S)
```

Use filenames that sort by product area, viewport, and state:

```text
01-home-desktop.png
01-home-mobile.png
02-home-install-dialog.png
03-home-workflow-stage-1.png
04-preview-rich-review-rail.png
```
## Starting The App
For route-only states, the Vite app is enough:

```bash
pnpm --filter @roughdraft/app dev -- --host 127.0.0.1 --port 5173
```

Useful URLs:

```text
http://127.0.0.1:5173/
http://127.0.0.1:5173/roughdraft-flavored-markdown
http://127.0.0.1:5173/preview
http://127.0.0.1:5173/preview?editor=code
http://127.0.0.1:5173/preview?editor=rich-text
```

For local file backend states, use the worktree-specific CLI wrapper:

```bash
worktree_root="$(git rev-parse --show-toplevel)"
worktree_name="$(basename "$worktree_root")"
roughdraft_cmd="roughdraft-dev-$worktree_name"

command -v "$roughdraft_cmd" >/dev/null || pnpm dev:install-cli
"$roughdraft_cmd" start
"$roughdraft_cmd" open "$worktree_root/.context/ui-state-fixtures/review.md" --print-url --no-open --no-watch
```
## Fixture Documents
Create these under `.context/ui-state-fixtures/` when a capture run needs stable local-file states.
### Plain Document
```markdown
# Plain document
Paragraph with **bold**, [link](https://example.com), `inline code`.

- [ ] Task
- [x] Done

| Area | Status |
| --- | --- |
| Intro | Draft |
```
### Review Document
```markdown
# Review document {==Select this sentence==}{>>Root comment<<}{#root} This sentence includes {++clearer wording++}{#s1}. Replace {~~old phrase~>new phrase~~}{#s2} and remove {--dead text--}{#s3}.

---
comments:
  root:
    by: Nora
    at: "2026-04-28T12:00:00.000Z"
  child:
    body: Nested reply
    by: AI
    at: "2026-04-28T12:01:00.000Z"
    re: root
  c1:
    body: Looks good.
    by: Nora
    at: "2026-04-28T12:03:00.000Z"
    re: s1
suggestions:
  s1:
    by: AI
    at: "2026-04-28T12:02:00.000Z"
  s2:
    by: AI
    at: "2026-04-28T12:04:00.000Z"
  s3:
    by: AI
    at: "2026-04-28T12:05:00.000Z"
```
### Fenced CriticMarkup Document
```markdown
# Fenced examples This page should not show a review rail just because examples appear inside code fences. ```text {==example==}{>>comment<<}{#c1} {++inserted++} {--deleted--} {~~old~>new~~} ```
```
## Capture Matrix
| Area | State | How to reach it | Useful selectors | Notes |
| --- | --- | --- | --- | --- |
| App shell | Initial loading | Load any route and capture before backend initialization completes, usually with a route/mock delay | none | Transient; easiest in a mocked route or component harness. |
| Homepage | Desktop | `/` at desktop viewport | `homepage-workflow-storyboard` | Capture first viewport and a lower scroll position where the storyboard is active. |
| Homepage | Mobile | `/` at mobile viewport | `homepage-workflow-storyboard`, `homepage-workflow-scene-list` | Sticky visual is hidden until the workflow heading has scrolled past. |
| Homepage | Install dialog | Click the install CTA | Base UI dialog content | Include the terminal command and close affordance. |
| Homepage | Workflow stage 1 | Scroll storyboard to first scene | `homepage-workflow-terminal`, `homepage-workflow-scene` | User request visible; agent work and popup are hidden. |
| Homepage | Workflow stage 2 | Scroll to second scene | `homepage-workflow-agent-work` | Agent work becomes visible. |
| Homepage | Workflow stage 3 | Scroll to third scene | `homepage-workflow-terminal-command`, `homepage-workflow-popup` | Roughdraft command and document popup are visible. |
| Homepage | Workflow stage 4 | Scroll to fourth scene | `homepage-workflow-review-rail`, `homepage-workflow-comment-highlight` | User feedback appears in the document/review rail. |
| Homepage | Workflow stage 5 | Scroll to fifth scene | `homepage-workflow-handoff-button` | Done handoff button is visible. |
| Homepage | Workflow stage 6 | Scroll to final scene | `homepage-workflow-agent-resume` | Agent resume line and incorporated plan are visible; done button is hidden. |
| Homepage | Update notice | Start app with backend status returning `updateStatus` | update notice component | Best captured with API mocking unless an update is actually available. |
| RFM guide | Default page | `/roughdraft-flavored-markdown` | `rfm-source-editor` | Capture the source editor plus rendered output. |
| RFM guide | Plan review example | Click `rfm-format-example-plan-review` | `rfm-format-example-plan-review` | Default example if already selected. |
| RFM guide | Spec review example | Click `rfm-format-example-spec-review` | `rfm-format-example-spec-review` | Confirms comments/suggestions render in the embedded demo. |
| RFM guide | Writing edit example | Click `rfm-format-example-writing-edit` | `rfm-format-example-writing-edit` | Useful for prose-focused review states. |
| Preview | Rich text default | `/preview?editor=rich-text` | `page-card-rich-text`, `rich-text-editor` | Uses in-memory preview backend and includes a sample anchored comment. |
| Preview | Code editor default | `/preview?editor=code` | `page-card-code`, `markdown-code-editor` | Capture line wrapping, code editor chrome, and rail behavior. |
| Document | Rich/code toggle | Use `document-editor-view-toggle` | `document-editor-view-toggle` | URL changes to `?editor=code` or `?editor=rich-text`. |
| Document | Editing mode | Open mode menu and choose Editing | `document-mode-trigger`, `document-mode-option-editing` | Normal edit behavior. |
| Document | Suggesting mode | Open mode menu and choose Suggesting | `document-mode-trigger` | Selection actions should create suggestions instead of direct edits. |
| Document | Viewing mode | Open mode menu and choose Viewing | `document-mode-trigger` | Editing controls should look non-editable. |
| Document | Mode remembered | Choose a mode, then press Cmd+R; or set it with `roughdraft mode <path> <mode>` and reload | `document-mode-trigger` | The document opens in the mode it was last left in; each document keeps its own. One with no saved mode opens in Suggesting. |
| Document | Save status: saved | Any clean document after autosave | `document-save-status` | Checkmark should sit fixed in the top-left corner and fade out over 2 seconds; accessible label remains `Saved`. |
| Document | Save status: unsaved | Type in a local document before save completes | `document-save-status` | Spinner-only pending state; accessible label is `Unsaved changes`. Transient; often easier with save throttling or network mocking. |
| Document | Save status: saving | Type and capture during autosave | `document-save-status` | Spinner-only pending state; accessible label is `Saving`. Transient; easiest with mocked delayed save. |
| Document | Save status: failed | Force save error | `document-save-status` | Icon-only error state; accessible label is `Save failed`. Use backend/API mocking or a component harness. |
| Document | Changed outside, not shown | Open local file, modify file externally (with or without edits in the browser) | `document-changed-outside-notice` | Quiet `Changed · ⌘R to load` beside the save status; nothing on the page moves, except that agent replies to existing threads join the review rail (`Agent reply shown live`). Saves merge the draft onto the disk version, keeping both. Cmd+R (or a click on the notice) shows the new version. |
| Document | Disk changed | Open local file, delete it externally | `file-conflict-notice`, `file-conflict-action-reload`, `file-conflict-action-overwrite` | Banner title: `File changed on disk`. |
| Document | Save conflict | Edit some words in the browser, then change the same words externally before autosave resolves | `file-conflict-notice`, `file-conflict-action-keep-editing` | Banner title: `Save conflict`; autosave pauses. Actions: `Reload from disk`, `Keep editing with autosave paused`, `Keep my edit`. Changes to different words merge instead, even on one line. |
| Document | Autosave paused | Keep editing after conflict | `file-conflict-notice`, `file-conflict-action-overwrite` | Banner title: `Autosave paused`; no keep-editing action; the last action reads `Keep my edit`. |
| Document | Path and session label | Open a local file with `roughdraft open <path> --label "<session name>"`, or add `&label=<session name>` to the `?path=` URL | `document-location`, `document-path`, `document-session-label` | A line under the header toolbar: the absolute path in monospace, truncated with the full path in its `title`, then `Opened by <session name>`. Capture desktop and a narrow viewport. |
| Document | No session label | Open a local file without `--label` | `document-location`, `document-session-label` | Same line; the session text reads `No session label`. |
| Document | Opened again by another session | Open a local file with `?label=a`, then POST `/api/open-request` with the same `path`, a `url` with `label=b` and `label: "b"` while the tab polls | `document-reopened-notice`, `document-reopened-dismiss` | Sky banner: `b opened this document again`; the copy names the previous session. The tab does not reload; the header now reads `Opened by b`. A disk conflict banner wins the slot while it shows. |
| Document | Agent disconnected | Open a local file while a watcher is connected, then let the watcher go (stop the server and start it again, or end the watch) | `review-watcher-notice`, `review-handoff-button` | The I'm done button stays; under it an amber box `Agent disconnected` saying the agent has to run `roughdraft open` again (a watch whose server went away or restarted exits with an error instead of reconnecting). Appears after about 6 s without a watcher. |
| Document | Server unreachable | Open a local file while a watcher is connected, then make `/api/review-events/status` fail | `review-watcher-notice` | Amber box `Roughdraft server unreachable`; edits stay in the tab. |
| Document | Review handoff idle | Open a local file while a watcher is connected | `review-handoff-button` | Header text: `Agent watching`. |
| Document | Review handoff comment popover | Open a local file while a watcher is connected, then click the handoff dropdown trigger | `review-handoff-comment-trigger`, `review-handoff-comment-popover`, `review-handoff-overall-comment` | Capture the split handoff control and textarea with `Overall comment` placeholder before submission. `⌘Enter`/`Ctrl+Enter` submits with the comment. |
| Document | Review handoff shortcut | Press `⌘D` (Ctrl+D elsewhere) while a watcher is connected | `review-handoff-button` | Same as clicking the button; the browser bookmark dialog never opens. The button title shows the shortcut. |
| Document | Review handoff sending | Click handoff button while watcher is connected | `review-handoff-button` | Button label: `Sending`. |
| Document | Review handoff sent | Successful handoff in a window that cannot close (an Orca tab, or a regular browser tab), then click `Sent` | `review-handoff-status`, `review-handoff-robots-toy`, `review-handoff-close-window`, `review-handoff-copy-message` | The success popup no longer opens by itself: a delivered handoff closes the window (or tells the tab window to close the tab). It opens from the muted `Sent` button, and by itself only when closing failed. Capture the random completion title, robot toy, primary close button, and fallback copy hint below it. In an Orca tab, Close window asks the server to close the tab. |
| Document | Close window not possible | Successful handoff in a regular browser tab (not an app window, not Orca) | `review-handoff-status`, `review-handoff-close-window-hint` | The window did not close, so the popup opens by itself with the hint: `Close this tab from the tab bar.` |
| Tab window | Document list | Open `/tabs?window=w1&tab=<abs path>&tab=<abs path>…` (ten or more) in a window at least 900px wide while the server runs | `tab-window-panel`, `tab-window-panel-toggle`, `tab-window-tab-<path>`, `tab-window-close-<path>` | A 260px list down the left, one row per document: first H1 (file name without `.md` if none), then a muted folder name. Active row raised; the x shows on hover or focus. No strip. Capture light and dark theme. |
| Tab window | Blocking document in the list | A tab whose H1 or file name starts with `Blocking` or `Bloqueante`, whose front matter says `severity: blocking`, or that `review-batch` holds with severity blocking | `tab-window-blocking-<path>` | Red left edge on the row and a red octagon before the title (the icon also shows in the strip). |
| Tab window | Strip with tabs (list hidden) | With the list open, click the toggle or press Cmd/Ctrl+Shift+E; a window under 900px also starts this way until the list is shown once | `tab-window`, `tab-window-strip`, `tab-window-panel-toggle`, `tab-window-tab-<path>`, `tab-window-close-<path>` | One tab per file name with an x, the toggle at the left, the active one raised, and no counts anywhere in the strip. The choice survives a reload. Only the active tab has loaded its iframe. |
| Tab window | Open threads dot | A tab whose document has unresolved threads | `tab-window-open-<path>` | Small amber dot after the file name; gone at zero open threads. |
| Tab window | Tab delivered | Click Done Reviewing inside one tab while a watcher is connected | `tab-window-done-<path>` | The tab shows a green check for three seconds, then goes away; the next unfinished tab comes forward. No Close window popup. |
| Tab window | Queue not shown | Queue items exist on the server (`roughdraft open` of a new file inside the batch window) | `tab-window-strip` | Nothing in the strip mentions queued documents or how many there are; they appear with the next batch. |
| Tab window | HTML page tab | `roughdraft tabs add <abs>.md`, then `tabs add <abs>.html --backend <URL the page's server printed>`, and click the HTML row | `tab-window-frame-<path>` | The page fills the frame with its own styles, no comment rail. A page that does not speak the host protocol gets no bar and no «I'm done»; its row shows the page's `<title>`. |
| Tab window | HTML page, ready to finish | Open a page that sends `roughdraft:page-ready` (`packages/app/e2e/page-server.ts` is one) | `html-tab-bar-<path>`, `html-tab-finish-<path>`, `html-tab-hint-<path>` | A bar above the page with «I'm done» where a Markdown document has it. With `canFinish: false` the button is faded and the page's hint stands beside it. Capture light and dark theme. |
| Tab window | HTML page, saving | Press «I'm done» and let the page's server wait | `html-tab-status-<path>` (`data-state="saving"`) | «Saving…» beside the button, which is disabled and spins. |
| Tab window | HTML page, saved | `roughdraft result <page> --state saved --line "3 choices stored."` | `html-tab-status-<path>` (`data-state="saved"`), `tab-window-done-<path>` | «Saved. 3 choices stored.», no button, a check in the list. Closes after three seconds; `--keep-open` or a view-only reopening keeps it. |
| Tab window | HTML page, partly saved | `roughdraft result <page> --state partly-saved --line "2 of 3 applied"` | `html-tab-status-<path>` (`data-state="partly-saved"`) | «Partly saved: 2 of 3 applied», no button, stays open. |
| Tab window | HTML page, not saved | `roughdraft result <page> --state not-saved --line "disk full"`, or press «I'm done» and give no sign for 30 s | `html-tab-status-<path>` (`data-state="not-saved"`) | «Not saved: disk full. Try again» (or «no answer from the page»), the button works again. |
| Tab window | HTML page that cannot be shown | Stop the page's server before opening the tab, or let it send `X-Frame-Options: DENY` | `html-tab-problem-<path>`, `html-tab-retry-<path>` | One sentence with the reason and a Try again button in place of the page. |
| Tab window | All done | Deliver or close the last tab | `tab-window-empty` | The window closes itself. Where it cannot (a regular browser tab) the page says `All reviews are done. Close this tab from the tab bar.` |
| Document | Changes highlighted | Open a local file that changed since the last review (or add `&since=<file path or git ref>` to the `?path=` URL) | `change-highlight-controls`, `change-highlight-toggle`, `change-highlight-count`, `change-block`, `change-word`, `change-removed-marker` | Changed words get a tinted background, added and changed paragraphs, list items, table cells and code blocks a colored bar beside them, and a thin red marker sits where something was removed (hover for the removed text). Unchanged text looks normal. Capture light and dark theme. |
| Document | Changes toggle and jump | Click `change-highlight-toggle`, then `change-highlight-next` / `change-highlight-previous` | `change-highlight-toggle`, `change-highlight-next`, `change-highlight-previous`, `change-highlight-count` | Toggle off hides all color and keeps the count (`3 changes`); on shows it again. Next and previous scroll to a change and give it a stronger bar; the count reads `1 of 3 changes`. |
| Document | No changes to show | Open a document that equals its baseline, or has none (first open) | `change-highlight-controls` | No color and no Changes control in the header. A new comment alone is not a change. |
| Document | Review handoff undelivered | Watcher disconnects before handoff | `review-handoff-status` | Popover title: `No agent is watching now`. |
| Document | Review handoff error | Force handoff API error | `review-handoff-status` | Popover title: `Could not notify agent`. |
| Document | Discard changes | Edit a local file, open the file menu (filename in the header) | `document-file-menu`, `document-file-menu-discard-changes` | Last item, below a divider: `Descartar cambios`; hidden while the document equals how it was when the round started. Tooltip: `...también se pierden las respuestas de Claude de esta ronda`. |
| Document | Discard changes, armed | Click `Descartar cambios` once | `document-file-menu-discard-changes` | Label turns red: `¿Descartar todo? Tocá de nuevo`; reverts after 4 seconds, and a second click within that time restores the document. No browser confirm dialog. |
| Document | Discard changes, reload first | Edit a local file, change it externally, open the file menu | `document-file-menu-discard-changes` | Label: `Recargá (⌘R) antes de descartar`; clicking does nothing while the page has not loaded the disk changes. |
| Review rail | Escape closes the open thread | Open a thread (rail or phone sheet), press Escape with no field focused | `document-review-sheet` | Closes the sheet or deselects the thread. A handoff popover, file menu or context menu on top closes first; Escape inside a comment field cancels that field only. |
| Remote | Connected banner | Open with `?session=<id>&token=<token>` and remote capability enabled | `role=status`, `aria-label="Remote session connected"` | Requires remote backend support in `/api/status`. |
| Remote | Disconnected banner | Drop remote session connection | `role=alert`, `aria-label="Remote session disconnected"` | Best captured with backend mocking. |
| Editor | Selection menu | Select text in rich editor | `selection-menu` | Capture formatting buttons and comment/suggestion actions. |
| Editor | Selection menu on suggestion | Select existing suggestion text | `selection-menu-action-accept-suggestion`, `selection-menu-action-reject-suggestion` | Requires review fixture. |
| Editor | Link popover | Alt+click a link or choose Link from selection menu | `link-popover`, `link-url-input`, `link-action-open`, `link-action-delete` | Use the plain fixture link. A plain click no longer opens it. |
| Editor | Link split view | Click a link to a web page that allows framing (e.g. the plain fixture link to example.com), or a link to another `.md` document | `link-split-pane`, `link-split-frame`, `link-split-title`, `link-split-open-tab`, `link-split-close`, `link-split-divider`, `link-split-document` | The document keeps the left half (width remembered after dragging the divider, 25 to 75%) with its scroll position, the clicked link in sight and any unsent comment; the page fills the right half under a header with its title and host, "New tab" and Close. A linked `.md` document opens as a full Roughdraft document in the pane, and links clicked inside it replace the pane instead of nesting. Cmd/Ctrl/Shift or middle click opens a new tab instead. Capture at 1500px wide. |
| Editor | Link split view, page refuses framing | Click a link to a site that sends `X-Frame-Options` or a CSP `frame-ancestors` without our origin (Notion, Substack) | `link-split-pane`, `link-split-blocked`, `link-split-blocked-open` | The pane shows "<host> doesn't allow being shown inside another page." and a primary "Open <host> in a new tab" button; no empty grey frame. While the server checks the headers the pane shows "Loading <host>…". |
| Editor | Context menu | Right-click in rich editor | `editor-context-menu` | Capture comment, suggestion, paste, and paste-markdown actions. |
| Editor | Unrendered block placeholder | A raw block (escaped-pipe table, read-only `<details>`, indented code after a list) whose preview throws or comes out empty; reachable in tests by loading `<div data-markdown-raw-block="…" data-markdown-raw-block-type="table">` with content that sanitizes to nothing | `unrendered-block-placeholder` | A bordered note at the block's position: `<Type> not rendered`, and that the Markdown is kept and the code view shows it. `data-block-type` carries `table`, `details`, `html-comment` or `indented-code`. HTML comments stay hidden by design and never show it. |
| Editor | Raw block deletion refused | In rich text, choose Editing, put the caret at the start of the paragraph right after a read-only `<details>` section (or an escaped-pipe table), and press Backspace; or select across the block and press Delete, type, cut or paste | `unrendered-block-deletion-refused`, `raw-markdown-block` (`data-selected="true"` while the block is the selection) | A note under the block: `Rich text will not delete this <block type>, and will not delete a selection that includes it. Switch to code view to remove its Markdown.` The block stays in the document and on disk; the caret is already past it, so the next character lands and clears the note. A hidden HTML comment shows the note where it sits. Suggesting and Viewing modes never show it. |
| Review rail | Comments | Open review fixture in rich mode | `document-review-rail`, `comment-thread-root` | Thread containers use `data-comment-thread-container="true"`. |
| Review rail | Suggestions | Open review fixture in rich mode | `suggestion-thread-s1`, `suggestion-thread-s2`, `suggestion-thread-s3` | Thread containers use `data-suggestion-thread-container="true"`. |
| Review rail | Draft suggestion | Select text and choose a suggestion action | `draft-suggestion-thread`, `draft-suggestion-editor` | Capture dismiss/cancel/apply actions. |
| Review rail | Endmatter replies | Open a document whose replies live only in YAML endmatter (`re: c1`), with inline attribute or `{#c1}` roots | `comment-thread-c1` | Replies appear under their root thread even though the anchor only names the root. |
| Review rail | Always-visible actions | Open review fixture without selecting a thread | `comment-rail-c1-action-reply`, `comment-rail-c1-action-resolve`, `comment-rail-c1-action-edit`, `comment-rail-c1-action-delete` | Actions are clickable on every thread; no prior selection needed. |
| Review rail | Resolved thread | Click a thread's Resolve action | `comment-rail-c1-resolved-badge`, `comment-rail-c1-action-reopen` | Collapsed to the root comment with a `Resolved` badge and a reply count until the thread is selected. |
| Review rail | Collapsed thread | Open a thread with two or more replies | `comment-rail-c1-action-expand-replies`, `comment-rail-c1-action-collapse-replies` | The root and the newest reply show, with a `Show N earlier replies` toggle; expanded, every reply shows and the toggle reads `Hide earlier replies`. A selected or edited hidden reply opens the thread. |
| Review rail | Approve confirm | Click the check on an agent reply | `comment-rail-c2-approve-confirm`, `comment-rail-c2-action-approve-confirm`, `comment-rail-c2-action-approve-cancel` | The check swaps in place to an inline `Approve` pill with confirm and cancel. |
| Review rail | Approval pending | Confirm an approval | `comment-rail-c2-approval-pending`, `comment-rail-c2-action-unapprove` | `Approved` badge on the reply and a lit check that undoes it; the file is unchanged until I'm done, which resolves the reply's thread. |
| Review rail | Suggestion decision pending | On a suggestion card, confirm Approve, click Reject, or Edit and save | `comment-rail-s1-approval-pending` (`Approved`, `Rejected` or `Edited`), `comment-rail-s1-action-unapprove`, `comment-rail-s1-action-unreject`, `comment-rail-s1-action-unedit` | The card shows the decision with a lit undo; an edit shows the new text. The file is unchanged until I'm done, which leaves plain prose and removes the card. |
| Review rail | New since handoff | Click I'm done, then add an AI reply with a later `at` and reload | `comment-rail-c3-new-badge` | `New` badge on comments by the agent written after the last handoff in this browser. |
| Review rail | Agent reply shown live | Open a document with a comment, then have the agent reply (`roughdraft reply`) while the page stays open | `comment-rail-c2` | A reply by the agent (`by: AI`) to a thread the page shows appears in the rail at once, with `New` when it is newer than the last handoff. The text, the caret and anything being typed stay put, and a save keeps the reply once. A reply alone raises no `Changed · ⌘R to load`; a text change or a new thread written with it raises it and waits for the reload. The code view shows nothing until the reload. |
| Review rail | Whole-document thread | Submit an overall handoff comment, then reload | `comment-thread-c2-document-label` | Document-level comments show at the top of the rail with a `Whole document` label. |
| Review navigator | Open / new counts | Open any document with comments | `review-navigator`, `review-navigator-filter-open`, `review-navigator-filter-new`, `review-navigator-next`, `review-navigator-previous` | Fixed at the bottom right. Starts on `new` when something is new since the last handoff. `⌥⌘↓`/`⌥⌘↑` (Ctrl+Alt elsewhere) navigate. Below 900px it moves into the review sheet while the sheet is open. |
| Review rail | Narrow pane | Open review fixture at 900-1099px wide (for example an Orca tab in a split pane) | `document-review-rail` | The rail stays beside the document with a 16rem width and a 1.5rem gap; 18rem and 2rem from 1100px. |
| Review sheet | Selected thread on a phone | At under 900px wide (phone viewport, or Orca mobile's mobile view), tap a highlight or use `review-navigator-next` | `document-review-sheet`, `document-review-sheet-rail`, `document-review-sheet-close` | No rail below 900px. The selected comment, suggestion or draft suggestion opens in a panel over the bottom of the page, with the navigator and a close button. Capture a comment thread, a suggestion and a new comment draft. |
| Review navigator | All resolved | Resolve every thread | `review-navigator-all-resolved` | Shown with the `open` filter when nothing is left open. |
| Editor | Details block | Open a document with a `<details><summary>…</summary>` block and a blank line after the summary; closed, opened from the triangle or the summary, with a commented list item, and closed again with that comment inside | `details-block` (`data-open`), `details-toggle`, `details-summary`, `details-content` | A bordered box with a triangle and an editable summary; the open body is ordinary rich text (select, comment, suggest, type, tick boxes). Opening or closing never marks the document as changed. A thread anchored in a closed block sits beside its summary, and picking it opens the block. |
| Editor | Read-only details preview | Open a document with a `<details>` shape rich text cannot write back: no blank line after `</summary>`, no summary, indented, other HTML in the summary, or CRLF line endings | `raw-markdown-block` | Rendered read-only and collapsible; HTML comments stay hidden. |
| Editor | Inline video | Open a document with `![Demo](clips/demo.mp4)`, `[demo](clips/demo.mp4)`, a video inside a `<details>` block, and states for a missing file, a file the browser cannot decode (HEVC `.mov`, junk bytes) and a clip still loading | `video-player`, `video-player-media`, `video-player-message` | Each video plays in place with native controls (play, seek, full screen), in a box that never passes the content column and reserves 16:9 until its metadata loads; the first frame shows without playing. The embed form shows its caption (the alt, or the file name) as selectable text under the player, and a comment anchors on it and survives a reload; the link form keeps its text above the player. A missing file shows "Video not found: <path>" and an undecodable one "This browser can't play this video", each with a link to the file. The markdown on disk is never rewritten by viewing. |
| Editor | Folded section | Hover a heading and click its fold toggle | `heading-fold-toggle` | Following blocks up to the next heading of the same level are hidden; the heading shows a `folded` pill. View-only, never saved. |
| Editor | Folded code block | Open a document with a code block longer than 20 lines | `code-block-fold-toggle` | Starts folded with a fade and `Show all N lines`; toggles to `Collapse N lines`. |
| Comment editor | New root comment draft | Select text and choose Add comment | `comment-rail-c1-editor`, `comment-rail-c1-action-save` | Save uses the popover-style button; footer Cancel is absent because the thread trash action dismisses the draft. |
| Comment editor | Root comment editing | Use a comment card edit action | `comment-rail-root-editor` | Comment test IDs follow `comment-${variant}-${id}-...`. |
| Comment editor | Reply editing | Use a reply action | `comment-rail-child-editor` | Useful for nested thread spacing. |
| Code mode | Review rail present | Open review fixture with `?editor=code` | `page-card-code`, `markdown-code-editor` | Confirms code editor and rail can coexist. |
| Code mode | Review rail absent | Open fenced fixture with `?editor=code` | `page-card-code`, `markdown-code-editor` | Confirms fenced CriticMarkup alone does not create review rail. |
| Error/home fallback | Non-Markdown path | Open URL with `?path=/tmp/file.txt` | homepage error message | Copy: `Roughdraft now opens one .md file at a time.` |
| Error/home fallback | Missing/unloadable path | Open URL with invalid markdown path through local backend | homepage error message | Captures load-error homepage variant. |
## Playwright Capture Skeleton
```ts
import { chromium, devices } from "playwright";

const baseUrl = process.env.ROUGHDRAFT_BASE_URL ?? "http://127.0.0.1:5173";
const outDir = process.env.ROUGHDRAFT_SCREENSHOT_DIR ?? ".context/ui-state-screenshots/manual";

const browser = await chromium.launch();
const desktop = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
await desktop.goto(`${baseUrl}/`);
await desktop.screenshot({ path: `${outDir}/01-home-desktop.png`, fullPage: true });

const mobile = await browser.newPage({ ...devices["iPhone 13"] });
await mobile.goto(`${baseUrl}/`);
await mobile.screenshot({ path: `${outDir}/01-home-mobile.png`, fullPage: true });

await browser.close();
```

For interaction-heavy states, prefer selectors over coordinates. The current code has stable `data-testid` hooks for the homepage storyboard, editor view toggle, mode trigger, conflict banner/actions, review rail, rich editor, code editor, selection menu, link popover, link split view, and context menu.
## States That Need A Harness Or Mocking
These are real product states, but they are awkward to capture deterministically through only public routes:

- Initial loading
  
- Save status: saving, failed, and sometimes unsaved
  
- Disk conflict and autosave paused
  
- Review handoff undelivered/error
  
- Remote connected/disconnected banners
  
- Update notice
  
- Opened again by another session (needs a second open request while the tab polls)
  

The most reliable long-term solution is a dedicated screenshot harness route or Playwright component harness that renders `DocumentWorkspace` with controlled backend, disk, remote, watcher, and save states. Keep the production-route screenshots for broad layout coverage and use the harness for rare operational states.
## Maintenance Checklist
- Add a row when a new route, dialog, popover, banner, editor mode, or empty/error state ships.
  
- Add or update a fixture when a new Markdown/Roughdraft Format feature changes rendering.
  
- Prefer `data-testid` selectors for screenshot automation; add a selector when a state matters visually.
  
- Capture desktop and mobile for page-level states.
  
- Capture both rich-text and code editor for document states that affect the editor surface or review rail.
  
- Keep screenshots in `.context/` unless the run is intentionally being committed as visual documentation.
