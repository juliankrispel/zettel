// THE ONE-CONSTRUCTION-SITE GATE for `HintLink` (Task 9,
// .superpowers/sdd/2026-08-04-reading-api-v1). Same shape as
// `packages/editor-core/src/txn-loop.purity.test.ts`: a runnable check over raw source text, with
// a companion test that proves the scanner by INJECTION rather than by reasoning about it.
//
// WHY A TEXTUAL GATE AND NOT A TYPE. `verifies` (reading.ts) proves a chain's ENDPOINTS -- each
// link's `before`/`after` against the memo entry, against its neighbour, and against the presented
// doc, on both fields. Nothing ties `link.txn` to the transition it claims to describe, and nothing
// at read time can: applying the txn to check it is recompute-grade, which is the entire cost the
// hint exists to avoid. The trust boundary is the seam, and that is final.
//
// So the residual is narrowed instead of closed, and this file is half of the narrowing. "Every
// seam records honestly" is an N-site discipline that decays as N grows -- each new seam is a fresh
// chance to transpose two arguments in a way no test would notice. "The ONE function that builds
// links is honest" is a single-site property, and one review can hold it forever. The other half is
// construction: the differential gates (`reading-fallback.test.ts`'s compound-member gate,
// `reading-index-differential.test.ts`) drive the real seams over `OP_CORPUS` and compare every
// folded state against `recomputeIndex`'s oracle, so a SYSTEMATICALLY dishonest seam still fails in
// CI even though production cannot check any individual link.
//
// WHAT COUNTS AS A CONSTRUCTION SITE, precisely: an object literal naming all three of `txn`,
// `before` and `after`. A CORRUPTION of an already-recorded link (`{ ...link, before: other }`) is
// deliberately NOT one -- that is how the mutation probes in `reading-fallback.test.ts` forge a
// dishonest chain, and a gate that forbade it would forbid proving that verification works.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

// packages/model/src -> the repo root. Scanned WHOLE, both workspaces: a second construction site
// is just as dangerous in `tools/` (the collaboration client, the CLI) as in `packages/`.
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const ROOTS = ["packages", "tools"];
// Hand-rolled rather than `readdirSync(..., { recursive: true })` + filter: the recursive form
// DESCENDS into `node_modules` before anything can filter it out, which on this workspace means
// tens of thousands of files and a worker that dies rather than fails (measured -- it crashed the
// vitest fork). Pruning at the directory boundary keeps the walk to this repo's own source.
const PRUNE = new Set(["node_modules", "dist", ".git"]);
const walk = (root: string, prefix: string): { name: string; source: string }[] =>
  readdirSync(join(root, prefix), { withFileTypes: true }).flatMap((e) => {
    if (e.isDirectory()) return PRUNE.has(e.name) ? [] : walk(root, join(prefix, e.name));
    if (!e.name.endsWith(".ts") && !e.name.endsWith(".tsx")) return [];
    return [{ name: join(prefix, e.name), source: readFileSync(join(root, prefix, e.name), "utf8") }];
  });

const sourceFiles = ROOTS.flatMap((root) => walk(repoRoot, root));

// Comments and string/template literals go first: this repo's comments legitimately SPELL the
// literal shape being forbidden (reading.ts's own header quotes it), and so do this file's
// injection fixtures. Type DECLARATIONS go next -- an `interface` naming all three members
// constructs nothing.
//
// EVERY PATTERN IS BUILT WITH `new RegExp` FROM A STRING, and that is load-bearing rather than
// stylistic: written as a regex LITERAL, the comment strippers' own source text contains the very
// sequences they hunt for (`\/\/g` ends in two adjacent slashes), so the line-comment pass ate its
// own next line, left an unpaired quote, and shifted every later string pairing in this file --
// measured, as a false finding naming this file. In string form no pattern contains an adjacent
// `/`+`/` or `/`+`*`, so the scanner can audit the file that defines it instead of being excluded
// from its own gate.
//
// KNOWN LIMIT, stated rather than discovered later: this is a multi-pass textual strip, not a
// tokenizer. A source line whose STRING contains a comment start would be truncated the same way,
// unpairing later quotes in that file. No file in this repo does that today, and the whole-repo
// assertion below would go RED (a phantom site) rather than silently green if one appeared.
const BLOCK_COMMENT = new RegExp("/\\*[\\s\\S]*?\\*/", "g");
const LINE_COMMENT = new RegExp("/{2}[^\\n]*", "g");
const TEMPLATE = new RegExp("`(?:\\\\.|[^`\\\\])*`", "g");
const DQ = new RegExp('"(?:\\\\.|[^"\\\\\\n])*"', "g");
const SQ = new RegExp("'(?:\\\\.|[^'\\\\\\n])*'", "g");
const INTERFACE = new RegExp("\\binterface\\s+\\w+[^{]*\\{[^{}]*\\}", "g");
const TYPE_ALIAS = new RegExp("\\btype\\s+\\w+\\s*=\\s*\\{[^{}]*\\}", "g");
const BRACE_GROUP = new RegExp("\\{[^{}]*\\}", "g");

const strip = (src: string): string => src
  .replace(BLOCK_COMMENT, "")
  .replace(LINE_COMMENT, "")
  .replace(TEMPLATE, "``")
  .replace(DQ, '""')
  .replace(SQ, "''")
  .replace(INTERFACE, "")
  .replace(TYPE_ALIAS, "");

// A brace group is an object LITERAL, not a statement block, iff every comma-separated member
// starts with an identifier (optionally a spread) and is followed by `:` or nothing. Both halves
// are needed and both were earned: the name test alone flagged
// `recordApplied`'s own FUNCTION BODY in txn-loop.ts -- `{ ...; hints.push(recordHint(before, txn,
// after)); ... }` names all three, and `, txn,` even sits in what looks like key position. The `;`
// cut catches every block this repo actually writes; the member-shape test catches a
// semicolon-less one too (`hints.push(...)` starts with `hints` followed by `.`, not `:`).
const looksLikeObjectLiteral = (group: string): boolean => {
  const body = group.slice(1, -1);
  if (body.includes(";")) return false; // a statement block, not a literal
  return body.split(",").every((member) => member.trim() === "" || /^(\.\.\.)?[A-Za-z_$][\w$]*\s*(:|$)/.test(member.trim()));
};

// Innermost brace groups only (`[^{}]*` cannot cross a nested brace), each tested for all three
// member names. Order-insensitive and shorthand-insensitive on purpose: every permutation of the
// three members, written long or short, is the same site.
export const constructionSites = (src: string): string[] =>
  [...strip(src).matchAll(BRACE_GROUP)]
    .map((m) => m[0]!)
    .filter((g) => /\btxn\b/.test(g) && /\bbefore\b/.test(g) && /\bafter\b/.test(g))
    .filter(looksLikeObjectLiteral)
    .map((g) => g.replace(/\s+/g, " ").trim());

test("the scan sees a real repo (guards against an empty glob passing vacuously)", () => {
  expect(sourceFiles.length).toBeGreaterThan(100);
  expect(sourceFiles.map((f) => f.name)).toContain(join("packages", "model", "src", "reading.ts"));
});

test("exactly ONE function in the repo constructs a HintLink", () => {
  const sites = sourceFiles.flatMap(({ name, source }) =>
    constructionSites(source).map((g) => `${name}: ${g}`));
  expect(
    sites,
    "A HintLink may be built ONLY by `recordHint` (packages/model/src/reading.ts). Read that " +
      "function's header before touching this: read-time verification proves a chain's ENDPOINTS " +
      "and can never tie a link's `txn` to the transition it claims to describe, so the residual " +
      "is held by there being ONE audited function rather than by every seam being careful. " +
      "Call `recordHint(before, txn, after)` from the new seam instead of assembling a literal.",
  ).toEqual([`${join("packages", "model", "src", "reading.ts")}: { txn, before, after }`]);
});

// THE GATE, PROVEN BY INJECTION. Every one of these is a way a second construction site could
// actually be written in this codebase; a scanner that misses any of them certifies less than the
// test above claims. The negative cases matter just as much: a gate that also flagged destructuring
// or a spread-corruption would be un-satisfiable and would be deleted rather than obeyed.
//
// EVERY FIXTURE IS ASSEMBLED, never written out -- so THIS FILE contains no brace group naming all
// three members and is scanned by its own gate above like any other file, rather than excluded from
// it. That is not fastidiousness: a first draft wrote the fixtures literally, and `strip`'s
// comment-then-string pass (a comment start INSIDE a string literal truncates the line, leaving an
// unpaired quote and shifting every later pairing) let one fixture leak through as a real finding.
// The scanner is textual and always will be; assembling the fixtures is how the gate stays able to
// audit the file that defines it.
const T = "txn", B = "before", A = "after";
const lit = (...members: readonly string[]): string => `{ ${members.join(", ")} }`;

test("the scan catches every spelling of a hand-assembled link, and nothing else", () => {
  // POSITIVE: shorthand, explicit, permuted order, multi-line, annotated, and two in one array.
  expect(constructionSites(`const l = ${lit(T, B, A)};`), "shorthand").toHaveLength(1);
  expect(constructionSites(`const l = ${lit(`${T}: t`, `${B}: a`, `${A}: b`)};`), "explicit").toHaveLength(1);
  expect(constructionSites(`const l = ${lit(`${A}: b`, `${T}: t`, `${B}: a`)};`), "permuted").toHaveLength(1);
  expect(constructionSites(`const l: HintLink = {\n  ${T}: t,\n  ${B}: a,\n  ${A}: b,\n};`), "multi-line").toHaveLength(1);
  expect(constructionSites(`push(${lit(T, `${B}: prev`, `${A}: next`)} satisfies HintLink);`), "satisfies").toHaveLength(1);
  expect(constructionSites(`const c = [${lit(`${T}: t1`, `${B}: a`, `${A}: b`)}, ${lit(`${T}: t2`, `${B}: b`, `${A}: c`)}];`), "two in one array").toHaveLength(2);

  // NEGATIVE: the shapes that are NOT construction sites.
  expect(constructionSites(`const ${lit(B, A, "chain")} = twoStep();`), "destructuring").toEqual([]);
  expect(constructionSites(`const broken = ${lit("...link", `${B}: unrelated`)};`), "spread-corruption").toEqual([]);
  expect(constructionSites(`return ${lit(B, "mid", A, "chain")};`), "a fixture bundle, no txn").toEqual([]);
  expect(constructionSites(`${"/".repeat(2)} a link is ${lit(T, B, A)}`), "a line comment naming the shape").toEqual([]);
  expect(constructionSites(`/${"*"} ${lit(T, B, A)} ${"*"}/`), "a block comment naming the shape").toEqual([]);
  expect(constructionSites(`const s = '${lit(T, B, A)}';`), "a string naming the shape").toEqual([]);
  expect(constructionSites(`interface HintLink ${lit(`readonly ${T}: X`, `readonly ${B}: D`, `readonly ${A}: D`)}`), "the type itself").toEqual([]);
  expect(constructionSites(`recordHint(${[B, T, A].join(", ")});`), "the sanctioned call").toEqual([]);
  // A FUNCTION BODY that calls the sanctioned helper. This is the case that actually escaped: the
  // three names all appear, and `, txn,` sits in what a naive key-position test reads as key
  // position. Both the semicolon-ful and semicolon-less spellings must be rejected.
  expect(constructionSites(`const rec = (${B}, ${T}, ${A}) => { chain.push(recordHint(${B}, ${T}, ${A})); };`), "a function body").toEqual([]);
  expect(constructionSites(`const rec = (${B}, ${T}, ${A}) => { chain.push(recordHint(${B}, ${T}, ${A})) };`), "a semicolon-less function body").toEqual([]);
});
