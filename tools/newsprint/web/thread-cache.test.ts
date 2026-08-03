// @vitest-environment jsdom
import { afterEach, expect, test } from "vitest";
import { addMark, doc, marker, pid, serialize, spliceAt, text } from "@zettel/model";
import { readThreads } from "@zettel/marginalia";
import { Client } from "../../collab-proto/src/client-core.ts";
import { mountConversation } from "./boot.ts";
import { classify, decorationsFor, debugResetThreadCacheForTest, debugSetThreadReaderForTest } from "./threads.ts";

const PROSE = "Zettel is a rich text editing framework that is different.";

const threadedRecord = (n: number) => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const c = new Client("julian", base);
  const handles: string[] = [];
  for (let i = 0; i < n; i++) {
    handles.push(c.comment(1 + i, 2 + i, 1_785_000_000_000 + i).handle);
  }
  return { doc: c.doc, handles };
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
