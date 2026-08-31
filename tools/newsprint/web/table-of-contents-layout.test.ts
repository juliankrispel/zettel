import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "vitest";

const css = readFileSync(resolve(process.cwd(), "tools/newsprint/web/newsprint.css"), "utf8");
const html = readFileSync(resolve(process.cwd(), "tools/newsprint/web/index.html"), "utf8");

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

// FOLDING DOES NOT ANIMATE LAYOUT, and this gate used to require that it did.
//
// `.measure` and `body` both transitioned `padding-left` over 240ms, which animates LAYOUT: every
// frame of that quarter-second reflows the whole document. Measured in the browser on a 72-block
// record, one reflow costs 11.9ms against a 16.7ms frame budget -- seven tenths of every frame
// spent in layout before anything is painted. The owner reported it as "a delay", and it was one.
//
// The DRAWER keeps its animation and should: it is a `translate3d`, which the compositor moves
// without touching layout at all. That is the distinction this gate now draws, and it is the one
// that matters -- not "does the left side animate" but "does it animate something free".
test("the left side animates only what costs nothing to animate", () => {
  // Composited: the drawer slides.
  expect(css).toMatch(/#left-pane\s*\{[^}]*transform:\s*translate3d\(-100%,\s*0,\s*0\)[^}]*transition:[^}]*transform/s);
  expect(css).toMatch(/body\.is-left-open #left-pane\s*\{[^}]*transform:\s*translate3d\(0,\s*0,\s*0\)/s);
  expect(css).toMatch(/body\.is-left-open #contents\s*\{[^}]*opacity:\s*0;[^}]*pointer-events:\s*none;/s);

  // Layout: nothing. Neither of the two rules that reflow the document may transition.
  const measure = /^\.measure\s*\{[^}]*\}/mu.exec(css)?.[0] ?? "";
  expect(measure, "the measure needs its own rule").not.toBe("");
  expect(measure, "animating the measure's padding animates a reflow")
    .not.toMatch(/transition:[^;]*padding/);

  const bodyRule = /^body\s*\{[^}]*padding-left:\s*var\(--left-reserve\);[^}]*\}/mu.exec(css)?.[0] ?? "";
  expect(bodyRule, "the body's reserve rule").not.toBe("");
  expect(bodyRule).not.toMatch(/transition:[^;]*padding/);

  // The outline fades rather than sliding: its transform moved it across a gutter that now snaps,
  // so it arrived where the page had already been.
  const contents = /^#contents\s*\{[^}]*\}/mu.exec(css)?.[0] ?? "";
  expect(contents).toMatch(/transition:\s*opacity/);
  expect(contents, "no transform transition racing a snapped gutter").not.toMatch(/transition:[^;]*transform/);
});

test("the fold control is a tag on the shared edge, in both directions", () => {
  const toggle = /^#contents-toggle\s*\{[^}]*\}/mu.exec(css)?.[0] ?? "";
  expect(toggle, "the fold control needs its own rule").not.toBe("");

  // FASTENED TO THE BOUNDARY, not floated in the column. It used to sit at
  // `max(0.4rem, outlineWidth - 1.6rem)` -- a coordinate with no relationship to anything on
  // screen -- which put a bordered box inside the tick lane, where it landed ON a tick. Reading
  // the same edge `#contents-resize` reads is what makes a collision unconstructible rather than
  // merely unlikely.
  // `--outline-edge`, which is where the LINE is -- not where the grab strip's box starts. The
  // strip is 0.7rem wide with its hairline centred, so reading the strip's own origin put the
  // line a third of the way THROUGH the tag: a tab meant to hang off the edge, lying across it.
  expect(toggle).toMatch(/left:\s*var\(--outline-edge\)/);
  expect(css).toMatch(/--outline-edge:\s*calc\(var\(--outline-left\) \+ var\(--left-outline-width\)/);
  // And the tag must not ease toward an edge that has already moved.
  expect(toggle, "a tag detached from its edge for 240ms is the one thing it must not be")
    .not.toMatch(/transition:[^;]*left/);
  expect(css, "and no folded-state override reintroducing a second coordinate")
    .not.toMatch(/^body\.is-left-collapsed #contents-toggle\s*\{/mu);

  // ONE CONTOUR, NOT TWO OBJECTS. Three things make the tab read as the edge bulging rather than
  // as a chip stuck to it, and each was wrong once: no left border, the SAME ink and weight as
  // the hairline (it was a lighter grey, which the eye reads as a second object), and a 1px pull
  // so the tab's left boundary covers the line's own pixel instead of running parallel to it.
  expect(toggle).toMatch(/border-left:\s*none/);
  expect(toggle).toMatch(/border:\s*1px solid rgb\(var\(--ink-soft-rgb\) \/ 0\.28\)/);
  expect(toggle).toMatch(/transform:\s*translateX\(-1px\)/);
  const edge = /^#contents-resize::after\s*\{[^}]*\}/mu.exec(css)?.[0] ?? "";
  expect(edge, "and the line's own ink is the value the tab must match")
    .toMatch(/rgb\(var\(--ink-soft-rgb\) \/ 0\.28\)/);

  // ONE OUTLINE, and this is the number that decides it. Under the edge's own stacking (23) the
  // hairline painted straight across the tab's open left side, so the contour read as two things
  // overlapping. Over it, the tab's ground masks the line across its height and the path is
  // continuous: down the edge, out around the tab, back to the edge.
  const strip = /^#contents-resize\s*\{[^}]*\}/mu.exec(css)?.[0] ?? "";
  const zOf = (rule: string): number =>
    Number.parseInt(/z-index:\s*(\d+)/.exec(rule)?.[1] ?? "0", 10);
  expect(zOf(toggle), "the tab must mask the line, not be masked by it")
    .toBeGreaterThan(zOf(strip));
});

// AN ICON, NOT A CHARACTER. `‹` is a typographic glyph: it inherits the page's font -- a serif
// here -- sits on a text baseline, and is drawn at whatever weight that face gives it. A path is
// the same mark in every face and can be centred on the tab rather than on a baseline.
test("the fold's mark is drawn, not typed", () => {
  expect(html, "no glyph left in the markup").not.toMatch(/<span[^>]*>\s*[‹›]\s*<\/span>/);
  expect(html).toMatch(/<svg class="contents-toggle-icon"/);
  expect(css).toMatch(/\.contents-toggle-icon\s*\{[^}]*stroke:\s*currentColor/s);
  // It turns with the state, and the rule must name the icon -- the old one targeted `span`,
  // which the icon is not, so the chevron would point the wrong way in one of the two states.
  expect(css).toMatch(
    /#contents-toggle\[aria-expanded="false"\] \.contents-toggle-icon \{[^}]*rotate\(180deg\)/,
  );

  // Quiet at rest and answering the pointer by DARKENING, not by appearing -- after folding this
  // is a route back, and a route back that must be hovered to be found is not one.
  expect(css).toMatch(/#contents-toggle:hover,[\s\S]*?color:\s*var\(--ink\)/);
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
  // Positioned off `--outline-left`, not off `--left-visible-width`: the latter measures from the
  // viewport's left edge, and the outline does not start there -- it is a block at the measure's
  // content edge, translated left by its own width. The two agreed by accident until the fold got
  // a width of its own, and then the edge landed on the prose's first character.
  expect(resize).toMatch(/left:\s*calc\(var\(--outline-edge\) - 0\.35rem\)/);
  expect(resize).toMatch(/z-index:\s*23;/);
  expect(documentsOpen).toMatch(/--left-outline-width:\s*0px;/);
  expect(documentsOpen).toMatch(/--left-visible-width:\s*min\(var\(--left-pane-width/);
  expect(documentMeasure).toMatch(/padding-left:\s*var\(--measure-xpad\);/);
  expect(css).not.toMatch(/body\.is-left-open #contents-resize\s*\{[^}]*pointer-events:\s*none/s);
  expect(css).toMatch(
    /@media \(max-width: 72rem\)\s*\{[^}]*body:not\(\.is-left-open\) #contents-resize[^}]*display:\s*none;/s,
  );
});

// COLLAPSING KEEPS THE MINIATURE, and this test used to assert the opposite -- that folding
// "removes its miniature outline and its geometry entirely". It did, and that was the defect: a
// reader who folds the outline has stopped wanting to read seven titles while they write, not
// stopped wanting to know that section four is waiting on them. Folding now drops the WORDS and
// keeps the ticks and their activity dots, which is the only part that was answering a question.
// A BOUNDARY THAT APPEARS WHEN YOU TOUCH IT IS NOT A BOUNDARY. The shared edge painted nothing
// until hovered, because it was thought of purely as a resize handle. It is also the line between
// the navigation strip and the document, and without it the outline read as prose that had
// drifted left.
// THE GUTTER'S ARITHMETIC HAS ONE WRITER. `--zattrib-gap` and friends lived on `.measure`, where
// only `.measure` could read them -- so the outline's own left edge was a number three rules each
// worked out separately, and the folded chevron simply guessed at it and landed 100px off.
test("everything that lines up with the outline reads the same left edge", () => {
  expect(css).toMatch(/--measure-pad-left:\s*max\(/);
  expect(css).toMatch(/--outline-left:\s*calc\(/);
  // The measure no longer recomputes the max() it used to spell out inline.
  expect(css).toMatch(/@media \(min-width: 760px\) \{\s*\.measure \{ padding-left: var\(--measure-pad-left\); \}/);
  // The chevron is the rule that was guessing. It must derive, not assume -- and it now derives
  // the SAME edge the resize handle does, in both states, rather than a folded-state coordinate
  // of its own. See "the fold control is a tag on the shared edge".
  expect(css).toMatch(/#contents-toggle\s*\{[^}]*left:\s*var\(--outline-edge\)/s);
});

// A LIST YOU CAN SCAN, which is the only thing an outline is for. Measured on a real record:
// "Branches - threads within threads, and the address they create" ran to FIVE lines, and rows
// that are paragraphs are rows you read instead of scan. The drawings show one line because their
// headings are short; two is the honest generalisation.
test("an outline row is capped at two lines", () => {
  const rule = /body:not\(\.is-left-collapsed\) \.contents-link-label\s*\{[^}]*\}/su.exec(css)?.[0] ?? "";
  expect(rule, "the expanded label needs its own rule").not.toBe("");
  expect(rule).toMatch(/-webkit-line-clamp:\s*2;/);
  // The clamp only takes effect with all three of these; two of them alone silently do nothing,
  // which is the shape a decorative rule takes.
  expect(rule).toMatch(/display:\s*-webkit-box;/);
  expect(rule).toMatch(/-webkit-box-orient:\s*vertical;/);
  expect(rule).toMatch(/overflow:\s*hidden;/);
});

test("the outline's own label and its key belong to the unfolded form", () => {
  // Both are WORDS, and the folded rail's whole argument is that it has none.
  expect(css).toMatch(/^\.contents-band, \.contents-key \{ display: none; \}/mu);
  expect(css).toMatch(/body:not\(\.is-left-collapsed\) \.contents-band\s*\{[^}]*display:\s*block;/su);
  expect(css).toMatch(/body:not\(\.is-left-collapsed\) \.contents-key\s*\{[^}]*display:\s*flex;/su);
});

test("the shared edge is drawn at rest and answers the pointer", () => {
  const rest = /^#contents-resize::after\s*\{[^}]*\}/mu.exec(css)?.[0] ?? "";
  expect(rest, "the edge needs its own rule").not.toBe("");
  expect(rest, "a boundary is visible before it is reached for")
    .toMatch(/background:\s*rgb\(var\(--ink-soft-rgb\) \/ 0\.28\)/);
  // The handle still has somewhere to go, or making it visible would have cost the affordance.
  expect(css).toMatch(
    /#contents-resize:hover::after,[\s\S]*?#contents-resize::after \{ background: rgb\(var\(--accent-rgb\)/,
  );
});

test("collapsing contents keeps the ticks and drops only the words", () => {
  const collapsed = /body\.is-left-collapsed\s*\{([^}]*)\}/s.exec(css)?.[1] ?? "";
  const resize = /body\.is-left-collapsed:not\(\.is-left-open\) #contents-resize\s*\{([^}]*)\}/s
    .exec(css)?.[1] ?? "";

  // A width of its own, and not the responsive miniature's: that one is a verdict reached where
  // the lane is contested, this is a choice made where it is not.
  expect(collapsed).toMatch(/--left-outline-width:\s*var\(--contents-collapsed-width\);/);
  // `rem` is the fluid document scale here (`html` reaches 25px on a wide desk), so this strip
  // is nearer 73px than the 48 the number reads as. 4.5rem was the first attempt and drew a
  // 109px column, which is a pane rather than a rail.
  expect(css).toMatch(/--contents-collapsed-width:\s*3rem;/);

  // FOLDING GIVES THE ROOM BACK, which it did not for three builds. `--measure-pad-left` takes
  // the widest of three occupants and the attribution-lane arm won whether or not the outline was
  // there, so folding shrank the rail and moved the prose nowhere -- measured, 318px of blank
  // paper to the left of the folded ticks. The folded gutter is the fold plus its gap, and
  // nothing else.
  expect(collapsed, "the fold must restate the gutter, not inherit it")
    .toMatch(/--measure-pad-left:\s*max\(/s);
  expect(collapsed, "and must not keep reserving the lane it is not using")
    .not.toMatch(/--zattrib-lane/);
  // AND IT LEAVES AN INSET. Without the trailing term this arm resolves to exactly the rail's
  // width, `--outline-left` computes to 0, and the ticks and the chevron sit flush against the
  // window with their left edges clipped -- which is what shipped for one build.
  expect(collapsed, "the folded rail is inset from the page edge")
    .toMatch(/\+ 1\.4rem \+ 0\.9rem/);

  // Nothing may hide the outline on the fold. Stated as an absence because that is the shape the
  // defect had -- one `display: none` under this selector, and every rule below it was moot.
  expect(css, "the folded rail is small, not gone")
    .not.toMatch(/body\.is-left-collapsed #contents\s*\{[^}]*display:\s*none/s);

  // Titles and ordinals stay off (they are the words), the dot stays on (it is the answer), and
  // the count stays off because two digits do not fit beside a tick.
  expect(css).toMatch(/body:not\(\.is-left-collapsed\) \.contents-link-ordinal \{ display: block; \}/);
  expect(css).toMatch(/body\.is-left-collapsed \.contents-link-activity\s*\{[^}]*display:\s*flex;/s);
  expect(css).toMatch(/body\.is-left-collapsed \.contents-link-count \{ display: none; \}/);

  // THE FOLDED EDGE IS A HANDLE AGAIN, and the note that said otherwise was superseded by its own
  // premise: "a fixed 3rem strip is not resizable" was true only while folding could be left
  // through the toggle alone. Dragging the edge unfolds now, so the strip is not fixed and the
  // edge has work to do in both states.
  expect(resize, "the edge is drawn while folded").not.toMatch(/display:\s*none/);
  expect(css, "and it is grabbable, or the fold cannot be dragged open")
    .not.toMatch(/body\.is-left-collapsed[^{]*#contents-resize\s*\{[^}]*pointer-events:\s*none/s);
  // And it is the ONLY edge. `#contents::after` was a second one, and it could never be right:
  // `#contents` carries a transform, so a fixed line inside it is not viewport-relative -- it
  // began wherever the outline landed in flow, halfway down the page, at the prose's own left
  // edge rather than the rail's.
  // Anchored to the start of a line, because the selector's NAME survives in the comment that
  // explains why it is gone -- an unanchored search finds the tombstone and calls it the body.
  expect(css, "one edge, not two").not.toMatch(/^[^\n]*#contents::after\s*\{/mu);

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
