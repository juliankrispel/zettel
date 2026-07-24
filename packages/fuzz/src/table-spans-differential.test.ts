import { test, vi } from "vitest";
import fc from "fast-check";

// Same fuzz-timeout convention as the other property files: 2000-run fast-check properties
// over concurrent CRDT edits routinely exceed vitest's 5s default under parallel load.
vi.setConfig({ testTimeout: 30_000 });

import { apply, rebase, type Doc, type IslandRun, type PositionId, type SlotId, type Transaction } from "@zettel/model";
import {
  registerBuiltinIslandsForTest, resolveMerges, liveRowIds, liveColIds, cellKey,
  type TableProps,
} from "@zettel/test-islands";
import { arbTableSpansBase, arbTableSpansPair } from "./arbitraries.js";
import { stableStringify } from "./properties.js";

registerBuiltinIslandsForTest(); // table structural ops (mergeCells/unmergeCells/addRow/...) apply through the model facet

const pk = (p: PositionId): string => `${p.agent}:${p.counter}`;

const findTableIsland = (d: Doc): IslandRun => {
  const isl = [...d.store.runs()].find((r): r is IslandRun => r.kind === "island" && r.islandType === "table");
  if (!isl) throw new Error("no table island found in doc");
  return isl;
};

// Canonicalize a resolveMerges reading into a stable string for equality comparison: sort
// merges by id, sort covered slot ids, stable-stringify+sort notes. resolveMerges is already
// deterministic over a GIVEN props (island-table/src/spans.test.ts: "deterministic -- repeated
// calls on the same props are identical"), and the two docs below CRDT-converge to identical
// props (that's the model layer's own convergence guarantee), so this canonicalization exists
// purely to give a clean equality assertion independent of any incidental internal ordering --
// it is not papering over a real divergence risk.
const canonicalReading = (props: TableProps): string => {
  const { merges, covered, notes } = resolveMerges(props);
  const sortedMerges = merges.slice().sort((a, b) => pk(a.id).localeCompare(pk(b.id)));
  const sortedCovered = [...covered].sort();
  const sortedNotes = notes.map(stableStringify).sort();
  return stableStringify({ merges: sortedMerges, covered: sortedCovered, notes: sortedNotes });
};

// The tiling-invariant checker. Deliberately does NOT trust resolveMerges' own `covered` Set to
// detect double-coverage -- a flat Set silently absorbs a second `.add()` on the same key, which
// would HIDE exactly the bug this invariant exists to catch. Instead it independently walks each
// EffectiveMerge's rectangle (anchor + rowSpan x colSpan, via live-index offsets) and records an
// "owner" per slot; a second write to the same slot (by any merge, including itself if rowSpan/
// colSpan ever ran past the live grid) throws immediately. Only AFTER that independent walk
// succeeds does it cross-check against resolveMerges' own `covered` output.
const checkTilingInvariant = (island: IslandRun, reading: ReturnType<typeof resolveMerges>): void => {
  const liveRows = liveRowIds(island);
  const liveCols = liveColIds(island);
  const rowIndex = new Map(liveRows.map((r, i): [string, number] => [pk(r), i]));
  const colIndex = new Map(liveCols.map((c, i): [string, number] => [pk(c), i]));

  const owner = new Map<SlotId, string>(); // slot -> "anchor:<mergeId>" | "covered:<mergeId>"
  for (const m of reading.merges) {
    const rAnchor = rowIndex.get(pk(m.anchorRow));
    const cAnchor = colIndex.get(pk(m.anchorCol));
    if (rAnchor === undefined || cAnchor === undefined) {
      throw new Error(`EffectiveMerge ${pk(m.id)}'s anchor (${pk(m.anchorRow)},${pk(m.anchorCol)}) is not a live cell`);
    }
    for (let dr = 0; dr < m.rowSpan; dr++) {
      for (let dc = 0; dc < m.colSpan; dc++) {
        const row = liveRows[rAnchor + dr], col = liveCols[cAnchor + dc];
        if (row === undefined || col === undefined) {
          throw new Error(`EffectiveMerge ${pk(m.id)} (${m.rowSpan}x${m.colSpan} at live index [${rAnchor},${cAnchor}]) runs past the live ${liveRows.length}x${liveCols.length} grid`);
        }
        const key = cellKey(row, col);
        const tag = `${dr === 0 && dc === 0 ? "anchor" : "covered"}:${pk(m.id)}`;
        const existing = owner.get(key);
        if (existing !== undefined) {
          throw new Error(`TILING INVARIANT VIOLATED: cell ${key} classified twice -- first "${existing}", then "${tag}" (a DOM double-render / phantom editable cell)`);
        }
        owner.set(key, tag);
      }
    }
  }

  // Cross-check against resolveMerges' own `covered` Set: the independently-walked "covered:"
  // entries must match it exactly (no more, no less) -- catches a resolver whose returned
  // `covered` disagrees with what its own EffectiveMerge rectangles actually cover.
  const walkedCovered = new Set([...owner.entries()].filter(([, v]) => v.startsWith("covered:")).map(([k]) => k));
  const resolverCovered = [...reading.covered].sort();
  const walkedSorted = [...walkedCovered].sort();
  if (stableStringify(walkedSorted) !== stableStringify(resolverCovered)) {
    throw new Error(`resolveMerges' covered set disagrees with the independent rectangle walk:\n walk=${stableStringify(walkedSorted)}\n resolver=${stableStringify(resolverCovered)}`);
  }

  // Explicit pin-4 postcondition: no live cell is both an effective anchor AND in `covered`.
  for (const [key, tag] of owner) {
    if (tag.startsWith("anchor:") && reading.covered.has(key)) {
      throw new Error(`cell ${key} is BOTH an effective anchor (${tag}) AND in resolveMerges' covered set`);
    }
  }

  // Totality sanity: classified (anchor+covered) cells can never exceed the live grid size --
  // "plain" is defined as whatever's left, so this is the only way totality could fail here.
  const totalLive = liveRows.length * liveCols.length;
  if (owner.size > totalLive) throw new Error(`classified ${owner.size} cells but only ${totalLive} live cells exist`);
};

const bothOrders = (base: Doc, ta: Transaction, tb: Transaction): [Doc, Doc] => [
  apply(apply(base, ta), rebase(tb, ta)),
  apply(apply(base, tb), rebase(ta, tb)),
];

// TEST 1 -- MERGE CONVERGENCE (layout AND notes). A concurrent pair of table ops from agents
// a/b, applied+rebased BOTH orders, must resolve to an IDENTICAL {merges, covered, notes}
// reading -- the notes are part of the deterministic reading (pin 1), not incidental detail.
test("resolveMerges converges (layout AND notes) under concurrent table-op pairs, both rebase orders", () => {
  fc.assert(
    fc.property(
      arbTableSpansBase.chain((base) => arbTableSpansPair.map((pair) => ({ base, pair }))),
      ({ base, pair: [ta, tb] }) => {
        const [left, right] = bothOrders(base, ta, tb);
        const readingLeft = canonicalReading(findTableIsland(left).props as unknown as TableProps);
        const readingRight = canonicalReading(findTableIsland(right).props as unknown as TableProps);
        if (readingLeft !== readingRight) {
          throw new Error(`resolveMerges diverged across rebase orders:\n L=${readingLeft}\n R=${readingRight}`);
        }
      },
    ),
    { numRuns: 2000 },
  );
});

// TEST 1b -- RAW-PROPS CONVERGENCE (the byte-identical / verbatim-projected-tree guard). Test 1
// above CANONICALIZES its reading (sorts merges/covered/notes) before comparing, so it converges
// even if props.merges stores [A,B] one rebase order and [B,A] the other -- which is exactly the
// latent defect this test exists to catch. project() forwards props.merges VERBATIM, so if the
// stored array order diverges across rebase orders, stableStringify(project(left)) !=
// stableStringify(project(right)) -- a durable doc-state divergence even though the live render
// re-sorts survivors and converges. This asserts the RAW props (merges + deletedMerges), in their
// STORED array order (NOT sorted/canonicalized here), are byte-identical for both rebase orders.
// It FAILS if applyTableChange appends merges unsorted (concurrent disjoint merges -> [A,B] vs
// [B,A]); it PASSES because applyTableChange sorts merges by id on append — the same
// sort-on-write discipline the pre-register dead-set used before remove/revive moved to the
// writeLiveness LWW register (ADR 016).
const rawMergeProps = (island: IslandRun): string => {
  const p = island.props as unknown as TableProps;
  // Read merges/deletedMerges in their STORED order -- no .sort(), no canonicalization. This is
  // precisely what project() forwards verbatim into the projected tree.
  return stableStringify({ merges: p.merges ?? [], deletedMerges: p.deletedMerges ?? [] });
};

test("props.merges/deletedMerges converge BYTE-IDENTICALLY (raw stored order, no canonicalization) across both rebase orders", () => {
  fc.assert(
    fc.property(
      arbTableSpansBase.chain((base) => arbTableSpansPair.map((pair) => ({ base, pair }))),
      ({ base, pair: [ta, tb] }) => {
        const [left, right] = bothOrders(base, ta, tb);
        const rawLeft = rawMergeProps(findTableIsland(left));
        const rawRight = rawMergeProps(findTableIsland(right));
        if (rawLeft !== rawRight) {
          throw new Error(`raw props.merges/deletedMerges diverged across rebase orders (verbatim project() would diverge):\n L=${rawLeft}\n R=${rawRight}`);
        }
      },
    ),
    { numRuns: 2000 },
  );
});

// TEST 2 -- TILING INVARIANT (postcondition over the corpus). For every resolved layout reached
// (the base, and both rebase orders, for every fast-check run) every live cell must be
// classified EXACTLY ONCE as anchor / covered / plain.
test("resolveMerges satisfies the tiling invariant: every live cell classified exactly once (anchor xor covered xor plain)", () => {
  fc.assert(
    fc.property(
      arbTableSpansBase.chain((base) => arbTableSpansPair.map((pair) => ({ base, pair }))),
      ({ base, pair: [ta, tb] }) => {
        const [left, right] = bothOrders(base, ta, tb);
        for (const d of [base, left, right]) {
          const island = findTableIsland(d);
          const reading = resolveMerges(island.props as unknown as TableProps);
          checkTilingInvariant(island, reading);
        }
      },
    ),
    { numRuns: 2000 },
  );
});

// NON-VACUITY (informational, automated): confirms the corpus actually drives resolveMerges
// through every degeneracy rule -- dropped-empty, dissolved-split, dissolved-overlap, and
// anchor-promoted -- across the 2000-run corpus above; a tiling-invariant pass would be
// meaningless if it only ever saw clean, degeneracy-free layouts. (The DELIBERATE-bug proof --
// sabotaging the resolver and confirming test 2 fails -- was done by hand; see the fuzz report.)
test("the table-spans corpus exercises every resolveMerges degeneracy rule at least once", () => {
  const seenNoteKinds = new Set<string>();
  fc.assert(
    fc.property(
      arbTableSpansBase.chain((base) => arbTableSpansPair.map((pair) => ({ base, pair }))),
      ({ base, pair: [ta, tb] }) => {
        const [left, right] = bothOrders(base, ta, tb);
        for (const d of [left, right]) {
          const { notes } = resolveMerges(findTableIsland(d).props as unknown as TableProps);
          for (const n of notes) seenNoteKinds.add(n.kind);
        }
      },
    ),
    { numRuns: 2000 },
  );
  const required = ["dropped-empty", "dissolved-split", "dissolved-overlap", "anchor-promoted"];
  const missing = required.filter((k) => !seenNoteKinds.has(k));
  if (missing.length) {
    throw new Error(`corpus never produced note kind(s): ${missing.join(", ")} (seen: ${[...seenNoteKinds].sort().join(", ") || "none"}) -- the tiling invariant would be vacuous for these degeneracies`);
  }
});
