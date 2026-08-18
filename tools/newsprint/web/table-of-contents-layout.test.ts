import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "vitest";

const css = readFileSync(resolve(process.cwd(), "tools/newsprint/web/newsprint.css"), "utf8");

test("contents always occupies the sticky left gutter", () => {
  expect(css).toMatch(/#contents\s*\{[^}]*position: sticky;[^}]*height: 0;[^}]*transform: translateX\(calc\(-100%/s);
  expect(css).toMatch(/@media \(max-width: 759px\)[\s\S]*#contents\s*\{[^}]*transform: translateX\(calc\(-100%/);
});

test("compact contents is one section line per accessible native link", () => {
  const wideStart = css.indexOf("@media (min-width: 72rem)");
  const compactRules = css.slice(0, wideStart);
  expect(compactRules).toMatch(/\.contents-link::before\s*\{[^}]*height: 2px;/s);
  expect(compactRules).toMatch(/\.contents-link-label\s*\{[^}]*opacity: 0;/s);
  expect(compactRules).toMatch(/\.contents-link:(?:hover|focus-visible)[^}]*\.contents-link-label[^}]*\{[^}]*opacity: 1;/s);
  const lineRule = /\.contents-link::before\s*\{([^}]*)\}/s.exec(compactRules)?.[1] ?? "";
  expect(lineRule).toMatch(/background:\s*rgb\(var\(--ink-soft-rgb\)/);
  expect(lineRule).not.toMatch(/--accent-rgb/);
  expect(compactRules).toMatch(/\.contents-link:(?:hover|focus-visible)::before\s*\{[^}]*background:\s*var\(--ink\)/s);
});

test("native contents links suppress browser link chrome", () => {
  const linkRule = /\.contents-link\s*\{([^}]*)\}/s.exec(css)?.[1] ?? "";
  expect(linkRule).toMatch(/box-sizing:\s*border-box;/);
  expect(linkRule).toMatch(/color:\s*inherit;/);
  expect(linkRule).toMatch(/text-decoration:\s*none;/);
});

test("wide contents is only the serif title list, with compact chrome removed", () => {
  const wideRules = css.slice(css.indexOf("@media (min-width: 72rem)"));
  expect(wideRules).toMatch(
    /\.contents-list\s*\{[^}]*display:\s*block;[^}]*line-height:\s*1em;/s,
  );
  expect(wideRules).toMatch(/\.contents-link\s*\{[^}]*padding:\s*0\.28rem 0\.4rem;/s);
  // NO LONGER SCOPED TO A CLOSED DOCK. The outline shrank into dashes when the pane opened,
  // because the rail moved into this lane and it had to get out of the way; the rail is gone, so
  // width is the only condition. The rule itself is unchanged -- what it is conditional ON is.
  expect(wideRules).toMatch(/\.contents-link-label\s*\{[^}]*position: static;[^}]*font-size:/s);
  // NARROW ON PURPOSE: `wideRules` runs to the end of the sheet, where `body.is-dock-open` is
  // still the dock's own width reservation and must stay. What may not come back is an OUTLINE
  // rule conditional on it -- so this looks at selectors naming `.contents`, not at the string.
  const dockScopedOutline = [...wideRules.matchAll(/^[^{}\n]*\.contents[^{}\n]*\{/gm)]
    .map((m) => m[0])
    .filter((selector) => selector.includes("is-dock-open"));
  expect(dockScopedOutline, "the outline must not depend on whether a pane is open").toEqual([]);
  expect(wideRules).toMatch(/\.contents-link-label\s*\{[^}]*font-size:\s*0\.72rem;[^}]*line-height:\s*1\.3;/s);
  expect(wideRules).toMatch(/\.contents-link::before\s*\{ display: none; \}/);
  expect(css).not.toMatch(/\.contents-(?:summary|count|sidebar-heading)/);
});

test("expanded contents uses the same compact inset rhythm as the other navigation occupant", () => {
  const wideRules = css.slice(css.indexOf("@media (min-width: 72rem)"));
  expect(css).not.toMatch(/\.contents-heading/);
  expect(wideRules).toMatch(
    /\.contents-list\s*\{[^}]*box-sizing:\s*border-box;[^}]*padding:\s*0\.55rem 0\.9rem 1\.2rem;/s,
  );
  expect(wideRules).toMatch(/\.contents-link-label\s*\{[^}]*font-size:\s*0\.72rem;[^}]*line-height:\s*1\.3;/s);
  expect(wideRules).toMatch(/\.contents-link\s*\{[^}]*padding:\s*0\.28rem 0\.4rem;/s);
});

test("contents, the document measure, and the documents drawer animate as one left-side change", () => {
  expect(css).toMatch(/#contents\s*\{[^}]*transition:[^}]*opacity[^}]*transform/s);
  expect(css).toMatch(/#left-pane\s*\{[^}]*transform:\s*translate3d\(-100%,\s*0,\s*0\)[^}]*transition:[^}]*transform/s);
  expect(css).toMatch(/body\.is-left-open #left-pane\s*\{[^}]*transform:\s*translate3d\(0,\s*0,\s*0\)/s);
  expect(css).toMatch(/body\.is-left-open #contents\s*\{[^}]*opacity:\s*0;[^}]*pointer-events:\s*none;/s);
  expect(css).toMatch(/\.measure\s*\{[^}]*transition:[^}]*padding-left/s);
});

test("the fold control stays visible and reachable in both directions", () => {
  const toggle = /\n#contents-toggle\s*\{([^}]*)\}/s.exec(css)?.[1] ?? "";
  expect(toggle).toMatch(/left:\s*max\(/s);
  expect(toggle).toMatch(/opacity:\s*0\.72/);
  expect(css).not.toMatch(/\.measure:hover ~ #contents-toggle/);
});

test("pointer resizing is direct rather than easing the outline toward the cursor", () => {
  expect(css).toMatch(/body\.is-resizing-left-pane\s*\{[^}]*transition:\s*none;/s);
  expect(css).toMatch(
    /body\.is-resizing-left-pane \.measure,[^}]*body\.is-resizing-left-pane #contents,[^}]*body\.is-resizing-left-pane #contents-toggle\s*\{[^}]*transition:\s*none;/s,
  );
});

test("the same resize edge serves the contents and document-navigation occupants", () => {
  const resize = /#contents-resize\s*\{([^}]*)\}/s.exec(css)?.[1] ?? "";
  const documentsOpen = /body\.is-left-open\s*\{([^}]*)\}/s.exec(css)?.[1] ?? "";
  const documentMeasure = /body\.is-left-open \.measure\s*\{([^}]*)\}/s.exec(css)?.[1] ?? "";
  expect(resize).toMatch(/left:\s*calc\(var\(--left-visible-width/);
  expect(resize).toMatch(/z-index:\s*23;/);
  expect(documentsOpen).toMatch(/--left-outline-width:\s*0px;/);
  expect(documentsOpen).toMatch(/--left-visible-width:\s*min\(var\(--left-pane-width/);
  expect(documentMeasure).toMatch(/padding-left:\s*var\(--measure-xpad\);/);
  expect(css).not.toMatch(/body\.is-left-open #contents-resize\s*\{[^}]*pointer-events:\s*none/s);
  expect(css).toMatch(
    /@media \(max-width: 72rem\)\s*\{[^}]*body:not\(\.is-left-open\) #contents-resize[^}]*display:\s*none;/s,
  );
});

test("collapsing contents removes its miniature outline and its geometry entirely", () => {
  const collapsed = /body\.is-left-collapsed\s*\{([^}]*)\}/s.exec(css)?.[1] ?? "";
  const contents = /body\.is-left-collapsed #contents\s*\{([^}]*)\}/s.exec(css)?.[1] ?? "";
  const resize = /body\.is-left-collapsed:not\(\.is-left-open\) #contents-resize\s*\{([^}]*)\}/s
    .exec(css)?.[1] ?? "";
  expect(collapsed).toMatch(/--left-outline-width:\s*0px;/);
  expect(contents).toMatch(/display:\s*none;/);
  expect(resize).toMatch(/display:\s*none;/);
  expect(css).toMatch(
    /@media \(max-width: 759px\)[\s\S]*body\.is-left-collapsed \.measure\s*\{[^}]*padding-left:\s*var\(--measure-xpad\);/,
  );
});

test("wide contents makes vertical overflow explicit", () => {
  const wideRules = css.slice(css.indexOf("@media (min-width: 72rem)"));
  expect(wideRules).toMatch(/\.contents-scroll-cues\s*\{[^}]*display:\s*flex;/s);
  expect(wideRules).toMatch(/\.contents-scroll-cue-later\s*\{[^}]*margin-left:\s*auto;/s);
  expect(wideRules).toMatch(/\.contents-scroll-cues\[hidden\][^}]*\{\s*display:\s*none;/s);
});
