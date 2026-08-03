// @vitest-environment jsdom
import { afterEach, expect, test } from "vitest";
import { addMark, doc, fallbackCollector, marker, pid, serialize, spliceAt, text } from "@zettel/model";
import { readThreads } from "@zettel/marginalia";
import { Client } from "../../collab-proto/src/client-core.ts";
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
    handles.push(c.comment(1 + i, 2 + i, 1_785_000_000_000 + i).handle);
  }
  return { doc: c.doc, handles, client: c };
};

// One thread over an explicit [from, to) so a deletion can land strictly inside it
// (the `threadedRecord` anchors are one atom wide, where "inside" and "over the whole
// span" are the same edit).
const spanningRecord = (from: number, to: number) => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const c = new Client("julian", base);
  const handle = c.comment(from, to, 1_785_000_000_000).handle;
  return { doc: c.doc, handle };
};

const mountDoc = (d: Parameters<typeof mountConversation>[0]["doc"]) => {
  const editorHost = document.createElement("div");
  const railEl = document.createElement("aside");
  document.body.append(editorHost, railEl);
  const editor = mountConversation({ agent: "julian", doc: d, editorHost, railEl });
  return { editor, editorHost, railEl };
};

const mountThreaded = (n: number) => {
  const { doc: d } = threadedRecord(n);
  const editorHost = document.createElement("div");
  const railEl = document.createElement("aside");
  document.body.append(editorHost, railEl);
  const editor = mountConversation({ agent: "julian", doc: d, editorHost, railEl });
  return { editor, editorHost, railEl };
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
test("no op-corpus shape sends threads to a full read, generation by generation", () => {
  for (const member of OP_CORPUS) {
    if (member.pending !== undefined) continue; // declared, not yet runnable -- see op-corpus.ts
    const { doc: d } = threadedRecord(4);
    classify(d);                    // prime, as a real session has -- sink not yet installed
    const c = fallbackCollector();
    const restore = debugSetFallbackSinkForTest(c.sink);
    try {
      for (const generation of member.steps(d)) classify(generation);
      expect(c.byLayer().get("threads") ?? 0, `corpus shape "${member.name}" reached the threads fallback`).toBe(0);
    } finally {
      restore();
      debugResetThreadCacheForTest();
    }
  }
});

// POSITIVE CONTROL: the gate above cannot tell "nothing happened" from "nothing was reported", so
// deleting the reporting call would turn it green. This forces the fallback and insists it is
// heard. A mark-log change is the documented fallback cause and needs no internal API to reach --
// `withNewMark` is a second `c.comment(...)` call on the SAME client that built `d`, so the
// resulting doc is a genuine successor (its `store.prevLineage` is `d`'s lineage) with a different
// `markOps` identity, which `pureEditFromPrevious` (:122) rejects on sight.
test("a forced threads fallback reports through the sink", () => {
  const c = fallbackCollector();
  const restore = debugSetFallbackSinkForTest(c.sink);
  try {
    const { doc: d, handles, client } = threadedRecord(4);
    classify(d);
    client.comment(1, 2, 1_785_000_099_999);
    const withNewMark = client.doc;
    classify(withNewMark);
    expect(c.count(), "a forced fallback must be reported, or the negative gate proves nothing").toBeGreaterThanOrEqual(1);
    expect(c.byLayer().get("threads")).toBeGreaterThanOrEqual(1);
    expect(c.all()[0]!.reason, "the report must name why the fast path declined").toMatch(/\S/);
    void handles;
  } finally {
    restore();
    debugResetThreadCacheForTest();
  }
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
// NOT true that `pureEditFromPrevious`'s lineage guard (:133) "rejects this on sight" for every
// multi-step member. `undo-revive` and `multi-range`'s NET deltas (see `op-corpus.ts`'s header
// and their own comments) satisfy none of the three arithmetic branches' entry conditions either
// -- their fallback would keep firing even if :133 were relaxed to walk a multi-generation
// lineage chain, so they do not discriminate this guard; they are coverage, not the tripwire.
// `contiguous-double-insert` is different: its net delta (live +2, full +2) DOES satisfy the
// insertion branch, so :133 is the ONLY thing standing between it and the fast path. It is the
// load-bearing member for this pin -- the loop below still runs every multi-step member as
// coverage, but the dedicated assertion naming `discriminating` below is what makes this test an
// actual tripwire rather than a permanently-true claim.
//
// If the load-bearing member's own assertion ever goes red BY GOING GREEN -- the sink stops
// firing for its batch jump -- that means the fast path learned to span multiple generations.
// That is progress, not a regression: update this gate to assert zero for that member, update the
// audit row, and update the `docs/roadmap.zettel` line Task 9 added for this exact gap.
test(
  "PIN: skipping straight to the final generation of contiguous-double-insert still trips the " +
  "fallback -- the external-apply batch gap (audit row 6). If this ever goes green, the fast " +
  "path learned batches: update this gate, the audit row, and the docs/roadmap.zettel line.",
  () => {
    const { doc: probe } = threadedRecord(4);
    const multiStepMembers = OP_CORPUS.filter((m) => m.pending === undefined && m.steps(probe).length > 1);
    expect(multiStepMembers.length, "this pin has nothing to pin if no multi-step corpus member exists").toBeGreaterThan(0);
    const discriminating = multiStepMembers.find((m) => m.name === "contiguous-double-insert");
    expect(discriminating, "this pin's load-bearing member is missing or renamed -- see op-corpus.ts's comment on contiguous-double-insert").toBeDefined();

    for (const member of multiStepMembers) {
      const { doc: d } = threadedRecord(4);
      classify(d); // prime, sink not yet installed
      const c = fallbackCollector();
      const restore = debugSetFallbackSinkForTest(c.sink);
      try {
        classify(member.apply(d)); // the batch jump: skips every intermediate generation on purpose
        const message = member === discriminating
          ? `"${member.name}" is this pin's load-bearing member -- if this stops firing, the fast path learned batches; update this gate, the audit row, and the roadmap line`
          : `"${member.name}" (coverage only -- its net delta does not discriminate the :133 guard, see op-corpus.ts)`;
        expect(c.count(), message).toBeGreaterThanOrEqual(1);
        expect(c.byLayer().get("threads"), message).toBeGreaterThanOrEqual(1);
        expect(c.all()[0]!.reason, `"${member.name}" must name why the fast path declined`).toMatch(/\S/);
      } finally {
        restore();
        debugResetThreadCacheForTest();
      }
    }
  },
);
