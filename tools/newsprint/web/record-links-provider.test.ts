// @vitest-environment jsdom
// tools/newsprint/web/record-links-provider.test.ts
//
// WHAT THE DECORATION PROVIDER IS NOT ALLOWED TO TOUCH.
//
// `recordLinkDecorations` is read by mount on EVERY projection, which is every keystroke. It
// shipped calling `linksIn(doc)`, whose second arm reads the margin — `readThreads(doc)`, not
// memoized, and itself a `materialize(doc)` — and then discarded every reply site on the next
// line, because a reply has no record range to decorate. Measured on `docs/newsprint-lifetime.
// zettel` (598 txns): 68.2 ms per call before, 0.0 ms after, against a `project` of 23 ms. Roughly
// doubling the cost of a keystroke to compute something thrown away.
//
// A WALL-CLOCK ASSERTION CANNOT GUARD THIS — it can only observe how loaded the machine is (see
// vitest.config.ts's timeout comment). What can is the call itself: the provider must not ask the
// margin anything. This file counts, exactly as ADR 022's locality gates count, so the bound
// cannot hide behind a fast machine.
import { expect, test, vi } from "vitest";

// Hoisted with the mock factory: `vi.mock` is lifted above the imports, so a plain `const` here
// would not exist yet when the factory runs.
const margin = vi.hoisted(() => ({ reads: 0 }));

vi.mock("@zettel/marginalia", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@zettel/marginalia")>();
  return {
    ...actual,
    readThreads: (...args: Parameters<typeof actual.readThreads>) => {
      margin.reads++;
      return actual.readThreads(...args);
    },
  };
});

const { doc, marker, text, pid } = await import("@zettel/model");
const { shelve } = await import("../../zettel-cli/src/shelf-names.ts");
const { linksIn } = await import("../../zettel-cli/src/links.ts");
const { recordLinkDecorations } = await import("./record-links.ts");

const shelf = shelve(["/r/margin.zettel"]);
const linked = () => doc(
  marker(pid("base", 0), "paragraph"),
  text(pid("base", 1), "see [[margin]] and [[nowhere]]"),
);

test("the counter is really wired: linksIn DOES read the margin", () => {
  // The control arm. Without it, a provider that reads the margin and a mock that never counts
  // are the same green — which is the whole class of gate this repository keeps getting bitten by.
  margin.reads = 0;
  linksIn(linked());
  expect(margin.reads).toBeGreaterThan(0);
});

test("the decoration provider never reads the margin", () => {
  margin.reads = 0;
  const found = recordLinkDecorations(linked(), shelf);
  expect(margin.reads).toBe(0);
  // And it still answers the question it was asked, so this is not passing by doing nothing.
  expect(found.length).toBe(2);
  expect(found.map((d) => d.className)).toEqual(["record-link", "record-link-dangling"]);
});

test("a null shelf reads nothing at all — not even the body", () => {
  margin.reads = 0;
  expect(recordLinkDecorations(linked(), null)).toEqual([]);
  expect(margin.reads).toBe(0);
});
