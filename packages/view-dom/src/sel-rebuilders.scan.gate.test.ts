// sel-rebuilders.scan.gate.test.ts -- the SELF-ENFORCING half of Pin 1 (review round 2,
// Important 3).
//
// WHY a source scan and not just the behavioural gate (sel-rebuilders.gate.test.ts): that file
// is hand-written `drive` closures, one per site someone already found and fixed. A
// `selBefore: { lo: r.lo, hi: r.hi }` added to a BRAND NEW command tomorrow goes green there --
// nothing drives it, so nothing notices. `sel-rebuilders.gate.test.ts`'s own banner used to claim
// "a rebuilder added without a row here does not fail", but that claim was never actually backed
// by anything -- the spec's §5 said the same thing, and both were wrong until this file existed.
// This gate greps `mount.ts` itself for the lossy SHAPE, so a new site fails the moment it is
// written, not the moment someone remembers to add a row for it.
//
// Same discipline as write-selection.gate.test.ts's ban on `addRange` inside writeSelection's
// body, widened from "one named function" to "the whole file, minus a named allowlist" -- the
// lossy shape here recurs across many different command functions (toggleList, setBlockType,
// indentItem, ...) rather than living in one seam, so a single brace-matched body is not enough
// to cover it.
//
// PROVEN RED-FIRST (see task-6-report.md's "Fix report" appendix for the verbatim run): a
// throwaway `pushUndo({ group, selBefore: { lo: probe.lo, hi: probe.hi }, selAfter })` was added
// to a scratch function inside mount.ts, this gate's first test caught it (and named the right
// line), and the throwaway was removed.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect } from "vitest";

const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "mount.ts"), "utf8");

// Same discipline as write-selection.gate.test.ts's stripComments -- this file's OWN comments
// (and mount.ts's, quoting the shape in prose) must not trip the gate they describe.
const stripComments = (src: string): string => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");

const stripped = stripComments(source);

// The brace-matched body of a `const <name> = (...) => { ... };` arrow function, found by name --
// the same primitive write-selection.gate.test.ts uses for writeSelection's own body, just
// exposed here for more than one name since the allowlist below needs it three times.
const functionBody = (name: string): string => {
  const marker = `const ${name} = (`;
  const start = stripped.indexOf(marker);
  expect(start, `${name} not found in mount.ts -- the allowlist is anchored on a name that moved`).toBeGreaterThan(-1);
  // Brace-match from the arrow's `{`, not the FIRST `{` after `start` -- these three functions'
  // own parameter lists contain object-TYPE annotations (`bi: { markerId: PositionId; ... }`),
  // each with its own `{`/`}` pair that closes before the body ever begins. Anchoring on the
  // first `{` (as write-selection.gate.test.ts's simpler version does, safely, since
  // writeSelection takes one scalar-typed parameter) would brace-match to THAT closing `}`
  // instead of the body's, truncating the "body" down to just the parameter list.
  const arrow = stripped.indexOf("=>", start);
  expect(arrow, `${name}: no => found after its parameter list`).toBeGreaterThan(-1);
  const braceStart = stripped.indexOf("{", arrow);
  let depth = 0;
  for (let i = braceStart; i < stripped.length; i++) {
    if (stripped[i] === "{") depth++;
    else if (stripped[i] === "}" && --depth === 0) return stripped.slice(start, i + 1);
  }
  throw new Error(`unbalanced braces in ${name}`);
};

// The lossy shape: an INLINE object literal built from loose `lo`/`hi` (or `r.lo`/`r.hi`, or
// `intent.lo`/`intent.hi`, etc.) rather than a `Sel` passed or spread through. Deliberately does
// NOT match `selBefore: before` / `selBefore: r` / `selBefore: range` / `selBefore: selBefore`
// (bare identifiers -- the preserving form) or `selBefore: { ...before, ... }` (a spread --
// also preserving, and not a shape that exists in this file today, but excluded on purpose:
// `\{\s*lo\s*:` requires `lo` to be the FIRST thing after the brace, which a `...spread` would
// not be).
const LOSSY_SHAPE = /selBefore:\s*\{\s*lo\s*:/g;

// The three sites where `selBefore: { lo: ... }` is CORRECT, not lossy: each one's `r` parameter
// is `r.lo === r.hi` BY CONSTRUCTION at every call site -- onKeyDown's Backspace branch (guards
// `r.lo !== r.hi -> return` before reaching mergeWithChildren/mergeIntoPrevious) and its Delete
// branch (same guard, before mergeForward) -- so there is no direction to drop: a collapsed span
// has none. One line of reason per entry, per the controller's ruling.
const ALLOWLIST: readonly { name: string; reason: string }[] = [
  { name: "mergeIntoPrevious", reason: "onKeyDown's Backspace branch guards `r.lo !== r.hi -> return` before calling this" },
  { name: "mergeWithChildren", reason: "same Backspace guard as mergeIntoPrevious -- both are reached from the same collapsed-only branch" },
  { name: "mergeForward", reason: "onKeyDown's Delete branch guards `r.lo !== r.hi -> return` before calling this" },
];

const allowedRanges = (): readonly { name: string; start: number; end: number }[] =>
  ALLOWLIST.map(({ name }) => {
    const body = functionBody(name);
    const start = stripped.indexOf(body);
    return { name, start, end: start + body.length };
  });

test("mount.ts has no selBefore: { lo: ... } outside the named collapsed-only allowlist", () => {
  const ranges = allowedRanges();
  const offenders: string[] = [];
  for (const m of stripped.matchAll(LOSSY_SHAPE)) {
    const idx = m.index!;
    const inAllowlist = ranges.some((r) => idx >= r.start && idx < r.end);
    if (!inAllowlist) {
      const line = stripped.slice(0, idx).split("\n").length;
      offenders.push(`line ~${line}: ${m[0]}...`);
    }
  }
  expect(
    offenders,
    "selBefore rebuilt from loose lo/hi outside the allowlist -- fix it (pass/spread the Sel " +
      "through instead), or, if it is provably collapsed-only, add it to ALLOWLIST above with a " +
      "one-line reason:\n" + offenders.join("\n"),
  ).toEqual([]);
});

// Sanity, not a duplicate of the scan above: proves the allowlist is naming real sites that
// actually use the shape being allowed, not three names that happen not to collide with
// anything -- an allowlist entry for a site that no longer exists (or never used the shape)
// would silently widen coverage instead of narrowing it.
test("the allowlist's three sites are genuinely present and use the shape they are excused for", () => {
  for (const { name } of ALLOWLIST) {
    expect(functionBody(name), `${name}'s body should still contain the allowed shape`).toMatch(LOSSY_SHAPE);
  }
});
