import { expect, test } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// EVERY TypeScript BLOCK IN README.md IS A FILE THE SUITE COMPILES AND RUNS.
//
// Each ```ts block has, on the line above it, `<!-- source: <path> -->` (the whole file) or
// `<!-- source: <path>#<name> -->` (the lines between `// #region <name>` and `// #endregion`,
// markers excluded), and equals that text byte for byte, trailing newlines aside. The sources live
// in packages, where the typecheck compiles them and their tests run them, so a README example
// cannot drift from code that works. A fence that is neither `ts` nor `sh` fails: there is no
// third kind of block to slip an unchecked example into.

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
// The number of ts blocks README.md holds. A README the parser reads wrongly finds fewer.
const BLOCKS = 15;

interface Fence { readonly lang: string; readonly body: string; readonly line: number; readonly source: string | undefined }

const fences = (md: string): Fence[] => {
  const lines = md.split("\n");
  const out: Fence[] = [];
  for (let i = 0; i < lines.length; i++) {
    // Any fence: indented, or of tildes, too, so a block written either way is still checked.
    const open = /^\s*(`{3,}|~{3,})(.*)$/.exec(lines[i]!);
    if (open === null) continue;
    const start = i;
    const body: string[] = [];
    for (i++; i < lines.length && lines[i]!.trim() !== open[1]; i++) body.push(lines[i]!);
    if (i === lines.length) throw new Error(`README.md:${start + 1}: a fence that never closes`);
    let above = start - 1;
    while (above >= 0 && lines[above]!.trim() === "") above--;
    const source = above >= 0 ? /^<!-- source: (\S+) -->$/.exec(lines[above]!)?.[1] : undefined;
    out.push({ lang: open[2]!.trim(), body: body.join("\n"), line: start + 1, source });
  }
  return out;
};

const trimEnd = (s: string): string => s.replace(/\n+$/, "");

// The text a source names, or why there is none.
const sourceText = (source: string): string | Error => {
  const [path, region] = source.split("#") as [string, string | undefined];
  const file = resolve(ROOT, path);
  if (!existsSync(file)) return new Error(`no file ${path}`);
  const text = readFileSync(file, "utf8");
  if (region === undefined) {
    if (/\/\/ #(end)?region\b/.test(text)) return new Error(`${path} has region markers, which the README would show: name a region`);
    return text;
  }
  const lines = text.split("\n");
  const from = lines.findIndex((l) => l.trim() === `// #region ${region}`);
  if (from === -1) return new Error(`no region "${region}" in ${path}`);
  const to = lines.findIndex((l, i) => i > from && l.trim() === "// #endregion");
  if (to === -1) return new Error(`region "${region}" in ${path} never ends`);
  return lines.slice(from + 1, to).join("\n");
};

const problems = (md: string): string[] => {
  const out: string[] = [];
  for (const f of fences(md)) {
    const where = `README.md:${f.line}`;
    if (f.lang === "sh") continue;
    if (f.lang !== "ts") { out.push(`${where}: a \`${f.lang || "bare"}\` fence; write ts (with a source) or sh`); continue; }
    if (f.source === undefined) { out.push(`${where}: no <!-- source: … --> above the block`); continue; }
    const text = sourceText(f.source);
    if (text instanceof Error) { out.push(`${where}: ${text.message}`); continue; }
    if (trimEnd(text) !== trimEnd(f.body)) out.push(`${where}: differs from ${f.source}`);
  }
  return out;
};

const readme = readFileSync(resolve(ROOT, "README.md"), "utf8");

test(`README.md holds ${BLOCKS} ts blocks, each with a source`, () => {
  const ts = fences(readme).filter((f) => f.lang === "ts");
  expect(ts.length).toBe(BLOCKS);
  expect(ts.filter((f) => f.source === undefined).map((f) => f.line)).toEqual([]);
});

test("every ts block in README.md is its source's text, and every fence is ts or sh", () => {
  expect(problems(readme)).toEqual([]);
});

// The checker itself, on READMEs made up for the purpose: each way a block can be wrong is found.
test("the check finds a missing source, file or region, a difference, and another kind of fence", () => {
  const block = (above: string, body: string, lang = "ts"): string => `${above}\n\`\`\`${lang}\n${body}\n\`\`\`\n`;
  const real = "packages/outsider-probe/src/definitions.ts";
  expect(problems(block("Text.", "x"))).toEqual(["README.md:2: no <!-- source: … --> above the block"]);
  expect(problems(block("<!-- source: scripts/no-such-file.ts -->", "x"))).toEqual(["README.md:2: no file scripts/no-such-file.ts"]);
  expect(problems(block(`<!-- source: ${real}#nowhere -->`, "x"))).toEqual([`README.md:2: no region "nowhere" in ${real}`]);
  expect(problems(block(`<!-- source: ${real} -->`, "x"))).toEqual([`README.md:2: differs from ${real}`]);
  expect(problems(block(`<!-- source: ${real} -->`, readFileSync(resolve(ROOT, real), "utf8")))).toEqual([]);
  expect(problems(block("", "x", "js"))).toEqual(["README.md:2: a `js` fence; write ts (with a source) or sh"]);
  expect(problems(block("", "x", ""))).toEqual(["README.md:2: a `bare` fence; write ts (with a source) or sh"]);
  expect(problems(block("", "pnpm install", "sh"))).toEqual([]);
  expect(problems("Text.\n~~~ts\nx\n~~~\n")).toEqual(["README.md:2: no <!-- source: … --> above the block"]);
  expect(problems("- item\n\n  ```ts\n  x\n  ```\n")).toEqual(["README.md:3: no <!-- source: … --> above the block"]);
});
