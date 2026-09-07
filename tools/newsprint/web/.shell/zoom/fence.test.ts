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
