// @vitest-environment jsdom
import { test, expect } from "vitest";
import { createEditor } from "@zettel/editor";
import { doc, marker, pid, text, materialize } from "@zettel/model";

test("G-D1: newsprint mounts an empty init'd doc as one <p>", () => {
  const empty = doc(marker(pid("julian", 0), "paragraph"));
  const root = document.createElement("div");
  document.body.appendChild(root);
  const ed = createEditor({ agent: "test", doc: empty }).mount(root);
  try {
    expect(root.querySelectorAll("p").length).toBe(1);
  } finally {
    ed.destroy();
    root.remove();
  }
});

test("G-D2: setBlockType('heading') turns the paragraph into an h1", () => {
  const empty = doc(marker(pid("julian", 0), "paragraph"));
  const root = document.createElement("div");
  document.body.appendChild(root);
  const ed = createEditor({ agent: "test", doc: empty }).mount(root);
  try {
    // Selection at offset 1 (inside the block)
    const p = root.querySelector("p")!;
    const r = document.createRange();
    r.setStart(p, 0);
    r.collapse(true);
    const s = window.getSelection()!;
    s.removeAllRanges();
    s.addRange(r);
    ed.setBlockType("heading");
    expect(root.querySelectorAll("h1").length).toBe(1);
    expect(root.querySelectorAll("p").length).toBe(0);
  } finally {
    ed.destroy();
    root.remove();
  }
});

// G-C3: the revert direction is a distinct code path from the promotion
// direction -- setBlockType('paragraph') on a live <h1> must produce <p>,
// not silently no-op. Not "just Cmd+Alt+1 with a different string": the
// keybinding routes into the same MountHandle.setBlockType path either
// way, but a heading-to-paragraph turnInto and a paragraph-to-heading one
// use different pre-conditions (only the latter needs a fresh id in some
// implementations of turnInto). Pin the actual DOM outcome.
test("G-C3: setBlockType('paragraph') on a heading reverts to <p>", () => {
  const seed = doc(marker(pid("julian", 0), "heading"), text(pid("julian", 1), "Title"));
  const root = document.createElement("div");
  document.body.appendChild(root);
  const ed = createEditor({ agent: "test", doc: seed }).mount(root);
  try {
    expect(root.querySelectorAll("h1").length).toBe(1); // pre-condition
    const h1 = root.querySelector("h1")!;
    const range = document.createRange();
    range.setStart(h1.firstChild!, 0);
    range.collapse(true);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);
    ed.setBlockType("paragraph");
    expect(root.querySelectorAll("p").length).toBe(1);
    expect(root.querySelectorAll("h1").length).toBe(0);
    expect(root.querySelector("p")!.textContent).toBe("Title"); // text survives
  } finally {
    ed.destroy();
    root.remove();
  }
});

// G-C4: paragraph -> heading -> paragraph round-trip. After two undos the
// materialize() of the doc must be BIT-IDENTICAL to the pre-round-trip
// value. This is the "no accidental id drift under turnInto" pin -- if
// setBlockType mints fresh ids that survive undo, materialize would still
// match but the doc's marker id space would differ. Assert both
// materialize (byte equal) AND that undo returns to the same marker id
// (via editor.doc.store.blockAt).
test("G-C4: paragraph -> heading -> paragraph round-trip restores the doc bit-identically after two undos", () => {
  const seed = doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), "hello"));
  const root = document.createElement("div");
  document.body.appendChild(root);
  const ed = createEditor({ agent: "test", doc: seed }).mount(root);
  try {
    const before = materialize(ed.doc);
    const markerIdBefore = ed.doc.store.blockAt(1);
    const p = root.querySelector("p")!;
    const range = document.createRange();
    range.setStart(p.firstChild!, 0);
    range.collapse(true);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);
    ed.setBlockType("heading");
    ed.setBlockType("paragraph");
    // Two turnIntos = two undo units.
    ed.undo();
    ed.undo();
    const after = materialize(ed.doc);
    expect(after).toBe(before);
    expect(ed.doc.store.blockAt(1)).toEqual(markerIdBefore);
  } finally {
    ed.destroy();
    root.remove();
  }
});
