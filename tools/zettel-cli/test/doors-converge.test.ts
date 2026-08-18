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
//
// TASK 5 FIX ROUND 1: `meta.door` is stripped here too, for the opposite reason `meta.time` is
// -- not because it is noise, but because it is PROVENANCE. `door` names the SURFACE that wrote
// (append/markdown vs append/blocks), and the whole point of Task 5 is that those two surfaces
// are now distinguishable in the record. This gate compares WHAT WAS WRITTEN (ops, content,
// structure), not HOW IT WAS WRITTEN -- so a stamp that differs *by design* between the two
// doors under test must not fail a content-convergence assertion. Stripping alone would also
// silently hide a REAL bug (both doors stamping the same door, or neither stamping one at all),
// so the positive half lives beside this: doorsOf() below, asserted separately in each case.
const normalizeOps = (txnJson: string): string => {
  const seen = new Map<string, string>();
  return txnJson
    .replace(/"time":\d+/, '"time":0')
    .replace(/,?"door":"[^"]*"/, "")
    .replace(/\{"agent":"[^"]+","counter":\d+\}/g, (raw) => {
      if (!seen.has(raw)) seen.set(raw, `"#${seen.size}"`);
      return seen.get(raw)!;
    });
};

// The positive half the strip above would otherwise lose: the two doors must carry DIFFERENT,
// SPECIFIC doors -- not just "different from each other" (which a bug that stamps both `""`
// would vacuously satisfy) but the exact values Task 5 defines. A bug that stamped both writes
// with the same door (or dropped the field entirely) would pass every `normalizeOps` comparison
// above and corrupt `stat`'s count silently; this is what catches that class.
const doorOf = (txnJson: string): string | undefined => (JSON.parse(txnJson) as { meta?: { door?: string } }).meta?.door;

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

  // FIX ROUND 1: every case above writes exactly one top-level thing, so cross-block ordering
  // and id assignment within a SINGLE write was entirely untested. Added first, per the
  // reviewer's note that it is the most valuable addition.
  ["multiple independent top-level blocks in one call", "hello\n\nworld", [
    { kind: "paragraph", text: "hello" },
    { kind: "paragraph", text: "world" },
  ]],

  // Combined features in one block.
  ["a heading with inline spans", "## Two **bold** three", [
    { kind: "heading-2", text: "Two bold three", spans: [{ type: "bold", from: 4, to: 8 }] },
  ]],
  ["a list item with two spans", "- **a** and *b*", [
    { id: "l", kind: "list", text: "" },
    { kind: "list-item", text: "a and b", parent: "l", spans: [
      { type: "bold", from: 0, to: 1 },
      { type: "italic", from: 6, to: 7 },
    ] },
  ]],
  ["bold and link together", "**bold** and [link](http://x)", [
    { kind: "paragraph", text: "bold and link", spans: [
      { type: "bold", from: 0, to: 4 },
      { type: "link", from: 9, to: 13, value: "http://x" },
    ] },
  ]],

  // Heading levels 1 and 3 -- only heading-2 was covered, and level 1 takes a different path
  // (bare "heading", not "heading-N").
  ["heading level 1", "# One", [{ kind: "heading", text: "One" }]],
  ["heading level 3", "### Three", [{ kind: "heading-3", text: "Three" }]],

  // Italic and inline-code spans -- both are in APPEND_ALLOWED_MARKS, neither was tested.
  ["an italic span", "*only italic*", [
    { kind: "paragraph", text: "only italic", spans: [{ type: "italic", from: 0, to: 11 }] },
  ]],
  ["an inline code span", "a `code` b", [
    { kind: "paragraph", text: "a code b", spans: [{ type: "code", from: 2, to: 6 }] },
  ]],
  ["an underline span", "<u>under</u>", [
    { kind: "paragraph", text: "under", spans: [{ type: "underline", from: 0, to: 5 }] },
  ]],
  ["a strikethrough span", "~~gone~~", [
    { kind: "paragraph", text: "gone", spans: [{ type: "strikethrough", from: 0, to: 4 }] },
  ]],

  // FIX ROUND 2: the boundary the nesting ceiling sits at -- one level of nesting is the
  // deepest EITHER door writes, so it is the one shape both doors must still agree on now that
  // --blocks enforces the same APPEND_MAX_LIST_NESTING ceiling markdown always has.
  ["a bullet list nested one level deep", "- one\n  - two", [
    { id: "l0", kind: "list", text: "" },
    { id: "i0", kind: "list-item", text: "one", parent: "l0" },
    { id: "l1", kind: "list", parent: "i0" },
    { kind: "list-item", text: "two", parent: "l1" },
  ]],

  // A checklist item -- GFM task-list syntax on the markdown side, `checked` on the blocks side.
  ["a checklist item", "- [ ] todo", [
    { id: "l", kind: "list", text: "" },
    { kind: "list-item", text: "todo", parent: "l", checked: false },
  ]],
];

for (const [name, markdown, blocks] of CASES) {
  test(`both doors converge: ${name}`, () => {
    const a = init(), b = init();
    try {
      cli(a, ["append", a, markdown]);
      cli(b, ["append", "--blocks", "-", b], { input: JSON.stringify(blocks) });
      const [txnA, txnB] = [lastTxn(a), lastTxn(b)];
      assert.deepEqual(readingOf(b), readingOf(a), "readings after apply must be identical");
      assert.equal(normalizeOps(txnB), normalizeOps(txnA), "ops modulo minted ids and door must be identical");
      // The provenance half `normalizeOps` strips above: the two doors must be DISTINCT and
      // NAMED, not merely absent from the content comparison.
      assert.equal(doorOf(txnA), "append/markdown", "the markdown door must stamp append/markdown");
      assert.equal(doorOf(txnB), "append/blocks", "the blocks door must stamp append/blocks");
    } finally { rmSync(a, { recursive: true, force: true }); rmSync(b, { recursive: true, force: true }); }
  });
}
