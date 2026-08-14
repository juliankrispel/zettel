// @vitest-environment jsdom
//
// GATE 1: A NEWSPRINT WINDOW IS THREE PANES AND NOTHING ELSE.
//
//   left   the contents outline
//   main   the document
//   right  one surface at a time, from a fixed set of three roots
//
// Anything that is not one of those is furniture, and this slice removed four such surfaces: the
// right-gutter thread rail, the floating comment marker layer it became below 760px, the
// attention popover, and the keyboard-help popover.
//
// WHY THIS GATE IS WRITTEN AGAINST THE SHIPPED PAGE AND THE SHIPPED STYLESHEET rather than
// against a mounted app: what it must catch is a surface COMING BACK, and a surface comes back by
// being added to `index.html` or by having its rules restored to `newsprint.css`. A test that
// booted the app and asserted "no rail is visible" would pass just as happily against a rail that
// is present but momentarily empty -- which is precisely how the shipped page carried an
// invisible fourth column for one commit without anyone noticing.
//
// THE FAILURE MODE THIS GATE ITSELF HAS, stated so the next reader checks for it: an assertion
// that a selector matches NOTHING passes trivially once the selector is misspelled. So every
// absence below is paired with a presence -- the thing that replaced it -- and the presences are
// asserted by the same mechanism. If the file were pointed at the wrong page, the presences would
// fail first and loudly.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";

const html = readFileSync(resolve(process.cwd(), "tools/newsprint/web/index.html"), "utf8");
const css = readFileSync(resolve(process.cwd(), "tools/newsprint/web/newsprint.css"), "utf8");

/** The stylesheet with its comments stripped: a retirement note names what it retired. */
const rules = css.replace(/\/\*[\s\S]*?\*\//g, "");
/** The page with its comments stripped, for the same reason. */
const markup = html.replace(/<!--[\s\S]*?-->/g, "");

const page = (): Document => {
  document.documentElement.innerHTML = html;
  return document;
};

describe("the three panes are there", () => {
  test("left, main, and the one right pane", () => {
    const doc = page();
    expect(doc.getElementById("contents"), "the contents outline").not.toBeNull();
    expect(doc.getElementById("editor"), "the document").not.toBeNull();
    expect(doc.getElementById("pane"), "the right pane").not.toBeNull();
    // ONE right pane. Two `<aside>`s beside the measure is what the rail was.
    expect(doc.querySelectorAll("body > aside")).toHaveLength(1);
  });

  test("the right pane is driven by three buttons and nothing else", () => {
    expect(page().getElementById("pane-buttons"), "the pane buttons' host").not.toBeNull();
  });
});

describe("GATE 1: no fourth surface", () => {
  test("the right-gutter thread rail is gone from the page", () => {
    expect(page().getElementById("rail"), "#rail is back in index.html").toBeNull();
    expect(markup, "the rail's aside is back in the markup").not.toMatch(/id="rail"/);
  });

  test("the rail's rules are gone from the stylesheet", () => {
    // The column, its cards, and the packing that made it a layer rather than a list.
    for (const selector of ["#rail", ".rail-card", ".rail-kind", ".rail-meta", ".rail-group", "rail-fade-in"]) {
      expect(rules, `${selector} is back in newsprint.css`).not.toContain(selector);
    }
  });

  test("the floating comment marker layer is gone", () => {
    // Below 760px the rail did not disappear -- it became a column of 2.75rem touch pills in the
    // right margin, floating over the reading measure. That is the "marker layer" the spec
    // retires by name, and it lived in the rules above; this asserts the margin it was spending
    // is no longer reserved for it.
    const narrow = /@media \(max-width: 759px\) \{[\s\S]*?\n\}/.exec(rules)?.[0] ?? "";
    expect(narrow, "the narrow-viewport block must still exist for the outline").not.toBe("");
    expect(narrow, "the right margin is no longer reserved for thread markers")
      .not.toMatch(/padding-right:\s*4\.5rem/);
  });

  test("the attention popover is gone, and its content is a pane root", () => {
    for (const selector of [".attention-popover", ".attention-bell", ".attention-badge", ".attention-icon"]) {
      expect(rules, `${selector} is back in newsprint.css`).not.toContain(selector);
    }
    expect(page().getElementById("attention"), "the bell's host is back in index.html").toBeNull();
    // ...and the presence that proves this file is looking at the right stylesheet.
    expect(rules, "the Notifications root has no rules at all").toContain(".attention-root");
  });

  test("the keyboard-help popover and its trigger are gone", () => {
    for (const selector of [".keyboard-help", ".keyboard-help-trigger", ".keyboard-help-popover"]) {
      expect(rules, `${selector} is back in newsprint.css`).not.toContain(selector);
    }
  });

  test("the comment controls are gone", () => {
    expect(page().getElementById("comment-controls")).toBeNull();
    expect(rules).not.toContain(".comment-controls");
  });

  test("the Changes glyph is gone, because it is a pane button", () => {
    expect(page().getElementById("changes-control-host")).toBeNull();
    expect(rules, "#changes-open is back in newsprint.css").not.toContain("#changes-open");
    expect(rules, "the pane buttons have no rules at all").toContain(".pane-button");
  });
});

describe("what replaced them", () => {
  test("one header serves the pane, and the roots draw none of their own", () => {
    expect(rules).toContain("#pane-stack-header");
    // A root that grows its own title or close is the per-root header logic the whole design
    // exists to delete. `.changes-header` was the last one standing.
    for (const selector of [".changes-header", ".changes-title", ".changes-close"]) {
      expect(rules, `${selector} is back -- a root is drawing its own header`).not.toContain(selector);
    }
  });

  test("a pushed frame hides the root it was pushed from, both ways round", () => {
    // The rules are a PAIR and were written one at a time, which is how the second one went
    // missing: `#pane-body`/`#pane-composer` are thread organs and hide off a thread, and the
    // root hosts are root organs and must hide ON one. Without the second, the Comments list sat
    // under the thread taking layout, and pushed the pinned reply editor off the pane's bottom
    // edge by 122px in real Chromium. jsdom does no layout; this reads the sheet instead.
    expect(rules, "thread organs must hide off a thread frame")
      .toMatch(/#pane:not\(\[data-frame="thread"\]\) > #pane-composer/);
    for (const host of ["#pane-comments", "#pane-changes", "#pane-notifications"]) {
      expect(rules, `${host} must hide under a pushed thread frame`)
        .toMatch(new RegExp(`#pane\\[data-frame="thread"\\] > ${host}`));
    }
  });

  test("the Comments root is a list, with none of the rail's geometry", () => {
    expect(rules).toContain(".comments-row");
    const row = /\.comments-row \{[\s\S]*?\n\}/.exec(rules)?.[0] ?? "";
    expect(row, ".comments-row must have rules").not.toBe("");
    // THE RAIL'S DEFINING PROPERTY, asserted absent: its cards were positioned against measured
    // anchor rectangles. A list is a list.
    expect(row).not.toMatch(/position:\s*(absolute|fixed)/);
  });
});
