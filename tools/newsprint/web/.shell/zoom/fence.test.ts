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

const edgesFrom = (file: string): string[] => {
  const source = readFileSync(file, "utf8");
  const out: string[] = [];
  for (const match of source.matchAll(IMPORTS)) {
    const spec = match[1] ?? match[2];
    if (spec === undefined) continue;
    // `.tsx`/`.ts`/`.js` are written explicitly in this repo, so the specifier resolves as-is.
    out.push(resolve(dirname(file), spec));
  }
  return out;
};

/** Every relative module reachable from the zoom entry, with the edge that first reached it. */
const graph = (): Map<string, string> => {
  const seen = new Map<string, string>([[ENTRY, "(entry)"]]);
  const queue = [ENTRY];
  while (queue.length > 0) {
    const file = queue.shift()!;
    for (const next of edgesFrom(file)) {
      if (seen.has(next)) continue;
      try {
        readFileSync(next, "utf8");
      } catch {
        continue; // a .css or .js side-effect import that is not a module we walk
      }
      seen.set(next, relative(WEB, file));
      queue.push(next);
    }
  }
  return seen;
};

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
  // `left-pane-shell.ts` does not exist in this codebase yet and nothing reaches it today -- a
  // forward guard, per Task 5, against the classic shell's own left-pane surface ever being
  // imported into the zoom sidebar.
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
  for (const [file, via] of reached) {
    const name = relative(WEB, file);
    if (FORBIDDEN.some((bad) => name === bad)) offences.push(`${via} -> ${name}`);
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
  expect(reached.get(resolve(WEB, ".shell/shelf.ts"))).toBe(".shell/boot.ts");
  expect(reached.get(resolve(WEB, ".shell/links.ts"))).toBe(".shell/boot.ts");

  // No zoom module of its own may reach for them.
  for (const [file, via] of reached) {
    const name = relative(WEB, file);
    if (name === ".shell/shelf.ts" || name === ".shell/links.ts") {
      expect(via, `${name} must be reached only through boot.ts`).toBe(".shell/boot.ts");
    }
  }
});

// A dynamic import is invisible to the walk above, so the walk's guarantee is only as good as
// their absence. Comments are stripped first: a gate that greps source is otherwise fooled by a
// commented-out example of the very thing it forbids.
test("no zoom module smuggles a module in through a dynamic import", () => {
  const stripped = (file: string): string => readFileSync(file, "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");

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
  const source = readFileSync(resolve(HERE, "select.ts"), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
  const edges = [...source.matchAll(/import\s*\{([^}]*)\}\s*from\s*["'][^"']*floating-toolbar[^"']*["']/g)];
  expect(edges, "select.ts should import from floating-toolbar exactly once").toHaveLength(1);
  const named = edges[0]![1]!.split(",").map((name) => name.trim()).filter(Boolean);
  expect(named).toEqual(["placeToolbar"]);

  // And no other zoom module reaches for it at all.
  for (const file of [...graph().keys()].filter((f) => f.includes("/.shell/zoom/") && !f.endsWith("select.ts"))) {
    expect(readFileSync(file, "utf8"), `${relative(WEB, file)} must not import the classic toolbar`)
      .not.toMatch(/floating-toolbar/);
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
  expect(reached.get(resolve(WEB, "table-of-contents-view.tsx"))).toBe("table-of-contents.ts");

  // No zoom module reaches for the view directly.
  for (const [file, via] of reached) {
    const name = relative(WEB, file);
    if (name === "table-of-contents-view.tsx") {
      expect(via, "table-of-contents-view.tsx must be reached only through table-of-contents.ts")
        .toBe("table-of-contents.ts");
    }
  }
});

// SAME SHAPE, THE OTHER PRE-EXISTING ROUTE. `navigator.ts` is `boot.ts`'s own back-button/URL
// routing (predates this slice entirely) and takes only `hrefFor`, a pure string function, from
// `documents-pane.tsx` -- the pane COMPONENT tree-shakes out of the real bundle (measured: 0
// occurrences of `useState`/`useEffect`/`useRef`, documents-pane.tsx's own hooks, in the built
// `.shell/zoom/dist/bundle.js`; the bare Preact runtime is already present regardless, same as the
// classic toolbar's own Preact arrives through bootShell's other view modules).
test("documents-pane.tsx arrives only through navigator.ts <- boot.ts, and no wider", () => {
  const reached = graph();
  const names = [...reached.keys()].map((file) => relative(WEB, file));

  expect(names).toContain("navigator.ts");
  expect(names).toContain("documents-pane.tsx");
  expect(reached.get(resolve(WEB, "navigator.ts"))).toBe(".shell/boot.ts");
  expect(reached.get(resolve(WEB, "documents-pane.tsx"))).toBe("navigator.ts");

  for (const [file, via] of reached) {
    const name = relative(WEB, file);
    if (name === "navigator.ts") {
      expect(via, "navigator.ts must be reached only through boot.ts").toBe(".shell/boot.ts");
    }
    if (name === "documents-pane.tsx") {
      expect(via, "documents-pane.tsx must be reached only through navigator.ts").toBe("navigator.ts");
    }
  }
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
  const stripped = (file: string): string => readFileSync(file, "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");

  for (const name of ["sidebar.ts", "documents-view.ts", "outline-view.ts"]) {
    const source = stripped(resolve(HERE, name));
    expect(source, `${name} must not import createTableOfContents`).not.toMatch(/createTableOfContents/);
    expect(source, `${name} must not import stateSentence`).not.toMatch(/stateSentence/);
  }
});
