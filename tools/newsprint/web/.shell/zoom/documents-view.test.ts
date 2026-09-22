// @vitest-environment jsdom
import { expect, test } from "vitest";
import { documentRows, renderDocuments } from "./documents-view.ts";

const doc = (name: string) => ({ name, path: `/r/${name}.zettel`, root: "/r" });

test("both copies stay visible with collapsed copy links, even when their titles differ", () => {
  const host = document.createElement("div");
  const opened: string[] = [];
  renderDocuments(host, documentRows([
    { ...doc("Board"), title: "Current board", copies: ["board-backup"] },
    { ...doc("board-backup"), title: "Older board", copies: ["Board"] },
  ], [], "Board"), (name) => opened.push(name));
  expect(host.querySelectorAll(".zoom-doc-row")).toHaveLength(2);
  expect([...host.querySelectorAll(".zoom-doc-copy")].map((node) => node.textContent)).toEqual([
    "Local copiesboard-backup",
    "Local copiesBoard",
  ]);
  expect(host.querySelector("details")!.open).toBe(false);
  host.querySelector<HTMLButtonElement>(".zoom-doc-copy button")!.click();
  expect(opened).toEqual(["board-backup"]);
});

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
  ...over,
});

// A ROW IS A RECORD, NOT A CONTROL PANEL. The act used to be revealed here on hover and cost
// every row the width of the word "archive" -- the open record's title was truncated to make room
// for it. It lives in the record's own menu now (`record-menu.ts`); what this gates is that the
// list went back to being a list.
test("no row carries an act, live or archived", () => {
  const host = document.createElement("div");
  renderDocuments(host, [{ name: "insulin", title: "Insulin", owed: false, current: false }],
    () => {}, undefined, archiveView({ open: true }));
  expect(host.querySelectorAll(".zoom-doc-act")).toHaveLength(0);
  // And the title is free to use the whole row it sits in.
  expect(host.querySelector(".zoom-doc-head")?.children).toHaveLength(1);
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

test("open, it lists what was put away, and each one opens like any other record", () => {
  const host = document.createElement("div");
  const opened: string[] = [];
  renderDocuments(host, [{ name: "insulin", title: "Insulin", owed: false, current: false }],
    (name) => opened.push(name), undefined, archiveView({ open: true }));
  expect(host.querySelector(".zoom-doc-archived")?.getAttribute("aria-expanded")).toBe("true");
  const row = host.querySelector<HTMLElement>(".zoom-doc-entry-archived")!;
  expect(row.querySelector(".zoom-doc-title")?.textContent).toBe("Relay design");
  // THIS GROUP IS FOR FINDING, NOT FOR ACTING. Taking a record back is the record menu's act, in
  // the bar above the record itself -- one answer rather than two.
  expect(row.querySelector(".zoom-doc-act")).toBeNull();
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

// ---- change awareness (slice 1, task 4) -------------------------------------------------------
// The marks are a PROJECTION of the attention ledger (record-marks.ts); these tests give the
// projection's answer directly and check only what a row draws for it.

const seenState = (opened: readonly string[], read: readonly (readonly [string, readonly string[]])[] = []) => ({
  opened: new Set(opened),
  read: new Map(read.map(([record, files]) => [record, new Set(files)])),
});

const changedBy = (seat: string, file = `${seat}.4-9.json`) => ({
  edits: [{ file, seat }],
  truncated: false,
  retitledBy: null,
  createdBy: "julian",
});

const EIGHT_MINUTES = new Date(Date.UTC(2026, 8, 21, 11, 52)).toISOString();
const NOW = Date.UTC(2026, 8, 21, 12, 0);

test("a record this device never opened shows a ring named New, and no disc", () => {
  const host = document.createElement("div");
  const rows = documentRows(
    [{ ...doc("release-notes"), active: EIGHT_MINUTES }],
    [{ record: "release-notes", waiting: false, reason: { rule: "silent" }, activity: changedBy("alex") }],
    null,
    { seen: seenState([]), reader: "julian", now: NOW },
  );
  renderDocuments(host, rows, () => {});

  expect(host.querySelector(".zoom-doc-mark")!.getAttribute("aria-label")).toBe("New");
  expect(host.querySelector(".zoom-doc-changer")).toBeNull();
});

test("a changed record shows the changer's disc and how long ago, and no ink mark", () => {
  const host = document.createElement("div");
  const rows = documentRows(
    [{ ...doc("release-notes"), active: EIGHT_MINUTES }],
    [{ record: "release-notes", waiting: false, reason: { rule: "silent" }, activity: changedBy("alex") }],
    null,
    { seen: seenState(["release-notes"], [["release-notes", []]]), reader: "julian", now: NOW },
  );
  renderDocuments(host, rows, () => {});

  expect(host.querySelector(".zoom-doc-changer")!.textContent).toBe("A");
  expect(host.querySelector(".zoom-doc-when")!.textContent).toBe("8m");
  expect(host.querySelector(".zoom-doc-mark")).toBeNull();
});

test("the row says who changed it and when, for a reader who cannot see the disc", () => {
  const host = document.createElement("div");
  const rows = documentRows(
    [{ ...doc("release-notes"), active: EIGHT_MINUTES }],
    [{
      record: "release-notes", waiting: false, reason: { rule: "silent" },
      activity: {
        edits: [{ file: "nik.2.json", seat: "nik" }, { file: "alex.4-9.json", seat: "alex" }],
        truncated: false, retitledBy: null, createdBy: "julian",
      },
    }],
    null,
    { seen: seenState(["release-notes"], [["release-notes", []]]), reader: "julian", now: NOW },
  );
  renderDocuments(host, rows, () => {});

  const row = host.querySelector(".zoom-doc-row")!;
  const said = host.querySelector(`#${row.getAttribute("aria-describedby")}`)!;
  expect(said.textContent).toBe("alex and 1 other changed this · 8m ago");
});

test("waiting on you keeps its own column beside a changed record", () => {
  const host = document.createElement("div");
  const rows = documentRows(
    [{ ...doc("release-notes"), active: EIGHT_MINUTES }],
    [{ record: "release-notes", waiting: true, reason: { rule: "owed", count: 1 } as never, activity: changedBy("alex") }],
    null,
    { seen: seenState(["release-notes"], [["release-notes", []]]), reader: "julian", now: NOW },
  );
  renderDocuments(host, rows, () => {});

  expect(host.querySelector(".zoom-doc-dot")!.getAttribute("aria-label")).toBe("waiting on you");
  expect(host.querySelector(".zoom-doc-changer")).not.toBeNull();
});

test("a ledger that cannot be read draws no marks at all", () => {
  const host = document.createElement("div");
  const rows = documentRows(
    [{ ...doc("release-notes"), active: EIGHT_MINUTES }],
    [{ record: "release-notes", waiting: false, reason: { rule: "silent" }, activity: changedBy("alex") }],
    null,
    { seen: null, reader: "julian", now: NOW },
  );
  renderDocuments(host, rows, () => {});

  expect(host.querySelector(".zoom-doc-mark")).toBeNull();
  expect(host.querySelector(".zoom-doc-changer")).toBeNull();
  expect(host.querySelector(".zoom-doc-when")).toBeNull();
});

test("without a projection the shelf draws exactly what it drew before", () => {
  const host = document.createElement("div");
  renderDocuments(host, documentRows([doc("margin")], [], "margin"), () => {});

  expect(host.querySelector(".zoom-doc-mark")).toBeNull();
  expect(host.querySelector(".zoom-doc-when")).toBeNull();
  expect(host.querySelectorAll(".zoom-doc-row")).toHaveLength(1);
});

// ---- sections (slice 1, task 5) ---------------------------------------------------------------

const section = (name: string, records: readonly string[]) => ({ name, records });

test("records sit under their section's label, and the ungrouped ones below a rule", () => {
  const host = document.createElement("div");
  const rows = documentRows([doc("staff-identity"), doc("scratchpad")], [], null);
  renderDocuments(host, rows, () => {}, undefined, undefined, undefined, {
    sections: [section("Rafyo", ["staff-identity"])],
    ungrouped: ["scratchpad"],
    collapsed: new Set<string>(),
    onCollapse: () => {},
  });

  const labels = [...host.querySelectorAll(".zoom-doc-section-label")].map((node) => node.textContent);
  expect(labels).toEqual(["Rafyo"]);
  expect(host.querySelector(".zoom-doc-section")!.textContent).toContain("staff-identity");
  expect(host.querySelector(".zoom-doc-ungrouped")!.textContent).toContain("scratchpad");
});

test("a collapsed section hides its rows, shows its count, and keeps their marks", () => {
  const host = document.createElement("div");
  const rows = documentRows(
    [{ ...doc("staff-identity"), active: EIGHT_MINUTES }, doc("staff-messaging")],
    [{ record: "staff-identity", waiting: true, reason: { rule: "owed", count: 1 } as never, activity: changedBy("alex") }],
    null,
    { seen: seenState(["staff-identity"], [["staff-identity", []]]), reader: "julian", now: NOW },
  );
  renderDocuments(host, rows, () => {}, undefined, undefined, undefined, {
    sections: [section("Rafyo", ["staff-identity", "staff-messaging"])],
    ungrouped: [],
    collapsed: new Set(["Rafyo"]),
    onCollapse: () => {},
  });

  expect(host.querySelectorAll(".zoom-doc-row")).toHaveLength(0);
  expect(host.querySelector(".zoom-doc-section-count")!.textContent).toBe("2");
  expect(host.querySelector(".zoom-doc-section-head .zoom-doc-mark")!.getAttribute("aria-label")).toBe("Changed");
  expect(host.querySelector(".zoom-doc-section-head .zoom-doc-dot")!.getAttribute("aria-label")).toBe("waiting on you");
});

test("the caret says whether its section is open, and asks for the change", () => {
  const host = document.createElement("div");
  const asked: (readonly [string, boolean])[] = [];
  renderDocuments(host, documentRows([doc("staff-identity")], [], null), () => {}, undefined, undefined, undefined, {
    sections: [section("Rafyo", ["staff-identity"])],
    ungrouped: [],
    collapsed: new Set<string>(),
    onCollapse: (name, value) => asked.push([name, value]),
  });

  const caret = host.querySelector<HTMLButtonElement>(".zoom-doc-caret")!;
  expect(caret.getAttribute("aria-expanded")).toBe("true");
  caret.click();
  expect(asked).toEqual([["Rafyo", true]]);
});

test("without sections the shelf is one flat list, exactly as before", () => {
  const host = document.createElement("div");
  renderDocuments(host, documentRows([doc("a"), doc("b")], [], null), () => {});

  expect(host.querySelectorAll(".zoom-doc-section-label")).toHaveLength(0);
  expect(host.querySelectorAll(".zoom-doc-row")).toHaveLength(2);
});

// ---- row acts for a changed record (slice 2) --------------------------------------------------

test("a changed row offers Show changes and Dismiss; a quiet one offers neither", () => {
  const host = document.createElement("div");
  const asked: string[] = [];
  const rows = documentRows(
    [{ ...doc("release-notes"), active: EIGHT_MINUTES }, doc("nik-demo")],
    [{ record: "release-notes", waiting: false, reason: { rule: "silent" }, activity: changedBy("alex") }],
    null,
    { seen: seenState(["release-notes", "nik-demo"], [["release-notes", []]]), reader: "julian", now: NOW },
  );
  renderDocuments(host, rows, () => {}, undefined, undefined, undefined, undefined, {
    onShowChanges: (name) => asked.push(`show:${name}`),
    onDismiss: (name) => asked.push(`dismiss:${name}`),
  });

  const changed = host.querySelector(".zoom-doc-entry:has(.zoom-doc-changer)")!;
  changed.querySelector<HTMLButtonElement>(".zoom-doc-show-changes")!.click();
  changed.querySelector<HTMLButtonElement>(".zoom-doc-dismiss")!.click();
  expect(asked).toEqual(["show:release-notes", "dismiss:release-notes"]);
  expect(host.querySelectorAll(".zoom-doc-show-changes")).toHaveLength(1);
});

test("a new record offers Dismiss but nothing to step through", () => {
  const host = document.createElement("div");
  const rows = documentRows(
    [{ ...doc("release-notes"), active: EIGHT_MINUTES }],
    [{ record: "release-notes", waiting: false, reason: { rule: "silent" }, activity: changedBy("alex") }],
    null,
    { seen: seenState([]), reader: "julian", now: NOW },
  );
  renderDocuments(host, rows, () => {}, undefined, undefined, undefined, undefined,
    { onShowChanges: () => {}, onDismiss: () => {} });

  expect(host.querySelector(".zoom-doc-show-changes")).toBeNull();
  expect(host.querySelector(".zoom-doc-dismiss")).not.toBeNull();
});

test("the acts are named for a screen reader, not left as bare words on a row", () => {
  const host = document.createElement("div");
  const rows = documentRows(
    [{ ...doc("release-notes"), active: EIGHT_MINUTES, title: "Release notes" }],
    [{ record: "release-notes", waiting: false, reason: { rule: "silent" }, activity: changedBy("alex") }],
    null,
    { seen: seenState(["release-notes"], [["release-notes", []]]), reader: "julian", now: NOW },
  );
  renderDocuments(host, rows, () => {}, undefined, undefined, undefined, undefined,
    { onShowChanges: () => {}, onDismiss: () => {} });

  expect(host.querySelector(".zoom-doc-show-changes")!.getAttribute("aria-label"))
    .toBe("Show changes in Release notes");
  expect(host.querySelector(".zoom-doc-dismiss")!.getAttribute("aria-label"))
    .toBe("Dismiss changes in Release notes");
});
