import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { doc, island, marker, pid, serialize, text } from "@zettel/model";

// THE DOOR, WALKED END TO END. The unit tests prove the offset arithmetic; this proves there is
// a way through at all. Before this, a body block carrying an inline island could be edited by
// NEITHER revise form: the surgical one refused the block and named the legacy one, the legacy
// one refused and named plain text. Two refusals, zero doors, and every such block frozen for
// good — in an append-only record, where "frozen" has no undo.
//
// The fixture is built as a base document rather than through `comment`, because the CLI's own
// `comment` files its island in a separate `marginalia` block. Inline islands are what the
// browser editor and older records produce, and they are the shape that was stuck.

const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = join(CLI_DIR, "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));

const run = (root: string, args: string[]): { out: string; code: number } => {
  try {
    return {
      out: execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args], {
        cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, XDG_CONFIG_HOME: join(root, "config"), ZETTEL_AGENT: "julian" },
      }),
      code: 0,
    };
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string; status?: number };
    return { out: `${err.stdout ?? ""}${err.stderr ?? ""}`, code: err.status ?? 1 };
  }
};

const BLOCK = "1.anVsaWFu";

const record = (root: string): string => {
  const dir = join(root, "rec.zettel");
  mkdirSync(join(dir, "txns"), { recursive: true });
  writeFileSync(join(dir, "base.json"), serialize(doc(
    marker(pid("julian", 0), "paragraph"),
    marker(pid("julian", 1), "paragraph"),
    text(pid("julian", 2), "The name is provisional"),
    island(pid("julian", 60), "comment-thread", {}, {
      body: doc(marker(pid("julian", 61), "reply"), text(pid("julian", 62), "does it though?")),
    }),
    // The edited text sits AFTER the placeholder on purpose: that is where display index and
    // record offset part company, so an untranslated edit lands one position to the right.
    text(pid("julian", 70), " and the open set decides it."),
  )));
  return dir;
};

const readingToken = (root: string, dir: string): string =>
  (JSON.parse(run(root, ["read", dir, "--handles", "--json"]).out.split("\n")[0]!) as { reading: string }).reading;

test("prose beside an inline island is revisable, and the island survives it", () => {
  const root = mkdtempSync(join(tmpdir(), "revise-island-"));
  try {
    const dir = record(root);
    assert.match(run(root, ["read", dir]).out, /provisional\u{1F5E8} and the open set/u, "fixture must carry an inline island");

    // The form that cannot do this must name the form that can — and not point back at itself.
    const legacy = run(root, ["revise", dir, BLOCK, "Rewritten."]);
    assert.equal(legacy.code, 1, legacy.out);
    assert.match(legacy.out, /--reading <token> --old <text> --new <text>/);
    assert.doesNotMatch(legacy.out, /legacy whole-block revise form/);

    // "the open set" sits AFTER the island, so this only lands correctly if the translation
    // from display index to record offset ran. Off by one and it rewrites "he open set d".
    const surgical = run(root, [
      "revise", "--reading", readingToken(root, dir), "--old", "the open set", "--new", "the roots", dir, BLOCK,
    ]);
    assert.equal(surgical.code, 0, surgical.out);

    const after = run(root, ["read", dir]).out;
    assert.match(after, /The name is provisional\u{1F5E8} and the roots decides it\./u);
    assert.match(after, /provisional\u{1F5E8} and the roots/u, "the island must still be there, in place");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an edit quoted across the placeholder refuses instead of eating the island", () => {
  const root = mkdtempSync(join(tmpdir(), "revise-island-span-"));
  try {
    const dir = record(root);
    const across = run(root, [
      "revise", "--reading", readingToken(root, dir),
      "--old", "provisional\u{1F5E8} and", "--new", "gone", dir, BLOCK,
    ]);
    assert.equal(across.code, 1, across.out);
    assert.match(across.out, /spans an inline object or island/);
    assert.match(run(root, ["read", dir]).out, /provisional\u{1F5E8} and the open set/u, "nothing was written");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
