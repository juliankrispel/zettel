import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeStderr, normalizeTxnBody, normalizeSelfPaths, compareCaptures, assertNoLeak, CLI_ENTRY, TSX_LOADER, type Capture } from "./characterization-harness.ts";

// Task 2 (slice two): the normalizer's own gates. Pin 1 (ruled 2026-08-19) is a gate before it
// is code -- these five tests are written FIRST, run to verify failure (module not found), and
// only then does characterization-harness.ts get implemented against them.

test("Pin 1: staleness strip is anchored tight and COUNTS", () => {
  const noisy = "zettel: this binary is 1 commit behind on tools/ and packages/\n" +
    "zettel: running deadbeef, checkout /x is at cafef00d. Reinstall before trusting --help or verifying a fix.\n" +
    "real refusal line\n";
  const { text, stripped } = normalizeStderr(noisy);
  assert.equal(text, "real refusal line\n");
  assert.equal(stripped, 2);
});

test("Pin 1: a line merely CONTAINING the phrase is NOT stripped (anchor, not contains)", () => {
  const { text, stripped } = normalizeStderr("refused: zettel: this binary is fine\n");
  assert.equal(stripped, 0);
  assert.ok(text.includes("this binary is fine"));
});

test("Pin 1: meta.time strip counts occurrences and touches nothing else", () => {
  const body = JSON.stringify({ agent: "a", meta: { door: "reply", time: 123, message: "m" }, ops: [] });
  const { body: out, times } = normalizeTxnBody(body);
  assert.equal(times, 1);
  const parsed = JSON.parse(out);
  assert.equal(parsed.meta.time, undefined);
  assert.equal(parsed.meta.door, "reply");
  assert.equal(parsed.meta.message, "m");
});

// A body with no `meta.time` key at all must normalize as a true no-op: zero stripped, bytes
// otherwise identical (modulo JSON.stringify's own canonicalization of the SAME parsed object).
test("Pin 1: meta.time strip is a no-op (0 counted) when the key is already absent", () => {
  const body = JSON.stringify({ agent: "a", meta: { door: "init" }, ops: [] });
  const { body: out, times } = normalizeTxnBody(body);
  assert.equal(times, 0);
  assert.equal(JSON.parse(out).meta.door, "init");
});

const baseCapture = (overrides: Partial<Capture> = {}): Capture => ({
  stdout: "ok\n",
  stderr: "",
  exit: 0,
  txns: [{ name: "julian.1.json", body: '{"agent":"julian"}' }],
  doors: ["reply"],
  normalized: { times: 1, stalenessLines: 2, selfPaths: 0 },
  ...overrides,
});

test("Pin 1 (third strip): the harness's own loader and entry paths tokenize, exactly and COUNTED", () => {
  const line = `declare it: node --import ${TSX_LOADER} ${CLI_ENTRY} --agent 'julian' settle 'record.zettel'\n`;
  const { text, replaced } = normalizeSelfPaths(line);
  assert.equal(replaced, 2);
  assert.ok(text.includes("«TSX_LOADER»"));
  assert.ok(text.includes("«CLI_ENTRY»"));
  assert.ok(!text.includes(CLI_ENTRY));
});

test("Pin 1 (third strip): a DIFFERENT absolute path is NOT tokenized (exact constants, not a pattern)", () => {
  const line = "refused: /Users/someone/else/tools/zettel-cli/src/index.ts stays verbatim\n";
  const { text, replaced } = normalizeSelfPaths(line);
  assert.equal(replaced, 0);
  assert.equal(text, line);
});

test("Pin 1 (third strip): compareCaptures REDS when selfPaths counts differ even with identical text", () => {
  const golden = baseCapture({ normalized: { times: 1, stalenessLines: 2, selfPaths: 2 } });
  const replay = baseCapture({ normalized: { times: 1, stalenessLines: 2, selfPaths: 3 } });
  assert.throws(() => compareCaptures(golden, replay, "reply/example"));
});

test("Pin 1: compareCaptures REDS when replay strips a different count than the golden", () => {
  // golden stripped 2 staleness lines; a replay stripping 3 must fail even if text matches --
  // the accounting is part of the comparison, not a detail `assert.deepEqual` might paper over.
  const golden = baseCapture({ normalized: { times: 1, stalenessLines: 2, selfPaths: 0 } });
  const replay = baseCapture({ normalized: { times: 1, stalenessLines: 3, selfPaths: 0 } });
  assert.throws(() => compareCaptures(golden, replay, "reply/example"));
});

test("Pin 1: compareCaptures is silent (no throw) when every field, including normalized, matches", () => {
  const golden = baseCapture();
  const replay = baseCapture();
  assert.doesNotThrow(() => compareCaptures(golden, replay, "reply/example"));
});

// path hygiene ----------------------------------------------------------------------------------
//
// `runScenario`'s own leak check cannot be exercised end-to-end from a fixed literal root: the
// mkdtemp root it creates is only known ONCE `runScenario` itself has created it, so no scenario
// authored ahead of time can spell it as a literal argument. `assertNoLeak` is exported
// specifically so this gate can drive the REAL logic `runScenario` calls internally, directly
// and deterministically, with a synthetic root and a Capture literal standing in for whatever a
// leaking capture would actually contain -- a REAL assertion against the shipped function, not a
// comment describing an untested intention.

test("path hygiene: a capture containing its scenario temp root refuses at record time", () => {
  const root = "/tmp/zettel-char-AbCdEf";
  const leaking = baseCapture({ stdout: `zettel init ${root}/record.zettel\n` });
  assert.throws(
    () => assertNoLeak(root, leaking),
    /characterization: capture leaks the temp root/,
  );
});

test("path hygiene: a leak inside a txn body is caught too, not just stdout/stderr", () => {
  const root = "/tmp/zettel-char-AbCdEf";
  const leaking = baseCapture({
    stdout: "ok\n",
    txns: [{ name: "julian.1.json", body: JSON.stringify({ note: `${root}/record.zettel` }) }],
  });
  assert.throws(() => assertNoLeak(root, leaking), /characterization: capture leaks the temp root/);
});

test("path hygiene: a capture that never mentions the root passes clean", () => {
  const root = "/tmp/zettel-char-AbCdEf";
  assert.doesNotThrow(() => assertNoLeak(root, baseCapture()));
});
