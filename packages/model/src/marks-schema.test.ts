import { expect, test } from "vitest";
import { pid } from "./ids.js";
import { text, marker, doc } from "./fixtures.js";
import { applyOp, spliceAt } from "./ops.js";
import { attributesAt, removeMark, turnInto, indent } from "./marks.js";
import { addMark } from "@zettel/test-islands/bound";
import { createSchema, defineBlock, defineMark } from "./schema.js";
import { schemaOf } from "@zettel/editor";
import { kit } from "@zettel/kit";
import type { Doc } from "./doc.js";

const defaultSchema = schemaOf(kit);

// A mark's edge rule is read from the schema it is written under, once, at write time.

const s = createSchema({
  name: "t", version: 1, textBlock: "paragraph",
  use: [defineBlock("paragraph"), defineMark("highlight", { expands: false })],
});

// The characters of `live` (the doc's live text, one character per offset) that carry `name`.
const markedText = (d: Doc, name: string, live: string): string =>
  [...live].filter((_, i) => attributesAt(d, i)[name] !== undefined).join("");

const typeAt = (d: Doc, offset: number, chars: string, counter: number): Doc =>
  applyOp(d, spliceAt(d, offset, 0, [text(pid("typed", counter), chars)]));

test("a mark written under a schema uses that schema's edge rule", () => {
  const base = doc(text(pid("base", 0), "abcd"));

  const marked = applyOp(base, addMark(base, 1, 3, "highlight", pid("a", 0), true, undefined, s));
  const after = typeAt(marked, 3, "X", 10);
  expect(markedText(after, "highlight", "abcXd")).toBe("bc"); // did not grow

  // Under the default schema `highlight` is undeclared, so it expands.
  const markedDefault = applyOp(base, addMark(base, 1, 3, "highlight", pid("a", 0), true, undefined, defaultSchema));
  const afterDefault = typeAt(markedDefault, 3, "X", 10);
  expect(markedText(afterDefault, "highlight", "abcXd")).toBe("bcX");
});

test("a mark removed under a schema uses that schema's edge rule", () => {
  const base = doc(text(pid("base", 0), "abcd"));

  // Highlight all of "abcd", then remove it over "bc", then type at the end of the hole.
  const run = (schema: typeof s): string => {
    let d = applyOp(base, addMark(base, 0, 4, "highlight", pid("a", 0), true, undefined, schema));
    d = applyOp(d, removeMark(d, 1, 3, "highlight", pid("a", 1), undefined, schema));
    d = typeAt(d, 3, "X", 10);
    return markedText(d, "highlight", "abcXd");
  };

  expect(run(s)).toBe("aXd");            // the hole did not grow: X is still highlighted
  expect(run(defaultSchema)).toBe("ad"); // the hole expands over X
});

test("lang written on a code block's marker stays on that marker", () => {
  const C = pid("c", 0);
  const base = doc(marker(C, "code"), text(pid("c", 1), "x"));
  const d = applyOp(base, addMark(base, 0, 1, "lang", pid("a", 0), "ts"));
  const firstTextOffset = 1;
  const after = typeAt(d, firstTextOffset, "Y", 10);
  expect(attributesAt(after, 0)["lang"]).toBe("ts");
  expect(attributesAt(after, firstTextOffset)["lang"]).toBeUndefined();
});

test("blockType and parent never expand under any schema", () => {
  const L = pid("l", 0), P = pid("p", 0);
  const base = doc(marker(L, "list"), marker(P, "paragraph"), text(pid("p", 1), "x"));
  let d = applyOp(base, turnInto(base, P, "list-item", pid("a", 0)));
  d = applyOp(d, indent(d, P, L, pid("a", 1)));
  const after = typeAt(d, 2, "Y", 10); // the start of P's text
  expect(attributesAt(after, 1)["blockType"]).toBe("list-item");
  expect(attributesAt(after, 2)["blockType"]).toBeUndefined();
  expect(attributesAt(after, 2)["parent"]).toBeUndefined();
  for (const schema of [s, defaultSchema]) {
    expect([schema.name, schema.markBias("blockType"), schema.markBias("parent")])
      .toEqual([schema.name, { startBias: "before", endBias: "after" }, { startBias: "before", endBias: "after" }]);
  }
});
