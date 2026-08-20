import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { SCENARIOS } from "./characterization-scenarios.ts";
import { runScenario, type Capture } from "./characterization-harness.ts";

// Task 2 (slice two): the recorder -- run BY HAND in Task 3, against the merge base, before any
// migration commit exists (the ruling's "captures recorded at the merge base by construction").
// NOT matched by the `test/*.test.ts` glob, so it never runs under the ordinary test command;
// invoke it directly:
//
//   cd tools/zettel-cli && node --import tsx test/record-characterization.ts
//
// For every scenario in SCENARIOS: run it, assert its `doors` equal the scenario's own
// `expectedDoors` (S2-G3's door census, enforced here rather than only at replay so a wrong
// guess is caught before a golden is ever written), apply the leak check (already inside
// `runScenario`), and collect one { [scenario.name]: Capture } record per verb. A verb with
// every scenario green gets its `fixtures/characterization/<verb>.json` written; a verb with
// any mismatch is reported and skipped -- so a partially-wrong corpus never gets silently
// vendored as a golden.

const OUT_DIR = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "characterization");

const byVerb = new Map<string, typeof SCENARIOS[number][]>();
for (const s of SCENARIOS) {
  const list = byVerb.get(s.verb) ?? [];
  list.push(s);
  byVerb.set(s.verb, list);
}

let anyMismatch = false;

for (const [verb, scenarios] of byVerb) {
  const record: Record<string, Capture> = {};
  let verbOk = true;
  for (const s of scenarios) {
    let capture: Capture;
    try {
      capture = runScenario(s);
    } catch (error) {
      verbOk = false;
      anyMismatch = true;
      console.error(`FAILED  ${verb}/${s.name}: ${(error as Error).message}`);
      continue;
    }
    const gotDoors = JSON.stringify(capture.doors);
    const wantDoors = JSON.stringify(s.expectedDoors);
    if (gotDoors !== wantDoors) {
      verbOk = false;
      anyMismatch = true;
      console.error(`DOORS MISMATCH  ${verb}/${s.name}: expected ${wantDoors}, got ${gotDoors}`);
      continue;
    }
    record[s.name] = capture;
    console.log(`ok      ${verb}/${s.name}  (exit=${capture.exit}, txns=${capture.txns.length}, doors=${gotDoors})`);
  }
  if (verbOk) {
    mkdirSync(OUT_DIR, { recursive: true });
    const path = join(OUT_DIR, `${verb}.json`);
    writeFileSync(path, JSON.stringify(record, null, 2) + "\n");
    console.log(`wrote   ${path}  (${Object.keys(record).length} scenarios)`);
  } else {
    console.error(`skipped writing ${verb}.json -- fix the mismatch(es) above first`);
  }
}

if (byVerb.size === 0) {
  console.error("record-characterization: SCENARIOS is empty -- nothing to record");
  process.exitCode = 1;
} else if (anyMismatch) {
  process.exitCode = 1;
}
