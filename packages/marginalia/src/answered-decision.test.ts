import { expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { apply, createAllocator, doc, marker, pid, text } from "@zettel/model";
import { registerCommentIsland } from "@zettel/island-comment";
import { buildAccept, buildReject, buildRecordThread, buildReplyRich, buildSuggestion, readThreads } from "./index.js";
import { unansweredFor } from "./unanswered.js";
registerCommentIsland();
for (const decide of [buildAccept, buildReject]) test(`walk 9b: ${decide.name} answers only its attached ask for its decider`, () => {
  const author = createAllocator("author", 100);
  const reader = createAllocator("reader", 1000);
  let current = doc(marker(pid("seed", 0), "paragraph"), text(pid("seed", 1), "old wording"));
  const parent = buildRecordThread(current, author.agent, author);
  current = apply(current, parent.txn);
  current = apply(current, buildReplyRich(current, author.agent, author, parent.handle,
    [{ text: "@reader @other Please review.", spans: [] }]));
  const ask = readThreads(current).find(t => t.handle === parent.handle)!.replies.at(-1)!.handle;
  const proposal = buildSuggestion(current, author.agent, author, 1, 12, "new wording", undefined,
    { thread: parent.handle, attach: ask });
  current = apply(current, proposal.txn);
  expect(unansweredFor(current, "reader").some(t => t.thread === parent.handle)).toBe(true);
  current = apply(current, decide(current, reader.agent, reader, proposal.handle));
  expect(unansweredFor(current, "reader").some(t => t.thread === parent.handle)).toBe(false);
  expect(unansweredFor(current, "other").some(t => t.thread === parent.handle)).toBe(true);
  current = apply(current, buildReplyRich(current, author.agent, author, parent.handle,
    [{ text: "@reader Please check again.", spans: [] }]));
  expect(unansweredFor(current, "reader").some(t => t.thread === parent.handle)).toBe(true);
});
test("walk 9b fence: the owed derivation lives in marginalia, CLI re-exports it", () => {
  const cli = readFileSync("tools/zettel-cli/src/unanswered.ts", "utf8");
  expect(cli).toMatch(/export.*unansweredFor.*from "@zettel\/marginalia"/);
  expect(cli).not.toContain("const unansweredFor =");
});
