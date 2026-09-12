import { expect, test } from "vitest";
import { doc, marker, pid, text, serialize, materialize } from "@zettel/model";
import { registerCommentIsland } from "@zettel/island-comment";
import { ProposalRefusedError, readThreads } from "@zettel/marginalia";
import { Client } from "./client-core.js";

registerCommentIsland();
const base = () => serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), "the quick brown fox")));

test("suggest → accept through the Client: doors and origins as specified", () => {
  const b = base();
  const bot = new Client("cc/bot", b);
  const s = bot.suggest(1, 20, "the slow brown pug", "tighter", "suggest/mcp");
  expect(JSON.parse(s.file.json).meta.door).toBe("suggest/mcp");
  expect(s.hunks).toEqual([{ deleted: "quick", inserted: "slow" }, { deleted: "fox", inserted: "pug" }]);
  const julian = new Client("julian", b, [s.file]);
  const a = julian.acceptProposal(s.handle, "accept/mcp");
  expect(JSON.parse(a.json).meta.door).toBe("accept/mcp");
  expect(materialize(julian.doc).slice(1)).toBe("the slow brown pug");
  expect(readThreads(julian.doc)[0]!.proposal!.status).toBe("accepted");
});

test("accept against STAMPED text from a lower seat is refused whole-write by Client.commit; against unstamped text it lands (spec §3.4)", () => {
  const b = base();
  const julian = new Client("julian", b);
  // Stamp "quick" with julian's liveness: delete then undo (the watermark fixture's own shape).
  const del = julian.deleteRange(5, 5, "test/fixture");
  const undone = julian.undo("test/fixture");
  if (undone === null || "barrier" in undone) throw new Error("fixture: must be undoable");
  const bot = new Client("cc/bot", b, [del, undone.file]);
  const s = bot.suggest(1, 20, "the slow brown fox", undefined, "suggest/mcp");
  const low = new Client("advisor/claude", b, [del, undone.file, s.file]);
  const before = low.doc;
  expect(() => low.acceptProposal(s.handle, "accept/mcp")).toThrow(/^zettel accept: \d+ positions? in this write carry a liveness stamp held by julian/);
  expect(low.doc).toBe(before); // nothing minted, nothing integrated
  // Control: the same seat accepting a proposal against unstamped text lands.
  const bot2 = new Client("cc/bot", b);
  const s2 = bot2.suggest(1, 20, "the quick brown pug", undefined, "suggest/mcp");
  const low2 = new Client("advisor/claude", b, [s2.file]);
  expect(() => low2.acceptProposal(s2.handle, "accept/mcp")).not.toThrow();
  expect(materialize(low2.doc).slice(1)).toBe("the quick brown pug");
});

test("reject refuses when the agent's own atoms were stamped by julian (spec §3.3), and julian's reject lands", () => {
  const b = base();
  const bot = new Client("cc/bot", b);
  const s = bot.suggest(1, 20, "the slow brown fox", undefined, "suggest/mcp");
  const julian = new Client("julian", b, [s.file]);
  const at = materialize(julian.doc).indexOf("slow");
  const del = julian.deleteRange(at, 4, "test/fixture");
  const undone = julian.undo("test/fixture");
  if (undone === null || "barrier" in undone) throw new Error("fixture: must be undoable");
  const bot2 = new Client("cc/bot", b, [s.file, del, undone.file]);
  expect(() => bot2.rejectProposal(s.handle, "reject/mcp")).toThrow(/held by julian/);
  const julian2 = new Client("julian", b, [s.file, del, undone.file]);
  julian2.rejectProposal(s.handle, "reject/mcp");
  expect(materialize(julian2.doc).slice(1)).toBe("the quick brown fox");
});

for (const decision of ["accept", "reject"] as const) {
  test(`word-aligned rewrite round trips through a record and ${decision}`, () => {
    const original = "Insulin is a hormone built from amino acids.";
    const proposed = "Insulin is a molecule made from amino chains!";
    const b = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), original)));
    const bot = new Client("cc/bot", b);
    const s = bot.suggest(1, 1 + original.length, proposed, undefined, "suggest/mcp");
    expect(s.hunks).toEqual([
      { deleted: "hormone", inserted: "molecule" },
      { deleted: "built", inserted: "made" },
      { deleted: "acids.", inserted: "chains!" },
    ]);
    const julian = new Client("julian", b, [s.file]);
    const decided = decision === "accept" ? julian.acceptProposal(s.handle, "accept/mcp") : julian.rejectProposal(s.handle, "reject/mcp");
    const replayed = new Client("reader", b, [s.file, decided]);
    expect(materialize(replayed.doc).slice(1)).toBe(decision === "accept" ? proposed : original);
  });
}

test("two attached suggestions share one answer; a later marked reply appends after it", () => {
  const bot = new Client("cc/bot", base());
  const thread = bot.comment(1, 20, "test").handle;
  bot.replyMarkdown(thread, "One answer", "test");
  const answer = readThreads(bot.doc)[0]!.replies[0]!.handle;
  const first = bot.suggest(1, 20, "the slow brown fox", undefined, "suggest/mcp", undefined, { thread, attach: answer });
  const second = bot.suggest(1, materialize(bot.doc).length, "the quick brown pug", undefined, "suggest/mcp", undefined, { thread, attach: answer });
  bot.replyMarkdown(thread, "Later **marked** reply", "test");
  const replayed = new Client("reader", base(), bot.files());
  const rows = readThreads(replayed.doc);
  expect(rows.find((t) => t.handle === thread)!.replies.map((r) => r.text)).toEqual(["One answer", "Later marked reply"]);
  expect(rows.find((t) => t.handle === thread)!.replies[1]!.blocks[0]!.marks).toContainEqual({ from: 6, to: 12, type: "bold" });
  for (const handle of [first.handle, second.handle]) {
    const proposal = rows.find((t) => t.handle === handle)!;
    expect(proposal.proposal?.conversation).toEqual({ thread, reply: answer });
    expect(proposal.replies).toHaveLength(0);
  }
  const snapshot = bot.doc, files = bot.files();
  expect(() => bot.suggest(1, 20, "different", "note", "test", undefined, { thread, attach: answer })).toThrow(/cannot be combined/);
  expect(bot.doc).toBe(snapshot);
  expect(bot.files()).toEqual(files);
});

test("Accept refuses a synced edit as stale without committing; Reject preserves the edit", () => {
  const b = base();
  const bot = new Client("cc/bot", b);
  const suggestion = bot.suggest(1, 20, "the slow brown fox", undefined, "suggest/mcp");
  const writer = new Client("julian", b, bot.files());
  writer.insertText(2, "X", "editor/type");
  const decider = new Client("julian", b, writer.files());
  const before = decider.doc, files = decider.files();
  expect(() => decider.acceptProposal(suggestion.handle, "accept/mcp"))
    .toThrow(new ProposalRefusedError("accept: this proposal is stale — the wording has changed since it was suggested. Reject it or request a new suggestion. Nothing was written."));
  expect(decider.doc).toBe(before);
  expect(decider.files()).toEqual(files);
  decider.rejectProposal(suggestion.handle, "reject/mcp");
  expect(materialize(decider.doc).slice(1)).toBe("tXhe quick brown fox");
});
