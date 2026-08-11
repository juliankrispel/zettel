import { test, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { stripComments, scanFence, BANNED, BANNED_NAMES } from "./whole-record-scan.js";
import { ALLOWLIST, EXPIRY_ANCHORS, type RowClass } from "./whole-record-allowlist.js";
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

const key = (r: { file: string; callee: string }) => `${r.file} :: ${r.callee}`;

test("no unbounded read exists in the fence that the allowlist does not already grandfather", () => {
  const allowed = new Set(ALLOWLIST.map(key));
  const unlisted = scanFence(REPO).filter((r) => !allowed.has(key(r)));
  expect(
    unlisted.map(key),
    "A NEW unbounded read entered a fenced directory. The allowlist grandfathers what already " +
      "existed; it does not accept new entries. Use a bounded Reading method, or if this read is " +
      "O(record) BY INTENT, move it behind the whole-record door in @zettel/model.",
  ).toEqual([]);
});

test("the ratchet turns one way: every row's count matches, and a SMALLER count must be banked", () => {
  const measured = new Map(scanFence(REPO).map((r) => [key(r), r.count]));
  const grew: string[] = [];
  const shrank: string[] = [];
  for (const row of ALLOWLIST) {
    const now = measured.get(key(row)) ?? 0;
    if (now > row.count) grew.push(`${key(row)}: allowed ${row.count}, found ${now}`);
    if (now < row.count) shrank.push(`${key(row)}: allowed ${row.count}, found ${now} -- PAID, tighten the row to ${now}`);
  }
  expect(grew, "An allowlisted site GREW. The ratchet only shrinks.").toEqual([]);
  expect(
    shrank,
    "A count got SMALLER, which means someone paid it. That is good news and still a red gate: " +
      "bank it by tightening the row, or the slack silently re-admits an offender later.",
  ).toEqual([]);
});

test("every by-design justification still resolves -- the referent's death is the notification", () => {
  const dead: string[] = [];
  for (const row of ALLOWLIST) {
    if (row.expiresWith === undefined) continue;
    for (const anchor of EXPIRY_ANCHORS[row.expiresWith]) {
      const src = readFileSync(join(REPO, anchor.file), "utf8");
      if (!src.includes(anchor.needle)) {
        dead.push(
          `justification \`${row.expiresWith}\` no longer resolves (${anchor.file} no longer ` +
            `contains ${anchor.needle}) -> reclassify ${row.count} rows in ${row.file} from ` +
            `by-design to migrate`,
        );
      }
    }
  }
  expect(dead, "ADR 024: a reference that cannot be resolved is refused, never repaired.").toEqual([]);
});

test("every row's shape is valid -- scripts/ is typechecked by NOTHING, so the gate checks it", () => {
  // `scripts/` appears in no tsconfig (the root is `files: []` with references only), and vitest
  // TYPE-STRIPS rather than typechecks. So the allowlist's types are documentation until asserted.
  for (const row of ALLOWLIST) {
    expect(BANNED_NAMES, `unknown callee in ${row.file}`).toContain(row.callee);
    expect(["migrate", "by-design"], `bad class in ${row.file}`).toContain(row.rowClass);
    expect(row.count, `non-positive count in ${row.file}`).toBeGreaterThan(0);
    expect(row.receipt.length, `empty receipt in ${row.file}`).toBeGreaterThan(0);
    if (row.rowClass === "by-design") {
      expect(row.expiresWith ?? null, `by-design row with no expiry token in ${row.file}`).not.toBeNull();
    }
  }
});

test("migrate progress is REPORTED, never pinned -- by-design rows cannot hold the flip hostage", () => {
  const sum = (c: RowClass) =>
    ALLOWLIST.filter((r) => r.rowClass === c).reduce((n, r) => n + r.count, 0);
  const outstanding = sum("migrate");
  // DELIBERATELY NOT `expect(outstanding).toBe(31)`, and deliberately not a pinned grand total
  // either -- BOTH rot, one level apart. Pinning 31 reds on a reclassification this plan invites;
  // pinning `migrate + byDesign === 44` reds on the FIRST COMPLETED MIGRATION, which is the most
  // legitimate event in the whole slice. The ratchet is the PER-ROW equality above: every number
  // in the allowlist must track reality, in both directions. There is no global total left for
  // anyone to edit until green.
  console.log(`[whole-record fence] outstanding migrate sites: ${outstanding}; by-design: ${sum("by-design")}`);
  expect(outstanding).toBeGreaterThanOrEqual(0);
  // The flip to an import rule happens at outstanding === 0 -- NOT at allowlist-empty.
});
