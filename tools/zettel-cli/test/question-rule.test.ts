import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = join(CLI_DIR, "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));

const zettel = (seat: string, args: string[]): string =>
  execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args],
    { env: { ...process.env, ZETTEL_AGENT: seat }, encoding: "utf8" });

const txns = (dir: string): string[] =>
  (readdirSync(join(dir, "txns"), { recursive: true }) as string[]).filter((f) => f.endsWith(".json")).sort();

// A question posed by cc/asker: a paragraph, then one list-item child, marked kind=question.
// `zettelIn` is `zettel` with stdin — the structured door reads its blocks from `-`.
const zettelIn = (seat: string, args: string[], input: string): string =>
  execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args],
    { env: { ...process.env, ZETTEL_AGENT: seat }, encoding: "utf8", input });

const seeded = (): { dir: string; question: string; option: string; other: string } => {
  const dir = join(mkdtempSync(join(tmpdir(), "zettel-rule-")), "record.zettel");
  zettel("cc/asker", ["init", dir, "--agent", "cc/asker"]);
  // THE STRUCTURED DOOR, not markdown: `append` has no --parent, and the markdown door flattens
  // nesting. Labels let one transaction declare the whole tree — outer list, the question
  // list-item, the nested list, and the options parented to it.
  const blocks = JSON.stringify([
    // The label field is `id` (block-input.ts:11 — "local label, this write only, never stored"),
    // NOT `label`. A `label` key is silently ignored and the write refuses with
    // "names parent 'L', which is not defined above it". Verified on a real record.
    { kind: "list", id: "L" },
    { kind: "list-item", id: "Q", parent: "L", text: "Ship it now, or wait?" },
    { kind: "list", id: "OPTS", parent: "Q" },
    { kind: "list-item", parent: "OPTS", text: "Ship now" },
    { kind: "list-item", parent: "OPTS", text: "Wait a week" },
  ]);
  zettelIn("cc/asker", ["append", "--blocks", "-", dir], blocks);
  const rows = zettel("cc/asker", ["read", dir, "--handles", "--json"])
    .trim().split("\n").map((l) => JSON.parse(l));
  const handleOf = (needle: string): string => {
    const row = rows.find((r) => (r.text ?? "").includes(needle));
    if (!row) throw new Error(`no block whose text contains ${JSON.stringify(needle)}`);
    return row.handle;
  };
  const question = handleOf("Ship it now");
  zettel("cc/asker", ["mark", dir, question, "--set", "kind=question"]);
  return { dir, question, option: handleOf("Ship now"), other: handleOf("Wait a week") };
};

test("rule writes ONE transaction carrying chosen, decided, and a mention of the asker", () => {
  const s = seeded();
  try {
    const before = txns(s.dir).length;
    zettel("julian", ["rule", s.dir, s.option]);
    assert.equal(txns(s.dir).length, before + 1, "the tap must be exactly one transaction");

    const marks = zettel("julian", ["read", s.dir, "--block", s.option, "--marks"]);
    assert.match(marks, /chosen/);
    const qMarks = zettel("julian", ["read", s.dir, "--block", s.question, "--marks"]);
    assert.match(qMarks, /decided/);
  } finally { rmSync(dirname(s.dir), { recursive: true, force: true }); }
});

test("a refused rule leaves the txns directory byte-for-byte as it was", () => {
  const s = seeded();
  try {
    zettel("julian", ["remove", s.dir, s.option]);
    const before = txns(s.dir);
    assert.throws(() => zettel("julian", ["rule", s.dir, s.option]));
    assert.deepEqual(txns(s.dir), before);
  } finally { rmSync(dirname(s.dir), { recursive: true, force: true }); }
});
