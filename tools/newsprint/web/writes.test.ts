// @vitest-environment jsdom
// tools/newsprint/web/writes.test.ts
import { test, expect } from "vitest";
import { doc, marker, pid, text, serialize, materialize } from "@zettel/model";
import { createEditor } from "@zettel/editor";
import { isBodyBlock } from "@zettel/marginalia";
import { Client } from "../../collab-proto/src/client-core.ts";
import { createWriter } from "./writes.ts";

// THE COLLISION CLASS. Under M1 only the editor minted ids for the seat. M2 makes the Client
// mint too (thread islands, reply blocks, mark ids) -- two allocators, one agent. The editor's
// allocator learns about the Client's ids ONLY through applyExternal's clock advance, so a
// write path that posts without applying is a duplicate-id generator with a latency fuse.
// EVERY position id the seat has consumed. A TextRun carries `startId` and spans one counter
// PER CHARACTER (packages/model/src/runs.ts:10) -- a helper that reads `.id` off every run
// would crash on text and, worse, would compare only the run's first counter, missing exactly
// the overlap this gate exists to catch.
const idsUnder = (d: import("@zettel/model").Doc, agent: string): string[] => {
  const out: string[] = [];
  for (const r of d.store.runs()) {
    if (r.kind === "text") {
      if (r.startId.agent !== agent) continue;
      for (let i = 0; i < r.text.length; i++) out.push(`${agent}/${r.startId.counter + i}`);
    } else if (r.id.agent === agent) out.push(`${agent}/${r.id.counter}`);
  }
  return out;
};

test("minting a thread then typing produces no duplicate ids under the seat", () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), "Zettel is different.")));
  const client = new Client("julian", base);
  const root = document.createElement("div");
  document.body.append(root);
  const editor = createEditor({ agent: "julian", doc: client.doc, showBlock: isBodyBlock }).mount(root);
  const posted: { name: string }[] = [];
  const writer = createWriter({
    client, editor, post: (f) => posted.push(f),
    scheduler: { flush: () => {}, pendingCount: () => 0, onCommit: () => {}, setComposing: () => {} },
  });

  // A real caret, INTERIOR to the visible prose, before minting -- not incidental setup.
  // `editor.type()`'s no-selection fallback inserts at the model doc's raw end
  // (positionCount), which after this mint sits inside the hidden marginalia region
  // (showBlock hides it from the DOM entirely, so offsetToDomPoint has nowhere to put a
  // caret there -- see marginalia-invisible.test.ts's own caretAtEndOf, which every one of
  // its typing-near-the-hidden-region gates establishes for the same reason). An INTERIOR
  // offset (not the end-of-prose boundary) is unaffected by an append at doc end and
  // survives applyExternal's anchor-based caret preservation untouched, so the subsequent
  // `editor.type("!")` resolves a real (non-null) selection instead of falling back.
  const p = root.querySelector("p")!;
  const r = document.createRange();
  r.setStart(p.firstChild!, 0);
  r.collapse(true);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(r);

  writer.comment(1, 7);
  editor.type("!");

  const ids = idsUnder(editor.doc, "julian");
  expect(new Set(ids).size, `duplicate ids under one seat: ${ids.length - new Set(ids).size}`).toBe(ids.length);
  expect(posted.length, "the write reached the wire").toBe(1);
  expect(materialize(editor.doc)).toContain("!");
  editor.destroy();
  root.remove();
});

// The other half of the same seam: a write built against a STALE client doc anchors the wrong
// text. The scheduler batches local edits for ~500ms, so the client's doc can lag the editor's
// by a burst of typing -- the writer must flush before it mints.
test("a pending local burst is flushed before a thread is minted", () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), "Zettel is different.")));
  const client = new Client("julian", base);
  const root = document.createElement("div");
  const editor = createEditor({ agent: "julian", doc: client.doc, showBlock: isBodyBlock }).mount(root);
  let flushed = 0;
  const writer = createWriter({
    client, editor, post: () => {},
    scheduler: { flush: () => { flushed++; }, pendingCount: () => 0, onCommit: () => {}, setComposing: () => {} },
  });
  writer.comment(1, 7);
  expect(flushed, "flush precedes every mint").toBe(1);
  editor.destroy();
});

test("a mint is refused while an IME composition is open, rather than anchored against a stale doc", () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), "Zettel is different.")));
  const client = new Client("julian", base);
  const root = document.createElement("div");
  const editor = createEditor({ agent: "julian", doc: client.doc, showBlock: isBodyBlock }).mount(root);
  const writer = createWriter({
    client, editor, post: () => {},
    // flush() is a deliberate no-op while composing (commit-scheduler.ts), so pending work
    // survives the flush -- which is exactly the signal that the doc is not safe to anchor to.
    scheduler: { flush: () => {}, pendingCount: () => 1, onCommit: () => {}, setComposing: () => {} },
  });
  expect(() => writer.comment(1, 7)).toThrow(/composition|pending/i);
  editor.destroy();
});
