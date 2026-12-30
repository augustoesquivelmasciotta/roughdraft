#!/bin/sh
# queued.sh <label> <command> [args]: runs a heavy command (a full suite, a browser run) in the Mac's queue, one heavy job at a
# time on the whole machine (~/.claude/rules/one-heavy-job.md). Without that queue, as in CI, it only runs the command.
label="$1"; shift
queue="$HOME/.claude/fork-kit/scripts/heavy.sh"
if [ -x "$queue" ] && [ -z "$CI" ]; then exec "$queue" --weight 4 --label "roughdraft $label" -- "$@"; fi
exec "$@"
