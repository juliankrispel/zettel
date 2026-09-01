import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

// THE ZERO-DEPENDENCY LAW, GATED AS A CLASS, NOT AN INSTANCE.
//
// `serve.ts` says, at every one of `custody`/`mcp`/`grantAtDoor`/`signedOf`/`syncOf`/`relay`/
// `arrangement`, that this router must never import `@zettel/*` at runtime -- everything that
// needs it is injected through `ServeOptions` instead. `seat-grammar.test.ts`'s "drift gate"
// checks ONE such seam by hand (no second seat regex). This checks the general law: starting
// from `serve.ts`, follow every VALUE import (never a `type`-only one -- those are erased before
// node ever sees them) through every relative specifier it reaches, and fail if ANY of them is a
// bare `@zettel/...` specifier.
//
// The existing `package.json`-only gate (this file's sibling `seat-grammar.test.ts`, and this
// package's own manifest) passes mechanically on an empty `dependencies` field while the actual
// import graph can still smuggle `@zettel/collaboration` in through a relative path to a
// zettel-cli module that itself imports it as a value -- exactly what task 2's first pass did
// with `loadDoc`. This is the gate that would have caught it: it does not care whether the
// specifier is a workspace package or an npm one, only whether `serve.ts`'s own boot ever
// executes it.
//
// STATIC, NOT A CHILD-PROCESS MODULE-LIST INSPECTION. The `typescript` package installed in this
// repo is the new native (Go) compiler and does not expose the classic `ts.createSourceFile`
// AST -- confirmed by `import("typescript")` here resolving to a two-key CJS shim, not the
// compiler API. A regex reader is exactly the tool `seat-grammar.test.ts` already reaches for on
// the same file for the same reason, so this follows that precedent rather than inventing a
// second technique.

const SERVE_TS = resolve(join(import.meta.dirname, "../src/serve.ts"));

interface ImportEdge {
  readonly specifier: string;
  /** False for a `type`-only import/re-export -- erased at compile time, never a runtime pull. */
  readonly isValue: boolean;
}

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
  const re = /\b(?:import|export)\s+(type\s+)?([^;]*?)\s*from\s*["']([^"']+)["'];/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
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

/** Walk every VALUE-reachable relative file from `entry`, and report every `@zettel/*` value
 *  specifier found, with the chain of files that led there. */
const walk = (entry: string): readonly string[] => {
  const violations: string[] = [];
  const visited = new Set<string>();
  const visit = (file: string, chain: readonly string[]): void => {
    if (visited.has(file)) return;
    visited.add(file);
    const src = readFileSync(file, "utf8");
    for (const edge of importEdges(src)) {
      if (!edge.isValue) continue; // erased before node ever runs; cannot pull anything in
      if (edge.specifier.startsWith("@zettel/")) {
        violations.push(`${[...chain, file].join(" -> ")} imports "${edge.specifier}" as a VALUE`);
        continue;
      }
      if (edge.specifier.startsWith(".")) {
        visit(resolve(dirname(file), edge.specifier), [...chain, file]);
      }
      // A bare non-`@zettel` specifier (node:*, and nothing else appears in this graph today) is
      // outside this law's scope -- butler's OWN package.json declaring it would be the gate for
      // that, and it already exists (seat-grammar.test.ts's sibling test in this file).
    }
  };
  visit(entry, []);
  return violations;
};

test("GATE: serve.ts's value-import graph never reaches @zettel/*", () => {
  const violations = walk(SERVE_TS);
  assert.deepEqual(violations, [],
    "serve.ts is a declared zero-dependency relay; anything needing @zettel/* must be injected " +
    "through ServeOptions (see custody/mcp/grantAtDoor/signedOf/syncOf/relay/arrangement), never " +
    "imported here or through a relative path into a zettel-cli module that imports it as a value");
});
