import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { arrayStore, marker, text, apply, materialize, serialize, serializePositionId, type Doc, type Transaction } from "@zettel/model";
import { RegionEditors } from "./region-editors.ts";
import { extractRegion } from "./region-doc.ts";

const MARKER_ID = { agent: "r", counter: 0 };
// data-pos MUST be serializePositionId of the marker (not "agent:counter") -- this is the
// real token region-editors.ts's mountAll() reverses with parsePositionId.
const TOKEN = serializePositionId(MARKER_ID);

// mount.ts (view-dom) references bare globals (MutationObserver, Node, HTMLElement, Selection,
// Event, ...) the way real browser code does, not `window.X` -- so every window global jsdom
// provides needs to be copied onto globalThis, not just `window`/`document` themselves. ONE
// JSDOM realm is installed for the whole file (not one per test): a second `new JSDOM()` mid-
// process creates a SEPARATE realm whose Node/Event/etc. classes are distinct objects from the
// first's, and re-running this loop's `!(key in globalThis)` guard would then skip re-installing
// them -- leaving stale cross-realm classes that fail `instanceof` checks inside mount.ts and
// jsdom's own dispatchEvent. Each test instead resets `document.body.innerHTML` in the one shared
// realm.
let sharedDom: JSDOM | undefined;
const installDom = (): JSDOM => {
  if (sharedDom) return sharedDom;
  sharedDom = new JSDOM("<div id=\"page\"></div>", { pretendToBeVisual: true, url: "http://localhost/" });
  for (const key of Object.getOwnPropertyNames(sharedDom.window)) {
    if (!(key in globalThis)) (globalThis as any)[key] = (sharedDom.window as any)[key];
  }
  // Node's runtime ALREADY defines a handful of these names natively (Event/EventTarget/
  // CustomEvent, from its own WHATWG-events + fetch globals) -- so the generic "only fill
  // gaps" loop above skips them, leaving Node's native classes installed instead of jsdom's.
  // That's fine for code that never touches the DOM, but jsdom's `dispatchEvent` rejects an
  // Event instance from a foreign realm ("parameter 1 is not of type 'Event'"), and mount.ts
  // constructs/observes jsdom nodes -- so these MUST be jsdom's versions, force-installed.
  for (const key of ["Event", "EventTarget", "CustomEvent"]) {
    if (key in sharedDom.window) (globalThis as any)[key] = (sharedDom.window as any)[key];
  }
  (globalThis as any).window = sharedDom.window;
  (globalThis as any).document = sharedDom.window.document;
  return sharedDom;
};

const setup = () => {
  installDom();
  document.body.innerHTML = `<div id="page"><p><span data-pos="${TOKEN}">hello world</span></p></div>`;
  let full: Doc = {
    store: arrayStore([marker(MARKER_ID, "para"), text({ agent: "r", counter: 1 }, "hello world")]),
    markOps: [],
  };
  return { get: (): Doc => full, set: (d: Doc): void => { full = d; } };
};

// A second block ("second block", ids 21..32) after the first ("hello world", ids 1..11) --
// enough to exercise route()'s job of picking the CONTAINING region, not just the only one.
const M2 = { agent: "r", counter: 20 };
const T2 = serializePositionId(M2);

const setupTwoRegions = () => {
  installDom();
  document.body.innerHTML =
    `<div id="page"><p><span data-pos="${TOKEN}">hello world</span></p><p><span data-pos="${T2}">second block</span></p></div>`;
  let full: Doc = {
    store: arrayStore([
      marker(MARKER_ID, "para"), text({ agent: "r", counter: 1 }, "hello world"),
      marker(M2, "para"), text({ agent: "r", counter: 21 }, "second block"),
    ]),
    markOps: [],
  };
  return { get: (): Doc => full, set: (d: Doc): void => { full = d; } };
};

test("a keystroke commit is record-native AND keeps full doc == re-extracted sub-doc (Pin 5)", () => {
  const { get, set } = setup();
  const txns: Transaction[] = [];
  const mgr = new RegionEditors(document.getElementById("page")!, get, (t) => { txns.push(t); set(apply(get(), t)); }, "user");
  mgr.mountAll();

  mgr.debugType(TOKEN, " X"); // types into the region editor as if the user had typed

  assert.ok(txns.length >= 1, "a txn was emitted");

  // Record-native: appending at the end of the region's text inserts AFTER the record's own
  // last position id (agent "r") -- not some sub-doc-only id space -- because the sub-doc
  // reuses the record's run ids verbatim (region-doc.ts's extractRegion contract).
  const splice = txns[0]!.ops.find((op) => op.op === "splice" && op.insert);
  assert.ok(splice, "commit includes an insert splice");
  const after = (splice as { insert: { after: unknown } }).insert.after as { agent: string } | "doc-start";
  assert.notEqual(after, "doc-start");
  assert.equal((after as { agent: string }).agent, "r", "insert anchors off a RECORD position, not the editor's own agent");

  // Pin 5 (dual representation): re-extracting the region from the caller's full doc after
  // the commit must equal the region editor's own live doc.
  const reExtract = serialize(extractRegion(get(), MARKER_ID)!.subDoc);
  const live = serialize(mgr.debugRegionDoc(TOKEN)!);
  assert.equal(reExtract, live);
});

test("applyExternal routes a remote txn to the region whose record range contains it, not the other one", () => {
  const { get, set } = setupTwoRegions();
  // Mirrors the CALLER CONTRACT documented on RegionEditors.applyExternal: fold every external
  // txn into the full doc, in arrival order, alongside handing it to the region editors.
  const mgr = new RegionEditors(document.getElementById("page")!, get, (t) => set(apply(get(), t)), "user");
  mgr.mountAll();

  // A remote peer appends "!" after "second block"'s last char (id r.32) -- squarely inside
  // region 2's record range, not region 1's.
  const after = { agent: "r", counter: 32 };
  const txn: Transaction = {
    ops: [{ op: "splice", deleteIds: [], insert: { after, content: [text({ agent: "peer", counter: 0 }, "!")] } }],
    meta: { origin: "remote", agent: "peer" },
  };

  // materialize() renders a subDoc's leading marker run as " " (doc.ts) -- every region
  // sub-doc is [marker, ...text], so its materialized string always carries that leading
  // space; it is not itself evidence of a stray edit.
  assert.equal(mgr.applyExternal(txn), true);
  set(apply(get(), txn)); // caller-sync contract: mirror the remote txn into the full doc too
  assert.equal(materialize(mgr.debugRegionDoc(TOKEN)!), " hello world", "region 1 untouched");
  assert.equal(materialize(mgr.debugRegionDoc(T2)!), " second block!", "region 2 got the remote insert");

  // Pin 5 (dual representation) on the REMOTE path: re-extracting region 2 from the full doc
  // (now folded with the remote txn, as the caller contract requires) must equal the region
  // editor's own live doc -- same assertion test 1 makes for the LOCAL path.
  const reExtract = serialize(extractRegion(get(), M2)!.subDoc);
  const live = serialize(mgr.debugRegionDoc(T2)!);
  assert.equal(reExtract, live);
});

test("applyExternal returns false for a txn whose touches span two regions (caller must full-re-render)", () => {
  const { get } = setupTwoRegions();
  const mgr = new RegionEditors(document.getElementById("page")!, get, () => {}, "user");
  mgr.mountAll();

  // A single txn with two ops: a splice touching region 1 (append after "hello world"'s last
  // char, r.11) AND a mark touching region 2 (a bold mark anchored inside "second block", ids
  // r.25/r.28) -- e.g. what a remote gloss/comment creation looks like: an island in one region
  // plus a mark anchor in another. Neither region alone is "the" destination, so route() must
  // refuse to pick either.
  const txn: Transaction = {
    ops: [
      { op: "splice", deleteIds: [], insert: { after: { agent: "r", counter: 11 }, content: [text({ agent: "peer", counter: 0 }, "!")] } },
      {
        op: "mark",
        markOp: {
          id: { agent: "peer", counter: 1 }, type: "bold", action: "add",
          start: { ref: { agent: "r", counter: 25 }, bias: "after" },
          end: { ref: { agent: "r", counter: 28 }, bias: "before" },
        },
      },
    ],
    meta: { origin: "remote", agent: "peer" },
  };

  assert.equal(mgr.applyExternal(txn), false, "multi-region txn is unroutable to a single region editor");
  assert.equal(materialize(mgr.debugRegionDoc(TOKEN)!), " hello world", "region 1 untouched");
  assert.equal(materialize(mgr.debugRegionDoc(T2)!), " second block", "region 2 untouched");
});

test("applyExternal returns false for a txn that touches no mounted region (caller must full-re-render)", () => {
  const { get } = setupTwoRegions();
  const mgr = new RegionEditors(document.getElementById("page")!, get, () => {}, "user");
  mgr.mountAll();

  // Insert at doc-start (offset 0) -- strictly before region 1's record range [1, 12] -- so no
  // mounted region's block claims it.
  const txn: Transaction = {
    ops: [{ op: "splice", deleteIds: [], insert: { after: "doc-start", content: [text({ agent: "peer", counter: 0 }, "X") ] } }],
    meta: { origin: "remote", agent: "peer" },
  };

  assert.equal(mgr.applyExternal(txn), false);
});

test("applyExternal queues a txn for a mid-composition region and flushes it on compositionend (Pin 6)", () => {
  const { get, set } = setup();
  const mgr = new RegionEditors(document.getElementById("page")!, get, (t) => set(apply(get(), t)), "user");
  mgr.mountAll();

  const el = document.querySelector(`[data-pos="${TOKEN}"]`)!;
  el.dispatchEvent(new Event("compositionstart"));

  const after = { agent: "r", counter: 11 }; // "hello world"'s last char
  const txn: Transaction = {
    ops: [{ op: "splice", deleteIds: [], insert: { after, content: [text({ agent: "peer", counter: 0 }, "!") ] } }],
    meta: { origin: "remote", agent: "peer" },
  };

  assert.equal(mgr.applyExternal(txn), true, "still routed (queued), not unroutable");
  assert.equal(materialize(mgr.debugRegionDoc(TOKEN)!), " hello world", "deferred -- not applied while composing");

  el.dispatchEvent(new Event("compositionend"));
  assert.equal(materialize(mgr.debugRegionDoc(TOKEN)!), " hello world!", "flushed once composition ends");
});
