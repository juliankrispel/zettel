import { test, expect, vi } from "vitest";
import fc from "fast-check";

// These are heavy property tests (fast-check numRuns up to 5000, each doing
// concurrent CRDT edits + convergence checks). They routinely take 6-12s and
// exceed vitest's 5s default testTimeout under parallel load -> spurious
// timeout failures on the full suite. Raise the per-file timeout generously;
// this never masks a real failure (an assertion fails immediately regardless,
// and a genuine hang is still caught at 30s), it only removes load-variance flake.
vi.setConfig({ testTimeout: 30_000 });
import {
  emptyHistory, commit, undo, redo, apply, materialize, positionCount, tx, spliceAt, text, pid,
  createAllocator, addMark, removeMark, attributesAt, type Doc,
} from "@zettel/model";
import { addRow } from "@zettel/test-islands";
import { project } from "@zettel/projection";
import { arbBaseDoc } from "./arbitraries.js";
import { stableStringify } from "./properties.js";

// The WALK property family (undo-engine-multilevel, Task 3 — the acceptance oracle for Task
// 2's non-tail reconcile). Single-value round-trip gates (edit -> undo -> assert restored)
// cannot distinguish a toggle engine from a real walk: a toggle also satisfies "one undo
// restores the pre-edit state". These properties are multi-step and monotonic on purpose —
// see docs/m3.1b-range-selection-verdict.md's war-story and
// docs/superpowers/specs/2026-07-21-undo-engine-multilevel-design.md §E. Non-vacuity (a
// throwaway toggle-simulating undo run against the undo^k assertion below) was confirmed RED
// before this file was written — see the Task 3 report.

// A total content+structure fingerprint: materialize (fast, catches most divergence) plus the
// full corrected projected tree (stableStringify sorts object keys — see properties.ts — so
// merge-order artifacts never produce a spurious mismatch) PLUS a per-offset attributesAt fold.
//
// The attributesAt fold is REQUIRED, not belt-and-suspenders: project(d)'s tree does NOT fully
// reflect per-offset marks in every case. For live TEXT offsets, segment.ts stamps the exact
// attributesAt(doc, offset) result onto each TextNode's `attrs`
// (packages/projection/src/segment.ts:54) — so text-offset marks ARE fully covered by
// stableStringify(project(d)) alone. But for a MARKER-run offset, segment.ts's marker branch
// reads only `blockType` and `parent` off attributesAt and discards everything else
// (packages/projection/src/segment.ts:30-36; the emitted `block` node carries no generic attrs
// field at all) — so e.g. a `bold` mark applied over a marker's own offset changes
// attributesAt(d, o) but is INVISIBLE to project(d). This is not hypothetical: it was caught
// empirically by this very property (fast-check counterexample: a marker-only base doc with a
// single mark unit — addMark(d, 0, 1, "bold", id, true) — committed a real, LWW-winning markOp
// that changed attributesAt(d, 0).bold from undefined to true, yet left project(d) and
// materialize(d) both unchanged, so the old text-only snap saw two consecutive walkStates as
// equal and failed the strict-monotonicity assertion below). The fold closes that gap.
const snap = (d: Doc): string => {
  const attrs: string[] = [];
  for (let o = 0; o < positionCount(d); o++) attrs.push(stableStringify(attributesAt(d, o)));
  return `${materialize(d)}\u0000${stableStringify(project(d))}\u0000${attrs.join("|")}`;
};

const LOWER = "abcdefghijklmnopqrstuvwxyz".split("");
const arbChar = fc.constantFrom(...LOWER);

// One local edit unit: `burst` entries (>1 -> shares a fresh, unit-index-distinct undoGroup,
// exercising coalesced-group units per spec §E); `namedSingleton` optionally gives a
// single-entry unit an explicit (still unique) undoGroup, exercising the "or undefined =
// singletons" half of the brief's unit-construction note. `atEnd`/`chars` are consumed
// per-entry at EXECUTION time against the real, live doc (never pre-resolved), so every
// generated transaction is valid regardless of how earlier steps in the same run shaped the
// doc.
const arbInsertUnitSpec = fc.record({
  kind: fc.constant("insert" as const),
  burst: fc.integer({ min: 1, max: 3 }),
  namedSingleton: fc.boolean(),
  atEnd: fc.array(fc.boolean(), { minLength: 3, maxLength: 3 }),
  chars: fc.array(arbChar, { minLength: 3, maxLength: 3 }),
});

// A mark unit (addMark/removeMark of bold/italic over a range of the CURRENT live doc). This
// is the coverage gap the mark id-race bug exploited: the walk used to be splice-only. `rawLo`
// / `rawHi` are unclamped and resolved (clamped to positionCount(d), then min/max'd into
// [lo,hi)) at EXECUTION time — never pre-resolved — matching how `atEnd`/`chars` are consumed
// above. If the resolved range is empty (hi<=lo) the unit is a no-op and does not count toward
// k (see the execution loop below); this can never break the walk's assertions because k is
// computed from the number of units that ACTUALLY committed, not from plan.units.length.
//
// The mark op itself toggles by the CURRENT resolved attrs over the range (add if any offset
// in range lacks the mark, remove if the whole range already has it) — exactly the "toggle by
// current state" shape used against this same LWW register in
// packages/model/src/history.idclock.test.ts's property test. This is REQUIRED, not
// stylistic: marks are LWW-by-id (packages/model/src/marks.ts's attributesAt), so a fresh,
// higher-id add over a range that is ALREADY fully added would be a real committed op with ZERO
// visible effect — which would break the walk's strict-monotonicity assertion (every undo call
// must actually change the doc). Toggling-by-current-state guarantees every committed mark unit
// is a real, visible change.
const arbMarkUnitSpec = fc.record({
  kind: fc.constant("mark" as const),
  namedSingleton: fc.boolean(),
  markType: fc.constantFrom("bold", "italic"),
  rawLo: fc.nat({ max: 30 }),
  rawHi: fc.nat({ max: 30 }),
});

const arbUnitSpec = fc.oneof(arbInsertUnitSpec, arbMarkUnitSpec);

const arbPlan = fc.record({
  base: arbBaseDoc,
  units: fc.array(arbUnitSpec, { minLength: 1, maxLength: 6 }),
});

// ── Properties 1 + 2 + 3: undo^k = composed inverse (incl. coalesced-group units), ─────────
// redo^j, and monotonic progress — one shared scenario since they share the same walkStates.
test("undo^k reverts exactly the last k local units (composed inverse, not a toggle); redo^j walks back the redo frontier symmetrically; the walk is strictly monotonic until the frontier empties", () => {
  fc.assert(fc.property(arbPlan, (plan) => {
    let d: Doc = plan.base;
    let h = emptyHistory("me");
    // ONE shared allocator for every id this scenario mints: content inserts, mark ops, AND
    // undo/redo (below) — mirroring the real view (one monotonic allocator for content +
    // marks + undo/redo). A LOW seed (not the old 1_000_000) matches production usage. NOTE:
    // this property's mark units are all applied in the FORWARD phase (before any undo) — it
    // exercises mark-unit undo/redo convergence as part of the walk corpus, but it does NOT
    // by itself exercise the after-undo id-race (a fresh mark edit minted AFTER an undo, whose
    // id must out-rank the undo's own LWW correction). That is covered by the dedicated
    // "fresh mark toggle right after undo" property further down this file, and by
    // packages/model/src/history.idclock.test.ts and
    // packages/fuzz/src/splice-liveness-idclock.test.ts.
    const alloc = createAllocator("me", 1);
    let unitIdx = 0; // per-spec index, used only to build unique undoGroup labels (not an id)

    // localSnapshots[i] = the REAL doc state after the first i local units were committed
    // (i=0 is the doc before any unit — property 1's oracle). Pure local walk: no remote
    // edits in this scenario (interleaved remote survival is its own property, below — see
    // the design rationale in this file's next test for why the two are kept separate).
    const localSnapshots: Doc[] = [d];
    for (const spec of plan.units) {
      const uid = unitIdx++;
      if (spec.kind === "mark") {
        const n = positionCount(d);
        const a = Math.min(spec.rawLo, n), b = Math.min(spec.rawHi, n);
        const lo = Math.min(a, b), hi = Math.max(a, b);
        if (hi <= lo) continue; // empty range: no-op, does not count as a unit (see k below)
        let full = true;
        for (let o = lo; o < hi; o++) if (attributesAt(d, o)[spec.markType] !== true) { full = false; break; }
        const id = alloc.alloc(1)[0]!;
        const change = full ? removeMark(d, lo, hi, spec.markType, id) : addMark(d, lo, hi, spec.markType, id, true);
        const meta = spec.namedSingleton ? { origin: "me", agent: "me", undoGroup: `single-${uid}` } : { origin: "me", agent: "me" };
        const before = d;
        const t = tx(meta, change);
        d = apply(d, t);
        h = commit(h, t, before);
        localSnapshots.push(d);
      } else {
        const group = spec.burst > 1 ? `grp-${uid}` : spec.namedSingleton ? `single-${uid}` : undefined;
        for (let e = 0; e < spec.burst; e++) {
          const before = d;
          const off = spec.atEnd[e % spec.atEnd.length]! ? positionCount(d) : 0;
          const ch = spec.chars[e % spec.chars.length]!;
          const meta = group !== undefined ? { origin: "me", agent: "me", undoGroup: group } : { origin: "me", agent: "me" };
          const t = tx(meta, spliceAt(d, off, 0, [text(alloc.alloc(1)[0]!, ch)]));
          d = apply(d, t);
          h = commit(h, t, before);
        }
        localSnapshots.push(d);
      }
    }
    // k = the number of units that ACTUALLY committed (not plan.units.length): a skipped
    // empty-range mark unit contributes neither a localSnapshots entry nor a history log
    // entry, so it must not be counted, or the undo^k / redo^j / monotonicity assertions below
    // would desync from the real (shorter) history.
    const k = localSnapshots.length - 1;

    // ── undo^k ≡ composed inverse of last k units (property 1), generalized to EVERY
    // intermediate step (property 3, monotonic progress): walkStates[i] (after i undo()
    // calls) must land EXACTLY on localSnapshots[k-i] for every i in [0,k] — not just at the
    // endpoints. A toggle engine fails this at i=2 already (see the report's non-vacuity RED).
    const walkStates: Doc[] = [d];
    for (let i = 0; i < k; i++) {
      ({ doc: d, history: h } = undo(h, d, alloc));
      walkStates.push(d);
    }
    for (let i = 0; i <= k; i++) expect(snap(walkStates[i]!)).toBe(snap(localSnapshots[k - i]!));

    // Strict monotonicity: each successive undo call actually changes the doc (every unit
    // inserts non-empty content, so no two consecutive walkStates may coincide) until the
    // frontier is empty.
    for (let i = 1; i <= k; i++) expect(snap(walkStates[i]!)).not.toBe(snap(walkStates[i - 1]!));

    // Frontier empty: further undo calls are deterministic, idempotent no-ops (never throw,
    // never wrap back around to redoing anything — the toggle bug).
    for (let extra = 0; extra < 3; extra++) {
      const stateBefore = d, hBefore = h;
      expect(() => { ({ doc: d, history: h } = undo(h, d, alloc)); }).not.toThrow();
      expect(snap(d)).toBe(snap(stateBefore));
      expect(h).toBe(hBefore);
    }

    // ── redo^j (property 2): redo walks the redo frontier symmetrically. Empirically (and
    // per the ALREADY-PASSING history.test.ts "multi-level: undo,undo ... redo,redo" ground
    // truth), redo re-applies the MOST-RECENTLY-UNDONE unit first — which, since undo walks
    // newest-to-oldest, means redo walks OLDEST-undone-first, i.e. redo^j lands exactly where
    // undo^(k-j) would (peeling the j most recent undo CALLS off, in reverse call order).
    // Verified directly against source (see the Task 3 report) before writing this assertion.
    let rd = walkStates[k]!, rh = h; // fully-undone state (k undos already applied above)
    const redoStates: Doc[] = [rd];
    for (let j = 0; j < k; j++) {
      ({ doc: rd, history: rh } = redo(rh, rd, alloc));
      redoStates.push(rd);
    }
    for (let j = 0; j <= k; j++) expect(snap(redoStates[j]!)).toBe(snap(walkStates[k - j]!));
    expect(snap(redoStates[k]!)).toBe(snap(walkStates[0]!)); // full redo restores the original doc exactly

    // Redo frontier empty: further redo calls are deterministic, idempotent no-ops.
    for (let extra = 0; extra < 3; extra++) {
      const stateBefore = rd, hBefore = rh;
      expect(() => { ({ doc: rd, history: rh } = redo(rh, rd, alloc)); }).not.toThrow();
      expect(snap(rd)).toBe(snap(stateBefore));
      expect(rh).toBe(hBefore);
    }
  }), { numRuns: 5000 });
});

// ── Property 1b: fresh mark toggle right after undo out-ranks the undo's correction ────────
// The property above never applies a mark unit AFTER an undo — every mark unit in that walk is
// forward (pre-undo) content. This property closes that gap directly: commit a mix of insert
// and mark units, undo j (>=1) of them, then apply a FRESH mark toggle against the resulting
// live doc, using a NEW id minted from the SAME shared low-seed allocator undo/redo mint their
// corrections from. Pre-Task-1 (undo/redo minting corrections from a separate ~1e6 counter
// instead of the caller's shared allocator), the undo's correction id would out-rank this
// fresh, low-numbered toggle id and the toggle would be silently swallowed by the marks LWW
// register (packages/model/src/marks.ts's attributesAt) — this property would go RED. Post-fix
// (packages/model/src/history.ts's undo/redo thread `alloc` through to `invert`), the shared
// allocator is monotonic across edits AND undo/redo, so the fresh id is always minted strictly
// after — and therefore out-ranks — every id in the undo's correction. Confirmed via direct
// reasoning against history.ts's `undo`/`redo` (both call `invert(e.tx, e.base, alloc)` with
// the CALLER's allocator, never an internal one) — see the Task 3 report for the full
// non-vacuity argument.
test("fresh mark toggle right after undo out-ranks the undo's correction (the id-race Task 1 fixed)", () => {
  fc.assert(fc.property(
    arbPlan,
    fc.nat(), // picks j (# of undos), clamped to [1, committed] at execution time
    fc.record({
      rawLo: fc.nat({ max: 30 }),
      rawHi: fc.nat({ max: 30 }),
      markType: fc.constantFrom("bold", "italic"),
    }),
    (plan, jSeed, toggle) => {
      let d: Doc = plan.base;
      let h = emptyHistory("me");
      // ONE shared low-seed allocator for EVERY id below: edits, undo corrections, AND the
      // fresh post-undo toggle — mirroring the real view and exactly what makes the fresh
      // toggle's id out-rank the undo's correction (see the property's header comment).
      const alloc = createAllocator("me", 1);
      let unitIdx = 0;
      let committed = 0; // units that actually committed (empty-range mark units are no-ops)
      for (const spec of plan.units) {
        const uid = unitIdx++;
        if (spec.kind === "mark") {
          const n = positionCount(d);
          const a = Math.min(spec.rawLo, n), b = Math.min(spec.rawHi, n);
          const lo = Math.min(a, b), hi = Math.max(a, b);
          if (hi <= lo) continue; // empty range: no-op, not a committed unit
          let full = true;
          for (let o = lo; o < hi; o++) if (attributesAt(d, o)[spec.markType] !== true) { full = false; break; }
          const id = alloc.alloc(1)[0]!;
          const change = full ? removeMark(d, lo, hi, spec.markType, id) : addMark(d, lo, hi, spec.markType, id, true);
          const meta = spec.namedSingleton ? { origin: "me", agent: "me", undoGroup: `single-${uid}` } : { origin: "me", agent: "me" };
          const before = d;
          const t = tx(meta, change);
          d = apply(d, t); h = commit(h, t, before);
          committed++;
        } else {
          const group = spec.burst > 1 ? `grp-${uid}` : spec.namedSingleton ? `single-${uid}` : undefined;
          for (let e = 0; e < spec.burst; e++) {
            const before = d;
            const off = spec.atEnd[e % spec.atEnd.length]! ? positionCount(d) : 0;
            const ch = spec.chars[e % spec.chars.length]!;
            const meta = group !== undefined ? { origin: "me", agent: "me", undoGroup: group } : { origin: "me", agent: "me" };
            const t = tx(meta, spliceAt(d, off, 0, [text(alloc.alloc(1)[0]!, ch)]));
            d = apply(d, t); h = commit(h, t, before);
          }
          committed++;
        }
      }
      if (committed === 0) return; // vacuous plan (every mark unit was an empty-range no-op): skip

      const j = 1 + (jSeed % committed); // at least ONE undo — the after-undo id-race requires it
      for (let i = 0; i < j; i++) ({ doc: d, history: h } = undo(h, d, alloc));

      // The fresh toggle: resolved against the CURRENT (post-undo) live doc — never
      // pre-resolved — same discipline as arbMarkUnitSpec's forward mark units above.
      const n = positionCount(d);
      const a = Math.min(toggle.rawLo, n), b = Math.min(toggle.rawHi, n);
      const lo = Math.min(a, b), hi = Math.max(a, b);
      if (hi <= lo) return; // empty range on this particular post-undo doc: nothing to assert

      let full = true;
      for (let o = lo; o < hi; o++) if (attributesAt(d, o)[toggle.markType] !== true) { full = false; break; }
      const freshId = alloc.alloc(1)[0]!; // minted strictly AFTER the undo(s) above, from the same shared allocator
      const change = full ? removeMark(d, lo, hi, toggle.markType, freshId) : addMark(d, lo, hi, toggle.markType, freshId, true);
      const before = d;
      const t = tx({ origin: "me", agent: "me" }, change);
      d = apply(d, t); h = commit(h, t, before);

      // THE ASSERTION: the fresh toggle actually took effect everywhere in its range. This is
      // the exact shape that goes RED on pre-Task-1 code (undo's ~1e6-counter correction would
      // out-rank this fresh low-id toggle, so attributesAt would still report the PRE-toggle
      // state) and GREEN post-fix (the shared allocator makes the fresh id the highest-ranked
      // id in play, so it wins the marks LWW register unconditionally).
      for (let o = lo; o < hi; o++) {
        expect(attributesAt(d, o)[toggle.markType], `offset ${o} after fresh ${full ? "remove" : "add"} post-undo`).toBe(full ? undefined : true);
      }
    },
  ), { numRuns: 2000 });
});

// ── Property 4: interleaved remote (undo-in-company) ────────────────────────────────────────
// Remote edits (a DIFFERENT agent's transactions, applied directly to the doc and never
// committed to the local History) land between local units. The undo walk must revert ONLY
// the local units; remote content must survive every step. NOTE: this is deliberately a
// substring-survival assertion, not exact-doc equality against a captured prefix snapshot —
// once a remote edit lands, it is never removed by ANY subsequent local undo regardless of
// how the two interleave, so a prefix-snapshot oracle (as used in the property above, which
// has NO remotes) would be the wrong shape here: a remote inserted after local unit i survives
// even undo calls that revert units < i. Distinguishable, disjoint marker alphabets (LOCAL vs
// REMOTE tokens, each multi-char and globally unique) make "did this exact edit's content
// survive" a precise, false-positive-free check.
test("interleaved remote (undo-in-company): the undo walk reverts only local units; remote content survives all undos", () => {
  fc.assert(fc.property(
    arbBaseDoc,
    fc.array(fc.boolean(), { minLength: 1, maxLength: 6 }), // per local unit: is there a remote edit right after it?
    (base, hasRemoteAfter) => {
      let d: Doc = base;
      let h = emptyHistory("me");
      const alloc = createAllocator("me", 1_000_000);
      let localCounter = 0, remoteCounter = 0;
      const localMarkers: string[] = [];
      const remoteMarkers: string[] = [];

      for (const hasRemote of hasRemoteAfter) {
        const marker = `LOCAL${localCounter}`;
        const before = d;
        const t = tx({ origin: "me", agent: "me" }, spliceAt(d, 0, 0, [text(pid("me", localCounter), marker)]));
        d = apply(d, t); h = commit(h, t, before);
        localMarkers.push(marker);
        localCounter += marker.length; // ids for this agent's NEXT insert must not overlap this run

        if (hasRemote) {
          const rmarker = `REMOTE${remoteCounter}`;
          const rt = tx({ origin: "peer", agent: "peer" }, spliceAt(d, 0, 0, [text(pid("peer", remoteCounter), rmarker)]));
          d = apply(d, rt); // remote: applied directly, never committed (History is local-agent only)
          remoteMarkers.push(rmarker);
          remoteCounter += rmarker.length;
        }
      }

      const k = hasRemoteAfter.length;
      for (let i = 0; i < k; i++) {
        ({ doc: d, history: h } = undo(h, d, alloc));
        expect(() => project(d)).not.toThrow();
      }
      const finalText = materialize(d);
      for (const m of localMarkers) expect(finalText).not.toContain(m); // every local unit reverted
      for (const m of remoteMarkers) expect(finalText).toContain(m); // every remote edit survived
    },
  ), { numRuns: 2000 });
});

// ── Property 5a: a barrier stops the walk ────────────────────────────────────────────────────
// A non-invertible edit (an island op against a nonexistent island — the same construction
// history.test.ts's example-based barrier tests use) is always its own unit and UNCROSSABLE:
// undo of it is a deterministic no-op that never skips past it to reach older, live content.
test("barrier stops the walk: undo is uncrossable and deterministic, older content below it is never reached", () => {
  fc.assert(fc.property(
    arbBaseDoc,
    fc.integer({ min: 1, max: 3 }), // units BELOW the barrier (must never be undone)
    fc.integer({ min: 1, max: 3 }), // units ABOVE the barrier (undone first, reaching the barrier)
    (base, below, above) => {
      let d: Doc = base;
      let h = emptyHistory("me");
      const alloc = createAllocator("me", 1_000_000);
      let idc = 0;
      const insertOne = (ch: string) => {
        const before = d;
        const t = tx({ origin: "me", agent: "me" }, spliceAt(d, 0, 0, [text(pid("me", idc++), ch)]));
        d = apply(d, t); h = commit(h, t, before);
      };

      for (let i = 0; i < below; i++) insertOne("b");
      const preBarrier = d;

      const barrierBefore = d;
      const barrierTx = tx({ origin: "me", agent: "me" }, addRow(pid("noisland", 0), pid("row", idc++), "start"));
      d = apply(d, barrierTx); h = commit(h, barrierTx, barrierBefore);
      expect(snap(d)).toBe(snap(preBarrier)); // barrier is a content no-op on this doc (island doesn't exist)

      for (let i = 0; i < above; i++) insertOne("a");

      // Undo `above` times unwinds everything above the barrier, landing exactly at it.
      for (let i = 0; i < above; i++) ({ doc: d, history: h } = undo(h, d, alloc));
      expect(snap(d)).toBe(snap(preBarrier));

      // Every further undo attempt is a no-op: below-barrier content is NEVER reached.
      for (let i = 0; i < below + 3; i++) {
        const stateBefore = d, hBefore = h;
        expect(() => { ({ doc: d, history: h } = undo(h, d, alloc)); }).not.toThrow();
        expect(snap(d)).toBe(snap(stateBefore));
        expect(h).toBe(hBefore);
      }
      expect(materialize(d)).toBe(materialize(preBarrier)); // below-barrier content intact
    },
  ), { numRuns: 1500 });
});

// ── Property 5b: eviction is a bounded no-op, never a throw ────────────────────────────────
// With a small maxDepth, tail-only eviction drops the oldest log entries once the log
// overflows. Undoing far past what the (now partly-evicted) log can support must never throw
// — it becomes permanently unreachable (bounded), and once nothing further can be undone,
// repeated undo calls are deterministic no-ops.
test("eviction: undoing past a partly-evicted history (low maxDepth) is a bounded no-op, never throws", () => {
  fc.assert(fc.property(
    arbBaseDoc,
    fc.integer({ min: 1, max: 3 }), // maxDepth
    fc.integer({ min: 4, max: 10 }), // total units committed (> maxDepth so eviction actually happens)
    (base, maxDepth, totalUnits) => {
      let d: Doc = base;
      let h = emptyHistory("me", { maxDepth });
      const alloc = createAllocator("me", 1_000_000);
      let idc = 0;
      for (let i = 0; i < totalUnits; i++) {
        const before = d;
        const t = tx({ origin: "me", agent: "me" }, spliceAt(d, 0, 0, [text(pid("me", idc++), "x")]));
        d = apply(d, t); h = commit(h, t, before);
      }
      expect(h.log.length).toBeLessThanOrEqual(maxDepth); // eviction happened (tail-only)

      // Undo far more times than the live (post-eviction) history could possibly support.
      for (let i = 0; i < totalUnits + 5; i++) {
        expect(() => { ({ doc: d, history: h } = undo(h, d, alloc)); }).not.toThrow();
        expect(() => project(d)).not.toThrow();
      }
      const stateBefore = d, hBefore = h;
      ({ doc: d, history: h } = undo(h, d, alloc)); // one more: idempotent
      expect(snap(d)).toBe(snap(stateBefore));
      expect(h).toBe(hBefore);
    },
  ), { numRuns: 1500 });
});
