#!/bin/zsh
# Run the full vitest suite under deliberate CPU contention.
#
# WHY THIS EXISTS: the suite's timeout flake was "intermittent" for weeks, which meant nobody
# could prove a fix worked — the honest answer to "is it fixed?" was "it didn't fail this time".
# Saturating the cores first turns it into an on-demand reproduction. `vitest run` on an idle
# 16-core box finishes in ~21s; the heavy fuzz/property files each take 2-14s of real work, and
# under contention that inflates ~2-3x. That amplification, not any code change, is what used to
# push tests past vitest's 5000ms default. See docs/superpowers/specs/
# 2026-08-03-suite-timeout-honesty-design.md and the comment in vitest.config.ts.
#
# Usage:  scripts/loaded-suite-repro.sh [hogs]     # default: cores - 4
# Exit code is vitest's, so this works as a gate.
set -u

ROOT="${0:A:h:h}"
CORES=$(sysctl -n hw.ncpu 2>/dev/null || nproc)
HOGS=${1:-$(( CORES > 5 ? CORES - 4 : 1 ))}

echo "cores=$CORES hogs=$HOGS  (load before: $(uptime | sed 's/.*load averages*: //'))"

pids=()
for _ in $(seq 1 "$HOGS"); do
  ( while :; do :; done ) &
  pids+=($!)
done
# Kill the hogs on ANY exit path — a stray busy loop surviving this script would quietly
# poison every measurement taken afterwards on this machine.
cleanup() { kill "${pids[@]}" 2>/dev/null; }
trap cleanup EXIT INT TERM

cd "$ROOT" || exit 1
pnpm -w exec vitest run "$@[2,-1]"
rc=$?   # NOT `status` — that name is read-only in zsh (an alias for $?), so assigning it
        # fails and the script exits non-zero on a green run. An exit code that lies is the
        # exact disease this script exists to cure.

cleanup
echo "vitest exit=$rc"
exit $rc
