// @vitest-environment jsdom
//
// THE GATE ON THE AXIS THAT REGRESSED (final whole-branch review, I1).
//
// ADR 023 moved the live surface from `applyExternal` (fold a peer's txn into the mount's own
// doc) to `setDoc` (be shown the Store's). `packages/fuzz/src/store-scaling.test.ts` gates the
// half that got FASTER -- `apply()` call counts INSIDE the Store -- and is structurally
// incapable of seeing the half that got slower, because projection and reconcile are on the
// other side of that seam. That is verbatim this branch's own war-story standard: a gate that
// cannot see a thing does not report "no problems", it reports nothing in a voice that sounds
// exactly like "no problems". So: this file counts the RENDER-side work a peer arrival causes,
// on the same aged-record sweep, per ADR 022's enforcement rule (call counts, never wall time).
//
// WHAT IT MEASURES. `MountHandle.touched()` is the reconciler's own per-block counter: how many
// block hosts `rootBinding.update()` re-entered on the last pass. Scenes, all real (`createStore`
// from @zettel/editor-core, the real `mount`, real one-block peer edits):
//
//   idle reader,        -- nothing typed since the last render, ONE peer transaction, arriving
//   in-order arrival       after everything already integrated. The Store's new doc is a TRUE
//                          lineage successor of the one the mount last projected, the projector
//                          trusts `changedChunks()`, and the cost is O(changed). THE ONLY SHAPE
//                          THE ORIGINAL VERSION OF THIS FILE DROVE.
//   active typist       -- ONE local keystroke folded into the mount's own doc since the last
//                          render (which is what mount.commit does, and what ADR 023's amendment
//                          permits between flush boundaries). The mount's doc and the Store's doc
//                          are now on DIFFERENT object chains, so `setDoc(store.getDoc())` hands
//                          the projector a non-successor: `projector.ts`'s foreign-lineage guard
//                          runs `resetIncrementalState()` and rebuilds every chunk. O(record).
//   recovery             -- the NEXT local keystroke is a true successor of the setDoc'd doc, so
//                          the fast path returns immediately. The cost is a spike per peer arrival
//                          during active co-typing, not a permanent loss of incrementality.
//
// PINS ON A NAMED DEBT (added in the owner-authorised correction, 2026-08-03), not merely more
// coverage -- same pattern as `mount.sibling-order.test.ts`'s header: these two rows exist because
// the "idle reader is unaffected" sentence this file's own gate was cited for turned out to be true
// of ONLY the single in-order arrival above, and false of two other IDLE-READER shapes that hit the
// identical mechanism (the Store's `prevLineage` records just the immediately preceding `apply()`
// step, not the store the mount rendered several steps back):
//
//   two-entry integrate  -- ONE `store.applyExternal` call carrying TWO peer entries. `refresh()`
//                          folds a whole `fresh` batch into one `client.integrate` call, so this is
//                          ordinary newsprint behaviour whenever the butler has more than one new
//                          file at poll time -- not a rare race. Each entry costs its own internal
//                          `apply()`, so the resulting store's `prevLineage` points at the
//                          intermediate store after the first entry, not at what the mount last
//                          rendered. Same guard, same O(record) rebuild, with NOBODY typing.
//   out-of-order arrival -- a peer entry whose seq is LOWER than one already integrated.
//                          `applyExternal`'s `invalidateFrom` rolls the memo back to the nearest
//                          checkpoint at or before the new entry's insertion index and replays
//                          forward through it -- again more than one `apply()` step between the
//                          renders the mount saw. A render deferred by an open composition
//                          (the amendment's own boundary rule) can accumulate exactly this shape
//                          into a single later `setDoc`.
//
// DISCLOSED, MEASURED DEBT -- NOT A BOUND THIS BRANCH MEETS. The active-typist, two-entry-integrate,
// and out-of-order rows are all asserted at their ACTUAL value (O(blocks)), not at the value we
// want. That is deliberate, and it is the same move `keypress-scaling.test.ts`'s "KNOWN GAP" test
// makes: pin the real number so a future regression that makes it WORSE goes red, and so a future
// fix that closes it has a red/green target to flip rather than an unexamined assumption. The debt
// is priced in ADR 023 (docs/decisions/023-editor-derives-from-store.md, "Priced honestly, part
// two"), whose condition 1 names `changedChunks` as the mechanism views were supposed to consume --
// and which nothing on this branch consumes. Closing it means keeping the editor's doc ON the
// Store's lineage (i.e. not folding locally at all), which is an ADR-sized change, not a fix-pass
// one.
//
// UPDATE CONDITION, STATED EXPLICITLY: when local keystrokes reach the Store synchronously (the
// amendment ADR 023's "Priced honestly, part two" names as the real fix -- only the WIRE stays
// batched), these bounds tighten toward 1. WHEN ANY OF THESE ASSERTIONS GOES RED BECAUSE THE NUMBER
// GOT SMALLER: that is the debt being paid, and it is the tripwire firing correctly. The right
// response is to TIGHTEN that assertion to the new bound (and strike the matching row from the
// ADR's table once every row reads 1) -- never to widen an assertion back to keep this file green.
import { test, expect, beforeEach, afterEach } from "vitest";
import { pid, text, marker, sumTree, tx, spliceAt, apply, type Doc, type Transaction } from "@zettel/model";
import { createStore } from "@zettel/editor-core";
import { mount, type MountHandle } from "./mount.js";

// The flat aged-record shape, copied deliberately rather than imported: @zettel/fuzz is not a
// dependency of this package, and the fixture is 8 lines. Its ONE load-bearing property is that
// marker(1) + text(63) = 64 = the SumTree LEAF_TARGET, so one paragraph fills exactly one leaf
// and "1 block edited => 1 chunk dirty => 1 block reconciled" holds at every n -- growing n then
// changes only the record's SIZE, never the shape of a single edit. See
// packages/fuzz/src/aged-record.ts, which is the same fixture with the full argument.
const BLOCK_TEXT_LEN = 63;
const POSITIONS_PER_BLOCK = BLOCK_TEXT_LEN + 1;
const agedRecord = (blocks: number): Doc => {
  const runs = [];
  for (let i = 0; i < blocks; i++) {
    const base = i * POSITIONS_PER_BLOCK;
    runs.push(marker(pid("aged", base), "paragraph"));
    runs.push(text(pid("aged", base + 1), "x".repeat(BLOCK_TEXT_LEN)));
  }
  return { store: sumTree(runs), markOps: [], unplaced: new Map() };
};
const blockOffset = (index: number): number => index * POSITIONS_PER_BLOCK + 1;

const SIZES = [8, 40, 200] as const;

let root: HTMLElement;
let handle: MountHandle | undefined;
beforeEach(() => { root = document.createElement("div"); document.body.appendChild(root); });
afterEach(() => { handle?.destroy(); handle = undefined; root.remove(); });

// One peer BACKSPACE inside a block -- the same edit shape keypress-scaling.test.ts uses, and
// for the same reason: a block is sized to fill exactly one SumTree leaf, so an INSERT overflows
// it and splits the leaf (2 dirty chunks) for reasons that have nothing to do with the render
// path. A delete keeps the edit strictly within one chunk, so any cost above 1 here is the
// render path's own.
let peerCounter = 0;
const peerEditAt = (d: Doc, blockIndex: number): Transaction =>
  tx({ origin: "peer", agent: "peer" },
    spliceAt(d, blockOffset(blockIndex) + 1, 1, undefined, undefined, undefined, pid("peer", peerCounter++)));

// A scene: a Store over an aged record, a mount showing it, and the counters zeroed after the
// cold mount. `type` folds a local keystroke into the MOUNT's doc only (exactly what
// mount.commit does between flush boundaries); `flushLocal` then feeds that same transaction to
// the Store the way newsprint's expedited flush does (Client.commitLocal -> store.applyExternal),
// so by the time the render happens the Store already holds the user's typing -- the invariant
// boundary-render.ts exists to guarantee. What it does NOT restore is lineage.
const scene = (n: number) => {
  const base = agedRecord(n);
  const store = createStore(base, { agent: "local" });
  const h = mount(root, store.getDoc(), { agent: "local" });
  handle = h;
  let seq = 100;
  const localTxns: Transaction[] = [];
  h.onCommit((txn) => { localTxns.push(txn); });
  return {
    store,
    handle: h,
    mountCost: h.touched(),
    // `touched()` reports the LAST reconcile pass's count (mount.ts's `lastTouched`), not a
    // running total -- so each helper reads it straight after the pass it is measuring.
    peerArrives(blockIndex: number): number {
      const t = peerEditAt(store.getDoc(), blockIndex);
      store.applyExternal([{ txn: t, order: { seq: seq++, agent: "peer", counter: peerCounter }, consumed: peerCounter }]);
      h.setDoc(store.getDoc());
      return h.touched();
    },
    // ONE `applyExternal` call, TWO peer entries -- exactly what `refresh()`'s `client.integrate`
    // does with a `fresh` batch of more than one file. Both transactions are built against the
    // SAME current doc (two peers editing concurrently, each unaware of the other), so this is not
    // a contrived double-edit -- it's what "the butler had two new files at poll time" looks like.
    peerArrivesTwoEntry(blockIndexA: number, blockIndexB: number): number {
      const before = store.getDoc();
      const tA = peerEditAt(before, blockIndexA);
      const cA = peerCounter;
      const tB = peerEditAt(before, blockIndexB);
      const cB = peerCounter;
      store.applyExternal([
        { txn: tA, order: { seq: seq++, agent: "peerA", counter: cA }, consumed: cA },
        { txn: tB, order: { seq: seq++, agent: "peerB", counter: cB }, consumed: cB },
      ]);
      h.setDoc(store.getDoc());
      return h.touched();
    },
    // An in-order arrival, RENDERED, then a second entry stamped with a seq LOWER than the first
    // -- causally earlier, arriving late. `applyExternal`'s `invalidateFrom` rolls the memo back
    // past the first entry and replays forward through both, so `getDoc()` costs more than one
    // internal `apply()` between this render and the last one the mount saw, same as the two-entry
    // case above. Returns the touched() count of the SECOND (out-of-order) render only.
    peerArrivesOutOfOrder(blockIndexFirst: number, blockIndexLate: number): number {
      const before = store.getDoc();
      const tFirst = peerEditAt(before, blockIndexFirst);
      const cFirst = peerCounter;
      store.applyExternal([{ txn: tFirst, order: { seq: seq++, agent: "peerA", counter: cFirst }, consumed: cFirst }]);
      h.setDoc(store.getDoc());

      const tLate = peerEditAt(before, blockIndexLate);
      const cLate = peerCounter;
      store.applyExternal([{ txn: tLate, order: { seq: 1, agent: "peerLate", counter: cLate }, consumed: cLate }]);
      h.setDoc(store.getDoc());
      return h.touched();
    },
    typeLocally(): number {
      h.insertText("k");
      return h.touched();
    },
    flushLocal(): void {
      for (const txn of localTxns.splice(0)) {
        store.applyExternal([{ txn, order: { seq: seq++, agent: "local", counter: 900_000 }, consumed: 900_000 }]);
      }
    },
  };
};

test("a peer arrival costs ONE reconciled block for an idle reader, at every record size", () => {
  for (const n of SIZES) {
    const s = scene(n);
    expect(s.mountCost, `n=${n}: fixture check -- the cold mount really does reconcile every block`).toBe(n);

    const cost = s.peerArrives(n >> 1);
    expect(cost, `n=${n}: an idle reader's peer arrival must reconcile only what changed`).toBe(1);

    handle?.destroy();
    handle = undefined;
    root.innerHTML = "";
  }
});

test("MEASURED DEBT: a peer arrival while the user is typing reconciles the WHOLE record (ADR 023)", () => {
  for (const n of SIZES) {
    const s = scene(n);

    // A caret somewhere in the first block, then one local keystroke -- folded into the mount's
    // own doc, which is what puts it on a different object chain from the Store's.
    const p = root.querySelector("p")!;
    const r = document.createRange();
    r.setStart(p.firstChild!, 3);
    r.collapse(true);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(r);
    expect(s.typeLocally(), `n=${n}: fixture check -- a local keystroke itself stays O(1)`).toBe(1);

    // The expedited flush ADR 023's amendment requires: the Store holds the keystroke BEFORE the
    // render. Data loss is not the defect here -- cost is.
    s.flushLocal();

    const cost = s.peerArrives(n >> 1);
    expect(
      cost,
      `n=${n}: THE DEBT. The Store's doc is not a lineage successor of the doc the mount last ` +
        `projected (the mount folded a local keystroke in place), so projector.ts's foreign-lineage ` +
        `guard resets every cache and the whole record is re-reconciled. Pinned at its real value; ` +
        `if this went DOWN, the debt was paid -- tighten this number, do not widen it.`,
    ).toBe(n);

    // ...and it recovers: the next local keystroke IS a true successor of the setDoc'd doc.
    expect(s.typeLocally(), `n=${n}: the next local keystroke is back on the fast path`).toBe(1);

    handle?.destroy();
    handle = undefined;
    root.innerHTML = "";
  }
});

// PIN ON A NAMED DEBT (ADR 023, "Priced honestly, part two" -- the 2026-08-03 owner-authorised
// correction). NOT the active-typist debt above: nobody types in this scene. The idle-reader row
// at the top of this file asserts 1 for a SINGLE in-order arrival -- the only shape it drove. This
// row is the same idle reader, but the batching scheduler handed the Store TWO peer entries in one
// `applyExternal` call (`refresh()`'s `client.integrate` over a `fresh` batch of more than one
// file -- ordinary, not exotic). Each entry costs its own internal `apply()`, so the resulting
// store's `prevLineage` names the intermediate store after the first entry, not the store the
// mount last rendered; `projector.ts`'s foreign-lineage guard cannot see that as a true successor
// and rebuilds every chunk.
//
// UPDATE CONDITION: this bound tightens to 1 only once local keystrokes reach the Store
// synchronously (see the file header) -- an unrelated change from what causes THIS row, since
// nobody is typing here. If a future fix instead makes multi-entry integrates lineage-transparent
// (e.g. deriving through each intermediate step, or `applyExternal` fast-pathing when every entry
// is in-order), that is what would tighten this specific row -- and when it does, tighten the
// assertion below; never widen it back to keep this file green.
test("MEASURED DEBT: a two-entry applyExternal integrate reconciles the WHOLE record for an idle reader (ADR 023)", () => {
  for (const n of SIZES) {
    const s = scene(n);
    expect(s.mountCost, `n=${n}: fixture check -- the cold mount really does reconcile every block`).toBe(n);

    const cost = s.peerArrivesTwoEntry(n >> 2, n >> 1);
    expect(
      cost,
      `n=${n}: THE DEBT. A single applyExternal call carrying two peer entries costs the Store two ` +
        `internal apply() steps, so the resulting store's prevLineage names the intermediate store, ` +
        `not what the mount last rendered -- projector.ts's foreign-lineage guard cannot verify a ` +
        `true successor and rebuilds every chunk, even though nobody typed. Pinned at its real ` +
        `value; if this went DOWN, the debt was paid -- tighten this number, do not widen it.`,
    ).toBe(n);

    handle?.destroy();
    handle = undefined;
    root.innerHTML = "";
  }
});

// PIN ON A NAMED DEBT (ADR 023, "Priced honestly, part two" -- the 2026-08-03 owner-authorised
// correction). Same family as the two-entry row above -- an idle reader, no typing -- but reached
// by a different door: TWO separate `applyExternal` calls, the second stamped with a seq LOWER
// than the first's (a peer transaction arriving out of causal order, which a render deferred by an
// open composition can accumulate into a single later `setDoc` just as easily as it can accumulate
// a same-order batch). `invalidateFrom` rolls the memo back past the first entry and replays
// forward through both, so `getDoc()` again costs more than one internal `apply()` between this
// render and the last one the mount saw -- same guard, same O(record) rebuild.
//
// UPDATE CONDITION: identical to the two-entry row's -- this tightens to 1 only when the render
// path stops needing more-than-one-step replay to catch up (synchronous local keystrokes are the
// named fix for the ACTIVE-TYPIST debt, not this one; a fix here would have to make out-of-order
// replay lineage-transparent). When this assertion goes red because the number got smaller, that
// is the debt being paid -- tighten it; never widen it back to keep this file green.
test("MEASURED DEBT: an out-of-order peer arrival reconciles the WHOLE record for an idle reader (ADR 023)", () => {
  for (const n of SIZES) {
    const s = scene(n);
    expect(s.mountCost, `n=${n}: fixture check -- the cold mount really does reconcile every block`).toBe(n);

    const cost = s.peerArrivesOutOfOrder(n >> 2, n >> 1);
    expect(
      cost,
      `n=${n}: THE DEBT. A peer entry arriving with a seq lower than one already integrated forces ` +
        `the Store to replay from before that entry through to the end -- more than one internal ` +
        `apply() step -- so the resulting store's prevLineage again names an intermediate store, ` +
        `not what the mount last rendered, and projector.ts's foreign-lineage guard rebuilds every ` +
        `chunk. Pinned at its real value; if this went DOWN, the debt was paid -- tighten this ` +
        `number, do not widen it.`,
    ).toBe(n);

    handle?.destroy();
    handle = undefined;
    root.innerHTML = "";
  }
});
