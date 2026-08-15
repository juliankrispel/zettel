import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = join(CLI_DIR, "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));
const seat = (s: string) => ({ ...process.env, ZETTEL_AGENT: s });

const cli = (_dir: string, args: readonly string[], opts: { input?: string } = {}) =>
  execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args], {
    env: seat("julian"), stdio: "pipe", ...(opts.input === undefined ? {} : { input: opts.input }),
  });

const init = (): string => {
  const dir = join(mkdtempSync(join(tmpdir(), "zettel-doors-converge-")), "record.zettel");
  execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "init", dir], { env: seat("julian"), stdio: "pipe" });
  return dir;
};

// `init` writes exactly one txn file, always named "<agent>.0.json" (range "0" -- the birth
// transaction consumes no counters). Each door under test then makes exactly one further
// `append` call, which writes exactly one more txn file. "Last" is therefore "the txn file
// that isn't the init one", not a timestamp or sort order.
const lastTxn = (dir: string): string => {
  const files = readdirSync(join(dir, "txns"));
  const appendFile = files.find((f) => !f.endsWith(".0.json"));
  assert.ok(appendFile, `expected an append txn file alongside init's in ${files.join(", ")}`);
  return readFileSync(join(dir, "txns", appendFile!), "utf8");
};

// Normalize by substituting each minted PositionId for its ORDER OF FIRST APPEARANCE, so two
// runs that differ only in which counters they drew compare equal, while a difference in
// structure, text, parentage or order still differs.
//
// A `PositionId` here serializes as a nested object -- `{"agent":"julian","counter":7}` -- not
// as an "agent:counter" quoted string. The brief's literal regex (`/"[^"\s:]+:\d+"/g`) assumes
// the latter and NEVER MATCHES against this repo's actual txn JSON (confirmed empirically: it
// returns zero matches against a real captured txn). Left as given, `normalizeOps` id-strips
// nothing at all, in both its Step-1 and its Step-4 form alike -- which would make Step 4 a
// no-op unable to demonstrate anything, since there would be no id-substitution behavior to
// turn off. Rewritten to match the real shape so the substitution actually fires.
//
// `meta.time` is stripped separately: it is wall-clock (Date.now() at the moment the CLI
// process ran), not a minted id, and it differs on EVERY run of EVERY case -- init and the
// two `append`s are three separate process spawns with real elapsed milliseconds between
// them. Comparing raw txn text without stripping it means the gate fails on every case,
// every run, for a reason that is not a divergence between the doors at all.
const normalizeOps = (txnJson: string): string => {
  const seen = new Map<string, string>();
  return txnJson
    .replace(/"time":\d+/, '"time":0')
    .replace(/\{"agent":"[^"]+","counter":\d+\}/g, (raw) => {
      if (!seen.has(raw)) seen.set(raw, `"#${seen.size}"`);
      return seen.get(raw)!;
    });
};

const readingOf = (dir: string) =>
  cli(dir, ["read", dir, "--handles", "--json"]).toString().trim().split("\n").map((l) => {
    const { handle: _h, ...rest } = JSON.parse(l); // handles carry the minted counter
    return rest;
  });

const CASES: readonly (readonly [string, string, unknown[]])[] = [
  ["a paragraph", "hello", [{ kind: "paragraph", text: "hello" }]],
  ["a heading", "## Two", [{ kind: "heading-2", text: "Two" }]],
  ["a blockquote", "> quoted", [{ kind: "blockquote", text: "quoted" }]],
  ["a fenced code block", "```ts\nconst x = 1;\n```", [{ kind: "code", text: "const x = 1;", lang: "ts" }]],
  ["a bullet list of two", "- one\n- two", [
    { id: "l", kind: "list", text: "" },
    { kind: "list-item", text: "one", parent: "l" },
    { kind: "list-item", text: "two", parent: "l" },
  ]],
  ["an ordered list of two", "1. one\n2. two", [
    { id: "l", kind: "ordered-list", text: "" },
    { kind: "list-item", text: "one", parent: "l" },
    { kind: "list-item", text: "two", parent: "l" },
  ]],
  ["inline bold", "a **b** c", [{ kind: "paragraph", text: "a b c", spans: [{ type: "bold", from: 2, to: 3 }] }]],
  ["a link", "see [here](http://x)", [
    { kind: "paragraph", text: "see here", spans: [{ type: "link", from: 4, to: 8, value: "http://x" }] },
  ]],
];

for (const [name, markdown, blocks] of CASES) {
  test(`both doors converge: ${name}`, () => {
    const a = init(), b = init();
    try {
      cli(a, ["append", a, markdown]);
      cli(b, ["append", "--blocks", "-", b], { input: JSON.stringify(blocks) });
      assert.deepEqual(readingOf(b), readingOf(a), "readings after apply must be identical");
      assert.equal(normalizeOps(lastTxn(b)), normalizeOps(lastTxn(a)), "ops modulo minted ids must be identical");
    } finally { rmSync(a, { recursive: true, force: true }); rmSync(b, { recursive: true, force: true }); }
  });
}
