import { expect, test } from "vitest";
import { existsSync, globSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { ALLOWED, NOT_A_NAME_HERE } from "./core-names-allowlist.js";

// THE CORE NAMES NO BUILT-IN TYPE -- a count that may only go down, until it reaches zero.
//
// The core packages are mechanism: they must work for any schema a host passes in, so none of
// them should name a block, mark, inline object or island the default vocabulary happens to
// ship. Today they do. The built-in vocabulary is moving out to its own package; this gate makes
// what is left visible, file by file, and refuses any new line that names one.
//
// SCOPE: every `*.ts` under packages/{model,projection,editor-core,view-dom,editor}/src, except
// `*.test.ts`, `*.fixture.ts` and `*.d.ts`. The vocabulary and its behaviour moved out to
// packages/kit, which is not core and is not scanned; what is left in core is counted.
//
// WHAT COUNTS, per line (a line counts once however many hits it has):
//   1. A string literal -- '...', "..." or a backtick template with NO interpolation -- whose
//      whole content is exactly a built-in type name. The names are read from the code
//      (the kit's `blocks` and `marks`, @zettel/review's `marks` and `inlineObjects`, and the island
//      packages' views), not typed here.
//   2. An identifier that IS the default vocabulary or its default behaviour (IDENTIFIERS below),
//      and a string naming a package that is the vocabulary (PACKAGES below): an import, an
//      export-from, a dynamic `import()`.
//
// HOW: `lex` below walks the source once, character by character, as a tokenizer does: it knows
// when it is in a string, a template, a comment or a regex literal. So a name in a `//` or
// `/* */` comment (JSDoc included) is never seen, a `//` inside a string is part of the string,
// and a quote inside a regex literal does not open a string. (The repo's TypeScript is 7.x, the
// native build, which ships no JS parser API, so there is no compiler to ask.) A lexer that loses
// its place fails LOUDLY rather than under-counting: a '...' or "..." string reaching a raw line
// end, a regex reaching a line end, or a file ending inside a string, template, comment or `${`
// throws, naming the file and line.
//
// WHAT IT CANNOT SEE, stated:
//   - A name built at run time: `"para" + "graph"`, `` `heading-${n}` `` (a template with any
//     interpolation is not counted), `["bo", "ld"].join("")`, or spelled with an escape
//     (`"\x62old"`): a literal is compared as written.
//   - A name as an unquoted property key or identifier (`{ paragraph: ... }`, `x.bold`): rule 1
//     is about string literals only.
//   - A name reached through a value: `schema.textBlock`, a constant imported from elsewhere.
//   - Counting is per LINE, so reformatting moves the count: one import split over five lines
//     can turn one counted line into several.
//   - A regex literal is told from a division by the token before the `/`. After `)` or `}` it is
//     read as a division, so `if (x) /re/.test(s)` is misread; after a postfix `!` or `++` a
//     division is read as a regex. A misread that skips code silently is possible; when this gate
//     was written, a raw-line grep of the same names over the same files found no code line the
//     lexer missed (every extra grep line was a comment).
//   - The total is printed by the last test's console.log, which vitest's default reporter hides
//     for a passing file; `--reporter=dot` shows it.
// Counted on purpose: a string literal TYPE (`type T = "bold"`) is a string literal, so it counts;
// so is a string used as an HTML tag or an unrelated word (see NOT_A_NAME_HERE in the allowlist
// for the hits read and judged not to be a name).

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SCOPE = ["model", "projection", "editor-core", "view-dom", "editor"] as const;

// The kit's own names (what `packages/kit/src/index.ts` exports that is vocabulary or its
// behaviour), and the names the default vocabulary had in core before it moved, so none comes back.
// `defaultPaste` is not here: it stayed in core as the paste that reads HTML by whatever views are
// listed, and names no vocabulary.
const IDENTIFIERS: ReadonlySet<string> = new Set([
  "kit", "markdownTyping", "markdownPaste", "markdownWriter", "toMarkdown", "fromMarkdown", "todoSiblings",
  "toggleList", "toggleTodoList", "wrapInDetails", "setBlockType", "promptLink", "intoList",
  "adjacentCompatibleLists", "listFamilyOf", "safeHref",
  "defaultSchema", "defaultBlocks", "defaultMarks", "defaultInlineObjects", "defaultDefinitions",
  "defaultViews", "defaultKeys", "defaultBindings", "builtinViews", "editorSchema",
  // @zettel/review's own names.
  "review", "authorOf", "authorship", "markOpAt", "deleterOf",
  // Deleted when the attribution helpers left the model, so none comes back.
  "markAuthorOf", "liveClaimsCovering", "addedSince",
]);
const PACKAGES = ["@zettel/kit", "@zettel/review", "@zettel/island-table", "@zettel/island-figure"] as const;
const isVocabularyPackage = (spec: string): boolean => PACKAGES.some((p) => spec === p || spec.startsWith(`${p}/`));

// ---- loading: inside tests only, so a broken import is a red test, never a suite of 0 tests ----

let loaded: Promise<ReadonlySet<string>> | undefined;
const loadNames = () => loaded ??= (async () => {
  const { blocks, marks } = await import("../packages/kit/src/vocabulary.ts");
  const { marks: reviewMarks, inlineObjects } = await import("../packages/review/src/index.ts");
  const { table } = await import("../packages/island-table/src/index.ts");
  const { figure, file } = await import("../packages/island-figure/src/index.ts");
  return new Set<string>([
    ...[blocks, marks, reviewMarks, inlineObjects].flatMap((defs) => Object.values(defs).map((d) => d.name)),
    ...[table, figure, file].map((v) => v.definition.name),
  ]);
})();

// ---- the lexer and scanner: pure, so they can be tested on made-up source ----

interface Token { readonly kind: "string" | "ident"; readonly text: string; readonly line: number }

// After one of these words a `/` starts a regex literal, not a division.
const BEFORE_REGEX = new Set(["return", "typeof", "instanceof", "in", "of", "new", "delete", "void", "throw", "case", "do", "else", "yield", "await"]);

/** The string literals (content as written; a template only when it has no `${}`) and the
 *  identifiers of `src`, each with the line it starts on. Comments and regex literals are skipped. */
const lex = (src: string): Token[] => {
  const out: Token[] = [];
  const n = src.length;
  const templates: { depth: number; line: number }[] = []; // one per open `${`
  let i = 0;
  let line = 1;
  let depth = 0;
  let regexOk = true;
  const fail = (what: string, at: number): never => { throw new Error(`line ${at}: ${what}`); };
  // From `i`, inside a template's text: to its closing backtick, or to a `${` (pushed).
  const templateText = (start: number, interpolated: boolean, from: number): void => {
    for (;;) {
      if (i >= n) fail("a template literal never closes", start);
      const c = src[i]!;
      if (c === "\\") { if (src[i + 1] === "\n") line++; i += 2; continue; }
      if (c === "\n") { line++; i++; continue; }
      if (c === "`") {
        if (!interpolated) out.push({ kind: "string", text: src.slice(from, i), line: start });
        i++; regexOk = false; return;
      }
      if (c === "$" && src[i + 1] === "{") { templates.push({ depth, line: start }); i += 2; regexOk = true; return; }
      i++;
    }
  };
  while (i < n) {
    const c = src[i]!;
    if (c === "\n") { line++; i++; continue; }
    if (c === " " || c === "\t" || c === "\r") { i++; continue; }
    if (c === "/" && src[i + 1] === "/") { while (i < n && src[i] !== "\n") i++; continue; }
    if (c === "/" && src[i + 1] === "*") {
      const end = src.indexOf("*/", i + 2);
      if (end === -1) fail("a block comment never closes", line);
      for (let j = i; j < end; j++) if (src[j] === "\n") line++;
      i = end + 2; continue;
    }
    if (c === '"' || c === "'") {
      const start = line;
      let j = i + 1;
      for (;;) {
        if (j >= n) fail("a string literal never closes", start);
        const d = src[j]!;
        if (d === "\\") { if (src[j + 1] === "\n") line++; j += 2; continue; }
        if (d === "\n") fail("a string literal reaches a line end (the lexer lost its place?)", start);
        if (d === c) break;
        j++;
      }
      out.push({ kind: "string", text: src.slice(i + 1, j), line: start });
      i = j + 1; regexOk = false; continue;
    }
    if (c === "`") { i++; templateText(line, false, i); continue; }
    if (c === "/" && regexOk) {
      const start = line;
      let j = i + 1;
      let inClass = false;
      for (;;) {
        if (j >= n || src[j] === "\n") fail("a regex literal reaches a line end (the lexer lost its place?)", start);
        const d = src[j]!;
        if (d === "\\") { j += 2; continue; }
        if (d === "[") inClass = true;
        else if (d === "]") inClass = false;
        else if (d === "/" && !inClass) break;
        j++;
      }
      j++;
      while (j < n && /[\w$]/.test(src[j]!)) j++;
      i = j; regexOk = false; continue;
    }
    if (/[A-Za-z_$]/.test(c)) {
      let j = i + 1;
      while (j < n && /[\w$]/.test(src[j]!)) j++;
      const word = src.slice(i, j);
      out.push({ kind: "ident", text: word, line });
      i = j; regexOk = BEFORE_REGEX.has(word); continue;
    }
    if (/[0-9]/.test(c)) {
      let j = i + 1;
      while (j < n && /[\w.]/.test(src[j]!)) j++;
      i = j; regexOk = false; continue;
    }
    if (c === "{") { depth++; i++; regexOk = true; continue; }
    if (c === "}") {
      const open = templates[templates.length - 1];
      i++;
      if (open !== undefined && open.depth === depth) { templates.pop(); templateText(open.line, true, i); continue; }
      depth--; regexOk = false; continue;
    }
    i++;
    regexOk = c !== ")" && c !== "]";
  }
  if (templates.length > 0) fail("a template's `${` never closes", templates[templates.length - 1]!.line);
  return out;
};

interface Hit { readonly line: number; readonly text: string }

/** One hit per line that names a built-in, in line order. */
const scanSource = (source: string, names: ReadonlySet<string>): Hit[] => {
  const lines = new Set<number>();
  for (const t of lex(source)) {
    if (t.kind === "string" ? names.has(t.text) || isVocabularyPackage(t.text) : IDENTIFIERS.has(t.text)) lines.add(t.line);
  }
  const text = source.split("\n");
  return [...lines].sort((a, b) => a - b).map((l) => ({ line: l, text: text[l - 1]!.trim() }));
};

const sourceFiles = (root: string): string[] =>
  SCOPE.flatMap((pkg) => globSync(join(root, "packages", pkg, "src", "**", "*.ts")))
    .map((abs) => relative(root, abs).split(sep).join("/"))
    .filter((f) => !f.endsWith(".test.ts") && !f.endsWith(".fixture.ts") && !f.endsWith(".d.ts")
      && !/\/(dist|demo|e2e)\//.test(f))
    .sort();

let scanned: Promise<{ files: string[]; hits: Map<string, Hit[]>; names: ReadonlySet<string> }> | undefined;
const scanRepo = () => scanned ??= (async () => {
  const names = await loadNames();
  const files = sourceFiles(REPO);
  const hits = new Map<string, Hit[]>();
  for (const f of files) {
    let h: Hit[];
    try { h = scanSource(readFileSync(join(REPO, f), "utf8"), names); } catch (e) { throw new Error(`${f}: ${(e as Error).message}`); }
    if (h.length > 0) hits.set(f, h);
  }
  return { files, hits, names };
})();

// ---- the ratchet: pure, so both directions can be tested on made-up counts ----

const judge = (
  measured: ReadonlyMap<string, number>, allowed: Readonly<Record<string, number>>, exists: (file: string) => boolean,
): { over: string[]; under: string[]; gone: string[] } => {
  const over: string[] = [];
  const under: string[] = [];
  const gone: string[] = [];
  for (const [file, n] of measured) if (n > (allowed[file] ?? 0)) over.push(file);
  for (const [file, n] of Object.entries(allowed)) {
    if (!exists(file)) { gone.push(file); continue; }
    const now = measured.get(file) ?? 0;
    if (now < n) under.push(`${file}: allowed ${n}, found ${now} -> ${now === 0 ? "delete the row" : `lower it to ${now}`}`);
  }
  return { over: over.sort(), under: under.sort(), gone: gone.sort() };
};

// ---- the scanner's own tests ----

const unit = (src: string): number[] => scanSource(src, new Set(["paragraph", "bold", "heading-2"])).map((h) => h.line);

test("scanner: a name in a // or /* */ comment, or in JSDoc, is not counted", () => {
  expect(unit('// "paragraph"\n/* "bold" defaultSchema\n "bold" */\n/** {@link defaultSchema} "bold" */\nconst x = 1;')).toEqual([]);
});

test("scanner: a // inside a string is not a comment, so a name after it still counts", () => {
  expect(unit('const a = "a // b", t = "bold";')).toEqual([1]);
  expect(unit("const u = 'https://x'; const t = `bold`;")).toEqual([1]);
});

test("scanner: only a literal whose WHOLE content is a name counts", () => {
  expect(unit('const a = "paragraphs", b = "bolded", c = "Bold", d = " bold", e = "heading";')).toEqual([]);
  expect(unit("const a = 'bold';\nconst b = `heading-2`;\ntype T = \"paragraph\";")).toEqual([1, 2, 3]);
});

test("scanner: a template with interpolation and a concatenation are not counted (stated holes)", () => {
  expect(unit("const a = `${x}bold`, b = \"bo\" + \"ld\", c = `heading-${n}`;")).toEqual([]);
});

test("scanner: a string inside a template's ${} is a string; the template's own text is not", () => {
  expect(unit("const a = `x ${f({ k: \"bold\" })} paragraph`;\nconst b = \"paragraph\";")).toEqual([1, 2]);
  expect(unit("const a = `\n${y}\nbold`;\nconst b = 'bold';")).toEqual([4]);
});

test("scanner: a line counts once however many hits it has, and lines are numbered across multi-line literals", () => {
  expect(unit('f("bold", "paragraph", defaultSchema, markdownTyping);\ng("bold");')).toEqual([1, 2]);
  expect(unit("const t = `a\nb\nc`;\n/*\n*/\nh('bold');")).toEqual([6]);
});

test("scanner: listed identifiers count exactly, case and all; other identifiers do not", () => {
  expect(unit("MarkdownTyping(x);\nlet markdownTyping: T;\nconst y = a.defaultViews;\nconst defaultSchemas = 1;")).toEqual([2, 3]);
});

test("scanner: a regex literal holding a quote or slash does not desynchronise the strings after it", () => {
  expect(unit('const r = /"/;\nconst s = /`/g;\nconst c = /[/"]/;\nif (x) return /\'/.test(y);\nconst t = "bold";')).toEqual([5]);
  expect(unit('const half = a / 2, b = c / d; const t = "bold";')).toEqual([1]);
});

test("scanner: an import from a vocabulary package counts, a similar name does not", () => {
  expect(unit('import { x } from "@zettel/kit";\nimport y from "@zettel/island-figure/sub";\nimport z from "@zettel/kitchen-sink";\nexport * from "@zettel/island-table";')).toEqual([1, 2, 4]);
});

test("scanner: a lexer that loses its place throws, never under-counts", () => {
  expect(() => unit('const a = "bold;\nconst b = 1;')).toThrow(/line 1: a string literal reaches a line end/);
  expect(() => unit("const a = `bold;")).toThrow(/template literal never closes/);
  expect(() => unit("/* bold")).toThrow(/block comment never closes/);
});

test("judge: over, under (with the number to write) and gone", () => {
  const r = judge(new Map([["a.ts", 3], ["b.ts", 1], ["new.ts", 1]]), { "a.ts": 2, "b.ts": 2, "c.ts": 1, "gone.ts": 1 }, (f) => f !== "gone.ts");
  expect(r.over).toEqual(["a.ts", "new.ts"]);
  expect(r.under).toEqual(["b.ts: allowed 2, found 1 -> lower it to 1", "c.ts: allowed 1, found 0 -> delete the row"]);
  expect(r.gone).toEqual(["gone.ts"]);
});

// ---- the gate ----

test("the names come from the code, and include the ones this gate is anchored on", async () => {
  const names = await loadNames();
  expect(names.size).toBeGreaterThan(10);
  for (const n of ["paragraph", "bold", "mention", "table", "figure", "file", "suggest-insert"]) expect([...names]).toContain(n);
});

test("the scan is not vacuous: it read the core and found the anchor hits", async () => {
  const { files, hits, names } = await scanRepo();
  expect(files.length, "files scanned").toBeGreaterThan(60);
  expect(files).toContain("packages/editor/src/editor.ts");
  expect(files.some((f) => f.startsWith("packages/kit/")), "the kit is not core").toBe(false);
  expect(hits.size, "some core file still hits").toBeGreaterThan(0);
  // The scanner, run on the kit itself, finds its type names, its identifiers and its packages.
  const kitHits = (file: string) => scanSource(readFileSync(join(REPO, file), "utf8"), names);
  expect(kitHits("packages/kit/src/vocabulary.ts").some((h) => h.text.includes('"paragraph"'))).toBe(true);
  expect(kitHits("packages/kit/src/index.ts").some((h) => h.text.startsWith("export const kit"))).toBe(true);
  expect(kitHits("packages/outsider-probe/src/index.ts").some((h) => h.text.includes('"@zettel/kit"'))).toBe(true);
});

test("no file names more built-in types than it is allowed, and no unlisted file names any", async () => {
  const { hits } = await scanRepo();
  const { over } = judge(new Map([...hits].map(([f, h]) => [f, h.length])), ALLOWED, (f) => existsSync(join(REPO, f)));
  const show = over.map((f) =>
    `${f}: allowed ${ALLOWED[f] ?? 0}, found ${hits.get(f)!.length}\n` + hits.get(f)!.map((h) => `  ${f}:${h.line}  ${h.text}`).join("\n"));
  expect(
    show,
    "A core file names a built-in block, mark, inline object or island type on more lines than it " +
      "is allowed (an unlisted file is allowed none). The core is mechanism: take the vocabulary from " +
      "the schema the host passes in, or put the code with the vocabulary.\n" + show.join("\n"),
  ).toEqual([]);
});

test("the ratchet turns one way: a smaller count is lowered in the allowlist, a gone file's row deleted", async () => {
  const { hits } = await scanRepo();
  const { under, gone } = judge(new Map([...hits].map(([f, h]) => [f, h.length])), ALLOWED, (f) => existsSync(join(REPO, f)));
  expect(under, "Fewer lines name built-in types: good, and still red. Write the new number into scripts/core-names-allowlist.ts.").toEqual([]);
  expect(gone, "A listed file no longer exists: delete its row from scripts/core-names-allowlist.ts.").toEqual([]);
});

test("the allowlist's shape is valid, and every not-a-name note still fits its file", async () => {
  const { hits } = await scanRepo();
  for (const [file, n] of Object.entries(ALLOWED)) expect(Number.isInteger(n) && n > 0, `${file}: ${n}`).toBe(true);
  const noted = new Map<string, number>();
  for (const e of NOT_A_NAME_HERE) {
    expect(Number.isInteger(e.count) && e.count > 0, `${e.file}: ${e.count}`).toBe(true);
    expect(e.reason.trim().length, `${e.file}: empty reason`).toBeGreaterThan(0);
    expect(Object.keys(ALLOWED), `noted file not in ALLOWED: ${e.file}`).toContain(e.file);
    noted.set(e.file, (noted.get(e.file) ?? 0) + e.count);
  }
  const overNoted = [...noted].filter(([f, n]) => n > (hits.get(f)?.length ?? 0)).map(([f, n]) => `${f}: noted ${n}, found ${hits.get(f)?.length ?? 0}`);
  expect(overNoted, "more hits noted as not a name than the file has").toEqual([]);
});

test("report: the count today", async () => {
  const { hits, names } = await scanRepo();
  const total = [...hits.values()].reduce((n, h) => n + h.length, 0);
  const notes = NOT_A_NAME_HERE.reduce((n, e) => n + e.count, 0);
  const byPkg = new Map<string, number>();
  for (const [f, h] of hits) { const p = f.split("/")[1]!; byPkg.set(p, (byPkg.get(p) ?? 0) + h.length); }
  console.log(
    `[core names no types] names: ${total} (of which ${notes} are noted as not a name)\n` +
      `  by package: ${SCOPE.map((p) => `${p} ${byPkg.get(p) ?? 0}`).join(", ")}\n` +
      `  by file:\n${[...hits].map(([f, h]) => `    "${f}": ${h.length},`).join("\n")}\n` +
      `  names: ${[...names].join(", ")}`,
  );
  // Not pinned, and not `> 0`: the goal is zero. The anchors test above keeps the scan honest.
  expect(total).toBeGreaterThanOrEqual(0);
});
