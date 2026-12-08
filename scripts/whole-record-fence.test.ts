// THE WHOLE-RECORD FENCE -- a shrinking DENYLIST with a known hole, not a proof of boundedness.
//
// WHAT IT IS: 6 banned names (`store.runs()`, `store.chunks()`, `x.markOps`,
// `effectiveBlockTypes`, `allRuns()`, `allMarkOps()`) refused in the 2 fenced directories
// (`FENCED_DIRS`). The allowlist (`whole-record-allowlist.ts`, rows of file, callee, count) is
// empty: no call site is grandfathered any more. The last two names
// are the sanctioned whole-record door itself (`@zettel/model`'s `allRuns`/`allMarkOps`), banned
// HERE because calling the door FROM a fenced layer is the same O(record) read wearing a new
// name -- see the BANNED comment in whole-record-scan.ts. They grandfather zero sites; every call
// site of either name inside the fence is refused as new. New sites of any banned name are
// refused. Existing counts may only shrink, and a shrink must be BANKED into the row -- tightening
// it is how the ratchet records that someone paid it, rather than leaving slack a later offender
// can hide in.
//
// EXTENSIONS SCANNED: `*.ts` and `*.tsx` (excluding `*.test.ts`/`*.test.tsx`). The `.tsx` half of
// that was a REAL, CLOSED hole, not a from-the-start property: an earlier version of this scanner
// globbed `*.ts` only, which is silently blind to `.tsx` -- five files in
// a host's web directory were inside `FENCED_DIRS` but never read by the scan. Measured after
// the fix: those five files contain zero banned call sites today, so the fix changed no counts --
// but it closes the hole before something is written into one of them, which is the whole point of
// fencing a directory rather than a file list (D2).
//
// WHAT IT CANNOT SEE, stated as real holes, not hypotheticals:
//
//   1. A NEW HELPER THAT WRAPS A DOOR is invisible until someone names it. Enumerate-the-bad
//      leaks by nature: `const peek = (d: Doc) => [...d.store.runs()]` written inside
//      packages/model, then called from a fenced file, passes this gate completely -- the call
//      site the scanner sees is `peek(doc)`, not `store.runs()`. This is narrower than it was:
//      the door's OWN names (`allRuns`, `allMarkOps`) are now banned directly, so re-exporting a
//      fenced read as a call to the door itself is caught. An UNNAMED wrapper -- any new helper
//      that is neither a banned name nor a call to one -- is still invisible until someone names
//      it, same as before.
//   2. A NEW DIRECTORY is outside the fence until added to `FENCED_DIRS`. The first known future
//      arrival is named rather than left as an abstract duty: the workspace-shelf slice will
//      create read-side surface code, and that directory joins `FENCED_DIRS` at birth, not after
//      someone notices it was missing.
//   3. A regex is not a lexer. `stripComments` does not parse string literals, so a string
//      LITERAL containing a banned name's text counts as a call site -- a false POSITIVE, refusing
//      something that was never a read. That direction is still open. A `//` that is part of a URL
//      scheme (`https://...`) no longer opens a line comment -- that was a false PASS, the
//      dangerous direction, and is now closed; see the module comment on `stripComments` for what
//      remains open (a `//` inside a non-URL string literal is still misread as a comment start).
//
// WHAT ACTUALLY CLOSES THOSE: the C-flip. When a banned name's fenced count reaches zero it
// graduates to an import rule; when every name has graduated, the fence inverts -- fenced paths
// import from a bounded set and everything else is unwritable, which fails CLOSED where this
// fails open. This gate is the ratchet that gets there; it is not the destination. Do not read
// this file as making unbounded reads "impossible" -- they are COUNTED, REFUSED WHEN NEW, and
// SHRINKING. Nothing more.
//
// THIS GATE'S OWN CONSTRUCTION PRODUCED EIGHT DEFECTS OF THE CLASS IT EXISTS TO CATCH --
// verifications whose green did not mean what they claimed. None was found by reading code; every
// one was found by running the check with intent to break it (stubbing a function to `[]`,
// loosening a pattern, deleting an offender, simulating a migration). The most instructive: a
// pinned-totals assertion (`toBe(44)` / `toBe(8)` / `toBe(13)`) was deleted for reddening on the
// first completed migration -- correct, since a global total pins a number that is SUPPOSED to
// change -- and then REINTRODUCED one commit later, in this same file, by an implementer whose own
// history contained that deletion. That is why the injection corpus below is CI-resident rather
// than a one-time ceremony: a proof that ran once and is trusted from memory is exactly the shape
// that grew back.
import { test, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { stripComments, scanFence, BANNED, BANNED_NAMES } from "./whole-record-scan.js";
import { ALLOWLIST, EXPIRY_ANCHORS, type RowClass } from "./whole-record-allowlist.js";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURE = join(REPO, "scripts/fixtures/whole-record-injection");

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
  // Verbatim from a comments module's source -- the exact line an earlier looser scan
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

test("a URL scheme's // does not open a line comment and swallow a real call site after it", () => {
  // Before the fix, `stripComments` treated the `//` in `https://` as a line-comment start and
  // dropped everything after it on the line -- including a real banned call site. That is a false
  // PASS: the gate would report zero sites on a line that has one. Verified red on the pre-fix
  // pattern (`/\/\/[^\n]*/g` with no lookbehind), green after adding the `(?<!:)` guard.
  expect(countIn('const url = "https://example.com"; doc.store.runs();', "store.runs()")).toBe(1);
});

test("a genuine line comment after other code is still stripped", () => {
  // The URL fix must not stop stripping ordinary trailing comments -- only a `//` immediately
  // preceded by `:` is spared.
  expect(countIn("doc.store.runs(); // trailing comment mentions store.runs() again", "store.runs()")).toBe(1);
});

test("allRuns() call is counted -- the door's own name is banned inside the fence", () => {
  expect(countIn("const runs = allRuns(doc);", "allRuns()")).toBe(1);
});

test("allMarkOps() call is counted -- same door, the mark-log half", () => {
  expect(countIn("const ops = allMarkOps(doc);", "allMarkOps()")).toBe(1);
});

test("a local binding merely named allRuns, uncalled, is not a call site", () => {
  expect(countIn("const allRuns = 3;", "allRuns()")).toBe(0);
});

const key = (r: { file: string; callee: string }) => `${r.file} :: ${r.callee}`;

test("no unbounded read exists in the fence that the allowlist does not already grandfather", () => {
  const allowed = new Set(ALLOWLIST.map(key));
  const unlisted = scanFence(REPO).filter((r) => !allowed.has(key(r)));
  expect(
    unlisted.map(key),
    "A NEW unbounded read entered a fenced directory. The allowlist grandfathers what already " +
      "existed; it does not accept new entries. A read on this layer must become BOUNDED -- use a " +
      "Reading method. The whole-record door in @zettel/model (`allRuns`/`allMarkOps`) is NOT an " +
      "escape hatch for this fence: those names are themselves banned here, because this layer is " +
      "keypress-reachable and the door is sanctioned only for callers that are not (find, export, " +
      "fsck, stat, audits). Moving a fenced read behind the door is correct only when the CALLER " +
      "itself is moving off this keypress-reachable layer, not as a rename in place.",
  ).toEqual([]);
});

test("the ratchet turns one way: every row's count matches, and a SMALLER count must be banked", () => {
  const measured = new Map(scanFence(REPO).map((r) => [key(r), r.count]));
  const grew: string[] = [];
  const shrank: string[] = [];
  for (const row of ALLOWLIST) {
    const now = measured.get(key(row)) ?? 0;
    if (now > row.count) grew.push(`${key(row)}: allowed ${row.count}, found ${now}`);
    if (now < row.count) {
      const action = now === 0 ? "delete the row" : `tighten the row to ${now}`;
      shrank.push(`${key(row)}: allowed ${row.count}, found ${now} -- PAID, ${action}`);
    }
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
    if (EXPIRY_ANCHORS[row.expiresWith].length === 0) {
      dead.push(
        `justification \`${row.expiresWith}\` has no anchors, so it can never expire -> reclassify ` +
          `this row's ${row.count} call sites in ${row.file} :: ${row.callee} from by-design to migrate`,
      );
      continue;
    }
    for (const anchor of EXPIRY_ANCHORS[row.expiresWith]) {
      const src = readFileSync(join(REPO, anchor.file), "utf8");
      if (!src.includes(anchor.needle)) {
        dead.push(
          `justification \`${row.expiresWith}\` no longer resolves (${anchor.file} no longer ` +
            `contains ${anchor.needle}) -> reclassify this row's ${row.count} call sites in ` +
            `${row.file} :: ${row.callee} from by-design to migrate`,
        );
      }
    }
  }
  expect(dead, "A reference that cannot be resolved is refused, never repaired.").toEqual([]);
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

// INJECTION PROOFS -- run the WHOLE gate against a certified fixture tree, not just its regexes
// in isolation. `scanFence(root)` takes its root as a parameter, which is what makes this
// possible: point it at scripts/fixtures/whole-record-injection instead of the repo, and prove
// both directions -- an offender is caught, a non-offender is not miscounted. See
// scripts/fixtures/whole-record-injection/README.md for why these files must never be "cleaned
// up", imported, run, or compiled.

test("INJECTION, red: the WHOLE gate catches a planted offender, not just the regexes", () => {
  const rows = scanFence(FIXTURE);
  const byCallee = new Map(rows.map((r) => [r.callee, r.count]));
  expect(rows.map((r) => r.file)).toContain("packages/view-dom/src/planted-offender.ts");
  expect(byCallee.get("store.runs()")).toBe(1);
  expect(byCallee.get("store.chunks()")).toBe(1);
  expect(byCallee.get("doc.markOps")).toBe(1);
  // And the gate's own refusal predicate fires: none of these are in the real allowlist.
  const allowed = new Set(ALLOWLIST.map(key));
  expect(rows.filter((r) => !allowed.has(key(r))).length).toBeGreaterThan(0);
});

test("INJECTION, green: the planted WRITE corpus contributes nothing -- false positives are a failure", () => {
  const rows = scanFence(FIXTURE);
  const fromNonOffender = rows.filter((r) => r.file.endsWith("planted-non-offender.ts"));
  expect(
    fromNonOffender,
    "counted a markOps CONSTRUCTION site as a read -- the allowlist would inflate and a moved " +
      "write site would steal migration credit",
  ).toEqual([]);
});

test("the fixture tree does not leak into the real scan -- scripts/ is not a fenced dir", () => {
  const realRows = scanFence(REPO);
  expect(realRows.map((r) => r.file)).not.toContain("packages/view-dom/src/planted-offender.ts");
  expect(realRows.some((r) => r.file.includes("whole-record-injection"))).toBe(false);
});
