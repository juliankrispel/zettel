import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

// Task 5: `meta.door` names the SURFACE that minted a transaction (append/markdown,
// append/blocks, image, comment, init, ...), distinct from `meta.origin` which names the
// BUILDER (append, revise, mark). One fact per field. `zettel stat` buckets txns by door,
// excluding derived origins (`invert(...)`, `compose(...)`) which copy the door of the act
// they derive from rather than being a door write themselves.

const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = join(CLI_DIR, "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));
const seat = (s: string) => ({ ...process.env, ZETTEL_AGENT: s });

const cli = (_dir: string, args: readonly string[], opts: { input?: string } = {}) =>
  execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args], {
    env: seat("julian"), stdio: "pipe", ...(opts.input === undefined ? {} : { input: opts.input }),
  });

const init = (): string => {
  const dir = join(mkdtempSync(join(tmpdir(), "zettel-door-provenance-")), "record.zettel");
  execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "init", dir], { env: seat("julian"), stdio: "pipe" });
  return dir;
};

test("every CLI write path stamps its door", () => {
  const dir = init();
  try {
    cli(dir, ["append", dir, "hello"]);
    cli(dir, ["append", "--blocks", "-", dir], { input: '[{"kind":"paragraph","text":"b"}]' });
    const rows = cli(dir, ["read", dir, "--handles", "--json"]).toString().trim().split("\n").map((l) => JSON.parse(l));
    // init's birth marker is an empty paragraph and stays first in document order (append always
    // adds at doc END, never merges into it) -- an empty block refuses `comment` (R-2), so the
    // commentable target is found by text rather than assumed to be rows[0].
    const commentable = rows.find((r) => r.text === "hello");
    assert.ok(commentable, "expected the appended 'hello' block to be readable back");
    cli(dir, ["comment", dir, commentable.handle, "a note"]);

    const doors = readdirSync(join(dir, "txns"))
      .map((f) => JSON.parse(readFileSync(join(dir, "txns", f), "utf8")).meta.door);
    assert.ok(doors.includes("append/markdown"));
    assert.ok(doors.includes("append/blocks"));
    assert.ok(doors.includes("comment"));
    assert.ok(doors.includes("init"));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the image door is not absorbed into append's", () => {
  // image reaches the record THROUGH cmdAppend; a door stamped inside cmdAppend would
  // label every image write append/markdown and the count would silently eat a door.
  const dir = init();
  try {
    const png = join(dirname(dir), "x.png");
    writeFileSync(png, Buffer.from("89504e470d0a1a0a", "hex"));
    cli(dir, ["image", dir, png, "alt text"]);
    const doors = readdirSync(join(dir, "txns"))
      .map((f) => JSON.parse(readFileSync(join(dir, "txns", f), "utf8")).meta.door);
    assert.ok(doors.includes("image"), `expected an image door, got ${JSON.stringify(doors)}`);
    assert.ok(!doors.includes("append/markdown"), "image must not be counted as a markdown append");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the two revise mechanisms stamp distinct doors, and stat counts them separately", () => {
  // FIX ROUND 1 (review finding): the legacy whole-block `cmdRevise` (index.ts) and the surgical
  // `cmdSurgicalRevise` (--reading/--old/--new) are two different functions at two different
  // call sites -- exactly the "the mechanism itself distinguishes" bar the design sets for a
  // split door, and Task 9 depends on a `revise/flags` bucket existing. Unrecoverable if wrong:
  // a too-coarse stamp can never be split apart after the fact, because the information naming
  // which mechanism wrote was never captured.
  const dir = init();
  try {
    cli(dir, ["append", dir, "alpha"]);
    const rows1 = cli(dir, ["read", dir, "--handles", "--json"]).toString().trim().split("\n").map((l) => JSON.parse(l));
    const alpha = rows1.find((r) => r.text === "alpha");
    assert.ok(alpha, "expected the appended 'alpha' block to be readable back");
    cli(dir, ["revise", dir, alpha.handle, "ALPHA"]); // legacy whole-block form

    cli(dir, ["append", dir, "beta gamma"]);
    const rows2 = cli(dir, ["read", dir, "--handles", "--json"]).toString().trim().split("\n").map((l) => JSON.parse(l));
    const betaGamma = rows2.find((r) => r.text === "beta gamma");
    assert.ok(betaGamma, "expected the appended 'beta gamma' block to be readable back");
    // Structured revise options must precede <dir>; the handle follows dir, same as
    // structured-writes.test.ts's surgical-form calls.
    cli(dir, ["revise", "--reading", betaGamma.reading, "--old", "beta", "--new", "BETA", dir, betaGamma.handle]);

    const doors = readdirSync(join(dir, "txns"))
      .map((f) => JSON.parse(readFileSync(join(dir, "txns", f), "utf8")).meta.door);
    assert.ok(doors.includes("revise/legacy"), `expected revise/legacy, got ${JSON.stringify(doors)}`);
    assert.ok(doors.includes("revise/flags"), `expected revise/flags, got ${JSON.stringify(doors)}`);
    assert.ok(!doors.includes("revise"), "the unsplit 'revise' door must not appear once split");

    const stat = JSON.parse(cli(dir, ["stat", dir]).toString());
    assert.equal(stat.doors["revise/legacy"], 1);
    assert.equal(stat.doors["revise/flags"], 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("stat counts doors, excludes derived origins, and reports pre-instrument separately", () => {
  const dir = init();
  try {
    cli(dir, ["append", dir, "hello"]);
    // A pre-instrument txn: a hand-written file with no `door` key at all.
    const [sample] = readdirSync(join(dir, "txns"));
    const env = JSON.parse(readFileSync(join(dir, "txns", sample!), "utf8"));
    delete env.meta.door;
    env.meta.origin = "invert(append)";
    writeFileSync(join(dir, "txns", "julian.900-901.json"), JSON.stringify({ ...env, seq: 99, range: "900-901" }));

    const stat = JSON.parse(cli(dir, ["stat", dir]).toString());
    assert.equal(stat.doors["append/markdown"], 1);
    assert.ok(!("invert(append)" in stat.doors), "derived origins are not door writes");
    assert.equal(stat.doors["(pre-instrument)"], undefined, "an invert( txn is excluded, not counted as pre-instrument");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// REPRODUCED (final whole-branch review, Important 1): `loadDoc` deliberately quarantines an
// unloadable txn file (skip + warn) so a record with one corrupt file stays readable -- but the
// doors loop used to run its OWN unguarded `JSON.parse` over the same raw files, and threw on the
// exact file the quarantine promised to survive. `stat` is the verb reached for when a record is
// misbehaving, so it must not be the one that crashes on it.
test("stat survives a corrupt txn file the record's quarantine already tolerates", () => {
  const dir = init();
  try {
    cli(dir, ["append", dir, "hello"]);
    writeFileSync(join(dir, "txns", "julian.900-901.json"), "not valid json at all");

    const out = cli(dir, ["stat", dir]).toString();
    const stat = JSON.parse(out);
    assert.equal(stat.doors["append/markdown"], 1, "the good txn still contributes a door count");
    assert.equal(stat.doors["init"], 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// REPRODUCED (scoped re-review of the Important-1 fix): the fix above swapped an unguarded
// `JSON.parse` for `validTxns`, but `validTxns` (via `txnFromJson`) only checks that `meta` is an
// OBJECT -- it never checks `meta.origin` is a string, even though `TxMeta` declares it required.
// A txn file that is structurally valid (passes `txnFromJson`) but carries `"meta":{}` sailed
// through `validTxns` and then crashed on `env.meta.origin.startsWith(...)` -- the same crash
// class, one file narrower. This must be COUNTED, not fatal.
test("stat survives a structurally-valid txn whose meta carries no origin", () => {
  const dir = init();
  try {
    cli(dir, ["append", dir, "hello"]);
    writeFileSync(
      join(dir, "txns", "julian.900-901.json"),
      JSON.stringify({ tv: 0, agent: "julian", range: "900-901", seq: 99, meta: {}, ops: [] }),
    );

    const out = cli(dir, ["stat", dir]).toString();
    const stat = JSON.parse(out);
    assert.equal(stat.doors["append/markdown"], 1, "the good txn still contributes a door count");
    assert.equal(stat.doors["init"], 1);
    assert.equal(stat.doors["(pre-instrument)"], 1, "the origin-less meta{} txn is counted, not fatal");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
