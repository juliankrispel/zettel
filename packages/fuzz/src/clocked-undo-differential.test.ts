// undo-differential.test.ts, re-run with every transaction and every undo/redo clocked the way an engine clocks
// them (see engine-clocks.ts). Same properties, same run counts.
import { expect, test, vi } from "vitest";
import { tx } from "@zettel/model";

vi.mock("@zettel/model", async (importOriginal) => {
  const { withEngineClocks } = await import("./engine-clocks.js");
  return withEngineClocks(await importOriginal());
});

await import("./undo-differential.test.js");

test("the re-run is clocked: tx stamps a clock", () => {
  expect(tx({ origin: "t", agent: "a" }).meta.clock).toBeGreaterThan(0);
});
