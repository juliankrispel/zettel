// @vitest-environment jsdom
// tools/newsprint/web/pane-repaint.test.ts
//
// THE SINGLE-SUBSCRIBE GATE (round-1 review, Important). `mountConversation` (boot.ts) already
// runs ONE `editor.subscribe(paint)` -- the surface's single "the doc changed, redraw" signal,
// which repaints the rail on mount, on every subsequent commit, and on every rail-card open.
// main.ts's Study pane rides that SAME signal via `onRepaint` (boot.ts's own seam) rather than
// adding a second, independent `editor.subscribe(...)` of its own -- two subscriptions
// repainting overlapping DOM (the pane can show the very reply the rail's excerpt is built
// from) is how a surface starts double-firing and how one of them quietly loses.
//
// This test wires the pane up exactly as main.ts does -- `onOpen` sets `activeHandle`,
// `onRepaint` re-renders the pane from the live `Editor.doc` -- and proves a reply arriving
// through `applyExternal` (a peer's txn landing, exactly as main.ts's own `refresh()` applies
// one) shows up in an ALREADY-OPEN pane with nobody calling a paint function by hand. Mirrors
// marginalia-visible.test.ts's own "a peer's resolve, applied externally, repaints the rail
// with no manual paint() call" -- the rail's version of this same gate, from Task 4.
import { test, expect } from "vitest";
import { doc, marker, pid, text, serialize } from "@zettel/model";
import { Client } from "@zettel/collaboration";
import { txnFromJson, txnOf } from "@zettel/collaboration";
import type { Editor } from "@zettel/editor";
import { classify } from "./threads.ts";
import { renderPane } from "./pane.ts";
import { mountConversation } from "./boot.ts";

const PROSE = "Zettel is a rich text editing framework that is different.";

test("a reply, applied externally, repaints an already-open pane through the one subscribe -- no manual paint() call", () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const c = new Client("julian", base);
  const { handle } = c.comment(1, 7, "test", 1_785_000_000_000);

  const editorHost = document.createElement("div");
  const paneEl = document.createElement("aside");
  document.body.append(editorHost, paneEl);

  // `ed` starts `null` and is assigned only once `mountConversation` returns -- the SAME shape
  // main.ts's own module-scope `editor` variable has. This matters here, not just there:
  // `mountConversation` calls its first `paint()` (which fires `onRepaint`, i.e. `paintPane`)
  // SYNCHRONOUSLY, before it has returned to this call site -- so at that first call, `ed` is
  // still `null`, and `paintPane`'s guard must (and does) no-op rather than throw.
  let ed: Editor | null = null;
  let activeHandle: string | null = null;
  let repaintCalls = 0;
  const paintPane = (): void => {
    repaintCalls++;
    if (!ed) return;
    const { open, group } = classify(ed.doc);
    const view = activeHandle === null ? null : (open.find((v) => v.thread.handle === activeHandle) ?? group.find((v) => v.thread.handle === activeHandle) ?? null);
    renderPane({ view, paneEl, onResolve: () => {}, onReopen: () => {}, onClose: () => { activeHandle = null; paintPane(); } });
  };

  let openThread: ((handle: string) => void) | null = null;
  ed = mountConversation({
    agent: "julian", doc: c.doc, editorHost,
    onOpen: (h) => { activeHandle = h; },
    registerOpenThread: (open) => { openThread = open; },
    onRepaint: paintPane,
  });
  try {
    // Open the pane through the one door every opener uses. This used to be a click on the
    // rail's own card; the rail is gone and `openThread` is the function that card was calling,
    // so the seam under test is identical. This alone must paint the pane -- `onOpen` only sets
    // `activeHandle`; `mountConversation`'s own `paint()` (fired right after, by its `onOpen`
    // wrapper) is what calls `onRepaint`/`paintPane`.
    openThread!(handle);
    // `renderPane` no longer repeats the anchor as a quote, so its durable reply host is the
    // observable proof that this exact thread painted from the single open call.
    expect(
      paneEl.querySelector(".pane-replies")?.getAttribute("data-thread"),
      "the pane opened from a single open call, no manual paintPane() yet",
    ).toBe(handle);
    expect(paneEl.textContent).not.toContain("a summoned agent's reply");

    // `c` is a second, independent replica of the same record -- its own `reply` is the "peer"
    // whose txn arrives over the wire, exactly as main.ts's `refresh()` decodes and applies one
    // via `editor.applyExternal(txnOf(txnFromJson(f.json)))`.
    const replyFile = c.replyMarkdown(handle, "a summoned agent's reply", "test", 1_785_000_000_001);
    repaintCalls = 0;
    ed.applyExternal(txnOf(txnFromJson(replyFile.json)));

    expect(repaintCalls, "one document change crosses the repaint seam once").toBe(1);
    expect(paneEl.textContent, "no manual paintPane() call anywhere in this test after the click above").toContain("a summoned agent's reply");
  } finally {
    ed.destroy();
    editorHost.remove(); paneEl.remove();
  }
});

// THE MUTATION THIS GATE MUST CATCH: if `onRepaint` were dropped from the `mountConversation`
// call (the round-1 defect this fixes), the pane would paint once on the deliberate click above
// and then go stale -- exactly the assertion this test would lose. Documented here rather than
// executed as a second test (the loop would just be the same test with a smaller `mountConversation`
// call), per the same "prove it red first" instinct: comment out `onRepaint: paintPane,` above
// and this test's final assertion goes red while every other test in this file and pane.test.ts
// stays green -- the single-subscribe wiring, isolated.
