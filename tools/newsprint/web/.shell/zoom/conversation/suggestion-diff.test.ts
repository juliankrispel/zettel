// @vitest-environment jsdom
import { expect, test, vi } from "vitest";
import { apply, createAllocator, doc, marker, pid, text } from "@zettel/model";
import { buildSuggestion, readProposalVersions, readThreads } from "@zettel/marginalia";
import { registerCommentIsland } from "@zettel/island-comment";
import { renderDecision } from "./decision.ts";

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

test("more than half the words changed shows clean Before and After paragraphs", () => {
  const { node } = card("The old account describes nothing useful.", "Entirely different wording explains everything clearly.");
  expect([...node.querySelectorAll("blockquote p")].map(n => n.textContent)).toEqual([
    "BeforeThe old account describes nothing useful.", "AfterEntirely different wording explains everything clearly.",
  ]);
  expect(node.querySelector("del, ins")).toBeNull();
});

test("exactly half the word occurrences changed still uses an inline diff", () => {
  const { node } = card("old wording", "new wording");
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
