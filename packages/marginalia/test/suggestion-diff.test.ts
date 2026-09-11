// @vitest-environment jsdom
import { expect, test, vi } from "vitest";
import { apply, createAllocator, doc, marker, pid, text } from "@zettel/model";
import { buildSuggestion, readProposalVersions, readThreads } from "../src/index.js";
import { registerCommentIsland } from "@zettel/island-comment";
import { insulinOverview } from "../../../tools/newsprint/web/.shell/zoom/conversation/insulin-overview.fixture.ts";
import { renderDecision } from "../../../tools/newsprint/web/.shell/zoom/conversation/decision.ts";

const legacy = vi.hoisted(() => ({ character: false }));
vi.mock("@zettel/text-diff", async (original) => {
  const actual = await original<typeof import("@zettel/text-diff")>();
  return { ...actual, textDiffHunks: (old: string, next: string, mode: "word" | "character") =>
    actual.textDiffHunks(old, next, legacy.character ? "character" : mode) };
});
registerCommentIsland();

const card = (original: string, proposed: string, character = false) => {
  const alloc = createAllocator("agent/diff", 100);
  const base = doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), original));
  legacy.character = character;
  const suggestion = buildSuggestion(base, alloc.agent, alloc, 1, original.length + 1, proposed);
  legacy.character = false;
  const record = apply(base, suggestion.txn);
  const thread = readThreads(record)[0]!;
  return { node: renderDecision(document, thread, readProposalVersions(record, [thread]).get(thread.handle)!), suggestion };
};

test("two changed words share one paragraph with only those words marked", () => {
  const { node } = card("The quick brown fox crosses the quiet yard.", "The swift brown fox crosses the wide yard.");
  expect(node.querySelectorAll("blockquote p")).toHaveLength(1);
  expect([...node.querySelectorAll("del")].map(n => n.textContent)).toEqual(["quick", "quiet"]);
  expect([...node.querySelectorAll("ins")].map(n => n.textContent)).toEqual(["swift", "wide"]);
  expect(node.querySelector("blockquote p")?.textContent).toBe("The quickswift brown fox crosses the quietwide yard.");
});

const LONG_BEFORE = "The old account describes nothing useful about how the pancreas keeps blood sugar level.";
const LONG_AFTER = "Entirely different wording explains everything clearly about how the pancreas holds blood sugar steady.";

test("more than a third of word occurrences changed shows clean Before and After paragraphs", () => {
  const { node } = card(LONG_BEFORE, LONG_AFTER);
  expect([...node.querySelectorAll("blockquote p")].map(n => n.textContent)).toEqual([
    `Before${LONG_BEFORE}`, `After${LONG_AFTER}`,
  ]);
  expect(node.querySelector("del, ins")).toBeNull();
});

// A SHORT BLOCK IS NEVER A WALL. Before/After exists for a rewritten paragraph read as interleaved
// strike-through; the fraction is most brutal exactly where that cannot happen -- replacing the only
// word of a one-word block scores 100%. Under 12 words (about a line of the reading column) the
// inline diff is both readable and more precise, whatever the fraction says.
test("a short block keeps its inline diff however much of it changed", () => {
  const { node } = card("old wording", "entirely different phrasing");
  expect(node.querySelectorAll("blockquote p")).toHaveLength(1);
  // The marks' internal splitting is the differ's business; what this rule promises is ONE paragraph
  // with both wordings marked in place, rather than two clean paragraphs.
  expect(node.querySelector("blockquote p")?.textContent).toBe("oldentirely different wordingphrasing");
  expect(node.querySelectorAll("del").length).toBeGreaterThan(0);
  expect(node.querySelectorAll("ins").length).toBeGreaterThan(0);
  expect(node.querySelector(".zoom-suggestion-label")).toBeNull();
});

test("exactly a third of the word occurrences changed still uses an inline diff", () => {
  const { node } = card("old shared wording", "new shared wording");
  expect(node.querySelector("del")?.textContent).toBe("old");
  expect(node.querySelector("ins")?.textContent).toBe("new");
  expect(node.querySelectorAll("blockquote p")).toHaveLength(1);
});

test("a stored character diff is rebuilt from clean wordings as whole words", () => {
  const { node, suggestion } = card("The hormone made by the pancreas regulates blood sugar.",
    "The molecule made by the pancreas regulates blood sugar.", true);
  expect(suggestion.hunks.length).toBeGreaterThan(1);
  expect([...node.querySelectorAll("del")].map(n => n.textContent)).toEqual(["hormone"]);
  expect([...node.querySelectorAll("ins")].map(n => n.textContent)).toEqual(["molecule"]);
});

test("the Insulin Overview rewrite uses Before/After, not fifty interleaved hunks", () => {
  const { node } = card(insulinOverview.original, insulinOverview.proposed);
  expect([...node.querySelectorAll(".zoom-suggestion-label")].map(n => n.textContent)).toEqual(["Before", "After"]);
  expect(node.querySelector("del, ins")).toBeNull();
});

test("just over a third switches to Before/After, once the block is long enough to be a wall", () => {
  // Five of twelve words replaced: (5 + 5) / (12 + 12) = 42%, over the third.
  const original = "one two three four five six seven eight nine ten eleven twelve";
  const proposed = "ONE TWO THREE FOUR FIVE six seven eight nine ten eleven twelve";
  expect(card(original, proposed).node.querySelectorAll("blockquote p")).toHaveLength(2);
});

for (const [original, proposed] of [["old shared wording", "new shared wording"], ["old wording", "entirely different"]] as const) {
  for (const status of ["open", "accepted", "rejected"] as const) test(`suggestion names its author for ${status}: ${original}`, () => {
    const alloc = createAllocator("agent/proposer", 100);
    const base = doc(marker(pid("reader", 0), "paragraph"), text(pid("reader", 1), original));
    const suggestion = buildSuggestion(base, alloc.agent, alloc, 1, original.length + 1, proposed);
    const thread = readThreads(apply(base, suggestion.txn))[0]!;
    const node = renderDecision(document, { ...thread, proposal: { ...thread.proposal!, status, decidedBy: "reader" } }, { original, proposed });
    expect(node.textContent).toContain("suggested by agent/proposer");
    expect(node.textContent).not.toContain("suggested by reader");
    if (status !== "open") expect(node.textContent).toContain(`${status} by reader`);
  });
}
