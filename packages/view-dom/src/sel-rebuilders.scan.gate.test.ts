// sel-rebuilders.scan.gate.test.ts -- a STATIC SHAPE FENCE for Pin 1's rebuild sites, NOT proof
// that direction is preserved. Read that sentence twice before trusting this file for more than
// it does; it is worded this bluntly because two earlier wordings ("self-enforcing", "no longer
// aspirational") over-claimed and had to be walked back, and the owner's ruling on the third
// attempt is that this must stop.
//
// WHAT THIS FILE ACTUALLY IS: a scan that flags the common, careless way to lose `backward` --
// rebuilding `selBefore`/`selAfter` as a bare `{ lo, hi }` with no spread and no `backward` in
// sight anywhere. It cannot see through a spread to ask whether the SPREAD SOURCE itself ever
// carried direction, and it cannot see through the identifier `backward` to ask whether the
// value attached to it is `true`. Both are proven false-greens (owner amendment, review round 3),
// not hypothetical:
//   - `{ ...someSel, lo, hi }` passes this gate even when `someSel` is a fresh, directionless
//     `Sel` that never touched a live selection -- the gate sees `...` and stops looking.
//   - `{ lo, hi, backward: false }` passes this gate -- `exactOptionalPropertyTypes` bans
//     `backward: undefined`, not `backward: false`, so this is constructible today, and the
//     gate's regex matches the IDENTIFIER `backward`, not its value.
// Both were injected into `mount.ts`, this gate stayed green for both, and that is the correct,
// documented, honest limit of a text scan -- see task-6-report.md's fix report for the verbatim
// runs, both here and for the two round-2 blocklist misses this version was built to fix.
//
// WHAT ACTUALLY PROVES DIRECTION SURVIVES: the runtime cross-product fixtures in
// `sel-rebuilders.gate.test.ts`. Those mount a real editor, set a real backward `Selection` via
// `setBaseAndExtent`, drive a real gesture (`toggleList()`, `insertText()`, a real `beforeinput`
// event, ...), and assert on `anchorOffset` vs `focusOffset` -- the one signal that cannot be
// spoofed by a shape that merely LOOKS preserving. This file is defense-in-depth alongside that
// proof, not a substitute for it: it catches a mistake the moment it's typed, at the cost of
// being blind to a mistake that is merely disguised. Both properties are worth having; neither
// one is the other.
//
// REVIEW ROUND 3 HISTORY, because the reasoning is the point, not just the current code:
//
// Round 2 built a BLOCKLIST: ban the literal text `selBefore: { lo:` anywhere in `mount.ts`
// outside a named allowlist. Proven wrong by injection, not by reading: `const __probe = (lo,
// hi, group, selAfter) => ({ group, selBefore: { lo, hi }, selAfter });` and `const selBefore:
// Sel = { lo, hi };` BOTH left the scan green, because neither contains the literal substring
// `lo:` immediately after the brace (shorthand `{ lo, hi }` has no colon at all; the second
// example's `{` isn't even reachable by a regex anchored on `selBefore: {` when a type
// annotation sits in between). Enumerating lossy SHAPES is unbounded -- every new way to write
// an object literal is a new way to slip past a blocklist built from the shapes seen so far.
//
// Round 3 inverts it: enumerate the PRESERVING shape instead, which is bounded and small. Every
// object literal actually assigned to `selBefore` or `selAfter` in this file, at every call site
// this task's audit found, does exactly one of two things: it SPREADS a source `Sel` (`{ ...r,
// lo: ..., hi: ... }`) or it EXPLICITLY NAMES `backward` (`{ lo, hi, backward: true }`, generally
// paired with a sibling branch of the same conditional that doesn't). This closes the two
// round-2 misses (a shape-presence check, unlike a shape-absence blocklist, does not care
// whether the marker sits right after the brace, or after a type annotation, or anywhere else)
// while opening the two false-greens named above -- a strictly different, narrower set of blind
// spots, not a strictly smaller one, which is why this banner does not call the trade a win.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect } from "vitest";

const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "mount.ts"), "utf8");

// Same discipline as write-selection.gate.test.ts's stripComments -- this file's OWN comments
// (and mount.ts's, quoting shapes in prose) must not trip the gate they describe.
//
// KNOWN LIMITATION (stated, not fixed -- final review, Minor 5): this is a regex, not a lexer.
// It does not understand string literals, so a `//` or `/* */` sequence INSIDE a string would be
// treated as the start of a comment and everything after it on that line dropped. Verified
// non-exploitable against the current tree -- `mount.ts` contains no `//` inside any string
// literal -- and the failure direction is toward stripping too much (a false PASS), so if that
// ever changes, this gate weakens quietly. A real tokenizer is the fix if it ever matters; the
// cheap check is to grep `mount.ts` for `//` inside quotes before trusting a green run here.
const stripComments = (src: string): string => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");

const stripped = stripComments(source);

// Finds every place `selBefore` or `selAfter` is ASSIGNED a value -- as an object property
// (`selBefore: <expr>`), a typed const (`const selBefore: Sel = <expr>`), an untyped const
// (`const selAfter = <expr>`), or a plain reassignment (`selAfter = <expr>`) -- and returns the
// index just past the assignment operator, where `<expr>` begins. Deliberately does NOT require
// `<expr>` to start with `{` immediately: `plan.selAfter ?? { lo: ..., hi: ... }` is a real shape
// in this file, and the object literal worth checking sits behind the `??`, not at the front.
//
// The three alternatives are tried in this order so the more specific one wins: `NAME: Sel =`
// (typed declaration) must be checked before the bare `NAME:` (property) pattern, or the
// property pattern would consume just the `: Sel` and hand back a bogus "value" of ` Sel = ...`.
// The one assumption baked in: a type annotation on `selBefore`/`selAfter`, when present, is
// always literally `Sel` -- true everywhere in this file today (grep `selBefore\|selAfter` finds
// no other annotation), and if that ever changes, this regex needs the new type name added, not
// a redesign.
const assignmentStarts = (name: string): number[] => {
  const re = new RegExp(`\\b${name}\\s*:\\s*Sel\\s*=\\s*|\\b${name}\\s*=\\s*|\\b${name}\\s*:\\s*`, "g");
  return [...stripped.matchAll(re)].map((m) => m.index! + m[0].length);
};

// From `start` (just past an assignment operator), captures the right-hand-side expression up to
// its own boundary: a `,`, `;`, or unmatched closer at bracket depth 0 relative to `start`. Depth
// tracks `(`/`[`/`{` uniformly so a call, an array, or a nested object all extend the capture
// correctly instead of ending it early. This is what lets `plan.selAfter ?? { lo: a, hi: b }` be
// captured whole (the `??` and the call before it are just more RHS text) and what lets
// `pushUndo({ group, selBefore: X, selAfter: Y })` correctly end X's capture at the `,` before
// `selAfter`, not run on into Y.
const captureRhs = (text: string, start: number): string => {
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") {
      if (depth === 0) return text.slice(start, i);
      depth--;
    } else if ((c === "," || c === ";") && depth === 0) return text.slice(start, i);
  }
  throw new Error(`captureRhs ran off the end of the file from index ${start}`);
};

// Every balanced `{ ... }` object-literal substring inside `rhs`, at whatever depth. A ternary
// (`cond ? { ... } : { ... }`) yields two; a bare `{ ... }` yields one; an identifier or a
// property-access chain with no braces at all (`range`, `r`, `entry.selBefore`) yields none --
// there is nothing to check for a pure passthrough, which is why zero results means "safe", not
// "no coverage".
const objectLiterals = (rhs: string): string[] => {
  const out: string[] = [];
  for (let i = 0; i < rhs.length; i++) {
    if (rhs[i] !== "{") continue;
    let depth = 0;
    for (let j = i; j < rhs.length; j++) {
      if (rhs[j] === "{") depth++;
      else if (rhs[j] === "}" && --depth === 0) { out.push(rhs.slice(i, j + 1)); i = j; break; }
    }
  }
  return out;
};

// The preserving shape: a spread (carries whatever fields -- including `backward` -- the
// spread-from value has) or the literal identifier `backward` (a direct, explicit carry, always
// paired in this file with a sibling ternary arm that omits it for the correct-by-definition
// forward case -- see doMark/resolveRange/onInput's `cond ? { ..., backward: true } : { ... }`
// idiom). A ternary's two arms are two SEPARATE object literals inside one RHS capture, and the
// rule below requires only ONE of them to carry the marker -- which is exactly what that idiom
// is: one arm IS the "direction present" case, the other IS the "no direction" case, and asking
// BOTH to carry a spread/backward would indict the correct, intentional half.
const PRESERVING = /\.\.\.|\bbackward\b/;

// The five sites where an object literal legitimately carries neither marker: each one is
// PROVABLY a collapsed caret (both `lo` and `hi` trace to the same source value), which has no
// direction to lose by definition -- not "no direction preserved", but "no direction exists".
// One line of reason per entry, per the controller's ruling. Snippets (not line numbers, which
// drift) are what the allowlist matches on; re-verify with the sanity test below after this file
// changes. (Fix round 4: was four at the ruling's own time -- commitOps's DERIVED selBefore,
// fix round 1's Important 2, is the fifth. A gate whose header miscounts its own contents is
// the exact same defect class this branch keeps finding elsewhere -- see
// docs/superpowers/audits/2026-08-06-review-instruments.md's eighth entry -- just inside the
// instrument this time.)
const ALLOWLIST: readonly { name: "selBefore" | "selAfter"; snippet: string; reason: string }[] = [
  {
    name: "selBefore",
    snippet: "{ lo: r.lo, hi: r.hi }",
    reason: "mergeIntoPrevious/mergeWithChildren/mergeForward (3 call sites): r.lo === r.hi by construction -- onKeyDown's Backspace/Delete branches guard `r.lo !== r.hi -> return` before ever calling these",
  },
  {
    name: "selAfter",
    snippet: "{ lo: plan.caretAfter, hi: plan.caretAfter }",
    reason: "doMark (`plan.selAfter ?? { lo: plan.caretAfter, hi: plan.caretAfter }`): a caret, both ends the SAME plan.caretAfter value. (commitInsertAt used to have this shape too, pre-fix-round-1 -- it now routes through commitOps, which has its own entries below.)",
  },
  {
    name: "selAfter",
    snippet: "{ lo: clamped, hi: clamped }",
    reason: "onInput's own tail, AND (fix round 1) commitOps's tail -- commitInsertAt now routes through it too: both are a caret, both ends the SAME clamped value",
  },
  {
    name: "selAfter",
    snippet: "{ lo: caret, hi: caret }",
    reason: "commitAtomicDelete: a caret, both ends the SAME caret value",
  },
  {
    name: "selBefore",
    snippet: "{ lo: derived, hi: derived }",
    reason: "commitOps's DERIVED selBefore (fix round 1, Important 2): a caret, both ends the SAME derived value (caretAfter walked back by the commit's own net position delta, then clamped) -- only computed when the caller passed no explicit selBefore, see commitOps's own comment for the full derivation and why resolveRange() is unsafe here",
  },
];

const isAllowlisted = (literal: string): boolean =>
  ALLOWLIST.some(({ snippet }) => literal.replace(/\s+/g, " ").trim() === snippet);

const scan = (name: "selBefore" | "selAfter"): { rhs: string; literals: string[] }[] => {
  const offenders: { rhs: string; literals: string[] }[] = [];
  for (const start of assignmentStarts(name)) {
    const rhs = captureRhs(stripped, start);
    const literals = objectLiterals(rhs);
    if (literals.length === 0) continue; // pure passthrough (identifier / property access) -- nothing to check
    const unexcused = literals.filter((lit) => !PRESERVING.test(lit) && !isAllowlisted(lit));
    // The RULE: at least ONE literal in the RHS must carry a marker. A ternary's two arms are
    // both literals in the SAME rhs capture, and only one needs it (see PRESERVING's comment).
    // So this only offends when EVERY literal in the RHS is both unmarked AND unexcused.
    if (unexcused.length === literals.length) offenders.push({ rhs, literals });
  }
  return offenders;
};

test("mount.ts: every object literal assigned to selBefore carries backward or a spread (or is named-collapsed-safe)", () => {
  const offenders = scan("selBefore");
  expect(
    offenders.map((o) => o.rhs),
    "selBefore rebuilt without a spread or `backward`, and not in the allowlist -- fix it, or if " +
      "it is provably collapsed (both ends the same value), add it to ALLOWLIST with a one-line reason",
  ).toEqual([]);
});

test("mount.ts: every object literal assigned to selAfter carries backward or a spread (or is named-collapsed-safe)", () => {
  const offenders = scan("selAfter");
  expect(
    offenders.map((o) => o.rhs),
    "selAfter rebuilt without a spread or `backward`, and not in the allowlist -- fix it, or if " +
      "it is provably collapsed (both ends the same value), add it to ALLOWLIST with a one-line reason",
  ).toEqual([]);
});

// Sanity, not a duplicate of the scans above: proves the allowlist is naming shapes that
// actually still appear in mount.ts, not four entries that happen not to collide with
// anything -- a stale entry would silently widen coverage instead of narrowing it.
test("the allowlist's four snippets are genuinely present in mount.ts", () => {
  for (const { snippet } of ALLOWLIST) {
    expect(stripped.replace(/\s+/g, " "), `allowlisted snippet not found: ${snippet}`).toContain(snippet);
  }
});
