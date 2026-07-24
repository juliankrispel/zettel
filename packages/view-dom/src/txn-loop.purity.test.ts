// txn-loop.purity.test.ts -- the grep gate for the mount-transaction-seam deferral's
// "teeth" (mount-transaction-seam design doc, "Teeth for the deferral"): asserts
// txn-loop.ts's SOURCE carries zero DOM surface, mirroring scripts/island-gates.sh's
// reference-module purity gates (same style: a runnable check over raw source text, not
// just the type checker -- a `Node`/`Element` overload from `@zettel/model` would still
// typecheck against a structurally-compatible DOM type, so only a textual gate catches a
// literal DOM identifier or import creeping back in).
//
// WHY this gate exists, not just a code-review note: the transaction loop (commit ->
// history -> clock -> notify) already has DOM-free PUBLIC signatures (`Transaction`/`Op`
// in, `Transaction` out) -- the only thing standing between "documented follow-up" and "a
// future headless-core extraction is a file move" is whether the IMPLEMENTATION actually
// matches those signatures. A single stray `HTMLElement` parameter or a
// `import { ... } from "./mount.js"` reintroduces the exact coupling this task exists to
// remove, silently, the next time someone edits txn-loop.ts under time pressure. This test
// makes that regression fail CI instead of surfacing three tasks later.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const txnLoopPath = join(here, "txn-loop.ts");
const source = readFileSync(txnLoopPath, "utf8");

// DOM identifiers a headless (non-browser) runtime does not provide. Word-boundary
// matched so e.g. `StaticRangeLike` or `NodeMap` (real, DOM-free identifiers elsewhere in
// this package) are never false positives -- `\bRange\b`/`\bNode\b` only match the bare
// word, not a substring of a longer identifier.
const DOM_IDENTIFIERS = ["document", "window", "HTMLElement", "Node", "Selection", "Range", "Element", "getSelection"];

// Relative imports into a DOM-typed sibling module: the dependency arrow must point ONE
// way only (mount.ts -> txn-loop.ts), so txn-loop.ts must never import from any of these.
// `./dom` covers a future `dom*.ts` helper module (selection.ts/render.ts/reconcile.ts
// already exist and are covered by name; this catches a not-yet-invented one with the
// same DOM-typed shape).
const DOM_SIBLING_IMPORT_PATTERN = /from\s+["'](\.\/(mount|selection|render|reconcile|dom[^"']*))(\.js)?["']/;

describe("txn-loop.ts purity gate (ADR 017, teeth for the deferral)", () => {
  test("carries no DOM identifier in its source", () => {
    const hits: string[] = [];
    for (const ident of DOM_IDENTIFIERS) {
      const re = new RegExp(`\\b${ident}\\b`, "g");
      const matches = source.match(re);
      if (matches) hits.push(`${ident} (${matches.length}x)`);
    }
    expect(
      hits,
      `txn-loop.ts must contain ZERO DOM identifiers -- found: ${hits.join(", ")}.\n` +
        "The transaction loop's public signatures (Transaction/Op in, Transaction out) are " +
        "already DOM-free; this module's IMPLEMENTATION must match them so a future " +
        "headless-core extraction is a file move, not a refactor. A DOM identifier here " +
        "means the loop reached back into the platform's UI surface directly instead of " +
        "through a caller-supplied hook (see ApplyExternalHooks) -- move it behind a hook " +
        "and pass it in from mount.ts instead.",
    ).toEqual([]);
  });

  test("imports nothing from a DOM-typed sibling module", () => {
    const match = source.match(DOM_SIBLING_IMPORT_PATTERN);
    expect(
      match,
      `txn-loop.ts must not import from a DOM-typed sibling module -- found: ${match?.[0]}.\n` +
        "mount.ts calls INTO txn-loop.ts, never the reverse: the dependency arrow points " +
        "one way only. An import back into mount.ts/selection.ts/render.ts/reconcile.ts " +
        "would make the extraction a refactor (untangling a cycle) instead of a file move.",
    ).toBeNull();
  });

  test("imports only from @zettel/model (plus its own types)", () => {
    const importLines = [...source.matchAll(/^import\s+.*?from\s+["']([^"']+)["'];?\s*$/gm)].map((m) => m[1]!);
    const disallowed = importLines.filter((spec) => spec !== "@zettel/model" && !spec.startsWith("./"));
    // A `./`-relative import is only ever acceptable if it resolves to this module's own
    // sibling type-only files (none exist yet); the DOM-sibling-import test above already
    // rejects the DOM-typed ones by name, so this test's job is narrower: catch a NEW
    // external package creeping in (e.g. `@zettel/projection`, `@zettel/editor`) that
    // would widen the loop's surface beyond the one package it's contracted to depend on.
    expect(
      disallowed,
      `txn-loop.ts may import only from "@zettel/model" -- found extra package import(s): ${disallowed.join(", ")}.\n` +
        "Zero DOM imports means zero imports from any package that itself carries DOM " +
        "types (view-dom's own reconcile/render/selection modules, or a future package " +
        "that re-exports DOM-shaped helpers) -- @zettel/model is the ONLY dependency the " +
        "headless-core extraction gets to keep.",
    ).toEqual([]);
  });
});
