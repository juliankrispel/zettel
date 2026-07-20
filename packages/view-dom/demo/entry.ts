import { doc, marker, text, pid, materialize, offsetOf } from "@zettel/model";
import { mount } from "../src/index.js";

// Demo/tracer harness: mounts the model-authoritative contenteditable loop on
// a real DOM element and exposes instrumentation on `window` for the
// Playwright e2e (see ../e2e/tracer.e2e.ts) to read back. This file is demo
// wiring only -- no view-dom src logic lives here.
const start = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "hello"));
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
