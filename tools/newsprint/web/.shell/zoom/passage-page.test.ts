// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { apply, createAllocator, doc, marker, materialize, pid, text, type Doc } from "@zettel/model";
import { buildComment, buildReplyRich } from "@zettel/marginalia";
import { registerCommentIsland } from "@zettel/island-comment";
import { classFor } from "../../thread-class.ts";
import { mountPassageHeader } from "./passage-header.ts";
import { mountPassagePage } from "./passage-page.ts";

// Without this every thread reads back with `replies: []` -- no throw, and the row assertions
// below would pass while measuring nothing.
registerCommentIsland();

const pages: { destroy(): void }[] = [];
afterEach(() => {
  pages.splice(0).forEach((page) => page.destroy());
  document.body.replaceChildren();
});

const PROSE = "Insulin is a peptide hormone. Treatment requires care.";

// DOC OFFSETS, NOT STRING INDICES -- the paragraph marker occupies offset 0, so `materialize` of
// this doc is " Insulin is a peptide hormone. …". passage.test.ts records the same correction
// against the same brief, which said 11..26 (that anchors " a peptide horm").
const PEPTIDE_HORMONE = { from: 14, to: 29 } as const;

const seeded = () => {
  const nik = createAllocator("nik", 100);
  let current: Doc = doc(marker(pid("seed", 0), "paragraph"), text(pid("seed", 1), PROSE));
  const a = buildComment(current, nik.agent, nik, PEPTIDE_HORMONE.from, PEPTIDE_HORMONE.to);
  current = apply(current, a.txn);
  const b = buildComment(current, nik.agent, nik, PEPTIDE_HORMONE.from, PEPTIDE_HORMONE.to);
  current = apply(current, b.txn);
  current = apply(current, buildReplyRich(current, nik.agent, nik, a.handle,
    [{ text: "What does this mean?", spans: [] }]));
  current = apply(current, buildReplyRich(current, nik.agent, nik, a.handle,
    [{ text: "It is a protein.", spans: [] }]));
  current = apply(current, buildReplyRich(current, "julian", createAllocator("julian", 700), b.handle,
    [{ text: "Is the wording right?", spans: [] }]));
  return { nik, current, a: a.handle, b: b.handle };
};

const setup = () => {
  const { current, a, b } = seeded();
  // The fixture is only worth anything if the offsets really do name the passage -- a wrong pair
  // renders a page about " a peptide horm" and every count assertion below still passes.
  expect(materialize(current).slice(PEPTIDE_HORMONE.from, PEPTIDE_HORMONE.to)).toBe("peptide hormone");
  let live = current;
  const editorHost = document.body.appendChild(document.createElement("div"));
  editorHost.id = "editor";
  const span = editorHost.appendChild(document.createElement("span"));
  span.className = ["zthread", classFor(a).split(" ")[1]!, classFor(b).split(" ")[1]!].join(" ");
  span.append(document.createTextNode("peptide hormone"));
  const headerHost = document.body.appendChild(document.createElement("div"));
  const listHost = document.body.appendChild(document.createElement("div"));
  const header = mountPassageHeader(headerHost);
  const open = vi.fn();
  const page = mountPassagePage({
    host: listHost, editorHost, header, doc: () => live, self: "julian", open,
  });
  pages.push(page);
  return { page, headerHost, listHost, open, a, b, setDoc: (d: Doc) => { live = d; }, get: () => live };
};

test("show paints the passage in the shared header and one row per conversation", () => {
  const { page, headerHost, listHost, a, b } = setup();
  page.show(a);
  expect(headerHost.querySelector(".zoom-convo-passage")!.textContent).toBe("peptide hormone");
  const rows = listHost.querySelectorAll<HTMLButtonElement>(".zoom-passage-row");
  expect(rows).toHaveLength(2);
  expect(rows[0]!.dataset["thread"]).toBe(a);
  expect(rows[1]!.dataset["thread"]).toBe(b);
});

test("a row names the opening author, its first line and the reply count", () => {
  const { page, listHost, a } = setup();
  page.show(a);
  const row = listHost.querySelector<HTMLElement>(".zoom-passage-row")!;
  expect(row.querySelector(".zoom-passage-name")!.textContent).toBe("nik");
  expect(row.querySelector(".zoom-passage-line")!.textContent).toBe("What does this mean?");
  expect(row.querySelector(".zoom-passage-count")!.textContent).toBe("1 reply");
});

// All three cardinalities, in the rendered DOM. The brief's version asserted only the empty one
// under a name that promised pluralisation -- and a `${n} reply` implementation would have passed
// it, which is exactly the shape this project keeps calling a decorative gate.
test("the reply count pluralises, and a conversation with no replies says none", () => {
  const { page, listHost, get, setDoc, a } = setup();
  page.show(a);
  const counts = () => [...listHost.querySelectorAll(".zoom-passage-count")].map((c) => c.textContent);
  expect(counts()).toEqual(["1 reply", ""]);
  const nik = createAllocator("nik", 600);
  setDoc(apply(get(), buildReplyRich(get(), "nik", nik, a, [{ text: "or a hormone", spans: [] }])));
  page.refresh();
  expect(counts()).toEqual(["2 replies", ""]);
});

test("a row is a real button, and clicking it opens that conversation", () => {
  const { page, listHost, open, b } = setup();
  page.show(b);
  const rows = listHost.querySelectorAll<HTMLButtonElement>(".zoom-passage-row");
  expect(rows[1]!.tagName).toBe("BUTTON");
  expect(rows[1]!.type).toBe("button");
  rows[1]!.click();
  expect(open).toHaveBeenCalledWith(b);
});

// THE OWED TREATMENT THE REST OF THE PAGE USES (§5). `julian` opened `b` and nobody answered, so
// `b` does not wait on julian; `a`'s last turn is nik's and julian has not spoken there, so `a`
// does not either. Adding a mention of julian to `a` is what lights it.
test("a row wearing the owed dot is the one unansweredFor names", () => {
  const { page, listHost, get, setDoc, a } = setup();
  page.show(a);
  expect(listHost.querySelectorAll(".zoom-passage-owed")).toHaveLength(0);
  const nik = createAllocator("nik", 400);
  setDoc(apply(get(), buildReplyRich(get(), "nik", nik, a, [{ text: "@julian ping", spans: [] }])));
  page.refresh();
  const rows = listHost.querySelectorAll<HTMLElement>(".zoom-passage-row");
  expect(rows[0]!.querySelector(".zoom-passage-owed")).not.toBeNull();
  expect(rows[1]!.querySelector(".zoom-passage-owed")).toBeNull();
});

test("refresh picks up a conversation opened after the page was shown", () => {
  const { page, listHost, get, setDoc, a } = setup();
  page.show(a);
  expect(listHost.querySelectorAll(".zoom-passage-row")).toHaveLength(2);
  // A third thread on the SAME span only counts once the span carries its token -- the span is the
  // passage (passage.ts's own header), so a thread the DOM does not yet know about is not on it.
  const nik = createAllocator("nik", 800);
  const third = buildComment(get(), "nik", nik, PEPTIDE_HORMONE.from, PEPTIDE_HORMONE.to);
  setDoc(apply(get(), third.txn));
  page.refresh();
  expect(listHost.querySelectorAll(".zoom-passage-row")).toHaveLength(2);
  document.querySelector("#editor span")!.classList.add(classFor(third.handle).split(" ")[1]!);
  page.refresh();
  expect(listHost.querySelectorAll(".zoom-passage-row")).toHaveLength(3);
});

// THE GUARD C1 COST THIS PAGE'S SIBLING A FIX ROUND (conversation/mount.ts's own comment): a
// `refresh()` with nothing shown must do NO work, because it is wired to onCommit and fires for
// the life of the page. Counting the `doc()` closure, not the rendered output -- asserting on the
// host would pass for the wrong reason, since the host is hidden either way whether or not
// `refresh()` re-read the record.
test("hide() then refresh() does no work: doc() is not called", () => {
  const { current, a } = seeded();
  const editorHost = document.body.appendChild(document.createElement("div"));
  const span = editorHost.appendChild(document.createElement("span"));
  span.className = ["zthread", classFor(a).split(" ")[1]!].join(" ");
  let docCalls = 0;
  const listHost = document.body.appendChild(document.createElement("div"));
  const header = mountPassageHeader(document.body.appendChild(document.createElement("div")));
  const page = mountPassagePage({
    host: listHost,
    editorHost,
    header,
    doc: () => { docCalls++; return current; },
    self: "julian",
    open: vi.fn(),
  });
  pages.push(page);

  page.show(a);
  expect(docCalls).toBeGreaterThan(0);

  page.hide();
  docCalls = 0;
  page.refresh();
  expect(docCalls).toBe(0);
});

test("hide() clears the header too, not only the list", () => {
  const { page, headerHost, listHost, a } = setup();
  page.show(a);
  expect(headerHost.hidden).toBe(false);
  page.hide();
  expect(headerHost.hidden).toBe(true);
  expect(listHost.hidden).toBe(true);
});

// `label()` BECAME `trail()` with Level 3: the crumb carries one segment per level now, so the
// page hands back a list rather than a string. Level 1 is one level deep, so the list is one long.
test("trail() names the passage, capped, and is empty when nothing is shown", () => {
  const { page, a } = setup();
  expect(page.trail()).toEqual([]);
  page.show(a);
  expect(page.trail()).toEqual(["peptide hormone"]);
  page.hide();
  expect(page.trail()).toEqual([]);
});

test("a passage whose conversations are all gone renders a line, not an empty page", () => {
  const { page, headerHost, listHost } = setup();
  page.show("999.bm9ib2R5");
  expect(listHost.querySelector(".zoom-passage-gone")!.textContent).toBe("This passage is gone.");
  expect(listHost.querySelectorAll(".zoom-passage-row")).toHaveLength(0);
  // And the header does not stand over it quoting a passage the page just said is gone.
  expect(headerHost.hidden).toBe(true);
  expect(page.trail()).toEqual([]);
});

test("destroy empties the list and the header", () => {
  const { page, headerHost, listHost, a } = setup();
  page.show(a);
  page.destroy();
  expect(listHost.children).toHaveLength(0);
  expect(headerHost.children).toHaveLength(0);
});
