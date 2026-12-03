// @vitest-environment jsdom
// Inline objects are drawn by the listed views: core makes the element non-editable, counts it as
// one position and never reads its interior as the block's own text.
import { afterEach, expect, test } from "vitest";
import { createSchema, defaultDefinitions, defineInlineObject, doc, inlineObject, marker, pid, positionCount, spliceAt, text, type AttrType, type Doc, type Schema } from "@zettel/model";
import { project } from "@zettel/test-islands/bound";
import { render } from "./render.js";
import { mount, type MountHandle } from "./mount.js";
import { defaultViews } from "./default-views.js";
import { domPointToOffset, offsetToDomPoint } from "./selection.js";
import { view, type InlineObject } from "./islands/island-view.js";

const date: InlineObject = {
  definition: defineInlineObject("date", { props: { iso: "string" } }),
  view: ({ iso }) => {
    const el = document.createElement("time");
    el.setAttribute("datetime", String(iso));
    el.textContent = String(iso);
    return el;
  },
};
// Two child elements, each holding text: an interior the block must never read as its own.
const card: InlineObject = {
  definition: defineInlineObject("card"),
  view: () => {
    const el = document.createElement("span");
    for (const part of ["head", "body"]) el.appendChild(document.createElement("b")).textContent = part;
    return el;
  },
};
const schema: Schema = createSchema({ name: "t", version: 1, textBlock: "paragraph", use: [defaultDefinitions, date.definition, card.definition] });
const views = [...defaultViews, date, card];

// " ab<object>cd": marker@0, a@1, b@2, object@3, c@4, d@5.
const around = (type: string, props: Record<string, unknown> = {}): Doc =>
  doc(marker(pid("p", 0), "paragraph"), text(pid("t", 0), "ab"), inlineObject(pid("o", 0), type, props), text(pid("t", 2), "cd"));

let root: HTMLElement;
let handle: MountHandle | undefined;
afterEach(() => { handle?.destroy(); handle = undefined; root?.remove(); });
const mounted = (d: Doc, opts: Parameters<typeof mount>[2] = { schema, views }): HTMLElement => {
  root = document.createElement("div");
  document.body.appendChild(root);
  handle = mount(root, d, opts);
  return root.querySelector("p")!;
};
const typeAt = (offset: number, s: string, counter: number): void => {
  handle!.dispatch(spliceAt(handle!.getDoc(), offset, 0, [text(pid("u", counter), s)]));
};

test("a host inline object is drawn by its view, non-editable, as one position the caret sits either side of", () => {
  const d = around("date", { iso: "2026-12-01" });
  const { root: r, map } = render(project(d, undefined, { schema }), { views });
  const p = r.querySelector("p")!;
  const time = p.querySelector("time")!;
  expect(time.getAttribute("contenteditable")).toBe("false");
  expect(p.textContent).toBe("ab2026-12-01cd");
  const index = [...p.childNodes].indexOf(time);
  expect(offsetToDomPoint(d, map, 3)).toEqual({ node: time.previousSibling, offset: 2 });
  expect(offsetToDomPoint(d, map, 4)).toEqual({ node: p, offset: index + 1 });
  expect(domPointToOffset(d, map, p, index)).toBe(3);
  expect(domPointToOffset(d, map, p, index + 1)).toBe(4);
});

test("Backspace after a host inline object deletes it, one position", () => {
  const p = mounted(around("date", { iso: "2026-12-01" }));
  const time = p.querySelector("time")!;
  const range = document.createRange();
  range.setStart(p, [...p.childNodes].indexOf(time) + 1);
  range.collapse(true);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
  p.dispatchEvent(new InputEvent("beforeinput", { inputType: "deleteContentBackward", cancelable: true, bubbles: true }));
  expect(positionCount(handle!.getDoc())).toBe(5);
  expect(root.querySelector("time")).toBeNull();
  expect(p.textContent).toBe("abcd");
});

test("typing next to a host inline object rebuilds its element and keeps the text nodes either side", () => {
  const p = mounted(around("date", { iso: "2026-12-01" }));
  const time = p.querySelector("time")!;
  const [left, right] = [time.previousSibling!, time.nextSibling!];
  typeAt(4, "Z", 100);
  expect(p.textContent).toBe("ab2026-12-01Zcd");
  expect(p.querySelector("time")).not.toBe(time);
  expect(p.querySelector("time")!.previousSibling).toBe(left);
  expect(p.querySelector("time")!.nextSibling).toBe(right);
});

test("an inline object's element is opaque: typing on both sides of it reuses none of its text as block text", () => {
  const p = mounted(around("card"));
  const inner = [...p.querySelectorAll("b")].map((b) => b.firstChild!);
  const right = p.querySelector("span")!.nextSibling!;
  typeAt(3, "X", 100);
  typeAt(5, "Y", 101);
  expect(p.textContent).toBe("abXheadbodyYcd");
  expect([...p.querySelectorAll("b")].map((b) => b.textContent)).toEqual(["head", "body"]);
  const blockText = [...p.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE);
  expect(blockText.map((n) => n.textContent)).toEqual(["abX", "Ycd"]);
  expect(blockText[1]).toBe(right);
  for (const n of blockText) expect(inner).not.toContain(n);
});

test("typing after a mention keeps the caret's text node, and the chip keeps its own text", () => {
  const p = mounted(around("mention", { seat: "nik" }), { schema });
  const right = p.querySelector(".mention")!.nextSibling!;
  typeAt(5, "Y", 100);
  expect(p.querySelector(".mention")!.textContent).toBe("@nik");
  expect(p.querySelector(".mention")!.nextSibling).toBe(right);
  expect(right.textContent).toBe("cYd");
});

test("a block holding a mention is checked by the divergence oracle, not reported unchecked", () => {
  mounted(around("mention", { seat: "nik" }), { schema });
  expect(handle!.divergence()).toEqual([]);
});

// Records the props each draw is handed.
const spied = (): { seen: unknown[]; spy: InlineObject } => {
  const seen: unknown[] = [];
  return { seen, spy: view(date.definition, (props) => { seen.push(props); return document.createElement("time"); }) };
};

test("render with no schema hands an inline-object view only the declared props whose values fit", () => {
  const { seen, spy } = spied();
  for (const props of [{ iso: 7, extra: "x" }, { iso: "2026-12-01", extra: "x" }]) render(project(around("date", props), undefined, { schema }), { views: [spy] });
  expect(seen).toEqual([{}, { iso: "2026-12-01" }]);
});

test("mount hands an inline-object view only the declared props whose values fit", () => {
  const { seen, spy } = spied();
  for (const props of [{ iso: 7, extra: "x" }, { iso: "2026-12-01", extra: "x" }]) {
    mounted(around("date", props), { schema, views: [spy] });
    handle!.destroy(); handle = undefined; root.remove();
  }
  expect(seen).toEqual([{}, { iso: "2026-12-01" }]);
});

// The default vocabulary, but its mention declares one more prop, or declares `seat` as a number.
const mentionAs = (props: Readonly<Record<string, AttrType>>): Schema =>
  createSchema({ name: "t", version: 1, textBlock: "paragraph", use: [defaultDefinitions.filter((d) => d.name !== "mention"), defineInlineObject("mention", { props })] });

test("a schema that declares mention with one more prop, and no views, still draws the default mention view", () => {
  const p = mounted(around("mention", { seat: "nik", colour: "red" }), { schema: mentionAs({ seat: "string", colour: "string" }) });
  expect(p.querySelector(".mention")!.textContent).toBe("@nik");
});

test("defaultViews passed with a schema that declares mention with one more prop is accepted", () => {
  const p = mounted(around("mention", { seat: "nik" }), { schema: mentionAs({ seat: "string", colour: "string" }), views: [...defaultViews] });
  expect(p.querySelector(".mention")!.textContent).toBe("@nik");
});

test("mount refuses a listed inline object whose prop the schema declares with a different type, and leaves the element untouched", () => {
  root = document.createElement("div");
  root.innerHTML = "<p>host content</p>";
  const before = root.outerHTML;
  expect(() => { handle = mount(root, around("mention", { seat: "nik" }), { schema: mentionAs({ seat: "number" }), views: [...defaultViews] }); })
    .toThrow('mount: inline-object "mention" is declared differently in the schema');
  expect(root.outerHTML).toBe(before);
});

test("the default mention view draws the placeholder for a seat that is not a string", () => {
  const { root: r } = render(project(around("mention", { seat: 7 })));
  expect(r.querySelector(".mention")).toBeNull();
  expect(r.querySelector("p")!.textContent).toBe("ab￼cd");
});
