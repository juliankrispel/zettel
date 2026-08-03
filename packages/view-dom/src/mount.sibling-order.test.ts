// @vitest-environment jsdom
// THE SIBLING-ORDER STRESS, at the real editor (roadmap D, "the first live stress
// experiment for the sibling-order rule"). The companion rows in
// tools/collab-proto/test/sibling-order-live.test.ts drive a MIRROR of the editor's fold;
// this file drives the actual `MountHandle.applyExternal` on two real mounts, so the
// finding cannot be an artefact of the mirror.
//
// The shape is ordinary co-typing: two seats type one character each at the SAME offset,
// both against the same doc, neither having seen the other. Replica A applied its own edit
// optimistically at commit time and folds B's when it arrives; replica B is the mirror
// image. `applyExternal` is `doc = apply(doc, t)` in the order handed to it -- so the two
// replicas fold [own, peer] and [peer, own], and the model is explicitly NOT order-free to
// byte identity across those two.
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, text, pid, tx, spliceAt, materialize, type Doc, type Transaction } from "@zettel/model";
import { mount, type MountHandle } from "./mount.js";

const base: Doc = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "hello"));
const AT = 3; // "he|llo" -- mid-word, the same anchor for both seats

const hosts: HTMLElement[] = [];
const handles: MountHandle[] = [];

const replica = (agent: string): MountHandle => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  hosts.push(host);
  const h = mount(host, base, { agent });
  handles.push(h);
  return h;
};

beforeEach(() => { hosts.length = 0; handles.length = 0; });
afterEach(() => {
  for (const h of handles) h.destroy();
  for (const el of hosts) el.remove();
});

const insertAt = (agent: string, ch: string): Transaction =>
  tx({ origin: agent, agent }, spliceAt(base, AT, 0, [text(pid(agent, 0), ch)]));

test("sibling order at the real editor: two seats typing at the same offset leave the two screens showing different text", () => {
  const ta = insertAt("a", "A");
  const tb = insertAt("b", "B");

  // Replica A: own edit first (it was typed here), then the peer's arrives over the wire.
  const a = replica("a");
  a.applyExternal(ta);
  a.applyExternal(tb);

  // Replica B: the mirror image of the same two transactions.
  const b = replica("b");
  b.applyExternal(tb);
  b.applyExternal(ta);

  const screenA = materialize(a.getDoc());
  const screenB = materialize(b.getDoc());

  // CHARACTERIZATION, not an aspiration. Recorded readings at the time of writing:
  // A sees " heBAllo", B sees " heABllo" -- same two keystrokes, two different words.
  // If this ever fails as EQUAL, the editor gained an order-independent fold and this
  // finding is obsolete: delete the row rather than "fixing" it.
  expect(screenA, "both replicas hold the same two transactions").not.toBe(screenB);
  expect([screenA, screenB].map((s) => [...s].filter((c) => c === "A" || c === "B").join("")))
    .toEqual(["BA", "AB"]);

  // Neither replica LOST a character -- this is an ordering divergence, not data loss.
  // Worth pinning separately: an ordering bug you can see is much cheaper than a silent drop.
  expect(screenA.length).toBe(screenB.length);
  for (const s of [screenA, screenB]) {
    expect(s).toContain("A");
    expect(s).toContain("B");
  }
});

test("sibling order is anchor-local: concurrent inserts at DIFFERENT offsets are order-free", () => {
  // The control row. Without it, row 1 could be read as "the editor never converges",
  // which would be false and would send the fix off in the wrong direction. Divergence is
  // specific to the COINCIDENT anchor.
  const ta = tx({ origin: "a", agent: "a" }, spliceAt(base, 1, 0, [text(pid("a", 0), "A")]));
  const tb = tx({ origin: "b", agent: "b" }, spliceAt(base, 5, 0, [text(pid("b", 0), "B")]));

  const a = replica("a");
  a.applyExternal(ta);
  a.applyExternal(tb);

  const b = replica("b");
  b.applyExternal(tb);
  b.applyExternal(ta);

  expect(materialize(a.getDoc())).toBe(materialize(b.getDoc()));
});
