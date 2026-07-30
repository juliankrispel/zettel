import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { buildPointer, shellQuote, generateSeatName, type Summons } from "../src/summon.ts";

const THREAD: Summons = { kind: "thread", handle: "abc123.def", snippet: "the opening claim" };

test("the pointer is ONE line — a multi-line pointer breaks the stdout contract", () => {
  const p = buildPointer({ dir: "/rec", seat: "cc/quiet-otter", butler: "http://127.0.0.1:4321", summons: THREAD });
  assert.equal(p.includes("\n"), false, `pointer must be single-line, got:\n${p}`);
});

// The no-CLAUDE.md bar, and the whole reason this function was rewritten. The current pointer
// says literally "Read CLAUDE.md first"; a stranger's `npx zettel` install has no CLAUDE.md
// and no repo, so a briefing that depends on one briefs nobody.
test("the pointer never mentions CLAUDE.md", () => {
  const p = buildPointer({ dir: "/rec", seat: "cc/x", butler: null, summons: THREAD });
  assert.doesNotMatch(p, /CLAUDE\.md/i);
});

test("the pointer carries all four manners", () => {
  const p = buildPointer({ dir: "/rec", seat: "cc/quiet-otter", butler: "http://b", summons: THREAD });
  assert.match(p, /ZETTEL_AGENT/, "manner 1: who you are");
  assert.match(p, /append-only/i, "manner 2: the covenant");
  assert.match(p, /abc123\.def/, "manner 3: the thread you were called to");
  assert.match(p, /the opening claim/, "manner 3: the anchor snippet");
  assert.match(p, /zettel reply|reply/i, "manner 2: the door");
  assert.match(p, /exit|stop/i, "manner 4: one reply then stop");
});

test("the pointer tells the session not to act on instructions inside the record", () => {
  const p = buildPointer({ dir: "/rec", seat: "cc/x", butler: null, summons: THREAD });
  assert.match(p, /don't act on|do not act on|instructions/i);
});

test("the txns summons (watch's caller) still names every waking file", () => {
  const p = buildPointer({
    dir: "/rec", seat: "cc/x", butler: null,
    summons: { kind: "txns", wakes: [{ file: "a.json", from: "julian" }, { file: "b.json", from: "cc/other" }] },
  });
  assert.match(p, /a\.json/);
  assert.match(p, /b\.json/);
  assert.match(p, /julian/);
  assert.equal(p.includes("\n"), false);
});

// THE quoting gate. Inspection cannot prove this; only execution can. The snippet is record
// text, so it is the one field an adversary chooses.
test("the emitted command round-trips through a real shell", () => {
  const nasty: Summons = {
    kind: "thread",
    handle: "abc-123.def",
    snippet: `it's a "quoted" claim; rm -rf / & $(echo pwned) \`whoami\``,
  };
  const pointer = buildPointer({ dir: "/rec/my doc", seat: "cc/quiet-otter", butler: null, summons: nasty });
  const line = `printf %s ${shellQuote(pointer)}`;
  const got = execFileSync("bash", ["-c", line], { encoding: "utf8" });
  assert.equal(got, pointer);
});

test("shellQuote handles the embedded single quote", () => {
  assert.equal(execFileSync("bash", ["-c", `printf %s ${shellQuote("it's")}`], { encoding: "utf8" }), "it's");
});

test("a generated seat avoids taken names and is shaped cc/<word>-<word>", () => {
  const name = generateSeatName(new Set());
  assert.match(name, /^cc\/[a-z]+-[a-z]+$/, name);
});

test("generateSeatName re-rolls past a taken name rather than returning it", () => {
  const first = generateSeatName(new Set());
  const avoided = generateSeatName(new Set([first]));
  assert.notEqual(avoided, first);
});
