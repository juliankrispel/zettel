import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

// THE MARK VERB'S WRITE HALF (docs/structured-writes.zettel, "five shapes settled").
// `mark` is a speech act over the MARKER — the address where blockType, parent and checked all
// live — which is why a bare block handle is the whole address and no reading token is needed:
// handles are permanent.

const CLI_ENTRY = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));
const ROOT = mkdtempSync(join(tmpdir(), "zettel-mark-verb-"));
const ENV = { ...process.env, ZETTEL_AGENT: "julian", XDG_CONFIG_HOME: join(ROOT, "config"), ZETTEL_NO_BROWSER: "1" };
const zettel = (args: string[]): string =>
  execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args], {
    cwd: ROOT, env: ENV, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  });

let n = 0;
const seeded = (): { dir: string; handle: string } => {
  const dir = join(ROOT, `r${n++}.zettel`);
  zettel(["init", dir]);
  zettel(["append", dir, "- a plain item"]);
  const row = zettel(["read", dir, "--handles", "--json"]).split("\n")
    .filter((l) => l.trim().length > 0).map((l) => JSON.parse(l) as Record<string, unknown>)
    .find((r) => r["text"] === "a plain item");
  assert.ok(row !== undefined);
  return { dir, handle: row!["handle"] as string };
};
const marksOf = (dir: string, handle: string) =>
  JSON.parse(zettel(["read", dir, "--block", handle, "--marks", "--json"])) as {
    state: Array<{ mark: string; type: string; value: unknown; effective: boolean }>;
  };

test("--set writes a marker mark the reading then folds", () => {
  const { dir, handle } = seeded();
  zettel(["mark", dir, handle, "--set", "checked"]);
  const checked = marksOf(dir, handle).state.find((m) => m.type === "checked");
  assert.ok(checked !== undefined, "the mark must be readable back");
  assert.equal(checked!.value, true, "a bare name means true");
  assert.equal(checked!.effective, true);
  assert.match(zettel(["read", dir, handle === "" ? "" : "--block", handle]), /\[x\]/, "and the prose reading shows it");
});

test("--set name=value carries a typed value", () => {
  const { dir, handle } = seeded();
  zettel(["mark", dir, handle, "--set", "checked=false"]);
  assert.equal(marksOf(dir, handle).state.find((m) => m.type === "checked")!.value, false);
});

test("the echo says whether any current reader folds the mark, and never refuses", () => {
  const { dir, handle } = seeded();
  assert.match(zettel(["mark", dir, handle, "--set", "checked"]), /task state/i);
  // A typo is legal record content — extensibility is the point — but must not wear a clean receipt.
  const typo = zettel(["mark", dir, handle, "--set", "chekced"]);
  assert.match(typo, /no known reader/i);
  assert.equal(marksOf(dir, handle).state.some((m) => m.type === "chekced"), true, "written, not refused");
});

test("the structural pair is refused BY NAME with a pointer", () => {
  const { dir, handle } = seeded();
  assert.throws(() => zettel(["mark", dir, handle, "--set", "blockType=heading"]), /blockType/);
  assert.throws(() => zettel(["mark", dir, handle, "--set", "parent=root"]), /parent/);
  assert.equal(marksOf(dir, handle).state.length, 0, "a refused set writes nothing");
});

test("--unset takes a mark handle and retires it BY NAME (ADR 019)", () => {
  const { dir, handle } = seeded();
  zettel(["mark", dir, handle, "--set", "checked"]);
  const id = marksOf(dir, handle).state.find((m) => m.type === "checked")!.mark;
  zettel(["mark", dir, handle, "--unset", id]);
  assert.equal(marksOf(dir, handle).state.some((m) => m.type === "checked"), false, "the claim is gone from the reading");
  // The retirement must NAME its target: a key-form remove is a competitor canonicalization can revive.
  const txns = readdirSync(join(dir, "txns"), { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(".json")).map((f) => readFileSync(join(dir, "txns", f), "utf8")).join("");
  assert.match(txns, /"target"/, "the remove op must carry the id it retires");
});

test("--unset takes a mark NAME when it resolves uniquely, and refuses when it does not", () => {
  const { dir, handle } = seeded();
  zettel(["mark", dir, handle, "--set", "checked"]);
  zettel(["mark", dir, handle, "--unset", "checked"]);
  assert.equal(marksOf(dir, handle).state.some((m) => m.type === "checked"), false);

  // TWO LIVE CLAIMS OF ONE NAME NO LONGER COME FROM TWO `--set`s -- since 0.4.0 a `--set`
  // retires the incumbent by name, so it cannot manufacture the ambiguity it then refuses to
  // resolve. They still arise the way they really arise: two seats acting CONCURRENTLY, neither
  // having seen the other. That is the fixture this arm needs, and it is a truer one.
  zettel(["mark", dir, handle, "--set", "checked=true"]);
  const forked = `${dir}.forked`;
  cpSync(dir, forked, { recursive: true });
  zettel(["--agent", "aaa", "mark", dir, handle, "--set", "checked=false"]);
  zettel(["--agent", "zzz", "mark", forked, handle, "--set", "checked=true"]);
  const here = new Set(readdirSync(join(dir, "txns"), { recursive: true, encoding: "utf8" }));
  for (const f of readdirSync(join(forked, "txns"), { recursive: true, encoding: "utf8" })) {
    if (!here.has(f) && f.endsWith(".json")) cpSync(join(forked, "txns", f), join(dir, "txns", f));
  }
  assert.equal(marksOf(dir, handle).state.filter((m) => m.type === "checked").length, 2,
    "the concurrent pair must leave two live claims for the refusal to have anything to refuse");
  assert.throws(() => zettel(["mark", dir, handle, "--unset", "checked"]), /two|ambiguous|more than one/i,
    "a name matching several live claims must refuse and name the handles, never guess");
});

test("--unset refuses a name that names nothing", () => {
  const { dir, handle } = seeded();
  assert.throws(() => zettel(["mark", dir, handle, "--unset", "checked"]), /no live/i);
});
