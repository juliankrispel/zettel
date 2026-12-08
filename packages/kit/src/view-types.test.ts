// @vitest-environment jsdom
// The kit's link mark, typed. A compile-time assertion: the typechecker is what fails it. How core
// types a view by its definition is in packages/view-dom/src/view-types.test.ts.
import { expectTypeOf, test } from "vitest";
import { view, type MarkDef } from "@zettel/editor";
import { marks as defaultMarks } from "./index.js";

test("the default link mark's view is handed a string", () => {
  expectTypeOf(defaultMarks.link).toEqualTypeOf<MarkDef<"string">>();
  expectTypeOf(view(defaultMarks.link, () => document.createElement("a")).view).parameter(0).toEqualTypeOf<string>();
});
