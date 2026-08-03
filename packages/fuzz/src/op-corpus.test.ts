import { expect, test } from "vitest";
import { OP_CORPUS } from "./op-corpus.js";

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
