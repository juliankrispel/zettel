// THE FENCE, AS A GATE RATHER THAN AN INTENTION.
//
// The zoom page's whole claim is that nothing is beside the text -- and the way that claim dies
// is not a visible regression but an import: someone reaches for a helper in margin.ts, and the
// margin's module graph arrives with it. `minimap.ts` is the standing example, and it is not
// obvious from reading it: it imports `openMarginThreads` from margin.ts as a VALUE, so importing
// the minimap drags in the whole 54KB margin, its suggestions, its Preact view and the CLI's
// unanswered reader.
//
// This walks the real import graph from the entry rather than checking the built bundle, so it
// needs no build step and names the offending EDGE (`a -> b`) instead of a symbol in a 500KB
// file. Static `import` and `export ... from` only; a dynamic import would evade it, which is
// why the last test forbids those too.

import { readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB = resolve(HERE, "../..");
const ENTRY = resolve(HERE, "main.ts");

/** Relative specifiers only -- a bare `@zettel/*` package is not part of this surface's graph. */
const IMPORTS = /(?:^|\n)\s*(?:import|export)[\s\S]*?from\s*["'](\.[^"']+)["']|(?:^|\n)\s*import\s*["'](\.[^"']+)["']/g;

/**
 * Strip block and line comments before the walk sees the source. THE WALK USED TO BE THE ONE
 * PLACE IN THIS FILE THAT DIDN'T -- the three tests below that grep source for a forbidden name
 * all strip first, and for good reason: `IMPORTS`'s `from\s*["'](\.[^"']+)["']` is lazy but still
 * greedy enough that a `from "…"`-shaped comment sitting above a real import consumes the match
 * and the real edge is silently dropped, never walked, never checked against FORBIDDEN. A fence
 * that can be talked past by a code comment is not a fence.
 */
const stripComments = (source: string): string => source
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/(^|[^:])\/\/.*$/gm, "$1");

/**
 * The suffixes esbuild's default `resolveExtensions` tries, in order, for a specifier that
 * carries no extension of its own. `""` first, because this repo writes the extension explicitly
 * almost everywhere and a specifier that already resolves must not be rewritten.
 */
/**
 * One file's source with comments stripped -- the shared form of what three source-text gates
 * below each used to define for themselves (and a fourth, the classic-toolbar loop, forgot to).
 */
const stripped = (file: string): string => stripComments(readFileSync(file, "utf8"));

const CANDIDATE_SUFFIXES = ["", ".ts", ".tsx", ".js", "/index.ts"];

const readableOrNull = (path: string): string | null => {
  try {
    readFileSync(path, "utf8");
    return path;
  } catch {
    return null;
  }
};

const edgesFrom = (file: string): string[] => {
  const source = stripComments(readFileSync(file, "utf8"));
  const out: string[] = [];
  for (const match of source.matchAll(IMPORTS)) {
    const spec = match[1] ?? match[2];
    if (spec === undefined) continue;
    const base = resolve(dirname(file), spec);
    const resolved = CANDIDATE_SUFFIXES
      .map((suffix) => `${base}${suffix}`)
      .reduce<string | null>((found, candidate) => found ?? readableOrNull(candidate), null);
    if (resolved === null) {
      // FAILS THE TEST, NOT SKIPS THE EDGE. An extensionless specifier like `from "../margin"` is
      // exactly this shape: it resolves fine through esbuild's own default extensions, so the real
      // bundle would still pull in whatever it names -- a walk that quietly `continue`d past it
      // (the old behaviour) would let the whole margin module graph bundle into the zoom page
      // without a single one of the tests below ever seeing the edge.
      throw new Error(
        `${relative(WEB, file)} imports ${JSON.stringify(spec)}, which resolves to no real file `
        + `(tried ${CANDIDATE_SUFFIXES.map((suffix) => relative(WEB, `${base}${suffix}`)).join(", ")})`,
      );
    }
    out.push(resolved);
  }
  return out;
};

/**
 * Every relative module reachable from the zoom entry, with EVERY distinct file that imports it
 * (not just the first). A file is still expanded (its own imports walked) only once -- that is
 * what keeps this terminating on a cycle -- but an edge INTO an already-visited file is still
 * recorded, because a second, illegitimate route discovered after a legitimate one is exactly the
 * defect a "no wider" test exists to catch. (Recording only the first parent, as an earlier
 * version of this file did, made every "arrives only through X" test below true by construction
 * regardless of what else imported the target -- proven by injecting a second, direct import and
 * watching the test still pass. See the two "no wider" tests for the red-first proof.)
 */
const graph = (): Map<string, string[]> => {
  const parents = new Map<string, string[]>([[ENTRY, []]]);
  const queued = new Set<string>([ENTRY]);
  const queue = [ENTRY];
  while (queue.length > 0) {
    const file = queue.shift()!;
    // `edgesFrom` only ever returns a specifier it has already confirmed reads as a real file (or
    // throws instead of handing back a dangling one), so there is nothing left to catch here.
    for (const next of edgesFrom(file)) {
      const via = relative(WEB, file);
      const known = parents.get(next);
      if (known === undefined) parents.set(next, [via]);
      else if (!known.includes(via)) known.push(via);
      if (!queued.has(next)) {
        queued.add(next);
        queue.push(next);
      }
    }
  }
  return parents;
};

/**
 * The complete parent set of one file, as repo-relative names, sorted -- so a test asserting it
 * does not depend on the incidental order two unrelated import statements happen to be discovered
 * in (which BFS order and each file's own statement order both influence, neither of which any of
 * these tests should be pinned to).
 */
const parentsOf = (reached: Map<string, string[]>, name: string): string[] =>
  [...(reached.get(resolve(WEB, name)) ?? [])].sort();

/** True if any parent in the set is itself authored inside `.shell/zoom/`. */
const anyZoomParent = (parents: readonly string[]): boolean =>
  parents.some((via) => via.startsWith(".shell/zoom/"));

// The modules whose arrival WOULD put something beside the text. Named by file, because that is
// what an import edge names -- and a name is what makes a failure actionable.
const FORBIDDEN = [
  ".shell/margin.ts",
  ".shell/margin/view.tsx",
  ".shell/minimap.ts",
  ".shell/changes.ts",
  ".shell/toolbar.ts",
  ".shell/suggestions.ts",
  "changes.ts",
  // `left-pane-shell.ts` DOES exist (`web/left-pane-shell.ts`) and IS used -- by the CLASSIC
  // surface, imported at `web/main.ts:35`, entirely outside the zoom entry's own graph. Nothing
  // in THIS walk (from zoom/main.ts) reaches it today, which is what pins it here: a forward
  // guard, per Task 5, against the classic shell's own left-pane surface ever being imported into
  // the zoom sidebar.
  //
  // NOT `table-of-contents-view.tsx` OR `documents-pane.tsx` HERE, though Task 5's brief named
  // both: blanket-forbidding either breaks this very test on couplings this task did not create
  // and cannot fix from inside `.shell/zoom/` --
  //   `.shell/zoom/sidebar.ts` -> `table-of-contents.ts` (a VALUE import, for `contentsEntries` --
  //     committed in Task 4) -> `table-of-contents-view.tsx` (table-of-contents.ts's OWN,
  //     unconditional top-of-file import, for the `createTableOfContents` mount zoom never calls);
  //   `.shell/boot.ts` -> `navigator.ts` (bootShell's own back-button/URL routing, pre-dating this
  //     whole slice) -> `documents-pane.tsx` (for `hrefFor`, a pure string function).
  // Both dead-code-eliminate completely in the real bundle -- measured, not assumed, the same way
  // `placeToolbar` is proven below: `.shell/zoom/dist/bundle.js` after a real `buildWeb` has ZERO
  // occurrences of `createTableOfContents` or `renderContentsView` (table-of-contents.ts's own
  // exports besides `contentsEntries`), and ZERO of `useState`/`useEffect`/`useRef`
  // (documents-pane.tsx's hooks -- its actual pane component). `hrefFor` survives, and so does the
  // bare word `preact`: the runtime itself already arrives regardless, through bootShell's own
  // view modules (this file's `placeToolbar` comment below says so too) -- what tree-shakes away
  // is each file's OWN unused code, not the shared library. The two tests below this one pin each
  // edge to its single known parent, so a second, wider route to either file still fails loudly.
  "left-pane-shell.ts",

  // TASK 4 STEP 2 (composer plan). THE CLASSIC RICH COMPOSER AND ITS PARTS. Board 1PH-0 draws one
  // field and one label; `web/composer.ts` is 382 lines of Preact chrome over `reply-editor.ts`'s
  // opaque rich editor, with its own formatting bar and an `@`-menu. Pinned HERE rather than as a
  // grep of `conversation/composer.ts`, because only the graph walk sees a TRANSITIVE edge -- a
  // zoom module importing some new helper that itself imports `composer-view.tsx` is caught here
  // and by nothing else.
  //
  // NAME-EQUALITY IS WHAT MAKES `"composer.ts"` SAFE TO LIST. It matches `web/composer.ts` and
  // ONLY that -- this slice's own `.shell/zoom/conversation/composer.ts` walks in under its full
  // relative name and is untouched by the entry.
  //
  // The chain that could have made one reachable, traced and ruled out: only `web/main.ts` (the
  // CLASSIC entry, outside this walk) and `web/composer.ts` itself import the Preact composer
  // family.
  "composer.ts",
  "composer-view.tsx",
  "composer-layout.ts",
  //
  // ---------------------------------------------------------------------------------------------
  // TWO ENTRIES LEFT THIS LIST ON 2026-09-09 (board 2B8-0, the rich composer), AND THE REASON IS
  // RECORDED HERE RATHER THAN IN A COMMIT MESSAGE, because the next reader meets the list and not
  // the log. `reply-editor.ts` and `reply-doc.ts` USED TO SIT BETWEEN `composer-layout.ts` above
  // and this paragraph.
  //
  // WHAT THIS LIST IS FOR. Every other name on it puts FURNITURE BESIDE THE TEXT -- a margin, a
  // minimap, a pane, a Preact view, the classic composer's own selection-anchored toolbar. That is
  // the rule the zoom page exists to keep, and it is why `composer.ts`, `composer-view.tsx` and
  // `composer-layout.ts` stay above: the first is 382 lines of Preact chrome, the second IS the
  // Preact view, and the third is 329 lines of geometry written for the classic margin column --
  // which this page's composer must not carry, because its container is about to become sticky and
  // two owners of one element's placement is one too many.
  //
  // NEITHER OF THE TWO REMOVED NAMES IS FURNITURE. Both are pure package-consumers whose ENTIRE
  // relative-import surface is empty or type-only, measured rather than asserted:
  //   `reply-doc.ts`     -> `@zettel/model`, `@zettel/projection`, `@zettel/marginalia`. No
  //                         relative import at all, so it adds NOTHING to this walk.
  //   `reply-editor.ts`  -> `@zettel/editor`, `@zettel/model`, and one relative edge,
  //                         `./surfaces.ts`, whose own three imports are ALL `import type` and
  //                         therefore carry no runtime module with them.
  // The graph this file walks grows by exactly two files and reaches no view, no pane and no
  // toolbar -- which is why the four "…and no wider" tests below still pass unchanged.
  //
  // AND FORBIDDING `reply-editor.ts` WAS ACTIVELY HARMFUL, which is the part worth keeping. That
  // module is `AGENTS.md`'s "delegate so absence is unconstructible" law made executable: it is the
  // ONE place a reply surface may be born, and it exists because two surfaces once mounted editors
  // with byte-identical options and no shared constructor, so a capability gate landed on one and
  // not the other. A fence forbidding it does not prevent a fourth reply surface -- it FORCES that
  // surface to construct its own `createEditor` beside the law, which is the exact defect the law
  // was written against. The pin has been inverted into a positive gate instead: the test named
  // "the zoom composer is born through reply-editor.ts" below requires the edge rather than
  // forbidding it, so a hand-rolled `createEditor` inside `.shell/zoom/` fails loudly.
  // ---------------------------------------------------------------------------------------------
  //
  // NOT `floating-toolbar.tsx`: `placeToolbar` is a pure geometry function (a rect, a viewport,
  // and an above/below flip) and reusing it is the instruction -- copying it would fork the one
  // piece of placement arithmetic the surfaces share. The cost is measured, not assumed: in the
  // built bundle the classic toolbar tree-shakes away completely (`attachFloatingToolbar`,
  // `IconButton` and `LAYOUT_CHANGE_EVENT` all absent) and Preact arrives through bootShell's own
  // view modules regardless. The narrow gate below is what keeps that true.
];

test("the zoom entry reaches no margin, minimap, changes or toolbar module", () => {
  const reached = graph();
  const offences: string[] = [];
  for (const [file, vias] of reached) {
    const name = relative(WEB, file);
    if (FORBIDDEN.some((bad) => name === bad)) {
      for (const via of vias) offences.push(`${via} -> ${name}`);
    }
  }
  expect(offences, "an import put one of these beside the text").toEqual([]);
});

// THE ONE THE PLAN PROMISED TO REPORT RATHER THAN FIX, pinned so it cannot grow silently.
// `bootShell` reaches shelf.ts and links.ts unconditionally for route helpers (displayTitle,
// shellNameFromPath, shellPathFor). Nothing MOUNTS -- `mountShelf` tree-shakes out of the built
// bundle entirely -- but the edge is real, and this test exists so that a future reader learns it
// is known and accepted rather than rediscovering it as a defect.
test("the shelf and links coupling is exactly bootShell's, and no wider", () => {
  const reached = graph();
  const names = [...reached.keys()].map((file) => relative(WEB, file));

  expect(names).toContain(".shell/shelf.ts");
  expect(names).toContain(".shell/links.ts");
  // The COMPLETE parent set, not just the first parent found. `shelf.ts` has TWO real parents --
  // boot.ts imports it directly AND `links.ts` (itself boot.ts-only, asserted below) imports it
  // too (`links.ts:15`, for `shellNameFromPath`) -- invisible under the old first-parent-wins walk
  // because boot.ts was always discovered first. Neither parent is a zoom module, which is the
  // actual guarantee this test makes.
  expect(parentsOf(reached, ".shell/shelf.ts")).toEqual([".shell/boot.ts", ".shell/links.ts"].sort());
  expect(anyZoomParent(parentsOf(reached, ".shell/shelf.ts"))).toBe(false);
  expect(parentsOf(reached, ".shell/links.ts")).toEqual([".shell/boot.ts"]);
});

// A dynamic import is invisible to the walk above, so the walk's guarantee is only as good as
// their absence. Comments are stripped first: a gate that greps source is otherwise fooled by a
// commented-out example of the very thing it forbids.
test("no zoom module smuggles a module in through a dynamic import", () => {
  for (const file of [...graph().keys()].filter((f) => f.includes("/.shell/zoom/"))) {
    expect(stripped(file), `${relative(WEB, file)} uses a dynamic import`)
      .not.toMatch(/\bimport\s*\(/);
  }
});

// PERMITTED, BUT ONLY THIS FAR. The one edge into the classic selection toolbar exists for a
// geometry helper; the moment it grows a second name it is a component dependency, and the page
// is wearing furniture it was built to do without. Comments are stripped first -- a source-text
// gate is otherwise fooled by a commented-out example of the thing it forbids.
test("the only thing zoom takes from the classic toolbar is placeToolbar", () => {
  const source = stripped(resolve(HERE, "select.ts"));
  const edges = [...source.matchAll(/import\s*\{([^}]*)\}\s*from\s*["'][^"']*floating-toolbar[^"']*["']/g)];
  expect(edges, "select.ts should import from floating-toolbar exactly once").toHaveLength(1);
  const named = edges[0]![1]!.split(",").map((name) => name.trim()).filter(Boolean);
  expect(named).toEqual(["placeToolbar"]);

  // And no other module in the walked graph reaches for it at all.
  //
  // COMMENTS STRIPPED HERE TOO (task 3, composer plan). This was the one loop in the file that
  // read RAW source while every other source-text gate around it stripped first -- and the moment
  // `conversation/composer.ts` joined the walked graph it failed on its own header comment, which
  // names `floating-toolbar.tsx` to explain why it does not use it. A gate fooled by prose about
  // its own subject reports an offence that does not exist, and the repair a reader reaches for
  // is deleting the explanation.
  //
  // WIDENED to the whole graph (task 4, composer plan). Was filtered to `f.includes("/.shell/zoom/")`,
  // which meant this loop only ever read zoom's OWN modules -- so an edge from a non-zoom file
  // already in the graph (`web/composer.ts:13` is exactly that shape) was invisible to the one
  // rule written to forbid it. `select.ts` stays the single exemption, pinned by name above.
  //
  // AND NARROWED, IN THE SAME BREATH, FROM `/floating-toolbar/` TO AN IMPORT SPECIFIER. Widening
  // alone turns this red on code that is already correct: `web/keyboard-navigation.ts` (reached
  // through boot.ts, and pre-dating this whole slice) queries `.floating-toolbar.is-open` as a CSS
  // CLASS, twice. That is a DOM selector, not an edge -- it imports nothing, calls nothing, and
  // bundles nothing. A gate cannot tell a reader "you must not import this" and then fail on a
  // string that is not an import; the fix is to match what the sentence actually says. The
  // pattern below matches a module specifier in all three forms a file can write one -- `from
  // "…"`, a bare `import "…"`, and a dynamic `import("…")` -- and nothing else.
  const IMPORTS_TOOLBAR = /(?:from|import)\s*\(?\s*["'][^"']*floating-toolbar[^"']*["']/;
  for (const file of [...graph().keys()].filter((f) => !f.endsWith("select.ts"))) {
    expect(stripped(file), `${relative(WEB, file)} must not import the classic toolbar`)
      .not.toMatch(IMPORTS_TOOLBAR);
  }
});

// PINNED, NOT FORBIDDEN OUTRIGHT -- see the FORBIDDEN comment above. `table-of-contents.ts` is a
// real, committed (Task 4) dependency of `.shell/zoom/sidebar.ts` (`contentsEntries`), and it
// unconditionally imports the classic view at its own top of file; the walk below cannot tell
// that import apart from a real one, so this test proves the ONLY route in is the one already
// accounted for, the same shape as "the shelf and links coupling" above.
test("table-of-contents-view.tsx arrives only through table-of-contents.ts, and no wider", () => {
  const reached = graph();
  const names = [...reached.keys()].map((file) => relative(WEB, file));

  expect(names).toContain("table-of-contents.ts");
  expect(names).toContain("table-of-contents-view.tsx");
  // The COMPLETE parent set. A second, direct import from a zoom module -- discovered before OR
  // after table-of-contents.ts's own edge -- widens this array and fails the exact match.
  expect(parentsOf(reached, "table-of-contents-view.tsx")).toEqual(["table-of-contents.ts"]);
});

// SAME SHAPE, THE OTHER PRE-EXISTING ROUTE -- BUT WITH TWO REAL PARENTS, NOT ONE. `navigator.ts`
// is `boot.ts`'s own back-button/URL routing (predates this slice entirely) and takes `hrefFor`
// from `documents-pane.tsx`. Walking with the COMPLETE-parent-set `graph()` (rather than the
// first-parent-wins version this replaced) surfaces a second, equally pre-existing route:
// `backlinks-view.tsx` also imports `documents-pane.tsx`, and `backlinks-view.tsx` itself is
// reached only through `.shell/links.ts` (already pinned above as boot.ts-only) and through
// `backlinks-foot.ts` (reached only through `.shell/links.ts`, asserted below). Every hop in both
// chains bottoms out at `boot.ts`; none passes through a zoom module -- that is the actual
// guarantee, checked explicitly at each hop rather than assumed from one hardcoded array. The
// pane COMPONENT itself still tree-shakes out of the real bundle (measured: 0 occurrences of
// `useState`/`useEffect`/`useRef`, documents-pane.tsx's own hooks, in the built
// `.shell/zoom/dist/bundle.js`; the bare Preact runtime is already present regardless, same as the
// classic toolbar's own Preact arrives through bootShell's other view modules).
test("documents-pane.tsx arrives only through bootShell's own graph, and no zoom module reaches it", () => {
  const reached = graph();
  const names = [...reached.keys()].map((file) => relative(WEB, file));

  for (const name of ["navigator.ts", "documents-pane.tsx", "backlinks-view.tsx", "backlinks-foot.ts"]) {
    expect(names, `${name} must be reachable`).toContain(name);
  }

  expect(parentsOf(reached, "navigator.ts")).toEqual([".shell/boot.ts"]);
  expect(parentsOf(reached, "backlinks-foot.ts")).toEqual([".shell/links.ts"]);
  expect(parentsOf(reached, "backlinks-view.tsx")).toEqual([".shell/links.ts", "backlinks-foot.ts"].sort());

  // The COMPLETE parent set for documents-pane.tsx itself, and the actual guarantee: neither
  // parent, nor any parent up either chain, is authored inside `.shell/zoom/`.
  const parents = parentsOf(reached, "documents-pane.tsx");
  expect(parents).toEqual(["navigator.ts", "backlinks-view.tsx"].sort());
  expect(anyZoomParent(parents)).toBe(false);
  expect(anyZoomParent(parentsOf(reached, "backlinks-view.tsx"))).toBe(false);
  expect(anyZoomParent(parentsOf(reached, "backlinks-foot.ts"))).toBe(false);
});

// THE SIDEBAR REDERIVES ITS OWN ROWS (documentRows/renderDocuments, contentsEntries/renderOutline)
// RATHER THAN CALLING INTO THE CLASSIC SHELL'S MOUNTS. `createTableOfContents` (table-of-contents.ts)
// and `stateSentence` (shelf-state.ts) both exist and are already reached (see the two tests
// above and documents-view.ts's own `ShelfState` import) -- what must never be true is a zoom
// module calling either NAME, which is the difference between "the module is reachable" (proven
// tree-shaken above) and "zoom code forces it to survive tree-shaking by using it". documents-view.ts's own
// file comment names `stateSentence` in prose ("zoom-shell §9 retires them... its `stateSentence`
// is never called"), which is exactly the trap comment-stripping guards against: a source-text
// gate that did not strip comments would flag that sentence as the very import it forbids.
// Comments are stripped first, matching the dynamic-import and classic-toolbar tests above.
test("the sidebar shell never imports createTableOfContents or stateSentence", () => {
  for (const name of ["sidebar.ts", "documents-view.ts", "outline-view.ts"]) {
    const source = stripped(resolve(HERE, name));
    expect(source, `${name} must not import createTableOfContents`).not.toMatch(/createTableOfContents/);
    expect(source, `${name} must not import stateSentence`).not.toMatch(/stateSentence/);
  }
});

// TASK 5 STEP 3. `graph()` above walks RELATIVE specifiers only (see its own `IMPORTS` regex
// comment) -- a bare `@zettel/marginalia` is invisible to it by design, which is exactly the gap a
// future copy of `blocksToHtml` (reply-render.ts's HTML-escaping renderer) pasted into the tree
// under a relative path would exploit: nothing above would ever see that edge, or flag the
// substitute as the wrong module. This pins the one legitimate route by NAME instead: the package
// import, and only the package import.
test("conversation/view.ts imports blocksToHtml from @zettel/marginalia, never a relative copy", () => {
  const source = stripped(resolve(HERE, "conversation/view.ts"));

  const fromPackage = /import\s*\{[^}]*\bblocksToHtml\b[^}]*\}\s*from\s*["']@zettel\/marginalia["']/.test(source);
  expect(fromPackage, "conversation/view.ts must import blocksToHtml from @zettel/marginalia").toBe(true);

  for (const match of source.matchAll(/import\s*\{([^}]*)\}\s*from\s*["'](\.[^"']+)["']/g)) {
    const named = match[1]!.split(",").map((name) => name.trim());
    expect(named, `blocksToHtml must not arrive via the relative import of ${match[2]}`).not.toContain("blocksToHtml");
  }
});

// THE INVERSION OF THE `reply-editor.ts` PIN (board 2B8-0) -- see the long paragraph inside
// FORBIDDEN for why the pin had to go. A fence entry can only say "do not import this"; the law
// this module carries needs the opposite sentence, so it is written as the opposite sentence.
//
// `reply-editor.ts` is the ONE constructor of a reply surface, and its whole reason for existing is
// that it passes `capabilitiesFor(REPLY_FEATURES)` -- the block vocabulary a reply may hold -- to
// every editor it makes. A composer that called `createEditor` itself would type-check, mount, and
// look identical, while quietly offering gestures (Tab-to-nest, a heading chord) whose result
// `buildReplyRich` refuses at send time. That failure is invisible until someone presses Tab.
//
// So: the zoom composer must reach `createEditor` THROUGH that module and never around it.
test("the zoom composer is born through reply-editor.ts, never through a bare createEditor", () => {
  const composer = stripped(resolve(HERE, "conversation/composer.ts"));

  expect(composer, "conversation/composer.ts must construct its draft through createReplyEditor")
    .toMatch(/import\s*\{[^}]*\bcreateReplyEditor\b[^}]*\}\s*from\s*["'][^"']*reply-editor(?:\.ts)?["']/);

  // AND NO ZOOM MODULE MAY CONSTRUCT ONE ITSELF. Checked over every file authored inside
  // `.shell/zoom/`, not just the composer: the next reply surface on this page (an in-turn editor,
  // a suggestion field) must arrive through the same door, and a rule written only about today's
  // one file would not be there to say so. `reply-editor.ts` is exempt by not being a zoom module.
  for (const file of [...graph().keys()].filter((f) => f.includes("/.shell/zoom/"))) {
    expect(stripped(file), `${relative(WEB, file)} must not import createEditor directly`)
      .not.toMatch(/\bcreateEditor\b/);
  }
});

// INVERTED BY LEVEL 3 (board 22W-0), NOT DELETED. This test used to pin that the conversation view
// constructed no interactive element at all, because the branch a reply count opens onto did not
// exist and "a door that goes nowhere is worse than no door". The branch exists now, so the rule
// becomes its opposite and keeps the same job: the row IS a door, it is a real control a keyboard
// can reach, and it CARRIES THE HANDLE IT OPENS.
//
// The last clause is the one worth gating. `open` is a callback, so a row wired to the wrong handle
// -- the thread's, the previous turn's, a closure over the loop variable -- renders identically and
// navigates somewhere else entirely. `data-turn` is what a browser scene can read back and compare
// against the reply it clicked, and this pins that it is written at all.
test("the reply-count row is a real button that carries the handle it opens", () => {
  const source = stripped(resolve(HERE, "conversation/view.ts"));

  expect(source, "conversation/view.ts must build the reply row as a <button>")
    .toMatch(/createElement\(\s*["']button["']\s*\)/);
  expect(source, "the reply row must carry its own turn handle for a scene to read back")
    .toMatch(/dataset\[\s*["']turn["']\s*\]\s*=/);
  // An anchor is still wrong: every zoom-in on this page goes through the level router, and a real
  // <a> would navigate the address bar itself, outside the router's scroll bookkeeping.
  expect(source, "conversation/view.ts must not create an <a>").not.toMatch(/createElement\(\s*["']a["']\s*\)/);
});

// Companion to the test above, also inverted. The reply-count class was pre-dressed CSS with no
// element to attach to and was deleted as dead in the 2026-09-08 known-gap sweep; Level 3 is the
// feature it was waiting for, so the rule comes back and this pins that the paint and the element
// arrived together. A dressed class with nothing building it, or a built element with no dress,
// each fail here.
//
// The class is not written out below where a source-text gate would meet it twice: `SUMMARY_CLASS`
// is assembled so that this file's own prose about the rule cannot satisfy the assertion.
test("zoom.css dresses the reply-count door, and the view builds it", () => {
  const SUMMARY_CLASS = ".zoom-turn-" + "replies";
  const css = readFileSync(resolve(HERE, "../zoom.css"), "utf8");
  expect(css, "the reply-count door must be dressed").toContain(`${SUMMARY_CLASS} {`);
  expect(stripped(resolve(HERE, "conversation/view.ts")), "and something must build it")
    .toContain(SUMMARY_CLASS.slice(1));
});

// Row 98 adds three builders through the package door, never the retired margin module.
test("Suggest and decisions use marginalia builders and editor dispatch, never Client.suggest", () => {
  for (const [name, builders] of [
    ["select.ts", ["buildSuggestion"]],
    ["conversation/decision.ts", ["buildAccept", "buildReject"]],
  ] as const) {
    const source = stripped(resolve(HERE, name));
    for (const builder of builders) {
      expect(source).toMatch(new RegExp(`import\\s*\\{[^}]*\\b${builder}\\b[^}]*\\}\\s*from\\s*["']@zettel/marginalia["']`));
    }
    expect(source).toContain("editor.dispatchRoot(");
  }
  for (const file of [...graph().keys()].filter((f) => f.includes("/.shell/zoom/"))) {
    expect(stripped(file), `${relative(WEB, file)} must not call Client.suggest`).not.toMatch(/\.suggest\s*\(/);
  }
});
