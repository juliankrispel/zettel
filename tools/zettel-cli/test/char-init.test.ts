import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { SCENARIOS } from "./characterization-scenarios.ts";
import { runScenario, compareCaptures, type Capture } from "./characterization-harness.ts";

const VERB = "init";
const golden: Record<string, Capture> = JSON.parse(readFileSync(new URL(`./fixtures/characterization/${VERB}.json`, import.meta.url), "utf8"));
test(`${VERB} golden has exactly one entry per scenario -- a deleted scenario cannot silently orphan its golden`, () => {
  assert.equal(Object.keys(golden).length, SCENARIOS.filter((x) => x.verb === VERB).length);
});
for (const s of SCENARIOS.filter((x) => x.verb === VERB)) {
  test(`S2-G1/G2/G3 ${VERB}/${s.name} replays byte-identical to the merge-base golden`, () => {
    compareCaptures(golden[s.name]!, runScenario(s), `${VERB}/${s.name}`);
  });
}

// The harness's `normalizeTxnBody` (characterization-harness.ts) strips `meta.time` from EVERY
// verb's captured txn bodies before comparison -- init included, whose golden shows
// `normalized.times: 1` above like every other verb. So the byte-identical replay above proves
// nothing about the literal spec §4.3 pin ("init's birth transaction claims `meta.time: 0`,
// unconditionally") -- a replay that claimed any OTHER literal time would compare identically,
// because the very field the pin is about never reaches the comparison. This test reads the raw
// txn file straight off disk, BEFORE any normalization, so it is the one place in the suite that
// actually exercises the pin.
const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = join(CLI_DIR, "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));

test("init's birth txn claims the literal time 0 — the spec §4.3 pin, asserted raw, pre-normalization", () => {
  const dir = join(mkdtempSync(join(tmpdir(), "zettel-char-init-time-pin-")), "record.zettel");
  try {
    execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "init", dir], {
      env: { ...process.env, ZETTEL_AGENT: "julian" },
      stdio: "pipe",
    });
    const files = readdirSync(join(dir, "txns")).filter((f) => f.endsWith(".json"));
    assert.equal(files.length, 1, `expected exactly one birth txn, found ${files.length}`);
    const raw = JSON.parse(readFileSync(join(dir, "txns", files[0]!), "utf8")) as { meta?: { time?: unknown } };
    assert.equal(raw.meta?.time, 0, "init's birth txn must claim the literal meta.time: 0 on disk");
  } finally {
    rmSync(dirname(dir), { recursive: true, force: true });
  }
});
