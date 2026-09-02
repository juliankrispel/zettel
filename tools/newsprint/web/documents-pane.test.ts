// @vitest-environment jsdom
//
// THE LEFT PANE'S DOCUMENT LIST, AS A VIEW.
//
// One property dominates this file and it is not a visual one: EVERY ROW A READER CAN FOLLOW IS
// AN ANCHOR WITH A REAL `href`. The masthead's `#shelf-link` carries the argument in full -- a
// navigation affordance that stops working when the bundle fails is the one you needed most --
// and it applies here in the weaker but still decisive form: this list is DRAWN by the bundle, so
// it cannot survive the bundle's absence, but a row built as a `<button onClick={navigate}>`
// throws away middle-click, cmd-click, "open in new tab", the status-bar preview, and the browser
// history, none of which any test would notice missing. So the gates below assert the ELEMENT,
// not the behaviour of a click handler.
//
// The second property is cardinality. Preact reconciles in place, so a doubled render leaves a
// pane that LOOKS right to `querySelector` and is wrong to a reader; every gate that could pass
// on a doubled tree counts instead of asking.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";
import { act } from "preact/test-utils";
import type { ArrangedGroup, ShelfDocument } from "./documents.ts";
import {
  clearDocumentsPane,
  DOCUMENTS_HOST_ID,
  documentsPaneHost,
  focusDocumentsQuery,
  renderDocumentsPane,
  type DocumentsPaneState,
} from "./documents-pane.tsx";

const shelf: readonly ShelfDocument[] = [
  { name: "margin", path: "/Users/j/notes/margin.zettel", root: "/Users/j/notes" },
  { name: "roadmap", path: "/Users/j/projects/roadmap.zettel", root: "/Users/j/projects" },
  { name: "notes/margin", path: "/Users/j/notes/archive/margin.zettel", root: "/Users/j/notes" },
];

const ARRANGED: ArrangedGroup[] = [{
  title: "Margins", level: 1, note: "Why these belong together.", root: "/Users/j/notes",
  members: [
    { name: "margin", outcome: "resolved", record: "margin" },
    { name: "twin", outcome: "ambiguous", candidates: ["a/twin", "b/twin"] },
    { name: "nowhere", outcome: "dangling" },
  ],
}];

// THE ORDERING FIXTURE. Link order and activity order DISAGREE here, deliberately and at every
// depth: `alpha-one` is the oldest record and is linked first, `beta-one` is the newest and is
// linked last, under a level-2 group. Activity would render exactly the reverse, and would pull
// the level-2 group's member to the top of the whole arrangement. Any fixture where the two
// orders happen to agree cannot fail, whatever it asserts.
const ORDER_SHELF: readonly ShelfDocument[] = [
  { name: "alpha-one", path: "/Users/j/notes/a1.zettel", root: "/Users/j/notes", active: "2026-08-01T09:00:00.000Z" },
  { name: "alpha-two", path: "/Users/j/notes/a2.zettel", root: "/Users/j/notes", active: "2026-08-20T09:00:00.000Z" },
  { name: "beta-one", path: "/Users/j/notes/b1.zettel", root: "/Users/j/notes", active: "2026-08-30T09:00:00.000Z" },
];

const ORDERED: ArrangedGroup[] = [
  {
    title: "Alpha", level: 1, note: "", root: "/Users/j/notes",
    members: [
      { name: "alpha-one", outcome: "resolved", record: "alpha-one" },
      { name: "alpha-two", outcome: "resolved", record: "alpha-two" },
    ],
  },
  {
    title: "Beta", level: 2, note: "", root: "/Users/j/notes",
    members: [{ name: "beta-one", outcome: "resolved", record: "beta-one" }],
  },
];

// ONE RECORD, TWO GROUPS -- the property that decides this whole design. `margin` is linked from
// both, so it draws twice; `roadmap` from one; `notes/margin` from neither, so it is unfiled.
const TWICE: ArrangedGroup[] = [
  {
    title: "Reading", level: 1, note: "", root: "/Users/j/notes",
    members: [{ name: "margin", outcome: "resolved", record: "margin" }],
  },
  {
    title: "Writing", level: 1, note: "", root: "/Users/j/notes",
    members: [
      { name: "margin", outcome: "resolved", record: "margin" },
      { name: "roadmap", outcome: "resolved", record: "roadmap" },
    ],
  },
];

// A level-1 group with a level-2 child, the shape ruling R9 exists for: the document is already a
// tree, and the pane must announce the child as CONTAINED, not merely draw it further right.
const NESTED: ArrangedGroup[] = [
  {
    title: "Panel work", level: 1, note: "", root: "/Users/j/notes",
    members: [{ name: "margin", outcome: "resolved", record: "margin" }],
  },
  {
    title: "Threads", level: 2, note: "", root: "/Users/j/notes",
    members: [{ name: "roadmap", outcome: "resolved", record: "roadmap" }],
  },
];

/** The option whose `aria-checked` says it is the one showing. */
const checkedView = (host: HTMLElement): string | undefined =>
  host.querySelector<HTMLElement>('.documents-view-option[aria-checked="true"]')?.dataset["view"];

const stateOf = (over: Partial<DocumentsPaneState> = {}): DocumentsPaneState => ({
  docs: over.docs ?? shelf,
  current: over.current ?? null,
  loading: over.loading ?? false,
  groups: over.groups ?? [],
  unreadable: over.unreadable ?? [],
  ...(over.search === undefined ? {} : { search: over.search }),
  ...(over.onBack === undefined ? {} : { onBack: over.onBack }),
  ...(over.error === undefined ? {} : { error: over.error }),
  ...(over.arrangementError === undefined ? {} : { arrangementError: over.arrangementError }),
  ...(over.states === undefined ? {} : { states: over.states }),
  ...(over.stateError === undefined ? {} : { stateError: over.stateError }),
  ...(over.now === undefined ? {} : { now: over.now }),
  ...(over.onNavigate === undefined ? {} : { onNavigate: over.onNavigate }),
  ...(over.find === undefined ? {} : { find: over.find }),
});

/** A left pane with something already in it, because that is what the real one has. */
const leftPane = (): HTMLElement => {
  const left = document.createElement("div");
  left.id = "contents";
  const outline = document.createElement("nav");
  outline.id = "contents-outline";
  outline.textContent = "the outline that was already here";
  left.append(outline);
  document.body.append(left);
  return left;
};

const paint = (over: Partial<DocumentsPaneState> = {}): { left: HTMLElement; host: HTMLElement } => {
  const left = leftPane();
  const host = documentsPaneHost(left);
  renderDocumentsPane(host, stateOf(over));
  return { left, host };
};

const rows = (host: HTMLElement) => [...host.querySelectorAll<HTMLElement>(".documents-row")];

describe("the host", () => {
  test("is made once, reused, and never eats the pane's existing children", () => {
    // WHY THIS HELPER EXISTS AT ALL, same as `pane-chrome.tsx`'s `chromeHost`:
    // `render(vnode, parent)` claims a container's EXISTING children as excess DOM the first time
    // it renders into it. Rendering straight into `#contents` would delete the contents outline
    // on first paint -- and it would do it silently, because the pane still looks populated.
    const left = leftPane();
    const host = documentsPaneHost(left);
    expect(host.id).toBe(DOCUMENTS_HOST_ID);
    expect(documentsPaneHost(left), "the second call returns the same host").toBe(host);
    expect(left.querySelectorAll(`#${DOCUMENTS_HOST_ID}`)).toHaveLength(1);

    renderDocumentsPane(host, stateOf());
    expect(left.querySelector("#contents-outline"), "the outline survives the render").not.toBeNull();
    expect(left.children, "the pane holds the outline and the host, and nothing else").toHaveLength(2);
  });

  test("clearing unmounts the list rather than leaving a stale roster", () => {
    const { left, host } = paint();
    expect(rows(host)).toHaveLength(3);
    clearDocumentsPane(left);
    expect(host.querySelector(".documents-pane"), "the tree is gone, not hidden").toBeNull();
    expect(rows(host)).toHaveLength(0);
    expect(left.querySelector("#contents-outline"), "clearing is not a demolition").not.toBeNull();
  });
});

describe("the rows", () => {
  // BY ACTIVITY IS THE DEFAULT NOW, and folders are the alternative rather than the other way
  // round: a shelf grouped by configured root answers "where does this live", which a reader
  // already knows, while the order they came for is "what has moved". The folder view is one
  // click away and is not deleted -- provenance is what tells two records with a short name
  // apart -- so this gate still owns it, and reaches it the way a reader does.
  const groupByFolder = (host: HTMLElement): void => {
    act(() => { host.querySelector<HTMLButtonElement>('[data-view="folder"]')!.click(); });
  };

  test("documents can be grouped under the configured roots that own them", () => {
    const { host } = paint();
    expect(host.querySelectorAll(".documents-group"), "activity order is flat").toHaveLength(0);

    groupByFolder(host);
    const groups = [...host.querySelectorAll<HTMLElement>(".documents-group")];
    expect(groups).toHaveLength(2);
    expect(groups.map((group) => group.querySelector(".documents-root")?.textContent)).toEqual([
      "/Users/j/notes",
      "/Users/j/projects",
    ]);
    expect(groups.map((group) => [...group.querySelectorAll(".documents-row")].map((row) => row.textContent)))
      .toEqual([["margin", "notes/margin"], ["roadmap"]]);
  });

  // ---- what has moved, and how long ago ------------------------------------------------------
  //
  // The shelf listed names in the order the server happened to return them. A reader opening it
  // is asking "what has moved", and a name alone cannot answer -- so the list was a directory
  // when it wanted to be a feed.
  test("the shelf leads with whatever moved most recently", () => {
    const { host } = paint({ docs: [
      { name: "old", path: "/tmp/old.zettel", root: "/tmp", active: "2026-08-02T09:00:00.000Z" },
      { name: "fresh", path: "/tmp/fresh.zettel", root: "/tmp", active: "2026-08-30T09:00:00.000Z" },
      { name: "middling", path: "/tmp/mid.zettel", root: "/tmp", active: "2026-08-28T09:00:00.000Z" },
    ] });
    expect(rows(host).map((row) => row.querySelector(".documents-row-name")?.textContent))
      .toEqual(["fresh", "middling", "old"]);
  });

  test("a record the server said nothing about sinks, rather than floating to the top", () => {
    // An unknown time is not "just now". Sorting an absent stamp as the present would put the
    // least-known rows exactly where the most-recent ones belong.
    const { host } = paint({ docs: [
      { name: "unstamped", path: "/tmp/u.zettel", root: "/tmp" },
      { name: "stamped", path: "/tmp/s.zettel", root: "/tmp", active: "2026-08-02T09:00:00.000Z" },
    ] });
    expect(rows(host).map((row) => row.querySelector(".documents-row-name")?.textContent))
      .toEqual(["stamped", "unstamped"]);
    expect(rows(host)[1]!.querySelector(".documents-row-age"), "and says nothing rather than a dash")
      .toBeNull();
  });

  test("the age is a column, not a sentence", () => {
    const now = Date.parse("2026-08-30T12:00:00.000Z");
    const { host } = paint({
      now,
      docs: [
        { name: "hours", path: "/tmp/h.zettel", root: "/tmp", active: "2026-08-30T10:00:00.000Z" },
        { name: "days", path: "/tmp/d.zettel", root: "/tmp", active: "2026-08-26T12:00:00.000Z" },
      ],
    });
    // No "ago": every row would say it, and a word repeated down a column is one nobody reads.
    expect(rows(host).map((row) => row.querySelector(".documents-row-age")?.textContent))
      .toEqual(["2h", "4d"]);
  });

  test("the foot says how big the shelf is, counted off the whole list", () => {
    const { host } = paint();
    const foot = host.querySelector(".documents-footnote")?.textContent?.replace(/\s+/g, " ") ?? "";
    expect(foot).toContain("3 documents on this server");
    // The folder count is gone (spec 2026-09-02 §2.7): the foot says what was KEPT OUT, when
    // something was, and otherwise only how much is here.
    expect(foot).not.toContain("folder");
    expect(foot).not.toContain("fixture");
  });

  // NO HEADER (spec 2026-09-02 §2.10). The masthead's button already names and opens this pane;
  // the back arrow duplicated Escape and that button. The title stays for the OUTLINE only.
  test("the drawer has no header and no back button, and keeps its title for the outline", () => {
    const { host } = paint();
    expect(host.querySelector(".documents-back")).toBeNull();
    expect(host.querySelector(".documents-header")).toBeNull();
    const title = host.querySelector(".documents-title");
    expect(title?.tagName).toBe("H2");
    expect(title?.textContent).toBe("Documents");
    // And no search row at rest: Quick Find is asked for with ⌘P, not offered above every list.
    expect(host.querySelector(".documents-query")).toBeNull();
    expect(host.querySelector(".documents-top")).toBeNull();
  });

  test("one row per document, each a real anchor to its own URL", () => {
    const { host } = paint();
    expect(rows(host)).toHaveLength(3);

    const links = [...host.querySelectorAll<HTMLAnchorElement>("a.documents-row")];
    expect(links, "with no current document every row navigates").toHaveLength(3);
    expect(links.map((a) => a.getAttribute("href"))).toEqual(["/margin/", "/notes/margin/", "/roadmap/"]);
    expect(links.map((a) => a.textContent)).toEqual(["margin", "notes/margin", "roadmap"]);
  });

  test("a name needing escaping is escaped, and never becomes a protocol-relative URL", () => {
    // `//host/path` is a URL pointing at ANOTHER ORIGIN. A shelf name that is an absolute path --
    // which `candidatesFor` produces as its last resort -- starts with a slash, so the obvious
    // `` `/${name}/` `` template turns the document row into an off-site link. Segment-wise
    // encoding is what stops it, and this gate is why the segments are filtered before joining.
    const { host } = paint({
      docs: [
        { name: "my notes", path: "/Users/j/my notes.zettel", root: "/Users/j" },
        { name: "/Users/j/deep/margin", path: "/Users/j/deep/margin.zettel", root: "/Users/j" },
      ],
    });
    // Ordered by activity, and neither of these carries a stamp -- so they fall to the name
    // tiebreak, which is what keeps the order total and a repaint from reshuffling them.
    const links = [...host.querySelectorAll<HTMLAnchorElement>("a.documents-row")];
    expect(links.map((a) => a.getAttribute("href"))).toEqual([
      "/Users/j/deep/margin/",
      "/my%20notes/",
    ]);
    for (const link of links) {
      expect(link.getAttribute("href")!.startsWith("//"), "no protocol-relative row").toBe(false);
    }
  });

  test("the current document is marked and is not a link to itself", () => {
    const { host } = paint({ current: "roadmap" });
    expect(rows(host), "the current document is still a row").toHaveLength(3);

    const current = [...host.querySelectorAll<HTMLElement>(".documents-row.is-current")];
    expect(current, "exactly one row is current").toHaveLength(1);
    expect(current[0]!.querySelector(".documents-row-name")?.textContent).toBe("roadmap");
    // The word "reading" is gone (spec 2026-09-02 §2.1): the row you are on is told apart by
    // weight and a rule under the name, not by a word in the age column.
    expect(current[0]!.querySelector(".documents-row-age")).toBeNull();
    expect(current[0]!.getAttribute("aria-current")).toBe("page");
    // A link to the page you are on is a reload dressed as navigation. The tag is the assertion:
    // `pointer-events: none` in a stylesheet would still leave a followable anchor for the
    // keyboard and for middle-click.
    expect(current[0]!.tagName, "the current row is not an anchor").not.toBe("A");

    const links = [...host.querySelectorAll<HTMLAnchorElement>("a.documents-row")];
    expect(links, "every OTHER row still navigates").toHaveLength(2);
    expect(links.some((a) => a.getAttribute("aria-current") !== null), "only the current row is marked")
      .toBe(false);
  });

  test("a current name that is not on the shelf marks nothing", () => {
    // Server restarted under a renamed root, say. Guessing a row would be worse than marking none.
    const { host } = paint({ current: "gone" });
    expect(host.querySelectorAll(".documents-row.is-current")).toHaveLength(0);
    expect(host.querySelectorAll("a.documents-row")).toHaveLength(3);
  });

  test("re-rendering does not double the list", () => {
    // The gate that a presence assertion cannot make: `querySelector` prefers the fresh node, so
    // a pane that appended a second copy of every row answers every "is it there" question right.
    const { host } = paint({ current: "margin" });
    renderDocumentsPane(host, stateOf({ current: "margin" }));
    renderDocumentsPane(host, stateOf({ current: "margin" }));
    expect(rows(host)).toHaveLength(3);
    expect(host.querySelectorAll(".documents-pane")).toHaveLength(1);
    expect(host.querySelectorAll(".documents-row.is-current")).toHaveLength(1);
  });
});

test("the shelf offers three views, and the switcher is a group of choices rather than a toggle", () => {
  const { host } = paint();
  const options = [...host.querySelectorAll<HTMLElement>(".documents-view-option")];
  expect(options.map((o) => o.dataset["view"])).toEqual(["arrangement", "activity", "folder"]);

  // A three-way choice is a radiogroup, not a pressed button. `aria-pressed` on one of three
  // says "this one is on" and nothing about the other two.
  expect(host.querySelector(".documents-views")?.getAttribute("role")).toBe("radiogroup");
  expect(options.filter((o) => o.getAttribute("aria-checked") === "true")).toHaveLength(1);
  expect(options.every((o) => !o.hasAttribute("aria-pressed"))).toBe(true);
});

// A RADIOGROUP IS ONE TAB STOP AND THREE ARROW STOPS. Half the pattern -- the roles and
// `aria-checked` without the keyboard -- announces a control that behaves nothing like the one it
// announced: a reader who hears "radio, 1 of 3" presses an arrow and nothing happens, and Tab
// walks all three on the way to the list.
test("the switcher is one tab stop, and the arrows walk it", () => {
  const { host } = paint();
  const options = [...host.querySelectorAll<HTMLButtonElement>(".documents-view-option")];
  const tabbable = () => options.filter((o) => o.tabIndex === 0).map((o) => o.dataset["view"]);
  const checked = () => checkedView(host);

  expect(checked(), "nothing arranged, so the default is Activity").toBe("activity");
  expect(tabbable(), "exactly one stop, and it is the option showing").toEqual(["activity"]);

  const arrow = (from: string, key: string) => act(() => {
    host.querySelector<HTMLButtonElement>(`[data-view="${from}"]`)!
      .dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });

  arrow("activity", "ArrowRight");
  expect(checked(), "right moves to the next option").toBe("folder");
  expect(tabbable(), "and the tab stop moves with the choice").toEqual(["folder"]);
  expect(host.ownerDocument.activeElement, "as does the focus, or the caret is left behind")
    .toBe(host.querySelector('[data-view="folder"]'));

  arrow("folder", "ArrowRight");
  expect(checked(), "and wraps at the end").toBe("arrangement");
  arrow("arrangement", "ArrowLeft");
  expect(checked(), "left wraps the other way").toBe("folder");
  arrow("folder", "ArrowUp");
  expect(checked(), "a horizontal group still answers the vertical arrows").toBe("activity");
  arrow("activity", "ArrowDown");
  expect(checked()).toBe("folder");

  // A key the group does not own is left for the pane and the browser.
  const other = new KeyboardEvent("keydown", { key: "Home", bubbles: true, cancelable: true });
  act(() => { host.querySelector<HTMLButtonElement>('[data-view="folder"]')!.dispatchEvent(other); });
  expect(other.defaultPrevented, "an unclaimed key is not swallowed").toBe(false);
  expect(checked()).toBe("folder");
});

test("an arrow is a choice, and outranks the derived default just as a click does", () => {
  // The mirror of "a view the reader chose is not overruled": arriving at Activity by pressing
  // an arrow must be as durable as arriving there by clicking, or the keyboard's reader is the
  // one whose choice gets overwritten when the arrangement lands.
  const host = document.createElement("div");
  document.body.append(host);
  renderDocumentsPane(host, stateOf({ groups: [], unreadable: [] }));
  act(() => {
    host.querySelector<HTMLButtonElement>('[data-view="activity"]')!
      .dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
  });
  expect(checkedView(host)).toBe("folder");

  renderDocumentsPane(host, stateOf({ groups: ARRANGED, unreadable: [] }));
  expect(checkedView(host), "the arrangement arrived, and does not overrule a chosen view")
    .toBe("folder");
  host.remove();
});

test("choosing folder groups by root; choosing activity flattens again", () => {
  const { host } = paint();
  const choose = (view: string) =>
    act(() => { host.querySelector<HTMLElement>(`[data-view="${view}"]`)!.click(); });

  choose("folder");
  expect(host.querySelectorAll(".documents-group")).toHaveLength(2);
  choose("activity");
  expect(host.querySelectorAll(".documents-group")).toHaveLength(0);
});

describe("the arrangement", () => {
  test("the arrangement renders its groups, in the record's order and not activity's", () => {
    const { host } = paint({ groups: ARRANGED });
    expect(host.querySelector(".documents-arranged-title")?.textContent).toBe("Margins");
    // THE NOTE IS NOT DRAWN (spec 2026-09-02 §2.4). It stays in the shelf record; the pane is a
    // list, and a paragraph between a label and its rows was the furniture the ruling removed.
    expect(host.querySelector(".documents-arranged-note")).toBeNull();
    expect(host.textContent).not.toContain("Why these belong together.");
  });

  // EVERY MEMBER IS RENDERED. A member may change appearance; it may never vanish.
  test("an unresolved member is shown as unresolved, never dropped", () => {
    const { host } = paint({ groups: ARRANGED });
    const members = [...host.querySelectorAll<HTMLElement>(".documents-member")];
    expect(members).toHaveLength(3);
    expect(members.map((m) => m.dataset["outcome"]))
      .toEqual(["resolved", "ambiguous", "dangling"]);
    expect(members[1]!.textContent, "an ambiguous member names its candidates")
      .toContain("a/twin");
  });

  // THE VIEW MUST NOT CONTRADICT THE SERVER. `resolved` means the server found the record; a
  // missing row means this pane has no list to draw it from, which is a different fact entirely
  // and a REACHABLE one -- both fetches start in the same tick, so on a first open the
  // arrangement can settle while `docs` is still empty. A two-way fork on "ambiguous or not"
  // sends every one of those members through the dangling arm and prints "no such record" about
  // records that exist.
  test("a resolved member with no row yet is named plainly, never called nonexistent", () => {
    // The shape of a real first open: the arrangement has landed, the shelf list has not.
    const { host } = paint({ docs: [], loading: true, groups: ARRANGED });
    const members = [...host.querySelectorAll<HTMLElement>(".documents-member")];
    expect(members, "every member is still rendered").toHaveLength(3);

    const resolved = members[0]!;
    expect(resolved.dataset["outcome"]).toBe("resolved");
    expect(resolved.textContent, "it says the record's name").toBe("margin");
    expect(resolved.textContent, "and says nothing else about it").not.toContain("no such record");
    expect(resolved.querySelector(".documents-member-unresolved"), "it is not dressed as a problem")
      .toBeNull();
    expect(resolved.querySelector(".documents-member-plain")).not.toBeNull();

    // The other two are unchanged: a name that resolves to nothing really is nothing.
    expect(members[2]!.textContent).toContain("no such record");
    expect(members[1]!.textContent).toContain("a/twin");
  });

  // THE FIFTH LAYER. `fetchArrangement` refuses rather than substituting, and the shape guards
  // refuse the WHOLE envelope on one bad group -- all of which buys nothing if the refusal stops
  // at the pane's door. A 503 (a butler started without the `arrangement` hook), an unreachable
  // server and a malformed body must not paint the screen that says nobody arranged anything.
  test("an arrangement that could not be read says so, rather than reading as unarranged", () => {
    const { host } = paint({
      groups: [],
      unreadable: [],
      arrangementError: "http://x/.shelf/arrangement answered 503 for the arrangement. "
        + "The arrangement is unknown, not empty.",
    });
    const said = host.querySelector(".documents-arrangement-error")?.textContent ?? "";
    expect(said, "the reason reaches the reader").toContain("answered 503");
    expect(said, "including the clause that keeps unknown apart from empty")
      .toContain("unknown, not empty");
    // SAME TREATMENT AS THE LIST'S OWN REFUSAL. `.documents-error` is the class that is coloured
    // as a refusal and read as one; a second private treatment would be a second law.
    expect(host.querySelector(".documents-arrangement-error")?.classList.contains("documents-error"))
      .toBe(true);
  });

  test("the two refusals are independent sentences, because they are independent failures", () => {
    // The list can arrive while the arrangement 503s, and the reverse, and they send a reader to
    // different places -- so neither may stand in for the other.
    const { host } = paint({ error: "the list broke", arrangementError: "the arrangement broke" });
    const said = [...host.querySelectorAll(".documents-error")].map((p) => p.textContent);
    expect(said).toEqual(["the list broke", "the arrangement broke"]);
  });

  // UNFILED IS THE COMPLEMENT, NOT HALF OF A PARTITION -- and the difference is the property this
  // whole design turns on. A record may be linked from two groups, so `arranged` is a MULTISET:
  // asserting `[...arranged, ...unfiled]` equals the shelf, or that their combined `Set` has one
  // entry per record, forbids exactly what the spec requires. What is actually true, and what no
  // duplicate can break: a record is unfiled IFF no group names it, and nothing falls out of both.
  test("a record is unfiled exactly when no group names it, and nothing falls out of both", () => {
    const { host } = paint({ groups: ARRANGED });
    // UNFILED FOLDS (spec 2026-09-02 §2.6): the rows are one click away, the count never is.
    expect(host.querySelector(".documents-unfiled-count")?.textContent).toBe("2");
    expect(host.querySelectorAll(".documents-unfiled .documents-row"), "folded: no rows").toHaveLength(0);
    act(() => { host.querySelector<HTMLButtonElement>(".documents-unfiled .documents-fold")!.click(); });
    const arranged = [...host.querySelectorAll<HTMLElement>(".documents-member[data-outcome='resolved']")]
      .map((m) => m.dataset["record"]);
    const unfiled = [...host.querySelectorAll<HTMLElement>(".documents-unfiled .documents-row")]
      .map((r) => r.dataset["documentName"]);
    const named = new Set(ARRANGED.flatMap((g) =>
      g.members.flatMap((m) => (m.record === undefined ? [] : [m.record]))));
    const shelfNames = shelf.map((d) => d.name);

    expect(new Set(unfiled), "unfiled is every shelf record no group names")
      .toEqual(new Set(shelfNames.filter((name) => !named.has(name))));
    expect(new Set(arranged), "and every named shelf record has a row in a group")
      .toEqual(new Set(shelfNames.filter((name) => named.has(name))));
    // NOTHING FALLS OUT OF BOTH, which is the half the old assertion did carry.
    expect([...shelfNames].filter((name) => !arranged.includes(name) && !unfiled.includes(name)))
      .toEqual([]);
  });

  // THE PROPERTY THAT DECIDES THE DESIGN, gated rather than described: one row per appearance,
  // no deduplication. A record in two groups is not a mistake to be tidied -- it is the reason
  // the arrangement is a document of links and not a `group` field on a record.
  test("a record linked under two groups appears under both, one row per appearance", () => {
    const { host } = paint({ groups: TWICE });
    const sections = [...host.querySelectorAll<HTMLElement>(".documents-arranged")];
    expect(sections.map((s) => s.querySelector(".documents-arranged-title")?.textContent))
      .toEqual(["Reading", "Writing"]);
    expect(sections.map((s) => [...s.querySelectorAll<HTMLElement>(".documents-member")]
      .map((m) => m.dataset["record"])))
      .toEqual([["margin"], ["margin", "roadmap"]]);

    // TWO ROWS, not one row drawn twice by a reconcile accident and not one row deduplicated.
    const marginRows = [...host.querySelectorAll<HTMLElement>(".documents-member[data-record='margin'] .documents-row")];
    expect(marginRows, "one row per appearance").toHaveLength(2);
    expect(marginRows.map((r) => r.getAttribute("href")), "and both are real links to the record")
      .toEqual(["/margin/", "/margin/"]);

    // A record that appears twice is still filed, and appears in Unfiled zero times.
    expect(host.querySelector(".documents-unfiled-count")?.textContent).toBe("1");
    act(() => { host.querySelector<HTMLButtonElement>(".documents-unfiled .documents-fold")!.click(); });
    const unfiled = [...host.querySelectorAll<HTMLElement>(".documents-unfiled .documents-row")]
      .map((r) => r.dataset["documentName"]);
    expect(unfiled).toEqual(["notes/margin"]);
  });

  // RULING R11. Duplicate ROWS are the point; duplicate DOM IDS are a bug, and the fix for finding
  // 5 is what made this reachable -- a record drawn twice used to be an accident, and is now a
  // proven property. Two elements sharing one id is invalid HTML with no defined resolution in
  // assistive tech, and `aria-activedescendant` is exactly the attribute that names one.
  //
  // THE PART THAT MATTERS IS "NO QUERY TYPED", because that is where the first reading of this
  // went wrong. `aria-activedescendant` is not a Quick Find affair: `matchingDocuments(docs, "")`
  // returns the whole shelf unchanged, so `activeName` is populated at rest, and
  // `onPaneKeyDown`'s arrow branch is gated only on the query input having focus -- not on
  // `filtered`, not on `view`. Open the pane, stay in Arrangement, press ArrowDown: ordinary
  // keyboard use, walking a list that contains a twice-linked record.
  test("no id is drawn twice, and the active descendant resolves to exactly one row", () => {
    const { host } = paint({ groups: TWICE, find: true });
    expect(checkedView(host), "TWICE arranges something, so Arrangement is the default")
      .toBe("arrangement");
    // Unfiled is opened first so the walk below covers the whole shelf; the folded case has its
    // own gate ("a folded Unfiled keeps its records out of the arrow walk").
    act(() => { host.querySelector<HTMLButtonElement>(".documents-unfiled .documents-fold")!.click(); });

    const idsInDocumentOrder = [...host.querySelectorAll<HTMLElement>("[id]")].map((el) => el.id);
    const seen = new Set(idsInDocumentOrder);
    expect(idsInDocumentOrder.length, `no id twice, got ${idsInDocumentOrder.join(", ")}`)
      .toBe(seen.size);

    // WALK THE WHOLE LIST WITH NO QUERY. One press is not enough: the active row starts on
    // `margin` and the first ArrowDown moves OFF the duplicated record, so a single press would
    // sail past the one case this test exists for.
    const input = host.querySelector<HTMLInputElement>(".documents-query")!;
    const arrowDown = () => act(() => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    });
    const activeRowNames: (string | undefined)[] = [];
    for (let press = 0; press <= shelf.length; press += 1) {
      const activeId = input.getAttribute("aria-activedescendant");
      expect(activeId, "a row is always active with no query typed").not.toBeNull();
      const named = host.querySelectorAll(`#${activeId}`);
      expect(named.length, `aria-activedescendant="${activeId}" must name exactly one element`)
        .toBe(1);
      activeRowNames.push(named[0]!.querySelector(".documents-row-name")?.textContent ?? undefined);
      arrowDown();
    }
    // It really did walk the shelf, and really did stand on the twice-linked record -- otherwise
    // the assertion above is three restatements of a case that never came up.
    expect(activeRowNames).toEqual(["margin", "roadmap", "notes/margin", "margin"]);

    // AND THE ROWS THE ID WAS WITHHELD FROM LOST NOTHING THEY USE. Both appearances are still
    // anchors, still linked to the same record, still carrying the name a click resolves by.
    const marginRows = [...host.querySelectorAll<HTMLAnchorElement>(
      ".documents-member[data-record='margin'] .documents-row")];
    expect(marginRows).toHaveLength(2);
    expect(marginRows.every((r) => r.tagName === "A")).toBe(true);
    expect(marginRows.map((r) => r.getAttribute("href"))).toEqual(["/margin/", "/margin/"]);
    expect(marginRows.map((r) => r.dataset["documentName"])).toEqual(["margin", "margin"]);
    expect(marginRows.filter((r) => r.id !== "").length, "exactly one of them carries the id")
      .toBe(1);
  });

  // THE ARROW KEYS WALK WHAT IS ON SCREEN. `aria-activedescendant` names a DOM id; a record folded
  // away under Unfiled has no element to name, so a walk that included it would point the
  // attribute at nothing -- and Enter would follow a row the reader cannot see.
  test("a folded Unfiled keeps its records out of the arrow walk, and opening it lets them in", () => {
    const { host } = paint({ groups: TWICE, find: true });
    const input = host.querySelector<HTMLInputElement>(".documents-query")!;
    const arrowDown = () => act(() => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    });
    const activeNow = (): string | undefined =>
      host.querySelector(`#${input.getAttribute("aria-activedescendant")}`)?.querySelector(".documents-row-name")?.textContent ?? undefined;
    const walk: (string | undefined)[] = [];
    for (let press = 0; press < 3; press += 1) { walk.push(activeNow()); arrowDown(); }
    expect(walk, "folded: notes/margin is never the active row").toEqual(["margin", "roadmap", "margin"]);

    act(() => { host.querySelector<HTMLButtonElement>(".documents-unfiled .documents-fold")!.click(); });
    const open: (string | undefined)[] = [];
    for (let press = 0; press < 3; press += 1) { open.push(activeNow()); arrowDown(); }
    expect(open, "open: the walk reaches it").toContain("notes/margin");
  });

  // THE ORDERING GUARANTEE, which the spec names and which was previously described rather than
  // gated: the rendered order is the LINK order, at every depth. The fixture's activity order is
  // the exact reverse, and it crosses a `data-level` boundary -- groups arrive as a flat array
  // with a `level` field, so "at every depth" can only be asserted against rendered DOM order.
  test("the rendered order is the link order at every depth, not activity's", () => {
    const { host } = paint({ docs: ORDER_SHELF, groups: ORDERED });

    // The groups themselves, in the record's order. Activity would put Beta first: its one member
    // is the most recently active record on this shelf.
    const sections = [...host.querySelectorAll<HTMLElement>(".documents-arranged")];
    expect(sections.map((s) => s.querySelector(".documents-arranged-title")?.textContent))
      .toEqual(["Alpha", "Beta"]);
    expect(sections.map((s) => s.dataset["level"])).toEqual(["1", "2"]);

    // Every arranged row, in document order, across the level boundary. Activity order is
    // ["beta-one", "alpha-two", "alpha-one"] -- the exact reverse.
    const arrangedRows = [...host.querySelectorAll<HTMLElement>(".documents-arranged .documents-row-name")]
      .map((n) => n.textContent);
    expect(arrangedRows).toEqual(["alpha-one", "alpha-two", "beta-one"]);

    // And within one group, so a sort that only reached inside a group cannot hide behind the
    // group order being right.
    expect([...sections[0]!.querySelectorAll(".documents-row-name")].map((n) => n.textContent))
      .toEqual(["alpha-one", "alpha-two"]);

    // THE CONTRAST, in the same fixture: Unfiled has nothing left, and the Activity view -- the
    // one place a second ordering IS wanted -- really does reverse this list. Without this, a
    // build where `byActivity` had quietly stopped sorting would pass the assertions above.
    expect(host.querySelector(".documents-unfiled-count")?.textContent).toBe("0");
    act(() => { host.querySelector<HTMLElement>('[data-view="activity"]')!.click(); });
    expect(rows(host).map((r) => r.querySelector(".documents-row-name")?.textContent))
      .toEqual(["beta-one", "alpha-two", "alpha-one"]);
  });

  test("a shelf with no arrangement opens on Activity and says nothing about groups", () => {
    const { host } = paint({ groups: [] });
    expect(host.querySelector("[data-view='activity']")?.getAttribute("aria-checked")).toBe("true");
    expect(host.querySelector(".documents-unfiled")).toBeNull();
  });

  // THE THIRD STATE. Without this row a root whose arrangement is broken is indistinguishable from
  // a root nobody has arranged -- the same collapse Task 2's ruling R5 removed from the server, put
  // back one layer up. Assert the ROOT and the REASON both reach the reader.
  test("a root whose arrangement would not load says so, rather than reading as unarranged", () => {
    const { host } = paint({
      groups: [],
      unreadable: [{ root: "/Users/j/notes", detail: "Unexpected end of JSON input" }],
    });
    const said = host.querySelector<HTMLElement>(".documents-unreadable-row")?.textContent ?? "";
    expect(said).toContain("/Users/j/notes");
    expect(said).toContain("Unexpected end of JSON input");
  });

  // THE DEFAULT MUST SURVIVE THE SECOND PHASE (ruling R7). `useState`'s initializer runs once, at
  // mount, and this pane is never unmounted -- so a view computed there freezes against a `groups`
  // list that is empty at first paint and arrives, resolved, only after a second fetch.
  test("an arrangement arriving after the first paint still becomes the default view", () => {
    const host = document.createElement("div");
    document.body.append(host);
    // FIRST PAINT WITH NOTHING ARRANGED -- the shape of a real boot, where the shelf list answers
    // immediately and the arrangement is a second fetch.
    renderDocumentsPane(host, stateOf({ groups: [], unreadable: [] }));
    expect(checkedView(host)).toBe("activity");

    renderDocumentsPane(host, stateOf({ groups: ARRANGED, unreadable: [] }));
    expect(checkedView(host), "the arrangement arrived late and must still win the default")
      .toBe("arrangement");
    host.remove();
  });

  test("a view the reader chose is not overruled when the arrangement arrives", () => {
    const host = document.createElement("div");
    document.body.append(host);
    renderDocumentsPane(host, stateOf({ groups: ARRANGED, unreadable: [] }));
    act(() => {
      host.querySelector<HTMLElement>('.documents-view-option[data-view="folder"]')!.click();
    });
    expect(checkedView(host)).toBe("folder");

    renderDocumentsPane(host, stateOf({ groups: ARRANGED, unreadable: [] }));
    expect(checkedView(host), "a deliberate choice outranks the default").toBe("folder");
    host.remove();
  });

  // THE MIRROR OF THE TEST ABOVE. `groups` had a dedicated late-arrival test; `unreadable` was
  // covered only by inference from sharing the same `||` expression in the default -- the exact
  // shape of reasoning that let ruling R7's defect through the first time. A root whose
  // arrangement is broken must become the default view just as reliably as a root that resolved.
  test("news that an arrangement is broken, arriving after the first paint, still becomes the default view", () => {
    const host = document.createElement("div");
    document.body.append(host);
    renderDocumentsPane(host, stateOf({ groups: [], unreadable: [] }));
    expect(checkedView(host)).toBe("activity");

    renderDocumentsPane(host, stateOf({
      groups: [],
      unreadable: [{ root: "/Users/j/notes", detail: "Unexpected end of JSON input" }],
    }));
    expect(checkedView(host), "unreadable news arrived late and must still win the default")
      .toBe("arrangement");
    expect(host.querySelector(".documents-unreadable-row")?.textContent).toContain("/Users/j/notes");
    host.remove();
  });

  // RULING R9. Every group renders as a sibling `<section>` regardless of level; without a
  // programmatic signal, a level-1 group and its level-2 child are three "heading level 3"
  // announcements in a row, and containment is legible only to someone who can see the indent.
  test("a group's level sets its heading tag, and its section is labelled by its own heading", () => {
    const { host } = paint({ groups: NESTED });
    const sections = [...host.querySelectorAll<HTMLElement>(".documents-arranged")];
    expect(sections).toHaveLength(2);

    const [parent, child] = sections as [HTMLElement, HTMLElement];
    const parentHeading = parent.querySelector(".documents-arranged-title")!;
    const childHeading = child.querySelector(".documents-arranged-title")!;

    expect(parentHeading.tagName, "level 1 is the pane's existing heading depth").toBe("H3");
    expect(childHeading.tagName, "level 2 nests one deeper, distinct from its parent").toBe("H4");

    expect(parent.getAttribute("role")).toBe("group");
    expect(child.getAttribute("role")).toBe("group");

    // Each section's `aria-labelledby` must resolve to ITS OWN heading, not the other one, and
    // the two headings must not share an id -- two groups with the same title in different roots
    // (untested here, but the same code path) cannot collide either.
    const parentLabelId = parent.getAttribute("aria-labelledby");
    const childLabelId = child.getAttribute("aria-labelledby");
    expect(parentLabelId, "the parent section is labelled by its own heading").not.toBeNull();
    expect(childLabelId, "the child section is labelled by its own heading").not.toBeNull();
    expect(parentLabelId).not.toBe(childLabelId);
    expect(host.querySelector(`#${parentLabelId}`)).toBe(parentHeading);
    expect(host.querySelector(`#${childLabelId}`)).toBe(childHeading);
  });
});

describe("Quick Find", () => {
  const typeQuery = async (host: HTMLElement, query: string): Promise<HTMLInputElement> => {
    const input = host.querySelector<HTMLInputElement>(".documents-query")!;
    input.value = query;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
    return input;
  };

  // A SEARCH ROW, NOT A LABELLED FIELD. "QUICK FIND" above a bordered box was two pieces of chrome
  // saying between them what a magnifier and a placeholder say on their own -- and the box drew a
  // second surface inside a pane that has one. What must survive the deletion is the ACCESSIBLE
  // NAME the visible label used to supply, which is the half a redesign drops without noticing.
  // THE FIELD IS SUMMONED (spec 2026-09-02 §2.10): absent at rest, drawn when the reader asked for
  // Quick Find. What must survive is the ACCESSIBLE NAME the visible label used to supply, which is
  // the half a redesign drops without noticing. The chord is gone with the resting row: it named
  // the key the reader has just pressed to make the row appear.
  test("the search row appears only when asked for, as a glyph and a field with no box and no lost name", () => {
    expect(paint().host.querySelector(".documents-query"), "no field at rest").toBeNull();
    const { host } = paint({ find: true });
    const input = host.querySelector<HTMLInputElement>(".documents-query")!;
    expect(input).not.toBeNull();
    expect(host.querySelector(".documents-query-label"), "the visible label is gone").toBeNull();
    expect(input.getAttribute("aria-label"), "and its name is not").toBe("Quick find a document");
    expect(host.querySelector(".documents-query-glyph"), "the glyph carries the meaning").not.toBeNull();
    expect(host.querySelector(".documents-query-chord"), "no chord").toBeNull();
  });

  test("the document browser is a labelled combobox and an empty query keeps the whole shelf", () => {
    const { host } = paint({ find: true });
    const input = host.querySelector<HTMLInputElement>(".documents-query");
    expect(input).not.toBeNull();
    expect(input!.getAttribute("role")).toBe("combobox");
    expect(input!.getAttribute("aria-label")).toBe("Quick find a document");
    expect(input!.getAttribute("aria-controls")).toBe("documents-results");
    expect(host.querySelectorAll(".documents-group"), "the resting shelf is flat").toHaveLength(0);
    expect(rows(host).map((row) => row.querySelector(".documents-row-name")?.textContent))
      .toEqual(["margin", "notes/margin", "roadmap"]);
  });

  test("typing filters into one ranked result list without replacing anchors with buttons", async () => {
    const { host } = paint({ find: true });
    const input = await typeQuery(host, "margin");

    expect(input.getAttribute("aria-expanded")).toBe("true");
    expect(host.querySelectorAll(".documents-group"), "search results are ranked, not root-grouped").toHaveLength(0);
    const filtered = rows(host);
    expect(filtered.map((row) => row.querySelector(".documents-row-name")?.textContent))
      .toEqual(["margin", "notes/margin"]);
    expect(filtered.every((row) => row.tagName === "A"), "every navigable match stays a real link").toBe(true);
  });

  test("a shelf response does not replace the query typed while that response was in flight", async () => {
    const { host } = paint({ docs: [], loading: true, find: true });
    const input = await typeQuery(host, "road");

    renderDocumentsPane(host, stateOf({ docs: shelf, loading: false, find: true }));
    await Promise.resolve();

    expect(host.querySelector<HTMLInputElement>(".documents-query")).toBe(input);
    expect(input.value).toBe("road");
    expect(rows(host).map((row) => row.querySelector(".documents-row-name")?.textContent))
      .toEqual(["roadmap"]);
  });

  test("the current document is never the keyboard navigation target", async () => {
    const { host } = paint({ current: "margin", find: true });
    const input = await typeQuery(host, "margin");
    const activeId = input.getAttribute("aria-activedescendant");
    const active = activeId === null ? null : host.querySelector<HTMLElement>(`#${activeId}`);
    expect(active?.querySelector(".documents-row-name")?.textContent).toBe("notes/margin");
    expect(active?.tagName).toBe("A");

    let followed = "";
    active!.addEventListener("click", (event) => {
      event.preventDefault();
      followed = (event.currentTarget as HTMLAnchorElement).getAttribute("href") ?? "";
    });
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    expect(followed).toBe("/notes/margin/");
  });

  test("arrow keys move through navigable matches and Enter follows the active real anchor", async () => {
    const { host } = paint({ current: "margin", find: true });
    const input = host.querySelector<HTMLInputElement>(".documents-query")!;
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    await Promise.resolve();
    const activeId = input.getAttribute("aria-activedescendant");
    const active = activeId === null ? null : host.querySelector<HTMLAnchorElement>(`#${activeId}`);
    expect(active?.querySelector(".documents-row-name")?.textContent).toBe("notes/margin");

    let followed = false;
    active!.addEventListener("click", (event) => { event.preventDefault(); followed = true; });
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    expect(followed).toBe(true);
  });

  test("no matches is different from an empty shelf, and Escape asks the owner to close", async () => {
    let closes = 0;
    const { host } = paint({ onBack: () => { closes += 1; }, find: true });
    const input = await typeQuery(host, "not-on-this-shelf");
    expect(host.querySelector(".documents-no-matches")?.textContent).toContain("not-on-this-shelf");
    expect(host.querySelectorAll(".documents-empty")).toHaveLength(0);

    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(closes).toBe(1);
  });

  test("the owner can focus and select the live query when Cmd/Ctrl+P opens the pane again", async () => {
    const { host } = paint({ find: true });
    const input = await typeQuery(host, "road");
    expect(focusDocumentsQuery(host)).toBe(true);
    expect(document.activeElement).toBe(input);
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe(4);
  });
});

describe("the three things that are not a list", () => {
  test("a failure states the reason and shows no rows", () => {
    const sentence = "The server answered 503 for the document list; it is running and refusing.";
    const { host } = paint({ docs: [], error: sentence });
    const error = host.querySelector(".documents-error");
    expect(error, "the reason is rendered, not swallowed").not.toBeNull();
    expect(error!.textContent).toBe(sentence);
    expect(rows(host), "a failed read lists nothing").toHaveLength(0);
    expect(host.querySelectorAll(".documents-empty"), "a failure is not an empty shelf").toHaveLength(0);
  });

  test("an empty shelf reads differently from a failed one", () => {
    const { host } = paint({ docs: [] });
    const empty = host.querySelector(".documents-empty");
    expect(empty, "an empty shelf says so").not.toBeNull();
    expect(empty!.textContent!.trim().length, "and says it in words").toBeGreaterThan(0);
    expect(host.querySelectorAll(".documents-error"), "nothing failed").toHaveLength(0);

    // THE POINT OF THE PAIR. If these two sentences are ever the same string, the pane has
    // stopped distinguishing "I could not look" from "I looked and there was nothing".
    const failed = leftPane();
    const failedHost = documentsPaneHost(failed);
    renderDocumentsPane(failedHost, stateOf({ docs: [], error: "Could not reach the server." }));
    expect(failedHost.querySelector(".documents-error")!.textContent)
      .not.toBe(empty!.textContent);
  });

  test("loading says it is loading rather than showing an empty box", () => {
    const { host } = paint({ docs: [], loading: true });
    const waiting = host.querySelector(".documents-loading");
    expect(waiting, "an unresolved list says so").not.toBeNull();
    expect(waiting!.textContent!.trim().length, "in words").toBeGreaterThan(0);
    expect(host.querySelectorAll(".documents-empty"), "not yet known is not known to be empty")
      .toHaveLength(0);
    expect(host.querySelectorAll(".documents-error")).toHaveLength(0);
    expect(rows(host)).toHaveLength(0);
  });

  test("a reload that keeps the old list on screen still says it is reloading", () => {
    // `loading` with docs already in hand is the second poll, not the first. Blanking the list
    // for it would make the pane flicker empty every time the shelf is re-read.
    const { host } = paint({ loading: true, current: "margin" });
    expect(rows(host), "the known list stays on screen").toHaveLength(3);
    expect(host.querySelectorAll(".documents-loading"), "and the wait is still stated").toHaveLength(1);
    expect(host.querySelectorAll(".documents-empty")).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------------------------
// THE SEAT TRAVELS, OR THE ROW IS A DEAD END.
//
// Found by a browser gate, not by reading: `shelf.e2e.ts` clicks a row and then asserts the seat
// survived, because this surface reads `?as=<seat>` from its own URL and REFUSES a seatless one by
// replacing the whole body with a message. A row linking to a bare `/other/` hands the reader a
// page that looks like navigation and then declines to be an editor -- and looks fine in every
// unit test, because the href is well-formed.
// ---------------------------------------------------------------------------------------------
test("every row carries the query this page was opened with", () => {
  const host = document.createElement("div");
  document.body.append(host);
  renderDocumentsPane(host, {
    docs: [
      { name: "other", path: "/tmp/other.zettel", root: "/tmp" },
      { name: "notes/margin", path: "/tmp/m.zettel", root: "/tmp" },
    ],
    current: null,
    loading: false,
    search: "?as=julian",
    groups: [],
    unreadable: [],
  });

  // Ordered by activity; neither fixture carries a stamp, so the name tiebreak decides and
  // `notes/margin` leads. The property under test is the QUERY on each href, which order does
  // not touch.
  expect([...host.querySelectorAll<HTMLAnchorElement>("a.documents-row")].map((a) => a.getAttribute("href")))
    .toEqual(["/notes/margin/?as=julian", "/other/?as=julian"]);
});

test("with no query there is nothing to carry, and no stray question mark", () => {
  const host = document.createElement("div");
  document.body.append(host);
  renderDocumentsPane(host, {
    docs: [{ name: "other", path: "/tmp/other.zettel", root: "/tmp" }],
    current: null,
    loading: false,
    groups: [],
    unreadable: [],
  });
  expect(host.querySelector("a.documents-row")?.getAttribute("href")).toBe("/other/");
});

// THE WIRING, WHERE THE PANE'S STATE IS ACTUALLY FILLED IN. Everything above proves the pane
// draws the third state when it is handed it; these two prove `main.ts` hands it over. The
// precedent for reading `main.ts` as source is `changes-wiring.test.ts`, and the reason is the
// same: that module is a page entry with top-level side effects, so its wiring has no seam a
// unit test can hold, and the alternative to a source gate is no gate.
describe("main.ts's arrangement wiring", () => {
  const main = readFileSync(resolve(process.cwd(), "tools/newsprint/web/main.ts"), "utf8");

  // AMENDED 2026-09-02. The arrangement used to settle in a continuation of its own inside
  // `openDocuments`; it is now one of the three reads `readShelf` awaits together (spec
  // 2026-09-02 §3, gated in full by `shelf-open-does-not-blank.test.ts`). The claim here is the
  // same claim: the refusal reaches the pane, never the console.
  test("the arrangement's refusal is carried into the pane, not into the console", () => {
    const read = /const readShelf = async \(read: number\)[\s\S]*?\n\};/.exec(main)?.[0] ?? "";
    expect(read, "readShelf must be findable in main.ts").not.toBe("");

    // The defect, exactly as it read: the reason warned and dropped, leaving the pane empty
    // lists it can only read as "nobody has arranged anything".
    expect(read, "a refusal the reader cannot see is a refusal that did not happen")
      .not.toMatch(/console\.warn/);
    expect(read).toMatch(/shelfArrangementError = arrangement\.error/);
    // And it must actually reach the pane's props.
    expect(main).toMatch(/arrangementError: shelfArrangementError/);
  });

  // The blanking-on-open that made every open a staged load stays gone; the read replaces the
  // data wholesale, and the pane dims what it shows meanwhile (`shelfLoading`).
  test("opening the pane clears the sentences but KEEPS what it last knew", () => {
    const open = /const openDocuments = \(find = false\): void => \{[\s\S]*?\n\};/.exec(main)?.[0] ?? "";
    expect(open, "openDocuments must be findable in main.ts").not.toBe("");
    expect(open).toMatch(/shelfArrangementError = undefined;/);
    expect(open).toMatch(/shelfStateError = undefined;/);
    expect(open).not.toMatch(/shelfGroups = \[\];/);
    expect(open).not.toMatch(/shelfUnreadable = \[\];/);
    expect(open).not.toMatch(/shelfStates = \[\];/);
    expect(open).toMatch(/shelfLoading = true;/);
  });
});

// THE WIRING, TESTED WHERE IT CAN ACTUALLY BREAK.
//
// `navigator.test.ts` drives `clicked` with a bare `MouseEvent` it constructs itself, which
// proves the DECISION and nothing about the DELIVERY. Between that unit and a reader's finger sit
// a prop on `DocumentsPaneState`, a spread into `Row`, and an `onClick` on the anchor -- and a
// dropped spread or a renamed prop would leave every existing test green while no click ever
// reached the navigator again. These render a real anchor and click it.
describe("a row's click reaches the page, without the anchor stopping being an anchor", () => {
  const rowFor = (host: HTMLElement, name: string): HTMLAnchorElement =>
    host.querySelector<HTMLAnchorElement>(`a.documents-row[data-document-name="${name}"]`)!;

  test("a plain click is handed to onNavigate, with the row's name", () => {
    const taken: { name: string; prevented: boolean }[] = [];
    const host = document.createElement("div");
    document.body.append(host);
    renderDocumentsPane(host, stateOf({
      search: "?as=julian",
      onNavigate: (event, name) => {
        event.preventDefault();
        taken.push({ name, prevented: event.defaultPrevented });
        return true;
      },
    }));

    const row = rowFor(host, "roadmap");
    // THE ELEMENT IS STILL AN ANCHOR WITH A REAL href -- asserted here rather than assumed,
    // because "intercept the event" is only safe while that stays true.
    expect(row.getAttribute("href")).toBe("/roadmap/?as=julian");
    act(() => { row.dispatchEvent(new MouseEvent("click", { button: 0, bubbles: true, cancelable: true })); });

    expect(taken).toEqual([{ name: "roadmap", prevented: true }]);
    host.remove();
  });

  // THE HALF THAT BREAKS SILENTLY, at this layer too. The pane must hand the EVENT over intact --
  // an `onClick` that dropped it, or called `preventDefault` of its own before asking, would make
  // every modified click un-modifiable no matter how carefully `isPlainClick` weighs it.
  test.each([
    ["meta", { metaKey: true }],
    ["shift", { shiftKey: true }],
    ["middle button", { button: 1 }],
  ])("a %s click arrives with its modifier intact and the browser keeps the navigation", (_label, over) => {
    let seen: MouseEvent | null = null;
    const host = document.createElement("div");
    document.body.append(host);
    // The real handler: `main.ts` passes the navigator's own `clicked`, which declines these.
    renderDocumentsPane(host, stateOf({
      onNavigate: (event) => { seen = event; return false; },
    }));

    const event = new MouseEvent("click", { button: 0, bubbles: true, cancelable: true, ...over });
    act(() => { rowFor(host, "roadmap").dispatchEvent(event); });

    expect(seen, "the pane must hand the event over, not a synthesised stand-in").toBe(event);
    expect(event.defaultPrevented, "declined means the browser follows the href").toBe(false);
    host.remove();
  });

  test("with no onNavigate the row behaves exactly as it did before the navigator existed", () => {
    const host = document.createElement("div");
    document.body.append(host);
    renderDocumentsPane(host, stateOf({ search: "?as=julian" }));

    const event = new MouseEvent("click", { button: 0, bubbles: true, cancelable: true });
    act(() => { rowFor(host, "roadmap").dispatchEvent(event); });

    expect(event.defaultPrevented, "nothing intercepts it; the browser follows the href").toBe(false);
    host.remove();
  });
});

describe("the shelf's state", () => {
  // §3 -- THE BAND IS DRAWN ONLY WHEN IT IS NON-EMPTY. A permanent "0 waiting on you" is
  // furniture, and furniture is what people stop reading. Same rule the arrival line follows.
  // THE BAND IS ONE LINE (spec 2026-09-02 §2.3): a count and a fold, closed by default; opened,
  // it lists exactly what is owed with the counterpart in the trailing lane.
  test("the band appears when something is owed, folded to a count, and opens to only what is owed", () => {
    const { host } = paint({
      states: [
        { record: "margin", waiting: true, reason: { rule: "owed", count: 1, counterpart: "advisor/claude", others: 0 } },
        { record: "roadmap", waiting: false, reason: { rule: "open", count: 4 } },
      ],
    });
    const band = host.querySelector(".documents-band");
    expect(band).not.toBeNull();
    const fold = band!.querySelector<HTMLButtonElement>(".documents-band-fold")!;
    expect(fold.textContent?.replace(/\s+/g, " ")).toContain("1 waiting on you");
    expect(fold.getAttribute("aria-expanded")).toBe("false");
    expect(band!.querySelectorAll(".documents-row"), "folded: no rows").toHaveLength(0);

    act(() => { fold.click(); });
    expect(fold.getAttribute("aria-expanded")).toBe("true");
    const bandRows = [...band!.querySelectorAll<HTMLElement>(".documents-row")];
    expect(bandRows).toHaveLength(1);
    expect(bandRows[0]!.dataset["documentName"]).toBe("margin");
    expect(bandRows[0]!.querySelector(".documents-row-trailing")?.textContent, "the counterpart, where a list row shows an age")
      .toBe("advisor/claude");
  });

  test("the band retires the moment nothing is owed", () => {
    const { host } = paint({
      states: [{ record: "margin", waiting: false, reason: { rule: "open", count: 4 } }],
    });
    expect(host.querySelector(".documents-band")).toBeNull();
  });

  // §4 IS NO LONGER A LINE (spec 2026-09-02 §2.2). What survives of it on the row is a dot when
  // the record is owed to this reader, and the sentence on the row's `title` -- reachable, not
  // drawn. The set of dotted rows IS the band's set: one derivation, so the two cannot disagree.
  test("an owed row carries a dot, every other row an empty lane, and the sentence is in the title", () => {
    const { host } = paint({
      states: [
        { record: "margin", waiting: true, reason: { rule: "owed", count: 2, counterpart: "advisor/claude", others: 1 } },
        { record: "roadmap", waiting: false, reason: { rule: "open", count: 4 } },
      ],
    });
    expect(host.querySelector(".documents-row-state"), "no second line, anywhere").toBeNull();
    const row = (name: string) => host.querySelector<HTMLElement>(`#documents-results .documents-row[data-document-name="${name}"]`)!;
    expect(["margin", "roadmap", "notes/margin"].map((name) => row(name).querySelector(".documents-row-lane")?.textContent))
      .toEqual(["●", "", ""]);
    expect(["margin", "roadmap", "notes/margin"].map((name) => row(name).classList.contains("is-owed")))
      .toEqual([true, false, false]);
    expect(row("margin").getAttribute("title")).toBe("/Users/j/notes/margin.zettel — 2 threads waiting on you — advisor/claude +1");
    expect(row("roadmap").getAttribute("title"), "rule 4 is in the title too, and only there")
      .toBe("/Users/j/projects/roadmap.zettel — 4 threads open, none yours");
    expect(host.textContent).not.toContain("none yours");
  });

  // Rule 6 -- silence renders NOTHING, and the title is the bare path.
  test("a young quiet record has an empty lane and a plain title", () => {
    const { host } = paint({
      states: [{ record: "margin", waiting: false, reason: { rule: "silent" } }],
    });
    expect(host.querySelector(".documents-row-state")).toBeNull();
    const row = host.querySelector<HTMLElement>("#documents-results .documents-row[data-document-name='margin']")!;
    expect(row.querySelector(".documents-row-lane")?.textContent).toBe("");
    expect(row.getAttribute("title")).toBe("/Users/j/notes/margin.zettel");
  });

  // §9 -- PHASE TWO CANNOT BREAK PHASE ONE. With the state endpoint erroring, the list still
  // renders complete and navigable. This is the failure the two-phase design exists to survive.
  test("a failed state fetch leaves a complete, navigable shelf", () => {
    const { host } = paint({
      stateError: "http://x answered 503 for the shelf's state. The shelf's state is unknown, not empty.",
    });
    expect(rows(host)).toHaveLength(shelf.length);
    expect(host.querySelector(".documents-band")).toBeNull();
    expect(host.querySelectorAll(".documents-row-state")).toHaveLength(0);
    // ...and it SAYS so, rather than looking like a shelf where nothing is owed.
    expect(host.textContent).toContain("unknown, not empty");
  });

  // A record the sweep could not read must not borrow rule 5's calm.
  test("an unreadable record says so on its own row's title", () => {
    const { host } = paint({
      states: [{ record: "margin", waiting: false, reason: { rule: "unknown", detail: "base.json is not JSON" } }],
    });
    const row = host.querySelector<HTMLElement>("#documents-results .documents-row[data-document-name='margin']")!;
    expect(row.getAttribute("title")).toContain("could not be read");
    expect(row.getAttribute("title")).not.toContain("quiet");
  });

  // A record with no state entry yet -- phase two still in flight -- renders as an ordinary row.
  // This is the DEFAULT state of every row for the first moments of every page load.
  test("a record the state has not arrived for yet renders without a second line", () => {
    const { host } = paint({ states: [] });
    expect(rows(host)).toHaveLength(shelf.length);
    expect(host.querySelectorAll(".documents-row-state")).toHaveLength(0);
  });

  // FIX ROUND 2, FINDING F1. The band is a SIBLING of `#documents-results[role="listbox"]`, drawn
  // BEFORE it in document order (§3) -- so a record that is both banded and the arrow-key-active
  // one used to draw TWO `.documents-row.is-active` elements for one caret position, and
  // `scrollIntoView` (keyed only on `.documents-row`) found the band's copy first and scrolled
  // there instead of following the caret. Every OTHER arrow-key test in this file runs with
  // `states` unset, which is exactly why this stayed invisible until a shelf carried both at once.
  test("a banded record that is also the arrow-key-active one draws exactly one active row, inside the list", () => {
    // `margin` is `navigable[0]` at rest (no query typed, no `current`), so it is `activeName`
    // with no keypress required -- and it is also the sole entry in the fixture's `states`.
    const { host } = paint({
      states: [{ record: "margin", waiting: true, reason: { rule: "owed", count: 1, counterpart: "advisor/claude", others: 0 } }],
    });
    act(() => { host.querySelector<HTMLButtonElement>(".documents-band-fold")!.click(); });
    expect(host.querySelector(".documents-band .documents-row[data-document-name='margin']"))
      .not.toBeNull();

    const active = [...host.querySelectorAll(".documents-row.is-active")];
    expect(active.map((el) => (el as HTMLElement).dataset["documentName"])).toEqual(["margin"]);

    const results = host.querySelector("#documents-results");
    expect(results?.contains(active[0]!), "the active row must live inside the listbox, not the band")
      .toBe(true);
  });

  // Same root cause, the OTHER attribute it corrupted: the currently-open record, when also
  // owed, used to hand two elements `aria-current="page"` -- one in the band (no role there to
  // begin with, but the attribute doesn't care about role) and one in the list.
  test("a banded record that is also the open one draws exactly one aria-current=\"page\", inside the list", () => {
    const { host } = paint({
      current: "margin",
      states: [{ record: "margin", waiting: true, reason: { rule: "owed", count: 1, counterpart: "advisor/claude", others: 0 } }],
    });
    act(() => { host.querySelector<HTMLButtonElement>(".documents-band-fold")!.click(); });
    expect(host.querySelector(".documents-band .documents-row[data-document-name='margin']"))
      .not.toBeNull();

    const current = [...host.querySelectorAll('[aria-current="page"]')];
    expect(current.map((el) => (el as HTMLElement).dataset["documentName"])).toEqual(["margin"]);

    const results = host.querySelector("#documents-results");
    expect(results?.contains(current[0]!), "the current row must live inside the listbox, not the band")
      .toBe(true);
  });

  // THE OTHER HALF OF F1, GATED SEPARATELY (whole-branch re-review, 2026-09-01). The render fix
  // above -- band rows withholding `active`/`current` -- does not, on its own, prove the scroll
  // effect's query is scoped. jsdom does not implement `scrollIntoView` at all, so nothing in this
  // file has ever observed which element it is called on; a reviewer independently reverted ONLY
  // the `useEffect`'s query (back to the bare `.documents-row`, leaving the render fix in place)
  // and both tests above still passed, because neither one touches `scrollIntoView`. This test is
  // the gate that catches exactly that regression: it stubs `Element.prototype.scrollIntoView`
  // to record which element it was called on, and asserts that element lives inside
  // `#documents-results` -- not merely that a call happened, and not merely that the recorded
  // element's name is "margin", because the band's copy carries that same name and a
  // name-only assertion would pass against the very bug this exists to catch.
  test("the scroll target for the arrow-key-active record is the list's row, not the band's", () => {
    const calls: HTMLElement[] = [];
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: HTMLElement): void { calls.push(this); };
    try {
      // `margin` is `navigable[0]` at rest, so it is `activeName` with no keypress required --
      // and it is also the sole entry in the fixture's `states`, so the band renders a second
      // copy of it, first in DOM order (§3), which is the whole shape this bug needs. Wrapped in
      // `act` so the mount effect (a plain `useEffect`, flushed asynchronously by default) has
      // actually run by the time the assertions below read `calls`.
      let host: HTMLElement | undefined;
      act(() => {
        host = paint({
          find: true,
          states: [
            { record: "margin", waiting: true, reason: { rule: "owed", count: 1, counterpart: "advisor/claude", others: 0 } },
            { record: "roadmap", waiting: true, reason: { rule: "owed", count: 1, counterpart: "advisor/claude", others: 0 } },
          ],
        }).host;
      });
      // THE BAND FOLDS NOW (spec 2026-09-02 §2.3), so its copies are not in the DOM at mount.
      // Open it, then MOVE the caret: the effect re-runs with the band's copy of `roadmap`
      // standing first in document order, which is the exact shape the bug needed.
      act(() => { host!.querySelector<HTMLButtonElement>(".documents-band-fold")!.click(); });
      expect(host!.querySelector(".documents-band .documents-row[data-document-name='roadmap']"))
        .not.toBeNull();
      calls.length = 0;
      const input = host!.querySelector<HTMLInputElement>(".documents-query")!;
      act(() => {
        input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
      });

      // SCOPED TO THIS TEST'S OWN HOST, DELIBERATELY. `act` flushes preact's WHOLE pending effect
      // queue, not just the one scheduled by the calls above -- other tests in this file mount
      // via `paint()` without an `act` wrapper of their own, so their mount effects can still be
      // backlogged and get swept up in the same flush, calling the stub on elements that belong
      // to earlier tests' (possibly detached) trees. `host` is a fresh element this test alone
      // created, so filtering by containment isolates this test's own call regardless of that
      // backlog, without depending on call ORDER or COUNT across the whole file.
      const withinThisMount = calls.filter((el) => host!.contains(el));
      expect(withinThisMount.length, "the move must call scrollIntoView exactly once").toBe(1);
      expect(withinThisMount[0]!.dataset["documentName"]).toBe("roadmap");
      const results = host!.querySelector("#documents-results");
      expect(results?.contains(withinThisMount[0]!), "scrollIntoView must be called on the list's row, not the band's")
        .toBe(true);
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });
});
