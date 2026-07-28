import { expect, test } from "vitest";
import { pid } from "./ids.js";
import { text, doc } from "./fixtures.js";
import { anchorAt } from "./anchor.js";
import { attributesAt, retiredSet, isLiveClaim, retireMark, type MarkOp } from "./marks.js";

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
