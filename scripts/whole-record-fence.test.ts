// THE WHOLE-RECORD FENCE -- a denylist with a known hole, not a proof of boundedness.
//
// WHAT IT IS: 3 banned reads (`store.runs()`, `store.chunks()`, `x.markOps`), each O(record) or
// O(mark log), refused in the keypress-reachable directories (`FENCED_DIRS`), test files excepted.
// No call site is grandfathered: every one inside the fence is refused.
//
// WHAT IT CANNOT SEE, stated as real holes:
//
//   1. A HELPER THAT WRAPS A DOOR. `liveBlockIds` in packages/model/src/doc.ts is
//      `[...doc.store.runs()]` under another name, and view-dom's render.ts calls it: the scanner
//      sees `liveBlockIds(...)`, not `store.runs()`. It is sanctioned because the renderer calls it
//      only for an island slot's document that changed, but the gate does not know that.
//   2. A NEW DIRECTORY is outside the fence until it is added to `FENCED_DIRS`.
//   3. A regex is not a lexer: a banned name's text in a string literal counts (a false positive),
//      and a `//` inside a non-URL string literal is read as a comment start (a false pass).
//
// WHAT WOULD CLOSE THOSE: inverting the fence into an import rule, where fenced files may import
// only a bounded set of reads. That is not built; this gate is the denylist that precedes it.
import { test, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { stripComments, scanFence, BANNED } from "./whole-record-scan.js";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURE = join(REPO, "scripts/fixtures/whole-record-injection");
const readFixture = (path: string): string => readFileSync(join(FIXTURE, path), "utf8");

// These assert what the module's own entry point does to known lines -- never what its pattern
// text looks like, which would verify the author's memory rather than the module.
const countIn = (line: string, callee: keyof typeof BANNED): number =>
  stripComments(line).match(new RegExp(BANNED[callee].source, "g"))?.length ?? 0;

test("a line carrying two sites counts as two -- grep -c would say one", () => {
  expect(countIn("for (const op of doc.markOps) out.push(other.markOps.length);", "doc.markOps")).toBe(2);
});

test("a comment that merely mentions a door is not a call site", () => {
  expect(countIn("// doc.store.runs() is the door", "store.runs()")).toBe(0);
});

test("markOps CONSTRUCTION is a write, and the scanner must not count it", () => {
  expect(countIn("const markOps: MarkChange[] = markSpecs.map((m) => addMark(postSlot, m.from, m.to, m.type, alloc.alloc(1)[0]!, m.value, path));", "doc.markOps")).toBe(0);
});

test("optional-chaining markOps read is a call site", () => {
  expect(countIn("const ops = doc?.markOps;", "doc.markOps")).toBe(1);
});

test("optional-chaining store.runs() read is a call site", () => {
  expect(countIn("const count = doc?.store?.runs().length;", "store.runs()")).toBe(1);
});

test("optional-chaining store.chunks() read is a call site", () => {
  expect(countIn("const chunks = doc?.store?.chunks();", "store.chunks()")).toBe(1);
});

test("markOps.push() is a local write, not a read with a receiver", () => {
  expect(countIn("markOps.push(op);", "doc.markOps")).toBe(0);
});

test("a URL scheme's // does not open a line comment and swallow a real call site after it", () => {
  expect(countIn('const url = "https://example.com"; doc.store.runs();', "store.runs()")).toBe(1);
});

test("a genuine line comment after other code is still stripped", () => {
  expect(countIn("doc.store.runs(); // trailing comment mentions store.runs() again", "store.runs()")).toBe(1);
});

const key = (r: { file: string; callee: string }) => `${r.file} :: ${r.callee}`;

test("no whole-record read exists in the fence", () => {
  expect(
    scanFence(REPO).map(key),
    "A whole-record read entered a keypress-reachable directory. Use a bounded Reading method; a " +
      "read whose caller is not keypress-reachable belongs outside the fenced directories.",
  ).toEqual([]);
});

// INJECTION PROOFS -- run the WHOLE gate against a fixture tree, not just its regexes. `scanFence`
// takes its root as a parameter: point it at scripts/fixtures/whole-record-injection and prove both
// directions. See that directory's README for why its files must never be "cleaned up".

test("INJECTION, red: the WHOLE gate catches a planted offender, not just the regexes", () => {
  const rows = scanFence(FIXTURE);
  const byCallee = new Map(rows.map((r) => [r.callee, r.count]));
  expect(rows.map((r) => r.file)).toContain("packages/view-dom/src/planted-offender.ts");
  expect(byCallee.get("store.runs()")).toBe(1);
  expect(byCallee.get("store.chunks()")).toBe(1);
  expect(byCallee.get("doc.markOps")).toBe(1);
});

test("INJECTION, green: the planted WRITE corpus contributes nothing -- false positives are a failure", () => {
  const scanned = scanFence(FIXTURE);
  // The non-offender must be present to be scanned, or this test passes on nothing.
  expect(stripComments(readFixture("packages/view-dom/src/planted-non-offender.ts"))).toContain("markOps");
  expect(scanned.filter((r) => r.file.endsWith("planted-non-offender.ts")), "counted a markOps CONSTRUCTION site as a read").toEqual([]);
});

test("the fixture tree does not leak into the real scan -- scripts/ is not a fenced dir", () => {
  const realRows = scanFence(REPO);
  expect(realRows.map((r) => r.file)).not.toContain("packages/view-dom/src/planted-offender.ts");
  expect(realRows.some((r) => r.file.includes("whole-record-injection"))).toBe(false);
});
