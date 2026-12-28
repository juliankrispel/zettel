// @vitest-environment jsdom
// PINS, not judgements: where a paste lands TODAY in caret contexts no other test covers, so a
// later change to `landPaste`'s landing rule is measured against them. Each expectation was read
// off a run. Each pin reads: the projected shape, one line of `type "own text" [children]`; the
// caret, the block a typed "|" lands in; what was written, each live marker with the type of the
// parent it was written under; and, when any is drawn, the bold.
import { test, expect, beforeEach, afterEach } from "vitest";
import { kitDefinitions } from "@zettel/test-islands";
import { apply, createSchema, defineBlock, doc, marker, pid, setIslandAttr, text, tx, type Doc } from "@zettel/model";
import { mount, project } from "@zettel/test-islands/bound";
import type { MountHandle } from "./mount.js";
import { kit } from "@zettel/kit";
import { view } from "./islands/island-view.js";

let root: HTMLElement;
let handle: MountHandle | undefined;

beforeEach(() => {
  root = document.createElement("div");
  document.body.appendChild(root);
});
afterEach(() => {
  handle?.destroy();
  handle = undefined;
  root.remove();
});

const lineOf = (n: any): string => {
  const own = (n.inline ?? []).map((c: any) => c.text ?? "").join("");
  const kids = (n.children ?? []).map(lineOf);
  return (n.blockType ?? n.kind) + (own ? ` "${own}"` : "") + (kids.length ? ` [${kids.join(", ")}]` : "");
};
const shapeOf = (d: Doc): string => ((project(d) as any).children ?? []).map(lineOf).join(", ");

// The live blocks as the store holds them, in document order: `type<parent's type` and the text
// after the marker. The parent is the one each marker was written with, which the projection
// does not draw when the parent cannot contain the block.
const writtenOf = (d: Doc): string => {
  const runs = [...d.store.runs()].filter((r) => !r.deleted);
  const typeOf = new Map(runs.flatMap((r) => r.kind === "marker" ? [[`${r.id.peer}:${r.id.counter}`, r.markerType] as const] : []));
  const out: string[] = [];
  for (const r of runs) {
    if (r.kind === "marker") out.push(r.markerType + (r.parent ? `<${typeOf.get(`${r.parent.peer}:${r.parent.counter}`) ?? "?"}` : ""));
    else if (r.kind === "text" && out.length > 0) out[out.length - 1] += ` "${r.text}"`;
  }
  return out.join(", ").replace(/" "/g, "");
};

const firePaste = (plain: string, html = ""): void => {
  const event = new InputEvent("beforeinput", { inputType: "insertFromPaste", cancelable: true, bubbles: true });
  Object.defineProperty(event, "dataTransfer", {
    value: { getData: (type: string) => type === "text/plain" ? plain : type === "text/html" ? html : "" },
  });
  root.dispatchEvent(event);
};

const caretIn = (el: Element, offset: number): void => {
  const t = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode();
  const range = document.createRange();
  if (t === null) range.setStart(el, 0);
  else range.setStart(t, offset);
  range.collapse(true);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
};

// The block a typed "|" lands in, as `type "text"`; the typing is undone.
const caretBlock = (): string => {
  root.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data: "|", cancelable: true, bubbles: true }));
  const found: string[] = [];
  const walk = (n: any): void => {
    const own = (n.inline ?? []).map((c: any) => c.text ?? "").join("");
    if (own.includes("|")) found.push(`${n.blockType ?? n.kind} "${own}"`);
    for (const c of n.children ?? []) walk(c);
  };
  walk(project(handle!.getDoc()) as any);
  handle!.undo();
  return found.join(" / ") || "(no block took the typed text)";
};

// The three pastes.
const R = (): void => firePaste("T\none\na\nb", "<h1>T</h1><p>one</p><ul><li>a</li><li>b</li></ul>");
const P = (): void => firePaste("x\ny\nz");
const I = (): void => firePaste("bold", "<b>bold</b>");

// Mount `d`, place the caret at `offset` in the first text of `selector`, paste, read the result.
// The result reads `<shape> || caret: <block>`.
const pin = (d: Doc, selector: string, offset: number, paste: () => void, opts: Parameters<typeof mount>[2] = {}): string => {
  handle = mount(root, d, opts);
  const el = root.querySelector(selector);
  if (el === null) throw new Error(`no ${selector} drawn: ${root.innerHTML}`);
  caretIn(el, offset);
  paste();
  const shape = shapeOf(handle.getDoc());
  const caret = caretBlock();
  // The bold drawn, said only when there is some.
  const bold = [...root.querySelectorAll("strong")].map((el) => `${el.parentElement!.tagName.toLowerCase()} > strong "${el.textContent}"`);
  return `${shape} || caret: ${caret} || written: ${writtenOf(handle.getDoc())}${bold.length ? ` || bold: ${bold.join(", ")}` : ""}`;
};

// ---------------------------------------------------------------- the documents

const detailsDoc = (): Doc => doc(
  marker(pid("d", 0), "details"), text(pid("d", 1), "summ"),
  marker(pid("p", 0), "paragraph", {}, pid("d", 0)), text(pid("p", 1), "child"),
);
const itemParaDoc = (): Doc => doc(
  marker(pid("l", 0), "list"), marker(pid("i", 0), "list-item", {}, pid("l", 0)), text(pid("i", 1), "aaa"),
  marker(pid("p", 0), "paragraph", {}, pid("i", 0)), text(pid("p", 1), "bbbb"),
);
const nestedItemDoc = (): Doc => doc(
  marker(pid("l", 0), "list"), marker(pid("i", 0), "list-item", {}, pid("l", 0)), text(pid("i", 1), "aaa"),
  marker(pid("m", 0), "list", {}, pid("i", 0)), marker(pid("j", 0), "list-item", {}, pid("m", 0)), text(pid("j", 1), "bbbb"),
);
const orderedDoc = (): Doc => doc(marker(pid("l", 0), "ordered-list"), marker(pid("i", 0), "list-item", {}, pid("l", 0)), text(pid("i", 1), "aaaa"));
const itemDoc = (): Doc => doc(marker(pid("l", 0), "list"), marker(pid("i", 0), "list-item", {}, pid("l", 0)), text(pid("i", 1), "aaaa"));
const todoDoc = (): Doc => apply(itemDoc(), tx({ origin: "seed", peer: "s" }, setIslandAttr(pid("i", 0), "checked", false, pid("s", 0))));
const quoteHeadingDoc = (): Doc => doc(marker(pid("q", 0), "blockquote"), marker(pid("h", 0), "heading", {}, pid("q", 0)), text(pid("h", 1), "hhhh"));
const codeDoc = (): Doc => doc(marker(pid("c", 0), "code"), text(pid("c", 1), "cccc"));
const quoteDoc = (): Doc => doc(marker(pid("q", 0), "blockquote"), text(pid("q", 1), "quoted"));
const paraDoc = (): Doc => doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "hello"));

// A host's own blocks: a callout holding its own text and paragraphs, and a list-like pair.
const callout = defineBlock("callout", { contains: ["paragraph"], attrs: { tone: "string" } });
const steps = defineBlock("steps", { text: false, contains: ["step"] });
const step = defineBlock("step", {});
const hostSchema = createSchema({ name: "landing-pins", version: 1, textBlock: "paragraph", use: [kitDefinitions, callout, steps, step] });
const drawCallout = ({ tone }: { readonly tone?: string }): HTMLElement => {
  const el = document.createElement("aside");
  el.className = "callout";
  if (tone !== undefined) el.dataset["tone"] = tone;
  return el;
};
const calloutView = view(callout, drawCallout, { fromHtml: (el) => el.matches("aside.callout") ? { tone: el.dataset["tone"] } : null });
const host = { schema: hostSchema, views: [...kit.views, calloutView] };
const calloutDoc = (): Doc => doc(marker(pid("c", 0), "callout"), text(pid("c", 1), "cccc"));
const calloutParaDoc = (): Doc => doc(
  marker(pid("c", 0), "callout"), text(pid("c", 1), "cccc"),
  marker(pid("p", 0), "paragraph", {}, pid("c", 0)), text(pid("p", 1), "pppp"),
);
const stepsDoc = (): Doc => doc(marker(pid("s", 0), "steps"), marker(pid("t", 0), "step", {}, pid("s", 0)), text(pid("t", 1), "ssss"));

const C = (): void => firePaste("inside", `<aside class="callout" data-tone="warn">inside</aside>`);
const Q = (): void => firePaste("q\ncode", "<blockquote><p>q</p></blockquote><pre>code</pre>");

// ---------------------------------------------------------------- 1. the details' own text

// Slice 4c: a details holds the text block, so a paste in its own text lands inside it.
test("PIN: details summary text, R", () => {
  expect(pin(detailsDoc(), "[data-z-details-summary]", 2, R)).toBe(
    'details "su" [heading "T", paragraph "one", list [list-item "a", list-item "b"], paragraph "mm", paragraph "child"]'
    + ' || caret: list-item "b|"'
    + ' || written: details "su", heading<details "T", paragraph<details "one", list<details, list-item<list "a", list-item<list "b", paragraph<details "mm", paragraph<details "child"',
  );
});
test("PIN: details summary text, P", () => {
  expect(pin(detailsDoc(), "[data-z-details-summary]", 2, P)).toBe(
    'details "sux" [paragraph "y", paragraph "zmm", paragraph "child"]'
    + ' || caret: paragraph "z|mm"'
    + ' || written: details "sux", paragraph<details "y", paragraph<details "zmm", paragraph<details "child"',
  );
});
test("PIN: details summary text, I", () => {
  expect(pin(detailsDoc(), "[data-z-details-summary]", 2, I)).toBe(
    'details "suboldmm" [paragraph "child"]'
    + ' || caret: details "subold|mm"'
    + ' || written: details "suboldmm", paragraph<details "child"'
    + ' || bold: div > strong "bold"',
  );
});

// ---------------------------------------------------------------- 2. a paragraph in details

test("PIN: paragraph inside details, R", () => {
  expect(pin(detailsDoc(), "[data-z-details] p", 2, R)).toBe(
    'details "summ" [paragraph "ch", heading "T", paragraph "one", list [list-item "a", list-item "b"], paragraph "ild"]'
    + ' || caret: list-item "b|"'
    + ' || written: details "summ", paragraph<details "ch", heading<details "T", paragraph<details "one", list<details, list-item<list "a", list-item<list "b", paragraph<details "ild"',
  );
});
test("PIN: paragraph inside details, P", () => {
  expect(pin(detailsDoc(), "[data-z-details] p", 2, P)).toBe(
    'details "summ" [paragraph "chx", paragraph "y", paragraph "zild"]'
    + ' || caret: paragraph "z|ild"'
    + ' || written: details "summ", paragraph<details "chx", paragraph<details "y", paragraph<details "zild"',
  );
});
test("PIN: paragraph inside details, I", () => {
  expect(pin(detailsDoc(), "[data-z-details] p", 2, I)).toBe(
    'details "summ" [paragraph "chboldild"]'
    + ' || caret: paragraph "chbold|ild"'
    + ' || written: details "summ", paragraph<details "chboldild"'
    + ' || bold: p > strong "bold"',
  );
});

// ---------------------------------------------------------------- 3. a paragraph child of a list item

test("PIN: paragraph child of a list item, R", () => {
  expect(pin(itemParaDoc(), "li p", 2, R)).toBe(
    'list [list-item "aaa" [paragraph "bb", heading "T", paragraph "one", list [list-item "a", list-item "b"], paragraph "bb"]]'
    + ' || caret: list-item "b|"'
    + ' || written: list, list-item<list "aaa", paragraph<list-item "bb", heading<list-item "T", paragraph<list-item "one", list<list-item, list-item<list "a", list-item<list "b", paragraph<list-item "bb"',
  );
});
test("PIN: paragraph child of a list item, P", () => {
  expect(pin(itemParaDoc(), "li p", 2, P)).toBe(
    'list [list-item "aaa" [paragraph "bbx", paragraph "y", paragraph "zbb"]]'
    + ' || caret: paragraph "z|bb"'
    + ' || written: list, list-item<list "aaa", paragraph<list-item "bbx", paragraph<list-item "y", paragraph<list-item "zbb"',
  );
});
test("PIN: paragraph child of a list item, I", () => {
  expect(pin(itemParaDoc(), "li p", 2, I)).toBe(
    'list [list-item "aaa" [paragraph "bbboldbb"]]'
    + ' || caret: paragraph "bbbold|bb"'
    + ' || written: list, list-item<list "aaa", paragraph<list-item "bbboldbb"'
    + ' || bold: p > strong "bold"',
  );
});

// ---------------------------------------------------------------- 4. a nested list item

test("PIN: nested list item, R", () => {
  expect(pin(nestedItemDoc(), "li li", 2, R)).toBe(
    'list [list-item "aaa" [list [list-item "bbT", list-item "one", list-item "a", list-item "b", list-item "bb"]]]'
    + ' || caret: list-item "b|"'
    + ' || written: list, list-item<list "aaa", list<list-item, list-item<list "bbT", list-item<list "one", list-item<list "a", list-item<list "b", list-item<list "bb"',
  );
});
test("PIN: nested list item, P", () => {
  expect(pin(nestedItemDoc(), "li li", 2, P)).toBe(
    'list [list-item "aaa" [list [list-item "bbx", list-item "y", list-item "zbb"]]]'
    + ' || caret: list-item "z|bb"'
    + ' || written: list, list-item<list "aaa", list<list-item, list-item<list "bbx", list-item<list "y", list-item<list "zbb"',
  );
});
test("PIN: nested list item, I", () => {
  expect(pin(nestedItemDoc(), "li li", 2, I)).toBe(
    'list [list-item "aaa" [list [list-item "bbboldbb"]]]'
    + ' || caret: list-item "bbbold|bb"'
    + ' || written: list, list-item<list "aaa", list<list-item, list-item<list "bbboldbb"'
    + ' || bold: li > strong "bold"',
  );
});

// ---------------------------------------------------------------- 5. an ordered-list item

test("PIN: ordered-list item, R", () => {
  expect(pin(orderedDoc(), "ol li", 2, R)).toBe(
    'ordered-list [list-item "aaT", list-item "one", list-item "a", list-item "b", list-item "aa"]'
    + ' || caret: list-item "b|"'
    + ' || written: ordered-list, list-item<ordered-list "aaT", list-item<ordered-list "one", list-item<ordered-list "a", list-item<ordered-list "b", list-item<ordered-list "aa"',
  );
});
test("PIN: ordered-list item, P", () => {
  expect(pin(orderedDoc(), "ol li", 2, P)).toBe(
    'ordered-list [list-item "aax", list-item "y", list-item "zaa"]'
    + ' || caret: list-item "z|aa"'
    + ' || written: ordered-list, list-item<ordered-list "aax", list-item<ordered-list "y", list-item<ordered-list "zaa"',
  );
});
test("PIN: ordered-list item, I", () => {
  expect(pin(orderedDoc(), "ol li", 2, I)).toBe(
    'ordered-list [list-item "aaboldaa"]'
    + ' || caret: list-item "aabold|aa"'
    + ' || written: ordered-list, list-item<ordered-list "aaboldaa"'
    + ' || bold: li > strong "bold"',
  );
});

// ---------------------------------------------------------------- 6. a todo item

test("PIN: todo item, R", () => {
  const got = pin(todoDoc(), "li", 2, R);
  const items = [...root.querySelectorAll("li")].map((li) => (li.querySelector('input[type="checkbox"]') ? "[ ] " : "") + li.textContent);
  expect(`${got} || items: ${items.join(", ")}`).toBe(
    'list [list-item "aaT", list-item "one", list-item "a", list-item "b", list-item "aa"]'
    + ' || caret: list-item "b|"'
    + ' || written: list, list-item<list "aaT", list-item<list "one", list-item<list "a", list-item<list "b", list-item<list "aa"'
    // Slice 4c: the tail item is one the paste makes, so it gets a box too.
    + ' || items: [ ] aaT, [ ] one, [ ] a, [ ] b, [ ] aa',
  );
});

// ---------------------------------------------------------------- 7. a heading in a quote

test("PIN: heading inside a blockquote, R", () => {
  expect(pin(quoteHeadingDoc(), "blockquote h1", 2, R)).toBe(
    'blockquote [heading "hh", heading "T", paragraph "one", list [list-item "a", list-item "b"], heading "hh"]'
    + ' || caret: list-item "b|"'
    + ' || written: blockquote, heading<blockquote "hh", heading<blockquote "T", paragraph<blockquote "one", list<blockquote, list-item<list "a", list-item<list "b", heading<blockquote "hh"',
  );
});
test("PIN: heading inside a blockquote, P", () => {
  expect(pin(quoteHeadingDoc(), "blockquote h1", 2, P)).toBe(
    'blockquote [heading "hhx", paragraph "y", paragraph "zhh"]'
    + ' || caret: paragraph "z|hh"'
    + ' || written: blockquote, heading<blockquote "hhx", paragraph<blockquote "y", paragraph<blockquote "zhh"',
  );
});
test("PIN: heading inside a blockquote, I", () => {
  expect(pin(quoteHeadingDoc(), "blockquote h1", 2, I)).toBe(
    'blockquote [heading "hhboldhh"]'
    + ' || caret: heading "hhbold|hh"'
    + ' || written: blockquote, heading<blockquote "hhboldhh"'
    + ' || bold: h1 > strong "bold"',
  );
});

// ---------------------------------------------------------------- 8. a code block

test("PIN: top-level code block, R", () => {
  expect(pin(codeDoc(), "pre", 2, R)).toBe(
    'code "cc", heading "T", paragraph "one", list [list-item "a", list-item "b"], code "cc"'
    + ' || caret: list-item "b|"'
    + ' || written: code "cc", heading "T", paragraph "one", list, list-item<list "a", list-item<list "b", code "cc"',
  );
});
test("PIN: top-level code block, I", () => {
  expect(pin(codeDoc(), "pre", 2, I)).toBe(
    'code "ccboldcc"'
    + ' || caret: code "ccbold|cc"'
    + ' || written: code "ccboldcc"'
    + ' || bold: pre > strong "bold"',
  );
});

// ---------------------------------------------------------------- 9. a host callout's own text

// Slice 4c: the callout holds paragraphs, so the paste lands inside it, each block it cannot
// hold a paragraph.
test("PIN: host callout's own text, R", () => {
  expect(pin(calloutDoc(), "aside.callout", 2, R, host)).toBe(
    'callout "cc" [paragraph "T", paragraph "one", paragraph "a", paragraph "b", paragraph "cc"]'
    + ' || caret: paragraph "b|"'
    + ' || written: callout "cc", paragraph<callout "T", paragraph<callout "one", paragraph<callout "a", paragraph<callout "b", paragraph<callout "cc"',
  );
});
test("PIN: host callout's own text, P", () => {
  expect(pin(calloutDoc(), "aside.callout", 2, P, host)).toBe(
    'callout "ccx" [paragraph "y", paragraph "zcc"]'
    + ' || caret: paragraph "z|cc"'
    + ' || written: callout "ccx", paragraph<callout "y", paragraph<callout "zcc"',
  );
});
test("PIN: host callout's own text, I", () => {
  expect(pin(calloutDoc(), "aside.callout", 2, I, host)).toBe(
    'callout "ccboldcc"'
    + ' || caret: callout "ccbold|cc"'
    + ' || written: callout "ccboldcc"'
    + ' || bold: aside > strong "bold"',
  );
});

// ---------------------------------------------------------------- 10. a paragraph in a host callout

// Slice 4c: the callout holds only paragraphs, so the heading and the list's items become paragraphs.
test("PIN: paragraph inside a host callout, R", () => {
  expect(pin(calloutParaDoc(), "aside.callout p", 2, R, host)).toBe(
    'callout "cccc" [paragraph "pp", paragraph "T", paragraph "one", paragraph "a", paragraph "b", paragraph "pp"]'
    + ' || caret: paragraph "b|"'
    + ' || written: callout "cccc", paragraph<callout "pp", paragraph<callout "T", paragraph<callout "one", paragraph<callout "a", paragraph<callout "b", paragraph<callout "pp"',
  );
});
test("PIN: paragraph inside a host callout, P", () => {
  expect(pin(calloutParaDoc(), "aside.callout p", 2, P, host)).toBe(
    'callout "cccc" [paragraph "ppx", paragraph "y", paragraph "zpp"]'
    + ' || caret: paragraph "z|pp"'
    + ' || written: callout "cccc", paragraph<callout "ppx", paragraph<callout "y", paragraph<callout "zpp"',
  );
});
test("PIN: paragraph inside a host callout, I", () => {
  expect(pin(calloutParaDoc(), "aside.callout p", 2, I, host)).toBe(
    'callout "cccc" [paragraph "ppboldpp"]'
    + ' || caret: paragraph "ppbold|pp"'
    + ' || written: callout "cccc", paragraph<callout "ppboldpp"'
    + ' || bold: p > strong "bold"',
  );
});

// ---------------------------------------------------------------- 11. a host step

// Slice 4c: steps cannot hold the text block, so pasted blocks are steps, the first joining the caret's.
test("PIN: host step in steps, R", () => {
  expect(pin(stepsDoc(), '[data-block-type="step"]', 2, R, host)).toBe(
    'steps [step "ssT", step "one", step "a", step "b", step "ss"]'
    + ' || caret: step "b|"'
    + ' || written: steps, step<steps "ssT", step<steps "one", step<steps "a", step<steps "b", step<steps "ss"',
  );
});
test("PIN: host step in steps, P", () => {
  expect(pin(stepsDoc(), '[data-block-type="step"]', 2, P, host)).toBe(
    'steps [step "ssx", step "y", step "zss"]'
    + ' || caret: step "z|ss"'
    + ' || written: steps, step<steps "ssx", step<steps "y", step<steps "zss"',
  );
});
test("PIN: host step in steps, I", () => {
  expect(pin(stepsDoc(), '[data-block-type="step"]', 2, I, host)).toBe(
    'steps [step "ssboldss"]'
    + ' || caret: step "ssbold|ss"'
    + ' || written: steps, step<steps "ssboldss"'
    + ' || bold: div > strong "bold"',
  );
});

// ---------------------------------------------------------------- content: a host callout pasted

test("PIN: root paragraph, C (host callout HTML)", () => {
  expect(pin(paraDoc(), "p", 2, C, host)).toBe(
    'paragraph "he", callout "inside", paragraph "llo"'
    + ' || caret: callout "inside|"'
    + ' || written: paragraph "he", callout "inside", paragraph "llo"',
  );
});
test("PIN: list item, C (host callout HTML)", () => {
  expect(pin(itemDoc(), "li", 2, C, host)).toBe(
    'list [list-item "aainside", list-item "aa"]'
    + ' || caret: list-item "aainside|"'
    + ' || written: list, list-item<list "aainside", list-item<list "aa"',
  );
});

// ---------------------------------------------------------------- content: a quote and a pre pasted

test("PIN: list item, Q (blockquote + pre HTML)", () => {
  expect(pin(itemDoc(), "li", 2, Q)).toBe(
    'list [list-item "aaq", list-item "code", list-item "aa"]'
    + ' || caret: list-item "code|"'
    + ' || written: list, list-item<list "aaq", list-item<list "code", list-item<list "aa"',
  );
});
// Slice 4c: the quote keeps its own text; the pasted quote, holding no text, is unwrapped, and the
// code block, which a quote cannot hold, is a paragraph.
test("PIN: blockquote holding its own text, Q (blockquote + pre HTML)", () => {
  expect(pin(quoteDoc(), "blockquote", 2, Q)).toBe(
    'blockquote "qu" [paragraph "q", paragraph "code", paragraph "oted"]'
    + ' || caret: paragraph "code|"'
    + ' || written: blockquote "qu", paragraph<blockquote "q", paragraph<blockquote "code", paragraph<blockquote "oted"',
  );
});

// ---------------------------------------------------------------- what fitting must keep

test("a bold word in the second item of a pasted list, pasted into a list item, is bold on its own characters", () => {
  const got = pin(itemDoc(), "li", 2, () => firePaste("one\nt two", "<ul><li><i>one</i></li><li>t <b>two</b></li></ul>"));
  expect(got).toBe(
    'list [list-item "aaone", list-item "t two", list-item "aa"]'
    + ' || caret: list-item "t two|"'
    + ' || written: list, list-item<list "aaone", list-item<list "t two", list-item<list "aa"'
    + ' || bold: li > strong "two"',
  );
  expect(root.querySelector("li em")!.textContent).toBe("one");
});

test("a code block's lines pasted into a list item are items, never a newline inside one", () => {
  expect(pin(itemDoc(), "li", 2, () => firePaste("a\nb", "<p>p</p><pre>c\nd</pre>"))).toBe(
    'list [list-item "aap", list-item "c", list-item "d", list-item "aa"]'
    + ' || caret: list-item "d|"'
    + ' || written: list, list-item<list "aap", list-item<list "c", list-item<list "d", list-item<list "aa"',
  );
});

test("a block its holder cannot keep goes out with its later siblings, so the paste reads in order", () => {
  expect(pin(itemDoc(), "li", 2, () => firePaste("S\nq\np", "<details><summary>S</summary><blockquote>q</blockquote><p>p</p></details>"))).toBe(
    'list [list-item "aaS", list-item "q", list-item "p", list-item "aa"]'
    + ' || caret: list-item "p|"'
    + ' || written: list, list-item<list "aaS", list-item<list "q", list-item<list "p", list-item<list "aa"',
  );
});

test("code lines pasted into a todo item are todos, each with an empty box", () => {
  pin(todoDoc(), "li", 2, () => firePaste("p\nc\nd", "<p>p</p><pre>c\nd</pre>"));
  expect([...root.querySelectorAll("li")].map((li) => (li.querySelector('input[type="checkbox"]') ? "[ ] " : "") + li.textContent))
    .toEqual(["[ ] aap", "[ ] c", "[ ] d", "[ ] aa"]);
});

test("padding inside pasted text blocks is source formatting: trimmed, at the top level and in a list item", () => {
  const padded = (): void => firePaste("one\ntwo\nthree\nfour", "<p>\n  one\n</p><div>\n  two\n</div>\n  three\n  <p>four</p>");
  expect(shapeOf((pin(paraDoc(), "p", 5, padded), handle!.getDoc())))
    .toBe('paragraph "hello", paragraph "one", paragraph "two", paragraph "three", paragraph "four"');
  handle!.destroy();
  expect(shapeOf((pin(itemDoc(), "li", 4, padded), handle!.getDoc())))
    .toBe('list [list-item "aaaaone", list-item "two", list-item "three", list-item "four"]');
});

test("an unknown caret type under a list: the paste lands beside it as text blocks at the top level, never as its type", () => {
  const weird = doc(marker(pid("l", 0), "list"), marker(pid("w", 0), "weird", {}, pid("l", 0)), text(pid("w", 1), "wwww"));
  handle = mount(root, weird);
  caretIn(root.querySelector('[data-block-type="weird"]')!, 2);
  firePaste("X\nY", "<p>X</p><p>Y</p>");
  expect(writtenOf(handle.getDoc())).toBe('list, weird<list "ww", paragraph "X", paragraph "Y", weird<list "ww"');
  // The tail keeps the caret block's own place, in the list, so it still draws before the paste.
  expect([...root.children].map((el) => `${el.tagName} ${el.textContent}`)).toEqual(["UL wwww", "P X", "P Y"]);
});

// KNOWN DIFFERENCE: the base dropped a pasted <hr> in a list item; it is now the text it is at the top level.
test("KNOWN DIFFERENCE: a pasted <hr> into a list item is an item reading \"---\"", () => {
  expect(shapeOf((pin(itemDoc(), "li", 2, () => firePaste("x\ny", "<p>x</p><hr><p>y</p>")), handle!.getDoc())))
    .toBe('list [list-item "aax", list-item "---", list-item "y", list-item "aa"]');
});

// KNOWN DIFFERENCE: the trim takes a leading line break with the padding; before it, an empty block came first.
test("KNOWN DIFFERENCE: a leading <br> in a pasted paragraph is dropped", () => {
  expect(shapeOf((pin(paraDoc(), "p", 5, () => firePaste("\na", "<p><br>a</p>")), handle!.getDoc())))
    .toBe('paragraph "hello", paragraph "a"');
});

test("an empty pasted paragraph between two is kept", () => {
  expect(shapeOf((pin(paraDoc(), "p", 5, () => firePaste("a\n\nb", "<p>a</p><p><br></p><p>b</p>")), handle!.getDoc())))
    .toBe('paragraph "hello", paragraph "a", paragraph, paragraph "b"');
});

test("the ids a paste inserts ascend in document order after fitting", () => {
  pin(itemDoc(), "li", 2, () => firePaste("p\nc\nd", "<p>p</p><pre>c\nd</pre>"));
  const fixture = new Set(["l", "i"]);
  const ids = [...handle!.getDoc().store.runs()].flatMap((r) => r.deleted ? [] : r.kind === "text" ? [r.startId] : r.kind === "marker" ? [r.id] : []);
  const inserted = ids.filter((id) => !fixture.has(id.peer));
  expect(inserted.length).toBeGreaterThan(4);
  const counters = inserted.map((id) => id.counter);
  expect(counters).toEqual([...counters].sort((a, b) => a - b));
});

test("a block paste into an empty block, in each mode", () => {
  const XY = (): void => firePaste("x\ny", "<p>x</p><p>y</p>");
  // Among siblings: the empty item is replaced; nothing joins it.
  expect(pin(doc(marker(pid("l", 0), "list"), marker(pid("i", 0), "list-item", {}, pid("l", 0))), "li", 0, XY))
    .toBe('list [list-item "x", list-item "y"] || caret: list-item "y|" || written: list, list-item<list "x", list-item<list "y"');
  handle!.destroy();
  // Inside: the empty details takes the paste as its children.
  expect(pin(doc(marker(pid("d", 0), "details")), "[data-z-details-summary]", 0, XY))
    .toBe('details [paragraph "x", paragraph "y"] || caret: paragraph "y|" || written: details, paragraph<details "x", paragraph<details "y"');
  handle!.destroy();
  // Beside: the empty paragraph is replaced.
  expect(pin(doc(marker(pid("a", 0), "paragraph")), "p", 0, XY))
    .toBe('paragraph "x", paragraph "y" || caret: paragraph "y|" || written: paragraph "x", paragraph "y"');
});

// A range from offset 2 of the first block's text to offset 2 of the second's.
const across = (d: Doc, from: string, to: string): void => {
  handle = mount(root, d);
  const range = document.createRange();
  range.setStart(document.createTreeWalker(root.querySelector(from)!, NodeFilter.SHOW_TEXT).nextNode()!, 2);
  range.setEnd(document.createTreeWalker(root.querySelector(to)!, NodeFilter.SHOW_TEXT).nextNode()!, 2);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
  firePaste("X\nY", "<p>X</p><p>Y</p>");
};

test("a range paste from a list item into a paragraph: items, the first joining, then the paragraph's rest", () => {
  across(doc(
    marker(pid("l", 0), "list"), marker(pid("i", 0), "list-item", {}, pid("l", 0)), text(pid("i", 1), "aaaa"),
    marker(pid("p", 0), "paragraph"), text(pid("p", 1), "pppp"),
  ), "li", "p");
  expect(shapeOf(handle!.getDoc())).toBe('list [list-item "aaX", list-item "Y"], paragraph "pp"');
});

// The text after a range keeps the LAST block's place: under it when it holds text and the text
// block, else its own type beside it.
test("a range paste from a quote's own text into a paragraph: the quote's paragraphs, then the paragraph's rest", () => {
  across(doc(
    marker(pid("q", 0), "blockquote"), text(pid("q", 1), "quoted"),
    marker(pid("p", 0), "paragraph"), text(pid("p", 1), "pppp"),
  ), "blockquote", "p");
  expect(shapeOf(handle!.getDoc())).toBe('blockquote "qu" [paragraph "X", paragraph "Y"], paragraph "pp"');
});

test("a range paste from a quote's own text into a heading keeps the heading", () => {
  across(doc(
    marker(pid("q", 0), "blockquote"), text(pid("q", 1), "quoted"),
    marker(pid("h", 0), "heading"), text(pid("h", 1), "hhhh"),
  ), "blockquote", "h1");
  expect(shapeOf(handle!.getDoc())).toBe('blockquote "qu" [paragraph "X", paragraph "Y"], heading "hh"');
});

test("a range paste from a quote's own text into a list item keeps the list item", () => {
  across(doc(
    marker(pid("q", 0), "blockquote"), text(pid("q", 1), "quoted"),
    marker(pid("l", 0), "list"), marker(pid("i", 0), "list-item", {}, pid("l", 0)), text(pid("i", 1), "aaaa"),
  ), "blockquote", "li");
  expect(shapeOf(handle!.getDoc())).toBe('blockquote "qu" [paragraph "X", paragraph "Y"], list [list-item "aa"]');
});

test("a range paste from a paragraph into a quote's own text leaves the rest as a text block under that quote", () => {
  across(doc(
    marker(pid("p", 0), "paragraph"), text(pid("p", 1), "pppp"),
    marker(pid("q", 0), "blockquote"), text(pid("q", 1), "quoted"),
    marker(pid("c", 0), "paragraph", {}, pid("q", 0)), text(pid("c", 1), "child"),
  ), "p", "blockquote");
  // The range takes the quote's marker, so the rest and the child both read at the top level; the
  // rest is written under that quote, as the child is, never under a new blockquote.
  expect(shapeOf(handle!.getDoc())).toBe('paragraph "pp", paragraph "X", paragraph "Y", paragraph "oted", paragraph "child"');
  const parents = [...handle!.getDoc().store.runs()].flatMap((r) => r.kind === "marker" && !r.deleted ? [`${r.markerType}<${r.parent ? `${r.parent.peer}:${r.parent.counter}` : "root"}`] : []);
  expect(parents.slice(-2)).toEqual(["paragraph<q:0", "paragraph<q:0"]);
});
