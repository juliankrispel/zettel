import { doc, marker, text, pid, materialize, type Doc } from "@zettel/model";
import { defaultPaste, keymap, mount } from "../src/index.js";
import { probe } from "../src/testing.js";
import { schemaOf } from "../../editor/src/index.js";
import { bindings, kit, todoSiblings } from "../../kit/src/index.js";

// M1 Task 7 (G-A5) fixture: the smallest possible real-browser host for
// proving mount.ts's IME composition wiring (Tasks 2-6, composition.ts's
// gate + mount.ts's onCompositionStart/onCompositionEnd) against a REAL
// Chromium instead of jsdom. This is demo/e2e wiring only -- no view-dom
// src logic lives here -- mirrors ../demo/entry.ts's tracer pattern but
// deliberately minimal: two paragraphs, one hook surface.
//
// Doc shape and PositionIds match mount.composition.test.ts's `twoParas()`
// fixture exactly (peer "a", pid(a,0)/pid(a,1) for block 1's marker/text,
// pid(a,4)/pid(a,5) for block 2's) -- same jsdom pins this e2e is meant to
// re-confirm in a real browser, so there is no reason for the doc shape to
// drift from the unit test it upgrades.
const start: Doc = doc(
  marker(pid("a", 0), "paragraph"),
  text(pid("a", 1), "one"),
  marker(pid("a", 4), "paragraph"),
  text(pid("a", 5), "two"),
);

const host = document.getElementById("editor")!;
// Task 5 (../demo/entry.ts) finding applies here too: `white-space: pre-wrap`
// keeps the DOM's logical caret position and its rendered/hit-tested
// position in agreement, including at a block's trailing edge.
(host as HTMLElement).style.whiteSpace = "pre-wrap";

const handle = mount(host as HTMLElement, start, {
  peer: "a", schema: schemaOf(kit), keys: [keymap(bindings)], views: kit.views, paste: [defaultPaste({ siblingAttrs: todoSiblings })],
});

// The e2e's hooks: materialize() for the model-side read-back, escapes() --
// mount.ts's "DOM mutations that slipped past our preventDefault control"
// counter -- as the same discipline every other demo (entry.ts,
// playground.ts, table.ts, figure.ts) exposes (see e.g.
// ../e2e/show-deleted.e2e.ts's `escapes()===0` assertion), and (Task 4) the
// two counters the split introduced: composedMutations() (the composing
// window's own, expected DOM traffic) and crossBlockDeclines() (Task 5's
// inverter-decline count). staleMapDeclines() (Task 5, fix round 1) is a
// THIRD, distinct decline count: the OffsetMap's recorded inline nodes no
// longer describe the block's live DOM (Gboard's mid-composition node
// split) -- a different question from crossBlockDeclines, so its own
// counter rather than folded into that one. This fixture is minimal on
// purpose.
// Task 6: divergence() -- the direct correctness oracle (does the DOM still say what the
// model says, per block) -- exposed alongside the four counters, same discipline: a
// device-pass reading taken off this fixture must be able to name it. Fix round 1: each
// entry carries a REQUIRED `kind` discriminant -- "diverged" (checked, disagree, both
// strings trustworthy) or "unchecked" (the block's node map is stale -- see mount.ts's
// DivergenceEntry doc comment -- only `modelText` is honestly computable). Without the
// discriminant, an empty array is ambiguous between "everything agrees" and "some blocks
// were never actually checked", exactly during the composed-but-uncommitted window a stale
// map produces.
(window as unknown as { __zettel: {
  materialize(): string; escapes(): number;
  composedMutations(): number; crossBlockDeclines(): number;
  staleMapDeclines(): number;
  divergence(): (
    | { kind: "diverged"; blockId: string; domText: string; modelText: string }
    | { kind: "unchecked"; blockId: string; modelText: string }
  )[];
} }).__zettel = {
  materialize: () => materialize(handle.getDoc()),
  escapes: () => probe(handle).escapes(),
  composedMutations: () => probe(handle).composedMutations(),
  crossBlockDeclines: () => probe(handle).crossBlockDeclines(),
  staleMapDeclines: () => probe(handle).staleMapDeclines(),
  divergence: () => handle.divergence(),
};
