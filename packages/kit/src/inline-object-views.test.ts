// @vitest-environment jsdom
// The kit's mention view. Core's handling of inline objects is in
// packages/view-dom/src/inline-object-views.test.ts.
import { expect, test } from "vitest";
import { doc, inlineObject, marker, pid, text, type Doc } from "@zettel/model";
import { project, render } from "@zettel/test-islands/bound";

// " ab<object>cd": marker@0, a@1, b@2, object@3, c@4, d@5.
const around = (type: string, props: Record<string, unknown> = {}): Doc =>
  doc(marker(pid("p", 0), "paragraph"), text(pid("t", 0), "ab"), inlineObject(pid("o", 0), type, props), text(pid("t", 2), "cd"));

test("the default mention view draws the placeholder for a seat that is not a string", () => {
  const { root: r } = render(project(around("mention", { seat: 7 })));
  expect(r.querySelector(".mention")).toBeNull();
  expect(r.querySelector("p")!.textContent).toBe("ab￼cd");
});
