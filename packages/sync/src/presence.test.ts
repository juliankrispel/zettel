// @vitest-environment jsdom
import { afterEach, expect, test } from "vitest";
import { createEditor, type Editor, type PositionId } from "@zettel/editor";
import { fromMarkdown, kit } from "@zettel/kit";
import { connect, createPresence, isPresenceMessage, mountPresenceOverlay, type Link, type Presence } from "./index.js";
import { createRelay } from "./testing.js";

const start = fromMarkdown("First paragraph.\n\nSecond paragraph.");
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanup.splice(0).reverse()) fn();
  document.body.replaceChildren();
});

const blocksOf = (editor: Editor): PositionId[] =>
  [...editor.doc.store.runs()].flatMap((r) => (r.kind === "marker" && !r.deleted ? [r.id] : []));

interface User { readonly name: string; readonly color: string }

const wirePeer = (
  relay: ReturnType<typeof createRelay>,
  peer: string,
  user: User,
  opts?: { readonly mount?: boolean; readonly selectionClass?: string | ((p: { readonly user: User }) => string) },
): { editor: Editor; el: HTMLElement | null; link: Link; presence: Presence<User> } => {
  const editor = createEditor({ ...kit, peer, doc: start });
  let el: HTMLElement | null = null;
  if (opts?.mount !== false) {
    el = document.body.appendChild(document.createElement("div"));
    editor.mount(el);
  }
  let link!: Link;
  let presence!: Presence<User>;
  const conn = relay.connect((msg) => {
    if (isPresenceMessage(msg)) presence.receive(msg);
    else link.receive(msg);
  });
  link = connect(editor, { send: (m) => conn.receive(m) });
  presence = createPresence(editor, {
    user,
    send: (m) => conn.receive(m),
    ...(opts?.selectionClass === undefined ? {} : { selectionClass: opts.selectionClass }),
  });
  cleanup.push(() => {
    presence.destroy();
    link.close();
    conn.close();
    editor.destroy();
  });
  return { editor, el, link, presence };
};

test("two peers share a relay: presence stays ephemeral, highlights ranges, and survives concurrent edits via Anchors", async () => {
  const relay = createRelay();
  const a = wirePeer(relay, "alice", { name: "Alice", color: "#e11d48" });
  // Bob runs headlessly to simulate a separate browser tab (jsdom has only one global window.getSelection()).
  const b = wirePeer(relay, "bob", { name: "Bob", color: "#2563eb" }, { mount: false });
  await tick();

  // Ephemeral presence frames never enter the durable relay log.
  expect(relay.log).toHaveLength(0);

  // Bob selects "Second" in the second paragraph.
  const bBlocks = blocksOf(b.editor);
  b.editor.select({ anchor: { block: bBlocks[1]!, offset: 0 }, focus: { block: bBlocks[1]!, offset: 6 } });
  await tick();

  expect(relay.log).toHaveLength(0);
  const peersOnA = a.presence.peers();
  expect(peersOnA).toHaveLength(1);
  expect(peersOnA[0]!.user).toEqual({ name: "Bob", color: "#2563eb" });
  expect(peersOnA[0]!.caretRect).not.toBeNull();
  expect(a.el!.querySelector("span.z-remote-selection")?.textContent).toBe("Second");

  // Alice inserts "Prefix " at the start of paragraph 1: Bob's durable Anchor selection stays
  // locked onto "Second" on Alice's DOM.
  const aBlocks = blocksOf(a.editor);
  a.editor.select({ anchor: { block: aBlocks[0]!, offset: 0 } });
  a.editor.type("Prefix ");
  await tick();

  expect(a.el!.querySelector("span.z-remote-selection")?.textContent).toBe("Second");
  expect(b.editor.state?.selection.kind).toBe("range");
});

test("cross-block remote selection paints BlockDecorations across every spanned block and clears on leave", async () => {
  const relay = createRelay();
  const a = wirePeer(relay, "alice", { name: "Alice", color: "#e11d48" }, {
    selectionClass: (p) => `peer-${p.user.name.toLowerCase()}`,
  });
  const b = wirePeer(relay, "bob", { name: "Bob", color: "#2563eb" });
  await tick();

  const bBlocks = blocksOf(b.editor);
  b.editor.select({
    anchor: { block: bBlocks[0]!, offset: 6 },
    focus: { block: bBlocks[1]!, offset: 6 },
  });
  await tick();

  const spans = [...a.el!.querySelectorAll("span.peer-bob")].map((s) => s.textContent);
  expect(spans).toEqual(["paragraph.", "Second"]);

  // Bob leaves -> presence frame removes Bob's highlight immediately.
  b.presence.destroy();
  await tick();
  expect(a.presence.peers()).toEqual([]);
  expect(a.el!.querySelectorAll("span.peer-bob")).toHaveLength(0);
});

test("prune expires silent peers using ttlMs and setUser updates metadata", () => {
  let clock = 1_000;
  const sentA: string[] = [];
  const sentB: string[] = [];
  const ea = createEditor({ ...kit, peer: "alice", doc: start });
  const eb = createEditor({ ...kit, peer: "bob", doc: start });
  const pa = createPresence(ea, { user: { name: "Alice" }, send: (m) => sentA.push(m), ttlMs: 5_000, now: () => clock });
  const pb = createPresence(eb, { user: { name: "Bob" }, send: (m) => sentB.push(m), ttlMs: 5_000, now: () => clock });
  cleanup.push(() => { pa.destroy(); pb.destroy(); ea.destroy(); eb.destroy(); });

  expect(pa.receive(sentB.at(-1)!)).toBe(true);
  expect(pa.receive("not json")).toBe(false);
  expect(pa.peers()).toHaveLength(1);
  expect(pa.peers()[0]!.caretRect).toBeNull(); // headless
  expect(pa.peers()[0]!.user).toEqual({ name: "Bob" });

  pb.setUser({ name: "Robert" });
  pa.receive(sentB.at(-1)!);
  expect(pa.peers()[0]!.user).toEqual({ name: "Robert" });

  clock = 7_000; // > 5_000 ms elapsed
  expect(pa.prune()).toBe(1);
  expect(pa.peers()).toEqual([]);
});

test("mountPresenceOverlay renders remote caret bars + labels and cleans up on teardown", async () => {
  const relay = createRelay();
  const a = wirePeer(relay, "alice", { name: "Alice", color: "#e11d48" });
  const b = wirePeer(relay, "bob", { name: "Bob", color: "#2563eb" });
  await tick();

  const overlayHost = document.body.appendChild(document.createElement("div"));
  const stopOverlay = mountPresenceOverlay(a.presence, overlayHost);
  cleanup.push(stopOverlay);

  const bBlocks = blocksOf(b.editor);
  b.editor.select({ anchor: { block: bBlocks[0]!, offset: 3 } });
  await tick();

  const caret = overlayHost.querySelector<HTMLElement>('.z-remote-caret[data-peer="bob"]');
  expect(caret).not.toBeNull();
  expect(caret!.querySelector(".z-remote-caret-label")?.textContent).toBe("Bob");

  stopOverlay();
  expect(overlayHost.querySelector(".z-presence-layer")).toBeNull();
});
