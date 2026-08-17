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

// A mark receipt that says "no known reader folds this mark" for a mark this repo DOES fold is
// a lie of omission, and an agent reading it will conclude its question went nowhere.
test("every question mark's receipt names a reader", () => {
  const s = seeded();
  try {
    for (const set of ["kind=question", "status=open", "recommended", "chosen"]) {
      const out = zettel("julian", ["mark", s.dir, s.option, "--set", set]);
      assert.doesNotMatch(out, /no known reader folds this mark/, `${set} has no FOLDED_BY entry`);
    }
  } finally { rmSync(dirname(s.dir), { recursive: true, force: true }); }
});
