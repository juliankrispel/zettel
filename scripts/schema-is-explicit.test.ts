import { describe, expect, test } from "vitest";
import { globSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

// PRODUCTION CODE NAMES ITS SCHEMA.
//
// Every reader and writer of block and mark vocabulary takes a required schema, so the compiler
// sees a call that names none. What it cannot see is a call that names the wrong one: a mount
// handed a custom schema whose projector, or whose undo, or whose mark writer was passed the
// default vocabulary instead. Nothing fails; the custom schema is just ignored in one place.
//
// Two rules, over every non-test `.ts` file under `packages/*/src` but fuzz's, test-islands' and
// the kit's vocabulary.ts itself (comments stripped first, so a comment can neither trip a rule
// nor satisfy one):
//
//   1. `defaultSchema` appears only inside an import/export brace list. Any other use reaches
//      for the default vocabulary as a value, a parameter default included.
//   2. No file names `@zettel/test-islands` in a string: its `bound` entry fills the default
//      vocabulary in for tests, and the rest of it is test fixtures.
//
// And one over the core alone, packages/{model,projection,editor-core,view-dom,editor}/src:
//
//   3. No file names the kit in a string: not `@zettel/kit`, not a relative path into
//      packages/kit. The core is mechanism; the kit is one vocabulary a host may pass it.
//
// KNOWN BLIND SPOTS (a regex, not a parser): a namespace import (`m.defaultSchema`) or a value
// re-exported under another name is not seen.

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// The same two patterns `whole-record-scan.ts` strips, with each comment blanked character for
// character so offsets and line numbers still match the file.
const blank = (m: string): string => m.replace(/[^\n]/g, " ");
const stripComments = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, blank).replace(/(?<!:)\/\/[^\n]*/g, blank);

const sourceFiles = (): string[] =>
  globSync(join(repoRoot, "packages", "*", "src", "**", "*.ts"))
    .map((abs) => relative(repoRoot, abs).split(sep).join("/"))
    .filter((f) => !f.endsWith(".test.ts") && !f.includes("/dist/")
      && !f.startsWith("packages/fuzz/") && !f.startsWith("packages/test-islands/")
      && f !== "packages/kit/src/vocabulary.ts")
    .sort();
const CORE = ["model", "projection", "editor-core", "view-dom", "editor"].map((p) => `packages/${p}/src/`);

const lineOf = (src: string, at: number): number => src.slice(0, at).split("\n").length;

const IMPORT_EXPORT_LIST = /\b(?:import|export)\s+(?:type\s+)?\{[^}]*\}(?:\s*from\s*["'][^"']*["'])?/g;

interface Finding { readonly where: string; readonly text: string }

const scan = () => {
  const files = sourceFiles();
  const rule1: Finding[] = [];
  const rule2: Finding[] = [];
  const rule3: Finding[] = [];
  let core = 0;
  for (const file of files) {
    const src = stripComments(readFileSync(join(repoRoot, file), "utf8"));
    const noLists = src.replace(IMPORT_EXPORT_LIST, blank);
    for (const m of noLists.matchAll(/(?<![\w$.])defaultSchema(?![\w$])/g)) {
      const line = lineOf(src, m.index);
      rule1.push({ where: `${file}:${line}`, text: src.split("\n")[line - 1]!.trim() });
    }
    for (const m of src.matchAll(/["'`]@zettel\/test-islands(?:\/[^"'`]*)?["'`]/g)) {
      rule2.push({ where: `${file}:${lineOf(src, m.index)}`, text: m[0] });
    }
    if (!CORE.some((p) => file.startsWith(p))) continue;
    core++;
    for (const m of src.matchAll(/["'`](?:@zettel\/kit|(?:\.\.\/)+kit\/)[^"'`]*["'`]/g)) {
      rule3.push({ where: `${file}:${lineOf(src, m.index)}`, text: m[0] });
    }
  }
  return { files, rule1, rule2, rule3, core };
};

const show = (fs: readonly Finding[]): string => fs.map((f) => `  ${f.where}  ${f.text}`).join("\n");

describe("production code names its schema", () => {
  const result = scan();

  test(`the scan read source files (${result.files.length})`, () => {
    expect(result.files.length).toBeGreaterThan(0);
  });

  test("rule 1: defaultSchema is used only in an import/export list", () => {
    expect(result.rule1.length, `defaultSchema used as a value:\n${show(result.rule1)}`).toBe(0);
  });

  test("rule 2: no file imports @zettel/test-islands", () => {
    expect(result.rule2.length, `imports of a tests-only package:\n${show(result.rule2)}`).toBe(0);
  });

  test(`rule 3: no core file names the kit (${result.core} core files read)`, () => {
    expect(result.core).toBeGreaterThan(60);
    expect(result.rule3.length, `core files naming the kit:\n${show(result.rule3)}`).toBe(0);
  });
});
