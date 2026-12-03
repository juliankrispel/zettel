import { describe, expect, test } from "vitest";
import { globSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

// PRODUCTION CODE NAMES ITS SCHEMA.
//
// Every reader and writer of block and mark vocabulary takes a schema, and most of them default
// it to `defaultSchema` so a caller with no vocabulary of its own still works. That default is a
// convenience for callers OUTSIDE the packages. Inside them, a call that leans on it silently
// reads the default vocabulary while the surface around it was handed another one: a mount with
// a custom schema whose projector, or whose undo, or whose mark writer quietly used the default.
// Nothing fails; the custom schema is just ignored in one place.
//
// Three rules, over every non-test `.ts` file under `packages/*/src` but fuzz's and test-islands' (comments stripped first, so
// a comment can neither trip a rule nor satisfy one):
//
//   1. `defaultSchema` appears only as a default (`= defaultSchema` followed by `,` `)` or `}`:
//      a parameter default or a destructuring default) or inside an import/export brace list.
//      Any other use reaches for the default vocabulary as a value.
//   2. Every FREE call of a checked name has the identifier `schema` inside its parentheses,
//      outside any string literal.
//      A free call is the name not preceded by `.` or an identifier character (a spread,
//      `...x(`, is free); a definition (`function x(`, `const x(`) and a method signature
//      (`x(...): Type` as an interface or object member) are skipped. An import alias of a
//      checked name (`x as y`) is checked under the original name. History's `undo` and `redo`
//      are checked only under their import aliases (see ALIAS_ONLY).
//   3. No file names `@zettel/test-islands` in a string: its `bound` entry fills the default
//      vocabulary in for tests, and the rest of it is test fixtures.
//
// KNOWN BLIND SPOTS (a regex, not a parser):
//   - Rule 2 only asks that the word `schema` occurs in the parentheses. A nested, unrelated
//     call that passes `schema` (`addMark(doc, 1, 2, "b", id, f(schema))`) satisfies it while
//     `addMark` itself still takes the default.
//   - A checked function reached through a variable (`const f = addMark; f(...)`), a namespace
//     import (`m.addMark(...)` reads as a method call), a parenthesised callee, or a re-export
//     under another name is not seen.
//   - A call inside a ternary that follows `{`, `;`, `}` or `,` and is followed by `:` reads as
//     a member signature and is skipped.
//   - String literals are not parsed: a `//` inside a non-URL string is read as a comment start,
//     and a checked name's text inside a string is read as a call (a loud false positive).
//   - A function passed as a value (`facet.project(r, project)`) is not a call, so a callback
//     that should have been the schema-bound one is not seen.
//   - A bare `undo(`/`redo(` call of history's functions, with no alias, is not seen.
//   - Helpers that default a schema but have no production call today are left out, because
//     a checked name with no inspected call fails the count test: `fromDoc`. So are the
//     helpers not listed in CHECKED (`invertWith`, `diffMarks`,
//     `readBlockProjection`, `diffReading`, ...).

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const CHECKED = [
  "project", "projector", "addMark", "removeMark", "createTxnLoop",
  "planEdit", "corrections", "htmlContent", "adjacentCompatibleLists", "mergeListIntoOps",
  "invert", "undo", "redo",
] as const;
type Checked = typeof CHECKED[number];

// History's `undo` and `redo` share their bare names with the `undo()`/`redo()` methods of the
// editor and mount handles (whose shorthand definitions read as calls), and production code
// imports them under an alias. They are checked under their import aliases only.
const ALIAS_ONLY: ReadonlySet<Checked> = new Set(["undo", "redo"]);

// Calls that take no schema on purpose. Matched by file and by the call text's start.
const ALLOWED: readonly { file: string; call: string; reason: string }[] = [
  {
    file: "packages/model/src/marks.ts",
    call: 'addMark(doc, off, off + 1, "blockType"',
    reason: "turnInto writes the model's own blockType mark, whose edge rule is fixed under every schema",
  },
  {
    file: "packages/model/src/marks.ts",
    call: 'addMark(doc, off, off + 1, "parent"',
    reason: "indent writes the model's own parent mark, whose edge rule is fixed under every schema",
  },
  {
    file: "packages/model/src/transaction.ts",
    call: "invert(${t.meta.origin})",
    reason: "not a call: the text of the inverse's origin string, inside a template literal",
  },
];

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
      && f !== "packages/model/src/default-schema.ts")
    .sort();

const lineOf = (src: string, at: number): number => src.slice(0, at).split("\n").length;

// The index just past the `)` matching the `(` at `open`, skipping string and template literals.
const closeParen = (src: string, open: number): number => {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const c = src[i]!;
    if (c === '"' || c === "'" || c === "`") {
      for (i++; i < src.length && src[i] !== c; i++) if (src[i] === "\\") i++;
      continue;
    }
    if (c === "(") depth++;
    else if (c === ")" && --depth === 0) return i + 1;
  }
  throw new Error(`unbalanced parentheses from offset ${open}`);
};

// `text` with the contents of every string and template literal blanked, so the word `schema`
// inside a string cannot satisfy rule 2.
const blankStrings = (text: string): string => {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    out += c;
    if (c !== '"' && c !== "'" && c !== "`") continue;
    for (i++; i < text.length && text[i] !== c; i++) {
      if (text[i] === "\\") { out += " "; i++; }
      out += text[i] === "\n" ? "\n" : " ";
    }
    if (i < text.length) out += c;
  }
  return out;
};

const IMPORT_EXPORT_LIST = /\b(?:import|export)\s+(?:type\s+)?\{[^}]*\}(?:\s*from\s*["'][^"']*["'])?/g;

interface Finding { readonly where: string; readonly text: string }

const scan = () => {
  const files = sourceFiles();
  const inspected = Object.fromEntries(CHECKED.map((n) => [n, 0])) as Record<Checked, number>;
  const rule1: Finding[] = [];
  const rule2: Finding[] = [];
  const rule3: Finding[] = [];
  const allowUsed = new Set<number>();
  for (const file of files) {
    const src = stripComments(readFileSync(join(repoRoot, file), "utf8"));

    // Rule 3.
    for (const m of src.matchAll(/["'`]@zettel\/test-islands(?:\/[^"'`]*)?["'`]/g)) {
      rule3.push({ where: `${file}:${lineOf(src, m.index)}`, text: m[0] });
    }

    // Rule 1.
    const noLists = src.replace(IMPORT_EXPORT_LIST, blank);
    for (const m of noLists.matchAll(/(?<![\w$.])defaultSchema(?![\w$])/g)) {
      const before = noLists.slice(0, m.index);
      const after = noLists.slice(m.index + m[0].length);
      if (/(?<![=!<>])=\s*$/.test(before) && /^\s*[,)}]/.test(after)) continue;
      const line = lineOf(src, m.index);
      rule1.push({ where: `${file}:${line}`, text: src.split("\n")[line - 1]!.trim() });
    }

    // Rule 2. Aliases first: `import { project as projectPure }` makes `projectPure(` a call of `project`.
    const names = new Map<string, Checked>(CHECKED.filter((n) => !ALIAS_ONLY.has(n)).map((n) => [n, n]));
    for (const list of src.matchAll(/\bimport\s+(?:type\s+)?\{([^}]*)\}/g)) {
      for (const a of list[1]!.matchAll(/(?<![\w$])([\w$]+)\s+as\s+([\w$]+)/g)) {
        if ((CHECKED as readonly string[]).includes(a[1]!)) names.set(a[2]!, a[1] as Checked);
      }
    }
    for (const [spelled, name] of names) {
      // Free means not after `.` or an identifier character; a spread (`...name(`) is still free.
      for (const m of src.matchAll(new RegExp(`(?:(?<=\\.\\.\\.)|(?<![\\w$.]))${spelled.replace(/\$/g, "\\$")}\\s*\\(`, "g"))) {
        const before = src.slice(0, m.index);
        if (/\b(?:function|const)\s+$/.test(before)) continue; // a definition
        const open = m.index + m[0].length - 1;
        const end = closeParen(src, open);
        if (/^\s*:/.test(src.slice(end)) && /(?:^|[{};,])\s*$/.test(before)) continue; // a member signature
        inspected[name]++;
        const text = src.slice(m.index, end);
        if (/(?<![\w$])schema(?![\w$])/.test(blankStrings(text.slice(spelled.length)))) continue;
        const allowed = ALLOWED.findIndex((a) => a.file === file && text.startsWith(a.call));
        if (allowed !== -1) { allowUsed.add(allowed); continue; }
        rule2.push({ where: `${file}:${lineOf(src, m.index)}`, text: text.replace(/\s+/g, " ") });
      }
    }
  }
  const staleAllow = ALLOWED.filter((_, i) => !allowUsed.has(i));
  return { files, inspected, rule1, rule2, rule3, staleAllow };
};

const show = (fs: readonly Finding[]): string => fs.map((f) => `  ${f.where}  ${f.text}`).join("\n");

describe("production code names its schema", () => {
  const result = scan();

  test(`the scan read source files (${result.files.length})`, () => {
    expect(result.files.length).toBeGreaterThan(0);
  });

  test(`every checked name was inspected at least once ${JSON.stringify(result.inspected)}`, () => {
    const none = CHECKED.filter((n) => result.inspected[n] === 0);
    expect(none, `no call inspected for: ${none.join(", ")} (counts: ${JSON.stringify(result.inspected)})`).toEqual([]);
  });

  test("rule 1: defaultSchema is used only as a default or in an import/export list", () => {
    expect(result.rule1.length, `defaultSchema used as a value:\n${show(result.rule1)}`).toBe(0);
  });

  test("rule 2: every free call of a checked name passes a schema", () => {
    expect(result.rule2.length, `calls that pass no schema:\n${show(result.rule2)}`).toBe(0);
  });

  test("rule 3: no file imports @zettel/test-islands", () => {
    expect(result.rule3.length, `imports of a tests-only package:\n${show(result.rule3)}`).toBe(0);
  });

  test("every allow-list entry still matches a call", () => {
    expect(result.staleAllow.map((a) => `${a.file}  ${a.call}`)).toEqual([]);
  });
});
