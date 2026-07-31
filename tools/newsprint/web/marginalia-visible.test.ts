// @vitest-environment jsdom
// tools/newsprint/web/marginalia-visible.test.ts
import { test, expect } from "vitest";
import { createEditor } from "@zettel/editor";
import { doc, marker, pid, text, serialize } from "@zettel/model";
import { isBodyBlock, readThreads } from "@zettel/marginalia";
import { registerCommentIsland } from "@zettel/island-comment";
import { Client } from "../../collab-proto/src/client-core.ts";
import { loadDoc } from "../../collab-proto/src/doc-dir.ts";
import { decorationsFor } from "./threads.ts";
import { selectorFor } from "./thread-class.ts";
import { renderMarginalia } from "./marginalia.ts";

// `resolve()` is a `setResolved` island-change op, dispatched through the global island
// registry (packages/model/src/island-registry.ts's `getIslandModel`). Unregistered, `apply`
// no-ops the change silently (resolved stays false, no error) -- see the registration gate
// below, proved red by first running this file WITHOUT this call: both the resolve-replay
// gate and the rail-grouping gate failed for that exact reason (a resolved thread reading
// back open). Registration is a per-process explicit call, never an import side effect, and
// vitest isolates modules per test file, so this line is this file's own responsibility --
// it does not lean on threads.test.ts or main.ts having called it.
registerCommentIsland();

// THE INVERSION OF marginalia-invisible.test.ts. That file gates the comment REGION staying
// out of the body text, and every one of its assertions still holds -- hiding the region is
// not the same claim as hiding the conversation. This gates the other half: an anchored
// thread is VISIBLE in the reading column, and addressable by its own handle.
const PROSE = "Zettel is a rich text editing framework that is different.";

const commented = () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const c = new Client("julian", base);
  const { handle } = c.comment(1 + PROSE.indexOf("rich"), 1 + PROSE.indexOf("rich") + 4, 1_785_000_000_000);
  c.reply(handle, "a reply from a summoned agent", 1_785_000_000_001);
  return { c, handle };
};

test("an anchored thread paints a span carrying its own handle", () => {
  const { c, handle } = commented();
  const root = document.createElement("div");
  document.body.appendChild(root);
  // The SAME options main.ts mounts with, plus the decorations seam.
  const ed = createEditor({ agent: "julian", doc: c.doc, showBlock: isBodyBlock, decorations: decorationsFor }).mount(root);
  try {
    const painted = root.querySelectorAll(selectorFor(handle));
    expect(painted.length, "the thread's anchor is painted and addressable").toBeGreaterThan(0);
    expect([...painted].map((e) => e.textContent).join("")).toBe("rich");
    // The hiding gates' own claims, restated here so this file cannot drift from them.
    expect(root.textContent).toBe(PROSE);
    expect(root.textContent).not.toContain("￼");
  } finally {
    ed.destroy();
    root.remove();
  }
});

// THE REGISTRATION GATE (found between tasks, brief predates it). `applyOp` (packages/model/
// src/ops.ts:65) silently no-ops an `op:"island"` change when no model facet is registered for
// the island's type -- `if (!facet) return doc;`. Loading a record REPLAYS every txn through
// that same reducer, so a thread resolved in the past reads back UNRESOLVED unless
// `registerCommentIsland()` (from `@zettel/island-comment`) has been called in THIS process
// before the replay runs. This file deliberately never imports `@zettel/island-comment` itself
// (registration is an explicit call, never an import side effect -- island-registry.ts), and
// vitest isolates modules per test file, so the registry here starts empty regardless of what
// other suites (e.g. threads.test.ts) register in their own isolated instance. That is what
// makes "re-derive from files, with no registration anywhere in this file" a genuine red state.
test("a thread resolved in the past reads resolved after being re-derived from txn FILES", () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const c = new Client("julian", base);
  const { handle } = c.comment(1 + PROSE.indexOf("rich"), 1 + PROSE.indexOf("rich") + 4, 1_785_000_000_000);
  c.resolve(handle, 1_785_000_000_002);

  // Re-derive the doc from the append-only FILES, exactly as a reload/replay does -- never from
  // `c.doc`, the in-memory client's own live object.
  const rederived = loadDoc(base, c.files());
  const thread = readThreads(rederived).find((t) => t.handle === handle);
  expect(thread, "the thread survives replay").toBeDefined();
  expect(thread!.resolved, "a resolve op applied during replay must not be silently dropped").toBe(true);
});

test("open threads are indicators; resolved and orphaned are behind the group line", () => {
  const { c, handle } = commented();
  const second = c.comment(1, 7, 1_785_000_000_002).handle;
  c.resolve(second, 1_785_000_000_003);
  const railEl = document.createElement("aside");
  document.body.appendChild(railEl);
  const opened: string[] = [];
  renderMarginalia({ doc: c.doc, railEl, onOpen: (h) => opened.push(h) });
  try {
    expect(railEl.querySelectorAll(":scope > .rail-card").length, "one open indicator").toBe(1);
    const details = railEl.querySelector("details.rail-group")!;
    expect(details.querySelector("summary")!.textContent).toBe("1 resolved · 0 orphaned");
    // EVERY entry opens, exactly as any thread does -- the expansion is item 6's floor.
    (details.querySelector(".rail-card") as HTMLElement).click();
    expect(opened).toEqual([second]);
    (railEl.querySelector(":scope > .rail-card") as HTMLElement).click();
    expect(opened).toEqual([second, handle]);
  } finally { railEl.remove(); }
});
