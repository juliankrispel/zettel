import { sumTree, marker, text, pid, materialize, offsetOf, attributesAt, type Doc } from "@zettel/model";
import { defaultPaste, keymap, mount } from "../src/index.js";
import { probe } from "../src/testing.js";
import { schemaOf } from "../../editor/src/index.js";
import { bindings, kit, promptLink, todoSiblings } from "../../kit/src/index.js";

const defaultSchema = schemaOf(kit);

// Demo/tracer harness: mounts the model-authoritative contenteditable loop on
// a real DOM element and exposes instrumentation on `window` for the
// Playwright e2e (see ../e2e/tracer.e2e.ts) to read back. This file is demo
// wiring only -- no view-dom src logic lives here.
//
// sumTree-backed (not the arrayStore `doc(...)` fixture): sumTree is what
// gives project() chunk identity to key its incremental cache on, so the
// demo exercises the same backing store the incremental view targets.
// Multi-block on purpose (several paragraphs, not just one) so the e2e
// (Task 5) has more than a single block to prove incrementality against;
// the first block's text stays "hello" so the existing "type hello world /
// split / merge" e2e steps are unaffected.
//
// The middle block's text is sized to EXACTLY 64 characters (marker + 63
// would be the usual "block owns one sumTree leaf" recipe -- see
// packages/view-dom/src/incremental-gate.test.ts's Gate 1 -- but here the
// middle block's own marker gets absorbed into block 1's small leaf instead,
// since block 1 is short; the leaf that isolates the middle block's TEXT is
// the one that matters for the e2e's touched()===1 assertion, so the text
// alone must fill it: 7 (marker0+hello+marker10) forces a fresh leaf, and
// exactly 64 chars of text forces marker100 out into ANOTHER fresh leaf --
// see the leaf dump in the e2e comment for the verified chunk layout).
// PositionId counters are given generous gaps (0/1, 10/11, 100/101) instead
// of the tightly-packed 0..5 the single-block doc used -- packed counters
// collide once a run is more than 1 atom long (text(pid(a,1),"hello") already
// claims counters 1..5, so a literal next marker at counter 2 would alias
// the 'e' in "hello" and become unreachable via offsetOf -- verified against
// the actual model, not asserted from memory).
const MID_TEXT = "second paragraph, sized to fill exactly one sumTree leaf (64)!!!";
const start: Doc = {
  store: sumTree([
    marker(pid("base", 0), "paragraph"),
    text(pid("base", 1), "hello"),
    marker(pid("base", 10), "paragraph"),
    text(pid("base", 11), MID_TEXT),
    marker(pid("base", 100), "paragraph"),
    text(pid("base", 101), "third paragraph"),
  ]),
  markOps: [],
};
const host = document.getElementById("editor")!;
// Task 5 finding: with default `white-space: normal`, a real browser's
// whitespace-collapsing model renders a trailing space at the very end of a
// block's text with zero width -- so the CARET POSITION AFTER that trailing
// space visually coincides with the position BEFORE it. That collapses
// getTargetRanges()'s (and Chromium's underlying selection-affinity) notion
// of "where the next keystroke lands" back to the pre-space offset, so a
// character typed right after a trailing space at block-end lands BEFORE the
// space instead of after it (verified in real Chromium: "hello" + Space + "w"
// silently produced "hellow " -- reordering, not just a cosmetic artifact).
// A mid-text space is unaffected (verified) -- only a TRAILING one collapses.
// `white-space: pre-wrap` is the standard fix every contenteditable-based
// editor applies to its editable root for exactly this reason (it stops the
// browser from collapsing/rendering-away whitespace, including a trailing
// space, so the DOM's logical caret position and its rendered/hit-tested
// position always agree). This is demo/host setup, not a view-dom src fix --
// see task-5-report.md for the full root-cause writeup.
(host as HTMLElement).style.whiteSpace = "pre-wrap";
// Task 3: a deterministic Ctrl/Cmd+K prompt source for the e2e -- the real
// window.prompt() never opens a dialog in Playwright's headless Chromium
// (it would hang the test), so the e2e stages an answer on
// window.__nextPromptResult before dispatching the gesture; `undefined`
// (nothing staged) reads back as `null`, matching promptLink's own
// "null = cancel" contract (see kit/src/keys.ts).
const handle = mount(host as HTMLElement, start, {
  schema: defaultSchema,
  keys: [keymap({ "Mod-k": [promptLink(() => {
    const v = (window as any).__nextPromptResult;
    return v === undefined ? null : v;
  })] }), keymap(bindings)],
  views: kit.views,
  paste: [defaultPaste({ siblingAttrs: todoSiblings })],
});

(window as any).__editor = handle;
(window as any).__probe = probe(handle); // the counters and debug hooks the e2e reads

// materialize() over the CURRENT doc -- the model side of the e2e's
// three-way (DOM / model / caret) agreement check.
(window as any).__materialize = () => materialize(handle.getDoc());

// Live offset of a PositionId (peer:counter, matching the `data-z` DOM
// attribute view-dom writes) in the current doc, or null if not live. The
// e2e uses this plus a block's `data-z` to independently recompute the
// expected caret model-offset from window.getSelection(), without reaching
// into view-dom's internals.
(window as any).__offsetOf = (peer: string, counter: number) => offsetOf(handle.getDoc(), pid(peer, counter));

// Task 6: a toolbar-less format-inspection path -- attributesAt() over the
// CURRENT doc at a given model offset, for the e2e's "model says bold/italic"
// leg of its three-way (DOM / model / caret) agreement check. There is no
// real toolbar/format-query UI yet (that's a later slice); this is the
// narrowest possible window hook the brief allows to observe the mark state
// the keydown/beforeinput format-toggle path (mount.ts's tryFormat) already
// writes into markOps, without reaching into view-dom internals.
(window as any).__attributesAt = (offset: number) => attributesAt(handle.getDoc(), offset);
