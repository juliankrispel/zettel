// @vitest-environment jsdom
import { test, expect } from "vitest";
import { createEditor } from "@zettel/editor";
import {
  doc, marker, pid, text, serialize, materialize, createAllocator, apply, tx, spliceAt,
  positionCount, anchorAt, serializePositionId, type Doc, type MarkChange,
} from "@zettel/model";
import { isBodyBlock, MARGINALIA, COMMENT_MARK } from "@zettel/marginalia";
// Deliberately NOT `registerCommentIsland()`: this whole file exercises the UNREGISTERED path
// (the file's own header comment) -- `commentThreadIsland(...)` below only needs the factory to
// build the IslandRun literal, never the registry, and registering it would swap the raw U+FFFC
// placeholder this file pins for a real projection, hiding the exact defect class it exists to
// catch.
import { commentThreadIsland } from "@zettel/island-comment";
import { Client } from "../../collab-proto/src/client-core.ts";

// THE [OBJ] BOX. `zettel comment` files a thread as a `comment-thread` island in a `marginalia`
// block at the document's end. This surface registers no island types (it is text-only this
// milestone), so an unregistered island renders as its raw placeholder — one U+FFFC OBJECT
// REPLACEMENT CHARACTER, which a browser paints as a dotted box reading [OBJ]. The owner saw one
// under his prose the first time the CLI could reach `comment` at all (`read --handles` is what
// made a block handle obtainable without the browser, so newsprint had never met an island).
//
// These assert on the RENDERED TEXT, never on a class or an attribute: the defect IS a painted
// character, and a gate that checks for the absence of a `marginalia` class would pass just as
// happily while the glyph stayed on screen.

const SENTINEL = "￼";
const PROSE = "Das ist ein schöner Zettel";

// The record as `zettel init` + `zettel append` + `zettel comment` used to leave it, and as
// every PLACED (pre-migration) record still does today: prose, then a `marginalia` region
// holding the thread ISLAND itself (the one U+FFFC this whole file exists to keep off screen),
// then a reply. Hand-built rather than filed through `Client.comment` (spec unplaced-islands
// §4: `buildComment` now files unplaced -- no store position, no glyph at all -- so a fresh
// filing can no longer produce the [OBJ]-box hazard this file's own header describes). The carve
// this file pins is permanent PRECISELY because placed threads are: "per-thread born-under,
// forever" (spec §8) means every record filed before this slice keeps this exact shape, and this
// fixture is what keeps that shape under test. Replies are placement-agnostic (both resolve
// through the same seam, spec §2), so `Client.replyMarkdown` still exercises the real write door.
const commentedRecord = (): { doc: Doc; handle: string } => {
  const alloc = createAllocator("julian", 0);
  const ids = alloc.alloc(1 + PROSE.length); // 1 marker + PROSE's own characters
  const base = doc(marker(ids[0]!, "paragraph"), text(ids[1]!, PROSE));
  const threadId = alloc.alloc(1)[0]!;
  const handle = serializePositionId(threadId);
  const withIsland = apply(base, tx(
    { origin: "comment", agent: "julian" },
    spliceAt(base, positionCount(base), 0, [marker(alloc.alloc(1)[0]!, MARGINALIA), commentThreadIsland(threadId, doc())]),
  ));
  const from = 1 + PROSE.indexOf("schöner");
  const to = from + "schöner".length;
  const anchor: MarkChange = {
    op: "mark",
    markOp: { id: alloc.alloc(1)[0]!, type: COMMENT_MARK, action: "add", start: anchorAt(withIsland, from, "before"), end: anchorAt(withIsland, to, "after"), value: handle },
  };
  const seeded = apply(withIsland, tx({ origin: "comment", agent: "julian" }, anchor));

  const c = new Client("julian", serialize(seeded));
  c.replyMarkdown(handle, "a reply from a summoned agent", "test", 1_785_000_000_001);
  return { doc: c.doc, handle };
};

// Put the caret at the very end of a block's own text. NOT `p.firstChild`: the comment mark
// splits the prose into three runs (before / anchored / after), so the block's last text node is
// the only one whose end is the end of the paragraph.
const caretAtEndOf = (p: HTMLElement): void => {
  const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
  let last: Text | null = null;
  for (let n = walker.nextNode(); n !== null; n = walker.nextNode()) last = n as Text;
  const r = document.createRange();
  r.setStart(last!, last!.data.length);
  r.collapse(true);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(r);
};

const mountSurface = (d: Doc): { root: HTMLElement; ed: ReturnType<typeof createEditor> } => {
  const root = document.createElement("div");
  document.body.appendChild(root);
  // The SAME options main.ts mounts with — `showBlock: isBodyBlock` is the whole fix, and a gate
  // that mounted without it would be testing a surface nobody ships.
  const ed = createEditor({ agent: "julian", doc: d, showBlock: isBodyBlock }).mount(root);
  return { root, ed };
};

test("a commented record renders with no U+FFFC anywhere in the visible text", () => {
  const { doc: d } = commentedRecord();
  // Pre-condition: the sentinel really IS in the record's own text space, so the assertion below
  // is about what the SURFACE does with it, not about a record that never had one.
  expect(materialize(d)).toContain(SENTINEL);

  const { root, ed } = mountSurface(d);
  try {
    expect(root.textContent, `the raw object-replacement glyph is on screen: ${JSON.stringify(root.textContent)}`)
      .not.toContain(SENTINEL);
    expect(root.innerHTML).not.toContain(SENTINEL);
    // ...and the region's block is not merely emptied — it has no DOM at all, so nothing can
    // take a caret there.
    expect(root.querySelectorAll("[data-z]").length, "one block element, the prose").toBe(1);
  } finally {
    ed.destroy();
    root.remove();
  }
});

test("the prose is byte-identical before and after a comment is filed", () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const before = mountSurface(new Client("julian", base).doc);
  const beforeText = before.root.textContent;
  before.ed.destroy();
  before.root.remove();

  const { doc: d } = commentedRecord();
  const after = mountSurface(d);
  try {
    expect(after.root.textContent).toBe(beforeText);
    expect(after.root.textContent).toBe(PROSE);
  } finally {
    after.ed.destroy();
    after.root.remove();
  }
});

// THE REAL RISK. A filter that hides a block must not shift the offsets the editor writes
// through. It cannot here — a block's model offset is read from its own marker id
// (`offsetOf`), never accumulated from tree order — but "cannot" is a claim, and this is the
// gate that makes it a measurement: type into the hidden region's NEIGHBOUR and check the
// characters landed where the caret was, in the model, with the region still intact.
test("typing into a record with a hidden comment region lands at the caret, and the region survives", () => {
  const { doc: d, handle } = commentedRecord();
  const { root, ed } = mountSurface(d);
  try {
    // The very end of the prose — the model position ADJACENT to the hidden block.
    caretAtEndOf(root.querySelector("p")!);

    ed.type("!");

    expect(root.textContent, "the typed character landed in the prose").toBe(`${PROSE}!`);
    expect(root.textContent).not.toContain(SENTINEL);

    // The MODEL, which is what actually gets written to the record: the prose grew by exactly
    // one character at the caret, and the comment region is still there behind the curtain.
    const after = materialize(ed.doc);
    expect(after).toContain(`${PROSE}!`);
    expect(after, "the hidden region is still in the doc — this is a view filter, not a delete")
      .toContain(SENTINEL);
    const markers = [...ed.doc.store.runs()].filter((run) => run.kind === "marker" && !run.deleted);
    expect(markers.some((m) => (m as { markerType: string }).markerType === MARGINALIA)).toBe(true);
    expect(ed.doc.markOps.some((o) => o.value === handle), "the anchoring comment mark survives").toBe(true);
  } finally {
    ed.destroy();
    root.remove();
  }
});

// THE ONE GESTURE THAT COULD REACH THE HIDDEN REGION, on the arm that can actually take it.
//
// The comment region sits immediately after the last body block in MODEL space while having no
// DOM at all. mount's delete path normally uses the browser's own `getTargetRanges()` span,
// derived from the DOM, where that position does not exist -- so a real Chromium cannot cross
// the curtain (gated in ../e2e/surface.e2e.ts). But when no target range is reported (jsdom,
// and any degraded browser path), mount SYNTHESIZES a one-character span by model arithmetic,
// and ±1 in offset space is exactly the assumption `showBlock` breaks. Unguarded, one Delete at
// the end of the visible document merged the region's marker away and spilled the thread island
// -- [OBJ] box and all -- into the writer's own paragraph.
test("a synthesized forward-delete at the end of the visible document is a no-op, not a merge", () => {
  const { doc: d, handle } = commentedRecord();
  const { root, ed } = mountSurface(d);
  try {
    caretAtEndOf(root.querySelector("p")!);
    const before = materialize(ed.doc);
    // A real, cancelable, bubbling beforeinput -- jsdom reports no target ranges, so this takes
    // the synthesis arm by construction.
    root.dispatchEvent(new InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "deleteContentForward" }));

    expect(root.textContent, `the hidden region was pulled into the body: ${JSON.stringify(root.textContent)}`)
      .not.toContain(SENTINEL);
    expect(root.textContent).toBe(PROSE);
    expect(materialize(ed.doc), "the record is untouched -- a genuine no-op, not a lost keystroke")
      .toBe(before);
    const markers = [...ed.doc.store.runs()].filter((run) => run.kind === "marker" && !run.deleted);
    expect(markers.some((m) => (m as { markerType: string }).markerType === MARGINALIA)).toBe(true);
    expect(ed.doc.markOps.some((o) => o.value === handle)).toBe(true);
  } finally {
    ed.destroy();
    root.remove();
  }
});

// The paired positive, so the guard above cannot be satisfied by a surface where forward-delete
// never works: with a VISIBLE neighbour, the same synthesized gesture still merges the two
// blocks exactly as it always did.
test("a synthesized forward-delete into a VISIBLE neighbour still merges", () => {
  const seed = doc(
    marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), "one"),
    marker(pid("julian", 10), "paragraph"), text(pid("julian", 11), "two"),
  );
  const { root, ed } = mountSurface(seed);
  try {
    expect(root.querySelectorAll("p").length).toBe(2);
    caretAtEndOf(root.querySelectorAll("p")[0]!);
    root.dispatchEvent(new InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "deleteContentForward" }));
    expect(root.querySelectorAll("p").length, "the two paragraphs merged").toBe(1);
    expect(root.textContent).toBe("onetwo");
  } finally {
    ed.destroy();
    root.remove();
  }
});

// A RELOAD is not the same code path as a live edit: the surface re-derives the doc from the
// record's files and mounts fresh. `Client.integrate` + a second mount is that path in miniature.
test("a reload of an edited, commented record shows the edit and still no glyph", () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const author = new Client("julian", base);
  const { handle } = author.comment(1, 1 + 3, "test", 1_785_000_000_000);
  author.replyMarkdown(handle, "a reply", "test", 1_785_000_000_001);

  const { root, ed } = mountSurface(author.doc);
  caretAtEndOf(root.querySelector("p")!);
  const committed: import("@zettel/model").Transaction[] = [];
  ed.onCommit((txn) => committed.push(txn));
  ed.type(" edited");
  ed.destroy();
  root.remove();
  expect(committed.length, "the edit produced a transaction to reload from").toBeGreaterThan(0);

  // Reload: a FRESH client over the same base, replaying every file the session produced.
  const reloaded = new Client("julian", base);
  const { handle: h2 } = reloaded.comment(1, 1 + 3, "test", 1_785_000_000_000);
  reloaded.replyMarkdown(h2, "a reply", "test", 1_785_000_000_001);
  for (const txn of committed) reloaded.commitLocal(txn, "test");

  const second = mountSurface(reloaded.doc);
  try {
    expect(second.root.textContent).toContain("edited");
    expect(second.root.textContent).not.toContain(SENTINEL);
  } finally {
    second.ed.destroy();
    second.root.remove();
  }
});

// THE SIBLING, MEASURED RATHER THAN ASSUMED. A mention is the other inline object that carries
// a U+FFFC (one object, one position, one character — see @zettel/marginalia's mentions.ts), and
// `zettel reply` mints them. It would paint the SAME raw glyph if one ever landed in a body
// block, and the blockType filter above would NOT cover it. It cannot land there today: the only
// `inlineObject(...)` call in the codebase is in `buildReplyRich`, whose splice is always
// path-scoped to a thread island's `body` slot, and newsprint renders no island's slots at all.
// This pins that — if a future builder ever mints a mention into top-level prose, this fails here
// rather than on someone's screen.
test("a reply's mention stays inside the thread's slot and paints nothing in the body", () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const c = new Client("julian", base);
  const { handle } = c.comment(1, 4, "test", 1_785_000_000_000);
  c.replyMarkdown(handle, "hey @advisor/claude look at this", "test", 1_785_000_000_001, ["advisor/claude"]);

  // The record really did mint a mention object (else this gate proves nothing) -- the thread
  // island itself now lives in `c.doc.unplaced` (spec unplaced-islands §1.2, `buildComment` no
  // longer places it in the store), so its slots are gathered from there, alongside any placed
  // islands' slots (none in this fixture, but the walk stays general).
  const islandSlots = [
    ...[...c.doc.store.runs()].filter((r) => r.kind === "island").map((r) => r.slots),
    ...[...c.doc.unplaced.values()].map((r) => r.slots),
  ];
  const inSlots = islandSlots
    .flatMap((slots) => Object.values(slots as Record<string, Doc>))
    .flatMap((slot) => [...slot.store.runs()]);
  expect(inSlots.some((r) => r.kind === "inline-object"), "the reply minted a mention object").toBe(true);
  // ...and NOT at the top level, which is the property that keeps it off the surface.
  expect([...c.doc.store.runs()].some((r) => r.kind === "inline-object"), "no mention in the body").toBe(false);

  const { root, ed } = mountSurface(c.doc);
  try {
    expect(root.textContent).toBe(PROSE);
    expect(root.textContent).not.toContain(SENTINEL);
  } finally {
    ed.destroy();
    root.remove();
  }
});

// The default must not move: every OTHER consumer of createEditor (the homepage surface, the
// demos, view-dom's own tests) mounts without `showBlock` and must still render every block.
test("without showBlock the same record still renders the region — the filter is opt-in", () => {
  const { doc: d } = commentedRecord();
  const root = document.createElement("div");
  document.body.appendChild(root);
  const ed = createEditor({ agent: "julian", doc: d }).mount(root);
  try {
    expect(root.textContent).toContain(SENTINEL);
  } finally {
    ed.destroy();
    root.remove();
  }
});
