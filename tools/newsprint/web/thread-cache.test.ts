// @vitest-environment jsdom
import { afterEach, expect, test } from "vitest";
import { addMark, apply, doc, fallbackCollector, marker, pid, serialize, spliceAt, text, tx, type Fallback } from "@zettel/model";
import { readThreads } from "@zettel/marginalia";
import { Client } from "@zettel/collaboration";
import { mountConversation } from "./boot.ts";
import { OP_CORPUS } from "../../../packages/fuzz/src/op-corpus.js";
import {
  classify,
  debugResetThreadCacheForTest,
  debugSetFallbackSinkForTest,
  debugSetThreadReaderForTest,
  decorationsFor,
} from "./threads.ts";

const PROSE = "Zettel is a rich text editing framework that is different.";

const threadedRecord = (n: number) => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const c = new Client("julian", base);
  const handles: string[] = [];
  for (let i = 0; i < n; i++) {
    handles.push(c.comment(1 + i, 2 + i, "test", 1_785_000_000_000 + i).handle);
  }
  return { doc: c.doc, handles, client: c };
};

// One thread over an explicit [from, to) so a deletion can land strictly inside it
// (the `threadedRecord` anchors are one atom wide, where "inside" and "over the whole
// span" are the same edit).
const spanningRecord = (from: number, to: number) => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const c = new Client("julian", base);
  const handle = c.comment(from, to, "test", 1_785_000_000_000).handle;
  return { doc: c.doc, handle };
};

const mountDoc = (d: Parameters<typeof mountConversation>[0]["doc"]) => {
  const editorHost = document.createElement("div");
  const railEl = document.createElement("aside");
  document.body.append(editorHost, railEl);
  const editor = mountConversation({ agent: "julian", doc: d, editorHost });
  return { editor, editorHost, railEl };
};

const mountThreaded = (n: number) => {
  const { doc: d } = threadedRecord(n);
  const editorHost = document.createElement("div");
  const railEl = document.createElement("aside");
  document.body.append(editorHost, railEl);
  const editor = mountConversation({ agent: "julian", doc: d, editorHost });
  return { editor, editorHost, railEl };
};

const meta = { origin: "t", agent: "a" } as const;

// The two helpers the sibling gates (`packages/fuzz/projector-fallback.test.ts`,
// `packages/fuzz/sumtree-fallback.test.ts`) established, adopted here 2026-08-03 by the
// whole-branch review. Before that this file asserted a COUNT — `byLayer().get("threads") ?? 0`
// — which prints a number on failure instead of a shape, and which cannot tell a `cold-start`
// from the `unlisted-shape` that is this layer's whole defect class. Exact reason LISTS are what
// make a re-tagged, swapped or renamed reason go red rather than pass by arithmetic.
const reasonsOf = (all: readonly Fallback[]): string[] => all.map((f) => f.reason);

// Run `body` with the sink installed and return everything it reported. Priming happens OUTSIDE:
// `classify(d)` on a brand-new doc is necessarily a cache miss, i.e. the legitimate `cold-start`
// reason, and wrapping the prime would smear it across every assertion below.
const collectFallbacks = (body: () => void): Fallback[] => {
  const c = fallbackCollector();
  const restore = debugSetFallbackSinkForTest(c.sink);
  try {
    body();
  } finally {
    restore();
  }
  return [...c.all()];
};

let resetReader: (() => void) | null = null;

afterEach(() => {
  resetReader?.();
  resetReader = null;
  debugResetThreadCacheForTest();
  document.body.replaceChildren();
});

test("pure text splice reuses thread views: project plus rail paint read zero threads", () => {
  let reads = 0;
  resetReader = debugSetThreadReaderForTest((d, opts) => {
    reads++;
    return readThreads(d, opts);
  });
  const { editor, editorHost, railEl } = mountThreaded(25);
  try {
    expect(reads).toBeGreaterThan(0); // warmup: initial project/paint built the cache
    reads = 0;

    const at = 1 + PROSE.length;
    editor.dispatch(
      spliceAt(editor.doc, at, 0, [text(pid("typing", 0), "x")]),
      { select: { lo: at + 1, hi: at + 1 } },
    );

    expect(reads).toBe(0);
  } finally {
    editor.destroy();
    editorHost.remove();
    railEl.remove();
  }
});

test("pure text splice before a thread translates cached decoration offsets", () => {
  let reads = 0;
  resetReader = debugSetThreadReaderForTest((d, opts) => {
    reads++;
    return readThreads(d, opts);
  });
  const { editor, editorHost, railEl } = mountThreaded(1);
  try {
    expect(readThreads(editor.doc)[0]!.anchor).toEqual({ from: 1, to: 2 });
    expect(reads).toBeGreaterThan(0);
    reads = 0;

    editor.dispatch(
      spliceAt(editor.doc, 1, 0, [text(pid("typing-before", 0), "x")]),
      { select: { lo: 2, hi: 2 } },
    );

    expect(reads).toBe(0);
    const decoration = decorationsFor(editor.doc)[0]!;
    expect("block" in decoration).toBe(true);
    if (!("block" in decoration)) throw new Error("expected block-relative decoration");
    const markerOffset = editor.doc.store.offsetOf(decoration.block)!;
    expect({
      from: markerOffset + 1 + decoration.from,
      to: markerOffset + 1 + decoration.to,
    }).toEqual(readThreads(editor.doc)[0]!.anchor);
  } finally {
    editor.destroy();
    editorHost.remove();
    railEl.remove();
  }
});

// A deletion drops liveLength while leaving fullLength alone (the atoms tombstone
// in place), so the insertion-shaped guard `liveDelta === fullDelta` excluded every
// backspace by construction. Backspace fell through to a full read on each keystroke
// -- 1265ms per keypress on docs/roadmap.zettel against ~0ms for typing.
test("pure backspace reuses thread views: project plus rail paint read zero threads", () => {
  let reads = 0;
  resetReader = debugSetThreadReaderForTest((d, opts) => {
    reads++;
    return readThreads(d, opts);
  });
  const { editor, editorHost, railEl } = mountThreaded(25);
  try {
    expect(reads).toBeGreaterThan(0); // warmup: initial project/paint built the cache
    reads = 0;

    const at = 1 + PROSE.length;
    editor.dispatch(
      spliceAt(editor.doc, at - 1, 1, undefined, undefined, undefined, pid("backspace", 0)),
      { select: { lo: at - 1, hi: at - 1 } },
    );

    expect(reads).toBe(0);
  } finally {
    editor.destroy();
    editorHost.remove();
    railEl.remove();
  }
});

// The fast path must AGREE with the full read, not merely skip it. Deleting inside
// the anchor shortens both the resolved range and the cached anchorText.
test("backspace inside a thread anchor translates to the same views a full read gives", () => {
  const { doc: d } = spanningRecord(1, 8);
  const { editor, editorHost, railEl } = mountDoc(d);
  try {
    expect(readThreads(editor.doc)[0]!.anchor).toEqual({ from: 1, to: 8 });

    editor.dispatch( // strictly inside: [4,5) within [1,8)
      spliceAt(editor.doc, 4, 1, undefined, undefined, undefined, pid("backspace", 0)),
      { select: { lo: 4, hi: 4 } },
    );

    const viaCache = classify(editor.doc);
    debugResetThreadCacheForTest();
    const viaFullRead = classify(editor.doc);

    expect(viaCache.counts).toEqual(viaFullRead.counts);
    expect(viaCache.open.map((v) => [v.thread.handle, v.thread.anchor, v.thread.anchorText]))
      .toEqual(viaFullRead.open.map((v) => [v.thread.handle, v.thread.anchor, v.thread.anchorText]));
    expect(viaCache.group.map((v) => [v.thread.handle, v.thread.anchor, v.thread.anchorText]))
      .toEqual(viaFullRead.group.map((v) => [v.thread.handle, v.thread.anchor, v.thread.anchorText]));
  } finally {
    editor.destroy();
    editorHost.remove();
    railEl.remove();
  }
});

// Deleting the whole anchored span collapses the thread to zero width -- the ORPHAN
// state. The fast path must move it out of `open` and into the orphaned count, or a
// stale "open" thread survives its own text.
test("backspace over a thread's whole anchor orphans it exactly as a full read does", () => {
  const { editor, editorHost, railEl } = mountThreaded(1);
  try {
    expect(classify(editor.doc).open).toHaveLength(1);

    editor.dispatch(
      spliceAt(editor.doc, 1, 1, undefined, undefined, undefined, pid("backspace", 0)),
      { select: { lo: 1, hi: 1 } },
    );

    const viaCache = classify(editor.doc);
    debugResetThreadCacheForTest();
    const viaFullRead = classify(editor.doc);

    expect(viaCache.open).toHaveLength(viaFullRead.open.length);
    expect(viaCache.counts).toEqual(viaFullRead.counts);
    expect(viaFullRead.counts.orphaned).toBe(1); // fixture check: this really is the orphaning case
  } finally {
    editor.destroy();
    editorHost.remove();
    railEl.remove();
  }
});

test("mark transaction invalidates thread views once across project plus rail paint", () => {
  let reads = 0;
  resetReader = debugSetThreadReaderForTest((d, opts) => {
    reads++;
    return readThreads(d, opts);
  });
  const { editor, editorHost, railEl } = mountThreaded(25);
  try {
    expect(reads).toBeGreaterThan(0);
    reads = 0;

    editor.dispatch(addMark(editor.doc, 1, 2, "bold", pid("mark", 0), true));

    expect(reads).toBe(1);
  } finally {
    editor.destroy();
    editorHost.remove();
    railEl.remove();
  }
});

// UNDO of a deletion is a REVIVE: atoms come back to life in place, so live length grows while
// full length never moved. That is a third edit shape, matching neither the insertion signature
// (live and full grow together) nor the deletion one (live drops, full still). It fell through
// to a full O(record) read for the same structural reason backspace used to -- measured at
// ~700ms per undo on the roadmap record, against ~0ms for the delete that preceded it.
test("undoing a deletion reuses thread views: project plus rail paint read zero threads", () => {
  let reads = 0;
  resetReader = debugSetThreadReaderForTest((d, opts) => {
    reads++;
    return readThreads(d, opts);
  });
  const { editor, editorHost, railEl } = mountThreaded(25);
  try {
    const at = 1 + PROSE.length;
    editor.dispatch(
      spliceAt(editor.doc, at - 1, 1, undefined, undefined, undefined, pid("backspace", 0)),
      { select: { lo: at - 1, hi: at - 1 } },
    );
    expect(reads).toBeGreaterThan(0); // warmup: the delete itself built/translated the cache
    reads = 0;

    editor.undo();

    expect(reads, "an undo must not re-read the whole record").toBe(0);
  } finally {
    editor.destroy();
    editorHost.remove();
    railEl.remove();
  }
});

// Skipping the read is worthless if the answer is wrong. Reviving must restore exactly the
// views a full read gives -- same anchor range, same anchorText -- or the fast path is just a
// faster way to be stale.
test("undoing a deletion inside an anchor restores the same views a full read gives", () => {
  const { doc: d } = spanningRecord(1, 8);
  const { editor, editorHost, railEl } = mountDoc(d);
  try {
    const before = classify(editor.doc).open[0]!.thread;
    expect(before.anchor).toEqual({ from: 1, to: 8 });

    editor.dispatch( // strictly inside: [4,5) within [1,8)
      spliceAt(editor.doc, 4, 1, undefined, undefined, undefined, pid("backspace", 0)),
      { select: { lo: 4, hi: 4 } },
    );
    expect(classify(editor.doc).open[0]!.thread.anchor).toEqual({ from: 1, to: 7 });

    editor.undo();

    const viaCache = classify(editor.doc);
    debugResetThreadCacheForTest();
    const viaFullRead = classify(editor.doc);

    expect(viaCache.counts).toEqual(viaFullRead.counts);
    expect(viaCache.open.map((v) => [v.thread.handle, v.thread.anchor, v.thread.anchorText]))
      .toEqual(viaFullRead.open.map((v) => [v.thread.handle, v.thread.anchor, v.thread.anchorText]));
    // ...and the undo genuinely put the text back, not merely agreed about a wrong answer.
    expect(viaCache.open[0]!.thread.anchor).toEqual(before.anchor);
    expect(viaCache.open[0]!.thread.anchorText).toBe(before.anchorText);
  } finally {
    editor.destroy();
    editorHost.remove();
    railEl.remove();
  }
});

// NEGATIVE GATE: no corpus shape may reach the fallback, GENERATION BY GENERATION.
//
// The sink is installed AFTER priming, not around it: `classify(d)` on a brand-new doc is
// necessarily a cache miss, which is the "cold-start" reason `classify` itself names as
// legitimate (threads.ts, next to the `fallbackSink` call). Wrapping the prime call in the sink
// too would report that legitimate cold start on every iteration, failing this gate on member 1
// regardless of which shape is under test -- the sink would be observing the harness, not the
// member.
//
// This drives `member.steps(d)` -- EVERY intermediate document the member produces, in order --
// not just the final one, because that is what a real editor session does: `classify` runs once
// per committed doc version, never once per multi-transaction edit. A member built from two
// transactions (`undo-revive`: delete then revive; `multi-range`: cut then insert) is two
// generations, and skipping the first is a different question (external-apply arriving in a
// batch) with its own pinned gate below -- conflating the two made this gate fail on
// `undo-revive` with a lineage-chain break that had nothing to do with either shape's own
// arithmetic (see Task 9's report).
// THE NAME CARRIES ITS QUALIFIER, and 2026-08-05 it had to earn a second one -- IN THE NAME, not
// only down here. This gate asserted a flat `[]` for every member, under a title that said "no
// op-corpus shape", until the corpus gained `retire-promotes-runner-up` -- its first MARK-ONLY
// member, three generations that move the mark log and REUSE the store object. One shape now does
// reach a full read, so the old title had become false and was rewritten rather than left standing
// over a comment that explained it away: a title is what a CI reader sees, and this branch spent
// the same commit deleting a stale sentence from `op-corpus.ts`'s KNOWN HOLES for exactly this.
//
// There is no fast path here for a mark-only successor and there never was:
// `pureEditFromPrevious`'s FIRST ordered clause is `d.store.lineage === previous.lineage ->
// mark-log-changed`, written deliberately so a bold does not report `foreign-lineage` and send a
// triager after the batch gap. So the member reports `mark-log-changed` once per generation,
// correctly, by this layer's own design.
//
// It is amended the way `projector-fallback.test.ts`'s leaf-aligned pin already does it -- a
// per-member map of MEASURED expectations plus a `toBeDefined()` that fails CLOSED on a new
// member -- rather than by excluding the member or relaxing to a count. The flat `[]` is still
// what every splice-shaped member must produce; what changed is that this file now says out loud
// which shape it does not have a fast path for, instead of a green that quietly covered none.
//
// If the mark-only entry ever goes to `[]`, threads learned to reuse a cache across a mark-log
// change: update this map, this title, and the `mark-log-changed` positive control below.
//
// AMENDED AGAIN 2026-08-05 (Reading API v1, Task 9), and the title earned a THIRD qualifier for
// the same reason it earned its second. `input-rule-list` is a splice-shaped member whose SECOND
// generation carries two splice ops in ONE transaction -- the store advances two steps, so the
// lineage guard fires before the mark log is consulted and the member reports `foreign-lineage`.
// "no SPLICE-shaped shape sends threads to a full read" had therefore become false. The gap it
// names is not new (audit row 6, note 2, and the batch PIN below); what is new is that the corpus
// now reaches it WITHOUT skipping a generation, which is how a real editor meets it -- an input
// rule fires on Space and emits exactly that transaction.
test(
  "no SINGLE-SPLICE op-corpus shape sends threads to a full read, generation by generation -- " +
  "a MARK-ONLY shape reports mark-log-changed once per generation, and a transaction carrying " +
  "TWO splice ops reports foreign-lineage (audit note 2), both by this layer's own design",
  () => {
    const EXPECTED: Record<string, readonly string[]> = {
      typing: [], backspace: [], "undo-revive": [], paste: [], "multi-range": [],
      "contiguous-double-insert": [], "two-seat-duel": [],
      // Measured, `threadedRecord(4)`: one `mark-log-changed` per generation, three generations.
      "retire-promotes-runner-up": ["mark-log-changed", "mark-log-changed", "mark-log-changed"],
      // Added 2026-08-05 with the members themselves (Reading API v1, Task 9). This map failed
      // CLOSED on both, which is the third and fourth time the `toBeDefined()` has caught a new
      // member rather than defaulting it green.
      //
      // Measured, `threadedRecord(4)`. `input-rule-list`: gen1 (a plain block insert) is clean;
      // gen2 -- ONE transaction carrying TWO splice ops -- advances the store TWO steps, so the
      // lineage guard reports `foreign-lineage` before the mark log is ever consulted. That is
      // audit NOTE 2 stated exactly ("any single transaction carrying two or more splice ops
      // arrives the same way"), and this is the corpus's first member that exhibits it without
      // skipping a generation -- the batch PIN below has to skip one to produce it.
      "input-rule-list": ["foreign-lineage"],
      // `indent-batch`: gen1 (the list insert) is clean; gen2 (one splice PLUS an `indent` mark)
      // and gen3 (a lone `indent` mark) each swap the `markOps` array, so each reports
      // `mark-log-changed` -- the same design answer `retire-promotes-runner-up` gets, reached by
      // a different route (gen2's store DID advance; it is the mark log that has no fast path).
      "indent-batch": ["mark-log-changed", "mark-log-changed"],
    };
    for (const member of OP_CORPUS) {
      if (member.pending !== undefined) continue; // declared, not yet runnable -- see op-corpus.ts
      const expected = EXPECTED[member.name];
      expect(expected, `corpus member "${member.name}" is not accounted for here -- a new member needs a measured entry, not a default`).toBeDefined();
      const { doc: d } = threadedRecord(4);
      classify(d);                    // prime, as a real session has -- sink not yet installed
      try {
        const reported = collectFallbacks(() => { for (const generation of member.steps(d)) classify(generation); });
        // The exact reason LIST, not a count: on failure this names the shape that fell through
        // ("unlisted-shape", "foreign-lineage", ...) rather than printing `1`, which is what spec
        // criterion 4 asks for and what the two sibling gates already do.
        expect(
          reasonsOf(reported),
          `corpus shape "${member.name}" reached the threads fallback`,
        ).toEqual(expected);
      } finally {
        debugResetThreadCacheForTest();
      }
    }
  },
);

// ── POSITIVE CONTROLS, one per reason ──────────────────────────────────────────
//
// The gate above cannot tell "nothing happened" from "nothing was reported", so deleting the
// reporting call would turn it green. These force each fallback and insist it is heard BY NAME.
//
// Why one per reason and not one in total (whole-branch review, 2026-08-03): until this commit the
// single control asserted `reason` with `.toMatch(/\S/)` — an assertion whose own message read
// "the report must name why the fast path declined" while its predicate accepted any non-empty
// string. Measured: swapping the reason ternary's arms left 462 tests passing and 0 failing, and
// replacing the whole expression with the constant `"z"` left 389 passing and 0 failing. The
// vocabulary was documentation, not a contract. It is a contract now.

// LAYER PINNED HERE, not just the reason. `layer: "threads"` is asserted nowhere else in this
// file; the whole-object `toEqual` makes a mis-tagged layer (which would route a real alarm to the
// wrong owner, and silently empty every `byLayer("threads")` query) go red.
test("cold start: the first classify of a session reports cold-start, on the threads layer", () => {
  const { doc: d } = threadedRecord(4);
  const reported = collectFallbacks(() => { classify(d); });
  expect(reported).toEqual([{ layer: "threads", reason: "cold-start" }]);
});

// A mark-only transaction through the editor's own txn loop: `apply` leaves the store ALONE for a
// pure mark op, so `d.store` is reused by identity and only `markOps` moves. That is the shape a
// bold, a resolve or an anchor retraction has in the live editor.
//
// This control and the `foreign-lineage` one below are a PAIR, and each is the other's
// counterexample: a mark-only txn reuses the store (so its `prevLineage` is the store's own
// predecessor, never the cached entry's lineage), while a replayed doc differs in BOTH markOps and
// lineage. No single-clause ordering satisfies both -- reorder `pureEditFromPrevious`'s guard
// either way and one of these two goes red naming the swap.
test("a mark-only transaction reports mark-log-changed, not foreign-lineage", () => {
  const { doc: d } = threadedRecord(4);
  classify(d); // prime, sink not yet installed
  const reported = collectFallbacks(() => {
    const marked = apply(d, tx(meta, addMark(d, 1, 2, "bold", pid("mark", 0), true)));
    expect(marked.store, "fixture check: a pure mark op reuses the store by identity").toBe(d.store);
    expect(marked.markOps, "fixture check: ...and moves the mark log").not.toBe(d.markOps);
    classify(marked);
  });
  expect(reasonsOf(reported)).toEqual(["mark-log-changed"]);
});

// A doc the Client REPLAYED -- an OUT-OF-ORDER (straggler) arrival, which is the shape that still
// makes the Store replay more than one step.
//
// WHY THIS TEST EXISTS IN THIS FORM (whole-branch review, 2026-08-03). Its ancestor was the file's
// only pre-split positive control, and it carried a comment asserting the opposite of what it did
// -- "the resulting doc is a genuine successor (its `store.prevLineage` is `d`'s lineage) ... which
// `pureEditFromPrevious` rejects on sight [as a mark change]". Measured then: `sameStore false,
// singleStep false`. It was exercising the LINEAGE arm while claiming the MARK arm, and the fused
// `unlisted-shape-or-mark-change` string plus a `/\S/` predicate is what let a wrong claim about
// which cause was under test survive. The fix replaced the prose claim with the two FIXTURE CHECKS
// below, so that a change to the Store could not silently repoint this control at a different arm.
//
// WHY THE INPUT CHANGED (merge of `main`, 2026-08-04) -- and it is the fixture checks that caught
// it, exactly as they were built to. The input used to be `client.comment(...)`, a LOCAL commit,
// which reached `foreign-lineage` only because `Store.getDoc()` re-derived the whole log from
// `base` on every mutation. ADR 023's condition 1 landed on `main` (`e1a7785` suffix replay,
// `7216a44` checkpoint replay): the memo is now a known PREFIX of the sorted log, so an entry
// landing at or after it costs ONE `apply` and the resulting store IS a single-step successor.
// The second fixture check went red rather than the assertion, so this control announced that it
// had stopped testing its own arm instead of quietly testing another one.
//
// MEASURED on the merged tree, `classify` reasons per arrival shape through the real `Client`:
//
//   in-order single peer arrival (peer has seen the log, its seq outranks)  singleStep true   []
//   straggler: peer entry sorting BEFORE entries already integrated         singleStep false  foreign-lineage
//   batch: one `integrate` call carrying two peer entries                   singleStep false  foreign-lineage
//   local `client.comment` (this test's OLD input)                          singleStep true   mark-log-changed
//
// So the reason is still reachable, and through the ordinary public API -- `Client.integrate` with
// a file minted by a peer that had not yet seen this seat's transactions is the everyday sneakernet
// straggler, not an exotic input. ADR 023 reaches the identical conclusion one layer up, from its
// own measurements: see "Priced honestly, part two" in `docs/decisions/023-editor-derives-from-store.md`,
// whose corrected table names a two-entry integrate and an out-of-order arrival as the two shapes
// that break the `prevLineage` guard for an idle reader. Two layers, two independent measurements,
// one mechanism -- `prevLineage` records only the immediately preceding step.
test("a straggler arrival replayed by the Client reports foreign-lineage", () => {
  const { doc: d, client } = threadedRecord(4);
  // WHY TWO LOCAL EDITS WERE ADDED HERE (spec unplaced-islands, Task 7, 2026-08-19): a comment no
  // longer touches the store AT ALL (it files into `doc.unplaced`, no splice -- spec §1.2), so
  // `threadedRecord`'s four comments alone leave `d.store` byte-identical to the record's
  // ORIGINAL base -- zero steps, not four. That collapsed this test's own fixture checks below:
  // a straggler landing one step off `d`'s (unmoved) store used to read as `foreign-lineage`
  // because `d` itself was already several steps downstream; with `d` back at step zero, the
  // straggler's replay coincided with it. Two ordinary local text edits (real splices) after
  // capturing `d` give `client.doc` genuine runway beyond `d` again, restoring the shape this
  // control exists to exercise -- the same remedy this test's own header describes being applied
  // once before, for the identical reason: a fixture drifting out from under an assertion that
  // still reads as green for the wrong shape.
  client.insertText(0, "A", "test", 1_785_000_000_100);
  client.insertText(0, "B", "test", 1_785_000_000_101);
  // A peer that has NOT seen this seat's four comments, so its Lamport seq is 1 and its entry
  // sorts BEFORE entries already in the log -- `invalidateFrom` rolls the memo back and replays.
  const lagging = new Client("lag", serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE))));
  const straggler = lagging.insertText(1, "R", "test", 1_785_000_000_001);
  classify(d); // prime, sink not yet installed
  client.integrate([straggler]);
  const replayed = client.doc;
  expect(replayed.store.lineage, "fixture check: not the same store").not.toBe(d.store.lineage);
  expect(replayed.store.prevLineage, "fixture check: nor a single-step successor of it").not.toBe(d.store.lineage);
  const reported = collectFallbacks(() => { classify(replayed); });
  expect(reasonsOf(reported)).toEqual(["foreign-lineage"]);
});

// THE OTHER HALF OF THE SAME MEASUREMENT, and it is a gate on a gap that CLOSED rather than a pin
// on one that is open. Before ADR 023's condition 1, every external arrival re-derived from `base`
// and reached this layer's fallback with `foreign-lineage`; the row above used to be the only
// observable shape. An in-order arrival now reaches the THREADS FAST PATH with zero fallbacks.
//
// This is asserted, not merely noted, because the improvement is worth exactly as much as the test
// that would go red if it regressed -- and because the pair is what makes the row above meaningful:
// without this one, "a straggler reports foreign-lineage" is consistent with "every arrival does",
// which is what was true before the merge. The two together say the Store's suffix fast path is
// what separates them.
test("an IN-ORDER peer arrival reaches the threads fast path -- ADR 023's suffix replay, gated", () => {
  const { doc: d, client } = threadedRecord(4);
  // The peer has integrated this seat's files, so its clock is past them and its next edit sorts
  // AFTER everything in the log: the in-order case, which is the overwhelmingly common one.
  const peer = new Client("peer", serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE))));
  peer.integrate(client.files());
  const inOrder = peer.insertText(1, "Q", "test", 1_785_000_009_000);
  classify(d); // prime, sink not yet installed
  client.integrate([inOrder]);
  const arrived = client.doc;
  expect(arrived.store.prevLineage, "fixture check: an in-order arrival IS a single-step successor -- if this goes red the Store stopped extending its memo, and the row above absorbs this shape again").toBe(d.store.lineage);
  expect(arrived.markOps, "fixture check: a plain text insert leaves the mark log alone, so `mark-log-changed` cannot be what keeps this off the fallback").toBe(d.markOps);
  const reported = collectFallbacks(() => { classify(arrived); });
  expect(reasonsOf(reported), "an in-order peer arrival must stay on the fast path").toEqual([]);
});

// THE DEFECT-CLASS CONTROL. A single-step successor -- same markOps, `prevLineage` exactly the
// cached entry -- whose arithmetic matches none of the three whitelisted shapes: one splice that
// DELETES and INSERTS at once (live -1, full +2), which is what a replace-selection produces when
// the editor emits it as one op rather than the corpus's two transactions. Nothing about the
// lineage or the mark log is wrong here; the whitelist simply does not list this shape. That is
// the state every prior incident on this layer was in, and before the split it reported under the
// same string as a mark change.
test("a delete-and-insert in one splice reports unlisted-shape", () => {
  const { doc: d } = threadedRecord(4);
  classify(d); // prime, sink not yet installed
  const reported = collectFallbacks(() => {
    const replaced = apply(d, tx(meta, spliceAt(d, 10, 3, [text(pid("ins", 0), "zz")], undefined, undefined, pid("del", 0))));
    expect(replaced.markOps, "fixture check: the mark log is untouched, so this cannot be mark-log-changed").toBe(d.markOps);
    expect(replaced.store.prevLineage, "fixture check: a single-step successor, so this cannot be foreign-lineage").toBe(d.store.lineage);
    classify(replaced);
  });
  expect(reasonsOf(reported)).toEqual(["unlisted-shape"]);
});

// `unpatchable-anchor` -- the arm where the WHITELIST is right and the patch arithmetic is not.
// Reached through `debugSetThreadReaderForTest`, the house-approved test seam this file already
// uses above, because no realistic input reaches it: measured by brute force over 3,200
// single-range deletions (7 anchor layouts x every offset 0..58 x 6 widths, on this record) --
// every one stayed on the fast path, so `patchAnchorText`'s `null` returns are never taken by a
// well-formed edit. ADR 022's exception allows a control "at whatever level can construct one";
// this is that level, and the reader double lies about exactly one thing (anchorText length) so
// the arm under test is the only thing it can trip.
//
// What it protects: the arm exists so a thread whose text cannot be patched forces a full read
// instead of publishing a stale anchorText. Without a control, deleting the `return null` at
// `translateClassification`'s unpatchable branch would ship stale strings silently.
test("a thread whose anchor text cannot be patched reports unpatchable-anchor", () => {
  const { doc: d } = spanningRecord(1, 8);
  // Truncate every anchorText to one character: the anchor RANGE stays honest, so the deletion
  // branch's `nextLength === oldLength - overlap` check still passes and the failure lands on
  // `patched.length === nextLength` -- the unpatchable arm, and no other.
  resetReader = debugSetThreadReaderForTest((dd, opts) =>
    readThreads(dd, opts).map((t) => ({ ...t, anchorText: t.anchorText.slice(0, 1) })));
  classify(d); // prime under the lying reader, sink not yet installed
  const reported = collectFallbacks(() => {
    classify(apply(d, tx(meta, spliceAt(d, 4, 1, undefined, undefined, undefined, pid("del", 0))))); // strictly inside [1,8)
  });
  expect(reasonsOf(reported)).toEqual(["unpatchable-anchor"]);
});

// PIN -- a second positive control, and its obituary is written into its own name. This drives
// the multi-generation jump ON PURPOSE: prime, then classify ONLY THE FINAL generation a
// multi-step member produces, skipping every intermediate one -- the shape an external-apply
// batch produces, where N committed versions can arrive between paints and only the last one is
// ever classified. This pins the gap named in
// `docs/superpowers/audits/2026-08-03-keypress-fallback-audit.md`, row 6 ("EXTERNAL-APPLY") and
// its "external-apply row, and when it collapses" note: `threads.ts` has no fast path for a doc
// that advances more than one committed generation between `classify` calls.
//
// Finding 1 (Task 9 review round 1) caught the first version of this comment overclaiming: it is
// NOT true that `pureEditFromPrevious`'s lineage guard "rejects this on sight" for every
// multi-step member. `undo-revive` and `multi-range`'s NET deltas (see `op-corpus.ts`'s header
// and their own comments) satisfy none of the three arithmetic branches' entry conditions either
// -- their fallback would keep firing even if the guard were relaxed to walk a multi-generation
// lineage chain. `contiguous-double-insert` is different: its net delta (live +2, full +2) DOES
// satisfy the insertion branch, so the lineage guard is the ONLY thing standing between it and
// the fast path. It is the load-bearing member: it is the one whose fallback DISAPPEARS when the
// gap closes.
//
// WHAT THE REASON SPLIT ADDED (2026-08-03, whole-branch review). This pin used to assert a count,
// so the other two members really were non-discriminating -- their count stays 1 either way. Now
// it asserts the exact reason, and `foreign-lineage` is a distinct string from `unlisted-shape`:
// relax the lineage guard and ALL THREE go red, the load-bearing one because its list empties and
// the other two because their reason changes to the shape their arithmetic actually fails on.
// They are still coverage rather than the tripwire -- only the load-bearing member's list goes to
// `[]` -- but they are no longer permanently-true.
//
// If the load-bearing member's assertion ever goes red BY GOING GREEN -- the sink stops firing for
// its batch jump -- that means the fast path learned to span multiple generations. That is
// progress, not a regression: update this gate to assert `[]` for that member, update the audit
// row, and update the `docs/roadmap.zettel` line Task 9 added for this exact gap.
test(
  "PIN: skipping straight to the final generation of contiguous-double-insert still trips the " +
  "fallback with foreign-lineage -- the external-apply batch gap (audit row 6). If this ever goes " +
  "green, the fast path learned batches: update this gate, the audit row, and the docs/roadmap.zettel line.",
  () => {
    const { doc: probe } = threadedRecord(4);
    // "MULTI-STEP" IS NOT THE SUBJECT -- a multi-step STORE ADVANCE is, which is what the lineage
    // guard can be foreign about. Narrowed 2026-08-05 when the corpus gained
    // `retire-promotes-runner-up`, its first MARK-ONLY member: three generations all reusing the
    // same store object, so skipping to the last one jumps the store ZERO steps and
    // `pureEditFromPrevious` never reaches its lineage clause (it reports `mark-log-changed` from
    // the clause before it, which is the headroom gate's business, not this pin's). Asserting
    // `foreign-lineage` for it would have been asserting a batch gap on a member that structurally
    // cannot produce one. The `> 0` floor and the load-bearing-member check below are what keep
    // this narrowing from quietly emptying the pin.
    const multiStepMembers = OP_CORPUS.filter((m) =>
      m.pending === undefined && m.steps(probe).length > 1 && m.apply(probe).store.lineage !== probe.store.lineage);
    expect(multiStepMembers.length, "this pin has nothing to pin if no multi-step corpus member exists").toBeGreaterThan(0);
    const discriminating = multiStepMembers.find((m) => m.name === "contiguous-double-insert");
    expect(discriminating, "this pin's load-bearing member is missing or renamed -- see op-corpus.ts's comment on contiguous-double-insert").toBeDefined();

    for (const member of multiStepMembers) {
      const { doc: d } = threadedRecord(4);
      classify(d); // prime, sink not yet installed
      try {
        // the batch jump: skips every intermediate generation on purpose
        const reported = collectFallbacks(() => { classify(member.apply(d)); });
        const message = member === discriminating
          ? `"${member.name}" is this pin's load-bearing member -- if this stops reporting foreign-lineage, the fast path learned batches; update this gate, the audit row, and the roadmap line`
          : `"${member.name}" (coverage -- its net delta matches no whitelisted shape either, so closing the lineage gap would turn this into "unlisted-shape" rather than into []; see op-corpus.ts)`;
        expect(reasonsOf(reported), message).toEqual(["foreign-lineage"]);
      } finally {
        debugResetThreadCacheForTest();
      }
    }
  },
);

test("a pure text splice while a proposal is OPEN declines translation, so spans are re-read (spec §5, cache)", () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const bot = new Client("cc/bot", base);
  const s = bot.suggest(1, 1 + PROSE.length, `NEW ${PROSE}`, undefined, "suggest/mcp");
  const { editor, editorHost, railEl } = mountDoc(bot.doc);
  try {
    const before = classify(editor.doc).open.find((v) => v.thread.handle === s.handle)!;
    expect(before.thread.proposal!.inserts[0]).toMatchObject({ from: 1, to: 5, text: "NEW " });

    // A pure insertion BEFORE the proposal: exactly the shape the cache translates for anchors.
    editor.dispatch(spliceAt(editor.doc, 1, 0, [text(pid("typing-before", 0), "xx")]), { select: { lo: 3, hi: 3 } });

    const after = classify(editor.doc).open.find((v) => v.thread.handle === s.handle)!;
    const fresh = readThreads(editor.doc).find((t) => t.handle === s.handle)!;
    expect(after.thread.proposal!.inserts[0]).toEqual(fresh.proposal!.inserts[0]); // { from: 3, to: 7, text: "NEW " }, never the stale 1..5
    expect(after.thread.proposal!.inserts[0]!.from).toBe(3);
  } finally {
    editor.destroy(); editorHost.remove(); railEl.remove();
  }
});
