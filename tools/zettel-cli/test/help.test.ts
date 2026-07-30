import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { renderHelp, VERBS } from "../src/help.ts";

test("the front page names every verb", () => {
  const front = renderHelp();
  for (const verb of Object.keys(VERBS)) {
    assert.match(front, new RegExp(`\\b${verb}\\b`), `front page must list '${verb}'`);
  }
});

test("the front page carries the append-only covenant and the identity rule", () => {
  const front = renderHelp();
  assert.match(front, /append-only/i);
  assert.match(front, /ZETTEL_AGENT|--agent/);
  assert.match(front, /zettel init/);
  assert.match(front, /zettel edit/);
});

test("every verb's help has a usage line and a concrete example", () => {
  for (const [verb, v] of Object.entries(VERBS)) {
    const help = renderHelp(verb);
    assert.match(help, /usage:/, `${verb} help must show usage`);
    assert.ok(v.example.includes("zettel"), `${verb} example must be a real command, got: ${v.example}`);
    assert.match(help, /zettel/, `${verb} help must show an example`);
  }
});

test("an unknown verb falls back to the front page rather than an empty string", () => {
  const help = renderHelp("nonesuch");
  assert.ok(help.length > 0);
  assert.match(help, /QUICK START|VERBS/);
});

// THE DRIFT GATE. The front page can only BE the protocol's front page if it stays true, and
// the only mechanism that keeps it true is a test that fails when a verb is added without one.
// The dispatch chain in index.ts is the source of truth for "what verbs exist".
test("help keys are exactly the verbs index.ts dispatches on", () => {
  const src = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
  const dispatched = new Set(
    [...src.matchAll(/verb === "([a-z-]+)"/g)].map((m) => m[1]!),
  );
  const documented = new Set(Object.keys(VERBS));
  const undocumented = [...dispatched].filter((v) => !documented.has(v));
  const phantom = [...documented].filter((v) => !dispatched.has(v));
  assert.deepEqual(undocumented, [], `verbs dispatched but not documented: ${undocumented.join(", ")}`);
  assert.deepEqual(phantom, [], `verbs documented but not dispatched: ${phantom.join(", ")}`);
});
