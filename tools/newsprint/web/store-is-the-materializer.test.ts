// ADR 023's CENTRAL PROHIBITION, given a structural gate (final whole-branch review, I2).
//
// ADR 023 lines 18-22: "no code outside the Store may place a run. A second materializer is a
// regression, not an option." That sentence had prose and nothing else behind it. The reviewer
// re-added `editor.applyExternal(...)` to `main.ts`'s `refresh()` -- the exact line this branch
// deleted, the exact shape of the divergence the ADR exists to remove -- and all 1414 tests
// stayed green. `packages/view-dom/src/mount.sibling-order.test.ts` pins the MOUNT API's
// behaviour (deliberately unchanged, since the legacy homepage surface still folds in arrival
// order); it says nothing about which surfaces call it.
//
// This is that gate, in the shape `composing-authority.test.ts` already established here: a
// crude, fixture-checked grep over this directory's non-test sources. Two rules, both about the
// same seam:
//
//   1. NO SECOND MATERIALIZER. Nothing in tools/newsprint/web may call `applyExternal`. The
//      Store integrates; this surface is SHOWN the result (`setDoc`).
//   2. THE ID CLOCK IS NOT ALLOWED TO READ THE SCREEN. Every `observeIds` call must name the
//      doc it resolves island types against (`resolveAgainst`), because the only correct answer
//      on this surface is the Store's own doc. Defaulting to the editor's doc is finding C1: a
//      composition is open, the render is deferred, the island is absent, the change's id is
//      never observed, and nothing ever re-walks it -- a duplicate PositionId in an append-only
//      record. This rule is here rather than in editor-core because editor-core's default is
//      correct for a caller that never defers a render; what makes it wrong is THIS surface's
//      boundary rule.
//
// Deliberately textual, not an AST walk -- same ruling composing-authority.test.ts records: crude
// and sufficient. A false positive is a one-line exemption with a reason; a false negative on a
// rule with no other enforcement is how the branch got here.
import { test, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

const sources = (): { name: string; text: string }[] =>
  readdirSync(here)
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
    .map((f) => ({ name: f, text: readFileSync(join(here, f), "utf8") }));

// Comments in this directory legitimately DISCUSS `applyExternal` (it is the thing that was
// removed, and several headers explain why), so the detector must see calls, not mentions:
// a `.applyExternal(` receiver-dot call, on a line that is not a comment.
const CALL = /(?<!\/\/.*)\.applyExternal\s*\(/;
const callsApplyExternal = (source: string): boolean =>
  source.split("\n").some((line) => !line.trimStart().startsWith("//") && !line.trimStart().startsWith("*") && CALL.test(line));

// `observeIds(<anything>)` with no `resolveAgainst:` before the call's closing paren. Same
// comment-line exclusion, same reason.
const observeIdsWithoutBase = (source: string): boolean =>
  source.split("\n").some((line) => {
    const t = line.trimStart();
    if (t.startsWith("//") || t.startsWith("*")) return false;
    return /\bobserveIds\s*\(/.test(line) && !/resolveAgainst/.test(line);
  });

test("no code in tools/newsprint/web integrates transactions of its own (ADR 023: one materializer)", () => {
  const offenders = sources().filter((s) => callsApplyExternal(s.text)).map((s) => s.name);
  expect(
    offenders,
    `these files fold transactions themselves instead of being SHOWN the Store's doc via setDoc: ${offenders.join(", ")}. ` +
      `ADR 023: "no code outside the Store may place a run. A second materializer is a regression, not an option."`,
  ).toEqual([]);
});

test("every observeIds call in tools/newsprint/web names the doc it resolves island types against (C1)", () => {
  const offenders = sources().filter((s) => observeIdsWithoutBase(s.text)).map((s) => s.name);
  expect(
    offenders,
    `these files call observeIds without \`resolveAgainst: client.doc\`, so an island change's nested ids ` +
      `resolve against the editor's doc -- which this surface's boundary rule leaves stale while a render ` +
      `is owed. A miss there is permanent: ${offenders.join(", ")}`,
  ).toEqual([]);
});

// FIXTURE CHECKS. A grep gate that cannot see its own offender is a green light with no bulb in
// it. These prove both detectors match the exact shapes above against strings, not files.
test("fixture check: the detectors match the real offending shapes and not their discussion", () => {
  expect(callsApplyExternal("  for (const f of fresh) editor.applyExternal(txnOf(txnFromJson(f.json)));")).toBe(true);
  expect(callsApplyExternal("      deps.editor.applyExternal(t);")).toBe(true);
  expect(callsApplyExternal("// `editor.applyExternal` is what did this before ADR 023.")).toBe(false);
  expect(callsApplyExternal("  * folded in through `editor.applyExternal` (main.ts's SSE handler).")).toBe(false);

  expect(observeIdsWithoutBase("  editor.observeIds(arriving);")).toBe(true);
  expect(observeIdsWithoutBase("    editor.observeIds(txnOf(txnFromJson(file.json)));")).toBe(true);
  expect(observeIdsWithoutBase("  editor.observeIds(arriving, { resolveAgainst: client.doc });")).toBe(false);
  expect(observeIdsWithoutBase("// feed the SAME txn's ids to the editor's allocator via `editor.observeIds`")).toBe(false);
});
