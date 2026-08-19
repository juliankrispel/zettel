import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SCENARIOS } from "./characterization-scenarios.ts";
import { runScenario, compareCaptures, type Capture } from "./characterization-harness.ts";

const VERB = "revise-legacy";
const golden: Record<string, Capture> = JSON.parse(readFileSync(new URL(`./fixtures/characterization/${VERB}.json`, import.meta.url), "utf8"));
test(`${VERB} golden has exactly one entry per scenario -- a deleted scenario cannot silently orphan its golden`, () => {
  assert.equal(Object.keys(golden).length, SCENARIOS.filter((x) => x.verb === VERB).length);
});
for (const s of SCENARIOS.filter((x) => x.verb === VERB)) {
  test(`S2-G1/G2/G3 ${VERB}/${s.name} replays byte-identical to the merge-base golden`, () => {
    compareCaptures(golden[s.name]!, runScenario(s), `${VERB}/${s.name}`);
  });
}
