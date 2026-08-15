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

test("stat counts doors, excludes derived origins, and reports pre-instrument separately", () => {
  const dir = init();
  try {
    cli(dir, ["append", dir, "hello"]);
    // A pre-instrument txn: a hand-written file with no `door` key at all.
    const [sample] = readdirSync(join(dir, "txns"));
    const env = JSON.parse(readFileSync(join(dir, "txns", sample), "utf8"));
    delete env.meta.door;
    env.meta.origin = "invert(append)";
    writeFileSync(join(dir, "txns", "julian.900-901.json"), JSON.stringify({ ...env, seq: 99, range: "900-901" }));

    const stat = JSON.parse(cli(dir, ["stat", dir]).toString());
    assert.equal(stat.doors["append/markdown"], 1);
    assert.ok(!("invert(append)" in stat.doors), "derived origins are not door writes");
    assert.equal(stat.doors["(pre-instrument)"], undefined, "an invert( txn is excluded, not counted as pre-instrument");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
