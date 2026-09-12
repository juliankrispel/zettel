// @vitest-environment jsdom
import { expect, test } from "vitest";
import { documentRows, renderDocuments } from "./documents-view.ts";

const doc = (name: string) => ({ name, path: `/r/${name}.zettel`, root: "/r" });

test("a row per document, titled, with the current one marked", () => {
  const rows = documentRows(
    [doc("margin"), { ...doc("insulin"), title: "Insulin" }],
    [],
    "margin",
  );
  expect(rows).toEqual([
    { name: "insulin", title: "Insulin", owed: false, current: false },
    { name: "margin", title: "margin", owed: false, current: true },
  ]);
});

// One dot, and only when that record owes THIS seat. `fetchShelfState` is already viewer-scoped.
test("a record with waiting state gets exactly one dot; others get none", () => {
  const rows = documentRows(
    [doc("margin"), doc("insulin")],
    [{ record: "margin", waiting: true, reason: { rule: "owed", count: 2 } as never }],
    "insulin",
  );
  expect(rows.find((r) => r.name === "margin")!.owed).toBe(true);
  expect(rows.find((r) => r.name === "insulin")!.owed).toBe(false);
});

test("a record with a reason but not waiting gets no dot", () => {
  const rows = documentRows(
    [doc("margin"), doc("insulin")],
    [
      { record: "margin", waiting: false, reason: { rule: "quiet" } as never },
      { record: "insulin", waiting: true, reason: { rule: "owed", count: 1 } as never },
    ],
    null,
  );
  expect(rows.find((r) => r.name === "margin")!.owed, "reason present but not waiting").toBe(false);
  expect(rows.find((r) => r.name === "insulin")!.owed).toBe(true);
});

test("a state for a record that is not listed is ignored, not rendered", () => {
  const rows = documentRows([doc("margin")], [{ record: "ghost", waiting: true, reason: { rule: "owed", count: 1 } as never }], "margin");
  expect(rows).toHaveLength(1);
  expect(rows[0]!.owed).toBe(false);
});

test("the view renders one row each, one dot, and opens by name", () => {
  const host = document.createElement("div");
  const opened: string[] = [];
  renderDocuments(host, [
    { name: "margin", title: "margin", owed: true, current: false },
    { name: "insulin", title: "Insulin", owed: false, current: true },
  ], (n) => opened.push(n));

  const rows = [...host.querySelectorAll<HTMLElement>(".zoom-doc-row")];
  expect(rows.map((r) => r.textContent)).toEqual(["margin", "Insulin"]);
  expect(host.querySelectorAll(".zoom-doc-dot")).toHaveLength(1);
  expect(rows[1]!.getAttribute("aria-current")).toBe("page");
  expect(rows[0]!.getAttribute("aria-current")).toBeNull();

  rows[0]!.click();
  expect(opened).toEqual(["margin"]);
});

// §9 of the zoom-shell spec retires the shelf state sentences. `shelf-state.ts` is reused for
// its COUNTS; `stateSentence` is never called, and this asserts the wording cannot reappear.
test("no state sentence is rendered", () => {
  const host = document.createElement("div");
  renderDocuments(host, [{ name: "margin", title: "margin", owed: true, current: false }], () => {});
  expect(host.textContent).not.toMatch(/waiting on you|threads?|across|document[s]? need/i);
});

test("the dot is the only thing that says owed — no counts", () => {
  const host = document.createElement("div");
  renderDocuments(host, [{ name: "margin", title: "margin", owed: true, current: false }], () => {});
  expect(host.textContent).toBe("margin");
});

test("only the current record contains an outline; moving it preserves record dots and heading actions", () => {
  const host = document.createElement("div");
  const headings: string[] = [];
  const records: string[] = [];
  const outline = {
    entries: [{ key: "heading", level: 1 as const, title: "Heading", threads: 0, waiting: false }],
    onOpen: (key: string) => headings.push(key),
  };
  for (const current of ["margin", "insulin"]) {
    const rows = documentRows([doc("margin"), doc("insulin")], [{ record: "margin", waiting: true, reason: { rule: "owed", count: 1, counterpart: "nik", others: 0 } }], current);
    renderDocuments(host, rows, (name) => records.push(name), outline);
    const entries = [...host.querySelectorAll(".zoom-doc-entry")];
    expect(entries).toHaveLength(2);
    // The row sits in its own line inside the entry, so the outline is the ENTRY's child rather
    // than the row's sibling — a record's headings belong under the record, not beside its title.
    const expanded = host.querySelector('.zoom-doc-row[aria-current="page"]')!.closest(".zoom-doc-entry")!;
    expect(expanded.querySelector("nav")?.getAttribute("aria-label")).toBe(`Outline for ${current}`);
    expect(expanded.querySelectorAll(".zoom-outline-row")).toHaveLength(1);
    expect(entries.filter((entry) => entry !== expanded).every((entry) => !entry.querySelector(".zoom-outline-row"))).toBe(true);
    expect(host.querySelectorAll(".zoom-doc-dot")).toHaveLength(1);
    expanded.querySelector<HTMLButtonElement>(".zoom-outline-row")!.click();
  }
  expect(headings).toEqual(["heading", "heading"]);
  expect(records).toEqual([]);
});


test("polish: newest activity first, ties and missing times by name", () => {
  const docs = [
    { ...doc("z-old"), active: "2026-09-01T00:00:00Z" },
    doc("z-missing"), { ...doc("b-new"), active: "2026-09-11T00:00:00Z" },
    { ...doc("a-new"), active: "2026-09-11T00:00:00Z" }, doc("a-missing"),
  ];
  expect(documentRows(docs, [], null).map(r => r.name)).toEqual(["a-new", "b-new", "z-old", "a-missing", "z-missing"]);
  expect(docs[0]!.name).toBe("z-old");
});

test("polish: titles have a full tooltip and a separate ellipsis target", () => {
  const host = document.createElement("div");
  renderDocuments(host, documentRows([{ ...doc("r"), title: "A very long record title" }], [], null), () => {});
  const title = host.querySelector<HTMLElement>(".zoom-doc-title")!;
  expect(title).not.toBeNull();
  expect(title.title).toBe("A very long record title");
  expect(title.textContent).toBe(title.title);
});

test("polish: duplicate titles retain both doors and disambiguate later rows by record name", () => {
  const host = document.createElement("div"), opened: string[] = [];
  renderDocuments(host, documentRows([{ ...doc("a/demo"), title: "E2EE demo" }, { ...doc("b/demo"), title: "E2EE demo" }], [], null), n => opened.push(n));
  const rows = [...host.querySelectorAll<HTMLButtonElement>(".zoom-doc-row")];
  expect(rows).toHaveLength(2);
  expect(rows[0]!.querySelector(".zoom-doc-source")).toBeNull();
  expect(rows[1]!.querySelector(".zoom-doc-source")?.textContent).toBe("b/demo");
  rows.forEach(r => r.click());
  expect(opened).toEqual(["a/demo", "b/demo"]);
});

// ARCHIVING IN THE PANE (board "Archived, in the sidebar"). The claim itself is the record's
// business; these are the three things the pane owes a reader: a way to put one away, a terminus
// that holds them, and the same gesture in reverse.
const archiveView = (over: Partial<Parameters<typeof renderDocuments>[4] & object> = {}) => ({
  rows: [{ name: "relay", title: "Relay design" }],
  open: false,
  onToggle: () => {},
  onArchive: () => {},
  ...over,
});

test("a live row offers archive, and the word never sits inside the row's own button", () => {
  const host = document.createElement("div");
  const asked: [string, boolean][] = [];
  renderDocuments(host, [{ name: "insulin", title: "Insulin", owed: false, current: false }],
    () => {}, undefined, archiveView({ onArchive: (name, next) => asked.push([name, next]) }));
  const act = host.querySelector<HTMLButtonElement>(".zoom-doc-entry .zoom-doc-act")!;
  expect(act.textContent).toBe("archive");
  expect(act.getAttribute("aria-label")).toBe("Archive Insulin");
  // Interactive inside interactive reads to nobody the way it looks: the act is the row's sibling.
  expect(host.querySelector(".zoom-doc-row .zoom-doc-act")).toBeNull();
  act.click();
  expect(asked).toEqual([["insulin", true]]);
});

test("the terminus is the last row, closed, counted, and absent when nothing is put away", () => {
  const host = document.createElement("div");
  renderDocuments(host, [{ name: "insulin", title: "Insulin", owed: false, current: false }],
    () => {}, undefined, archiveView());
  const disclosure = host.querySelector<HTMLElement>(".zoom-doc-archived")!;
  expect(disclosure).not.toBeNull();
  expect(host.lastElementChild).toBe(disclosure);
  expect(disclosure.getAttribute("aria-expanded")).toBe("false");
  expect(host.querySelector(".zoom-doc-archived-count")?.textContent).toBe("1");
  expect(host.querySelectorAll(".zoom-doc-entry-archived")).toHaveLength(0);

  const empty = document.createElement("div");
  renderDocuments(empty, [{ name: "insulin", title: "Insulin", owed: false, current: false }],
    () => {}, undefined, archiveView({ rows: [] }));
  expect(empty.querySelector(".zoom-doc-archived")).toBeNull();
});

test("open, it lists them in place and offers the same gesture in reverse", () => {
  const host = document.createElement("div");
  const opened: string[] = [];
  const asked: [string, boolean][] = [];
  renderDocuments(host, [{ name: "insulin", title: "Insulin", owed: false, current: false }],
    (name) => opened.push(name), undefined,
    archiveView({ open: true, onArchive: (name, next) => asked.push([name, next]) }));
  expect(host.querySelector(".zoom-doc-archived")?.getAttribute("aria-expanded")).toBe("true");
  const row = host.querySelector<HTMLElement>(".zoom-doc-entry-archived")!;
  expect(row.querySelector(".zoom-doc-title")?.textContent).toBe("Relay design");
  const act = row.querySelector<HTMLButtonElement>(".zoom-doc-act")!;
  expect(act.textContent).toBe("restore");
  act.click();
  expect(asked).toEqual([["relay", false]]);
  // An archived record opens in the centre like any other record, because that is what it is.
  row.querySelector<HTMLButtonElement>(".zoom-doc-row")!.click();
  expect(opened).toEqual(["relay"]);
});

test("the pane offers one act at the top, and only when it has somewhere to send it", () => {
  const host = document.createElement("div");
  let asked = 0;
  renderDocuments(host, [{ name: "insulin", title: "Insulin", owed: false, current: false }],
    () => {}, undefined, undefined, async () => { asked += 1; return null; });
  const opener = host.querySelector<HTMLButtonElement>(".zoom-doc-new")!;
  expect(host.firstElementChild).toBe(opener);
  expect(opener.textContent).toBe("+ New record");
  opener.click();
  expect(asked).toBe(0);
  expect(host.firstElementChild?.tagName).toBe("FORM");
  host.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
  expect(asked).toBe(1);

  const without = document.createElement("div");
  renderDocuments(without, [{ name: "insulin", title: "Insulin", owed: false, current: false }], () => {});
  expect(without.querySelector(".zoom-doc-new")).toBeNull();
});

test("the name field keeps a draft through repaint, reports refusal, and Escape restores the button", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const asked: string[] = [];
  const create = async (name: string) => { asked.push(name); return "Already on this shelf."; };
  try {
    renderDocuments(host, [], () => {}, undefined, undefined, create);
    host.querySelector<HTMLButtonElement>(".zoom-doc-new")!.click();
    const input = host.querySelector<HTMLInputElement>(".zoom-doc-name")!;
    expect(document.activeElement).toBe(input);
    input.value = "Notes";
    input.setSelectionRange(2, 2);
    renderDocuments(host, [], () => {}, undefined, undefined, create);
    expect(host.querySelector("input")).toBe(input);
    expect(document.activeElement).toBe(input);
    expect(input.selectionStart).toBe(2);
    const composing = new KeyboardEvent("keydown", { key: "Enter", isComposing: true, cancelable: true });
    input.dispatchEvent(composing);
    expect(composing.defaultPrevented).toBe(true);
    expect(asked).toEqual([]);
    const form = host.querySelector("form")!;
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    await Promise.resolve();
    expect(asked).toEqual(["Notes"]);
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Already on this shelf.");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    input.dispatchEvent(escape);
    expect(escape.defaultPrevented).toBe(true);
    expect(host.querySelector("input")).toBeNull();
    expect(document.activeElement).toBe(host.querySelector(".zoom-doc-new"));
    expect(asked).toEqual(["Notes"]);
  } finally { host.remove(); }
});
