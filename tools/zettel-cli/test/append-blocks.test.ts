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
const seat = (s: string) => ({ ...process.env, ZETTEL_AGENT: s });

const cli = (_dir: string, args: readonly string[], opts: { input?: string } = {}) =>
  execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args], {
    env: seat("julian"), stdio: "pipe", ...(opts.input === undefined ? {} : { input: opts.input }),
  });

const init = (): string => {
  const dir = join(mkdtempSync(join(tmpdir(), "zettel-append-blocks-")), "record.zettel");
  execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "init", dir], { env: seat("julian"), stdio: "pipe" });
  return dir;
};
const txnCount = (dir: string): number => readdirSync(join(dir, "txns")).length;

test("a new item joins an EXISTING ordered list rather than starting a second one", () => {
  const dir = init();
  try {
    cli(dir, ["append", dir, "1. first\n2. second"]);
    const handles = cli(dir, ["read", dir, "--handles", "--json"]).toString().trim().split("\n").map((l) => JSON.parse(l));
    const list = handles.find((h) => h.blockType === "ordered-list");
    assert.ok(list, "the markdown append minted an ordered-list container");

    cli(dir, ["append", "--blocks", "-", dir], {
      input: JSON.stringify([{ kind: "list-item", text: "third", parent: list.handle }]),
    });

    const after = cli(dir, ["read", dir, "--handles", "--json"]).toString().trim().split("\n").map((l) => JSON.parse(l));
    // ONE container, three items -- the defect was six containers each restarting at 1.
    assert.equal(after.filter((h) => h.blockType === "ordered-list").length, 1);
    assert.equal(after.filter((h) => h.blockType === "list-item").length, 3);
    assert.match(cli(dir, ["read", dir]).toString(), /3\.\s+third/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a block parents to a label defined earlier in the same write", () => {
  const dir = init();
  try {
    cli(dir, ["append", "--blocks", "-", dir], {
      input: JSON.stringify([
        { id: "l", kind: "ordered-list", text: "" },
        { kind: "list-item", text: "first", parent: "l" },
        { kind: "list-item", text: "second", parent: "l" },
      ]),
    });
    const rows = cli(dir, ["read", dir, "--handles", "--json"]).toString().trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(rows.filter((r) => r.blockType === "ordered-list").length, 1);
    assert.equal(rows.filter((r) => r.blockType === "list-item").length, 2);
    // Ordinal numbering is scoped to the item's ACTUAL parent in the projected tree (reading.ts's
    // `walk`), so it is what makes wrong label resolution visible: a list-item stranded at root
    // (not nested under "l") reads as a plain bullet, never "1."/"2.".
    assert.match(cli(dir, ["read", dir]).toString(), /1\.\s+first[\s\S]*2\.\s+second/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("--blocks and the markdown positional together refuse, naming which to drop", () => {
  const dir = init();
  try {
    assert.throws(
      () => cli(dir, ["append", "--blocks", "-", dir, "some prose"], { input: "[]" }),
      /--blocks and markdown text are two doors to one verb; pass one/,
    );
    assert.equal(txnCount(dir), 1, "nothing was written");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("--blocks after <dir> is prose, and the refusal shows the reordering", () => {
  const dir = init();
  try {
    assert.throws(
      () => cli(dir, ["append", dir, "--blocks", "-"], { input: "[]" }),
      /--blocks must come before <dir>/,
    );
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// Row 62. TEXT_AFTER.append = 2 (verb, dir), so a placement flag typed after <dir> is never
// option-scanned: it arrives as an ordinary positional, indistinguishable from prose except by
// spelling. `revise` and `image` both refuse their own placement flags in that position; `append`
// was the last hole, and the cost is the literal string "--before X some text" landing in an
// append-only record at exit 0, where it can never be edited out.
for (const flag of ["--before", "--after"]) {
  test(`${flag} after <dir> is refused, not written as prose`, () => {
    const dir = init();
    try {
      const before = txnCount(dir);
      assert.throws(
        () => cli(dir, ["append", dir, flag, "BLOCK", "some text"]),
        new RegExp(`${flag} must come before <dir>`),
      );
      assert.equal(txnCount(dir), before, "nothing was written");
      assert.equal(cli(dir, ["read", dir]).toString().includes(flag), false, "the flag never reached the record");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
}

test("a refused write leaves the txns directory byte-for-byte as it was", () => {
  const dir = init();
  try {
    const before = readdirSync(join(dir, "txns")).sort();
    assert.throws(() => cli(dir, ["append", "--blocks", "-", dir], { input: '[{"kind":"nonsense","text":"x"}]' }));
    assert.deepEqual(readdirSync(join(dir, "txns")).sort(), before);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("--blocks composes with --after: placement sets the offset, parent sets containment", () => {
  const dir = init();
  try {
    cli(dir, ["append", dir, "# One\n\nlast"]);
    const rows = cli(dir, ["read", dir, "--handles", "--json"]).toString().trim().split("\n").map((l) => JSON.parse(l));
    const heading = rows.find((r) => r.blockType === "heading");
    cli(dir, ["append", "--after", heading.handle, "--blocks", "-", dir], {
      input: JSON.stringify([{ kind: "paragraph", text: "inserted" }]),
    });
    const text = cli(dir, ["read", dir]).toString();
    assert.ok(text.indexOf("inserted") < text.indexOf("last"), "placed after the heading, before the tail");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("--after a NON-ROOT live handle resolves that handle's real container through the CLI's own wiring, not a stub", () => {
  const dir = init();
  try {
    // "first"/"second" both live inside ONE ordered-list -- neither is root-level. Placing
    // --after "first" means the placement PARENT append.ts must resolve is the list itself,
    // never root: this is the one branch synthetic block-input.test.ts stubs cannot exercise,
    // because only a real Doc has a real block whose OWN parent is another real block.
    cli(dir, ["append", dir, "1. first\n2. second"]);
    const before = cli(dir, ["read", dir, "--handles", "--json"]).toString().trim().split("\n").map((l) => JSON.parse(l));
    const first = before.find((h) => h.blockType === "list-item" && h.text === "first");
    assert.ok(first, "the markdown append minted a first list-item");

    cli(dir, ["append", "--after", first.handle, "--blocks", "-", dir], {
      input: JSON.stringify([{ kind: "list-item", text: "middle" }]),
    });

    const after = cli(dir, ["read", dir, "--handles", "--json"]).toString().trim().split("\n").map((l) => JSON.parse(l));
    // ONE ordered-list, three items -- if the placement parent had resolved to root (the stub's
    // wrong answer) this would either refuse (root cannot contain list-item) or strand "middle"
    // outside the list, and the ordinal below would not read 1/2/3 in one container.
    assert.equal(after.filter((h) => h.blockType === "ordered-list").length, 1);
    assert.equal(after.filter((h) => h.blockType === "list-item").length, 3);
    assert.match(cli(dir, ["read", dir]).toString(), /1\.\s+first[\s\S]*2\.\s+middle[\s\S]*3\.\s+second/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("FIX ROUND 2: the nesting ceiling is record-aware, not write-scoped -- two one-level appends cannot stack into two", () => {
  const dir = init();
  try {
    // First append builds a list nested ONE level deep -- the ordinary, allowed case. Its own
    // list-item is now live in the record at depth 1 (one ancestor list container above it).
    cli(dir, ["append", "--blocks", "-", dir], {
      input: JSON.stringify([
        { id: "l0", kind: "list", text: "" },
        { id: "i0", kind: "list-item", text: "top", parent: "l0" },
        { id: "l1", kind: "list", parent: "i0" },
        { id: "i1", kind: "list-item", text: "nested", parent: "l1" },
      ]),
    });
    const rows = cli(dir, ["read", dir, "--handles", "--json"]).toString().trim().split("\n").map((l) => JSON.parse(l));
    const nested = rows.find((r) => r.blockType === "list-item" && r.text === "nested");
    assert.ok(nested, "the first append minted the nested list-item live");

    // A SECOND append, in isolation, is also "one level deep" -- but its parent is a LIVE
    // handle that the record already knows is nested. If the ceiling only counted labels
    // within the current write (write-scoped), this would wrongly pass, stacking depth 2 one
    // append at a time. It must refuse the same way a single write nesting two levels does.
    assert.throws(
      () => cli(dir, ["append", "--blocks", "-", dir], {
        input: JSON.stringify([{ kind: "list", text: "", parent: nested.handle }]),
      }),
      /would nest a list 2 levels deep, past the limit of 1 level\(s\)/,
    );
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
