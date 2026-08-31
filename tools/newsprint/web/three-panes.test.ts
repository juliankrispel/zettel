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
import { renderPaneChrome } from "./pane-chrome.tsx";
import { CLOSED, openRoot, push as pushThread } from "./pane-stack.tsx";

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
    expect(doc.getElementById("left-pane"), "the left pane").not.toBeNull();

    // EXACTLY TWO asides, and they are the two panes -- named, not counted blindly. The count
    // rose from one when the documents menu arrived, and a bare number would have let anything
    // through as long as the total matched. The rail was a THIRD, and that is what may not
    // return.
    expect([...doc.querySelectorAll("body > aside")].map((el) => el.id).sort())
      .toEqual(["left-pane", "pane"]);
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

  test("the Preact chrome host is boxless so the sticky header belongs to the pane scroller", () => {
    const host = /#pane-chrome\s*\{[^}]*\}/.exec(rules)?.[0] ?? "";
    expect(host, "the durable Preact host needs an explicit layout rule").not.toBe("");
    expect(host).toMatch(/display:\s*contents/);
  });

  // THE DOCK IS SIZED BY WHAT IT HOLDS. One clamp for every root sized the one you read in by the
  // two you only scan: Threads/Changes/Notifications are lists and are fine at 24rem, a thread is
  // prose. This pins that the reading frames get their own range and that it is genuinely wider.
  //
  // WHAT THIS CANNOT SAY: it reads the sheet as text, so it proves the rule EXISTS, not that a
  // browser lays anything out differently. Rendered geometry belongs to the Playwright suite.
  // Deletion is the failure this catches, and deletion is how the pair of rules above went missing
  // for two commits.
  // THE DOCK IS SIZED BY WHAT IT HOLDS, and there are two levers, not one.
  //
  // Widening the PANE alone buys nothing: its contents were capped at a fixed 42ch, so every extra
  // pixel became margin. That is exactly what the first version of this change shipped, and this
  // gate exists because the earlier one could not see it -- it asserted the pane rule was wider,
  // which was true and inert. So the measure is what is pinned here.
  //
  // WHAT THIS CANNOT SAY: it reads the sheet as text, so it proves the rules exist and relate
  // correctly, not that a browser lays anything out. Rendered geometry belongs to Playwright.
  test("a reading frame raises both the pane's floor and the measure inside it", () => {
    const reading = /:root:has\(#pane\[data-frame="thread"\]\)[^{]*\{[^}]*\}/.exec(rules)?.[0] ?? "";
    expect(reading, "a thread frame needs its own pane rule").not.toBe("");

    const readingFloor = /--pane-effective-width:\s*clamp\(\s*(\d+)rem/.exec(reading)?.[1];
    // The base declaration lives on `body`, not `:root` -- read it where it is rather than where
    // it would be tidier, or this gate passes by finding nothing.
    const baseFloor = /body\s*\{[^}]*?--pane-effective-width:\s*clamp\(\s*(\d+)rem/.exec(rules)?.[1];
    expect(readingFloor, "the reading clamp must state a floor").toBeDefined();
    expect(baseFloor, "the base clamp must state a floor").toBeDefined();
    expect(Number(readingFloor)).toBeGreaterThan(Number(baseFloor));

    // The lever that changes what a reader actually sees.
    const readingMeasure = /--pane-measure:\s*(\d+)ch/.exec(reading)?.[1];
    const baseMeasure = /:root\s*\{\s*--pane-measure:\s*(\d+)ch/.exec(rules)?.[1];
    expect(readingMeasure, "a reading frame must raise the measure, not just the frame")
      .toBeDefined();
    expect(baseMeasure, "the base measure must be declared once, as a variable").toBeDefined();
    expect(Number(readingMeasure)).toBeGreaterThan(Number(baseMeasure));
  });

  test("the pane's contents read the measure variable rather than a literal", () => {
    // The three stacked organs share one measure. A literal in this rule is how the reading
    // frame's raise silently stops applying to one of them.
    const rule = /\.pane-context,\s*\.pane-replies,\s*#pane-composer\s*\{[^}]*\}/.exec(rules)?.[0] ?? "";
    expect(rule).not.toBe("");
    expect(rule).toMatch(/var\(--pane-measure\)/);
    expect(rule).not.toMatch(/\d+ch/);
  });

  test("a pushed frame hides the root it was pushed from, both ways round", () => {
    // THE RULES WERE A PAIR, AND ONE HALF LEFT CSS. `#pane-body`/`#pane-composer` are the thread's
    // organs, built imperatively so a repaint cannot replace a half-typed draft -- they are
    // siblings of the tree, so hiding them off a thread frame is still the stylesheet's job and
    // still read out of the sheet here.
    expect(rules, "thread organs must hide off a thread frame")
      .toMatch(/#pane:not\(\[data-frame="thread"\]\) > #pane-composer/);

    // The other half was a rule saying the root hosts hide ON a thread frame, and it went missing
    // for two commits: the Comments list sat under the thread taking layout and pushed the pinned
    // reply editor off the pane's bottom edge by 122px in real Chromium. It is not a rule now. The
    // root is rendered by `pane-chrome.tsx` only at root depth, so at depth there is no element to
    // hide -- which is a stronger statement than `display: none`, and asked of the tree rather
    // than of the sheet.
    const pane = document.createElement("div");
    pane.id = "pane";
    document.body.replaceChildren(pane);
    const handlers = {
      stack: { onBack: () => {}, onClose: () => {} },
      changes: { onSelect: () => {}, onToggleExpand: () => {}, onClearScope: () => {} },
      comments: { onTab: () => {}, onOpenThread: () => {} },
      notifications: { onMarkAllRead: () => {}, onSelect: () => {}, onSelectThread: () => {} },
    };
    const atRoot = openRoot(CLOSED, "comments");
    const commentsRoot = {
      kind: "comments",
      state: { open: [], resolved: [], tab: "open", unreadByThread: new Map(), activeHandle: null, viewer: "julian" },
    } as const;

    renderPaneChrome(pane, { stack: atRoot, root: commentsRoot }, handlers);
    expect(pane.querySelector("#pane-comments"), "fixture: the root must show at root depth")
      .not.toBeNull();

    renderPaneChrome(pane, { stack: pushThread(atRoot, { kind: "thread", root: "comments", handle: "T1" }), root: commentsRoot }, handlers);
    expect(pane.querySelector("#pane-comments"), "the root must not be in the tree under a thread")
      .toBeNull();
    expect(pane.querySelector("#pane-stack-header"), "...but the one header stays, at every depth")
      .not.toBeNull();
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

describe("each pane scrolls itself", () => {
  test("the page does not scroll; the document is a scroll container of its own", () => {
    // TWO SURFACES READ TOGETHER, ONE SCROLLBAR was the defect: scrolling a thread moved the
    // prose, and reaching the bottom of a long thread meant the document had scrolled away
    // underneath it. jsdom does no layout, so this reads the sheet -- the e2e suite drives the
    // behaviour.
    const bodyRule = /\nbody \{[\s\S]*?\n\}/.exec(rules)?.[0] ?? "";
    expect(bodyRule, "body's rule must be findable").not.toBe("");
    expect(bodyRule, "the page itself must not scroll").toMatch(/overflow:\s*hidden/);
    // `100dvh`, not `100vh`: on a phone the URL bar's arrival must not push the pane's bottom
    // edge, and its pinned composer, off the screen.
    expect(bodyRule).toMatch(/height:\s*100dvh/);

    const measure = /\.measure \{[\s\S]*?\n\}/.exec(rules)?.[0] ?? "";
    expect(measure, ".measure's rule must be findable").not.toBe("");
    expect(measure, "the document must scroll itself").toMatch(/overflow-y:\s*auto/);
    expect(measure, "and keep its scroll to itself").toMatch(/overscroll-behavior:\s*contain/);
  });

  test("the right pane is still its own scroller, so the two are independent", () => {
    expect(rules).toMatch(/#pane \{[\s\S]*?overflow-y:\s*auto/);
  });
});

// A pair of CSS-text gates stood here for tooltip placement and BOTH were decorative -- one of
// them provably: renaming `header#masthead .ui-tooltip` to `.ui-tooltip-DISABLED` left the
// assertion passing, because the old selector is a PREFIX of the new one. The property moved to
// `ui.test.ts`, where `placeTooltip` is a pure function handed rectangles and every edge, corner
// and degenerate viewport is a named case. Position is a measurement; a stylesheet grep is not a
// measurement.

describe("the contents outline", () => {
  test("keeps its titles when a pane opens", () => {
    // `body:not(.is-dock-open)` was an available-space condition dressed as a state one: the rail
    // moved into this lane when the dock opened, so the outline shrank out of its way. The rail
    // is gone. An outline that folds into a column of dashes the moment a reader opens Threads
    // is answering a question nobody is asking, and taking their place in the document with it.
    const wide = /@media \(min-width: 72rem\) \{[\s\S]*?\n\}\n/.exec(rules)?.[0] ?? "";
    expect(wide, "the wide-outline block must be findable").not.toBe("");
    expect(wide, "the outline must not depend on whether a pane is open")
      .not.toContain("is-dock-open");
    // WIDENED BY THE READER'S OWN METRIC now, not a fixed `clamp`: the outline is draggable, so
    // its width is a stored number, and this block is where the lane exists for it to use.
    expect(wide, "and it must still be the block that widens the outline")
      .toMatch(/--left-outline-width:\s*var\(--left-pane-width/);
    // The reader's OWN fold is a different thing from the dock's, and is allowed here: what the
    // owner asked to be rid of was the outline folding itself when a pane opened.
    expect(wide).toContain("is-left-collapsed");
  });
});

describe("the menu and the left pane", () => {
  test("the masthead's menu controls a left pane that exists", () => {
    const doc = page();
    const trigger = doc.getElementById("shelf-link")!;
    expect(trigger.getAttribute("aria-controls")).toBe("left-pane");
    const left = doc.getElementById("left-pane")!;
    // Closed, but not `display:none`: the off-screen tree must survive for the return transition.
    expect(left.hasAttribute("hidden")).toBe(false);
    expect(left.getAttribute("aria-hidden"), "it starts closed -- the lane already has a tenant").toBe("true");
    expect(left.hasAttribute("inert"), "closed drawer controls are not keyboard-reachable").toBe(true);
    // IT CLAIMS SPACE RATHER THAN FLOATING -- the same rule the right pane follows, and the
    // reason the reading column re-centres instead of sliding under an overlay. The reservation
    // is a custom property both panes contribute to, not a `padding-left` of its own: one piece
    // of arithmetic rather than two rules that have to agree about what is left.
    expect(rules).toMatch(/body\.is-left-open \{[\s\S]{0,200}--left-reserve/);
    expect(rules).toMatch(/padding-left:\s*var\(--left-reserve\)/);
  });
});

// ---- serif is the document, sans is the talk ---------------------------------------------------
//
// One surface carries both a record and the conversation about it, and a reader has to tell them
// apart without being told. The pane INHERITED the document's serif, so a turn and a paragraph
// were set identically: the distinction lived in the layout and nowhere in the type.
//
// WHAT THIS CANNOT SAY: it reads the sheet as text. It proves the two faces are declared once each
// and applied to the right selectors, not that a browser resolved either.
describe("the type says which voice is speaking", () => {
  test("the three faces are declared as variables, so none is a literal in two places", () => {
    expect(rules).toMatch(/--font-document:\s*Literata/);
    expect(rules).toMatch(/--font-talk:\s*Inter/);
    expect(rules).toMatch(/--font-address:\s*"IBM Plex Mono"/);
    // The body reads the variable rather than repeating the stack, which is how the two would
    // drift apart.
    expect(/body\s*\{[^}]*?font-family:\s*var\(--font-document\)/.test(rules)).toBe(true);
    // The address face is the one that had drifted: thirty-eight rules each spelled out their
    // own mono stack, which is thirty-eight places to change and thirty-eight chances to miss
    // one. Nothing may name a mono family outside the token's own declaration.
    const literals = rules.replace(/--font-address:[^;]*;/g, "").match(/"SF Mono"|Menlo|Consolas/g);
    expect(literals, "mono stacks belong to --font-address alone").toBeNull();
  });

  // NAMING A FACE IS NOT HAVING IT. `--font-talk` asked for Inter for months and got it on the
  // machines that happened to have Inter installed; everywhere else the page fell through to
  // system-ui and rendered in San Francisco, silently, while the stylesheet said Inter. The
  // document's serif never resolved to the design's face at all. A stack is a PREFERENCE; only
  // an @font-face makes it a fact, which is why this gate reads for the rule and not the name.
  test("each face is vendored, not merely wished for", () => {
    for (const family of ["Literata", "Inter", "IBM Plex Mono"]) {
      const face = new RegExp(`@font-face\\s*\\{[^}]*font-family:\\s*"${family}"[^}]*\\}`, "s");
      expect(rules, `${family} is named but never loaded`).toMatch(face);
    }
    // Served from this repository's own static namespace. A CDN href would leave the page
    // looking different offline -- which is when a local-first editor is most likely open --
    // and would tell a third party about every reading of a private record.
    expect(rules).toMatch(/src:\s*url\("\/\.app\/fonts\/[^"]+\.woff2"\)/);
    expect(rules, "no face may be fetched from anywhere but here").not.toMatch(/@font-face[^}]*url\("https?:/s);
  });

  // The nothing-new sentence is IN the pane, so it is in the pane's voice. It lost its own rule
  // when the band replaced the summary it used to style, and fell back to the document serif at
  // body size -- a headline announcing that nothing had happened.
  test("the pane's own notes speak in the talk face, not the document's", () => {
    const rule = /^\.changes-since\s*\{[^}]*\}/mu.exec(rules)?.[0] ?? "";
    expect(rule, "the nothing-new sentence needs its own rule").not.toBe("");
    expect(rule).toMatch(/font-family:\s*var\(--font-talk\)/);
    expect(rule).toMatch(/font-size:/);
  });

  // ONE ROOT, NOT ONE ELEMENT AT A TIME. `.changes-since` was fixed first, on its own, which is
  // the wrong grain: the whole ledger is chrome and the whole ledger was in the document's serif.
  // The pane is the talk, so the pane is what says so -- and what it quotes from the document
  // keeps the document's face, which is the same rule the thread's own quote follows.
  test("the changes ledger speaks the talk, and its quotations speak the document", () => {
    expect(rules).toMatch(/^\.changes \{ font-family: var\(--font-talk\); \}/mu);
    const quoted = /^\.changes-ink,[^{]*\{[^}]*\}/mu.exec(rules)?.[0] ?? "";
    expect(quoted, "the quoted-from-the-document rule").not.toBe("");
    expect(quoted).toMatch(/var\(--font-document\)/);
    for (const selector of [".changes-act-section", ".changes-where-block"]) {
      expect(quoted, `${selector} is the document speaking`).toContain(selector);
    }
  });

  test("the shelf speaks the talk too, being a pane with no document in it", () => {
    expect(rules).toMatch(/^\.documents-pane \{ font-family: var\(--font-talk\); \}/mu);
  });

  // MEASURED OFF THE DRAWINGS, not chosen. At the 1440 artboard the document body is 19px and a
  // turn is Inter 15px/24px, so a turn is 0.79x the document and a byline 0.58x. Newsprint had
  // the pane at 1.0x -- a reply as loud as the page it was about, the two voices differing only
  // in face. `rem` IS the document's own size here (`html` sets the fluid scale, `body` never
  // overrides it), so the ratio holds at every width rather than only at 1440.
  test("the talk is set smaller than the document, in the drawings' proportion", () => {
    const bodies = /^\.turn-bodies\s*\{[^}]*\}/mu.exec(rules)?.[0] ?? "";
    expect(bodies, "the turn body needs its own rule").not.toBe("");
    expect(bodies).toMatch(/font-size:\s*0\.79rem/);
    expect(bodies).toMatch(/line-height:\s*1\.62/);

    const byline = /^\.turn-byline\s*\{[^}]*\}/mu.exec(rules)?.[0] ?? "";
    expect(byline).toMatch(/font-size:\s*0\.58rem/);

    // What you type is the size of what you read, or a reply changes size when it is sent.
    const field = /^\.composer-input\s*\{[^}]*\}/mu.exec(rules)?.[0] ?? "";
    expect(field).toMatch(/font-size:\s*0\.79rem/);
  });

  test("turns and the composer speak in the talk face", () => {
    const rule = /\.turn-bodies[^{]*\{[^}]*\}/.exec(rules)?.[0] ?? "";
    expect(rule).not.toBe("");
    expect(rule).toMatch(/var\(--font-talk\)/);
    for (const selector of [".turn-body", ".turn-byline", "#pane-composer"]) {
      expect(rule, `${selector} belongs to the talk`).toContain(selector);
    }
  });

  test("quoted document text keeps the document's face, because that is what it is showing", () => {
    // A thread row leads with the anchored prose. It is the document speaking, not somebody
    // talking about it, and setting it in the talk face would say the opposite.
    // BOTH places the document is quoted: the list row's leading line, and the head of an opened
    // thread. The head used to omit the passage entirely, on the theory that the reader had just
    // clicked it -- which stops being true the moment they scroll.
    const rule = /^\.comments-row-anchor[^{]*\{[^}]*font-family[^}]*\}/mu.exec(rules)?.[0] ?? "";
    expect(rule).toMatch(/var\(--font-document\)/);
    expect(rule, "the opened thread's quote is the document speaking too").toContain(".pane-quote");
  });
});

// ---- the dock is a surface laid over the page, not a region of it ------------------------------
//
// Measured on a real record: the pane and the page were `--paper-soft` and `--paper` -- two values
// apart -- so the two separated by a hairline rather than by tone and the pane read as part of the
// document. The composer, also `--paper-soft`, was invisible against its own pane.
//
// WHAT THIS CANNOT SAY: it reads the sheet as text, so it proves the three surfaces name three
// different tokens, not that a browser paints them apart.
describe("the pane's surfaces are told apart by tone", () => {
  // ANCHORED AT LINE START, and that is not fussiness. `#pane-composer` also appears at the END of
  // a grouped selector (`.pane-context, .pane-replies, #pane-composer`), and `.composer-send`
  // appears again indented inside a reduced-motion query -- an unanchored search finds whichever
  // comes first in the file and reports on a rule nobody asked about. Both of those happened.
  const block = (selector: string): string =>
    new RegExp(`^${selector}\\s*\\{[^}]*\\}`, "mu").exec(rules)?.[0] ?? "";
  const value = (selector: string): string =>
    /background:\s*var\((--paper[a-z-]*)\)/u.exec(block(selector))?.[1] ?? "";

  // ONE SURFACE, DIVIDED BY RULES.
  //
  // The dock separates from the PAGE by tone -- it is raised, and the document recedes under it.
  // Inside it, nothing does: the sticky header and the composer are the same paper as the pane,
  // and what says where a heading ends or where writing begins is a hairline.
  //
  // This gate replaces one I wrote two commits earlier asserting the opposite -- that the composer
  // "sits back" on its own tone. It looked reasonable written down and looked like a grey slab
  // bolted to the bottom of the pane once it was on screen. Tones stack into panels; rules do not.
  test("the dock is one raised surface, and its divisions are rules rather than tones", () => {
    const pane = value("#pane");
    expect(pane, "the pane needs an explicit surface").not.toBe("");
    // Named rather than asserted by value: these are theme-owned, so the darkroom inverts them
    // together and a hard-coded colour would pin only the light theme.
    expect(pane).toBe("--paper-raised");
    expect(value("#pane-composer"), "the composer is the pane's own paper").toBe(pane);
    expect(value("#pane-stack-header"), "the header is the pane's own paper").toBe(pane);

    expect(block("#pane-composer"), "with no tone to divide it, the composer needs its rule")
      .toMatch(/border-top:/);
  });

  test("the composer's controls do not shout over the turns they act on", () => {
    // "REPLY" under every turn, and a filled black send button, were set like section headings --
    // an action offered more emphatically than the thing it acts on.
    for (const selector of ["\\.turn-control", "\\.composer-send"]) {
      const rule = block(selector);
      expect(rule, `${selector} needs a rule`).not.toBe("");
      expect(rule, `${selector} should not be uppercased`).toMatch(/text-transform:\s*none/);
    }
    expect(block("\\.composer-send"), "the send button is not the only filled control here")
      .toMatch(/background:\s*transparent/);
  });

  test("a seat name is set as the address it is", () => {
    // `cc/alex-reply` is an address, and this app already sets addresses in mono -- the record
    // name, block handles, section numbers. Uppercasing one destroys the slash-and-lowercase shape
    // that makes it recognisable as an address at all.
    const byline = /\.turn-byline\s*\{[^}]*\}/u.exec(rules)?.[0] ?? "";
    expect(byline).toMatch(/font-family:\s*var\(--font-address\)/);
    expect(byline).toMatch(/text-transform:\s*none/);
  });
});

// ---- the resting composer is drawn, not filled -------------------------------------------------
//
// The field's resting state must read as a DOOR rather than loose placeholder copy: a click
// target, a vertical centre, a hover response. That requirement never changed. The walls did,
// twice -- a fill first, then an outline -- and both were wrong for the same reason, which is
// that they put a third surface inside a pane whose whole argument is having one. This pins the
// affordance and the absence of the walls together, because deleting the box AND its affordance
// is one keystroke away from deleting only the box.
test("the resting reply field keeps its target and has no walls at all", () => {
  const rule = /^#pane-composer:not\(\.is-editing\) \.composer-input\s*\{[^}]*\}/mu.exec(rules)?.[0] ?? "";
  expect(rule, "the resting field needs its own rule").not.toBe("");

  // The target is the requirement; the walls never were. Both a fill and an outline put a third
  // surface inside a pane that is meant to be one.
  expect(rule, "still a target to be clicked").toMatch(/min-height:/);
  expect(rule, "no surface of its own").toMatch(/background:\s*transparent/);
  expect(rule, "and no walls either").toMatch(/border:\s*none/);
});

// ---- the mark under the words ----------------------------------------------------------------
//
// An anchored passage was underlined at 1px, 0.16em below the baseline -- which is to say, exactly
// like a hyperlink, and close enough that descenders cut through it. Two different things were
// drawn identically, and the more important of the two was the one that lost.
test("an anchored passage is marked by a pen, not by a link's hairline", () => {
  const rule = /^\.zthread\s*\{[^}]*\}/mu.exec(rules)?.[0] ?? "";
  expect(rule, "the anchor's own rule").not.toBe("");

  // Stated as numbers because the complaint was about magnitude, not about the mechanism: the
  // mechanism was already an underline and already the right one.
  expect(rule).toMatch(/text-decoration-thickness:\s*2px/);
  expect(rule).toMatch(/text-underline-offset:\s*0\.3em/);
  // Continuous under the words it is about. `skip-ink` is on by default, and a line that breaks
  // around every descender is a dotted line pretending to be solid.
  expect(rule).toMatch(/text-decoration-skip-ink:\s*none/);

  // The active anchor has to stay a step above a resting one, and "2px" was that step until the
  // resting mark became 2px itself. A gate that only pinned the resting value would have let the
  // two silently converge.
  const active = /^\.zthread\.zthread-active\s*\{[^}]*\}/mu.exec(rules)?.[0] ?? "";
  expect(active).toMatch(/text-decoration-thickness:\s*3px/);
});

// ---- one pane, one surface -------------------------------------------------------------------
//
// THIS IS A CLASS, NOT A CONTROL. The resting reply field lost its fill because a wash inside a
// raised dock reads as a panel bolted into a panel; the long-thread fold was a full-width block
// of exactly that wash at the top of every long conversation, and survived two rounds of the
// complaint because only the composer was ever looked at. Any RESTING fill inside the pane is the
// same defect. Hovers are not -- they answer the pointer and then leave.
test("nothing in the pane rests on a fill of its own", () => {
  const slabs = [".turns-earlier", "#pane-composer:not\\(\\.is-editing\\) .composer-input"];
  for (const selector of slabs) {
    const rule = new RegExp(`^${selector}\\s*\\{[^}]*\\}`, "mu").exec(rules)?.[0] ?? "";
    expect(rule, `${selector} needs its own rule`).not.toBe("");
    expect(rule, `${selector} rests on a wash`).toMatch(/background:\s*transparent/);
  }
  // The fold still has to separate itself from the turns below it, and still has to answer the
  // pointer -- deleting the affordance along with the fill is the easy wrong fix here too.
  const fold = /^\.turns-earlier\s*\{[^}]*\}/mu.exec(rules)?.[0] ?? "";
  expect(fold).toMatch(/border-bottom:\s*1px/);
  expect(rules).toMatch(/\.turns-earlier:hover \{[^}]*color:/);
});

// ---- the masthead's subject is the record ----------------------------------------------------
//
// "New document" was drawn bordered and in the accent, which made an ACTION the loudest thing in
// a bar whose job is to say which document you are in -- out-shouting the record's own name two
// inches to its right. The accent means "owed" everywhere else on this page.
test("the masthead's verbs are quiet, so its subject is the record", () => {
  const rule = /^#new-document summary\s*\{[^}]*\}/mu.exec(rules)?.[0] ?? "";
  expect(rule, "the create control needs its own rule").not.toBe("");
  expect(rule, "no border competing with the record's name").toMatch(/border:\s*0/);
  expect(rule, "and not the colour of an obligation").not.toMatch(/var\(--accent\)/);
  // The affordance survives the demotion -- it still answers the pointer.
  expect(rules).toMatch(/#new-document summary:hover,[\s\S]*?text-decoration:\s*underline/);
});

test("the record's state stands beside its name, divided from it", () => {
  // The arrival line moved out of the button row; the divider is what stops it reading as a
  // continuation of the name rather than a second statement about it.
  expect(rules).toMatch(/^#record-status:not\(:empty\)::before\s*\{[^}]*width:\s*1px/mu);
});

// NOTHING ANIMATES INTO ITS RESTORED STATE.
//
// The fold, the dock's width and the outline's are all restored from storage by the bundle after
// the first style resolution, so each mints a transition from the default to the stored value --
// an animation of a fact rather than an act. One of them was worse than merely wrong:
// `.measure`'s `padding-left` transition was caught alive at `currentTime: 0`, `playState:
// "running"`, wedged there for the life of the page, painting the pre-fold 401px gutter over a
// correctly computed 126px. The editor mounts in one long synchronous block, so the frame that
// would have advanced it never came, and a transition that never gets a frame never ends.
//
// The rule is universal and `!important` deliberately: the defect belongs to boot, not to the
// one property that exposed it, and a list of today's four transitions is a list somebody adds a
// fifth to.
test("no transition survives boot, whatever property it is on", () => {
  const rule = /^html\[data-booting\] \*,[\s\S]*?\}/mu.exec(rules)?.[0] ?? "";
  expect(rule, "boot needs a transition suppressor").not.toBe("");
  expect(rule).toMatch(/transition:\s*none\s*!important/);
  expect(rule, "pseudo-elements transition too").toContain("*::before");
  expect(rule, "and so do keyframe animations").toMatch(/animation:\s*none\s*!important/);
});

// ONE GROUND. The masthead took `--paper-chrome`, a tone of its own, against a page of `--paper`,
// so it read as a panel bolted above the document rather than the top of the same sheet. The
// drawings give that row no fill at all -- it sits on the artboard's ground and the rule beneath
// it is the whole separation.
test("the masthead stands on the page's own ground, not a tone of its own", () => {
  const rule = /^header#masthead\s*\{[^}]*\}/mu.exec(rules)?.[0] ?? "";
  expect(rule, "the masthead needs its own rule").not.toBe("");
  expect(rule).toMatch(/background:\s*rgb\(var\(--paper-rgb\)/);
  expect(rule, "and not a chrome tone").not.toMatch(/--paper-chrome/);
  // The scrim survives the recolour: the bar is fixed, so prose scrolls beneath it.
  expect(rule).toMatch(/backdrop-filter:\s*blur/);
});

test("an empty thread's selected anchor takes no side's colour", () => {
  // Its underline already takes neither. The ACTIVE wash was still the accent, so selecting it
  // said "waiting on you" about a conversation with no turn to be waiting on anybody.
  const rule = /^\.zthread\.zthread-active\[data-thread-turn="none"\]\s*\{[^}]*\}/mu.exec(rules)?.[0] ?? "";
  expect(rule, "the empty thread needs its own active treatment").not.toBe("");
  expect(rule).not.toMatch(/--accent/);
  expect(rule).toMatch(/--ink-muted-rgb/);
});
