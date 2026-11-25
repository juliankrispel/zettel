#!/usr/bin/env bash
# island-gates.sh — the defineIsland* seam invariants, as a runnable check (exit 0 = pass).
#
# Gates, each of which must produce NO matches:
#   1. core-is-table-free : no table/cell vocabulary leaked into model/projection/view-dom
#      CORE (i.e. outside islands/ and outside tests) — the table concept lives only in the
#      reference island PACKAGE (@zettel/island-table).
#   1b. view-dom-is-island-agnostic : the extracted island modules no longer live in
#      packages/view-dom/src, and core view-dom names NO island type — mount() (indeed all of
#      view-dom/src) contains no `register*Island`. Core view-dom imports nothing island.
#   2. reference-purity    : the reference modules (the island packages' src/index.ts) reach
#      the seam only through PACKAGE specifiers (@zettel/model, @zettel/projection,
#      @zettel/view-dom/island-registry) — never a relative `../` escape (Pin 1). Trivially
#      true across a package boundary, asserted anyway.
#   3. explicit-registration : the reference modules carry NO top-level self-register CALL —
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

echo "gate 1b: view-dom-is-island-agnostic (no islands/table.ts|figure.ts; no register*Island in view-dom/src)"
if [ -e packages/view-dom/src/islands/table.ts ] || [ -e packages/view-dom/src/islands/figure.ts ]; then
  echo "FAILED gate 1b: an island reference module still lives in packages/view-dom/src/islands/ (should be extracted to @zettel/island-table / @zettel/island-figure):"
  ls -1 packages/view-dom/src/islands/table.ts packages/view-dom/src/islands/figure.ts 2>/dev/null || true
  fail=1
fi
hits=$(rg -n 'register(Table|Figure)Island' packages/view-dom/src --glob '!**/*.test.ts' || true)
if [ -n "$hits" ]; then
  echo "FAILED gate 1b: core view-dom/src names an island registration (mount must be island-agnostic):"
  echo "$hits"
  fail=1
fi

echo "gate 2: reference-purity (island packages' src/index.ts has no ../ escape)"
hits=$(rg -n 'from "\.\./' packages/island-table/src/index.ts packages/island-figure/src/index.ts || true)
if [ -n "$hits" ]; then
  echo "FAILED gate 2 (reference-purity): an island reference module escapes its package via ../:"
  echo "$hits"
  fail=1
fi

echo "gate 3: explicit-registration (no top-level register*Island() call in the island packages)"
hits=$(rg -n '^[[:space:]]*register(Table|Figure)Island\(\)' packages/island-table/src/index.ts packages/island-figure/src/index.ts || true)
if [ -n "$hits" ]; then
  echo "FAILED gate 3 (explicit-registration): an island reference module self-registers at module top-level:"
  echo "$hits"
  fail=1
fi

if [ "$fail" -ne 0 ]; then
  echo "island-gates: FAILED"
  exit 1
fi
echo "island-gates: all gates passed"
exit 0
