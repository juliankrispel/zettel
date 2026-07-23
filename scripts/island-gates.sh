#!/usr/bin/env bash
# island-gates.sh — the defineIsland* seam invariants, as a runnable check (exit 0 = pass).
#
# Three gates, each of which must produce NO matches:
#   1. core-is-table-free : no table/cell vocabulary leaked into model/projection/view-dom
#      CORE (i.e. outside islands/ and outside tests) — the table concept lives only in the
#      reference island module.
#   2. reference-purity    : the reference module (islands/table.ts) never escapes its package
#      via a relative `../` import — it reaches the seam only through package specifiers + the
#      co-located `./island-registry.js` sibling (Pin 1).
#   3. explicit-registration : the reference module carries NO top-level self-register CALL —
#      registration is an explicit call made by the caller (Pin 2), never an import side
#      effect. (A `export const registerTableIsland = () => {…}` DEFINITION is fine.)
#
# Any match ⇒ echo which gate failed + exit 1.
set -euo pipefail
cd "$(dirname "$0")/.."

fail=0

echo "gate 1: core-is-table-free (model/projection/view-dom, excluding islands/ + tests)"
hits=$(rg -n '"table"|islandType *=== *"table"|data-z-cell|\b(cellKey|liveRowIds|liveColIds|tableIsland|applyTableChange|TableChange|TableProps)\b' \
  packages/model/src packages/projection/src packages/view-dom/src \
  --glob '!**/islands/**' --glob '!**/*.test.ts' || true)
if [ -n "$hits" ]; then
  echo "FAILED gate 1 (core-is-table-free): table vocabulary leaked into core:"
  echo "$hits"
  fail=1
fi

echo "gate 2: reference-purity (islands/table.ts has no ../ escape)"
hits=$(rg -n 'from "\.\./' packages/view-dom/src/islands/table.ts || true)
if [ -n "$hits" ]; then
  echo "FAILED gate 2 (reference-purity): islands/table.ts escapes its package via ../:"
  echo "$hits"
  fail=1
fi

echo "gate 3: explicit-registration (no top-level registerTableIsland() call in table.ts)"
hits=$(rg -n '^[[:space:]]*registerTableIsland\(\)' packages/view-dom/src/islands/table.ts || true)
if [ -n "$hits" ]; then
  echo "FAILED gate 3 (explicit-registration): islands/table.ts self-registers at module top-level:"
  echo "$hits"
  fail=1
fi

if [ "$fail" -ne 0 ]; then
  echo "island-gates: FAILED"
  exit 1
fi
echo "island-gates: all gates passed"
exit 0
