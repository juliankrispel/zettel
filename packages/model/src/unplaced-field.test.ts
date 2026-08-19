import { describe, test, expect } from "vitest";
import { emptyDoc } from "./index.js";

describe("Doc.unplaced (spec §1.1)", () => {
  test("emptyDoc carries an empty, non-optional unplaced map", () => {
    const d = emptyDoc();
    expect(d.unplaced).toBeInstanceOf(Map);
    expect(d.unplaced.size).toBe(0);
  });
  test("the field is non-optional: a Doc without unplaced does not compile", () => {
    // @ts-expect-error — {store, markOps} alone is no longer a Doc (spec §1.1, ruling 2)
    const bad: import("./doc.js").Doc = { store: emptyDoc().store, markOps: [] };
    expect(bad).toBeDefined(); // the assertion is the @ts-expect-error line above
  });
});
