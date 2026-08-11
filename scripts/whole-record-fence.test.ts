import { test, expect } from "vitest";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { stripComments, scanFence, BANNED, BANNED_NAMES } from "./whole-record-scan.js";
// BANNED / BANNED_NAMES are unused until Task 5's injection proofs. Imported here so the import
// line is written once; if your linter objects to unused imports, add them in Task 5 instead.

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// A REGEX IS AN IMPLEMENTATION; THE CORPUS IS THE CONTRACT. These assert what the module's own
// entry point does to known lines -- never what its pattern text looks like. An earlier draft of
// this plan re-typed the regex inside the test, which verifies the author's memory rather than
// the module: change BANNED["doc.markOps"] to something wrong and that test stayed green.
const countIn = (line: string, callee: keyof typeof BANNED): number =>
  stripComments(line).match(new RegExp(BANNED[callee].source, "g"))?.length ?? 0;

test("a line carrying two sites counts as two -- grep -c would say one", () => {
  expect(countIn("for (const op of doc.markOps) out.push(other.markOps.length);", "doc.markOps")).toBe(2);
});

test("a comment that merely mentions a door is not a call site", () => {
  expect(countIn("// doc.store.runs() is the door", "store.runs()")).toBe(0);
});

test("markOps CONSTRUCTION is a write, and the scanner must not count it", () => {
  // Verbatim from packages/marginalia/src/comments.ts -- the exact line an earlier looser scan
  // wrongly counted, which is where this slice's 15-vs-13 correction came from.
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

test("the fence's measured baseline is 44 sites across 8 files in 13 rows", () => {
  const rows = scanFence(REPO);
  const total = rows.reduce((n, r) => n + r.count, 0);
  expect(total).toBe(44);
  expect(new Set(rows.map((r) => r.file)).size).toBe(8);
  expect(rows.length).toBe(13);
});
