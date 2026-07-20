import { sumTree, marker, text, pid, materialize, offsetOf, type Doc } from "@zettel/model";
import { mount } from "../src/index.js";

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
const start: Doc = {
  store: sumTree([
    marker(pid("base", 0), "paragraph"),
    text(pid("base", 1), "hello"),
    marker(pid("base", 2), "paragraph"),
    text(pid("base", 3), "second paragraph"),
    marker(pid("base", 4), "paragraph"),
    text(pid("base", 5), "third paragraph"),
  ]),
  markOps: [],
};
const host = document.getElementById("editor")!;
const handle = mount(host as HTMLElement, start);

(window as any).__editor = handle;

// materialize() over the CURRENT doc -- the model side of the e2e's
// three-way (DOM / model / caret) agreement check.
(window as any).__materialize = () => materialize(handle.getDoc());

// Live offset of a PositionId (agent:counter, matching the `data-z` DOM
// attribute view-dom writes) in the current doc, or null if not live. The
// e2e uses this plus a block's `data-z` to independently recompute the
// expected caret model-offset from window.getSelection(), without reaching
// into view-dom's internals.
(window as any).__offsetOf = (agent: string, counter: number) => offsetOf(handle.getDoc(), pid(agent, counter));
