import { expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// THE KIT USES ONLY THE PUBLIC SURFACE.
//
// The built-in vocabulary is moving out of core into a package that may depend only on what
// `@zettel/editor` exports, as an outside developer's package does. Until it moves, the files
// below stay where they are, and this gate holds them to that surface: every name one of them
// imports must be a name `packages/editor/src/index.ts` exports, or one a kit file itself exports
// (the kit's own names, as `intoList` and `adjacentCompatibleLists`). The imported name is
// compared, not its local alias (`text as textRun` imports `text`); the module it comes from is
// not, since today a public name still arrives by whatever path the file used before.
//
// Exempt: `@zettel/markdown` and any file inside packages/markdown, which are vocabulary and move
// with the kit. NOT listed: default-paste.ts, whose landing rules stay in core and use the model's
// `apply`, `tx` and the input planner; its todo-box function (`todoSiblings`) is in default-keys.ts.
//
// KNOWN BLIND SPOTS (a regex, not a parser): a default or namespace import is not read, and fails
// the shape check below; an `import()` fails outright.

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const INDEX = "packages/editor/src/index.ts";
const KIT = [
  "packages/model/src/default-schema.ts",
  "packages/view-dom/src/default-views.ts",
  "packages/view-dom/src/default-keys.ts",
  "packages/editor/src/markdown-typing.ts",
  "packages/editor/src/markdown-paste.ts",
  "packages/projection/src/adjacent-lists.ts",
  "packages/markdown/src/from-doc.ts",
] as const;

const read = (file: string): string =>
  readFileSync(join(REPO, file), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/[^\n]*/gm, "");

// The names in a brace list: `a, type B, c as d` reads as [a, B, c] (`as` takes the left name) or,
// exported, [a, B, d].
const names = (list: string, side: "left" | "right"): string[] =>
  list.split(",").map((s) => s.trim().replace(/^type\s+/, "")).filter((s) => s !== "")
    .map((s) => { const [left, right] = s.split(/\s+as\s+/); return (side === "right" ? right ?? left : left)!; });

/** What `src` exports by name: brace lists and declarations. */
const exportsOf = (src: string): Set<string> => new Set([
  ...[...src.matchAll(/export\s+(?:type\s+)?\{([^}]*)\}/g)].flatMap((m) => names(m[1]!, "right")),
  ...[...src.matchAll(/export\s+(?:const|function|type|interface|class)\s+([A-Za-z_$][\w$]*)/g)].map((m) => m[1]!),
]);

/** Each import of `src`: the names it takes and the module it takes them from. */
const importsOf = (src: string): { names: string[]; from: string }[] =>
  [...src.matchAll(/import\s+(?:type\s+)?\{([^}]*)\}\s*from\s*"([^"]+)"/g)].map((m) => ({ names: names(m[1]!, "left"), from: m[2]! }));

// Imported by a file in `dir`: whether `from` is vocabulary that moves with the kit.
const kitModule = (dir: string, from: string): boolean =>
  from === "@zettel/markdown" || (from.startsWith(".") && resolve(REPO, dir, from).startsWith(join(REPO, "packages/markdown/")));

/** The names `file` imports that are neither public nor the kit's own. */
const privateImports = (file: string, src: string, allowed: ReadonlySet<string>): string[] =>
  importsOf(src).filter((i) => !kitModule(dirname(file), i.from)).flatMap((i) => i.names.filter((n) => !allowed.has(n)).map((n) => `${n} from "${i.from}"`));

/** What is wrong with `kit`'s imports, given the names the index exports: one line each. */
const violations = (kit: readonly { readonly file: string; readonly src: string }[], index: ReadonlySet<string>): string[] => {
  // The kit's own names: those a kit file declares, or re-exports from another kit file.
  const isKit = (dir: string, from: string): boolean => from.startsWith(".") && kit.some(({ file }) => resolve(REPO, file) === resolve(REPO, dir, from).replace(/\.js$/, ".ts"));
  const own = kit.flatMap(({ file, src }) => [
    ...[...src.matchAll(/export\s+(?:const|function|type|interface|class)\s+([A-Za-z_$][\w$]*)/g)].map((m) => m[1]!),
    ...[...src.matchAll(/export\s+(?:type\s+)?\{([^}]*)\}\s*from\s*"([^"]+)"/g)].flatMap((m) => (isKit(dirname(file), m[2]!) ? names(m[1]!, "right") : [])),
  ]);
  const allowed = new Set([...index, ...own]);
  return kit.flatMap(({ file, src }) => [
    // Every import is one the reader reads: no default, namespace or side-effect import, no import().
    ...((src.match(/^import\s/gm)?.length ?? 0) === importsOf(src).length ? [] : [`${file}: an import the reader cannot read`]),
    ...(/\bimport\s*\(/.test(src) ? [`${file}: a dynamic import()`] : []),
    ...(importsOf(src).length > 0 ? [] : [`${file}: read no import`]),
    ...privateImports(file, src, allowed).map((n) => `${file}: ${n}`),
  ]);
};

test("a name a kit file re-exports from a package is not the kit's own", () => {
  expect(violations([
    { file: "packages/view-dom/src/a.ts", src: 'import { x } from "@zettel/editor";\nexport { spliceAt } from "@zettel/model";' },
    { file: "packages/view-dom/src/b.ts", src: 'import { spliceAt } from "@zettel/model";' },
  ], new Set(["x"]))).toEqual(['packages/view-dom/src/b.ts: spliceAt from "@zettel/model"']);
});

test("a dynamic import in a kit file fails", () => {
  expect(violations([{ file: "packages/view-dom/src/a.ts", src: 'import { x } from "@zettel/editor";\nconst m = await import("@zettel/model");' }], new Set(["x"])))
    .toEqual(["packages/view-dom/src/a.ts: a dynamic import()"]);
});

test("the reader: brace lists, aliases, type imports and multi-line imports", () => {
  const src = 'import { a, type B, c as d } from "@zettel/model";\nimport type {\n  E,\n  F as G,\n} from "./x.js";\nexport { h, i as j, type K } from "y";\nexport const L = 1;';
  expect(importsOf(src)).toEqual([{ names: ["a", "B", "c"], from: "@zettel/model" }, { names: ["E", "F"], from: "./x.js" }]);
  expect([...exportsOf(src)].sort()).toEqual(["K", "L", "h", "j"]);
  expect(privateImports("packages/view-dom/src/x.ts", src, new Set(["a", "B"]))).toEqual(['c from "@zettel/model"', 'E from "./x.js"', 'F from "./x.js"']);
  expect(privateImports("packages/markdown/src/x.ts", 'import { s } from "./serialize.js";\nimport { p } from "@zettel/markdown";', new Set())).toEqual([]);
});

test("every kit file imports only names @zettel/editor exports, or the kit's own", () => {
  const index = exportsOf(read(INDEX));
  expect([index.size > 100, ["createEditor", "insertBlock", "project", "marker", "EditorState"].filter((n) => !index.has(n))], "the index was read").toEqual([true, []]);
  expect(violations(KIT.map((file) => ({ file, src: read(file) })), index), "A kit file imports a name @zettel/editor does not export. Use or add a public helper.").toEqual([]);
});
