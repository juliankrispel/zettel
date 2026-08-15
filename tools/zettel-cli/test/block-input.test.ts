import { test } from "node:test";
import assert from "node:assert/strict";
import { parseBlocks, validateBlocks, LEGAL_KINDS, WRITABLE_KINDS, RESERVED_KINDS } from "../src/block-input.ts";

const live = (h: string) => (h === "1204.anVsaWFu" ? "list" : null);   // RULING B: returns a TYPE
const ok = (blocks: unknown) => validateBlocks(blocks as never, live, null);

test("a parent label defined earlier resolves", () => {
  // FIX ROUND 1: this fixture used to put a parentless "list-item" at root, which the
  // Critical fix now correctly refuses (root cannot contain list-item) -- it was passing
  // only because the null-parent-skips-containment bug swallowed the violation before this
  // test's actual property (label resolution) was ever exercised. "list" containing
  // "list-item" exercises the same label-resolution path without relying on the bug.
  ok(parseBlocks('[{"id":"a","kind":"list","text":""},{"kind":"list-item","text":"y","parent":"a"}]'));
});

test("a forward parent reference refuses, naming the label", () => {
  assert.throws(
    () => ok(parseBlocks('[{"text":"y","parent":"a"},{"id":"a","kind":"list-item","text":"x"}]')),
    /block 1 names parent 'a', which is not defined above it/,
  );
});

test("a refusal names a labelled block by label, not by index", () => {
  assert.throws(
    () => ok(parseBlocks('[{"id":"detail","kind":"nonsense","text":"x"}]')),
    /block 'detail' has unsupported kind 'nonsense'/,
  );
});

test("a containment violation speaks canContain's terms", () => {
  assert.throws(
    () => ok(parseBlocks('[{"id":"l","kind":"list","text":""},{"kind":"heading-2","text":"x","parent":"l"}]')),
    /list cannot contain heading-2/,
  );
});

test("a label shaped like a handle refuses", () => {
  assert.throws(
    () => ok(parseBlocks('[{"id":"9.anVsaWFu","kind":"paragraph","text":"x"}]')),
    /block 1 has label '9.anVsaWFu', which is shaped like a block handle/,
  );
});

test("a duplicate label refuses", () => {
  assert.throws(
    () => ok(parseBlocks('[{"id":"a","text":"x"},{"id":"a","text":"y"}]')),
    /block 2 reuses label 'a'/,
  );
});

test("a parent handle that is not live refuses", () => {
  assert.throws(
    () => ok(parseBlocks('[{"text":"x","parent":"9999.anVsaWFu"}]')),
    /block 1 names parent '9999.anVsaWFu', which is not a live block/,
  );
});

test("checked on a non-list-item, and lang on a non-code, each refuse", () => {
  assert.throws(() => ok(parseBlocks('[{"text":"x","checked":true}]')), /block 1 has 'checked'/);
  assert.throws(() => ok(parseBlocks('[{"text":"x","lang":"ts"}]')), /block 1 has 'lang'/);
});

test("an out-of-range span and an unknown mark each refuse", () => {
  assert.throws(
    () => ok(parseBlocks('[{"text":"ab","spans":[{"type":"bold","from":0,"to":9}]}]')),
    /block 1 has an invalid 'bold' mark range/,
  );
  assert.throws(
    () => ok(parseBlocks('[{"text":"ab","spans":[{"type":"sparkle","from":0,"to":1}]}]')),
    /block 1 has unsupported mark 'sparkle'/,
  );
});

test("a link without a destination refuses", () => {
  assert.throws(
    () => ok(parseBlocks('[{"text":"ab","spans":[{"type":"link","from":0,"to":1}]}]')),
    /block 1 has a link without a destination/,
  );
});

test("malformed JSON refuses as a schema error, not a parser guess", () => {
  assert.throws(() => parseBlocks("not json"), /--blocks: could not parse JSON/);
  assert.throws(() => parseBlocks('{"kind":"paragraph"}'), /--blocks: expected a JSON array of blocks/);
});

test("the legal kind set is derived from CONTAINMENT, not hand-kept", async () => {
  const { CONTAINMENT } = await import("@zettel/projection");
  const derived = new Set([...Object.keys(CONTAINMENT), ...Object.values(CONTAINMENT).flat()]);
  derived.delete("root");
  for (const kind of derived) {
    const json = JSON.stringify([{ kind, text: "x", ...(kind === "list-item" ? { parent: "1204.anVsaWFu" } : {}) }]);
    // RULING A: marginalia is a derived kind but RESERVED, not writable — every other
    // derived kind is expected to validate; marginalia is expected to refuse. Both branches
    // still prove the set comes from CONTAINMENT: a kind absent from CONTAINMENT would hit
    // neither, and this loop iterates CONTAINMENT's own derivation, not a hand-kept list.
    if (RESERVED_KINDS.has(kind)) {
      assert.throws(() => ok(parseBlocks(json)));
    } else {
      ok(parseBlocks(json));
    }
  }
});

// --- Ruling A: marginalia is RESERVED, not writable. ---

test("every derived kind is either writable or reserved, and nothing is both", () => {
  for (const kind of LEGAL_KINDS) {
    assert.equal(
      WRITABLE_KINDS.has(kind) !== RESERVED_KINDS.has(kind), true,
      `${kind} is neither writable nor reserved — classify it before it ships`,
    );
  }
});

test("marginalia refuses, naming it as a region the record mints for itself", () => {
  assert.throws(() => ok(parseBlocks('[{"kind":"marginalia","text":""}]')), /marginalia/);
});

// --- Ruling B: containment is checked for EVERY parent, including a live handle. ---

test("a live handle parent is containment-checked like any other parent", () => {
  const typeOf = (h: string) => (h === "1204.anVsaWFu" ? "list" : null);
  assert.throws(
    () => validateBlocks(parseBlocks('[{"kind":"heading-2","text":"x","parent":"1204.anVsaWFu"}]'), typeOf, null),
    /list cannot contain heading-2/,
  );
});

// --- Fix round 1 (2026-08-15): a null parent means "check against root", never "skip the
// check". Ruling B said "there is no branch that skips containment" -- this closes the one
// branch the ruling didn't name: no `parent`, and no placement parent either. ---

test("a parentless list-item refuses, naming root", () => {
  assert.throws(
    () => ok(parseBlocks('[{"kind":"list-item","text":"orphan"}]')),
    /root cannot contain list-item/,
  );
});

test("a parentless paragraph still passes", () => {
  ok(parseBlocks('[{"kind":"paragraph","text":"x"}]'));
});

// --- Fix round 1 (2026-08-15): "absence refuses; it never substitutes" (house law). A
// present-but-wrong-typed field is a caller who meant something and typed it wrong -- refuse
// by naming the field and the block, rather than silently falling back to a default that
// writes something they did not ask for. ---

test("a non-string 'kind' refuses, naming the block and the field", () => {
  assert.throws(
    () => parseBlocks('[{"kind":123,"text":"x"}]'),
    /block 1 has a non-string 'kind'/,
  );
});

test("a non-boolean 'checked' refuses, naming the block and the field", () => {
  assert.throws(
    () => parseBlocks('[{"text":"x","checked":"true"}]'),
    /block 1 has a non-boolean 'checked'/,
  );
});
