---
title: A Live Tab Window Is Reused Only Where The Caller Can See It
date: 2026-12-09
category: integration-issues
module: Tab windows and Orca tabs
problem_type: integration_issue
component: server
symptoms:
  - "`roughdraft open --now --json` answered `openMode: existing-window` from an Orca worktree, and no tab in that worktree showed the document"
  - "`orca tab list` in the calling worktree said no browser tabs were open"
root_cause: missing_boundary_check
resolution_type: code_fix
tags: [orca, tab-windows, one-live-version]
---

## Problem

`POST /api/tabs/open` added a document to the newest live tab window (one that
polled in the last 10 s) and answered `added` or `focused` with no `url`, so the
CLI opened nothing. The registry knew a window was alive, never where it was.
A window living in an Orca tab of another worktree, in the pane beside an Orca
chat, or in Chrome took the document, and the caller's worktree showed nothing.

## Fix

When the request carries an `orcaTarget` and some window is live, the server
asks Orca for the tabs of that worktree (`orca tab list --worktree <id>`) and
passes the tab windows found there as `reusableWindowIds`. The registry reuses
only those, plus a window the same worktree was just told to open and that is
still loading. Anything else gets a new window, whose `url` the caller opens as
an Orca tab in its own worktree. A copy of the document in a window the caller
cannot see is closed there, so one live version remains. A reused window's Orca
tab is brought forward, since it can sit behind another tab.

A caller with no `orcaTarget` (a plain terminal) keeps the old behavior.

## What to remember

- "Live" and "visible to this caller" are different facts. Orca is the only
  source for the second one; Orca's own `loaded` flag was false for a tab whose
  page was polling, so it is not used.
- If Orca cannot list the worktree, no window is vouched for and a new one
  opens: a second window is cheaper than an invisible document.
- Not covered: the batch release by timer still goes to the newest live window
  wherever it is.
