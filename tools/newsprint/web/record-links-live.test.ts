// @vitest-environment jsdom
// tools/newsprint/web/record-links-live.test.ts
//
// TASK 10's OWN GATE. Every earlier test stopped at a seam: record-links.test.ts proves
// `recordLinkDecorations` composed with `project`/`render`, record-links-adapter.test.ts proves
// hover/click against a bare `<span>` a test built by hand, backlinks-view.test.ts proves
// `BacklinksFoot` as a pure function of props. None of them proves what a reader actually sees:
// a REAL document, mounted through the SAME assembly main.ts uses (`mountConversation`,
// boot.ts), with the adapter wired on top of it, read against the ACTUAL stylesheet.
//
// Assertion (1) below is the one no earlier test could make. `recordLinkDecorations` running
// against a live shelf and emitting real classes is exactly the bug this task exists to fix if
// nothing styles those classes -- a class nothing styles is invisible, and every earlier task's
// tests stayed green while that was true. Reading `newsprint.css`'s own text (the same pattern
// theme-css.test.ts already uses) is what closes that gap.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test, vi } from "vitest";
import { doc, marker, text, pid } from "@zettel/model";
import { shelve } from "../../zettel-cli/src/shelf-names.ts";
import { mountConversation } from "./boot.ts";
import { installRecordLinks } from "./record-links-adapter.ts";
import { createBacklinksFootPresenter } from "./backlinks-foot.ts";

const css = readFileSync(resolve(process.cwd(), "tools/newsprint/web/newsprint.css"), "utf8");

// One resolving name, one dangling name, one ambiguous name -- the same shelf record-links.test.ts
// and record-links-adapter.test.ts already use, so this fixture means the same three things
// every other test in this slice means by them.
const shelf = shelve(["/r/margin.zettel", "/r/left/dup.zettel", "/r/right/dup.zettel"]);

// The seat this page is opened with, carried onto every backlink row (see backlinks-view.tsx).
const SEAT = "?as=julian";

const mountFixture = () => {
  const seed = doc(
    marker(pid("julian", 0), "paragraph"),
    text(pid("julian", 1), "see [[margin]] and [[nowhere]] and [[dup]]"),
  );
  const editorHost = document.createElement("div");
  document.body.append(editorHost);
  const editor = mountConversation({ agent: "julian", doc: seed, editorHost, shelf });
  const navigate = vi.fn();
  const offerCreate = vi.fn();
  const detach = installRecordLinks(editorHost, { shelf: () => shelf, navigate, offerCreate });
  return {
    editorHost,
    navigate,
    offerCreate,
    teardown: () => {
      detach();
      editor.destroy();
      editorHost.remove();
    },
  };
};

test("GATE 1: a mounted document produces all three classes, AND the stylesheet styles each one", () => {
  const { editorHost, teardown } = mountFixture();
  try {
    expect(editorHost.querySelector(".record-link")).not.toBeNull();
    expect(editorHost.querySelector(".record-link-dangling")).not.toBeNull();
    expect(editorHost.querySelector(".record-link-ambiguous")).not.toBeNull();

    // A class nothing styles is invisible. This is the assertion no earlier test could make --
    // every one of them stopped at "the class is on the element", never "and something paints
    // it". Matched against the real newsprint.css text, the same pattern theme-css.test.ts uses.
    expect(css).toMatch(/\.record-link\s*\{/);
    expect(css).toMatch(/\.record-link-dangling\s*\{/);
    expect(css).toMatch(/\.record-link-ambiguous\s*\{/);

    // Not on colour alone: each state's own rule carries a distinct underline STYLE, so a reader
    // who cannot tell the inks apart still sees three different lines.
    expect(css).toMatch(/\.record-link\s*\{[^}]*text-decoration:\s*underline;/s);
    expect(css).toMatch(/\.record-link-dangling\s*\{[^}]*text-decoration:\s*underline dotted;/s);
    expect(css).toMatch(/\.record-link-ambiguous\s*\{[^}]*text-decoration:\s*underline dashed;/s);
  } finally {
    teardown();
  }
});

test("GATE 2: hovering a resolved link titles it; hovering a dangling one says no record answers", () => {
  const { editorHost, teardown } = mountFixture();
  try {
    const resolved = editorHost.querySelector<HTMLElement>(".record-link")!;
    resolved.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    expect(resolved.title).toContain("margin");

    const dangling = editorHost.querySelector<HTMLElement>(".record-link-dangling")!;
    dangling.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    expect(dangling.title).toMatch(/no record by this name/i);
  } finally {
    teardown();
  }
});

test("GATE 3: clicking a mounted dangling link opens the offer and creates nothing", () => {
  const { editorHost, navigate, offerCreate, teardown } = mountFixture();
  try {
    const before = editorHost.innerHTML;
    editorHost.querySelector<HTMLElement>(".record-link-dangling")!.click();
    expect(offerCreate).toHaveBeenCalledTimes(1);
    expect(offerCreate.mock.calls[0]![0]).toMatchObject({ name: "nowhere", sameNamedFile: null });
    expect(navigate).not.toHaveBeenCalled();
    // Nothing was created: the mounted document is byte-identical to before the click. The
    // adapter's job ends at the offer (record-links-adapter.ts's own doc comment).
    expect(editorHost.innerHTML).toBe(before);
  } finally {
    teardown();
  }
});

test("GATE 4: clicking a mounted ambiguous link does nothing", () => {
  const { editorHost, navigate, offerCreate, teardown } = mountFixture();
  try {
    const before = editorHost.innerHTML;
    editorHost.querySelector<HTMLElement>(".record-link-ambiguous")!.click();
    expect(navigate).not.toHaveBeenCalled();
    expect(offerCreate).not.toHaveBeenCalled();
    expect(editorHost.innerHTML).toBe(before);
  } finally {
    teardown();
  }
});

// ---- The coalesced span: two links, one element ------------------------------------------
//
// NOT A HYPOTHETICAL, AND NOT A RENDERER BUG. `buildClassAt`/`mergeInline` merge adjacent runs
// that share a class string, and render-decoration.test.ts pins that as CORRECT. So two adjacent
// links with the same outcome are one `<span>` by design, and any consumer that assumes one span
// holds one link is wrong on a document a person can type in one keystroke run.
//
// The adapter's private `/^\[\[(.*)\]\]$/su` matched that whole span greedily and produced the
// name `margin]][[other` -- a hover reading "no record by this name" about two names that BOTH
// resolve, and a click offering to create a record nobody typed.
const mountAdjacent = () => {
  const seed = doc(
    marker(pid("julian", 0), "paragraph"),
    text(pid("julian", 1), "run them together: [[margin]][[margin]] like that"),
  );
  const editorHost = document.createElement("div");
  document.body.append(editorHost);
  const editor = mountConversation({ agent: "julian", doc: seed, editorHost, shelf });
  const navigate = vi.fn();
  const offerCreate = vi.fn();
  const detach = installRecordLinks(editorHost, { shelf: () => shelf, navigate, offerCreate });
  return { editorHost, navigate, offerCreate, teardown: () => { detach(); editor.destroy(); editorHost.remove(); } };
};

test("two adjacent links really do render as ONE span — the premise of the gate below", () => {
  const { editorHost, teardown } = mountAdjacent();
  try {
    const spans = editorHost.querySelectorAll<HTMLElement>(".record-link");
    // If this ever becomes 2, the renderer stopped coalescing and the gate below is guarding a
    // corpse. Assert the premise so that discovery is a failure here, not a silent pass there.
    expect(spans.length).toBe(1);
    expect(spans[0]!.textContent).toBe("[[margin]][[margin]]");
  } finally { teardown(); }
});

test("a coalesced span INVENTS NO NAME: no click offers to create a name nobody typed", () => {
  const { editorHost, navigate, offerCreate, teardown } = mountAdjacent();
  try {
    editorHost.querySelector<HTMLElement>(".record-link")!.click();
    // The old code called offerCreate({name: "margin]][[margin", ...}) here. Refusing is the
    // whole fix: absence refuses, it never substitutes.
    expect(offerCreate).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  } finally { teardown(); }
});

test("a coalesced span SAYS SO on hover, rather than lying about one name or saying nothing", () => {
  const { editorHost, teardown } = mountAdjacent();
  try {
    const span = editorHost.querySelector<HTMLElement>(".record-link")!;
    span.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    expect(span.title).toMatch(/2 record links/);
    // The specific lie the old code told: a name that resolves, reported as unknown.
    expect(span.title).not.toMatch(/no record by this name/i);
  } finally { teardown(); }
});

test("GATE 5: backlinks arriving render the foot; zero backlinks render nothing", () => {
  const arrived = document.createElement("div");
  createBacklinksFootPresenter(arrived, SEAT).render([{ record: "source", handle: "h1", snippet: "cites [[target]] here" }]);
  expect(arrived.textContent).toContain("Referenced by");
  expect(arrived.textContent).toContain("source");

  const zero = document.createElement("div");
  createBacklinksFootPresenter(zero, SEAT).render([]);
  expect(zero.textContent).toBe("");
});

test("GATE 5 negative arm: a failed fetch renders nothing AND is distinguishable from zero", () => {
  const zero = document.createElement("div");
  createBacklinksFootPresenter(zero, SEAT).render([]);

  const failed = document.createElement("div");
  createBacklinksFootPresenter(failed, SEAT).render(null);

  // Both are visually empty -- that is the whole reason this arm exists to be checked.
  expect(failed.textContent).toBe("");
  expect(failed.textContent).toBe(zero.textContent);
  // But "asked and got zero" and "could not ask" are different facts, and stay inspectably
  // different even though they paint the same nothing (absence refuses; it never substitutes).
  expect(failed.dataset["backlinks"]).toBe("error");
  expect(zero.dataset["backlinks"]).toBe("ok");
  expect(failed.dataset["backlinks"]).not.toBe(zero.dataset["backlinks"]);
});
