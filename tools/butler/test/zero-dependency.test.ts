import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

// THE ZERO-DEPENDENCY LAW, GATED AS A CLASS, NOT AN INSTANCE.
//
// `serve.ts` says, at every one of `custody`/`mcp`/`grantAtDoor`/`signedOf`/`syncOf`/`relay`/
// `arrangement`, that this router must never pull a workspace package in at runtime -- everything
// that needs one is injected through `ServeOptions` instead. `seat-grammar.test.ts`'s "drift
// gate" checks ONE such seam by hand (no second seat regex). This checks the general law:
// starting from `serve.ts`, follow every VALUE import (never a `type`-only one -- those are
// erased before node ever sees them) through every relative specifier it reaches, and fail on
// anything that leaves the butler's own tree.
//
// CLASSIFIED BY DESTINATION, NOT BY SPELLING, and that distinction is the whole gate. An earlier
// draft of this file failed a specifier only if the STRING began with `@zettel/` -- while
// `server.ts`, in its first ten lines, reaches `packages/marginalia/src/mentions.ts` by
// relative path. That is the house dialect in this tree, which makes the relative form the
// LIKELY bypass rather than the exotic one: a future `loadDoc` smuggled in as
// `../../../packages/collaboration/src/doc-io.ts` would have sailed straight through a gate whose
// header claimed to catch exactly that. So a value edge is resolved to a path and judged on where
// it LANDS: inside `tools/`, or on the short list below.
//
// THE LAW'S REAL SHAPE, which classifying by destination is what finally makes legible:
// NO PACKAGE BOOT -- except these three leaf modules, by path, which `server.ts` and `clients.ts`
// already relied on before any of this. They are tolerated rather than fixed because they predate
// this gate and removing them is a separate piece of work; they are tolerated as LEAVES, and the
// walk descends into them to keep that true. Each one today imports nothing at all, or nothing
// but types, so the graph stops there -- the day one of them grows a value edge into another
// package, this gate says so.
//
// The existing `package.json`-only gate (this file's sibling `seat-grammar.test.ts`, and this
// package's own manifest) passes mechanically on an empty `dependencies` field while the actual
// import graph can still smuggle `@zettel/collaboration` in through a relative path to a
// zettel-cli module that itself imports it as a value -- exactly what task 2's first pass did
// with `loadDoc`. This is the gate that catches it, by either spelling.
//
// STATIC, NOT A CHILD-PROCESS MODULE-LIST INSPECTION. The `typescript` package installed in this
// repo is the new native (Go) compiler and does not expose the classic `ts.createSourceFile`
// AST -- confirmed by `import("typescript")` here resolving to a two-key CJS shim, not the
// compiler API. A regex reader is exactly the tool `seat-grammar.test.ts` already reaches for on
// the same file for the same reason, so this follows that precedent rather than inventing a
// second technique.

const SERVE_TS = resolve(join(import.meta.dirname, "../src/serve.ts"));
/** The repo root: this file is `tools/butler/test/`, so three levels up. */
const REPO = resolve(join(import.meta.dirname, "../../.."));
/** The one tree `serve.ts`'s boot may walk freely: the butler's own, and its neighbours' sources. */
const TOOLS = join(REPO, "tools");

/**
 * The three leaf modules `tools/butler/src` already imports by relative path, all of them value
 * imports, all of them older than this gate. Named individually and absolutely, so that
 * tolerating them cannot widen into tolerating the packages they live in.
 */
const TOLERATED = new Set([
  join(REPO, "packages/marginalia/src/mentions.ts"),   // server.ts: mentionedSeats
  join(REPO, "packages/model/src/ids.ts"),             // server.ts: pidCompare, serializePositionId
  join(REPO, "packages/collaboration/src/seat-grammar.ts"), // server.ts + clients.ts: seat shapes
]);

const insideTools = (file: string): boolean => file === TOOLS || file.startsWith(TOOLS + sep);

interface ImportEdge {
  readonly specifier: string;
  /** False for a `type`-only import/re-export -- erased at compile time, never a runtime pull. */
  readonly isValue: boolean;
}

/**
 * Strips `//` line comments and `/* *\/` block comments before the specifier scan ever runs.
 *
 * FOUND LIVE, FIX ROUND 1 (2026-09-01): the specifier regex's `[^;]*?` crosses newlines and
 * comment prose freely, so a match can begin at the word `import` INSIDE A COMMENT and swallow
 * the real declaration below it -- inheriting whatever `type`-ness the comment's wording implies.
 * Proven both directions: on `shelf-state.ts`, a comment ending in `...(2026-09-01, Task 4 ...)`
 * text was swallowing forward into the real `import type { Doc }` below it (harmless here, since
 * both ends were already non-value); on synthetic input, a comment containing the bare words
 * "import type" immediately above a genuine VALUE import made the gate classify that import as
 * type-only and never walk it -- silently blind on exactly the edge this gate exists to catch.
 * `serve.ts` itself carries a near-miss at the state-sweeper-kernel import, saved only by
 * backticks around the word `type` breaking the pattern by accident, not by design.
 *
 * Naive but sufficient: the only thing this codebase's `import`/`export ... from "...";` shape
 * can be corrupted by is comment prose ahead of it, and nothing here needs to survive a `//`
 * inside a string literal (import specifiers in this repo are always relative paths or
 * `@zettel/*` bare specifiers -- never a URL).
 */
const stripComments = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");

/**
 * Every `import`/`export ... from "..."` edge in one file's source, split into VALUE vs TYPE.
 *
 * Handles the three shapes this codebase actually writes: `import type { A } from "x"`, mixed
 * named imports with a per-specifier `type` keyword (`import { A, type B } from "x"`), and a
 * default/namespace binding (`import Foo, { A } from "x"` / `import * as Foo from "x"`), which is
 * always a value regardless of what rides alongside it in the same braces. `export { A } from
 * "x"` counts too -- a re-export executes the module exactly as an import does.
 */
const importEdges = (src: string): readonly ImportEdge[] => {
  const out: ImportEdge[] = [];
  const stripped = stripComments(src);
  const re = /\b(?:import|export)\s+(type\s+)?([^;]*?)\s*from\s*["']([^"']+)["'];/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(stripped)) !== null) {
    const wholeTypeOnly = m[1] !== undefined;
    const specifier = m[3]!;
    if (wholeTypeOnly) { out.push({ specifier, isValue: false }); continue; }
    const clause = m[2]!;
    const braceMatch = clause.match(/\{([^}]*)\}/);
    const outsideBraces = clause.replace(/\{[^}]*\}/, "").trim();
    // A default import or `* as X` sitting outside the braces is always a value binding -- only
    // a WHOLE-declaration `import type` (handled above) can make one of those type-only.
    let isValue = outsideBraces.length > 0;
    if (braceMatch) {
      const items = braceMatch[1]!.split(",").map((s) => s.trim()).filter((s) => s.length > 0);
      for (const item of items) if (!/^type\s/.test(item)) { isValue = true; break; }
    }
    out.push({ specifier, isValue });
  }
  return out;
};

test("SANITY: importEdges reads value vs type-only correctly, on fixed input", () => {
  const src = [
    `import type { A } from "./type-only.ts";`,
    `import { B, type C } from "./mixed.ts";`,
    `import { type D, type E } from "./all-typed-named.ts";`,
    `import F from "./default.ts";`,
    `import * as G from "./namespace.ts";`,
    `export { H } from "./reexport.ts";`,
    `export type { I } from "./reexport-type.ts";`,
  ].join("\n");
  const edges = new Map(importEdges(src).map((e) => [e.specifier, e.isValue]));
  assert.equal(edges.get("./type-only.ts"), false);
  assert.equal(edges.get("./mixed.ts"), true, "one untyped named specifier makes the whole edge a value");
  assert.equal(edges.get("./all-typed-named.ts"), false, "every named specifier typed means no value edge");
  assert.equal(edges.get("./default.ts"), true);
  assert.equal(edges.get("./namespace.ts"), true);
  assert.equal(edges.get("./reexport.ts"), true, "a re-export runs the module exactly as an import does");
  assert.equal(edges.get("./reexport-type.ts"), false);
});

// GATE: A COMMENT CANNOT SWALLOW THE DECLARATION BELOW IT. Fix round 1, 2026-09-01 -- see
// `stripComments`'s own header for the two directions this was proven wrong in before the fix.
// Both cases here are synthetic reproductions of the dangerous direction: a comment containing
// the bare words "import type", with no `;` between it and a real VALUE import, used to make the
// regex's `[^;]*?` start matching inside the comment and inherit its type-only-ness.
test("GATE: a comment reading 'import type' does not launder a real value import as type-only", () => {
  const src = [
    `// this file only needs a type, not the value -- import type { Unused } from elsewhere`,
    `import { RealValue } from "./danger.ts";`,
  ].join("\n");
  const edges = new Map(importEdges(src).map((e) => [e.specifier, e.isValue]));
  assert.equal(edges.get("./danger.ts"), true, "the real import must still be seen as a VALUE edge");
});

test("GATE: a block comment mentioning 'import type' does not launder a real value import either", () => {
  const src = [
    `/* note: elsewhere we do import type { Unused } from "nowhere" for docs */`,
    `import { RealValue } from "./danger2.ts";`,
  ].join("\n");
  const edges = new Map(importEdges(src).map((e) => [e.specifier, e.isValue]));
  assert.equal(edges.get("./danger2.ts"), true, "the real import must still be seen as a VALUE edge");
});

/**
 * Walk every VALUE-reachable file from `entry`, and report every edge that leaves `tools/`.
 *
 * Two spellings reach the same place and both are reported: a bare `@zettel/*` specifier (which
 * resolves through node_modules, so there is no path to judge -- the string IS the destination),
 * and a relative specifier that lands outside `tools/`. Reporting the resolved path rather than
 * the specifier is deliberate: `../../../packages/model/src/doc.ts` says nothing about which law
 * it broke until you have counted the dots yourself.
 */
const walk = (entry: string): { violations: readonly string[]; reached: ReadonlySet<string> } => {
  const violations: string[] = [];
  const visited = new Set<string>();
  const visit = (file: string, chain: readonly string[]): void => {
    if (visited.has(file)) return;
    visited.add(file);
    const src = readFileSync(file, "utf8");
    for (const edge of importEdges(src)) {
      if (!edge.isValue) continue; // erased before node ever runs; cannot pull anything in
      const from = [...chain, file].map((f) => relative(REPO, f)).join(" -> ");
      if (edge.specifier.startsWith("@zettel/")) {
        violations.push(`${from} imports "${edge.specifier}" as a VALUE (a workspace package)`);
        continue;
      }
      if (!edge.specifier.startsWith(".")) continue;
      // A bare non-`@zettel` specifier (node:*, and nothing else appears in this graph today) is
      // outside this law's scope -- butler's OWN package.json declaring it would be the gate for
      // that, and it already exists (seat-grammar.test.ts's sibling test in this file).
      const target = resolve(dirname(file), edge.specifier);
      if (!insideTools(target) && !TOLERATED.has(target)) {
        violations.push(
          `${from} imports "${edge.specifier}" as a VALUE, which resolves OUTSIDE tools/ to ` +
          `${relative(REPO, target)}`);
        continue;
      }
      // Tolerated modules are descended into as well, which is what keeps "leaf" a fact rather
      // than an assumption: a tolerated module that grows a value edge into another package is
      // reported at that edge.
      visit(target, [...chain, file]);
    }
  };
  visit(entry, []);
  return { violations, reached: visited };
};

test("GATE: serve.ts's value-import graph never boots a workspace package", () => {
  const { violations } = walk(SERVE_TS);
  assert.deepEqual(violations, [],
    "serve.ts is a declared zero-dependency relay; anything needing a workspace package must be " +
    "injected through ServeOptions (see custody/mcp/grantAtDoor/signedOf/syncOf/relay/" +
    "arrangement), never imported here -- by bare specifier OR by a relative path out of tools/, " +
    "which is the spelling server.ts's own imports make the natural one");
});

// AN ALLOWLIST NOBODY CHECKS IS A HOLE WITH A COMMENT ON IT. Three entries are tolerated because
// they predate this gate and are actually relied on; the moment one stops being relied on it must
// be deleted, or it sits there quietly permitting an import nothing makes any more.
test("GATE: every tolerated module is still actually reached, so the list cannot rot", () => {
  const { reached } = walk(SERVE_TS);
  const unused = [...TOLERATED].filter((file) => !reached.has(file)).map((f) => relative(REPO, f));
  assert.deepEqual(unused, [],
    "these modules are on the tolerated list but nothing in serve.ts's value graph imports them " +
    "any more; delete them from TOLERATED rather than leaving a standing permission");
});
