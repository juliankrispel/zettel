import { expect, test } from "vitest";
import { doc, marker, materialize, pid, text } from "@zettel/model";
import { OP_CORPUS, type RawMember } from "./op-corpus.js";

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
    expect([...final.marks.ops()], `${m.name}: marks`).toEqual([...last.marks.ops()]);
  }
});

// The whole point of `steps` existing separately from a single `apply` transaction is that some
// members are genuinely multi-generation. Pin which ones, so a gate that depends on that count
// (the negative gate's per-generation walk, and the batch pin) has a documented reason to exist.
test("undo-revive, multi-range, and contiguous-double-insert are two-generation members; typing/backspace/paste are one", () => {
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
  expect(stepCount("contiguous-double-insert")).toBe(2);
  expect(stepCount("two-seat-duel")).toBe(6);
  expect(stepCount("retire-promotes-runner-up")).toBe(3);
});

// THE ATTRIBUTION PIN for `two-seat-duel`, and it guards a failure mode the other members do not
// have. Its transactions come from `concurrency-fixture.ts`, which builds each seat's
// edit against that seat's own view of a BASE doc. The member threads the gate's own `d` through
// as that base (`twoSeatInterleaving({ ..., base: d })`) precisely so every `after` anchor resolves
// in the doc the gate primed on.
//
// If that threading is ever undone -- the `base` option dropped, a refactor defaulting it back to
// `fixtureBase()` -- the anchors become unresolvable in the gate's doc, and `spliceRuns`
// (`packages/model/src/ops.ts`) DROPS insert content on an unresolvable `after` rather than
// throwing. The member then applies NOTHING: measured, generation 1 comes back byte-identical to
// the input and no seat content lands anywhere in the final doc.
//
// WHAT THIS PIN IS ACTUALLY FOR, corrected against the measurement rather than argued (2026-08-04),
// and corrected a SECOND time by review. The first version claimed such a member would "sail
// through all three layers' negative gates" -- a false green. **That was wrong, and the probe that
// was supposed to confirm it refuted it.** Undoing the threading turns 5 sibling tests RED, not
// green -- `sumtree-fallback`'s negative gate, a host thread-cache's, and `projector-fallback`'s
// leaf-split pin -- because `apply` still mints a new store lineage each generation, so a doc that
// is byte-identical is still a NEW doc whose zero delta matches no whitelisted arithmetic shape.
//
// The second correction is narrower and worth making exactly: those siblings DO name the member
// (`corpus shape "two-seat-duel" reached the sumtree fallback...`), so a triager is not sent to the
// wrong file. What they do not name is the CAUSE. Their reasons are layer reasons -- `unlisted-shape`,
// a decline tag -- which describe what the layer saw, not that the member stopped applying at all;
// and read together they suggest a shape the corpus deliberately exercises rather than a member
// that has become inert. This branch has already paid for that exact ambiguity once: Task 9 spent
// a whole experiment establishing that `undo-revive`'s red was a gate artifact and not a
// thread-reader gap. This pin puts the cause in the failure message, beside the reasons, so the
// second occurrence costs a read instead of an investigation.
//
// So this asserts the member does work: every generation differs from the one before it, and the
// text really grows by one atom per generation.
test("two-seat-duel actually mutates the doc -- its arrivals must anchor in the gate's own base", () => {
  const member = OP_CORPUS.find((m) => m.name === "two-seat-duel");
  if (!member) throw new Error('no corpus member named "two-seat-duel"');
  const d = fixture();
  const generations = member.steps(d);
  let previous = d;
  for (const [i, generation] of generations.entries()) {
    expect(
      materialize(generation),
      `generation ${i + 1} is byte-identical to the one before it -- the arrivals are not landing, which means their anchors did not resolve and ops.ts silently dropped the content`,
    ).not.toBe(materialize(previous));
    expect(
      generation.store.liveLength() - previous.store.liveLength(),
      `generation ${i + 1}: each arrival is one single-character insert`,
    ).toBe(1);
    previous = generation;
  }
  expect(
    materialize(generations[generations.length - 1]!).length - materialize(d).length,
    "six arrivals must add six characters in total",
  ).toBe(6);
});

// Both seats are represented. A permutation bug (or a `steps` count too low to reach the second
// seat) would leave this a one-seat member wearing a two-seat name -- the "advertises a guarantee
// it structurally cannot deliver" class, applied to a fixture rather than to an assertion.
test("two-seat-duel really involves TWO seats, not one seat twice", () => {
  const member = OP_CORPUS.find((m) => m.name === "two-seat-duel");
  if (!member) throw new Error('no corpus member named "two-seat-duel"');
  const final = member.apply(fixture());
  const peers = new Set<string>();
  for (const run of final.store.runs()) {
    if (run.kind === "text") peers.add(run.startId.peer);
  }
  expect([...peers].filter((a) => a.startsWith("seat-")).sort(), "both seats must have landed content").toEqual(["seat-a", "seat-b"]);
});

// Finding 1 (Task 9 review round 1): a batch pin can only discriminate the guard it claims to
// pin if the member driving it has a NET delta that lands on a whitelisted arithmetic shape.
// `undo-revive` (net live 0, full 0) and `multi-range` (net live -1, full +2) do not -- their
// fallback would keep firing even if the lineage guard were relaxed, because the arithmetic
// itself never matches. Pin that fact here, on the corpus's own numbers, not on prose: it is
// what makes `contiguous-double-insert` the only member fit to drive the batch pin.
test("only contiguous-double-insert's NET delta lands on a whitelisted arithmetic shape", () => {
  const netDelta = (name: string): { live: number; full: number } => {
    const member = OP_CORPUS.find((m) => m.name === name);
    if (!member) throw new Error(`no corpus member named "${name}"`);
    const d = fixture();
    const final = member.apply(d);
    return { live: final.store.liveLength() - d.store.liveLength(), full: final.store.fullLength() - d.store.fullLength() };
  };
  // Neither whitelisted-insertion (`live > 0 && live === full`) nor whitelisted-deletion
  // (`live < 0 && full === 0`) nor whitelisted-revive (`live > 0 && full === 0`).
  const isWhitelistedShape = ({ live, full }: { live: number; full: number }): boolean =>
    (live > 0 && live === full) || (live < 0 && full === 0) || (live > 0 && full === 0);

  expect(isWhitelistedShape(netDelta("undo-revive")), "undo-revive's net delta must stay non-discriminating, or the corpus comment is stale").toBe(false);
  expect(isWhitelistedShape(netDelta("multi-range")), "multi-range's net delta must stay non-discriminating, or the corpus comment is stale").toBe(false);
  expect(isWhitelistedShape(netDelta("contiguous-double-insert")), "contiguous-double-insert must land on the insertion shape, or it cannot drive the batch pin").toBe(true);
});

// Finding 3 (Task 9 review round 1): `RawMember` must have no `apply` field, so a hand-rolled
// member cannot declare its own `apply` beside `steps` -- the exact "two claims about one edit"
// pattern this corpus exists to prevent. This is a COMPILE-TIME guarantee: `tsc -b` (this repo's
// `pnpm -w typecheck`) fails on this line with "Unused '@ts-expect-error' directive" if
// `RawMember` ever grows an `apply` field and the excess-property check stops firing. `vitest`'s
// own transform strips types without checking them, so this guarantee is enforced by typecheck,
// not by this test running -- the test exists to make that guarantee legible and named, not to
// be the thing that catches a violation at runtime.
test("Finding 3: a hand-rolled apply cannot be added beside steps (enforced by tsc -b, not this test's runtime)", () => {
  // @ts-expect-error RawMember has no `apply` field -- see the comment above.
  const hostile: RawMember = { name: "hostile", steps: (d) => [d], txns: () => [], apply: (d) => d };
  void hostile;
});

// `txns` was added for the Reading index's differential gate, which folds transactions rather than
// diffing documents. It is AUTHORED (unlike `apply`, which is derived): a transaction cannot be
// recovered from the documents it produced, so the corpus has to be told. Every member is written
// as a single builder returning both, but the TYPE would accept a member that wrote them
// separately -- so the drift this file exists to prevent is asserted here rather than assumed.
test("every member's txns() agrees with its steps() one-for-one", () => {
  for (const m of OP_CORPUS) {
    if (m.pending !== undefined) continue;
    const d = fixture();
    expect(m.txns(d).length, `${m.name}: one transaction per generation`).toBe(m.steps(d).length);
  }
});

// The member added by the Reading API slice, pinned by name like every other shape that earned its
// place -- and pinned as MARK-ONLY, which is the property that makes it the corpus's first
// generation that moves the mark log without moving the store.
test("retire-promotes-runner-up is a three-generation, mark-only member", () => {
  const member = OP_CORPUS.find((m) => m.name === "retire-promotes-runner-up");
  if (!member) throw new Error('no corpus member named "retire-promotes-runner-up"');
  const d = fixture();
  const txns = member.txns(d);
  expect(txns.length, "claim A, claim B, retire B").toBe(3);
  for (const [i, t] of txns.entries())
    for (const op of t.ops)
      expect(op.op, `generation ${i + 1} must carry mark ops only`).toBe("mark");
  const final = member.apply(d);
  expect(final.store.liveLength(), "a mark-only member moves no positions").toBe(d.store.liveLength());
  expect(final.store.fullLength()).toBe(d.store.fullLength());
  expect(final.store.lineage, "and it reuses the store object, which is what makes it mark-only")
    .toBe(d.store.lineage);
});
