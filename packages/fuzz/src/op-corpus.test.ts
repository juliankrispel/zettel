import { expect, test } from "vitest";
import { doc, marker, materialize, pid, text } from "@zettel/model";
import { OP_CORPUS } from "./op-corpus.js";

const fixture = () => doc(marker(pid("t", 0), "paragraph"), text(pid("t", 1), "Zettel is a rich text editing framework."));

// The corpus doubles as the regression suite: every shape that has ever cost us an incident is a
// named member, so a future regression is a named red test rather than a rediscovery.
test("this week's found shapes are named members", () => {
  const names = OP_CORPUS.map((m) => m.name);
  expect(names).toContain("typing");
  expect(names).toContain("backspace");
  expect(names).toContain("undo-revive");
  expect(names).toContain("paste");
  expect(names).toContain("multi-range");
});

test("member names are unique, so a gate failure names exactly one shape", () => {
  const names = OP_CORPUS.map((m) => m.name);
  expect(new Set(names).size).toBe(names.length);
});

// A pending member is declared but not runnable -- it names a fixture another branch owns. It must
// be visible (so it is not forgotten) and skipped (so it cannot fake a pass).
test("pending members declare who owns the fixture they are waiting on", () => {
  for (const m of OP_CORPUS) {
    if (m.pending === undefined) continue;
    expect(m.pending, `${m.name} must say what it waits on`).toMatch(/\S/);
  }
});

// `apply` must be the LAST element of `steps(d)`, always -- two independently authored claims
// about one edit is the exact pattern this corpus exists to catch (2026-08-03, Task 9 follow-up).
// `member()` in op-corpus.ts derives `apply` from `steps` mechanically, so this cannot drift by
// construction; this test exists to say so out loud and to fail loudly if that construction is
// ever undone.
test("apply is always the last step, for every non-pending member", () => {
  for (const m of OP_CORPUS) {
    if (m.pending !== undefined) continue;
    const d = fixture();
    const steps = m.steps(d);
    expect(steps.length, `${m.name}: steps() must produce at least one generation`).toBeGreaterThan(0);
    const last = steps[steps.length - 1]!;
    const final = m.apply(d);
    // Compare CONTENT, not object identity or full structural equality: `apply` re-runs
    // `raw.steps(d)` internally (op-corpus.ts's `member()`), a fresh invocation of the same pure
    // transaction pipeline. Each store carries a process-unique `lineage` Symbol minted per
    // commit (`array-store.ts`), so two independently-derived docs for the same edit are never
    // `toBe` or `toEqual` -- but they must materialize to the same text, over the same live/full
    // lengths, with the same mark log. That is what "the last step" means here.
    expect(materialize(final), `${m.name}: apply(d) text must match steps(d)'s last generation`).toBe(materialize(last));
    expect(final.store.liveLength(), `${m.name}: liveLength`).toBe(last.store.liveLength());
    expect(final.store.fullLength(), `${m.name}: fullLength`).toBe(last.store.fullLength());
    expect(final.markOps, `${m.name}: markOps`).toEqual(last.markOps);
  }
});

// The whole point of `steps` existing separately from a single `apply` transaction is that some
// members are genuinely multi-generation. Pin which ones, so a gate that depends on that count
// (the negative gate's per-generation walk, and the batch pin) has a documented reason to exist.
test("undo-revive and multi-range are two-generation members; typing/backspace/paste are one", () => {
  const stepCount = (name: string): number => {
    const member = OP_CORPUS.find((m) => m.name === name);
    if (!member) throw new Error(`no corpus member named "${name}"`);
    return member.steps(fixture()).length;
  };
  expect(stepCount("typing")).toBe(1);
  expect(stepCount("backspace")).toBe(1);
  expect(stepCount("paste")).toBe(1);
  expect(stepCount("undo-revive")).toBe(2);
  expect(stepCount("multi-range")).toBe(2);
});
