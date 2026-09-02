// @vitest-environment jsdom
//
// THE SHELF SAYS LESS -- spec 2026-09-02, ruling D.
//
// The pane had become three things (an inbox, a table of contents, a file browser) and each
// brought its own furniture: five type voices in a 260px column, a second line on nearly every
// row, six groups at two indents, a six-row band, and 22 unfiled records including four test
// fixtures. The ruling is subtraction. These gates hold each subtraction in place.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";
import { act } from "preact/test-utils";
import { isFixture, type ArrangedGroup, type ShelfDocument } from "./documents.ts";
import { documentsPaneHost, renderDocumentsPane, type DocumentsPaneState } from "./documents-pane.tsx";

const NOW = Date.parse("2026-09-02T12:00:00.000Z");

const shelf: readonly ShelfDocument[] = [
  { name: "margin", path: "/Users/j/docs/margin.zettel", root: "/Users/j", active: "2026-09-02T10:00:00.000Z" },
  { name: "roadmap", path: "/Users/j/docs/roadmap.zettel", root: "/Users/j", active: "2026-08-30T10:00:00.000Z" },
  // A FIXTURE BY PATH, under a name with no "fixtures" in it -- the live shelf's own shape
  // (`homepage-frozen/homepage`, `mixed-record`).
  { name: "mixed-record", path: "/Users/j/tools/cli/test/fixtures/mixed-record.zettel", root: "/Users/j", active: "2026-08-20T10:00:00.000Z" },
  { name: "fixtures/thesis", path: "/Users/j/tools/cli/test/fixtures/thesis.zettel", root: "/Users/j", active: "2026-08-19T10:00:00.000Z" },
  // NOT A FIXTURE: the name says fixtures, the path does not. A real record under docs/.
  { name: "fixtures-in-name", path: "/Users/j/docs/fixtures-in-name.zettel", root: "/Users/j", active: "2026-08-18T10:00:00.000Z" },
];

const GROUPS: ArrangedGroup[] = [
  { title: "Margins", level: 2, note: "A note the pane must not draw.", root: "/Users/j",
    members: [{ name: "margin", outcome: "resolved", record: "margin" }] },
  { title: "Plans", level: 1, note: "", root: "/Users/j",
    members: [{ name: "roadmap", outcome: "resolved", record: "roadmap" }] },
];

const paint = (over: Partial<DocumentsPaneState> = {}): HTMLElement => {
  const left = document.createElement("div"); left.id = "contents"; document.body.append(left);
  const host = documentsPaneHost(left);
  renderDocumentsPane(host, {
    docs: shelf, current: null, loading: false, groups: [], unreadable: [], now: NOW, ...over,
  } as DocumentsPaneState);
  return host;
};

const names = (host: HTMLElement, within = "#documents-results"): string[] =>
  [...host.querySelectorAll<HTMLElement>(`${within} .documents-row`)].map((r) => r.dataset["documentName"]!);

const choose = (host: HTMLElement, view: string): void => {
  act(() => { host.querySelector<HTMLButtonElement>(`.documents-view-option[data-view="${view}"]`)!.click(); });
};

const type = (host: HTMLElement, query: string): void => {
  const input = host.querySelector<HTMLInputElement>(".documents-query")!;
  act(() => {
    input.value = query;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

describe("§2.7 fixtures are kept out of the way", () => {
  test("isFixture is a path rule, never a name rule", () => {
    expect(shelf.filter(isFixture).map((d) => d.name)).toEqual(["mixed-record", "fixtures/thesis"]);
    expect(isFixture(shelf[4]!), "a name containing 'fixtures' with a clean path is a record").toBe(false);
  });

  test("every browse view leaves fixtures out, and the foot says how many", () => {
    const host = paint({ groups: GROUPS });
    // Arrangement (the default here): open Unfiled so the browsable complement is visible.
    act(() => { host.querySelector<HTMLButtonElement>(".documents-unfiled .documents-fold")!.click(); });
    expect(names(host)).toEqual(["margin", "roadmap", "fixtures-in-name"]);
    choose(host, "activity");
    expect(names(host)).toEqual(["margin", "roadmap", "fixtures-in-name"]);
    choose(host, "folder");
    expect(names(host)).toEqual(["margin", "roadmap", "fixtures-in-name"]);
    const foot = host.querySelector(".documents-footnote")?.textContent?.replace(/\s+/g, " ") ?? "";
    expect(foot).toBe("5 documents on this server, 2 fixtures kept out of the way");
  });

  test("Quick Find still reaches a fixture, because hidden must never mean unreachable", () => {
    const host = paint({ find: true });
    type(host, "mixed");
    expect(names(host)).toEqual(["mixed-record"]);
    type(host, "thesis");
    expect(names(host)).toEqual(["fixtures/thesis"]);
  });

  test("the unfiled count is of browsable records, not fixtures", () => {
    const host = paint({ groups: GROUPS });
    expect(host.querySelector(".documents-unfiled-count")?.textContent).toBe("1");
  });

  test("an owed fixture does not put the band up", () => {
    const host = paint({
      states: [{ record: "mixed-record", waiting: true, reason: { rule: "owed", count: 1, counterpart: "x", others: 0 } }],
    });
    expect(host.querySelector(".documents-band")).toBeNull();
  });
});

describe("§2.1 a row is a name", () => {
  test("in Arrangement and Folder a row's text is the name alone; in Activity the age joins it", () => {
    const host = paint({ groups: GROUPS });
    // Name and age are separate spans with no text between them, so they are read as a pair.
    const text = (row: HTMLElement) => [
      row.querySelector(".documents-row-name")?.textContent,
      row.querySelector(".documents-row-age")?.textContent,
    ].filter((part) => part !== undefined).join(" ");
    const arranged = [...host.querySelectorAll<HTMLElement>("#documents-results .documents-row")];
    expect(arranged.map(text)).toEqual(["margin", "roadmap"]);
    expect(arranged.map((row) => row.textContent), "and the row's whole text is the name").toEqual(["margin", "roadmap"]);
    expect(host.querySelectorAll("#documents-results .documents-row-age")).toHaveLength(0);

    choose(host, "folder");
    expect(host.querySelectorAll("#documents-results .documents-row-age")).toHaveLength(0);

    choose(host, "activity");
    const active = [...host.querySelectorAll<HTMLElement>("#documents-results .documents-row")];
    expect(active.map(text)).toEqual(["margin 2h", "roadmap 3d", "fixtures-in-name 15d"]);
  });

  test("a ranked (typed) list shows the age too, since it is one ordering among others", () => {
    const host = paint({ find: true });
    type(host, "ma");
    expect(host.querySelector("#documents-results .documents-row-age")?.textContent).toBe("2h");
  });

  test("the lead lane is on every row so the names stand in one column", () => {
    const host = paint({ groups: GROUPS });
    const rows = [...host.querySelectorAll<HTMLElement>("#documents-results .documents-row")];
    expect(rows.every((row) => row.querySelector(".documents-row-lane") !== null)).toBe(true);
  });
});

describe("§2.4–2.6 notes gone, groups flush, Unfiled folds", () => {
  const css = readFileSync(resolve(process.cwd(), "tools/newsprint/web/newsprint.css"), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "");

  test("no group note is drawn, and the stylesheet has no rule left for one", () => {
    const host = paint({ groups: GROUPS });
    expect(host.querySelector(".documents-arranged-note")).toBeNull();
    expect(host.textContent).not.toContain("A note the pane must not draw.");
    expect(css).not.toMatch(/\.documents-arranged-note/);
  });

  test("groups keep their level for assistive tech, and the stylesheet does not indent by it", () => {
    const host = paint({ groups: GROUPS });
    const sections = [...host.querySelectorAll<HTMLElement>(".documents-arranged")];
    expect(sections.map((s) => s.dataset["level"])).toEqual(["2", "1"]);
    expect(sections.map((s) => s.querySelector(".documents-arranged-title")?.tagName)).toEqual(["H4", "H3"]);
    expect(css, "the indent by level is gone").not.toMatch(/\.documents-arranged\[data-level/);
  });

  test("the state line has no rule left in the stylesheet", () => {
    expect(css).not.toMatch(/\.documents-row-state/);
  });

  test("Unfiled is a fold with its count always showing", () => {
    const host = paint({ groups: GROUPS });
    const fold = host.querySelector<HTMLButtonElement>(".documents-unfiled .documents-fold")!;
    expect(fold.getAttribute("aria-expanded")).toBe("false");
    expect(fold.textContent?.replace(/\s+/g, " ")).toContain("1 unfiled");
    expect(host.querySelectorAll(".documents-unfiled .documents-row")).toHaveLength(0);
    act(() => { fold.click(); });
    expect(fold.getAttribute("aria-expanded")).toBe("true");
    expect(names(host, ".documents-unfiled")).toEqual(["fixtures-in-name"]);
  });
});

describe("§3 opening the pane does not move it", () => {
  // MEASURED ON THE LIVE SHAPE, 2026-09-02: with a band present, opening the shelf scrolled the
  // left pane 87px on mount, because the resting `activeName` (`navigable[0]`, an arbitrary row
  // the server happened to list first) was below the fold and the mount effect scrolled to it.
  // The reader saw the band and the first groups slide under the sticky header. Only a caret the
  // reader has MOVED is worth following.
  test("no scrollIntoView on mount; one after the caret moves", () => {
    const calls: HTMLElement[] = [];
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: HTMLElement): void { calls.push(this); };
    try {
      let host: HTMLElement | undefined;
      act(() => {
        host = paint({
          groups: GROUPS,
          find: true,
          states: [{ record: "margin", waiting: true, reason: { rule: "owed", count: 1, counterpart: "x", others: 0 } }],
        });
      });
      expect(calls.filter((el) => host!.contains(el)), "mount: nothing scrolls").toEqual([]);

      const input = host!.querySelector<HTMLInputElement>(".documents-query")!;
      act(() => {
        input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
      });
      const mine = calls.filter((el) => host!.contains(el));
      expect(mine, "a moved caret scrolls, once").toHaveLength(1);
      expect(host!.querySelector("#documents-results")?.contains(mine[0]!)).toBe(true);
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });
});

describe("§7 navigating from the shelf does not move it", () => {
  // REPORTED 2026-09-02: "the shelf scrolls when I navigate". A click navigates in place; the
  // clicked row becomes `current`, leaves `navigable`, and `activeName` falls back to
  // `navigable[0]` with `pointedName` still set from the hover -- and the effect followed the
  // fallback. A fallback is not a movement.
  test("a pointed row that becomes current does not scroll the pane to the fallback", () => {
    const calls: HTMLElement[] = [];
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: HTMLElement): void { calls.push(this); };
    try {
      const left = document.createElement("div"); left.id = "contents"; document.body.append(left);
      const host = documentsPaneHost(left);
      const state = (over: Partial<DocumentsPaneState>) => ({
        docs: shelf, current: null, loading: false, groups: GROUPS, unreadable: [], now: NOW, ...over,
      } as DocumentsPaneState);
      act(() => { renderDocumentsPane(host, state({})); });
      // The reader points at roadmap (hover), which is what a click begins with.
      act(() => {
        host.querySelector<HTMLElement>('#documents-results .documents-row[data-document-name="roadmap"]')!
          .dispatchEvent(new MouseEvent("mouseenter", { bubbles: false }));
      });
      calls.length = 0;
      // The navigation lands: roadmap is now the current record.
      act(() => { renderDocumentsPane(host, state({ current: "roadmap" })); });
      expect(calls.filter((el) => host.contains(el)), "the fallback caret is not followed").toEqual([]);
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });

  test("no header, no back button, no search row at rest; the field is summoned", () => {
    const rest = paint({ groups: GROUPS });
    expect(rest.querySelector(".documents-header")).toBeNull();
    expect(rest.querySelector(".documents-back")).toBeNull();
    expect(rest.querySelector(".documents-query")).toBeNull();
    const asked = paint({ groups: GROUPS, find: true });
    expect(asked.querySelector(".documents-query")).not.toBeNull();
    const css = readFileSync(resolve(process.cwd(), "tools/newsprint/web/newsprint.css"), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "");
    expect(css).not.toMatch(/\.documents-header|\.documents-back|\.documents-query-chord/);
  });
});

describe("§2.8 two voices", () => {
  const css = readFileSync(resolve(process.cwd(), "tools/newsprint/web/newsprint.css"), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "");
  const ruleFor = (selector: string): string =>
    new RegExp(`${selector.replace(/[.[\]]/g, "\\$&")}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? "";

  test("the view switcher speaks in the address face, like the group labels", () => {
    const option = ruleFor(".documents-view-option");
    const title = ruleFor(".documents-arranged-title");
    expect(option).toMatch(/font-family:\s*var\(--font-address\)/);
    expect(title).toMatch(/font-family:\s*var\(--font-address\)/);
    expect(option).toMatch(/text-transform:\s*uppercase/);
    expect(option).toMatch(/letter-spacing:/);
  });
});
