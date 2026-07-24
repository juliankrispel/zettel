// txn-loop.purity.test.ts -- the grep gate for the mount-transaction-seam deferral's
// "teeth" (ADR 017, "Teeth for the deferral"), now guarding the WHOLE @zettel/editor-core
// package. Asserts every source module here carries zero DOM surface, mirroring
// scripts/island-gates.sh's reference-module purity gates (same style: a runnable check over
// raw source text, not just the type checker -- a `Node`/`Element` overload from
// `@zettel/model` would still typecheck against a structurally-compatible DOM type, so only a
// textual gate catches a literal DOM identifier or import creeping back in).
//
// WHY this gate exists, not just a code-review note: the whole point of editor-core is that it
// is DOM-FREE -- the transaction loop (commit -> history -> clock -> notify) and the headless
// replay Store both trade only in `@zettel/model` values (`Transaction`/`Op`/`Doc`). The only
// thing standing between "documented follow-up" and "the DOM mount and the headless client
// genuinely share one core" is whether every IMPLEMENTATION file matches those DOM-free
// signatures. A single stray `HTMLElement` parameter or an `import ... from "@zettel/view-dom"`
// reintroduces exactly the coupling the headless-core slice exists to remove, silently, the
// next time someone edits a file here under time pressure. This test makes that regression
// fail CI instead of surfacing three slices later. It scans the package's whole `src/`
// (excluding this test and any other `*.test.ts`), so it covers txn-loop.ts, store.ts, and
// any module added later.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

const srcDir = dirname(fileURLToPath(import.meta.url));
// Recursive so a module later split into a subdirectory is still scanned -- "the whole package
// src" must mean exactly that, not just the flat top level.
const sourceFiles = readdirSync(srcDir, { recursive: true })
  .map((f) => f.toString())
  .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
  .map((f) => ({ name: f, source: readFileSync(join(srcDir, f), "utf8") }));

// Strip line + block comments before scanning IMPORTS (not DOM identifiers -- those are checked
// against the raw source). This codebase writes multi-line imports and comments that legitimately
// NAME forbidden packages (e.g. "must never import from @zettel/view-dom"); scanning raw text for
// import specifiers would both miss the real multi-line imports and false-positive on those
// comments. Stripping comments first, then matching `from "..."` across the (now comment-free)
// source, catches multi-line and single-line imports alike without the comment false positives.
const stripComments = (src: string): string => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
const importSpecs = (src: string): string[] => {
  const s = stripComments(src);
  const froms = [...s.matchAll(/\bfrom\s*["']([^"']+)["']/g)].map((m) => m[1]!); // import/export ... from "spec"
  const bare = [...s.matchAll(/\bimport\s*["']([^"']+)["']/g)].map((m) => m[1]!); // side-effect import "spec"
  return [...froms, ...bare];
};

// DOM identifiers a headless (non-browser) runtime does not provide. Word-boundary matched
// so e.g. `StaticRangeLike` or `NodeMap` (real, DOM-free identifiers) are never false
// positives -- `\bRange\b`/`\bNode\b` only match the bare word, not a substring of a longer
// identifier.
const DOM_IDENTIFIERS = ["document", "window", "HTMLElement", "Node", "Selection", "Range", "Element", "getSelection"];

describe("@zettel/editor-core purity gate (ADR 017, teeth for the deferral)", () => {
  test("the package ships at least one source module (guards against an empty glob passing vacuously)", () => {
    expect(sourceFiles.map((f) => f.name).sort()).toContain("txn-loop.ts");
  });

  test("no source module carries a DOM identifier", () => {
    const hits: string[] = [];
    for (const { name, source } of sourceFiles) {
      for (const ident of DOM_IDENTIFIERS) {
        const matches = source.match(new RegExp(`\\b${ident}\\b`, "g"));
        if (matches) hits.push(`${name}: ${ident} (${matches.length}x)`);
      }
    }
    expect(
      hits,
      `@zettel/editor-core must contain ZERO DOM identifiers -- found: ${hits.join(", ")}.\n` +
        "This package's whole purpose is a DOM-free core the DOM mount and the headless client " +
        "both drive. A DOM identifier here means a module reached back into the platform's UI " +
        "surface directly instead of through a caller-supplied hook (see ApplyExternalHooks) -- " +
        "move it behind a hook and pass it in from the DOM layer (mount.ts) instead.",
    ).toEqual([]);
  });

  test("every import resolves to @zettel/model or a sibling module in this package", () => {
    // The dependency arrow points ONE way only: the DOM mount and the collaboration client
    // call INTO editor-core, never the reverse. So no module here may import from any package
    // other than @zettel/model -- not @zettel/view-dom (DOM-typed), not @zettel/editor, not
    // @zettel/projection. Relative (`./`) imports are fine: they can only reach sibling modules
    // in THIS package, which the DOM-identifier gate above already proves are DOM-free too.
    const disallowed: string[] = [];
    for (const { name, source } of sourceFiles) {
      for (const spec of importSpecs(source)) {
        if (spec !== "@zettel/model" && !spec.startsWith("./")) disallowed.push(`${name}: ${spec}`);
      }
    }
    expect(
      disallowed,
      `@zettel/editor-core may import only from "@zettel/model" (or its own sibling modules) -- ` +
        `found extra package import(s): ${disallowed.join(", ")}.\n` +
        "Zero DOM imports means zero imports from any package that itself carries DOM types " +
        "(view-dom's reconcile/render/selection, editor's mount re-export) -- @zettel/model is " +
        "the ONLY external dependency this core gets to keep.",
    ).toEqual([]);
  });

  test("the import scan catches a forbidden import in this codebase's multi-line style (guards the gate itself)", () => {
    // The regression this pins: a line-anchored scan misses multi-line imports -- the dominant style
    // here -- so a `from "@zettel/view-dom"` split across lines would slip through. Verify the scan
    // sees single-line, multi-line, AND side-effect forms, and does NOT trip on a comment naming a
    // package.
    const singleLine = `import { mount } from "@zettel/view-dom";`;
    const multiLine = `import {\n  reconcile,\n  type NodeMap,\n} from "@zettel/view-dom";`;
    const sideEffect = `import "@zettel/view-dom/register";`;
    const commentOnly = `// this module must never import from "@zettel/view-dom"\nimport { apply } from "@zettel/model";`;
    expect(importSpecs(singleLine)).toContain("@zettel/view-dom");
    expect(importSpecs(multiLine)).toContain("@zettel/view-dom");
    expect(importSpecs(sideEffect)).toContain("@zettel/view-dom/register"); // full specifier; still flagged (not @zettel/model, not ./)
    expect(importSpecs(commentOnly)).toEqual(["@zettel/model"]); // the comment mention is NOT flagged
  });
});
