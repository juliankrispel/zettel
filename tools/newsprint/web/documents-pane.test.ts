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
import { describe, expect, test } from "vitest";
import type { ShelfDocument } from "./documents.ts";
import {
  clearDocumentsPane,
  DOCUMENTS_HOST_ID,
  documentsPaneHost,
  renderDocumentsPane,
  type DocumentsPaneState,
} from "./documents-pane.tsx";

const shelf: readonly ShelfDocument[] = [
  { name: "margin", path: "/Users/j/notes/margin.zettel", root: "/Users/j/notes" },
  { name: "roadmap", path: "/Users/j/projects/roadmap.zettel", root: "/Users/j/projects" },
  { name: "notes/margin", path: "/Users/j/notes/archive/margin.zettel", root: "/Users/j/notes" },
];

const stateOf = (over: Partial<DocumentsPaneState> = {}): DocumentsPaneState => ({
  docs: over.docs ?? shelf,
  current: over.current ?? null,
  loading: over.loading ?? false,
  ...(over.error === undefined ? {} : { error: over.error }),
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
  test("documents are grouped under the configured roots that own them", () => {
    const { host } = paint();
    const groups = [...host.querySelectorAll<HTMLElement>(".documents-group")];
    expect(groups).toHaveLength(2);
    expect(groups.map((group) => group.querySelector(".documents-root")?.textContent)).toEqual([
      "/Users/j/notes",
      "/Users/j/projects",
    ]);
    expect(groups.map((group) => [...group.querySelectorAll(".documents-row")].map((row) => row.textContent)))
      .toEqual([["margin", "notes/margin"], ["roadmap"]]);
  });

  test("the drawer uses the same back-title header grammar as the rest of Newsprint", () => {
    const { host } = paint();
    expect(host.querySelector(".documents-back")?.getAttribute("aria-label")).toBe("Back to contents");
    expect(host.querySelector(".documents-title")?.textContent).toBe("Documents");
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
    const links = [...host.querySelectorAll<HTMLAnchorElement>("a.documents-row")];
    expect(links.map((a) => a.getAttribute("href"))).toEqual([
      "/my%20notes/",
      "/Users/j/deep/margin/",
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
    expect(current[0]!.textContent).toBe("roadmap");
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
  });

  expect([...host.querySelectorAll<HTMLAnchorElement>("a.documents-row")].map((a) => a.getAttribute("href")))
    .toEqual(["/other/?as=julian", "/notes/margin/?as=julian"]);
});

test("with no query there is nothing to carry, and no stray question mark", () => {
  const host = document.createElement("div");
  document.body.append(host);
  renderDocumentsPane(host, {
    docs: [{ name: "other", path: "/tmp/other.zettel", root: "/tmp" }],
    current: null,
    loading: false,
  });
  expect(host.querySelector("a.documents-row")?.getAttribute("href")).toBe("/other/");
});
