// @vitest-environment jsdom
// Editors kept in step through a relay: every editor ends at the same bytes, whatever the network
// does to the messages on the way.
import { afterEach, expect, test } from "vitest";
import { createEditor, landPaste, serialize, toggleMark, type Doc, type Editor, type PositionId } from "@zettel/editor";
import { doc, marker, outline, text } from "@zettel/editor/testing";
import { blocks, fromMarkdown, kit, marks, setBlockType } from "@zettel/kit";
import { cellKey, table, tableIsland } from "@zettel/island-table";
import { connect, type Link } from "./index.js";
import { createRelay, faultyNetwork, type Relay } from "./testing.js";

const start: Doc = fromMarkdown("# Notes\n\nFirst paragraph.\n\nSecond paragraph.\n\nThird paragraph.");
const vocabulary = { ...kit, views: [...kit.views, table] };

const editors: Editor[] = [];
afterEach(() => {
  for (const e of editors.splice(0)) e.destroy();
  document.body.replaceChildren();
});
const open = (peer: string): Editor => {
  const editor = createEditor({ ...vocabulary, peer, doc: start }).mount(document.body.appendChild(document.createElement("div")));
  editors.push(editor);
  return editor;
};

// The live blocks' ids, in order (the heading, then the paragraphs).
const blocksOf = (editor: Editor): PositionId[] =>
  [...editor.doc.store.runs()].flatMap((r) => (r.kind === "marker" && !r.deleted ? [r.id] : []));
const caret = (editor: Editor, block: number, offset: number): void =>
  editor.select({ anchor: { block: blocksOf(editor)[block]!, offset } });
const range = (editor: Editor, block: number, from: number, to: number): void =>
  editor.select({ anchor: { block: blocksOf(editor)[block]!, offset: from }, focus: { block: blocksOf(editor)[block]!, offset: to } });

// A table of one column and two rows, its cells filled, after the caret's block.
const insertTable = (editor: Editor): void => {
  editor.run((state) => landPaste(state, true, (alloc) => {
    const id = () => alloc.alloc(1)[0]!;
    const cell = (s: string): Doc => doc(marker(id(), "paragraph"), text(alloc.alloc(s.length)[0]!, s));
    const [m, t, r0, r1, c0] = [id(), id(), id(), id(), id()];
    return { marks: [], content: [marker(m, "paragraph"), tableIsland(t, [r0, r1], [c0], { [cellKey(r0, c0)]: cell("north"), [cellKey(r1, c0)]: cell("south") })] };
  }));
};

const same = (all: readonly Editor[]): void => {
  const bytes = serialize(all[0]!.doc);
  for (const e of all) expect(serialize(e.doc), `${e.peer} serializes as ${all[0]!.peer} does`).toBe(bytes);
  for (const e of all) expect(outline(e), `${e.peer} reads as ${all[0]!.peer} does`).toBe(outline(all[0]!));
};

test("connect needs a mounted editor", () => {
  const editor = createEditor({ ...vocabulary, peer: "a", doc: start });
  expect(() => connect(editor, { send: () => {} })).toThrow(/mount/);
});

test("on connect, a link says hello after 0, and sends each local change as one message", () => {
  const sent: string[] = [];
  const a = open("a");
  connect(a, { send: (m) => sent.push(m) });
  expect(sent).toEqual([JSON.stringify({ after: 0 })]);
  caret(a, 1, 0);
  a.type("x");
  expect(sent).toHaveLength(2);
  expect(Object.keys(JSON.parse(sent[1]!) as object).sort()).toEqual(["id", "txn"]);
});

// Three editors over a network that delays, reorders, duplicates and drops; one goes offline with
// messages in flight, edits, and comes back. Run under several seeds.
const tick = (): Promise<void> => new Promise((done) => setTimeout(done, 0));
const faults = { dropped: 0, duplicated: 0 };
for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
  test(`three editors converge through a relay over a faulty network (seed ${seed})`, async () => {
    const relay = createRelay();
    const net = faultyNetwork(relay, { seed, drop: 0.15, duplicate: 0.2, reorder: true });
    const [a, b, c] = [open("a"), open("b"), open("c")];
    const links = new Map<Editor, Link>();
    const plugs = new Map([a, b, c].map((e) => [e, net.plug((m) => links.get(e)!.receive(m))]));
    for (const e of [a, b, c]) links.set(e, connect(e, { send: plugs.get(e)!.connect() }));
    const some = async (): Promise<void> => { await tick(); for (let i = 0; i < 4; i++) net.step(); };

    caret(a, 1, 0); a.type("Alpha "); await some();
    caret(b, 2, 0); b.type("Bravo "); await some();
    caret(c, 3, 5); insertTable(c); await some();
    range(a, 1, 0, 5); a.run(toggleMark(marks.bold)); await some();
    caret(b, 2, 2); b.run(setBlockType(blocks["heading-2"])); await some();
    caret(c, 1, 0); c.type("Charlie "); await some();
    range(a, 3, 0, 5); a.run(toggleMark(marks.italic)); a.undo(); await some();

    // b goes offline, losing whatever it has in flight, edits, and comes back.
    plugs.get(b)!.disconnect();
    caret(b, 1, 0); b.type("offline "); range(b, 1, 0, 7); b.run(toggleMark(marks.italic));
    caret(a, 3, 0); a.type("while away "); await some();
    links.get(b)!.reconnect(plugs.get(b)!.connect());
    c.undo(); c.redo(); await some();

    // Everything in flight lands; a message the relay sent that was dropped comes again after the
    // reconnect that follows.
    await net.run();
    for (const e of [a, b, c]) links.get(e)!.reconnect(plugs.get(e)!.connect());
    await net.run({ faults: false });

    same([a, b, c]);
    const bytes = serialize(a.doc);
    for (const s of ["Alpha", "Bravo", "Charlie", "offline", "while away", '"north"', '"south"', '"islandType":"table"']) expect(bytes).toContain(s);
    expect(outline(a)).toContain('heading-2 "Bravo Second paragraph."');
    faults.dropped += net.faults().dropped;
    faults.duplicated += net.faults().duplicated;

    // A late joiner, made from the starting document, catches up from the whole log.
    const d = open("d");
    const late = net.plug((m) => lateLink.receive(m));
    const lateLink = connect(d, { send: late.connect() });
    await net.run({ faults: false });
    same([a, b, c, d]);
  });
}
test("the network in those runs did drop and duplicate messages", () => {
  expect(faults.dropped).toBeGreaterThan(0);
  expect(faults.duplicated).toBeGreaterThan(0);
});

// A relay with every connection direct.
const direct = (relay: Relay, editor: Editor): Link => {
  let link: Link | undefined;
  const conn = relay.connect((m) => link!.receive(m));
  link = connect(editor, { send: (m) => conn.receive(m) });
  return link;
};

test("a reloaded editor that reuses its peer name catches up, and its new changes reach the others", async () => {
  const relay = createRelay();
  const [a, b] = [open("a"), open("b")];
  const first = direct(relay, a);
  direct(relay, b);
  await tick();
  caret(a, 1, 0); a.type("from a ");
  caret(b, 2, 0); b.type("from b ");
  await tick();
  caret(a, 3, 0); insertTable(a);
  await tick();
  first.close();
  a.destroy();
  editors.splice(editors.indexOf(a), 1);

  const again = open("a");
  direct(relay, again);
  await tick();
  same([again, b]);
  expect(outline(again)).toContain("from a ");
  caret(again, 1, 0); again.type("after reload ");
  await tick();
  same([again, b]);
  expect(outline(b)).toContain("after reload from a ");
  // The reloaded editor made its new ids past the ones it made before: no id is used twice.
  const ids = [...again.doc.store.runs()].flatMap((r) =>
    r.kind === "text" ? [...r.text].map((_, i) => `${r.startId.peer}@${r.startId.counter + i}`) : [`${r.id.peer}@${r.id.counter}`]);
  expect(ids.length).toBeGreaterThan(60);
  expect(new Set(ids).size).toBe(ids.length);
});

test("duplicates, gaps and reordering: each logged change is applied once, in log order", () => {
  const relay = createRelay();
  const a = open("a");
  direct(relay, a);
  caret(a, 1, 0); a.type("one ");
  caret(a, 2, 0); a.type("two ");
  range(a, 1, 0, 3); a.run(toggleMark(marks.bold));
  caret(a, 3, 0); a.type("three ");
  expect(relay.log).toHaveLength(4);

  const b = open("b");
  const hello: string[] = [];
  const link = connect(b, { send: (m) => hello.push(m) });
  expect(hello).toEqual([JSON.stringify({ after: 0 })]);
  const [m1, m2, m3, m4] = relay.log as [string, string, string, string];
  link.receive(m3); link.receive(m2); // held: 1 is missing
  expect(serialize(b.doc)).toBe(serialize(start));
  link.receive(m2); link.receive(m1); // the gap fills: 1, 2, 3 apply
  link.receive(m1); link.receive(m3); // at or below the last applied: ignored
  link.receive(m4);
  same([a, b]);

  // The same message logged twice (a client resent it after losing the echo) applies once.
  const again = JSON.stringify({ ...(JSON.parse(m4) as object), seq: 5 });
  link.receive(again);
  same([a, b]);
});

// Three changes from `a` through a relay, and an editor `b` whose link is fed by hand.
const threeAndAHandFedLink = () => {
  const relay = createRelay();
  const a = open("a");
  direct(relay, a);
  caret(a, 1, 0); a.type("one ");
  caret(a, 2, 0); a.type("two ");
  caret(a, 3, 0); a.type("three ");
  const b = open("b");
  const link = connect(b, { send: () => {} });
  return { a, b, link, log: relay.log as [string, string, string] };
};

test("a change that does not decode stops the link at it: what is before it applies, nothing is lost, and a good copy goes on", () => {
  const { a, b, link, log: [m1, m2, m3] } = threeAndAHandFedLink();
  const bad = JSON.stringify({ ...(JSON.parse(m2) as object), txn: "{}" });
  link.receive(m3); // held
  link.receive(bad); // held
  expect(() => link.receive(m1)).toThrow(/version/);
  expect(outline(b)).toContain('"one First paragraph."'); // 1 applied
  expect(outline(b)).not.toContain("two");
  expect(() => link.receive(m3)).toThrow(/version/); // still stopped at 2, visibly
  link.receive(m2); // a good copy of 2, as a reconnect would replay it: 2 and 3 apply
  same([a, b]);
});

for (const [kind, ops] of [["splice", [{ op: "splice" }]], ["mark", [{ op: "mark" }]]] as const) {
  test(`a malformed ${kind} in the middle of a held batch: what is before it applies, the link stops at it, and nothing after it is lost`, () => {
    const { a, b, link, log: [m1, m2, m3] } = threeAndAHandFedLink();
    const txn = JSON.parse((JSON.parse(m2) as { txn: string }).txn) as object;
    const bad = JSON.stringify({ ...(JSON.parse(m2) as object), txn: JSON.stringify({ ...txn, ops }) });
    link.receive(m3);
    link.receive(bad);
    expect(() => link.receive(m1)).toThrow(/malformed transaction/);
    expect(outline(b)).toContain('"one First paragraph."');
    expect(outline(b)).not.toContain("two");
    expect(() => link.receive(m3)).toThrow(/malformed transaction/); // still at 2
    link.receive(m2);
    same([a, b]);
  });
}

test("if applyExternal throws, the link marks none of that batch applied, and the next receive tries it again", () => {
  const { a, b, link, log: [m1, m2, m3] } = threeAndAHandFedLink();
  const real = b.applyExternal.bind(b);
  let fail = true;
  (b as { applyExternal: Editor["applyExternal"] }).applyExternal = (txns) => {
    if (fail) { fail = false; throw new Error("apply failed"); }
    real(txns);
  };
  link.receive(m2);
  expect(() => link.receive(m1)).toThrow(/apply failed/);
  expect(outline(b)).not.toContain("one");
  link.receive(m3); // 1, 2 and 3 apply now
  same([a, b]);
});

test("a message the link cannot read throws and loses nothing it holds", () => {
  const { a, b, link, log: [m1, m2, m3] } = threeAndAHandFedLink();
  link.receive(m3);
  expect(() => link.receive("not json")).toThrow();
  expect(() => link.receive(JSON.stringify({ seq: 2, txn: "{}" }))).toThrow(/not a logged change/);
  link.receive(m1);
  link.receive(m2);
  same([a, b]);
});

test("past the id guard, a change logged twice under two ids still lands once: apply refuses the repeat", async () => {
  // A transport that sends every change twice, the copy under a fresh id, so the link's id guard
  // cannot tell them apart and each copy reaches applyExternal.
  const relay = createRelay();
  const twice = (editor: Editor): Link => {
    let link: Link | undefined;
    const conn = relay.connect((m) => link!.receive(m));
    let n = 0;
    link = connect(editor, {
      send: (m) => {
        conn.receive(m);
        const o = JSON.parse(m) as Record<string, unknown>;
        if (typeof o["id"] === "string") conn.receive(JSON.stringify({ ...o, id: `copy-${++n}-${o["id"]}` }));
      },
    });
    return link;
  };
  const [a, b, c] = [open("a"), open("b"), open("c")];
  for (const e of [a, b, c]) twice(e);
  await tick();
  caret(a, 1, 0); a.type("Alpha ");
  caret(b, 2, 0); b.type("Bravo ");
  caret(c, 3, 5); insertTable(c);
  range(a, 1, 0, 5); a.run(toggleMark(marks.bold));
  caret(b, 2, 2); b.run(setBlockType(blocks["heading-2"]));
  a.undo();
  await tick();
  same([a, b, c]);
  expect(relay.log.length).toBeGreaterThan(10);
  const bytes = serialize(a.doc);
  expect(bytes.split('"text":"Alpha "')).toHaveLength(2); // once
  expect(bytes.split('"islandType":"table"')).toHaveLength(2);
  expect(outline(a)).toContain('heading-2 "Bravo Second paragraph."');
});

test("a link's own changes come back from the relay and are not applied twice", async () => {
  const relay = createRelay();
  const a = open("a");
  const link = direct(relay, a);
  caret(a, 1, 0); a.type("once ");
  const before = serialize(a.doc);
  await tick(); // the relay sends it back
  expect(serialize(a.doc)).toBe(before);
  // Logged a second time under a new number, as when the link sent it again: skipped by its id.
  link.receive(JSON.stringify({ ...(JSON.parse(relay.log[0]!) as object), seq: 2 }));
  expect(serialize(a.doc)).toBe(before);
  expect(outline(a)).toContain('"once First paragraph."');
});

test("a gap that fills while the editor is committing applies after the commit", () => {
  const relay = createRelay();
  const a = open("a");
  direct(relay, a);
  caret(a, 1, 0); a.type("A1 ");
  caret(a, 2, 0); a.type("A2 ");
  const [m1, m2] = relay.log as [string, string];

  const b = open("b");
  let fill = (): void => {};
  const link = connect(b, { send: () => fill() });
  link.receive(m2); // held
  fill = () => { fill = () => {}; link.receive(m1); }; // b's next send fills the gap, mid-commit
  caret(b, 3, 0); b.type("B ");
  expect(outline(b)).toContain("A1 ");
  expect(outline(b)).toContain("A2 ");
  expect(outline(b)).toContain("B Third");
});

test("after close, a link sends and applies nothing", () => {
  const sent: string[] = [];
  const relay = createRelay();
  const a = open("a");
  direct(relay, a);
  caret(a, 1, 0); a.type("x");
  const b = open("b");
  const link = connect(b, { send: (m) => sent.push(m) });
  link.close();
  caret(b, 1, 0); b.type("y");
  link.receive(relay.log[0]!);
  expect(sent).toHaveLength(1);
  expect(serialize(b.doc)).not.toContain('"text":"x"');
});
