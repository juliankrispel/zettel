// @vitest-environment jsdom
import { afterEach, expect, test } from "vitest";
import { addMark, doc, marker, pid, serialize, spliceAt, text } from "@zettel/model";
import { readThreads } from "@zettel/marginalia";
import { Client } from "../../collab-proto/src/client-core.ts";
import { mountConversation } from "./boot.ts";
import { decorationsFor, debugResetThreadCacheForTest, debugSetThreadReaderForTest } from "./threads.ts";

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
