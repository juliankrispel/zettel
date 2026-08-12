import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

// THE READ HALF OF THE MARK VERB (docs/structured-writes.zettel, "five shapes settled").
//
// Read-before-write is a DEPENDENCY, not a preference: `mark --unset` names the op id it retires
// (ADR 019 retirement by name -- a key-form remove can be revived by canonicalization), and it can
// only name what something can read. So this reading mints mark identities as handles, and those
// handles are what `--unset` will later consume.
//
// Four things are on trial: the effective type, the state marks over the marker, the spans over the
// text, and each thread anchor with its covered text and a LIVENESS WORD. Liveness is the field
// row 40's anchor-resolution fixtures are named as consuming, so it is stated in three values
// rather than a boolean: live, partially removed, removed. A boolean would force the partial case
// to lie in one direction or the other.

const CLI_ENTRY = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));
const ROOT = mkdtempSync(join(tmpdir(), "zettel-block-marks-"));
const ENV = { ...process.env, ZETTEL_AGENT: "julian", XDG_CONFIG_HOME: join(ROOT, "config"), ZETTEL_NO_BROWSER: "1" };

const zettel = (args: string[]): string =>
  execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args], {
    cwd: ROOT, env: ENV, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  });

const DIR = join(ROOT, "r.zettel");
zettel(["init", DIR]);
zettel(["append", DIR, "- [x] a finished task with **bold** inside"]);

const rowFor = (body: string): Record<string, unknown> => {
  const row = zettel(["read", DIR, "--handles", "--json"]).split("\n")
    .filter((l) => l.trim().length > 0).map((l) => JSON.parse(l) as Record<string, unknown>)
    .find((r) => typeof r["text"] === "string" && (r["text"] as string).includes(body));
  assert.ok(row !== undefined, `fixture must contain ${body}`);
  return row!;
};
const TASK = rowFor("a finished task")["handle"] as string;

test("--marks names the effective block type", () => {
  const out = zettel(["read", DIR, "--block", TASK, "--marks"]);
  assert.match(out, /list-item/, "the effective type must be stated");
});

test("--marks lists state marks over the marker, each with a handle unset can consume", () => {
  const out = zettel(["read", DIR, "--block", TASK, "--marks"]);
  assert.match(out, /checked/, "the task's checked mark must appear");
  // A handle is <counter>.<base64-ish agent>, the same shape every other handle in this CLI has.
  assert.match(out, /\d+\.[A-Za-z0-9_-]+/, "each mark must carry an addressable identity");
});

test("--marks lists inline spans over the block's text", () => {
  const out = zettel(["read", DIR, "--block", TASK, "--marks"]);
  assert.match(out, /bold/, "the bold span must appear");
});

test("--marks reports a live thread anchor with its covered text", () => {
  zettel(["comment", DIR, TASK, "is this done?"]);
  const out = zettel(["read", DIR, "--block", TASK, "--marks"]);
  assert.match(out, /live/, "an untouched anchor reads as live");
  assert.doesNotMatch(out, /partially removed|removed\b(?! )/, "nothing has been removed yet");
});

test("--marks --json emits one machine-readable object", () => {
  const out = zettel(["read", DIR, "--block", TASK, "--marks", "--json"]);
  const parsed = JSON.parse(out) as Record<string, unknown>;
  assert.equal(parsed["handle"], TASK);
  assert.equal(parsed["blockType"], "list-item");
  assert.ok(Array.isArray(parsed["state"]), "state marks are a list");
  assert.ok(Array.isArray(parsed["anchors"]), "anchors are a list");
  const checked = (parsed["state"] as Array<Record<string, unknown>>).find((m) => m["type"] === "checked");
  assert.ok(checked !== undefined, "checked must be present in JSON");
  assert.equal(checked!["value"], true);
  assert.match(String(checked!["mark"]), /\d+\.[A-Za-z0-9_-]+/, "the mark identity is a handle");
});

test("--marks refuses to be mixed with the other readings", () => {
  assert.throws(() => zettel(["read", DIR, "--marks"]), /--marks/, "--marks needs a block scope");
});

// ---- the other two liveness values -------------------------------------------------------
// `live` alone would leave two thirds of a three-valued field unproven, and the two unproven
// values are the ones with consequences. Each gets its own record so a destructive edit here
// cannot reach the fixtures above.

const seeded = (name: string, body: string): { dir: string; handle: string; reading: string } => {
  const dir = join(ROOT, name);
  zettel(["init", dir]);
  zettel(["append", dir, body]);
  const row = zettel(["read", dir, "--handles", "--json"]).split("\n")
    .filter((l) => l.trim().length > 0).map((l) => JSON.parse(l) as Record<string, unknown>)
    .find((r) => typeof r["text"] === "string" && (r["text"] as string).length > 0);
  assert.ok(row !== undefined, "the seeded block must be readable");
  return { dir, handle: row!["handle"] as string, reading: row!["reading"] as string };
};
const freshReading = (dir: string, handle: string): string => {
  const row = zettel(["read", dir, "--handles", "--json"]).split("\n")
    .filter((l) => l.trim().length > 0).map((l) => JSON.parse(l) as Record<string, unknown>)
    .find((r) => r["handle"] === handle);
  assert.ok(row !== undefined, "the block must still be readable");
  return row!["reading"] as string;
};

test("an anchor whose covered text is partly tombstoned reads as partially removed", () => {
  const { dir, handle } = seeded("partial.zettel", "a finished task with prose");
  zettel(["comment", dir, handle, "is this done?"]);
  // A surgical revise trims common affixes, so SOME covered positions survive and some die --
  // which is exactly the state a boolean would have to lie about.
  zettel(["revise", "--reading", freshReading(dir, handle), "--old", "a finished task", "--new", "a task", dir, handle]);
  const out = zettel(["read", dir, "--block", handle, "--marks"]);
  assert.match(out, /partially removed/);
  assert.doesNotMatch(out, /\blive\b/, "a partial anchor must not also claim to be live");
});

test("an anchor with no live positions left reads as removed, and quotes nothing", () => {
  const { dir, handle } = seeded("gone.zettel", "keep DOOMED keep");
  zettel(["comment", dir, handle, "about the doomed part"]);
  // An EMPTY replacement tombstones the covered text without inserting anything inside the
  // anchored range, which is the only way every covered position ends up dead.
  zettel(["revise", "--reading", freshReading(dir, handle), "--old", "keep DOOMED keep", "--new", "", dir, handle]);
  const out = zettel(["read", dir, "--block", handle, "--marks"]);
  assert.match(out, /removed/);
  assert.doesNotMatch(out, /partially removed/);
  assert.match(out, /""/, "a removed anchor quotes nothing rather than inventing text");
});

test("liveness survives the JSON rendering", () => {
  const { dir, handle } = seeded("partial-json.zettel", "a finished task with prose");
  zettel(["comment", dir, handle, "is this done?"]);
  zettel(["revise", "--reading", freshReading(dir, handle), "--old", "a finished task", "--new", "a task", dir, handle]);
  const parsed = JSON.parse(zettel(["read", dir, "--block", handle, "--marks", "--json"])) as Record<string, unknown>;
  const anchors = parsed["anchors"] as Array<Record<string, unknown>>;
  assert.equal(anchors.length, 1, "exactly one anchor, not zero and not two");
  assert.equal(anchors[0]!["liveness"], "partially removed");
});
