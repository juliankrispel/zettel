// @vitest-environment jsdom
// A paste places its marks on the document it makes without making it: `landPaste` applies
// nothing, and each mark it writes is the one `addMark` gives on the applied paste, which is what it
// did before, through a trial apply of the whole paste. The cases put mark ends on the document's
// side of the pasted content and on the content's own positions, after a replaced range, at the
// document's end and on a tail, with both edge rules (bold expands, link does not).
import { test, expect, vi, afterEach } from "vitest";
import { addMark, apply, doc, highClock, marker, MAX_CLOCK, pid, text, tx, type Doc, type MarkOp, type Op, type PositionId, type Run } from "@zettel/model";
import { mount } from "@zettel/test-islands/bound";
import { landPaste } from "./default-paste.js";
import type { PasteMark } from "./clipboard-html.js";
import type { PasteHandler } from "./commands.js";

const seen = vi.hoisted(() => ({ applies: 0, marks: [] as Parameters<typeof import("@zettel/model").addMark>[] }));
vi.mock(import("@zettel/model"), async (importOriginal) => {
  const model = await importOriginal();
  return {
    ...model,
    apply: (...args: Parameters<typeof model.apply>) => { seen.applies++; return model.apply(...args); },
    addMark: (...args: Parameters<typeof model.addMark>) => { seen.marks.push(args); return model.addMark(...args); },
  };
});

let handle: ReturnType<typeof mount> | undefined;
let root: HTMLElement | undefined;
afterEach(() => { handle?.destroy(); handle = undefined; root?.remove(); });

interface Case {
  readonly doc: Doc;
  /** The block whose text the selection is in, and where in that text it starts and ends. */
  readonly block: string; readonly from: number; readonly to: number;
  readonly blocks: boolean;
  readonly build: (ids: (n: number) => PositionId[], at: number) => { content: Run[]; marks: PasteMark[] };
}

// Pastes through `landPaste` and commits nothing. Returns the model applies the paste made, its
// mark ops, the same marks placed by `addMark` on the applied paste, and the pasted content.
const paste = (c: Case) => {
  let got: { doc: Doc; ops: readonly Op[]; applies: number; marks: typeof seen.marks } | undefined;
  let threw: unknown;
  // A throw inside a paste handler is reported and the paste falls to plain text: carry it out.
  const handler: PasteHandler = (_clipboard, state) => {
    seen.applies = 0;
    seen.marks = [];
    try {
      const edit = landPaste(state, c.blocks, (alloc, at) => c.build((n) => alloc.alloc(n), at));
      got = { doc: state.doc, ops: edit?.ops ?? [], applies: seen.applies, marks: [...seen.marks] };
    } catch (e) { threw = e; }
    return null;
  };
  root = document.createElement("div");
  document.body.appendChild(root);
  handle = mount(root, c.doc, { paste: [handler] });
  const el = root.querySelector(`[data-z="${c.block}"]`)!;
  const t = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode();
  const range = document.createRange();
  if (t === null) range.setStart(el, 0); else { range.setStart(t, c.from); range.setEnd(t, c.to); }
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
  const event = new InputEvent("beforeinput", { inputType: "insertFromPaste", cancelable: true, bubbles: true });
  Object.defineProperty(event, "dataTransfer", { value: { getData: (type: string) => (type === "text/plain" ? "x" : "") } });
  root.dispatchEvent(event);
  if (threw !== undefined) throw threw;
  if (got === undefined) throw new Error(`the paste handler was not asked: ${root.innerHTML}`);
  if (got.ops.length === 0) throw new Error("the paste built nothing");
  // Read before the oracle, which applies.
  const applies = got.applies;
  const [splice, ...rest] = got.ops;
  const made = apply(got.doc, tx({ origin: "user", peer: "oracle", clock: Math.min(highClock(got.doc) + 1, MAX_CLOCK) }, splice!));
  const trial = got.marks.map(([, from, to, type, id, value, path, schema]) => addMark(made, from, to, type, id, value, path, schema));
  const marks = rest.flatMap((op): MarkOp[] => op.op === "mark" ? [op.markOp] : []);
  // The content as it lands: fitted, and with any tail block the paste adds.
  const content = splice?.op === "splice" ? splice.insert?.content ?? [] : [];
  return { applies, ops: rest, trial, marks, content };
};

const idOf = (run: Run | undefined, i = 0): PositionId =>
  run === undefined ? pid("none", 0) : run.kind === "text" ? pid(run.startId.peer, run.startId.counter + i) : run.id;

// Top-level paragraphs, one per text, each id fresh: a text takes one id per character.
const paragraphs = (ids: (n: number) => PositionId[], texts: readonly string[]): Run[] =>
  texts.flatMap((t) => [marker(ids(1)[0]!, "paragraph"), text(ids(t.length)[0]!, t)]);

const P = pid("p", 0), Q = pid("q", 0), E = pid("e", 0);
// p:0 marker, "abcdef" at p:1..p:6 (offsets 1-6), q:0 marker (7), "ghij" at q:1..q:4 (8-11).
const twoParagraphs = (): Doc => doc(marker(P, "paragraph"), text(pid("p", 1), "abcdef"), marker(Q, "paragraph"), text(pid("q", 1), "ghij"));

test.fails("inline paste at a caret: the marks' outer ends sit on the document's positions either side", () => {
  const r = paste({
    doc: twoParagraphs(), block: "p:0", from: 3, to: 3, blocks: false,
    build: (ids, at) => ({
      content: [text(ids(3)[0]!, "XYZ")],
      marks: [{ from: at, to: at + 3, type: "bold", value: true }, { from: at, to: at + 3, type: "link", value: "u" }, { from: at + 1, to: at + 2, type: "bold", value: true }],
    }),
  });
  expect(r.applies).toBe(0);
  expect(r.ops).toEqual(r.trial);
  expect(r.marks.length).toBe(3);
  // bold: after "c" (p:3), before "d" (p:4); link: on the pasted X and Z.
  expect([r.marks[0]!.start.ref, r.marks[0]!.end.ref]).toEqual([pid("p", 3), pid("p", 4)]);
  expect([r.marks[1]!.start.ref, r.marks[1]!.end.ref]).toEqual([idOf(r.content[0]), idOf(r.content[0], 2)]);
});

test.fails("inline paste over a range: an end after the pasted text is the first position after the range", () => {
  const r = paste({
    doc: twoParagraphs(), block: "p:0", from: 1, to: 4, blocks: false,
    build: (ids, at) => ({ content: [text(ids(2)[0]!, "XY")], marks: [{ from: at, to: at + 2, type: "bold", value: true }, { from: at + 1, to: at + 3, type: "link", value: "u" }] }),
  });
  expect(r.applies).toBe(0);
  expect(r.ops).toEqual(r.trial);
  // "bcd" (p:2..p:4) is replaced: bold runs from after "a" (p:1) to before "e" (p:5); the link ends after "e".
  expect([r.marks[0]!.start.ref, r.marks[0]!.end.ref]).toEqual([pid("p", 1), pid("p", 5)]);
  expect(r.marks[1]!.end.ref).toEqual(pid("p", 5));
});

test.fails("block paste replacing an empty last block: an end at the pasted end is the document's end", () => {
  const r = paste({
    doc: doc(marker(P, "paragraph"), text(pid("p", 1), "abc"), marker(E, "paragraph")), block: "e:0", from: 0, to: 0, blocks: true,
    build: (ids, at) => ({
      content: paragraphs(ids, ["xy", "zw"]),
      marks: [{ from: at, to: at + 6, type: "bold", value: true }, { from: at + 4, to: at + 6, type: "link", value: "u" }],
    }),
  });
  expect(r.applies).toBe(0);
  expect(r.ops).toEqual(r.trial);
  // bold starts after "c" (p:3), the document's last position before the replaced empty block.
  expect([r.marks[0]!.start.ref, r.marks[0]!.end.ref]).toEqual([pid("p", 3), "doc-end"]);
});

test.fails("block paste mid-block: an end at the pasted end is the tail block the paste adds", () => {
  const r = paste({
    doc: twoParagraphs(), block: "p:0", from: 2, to: 2, blocks: true,
    build: (ids, at) => ({
      content: paragraphs(ids, ["xy", "zw"]),
      marks: [{ from: at, to: at + 2, type: "bold", value: true }, { from: at + 4, to: at + 6, type: "bold", value: true }, { from: at + 4, to: at + 6, type: "link", value: "u" }],
    }),
  });
  expect(r.applies).toBe(0);
  expect(r.ops).toEqual(r.trial);
  const tail = r.content[r.content.length - 1]!;
  expect(tail.kind).toBe("marker");
  // The first bold starts after "b" (p:2); the second ends before the tail marker.
  expect(r.marks[0]!.start.ref).toEqual(pid("p", 2));
  expect(r.marks[1]!.end.ref).toEqual(idOf(tail));
});

test.fails("200 pasted blocks: every mark is the one the applied paste gives", () => {
  const N = 200;
  const r = paste({
    doc: twoParagraphs(), block: "q:0", from: 2, to: 2, blocks: true,
    build: (ids, at) => ({
      content: paragraphs(ids, Array.from({ length: N }, () => "abc")),
      marks: Array.from({ length: N }, (_, i): PasteMark => ({ from: at + 4 * i + 1, to: at + 4 * i + 3, type: i % 2 ? "link" : "bold", value: i % 2 ? "u" : true })),
    }),
  });
  expect(r.applies).toBe(0);
  expect(r.marks.length).toBe(N);
  expect(r.ops).toEqual(r.trial);
});
