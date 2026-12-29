import { expect, test } from "vitest";
import { globSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

// THE KIT USES ONLY THE PUBLIC SURFACE.
//
// The built-in vocabulary lives in `@zettel/kit`, a package that may depend only on what
// `@zettel/editor` exports, as an outside developer's package does. This gate holds every non-test
// `.ts` file under packages/kit/src (found by walking it, so a new file is held too) to that
// surface, and every non-test `.ts` file under packages/review/src (`@zettel/review`) to the same:
//   - every import or export-from names `@zettel/editor` or a relative path, never another
//     package;
//   - every name imported must be a name `packages/editor/src/index.ts` exports, or one a kit file
//     itself exports (the kit's own names, as `intoList` and `adjacentCompatibleLists`). The
//     imported name is compared, not its local alias (`text as textRun` imports `text`).
//
// NOT the kit: default-paste.ts, whose landing rules stay in core and use the model's `apply`,
// `tx` and the input planner; its todo-box function (`todoSiblings`) is in kit/src/keys.ts.
//
// KNOWN BLIND SPOTS (a regex, not a parser): a default or namespace import is not read, and fails
// the shape check below; an `import()` fails outright.

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const INDEX = "packages/editor/src/index.ts";
// The non-test `.ts` files under packages/<pkg>/src.
const sourceOf = (pkg: string): string[] => globSync(join(REPO, "packages", pkg, "src", "**", "*.ts"))
  .map((abs) => relative(REPO, abs).split(sep).join("/"))
  .filter((f) => !f.endsWith(".test.ts") && !f.endsWith(".d.ts"))
  .sort();
const KIT = sourceOf("kit");
// @zettel/review and @zettel/sync are held to the same surface, by the same rule.
const REVIEW = sourceOf("review");
const SYNC = sourceOf("sync");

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

/** Every module `src` imports from or re-exports from, by any form of import or export-from. */
const specifiersOf = (src: string): string[] =>
  [...src.matchAll(/\b(?:import|export)\b[^;"]*?\bfrom\s*"([^"]+)"|\bimport\s*"([^"]+)"/g)].map((m) => (m[1] ?? m[2])!);

/** The modules `src` names that are neither `@zettel/editor` nor a relative path. */
const otherPackages = (src: string, allowNodeBuiltins = false): string[] =>
  specifiersOf(src).filter((s) => s !== "@zettel/editor" && !s.startsWith(".") && !(allowNodeBuiltins && s.startsWith("node:")));

/** The names `file` imports that are neither public nor the kit's own. */
const privateImports = (_file: string, src: string, allowed: ReadonlySet<string>, allowNodeBuiltins = false): string[] =>
  importsOf(src).flatMap((i) =>
    allowNodeBuiltins && i.from.startsWith("node:")
      ? []
      : i.names.filter((n) => !allowed.has(n)).map((n) => `${n} from "${i.from}"`),
  );

/** What is wrong with `kit`'s imports, given the names the index exports: one line each. */
const violations = (
  kit: readonly { readonly file: string; readonly src: string }[],
  index: ReadonlySet<string>,
  nodeBuiltinFiles: ReadonlySet<string> = new Set(),
): string[] => {
  // The kit's own names: those a kit file declares, or re-exports from another kit file.
  const isKit = (dir: string, from: string): boolean => from.startsWith(".") && kit.some(({ file }) => resolve(REPO, file) === resolve(REPO, dir, from).replace(/\.js$/, ".ts"));
  const own = kit.flatMap(({ file, src }) => [
    ...[...src.matchAll(/export\s+(?:const|function|type|interface|class)\s+([A-Za-z_$][\w$]*)/g)].map((m) => m[1]!),
    ...[...src.matchAll(/export\s+(?:type\s+)?\{([^}]*)\}\s*from\s*"([^"]+)"/g)].flatMap((m) => (isKit(dirname(file), m[2]!) ? names(m[1]!, "right") : [])),
  ]);
  const allowed = new Set([...index, ...own]);
  return kit.flatMap(({ file, src }) => {
    const allowNode = nodeBuiltinFiles.has(file);
    return [
      // Every import is one the reader reads: no default, namespace or side-effect import, no import().
      ...((src.match(/^import\s/gm)?.length ?? 0) === importsOf(src).length ? [] : [`${file}: an import the reader cannot read`]),
      ...(/\bimport\s*\(/.test(src) ? [`${file}: a dynamic import()`] : []),
      ...otherPackages(src, allowNode).map((s) => `${file}: names "${s}", a package other than @zettel/editor`),
      ...privateImports(file, src, allowed, allowNode).map((n) => `${file}: ${n}`),
    ];
  });
};

test("a name a kit file re-exports from a package is not the kit's own", () => {
  expect(violations([
    { file: "packages/view-dom/src/a.ts", src: 'import { x } from "@zettel/editor";\nexport { spliceAt } from "@zettel/model";' },
    { file: "packages/view-dom/src/b.ts", src: 'import { spliceAt } from "@zettel/model";' },
  ], new Set(["x"]))).toEqual([
    'packages/view-dom/src/a.ts: names "@zettel/model", a package other than @zettel/editor',
    'packages/view-dom/src/b.ts: names "@zettel/model", a package other than @zettel/editor',
    'packages/view-dom/src/b.ts: spliceAt from "@zettel/model"',
  ]);
});

test("a kit file may name @zettel/editor and relative paths only", () => {
  const src = 'import { a } from "@zettel/editor";\nimport type { B } from "./b.js";\nexport * from "../c.js";\nimport { k } from "@zettel/view-dom";\nexport { m } from "@zettel/model/src/x.js";\nimport "@zettel/kit";';
  expect(otherPackages(src)).toEqual(["@zettel/view-dom", "@zettel/model/src/x.js", "@zettel/kit"]);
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
});

test("every kit file imports only names @zettel/editor exports, or the kit's own", () => {
  expect(KIT, "the walk found the kit's files, the Markdown ones included").toEqual(expect.arrayContaining([
    "packages/kit/src/index.ts", "packages/kit/src/keys.ts", "packages/kit/src/markdown/from-doc.ts", "packages/kit/src/markdown/parse.ts",
  ]));
  const index = exportsOf(read(INDEX));
  expect([index.size > 100, ["createEditor", "insertBlock", "project", "marker", "EditorState"].filter((n) => !index.has(n))], "the index was read").toEqual([true, []]);
  expect(violations(KIT.map((file) => ({ file, src: read(file) })), index), "A kit file imports a name @zettel/editor does not export. Use or add a public helper.").toEqual([]);
});

test("every review file imports only names @zettel/editor exports, or review's own", () => {
  expect(REVIEW, "the walk found review's files").toEqual(expect.arrayContaining(["packages/review/src/index.ts"]));
  expect(violations(REVIEW.map((file) => ({ file, src: read(file) })), exportsOf(read(INDEX))), "A review file imports a name @zettel/editor does not export. Use or add a public helper.").toEqual([]);
});

test("every sync file imports only names @zettel/editor exports, or sync's own", () => {
  expect(SYNC, "the walk found sync's files, the testing helpers included").toEqual(expect.arrayContaining([
    "packages/sync/src/index.ts", "packages/sync/src/presence.ts", "packages/sync/src/room.ts", "packages/sync/src/server.ts", "packages/sync/src/testing.ts",
  ]));
  expect(
    violations(SYNC.map((file) => ({ file, src: read(file) })), exportsOf(read(INDEX)), new Set(["packages/sync/src/server.ts"])),
    "A sync file imports a name @zettel/editor does not export. Use or add a public helper.",
  ).toEqual([]);
});
