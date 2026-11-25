import { expect, test } from "vitest";
import { pid } from "./ids.js";
import { text, doc } from "./fixtures.js";
import { anchorAt } from "./anchor.js";
import { attributesAt, retiredSet, isLiveClaim, retireMark, type MarkOp } from "./marks.js";
import { createAllocator, serializePositionId } from "./ids.js";
import { apply, invert, tx } from "./transaction.js";
import { markAuthorOf } from "./attribution.js";

// ADR 019 — retirement by name. A `remove` that names the op id it retires wins regardless of
// the agent-name ordering pidCompare imposes. These pins are written against the live record's
// real inversion: `import/html` minted every legacy gloss, and any `cc/...` migration agent
// sorts BELOW it ('c' < 'i'), so a fixture where the retirer outranked the author would pass
// for the wrong reason and prove nothing.

const IMPORT = "import/html";
const MIGRATE = "cc/gloss-migrate";

const base = doc(text(pid(IMPORT, 1), "abc")); // offsets 0..2; "b" = [1,2)
const start = anchorAt(base, 1, "before");
const end = anchorAt(base, 2, "after");

const at = (ops: MarkOp[]) => attributesAt({ ...base, markOps: ops }, 1);

const original: MarkOp = { id: pid(IMPORT, 50), type: "gloss", action: "add", start, end, value: "a slip" };
const retire: MarkOp = { id: pid(MIGRATE, 0), type: "gloss", action: "remove", start, end, target: original.id };
const replacement: MarkOp = { id: pid(MIGRATE, 1), type: "gloss", action: "add", start, end, value: "handle:1" };

test("fixture: pidCompare really does rank the retirer BELOW the author", () => {
  // Prove the fixture before the property — if this inverts, every assertion below is vacuous.
  expect(MIGRATE < IMPORT).toBe(true);
  expect(at([original])["gloss"]).toBe("a slip"); // and the original alone really does resolve
});

test("an add retired by name is not live, whatever its author's rank", () => {
  expect(at([original, retire, replacement])["gloss"]).toBe("handle:1");
});

test("retirement is order-free: every permutation of the same ops resolves identically", () => {
  const perms: MarkOp[][] = [
    [original, retire, replacement], [original, replacement, retire],
    [retire, original, replacement], [retire, replacement, original],
    [replacement, original, retire], [replacement, retire, original],
  ];
  for (const ops of perms) {
    const order = ops.map((o) => `${o.id.agent}:${o.id.counter}`).join(",");
    expect(at(ops)["gloss"], `delivery order ${order} must not change the reading`).toBe("handle:1");
  }
});

test("a legacy key-form remove keeps its old semantics (suppresses the key)", () => {
  const add: MarkOp = { id: pid("aaa", 1), type: "bold", action: "add", start, end, value: true };
  const keyRemove: MarkOp = { id: pid("zzz", 1), type: "bold", action: "remove", start, end }; // no target
  expect(at([add, keyRemove])["bold"]).toBeUndefined();
});

test("a retired add stops SUPPRESSING — an older live add of the same type wins instead", () => {
  // The behavioural difference between retire-by-name and key-form removal, stated as a test:
  // key-form would blank the span; retirement only unseats the op it names.
  const older: MarkOp = { id: pid("aaa", 1), type: "gloss", action: "add", start, end, value: "older" };
  const newer: MarkOp = { id: pid("zzz", 1), type: "gloss", action: "add", start, end, value: "newer" };
  const retireNewer: MarkOp = { id: pid("bbb", 1), type: "gloss", action: "remove", start, end, target: newer.id };
  expect(at([older, newer])["gloss"]).toBe("newer");
  expect(at([older, newer, retireNewer])["gloss"]).toBe("older");
});

test("an id-form remove never competes as a claim of its own", () => {
  const add: MarkOp = { id: pid("aaa", 1), type: "bold", action: "add", start, end, value: true };
  // Targets an op that is not in this doc at all: it must retire nothing AND claim nothing.
  // Under key-form semantics this `zzz` remove would outrank `aaa` and blank the span.
  const stray: MarkOp = { id: pid("zzz", 9), type: "bold", action: "remove", start, end, target: pid("nobody", 7) };
  expect(at([add, stray])["bold"]).toBe(true);
});

test("retireMark builds an id-form remove over the target's exact anchors", () => {
  const change = retireMark(original, pid(MIGRATE, 0));
  expect(change.markOp.action).toBe("remove");
  expect(change.markOp.target).toEqual(original.id);
  expect(change.markOp.type).toBe(original.type);
  expect(change.markOp.start).toEqual(original.start);
  expect(change.markOp.end).toEqual(original.end);
  expect(at([original, change.markOp])["gloss"]).toBeUndefined();
});

test("retiredSet / isLiveClaim expose the rule directly", () => {
  const add: MarkOp = { id: pid("aaa", 1), type: "bold", action: "add", start, end, value: true };
  const byName: MarkOp = { id: pid("bbb", 1), type: "bold", action: "remove", start, end, target: add.id };
  const keyRemove: MarkOp = { id: pid("ccc", 1), type: "bold", action: "remove", start, end };
  const retired = retiredSet([add, byName, keyRemove]);
  expect(retired.size).toBe(1);
  expect(isLiveClaim(add, retired), "retired by name").toBe(false);
  expect(isLiveClaim(byName, retired), "an id-form remove is not a claim").toBe(false);
  expect(isLiveClaim(keyRemove, retired), "a key-form remove still competes").toBe(true);
});

// ---- ADR 019 §5: undo ------------------------------------------------------------------
//
// "Undoing a `remove` appends a fresh re-`add` (new id, same content) — a second life, not a
// resurrection." Nothing in mark-invert.ts was changed for this: invert() works by BASE-DIFF
// over attributesAt, so a retired value simply reads as "gone" and the inverse restores it as
// an ordinary add with a fresh id. This pins that the prediction holds — and, more importantly,
// that the retired id STAYS retired (the set is grow-only; the old op does not come back).

test("undoing a retirement re-adds with a NEW id, and the retired id stays retired", () => {
  const withMark = { ...base, markOps: [original] };
  expect(attributesAt(withMark, 1)["gloss"], "fixture: the mark is live before retirement").toBe("a slip");

  const alloc = createAllocator("cc/undoer", 5000);
  const retirement = tx({ origin: "retract", agent: "cc/undoer" }, retireMark(original, alloc.alloc(1)[0]!));
  const afterRetire = apply(withMark, retirement);
  expect(attributesAt(afterRetire, 1)["gloss"]).toBeUndefined();

  const inverted = invert(retirement, withMark, alloc);
  // `if`, not `expect`, so the union actually narrows for tsc — an id-form remove must be
  // invertible, not a barrier, and that is itself part of what this pin claims.
  if (inverted.barrier) throw new Error("a retirement must be invertible, not an undo barrier");
  const undone = apply(afterRetire, inverted.tx);

  // The value is restored...
  expect(attributesAt(undone, 1)["gloss"]).toBe("a slip");
  // ...by a NEW op, not by the original coming back to life.
  const restorer = undone.markOps.find((op) =>
    op.action === "add" && op.type === "gloss" && op.value === "a slip"
    && !(op.id.agent === original.id.agent && op.id.counter === original.id.counter));
  expect(restorer, "a fresh add carries the restored value").toBeTruthy();
  // ...and the retired set never shrinks: the original id is retired forever.
  expect(retiredSet(undone.markOps).has(serializePositionId(original.id))).toBe(true);
  expect(isLiveClaim(original, retiredSet(undone.markOps))).toBe(false);
});

// ---- the fifth reader ---------------------------------------------------------------------
//
// Found by the ADR's own "did any reader get missed?" sweep, not by a failing test.
// `markAuthorOf` (attribution.ts) documents itself as "The IDENTICAL LWW fold as attributesAt"
// — and identical it was, including in not knowing about retirement. It answers "who bolded
// this?", so a retired mark's author would keep being credited for a claim that is no longer
// live. ADR 019's compatibility clause names four readers; this is the fifth.

test("markAuthorOf does not credit the author of a retired mark", () => {
  const withMark = { ...base, markOps: [original] };
  expect(markAuthorOf(withMark, 1, "gloss"), "fixture: the author is credited while live").toBe(IMPORT);

  const retiredDoc = { ...base, markOps: [original, retire] };
  expect(markAuthorOf(retiredDoc, 1, "gloss")).toBeUndefined();
});

test("markAuthorOf credits the live replacement's author, not the retired original's", () => {
  const d = { ...base, markOps: [original, retire, replacement] };
  expect(markAuthorOf(d, 1, "gloss")).toBe(MIGRATE);
});
