import { describe, expect, test } from "vitest";
import { doc, marker, pid, serialize, text } from "@zettel/model";
import { readThreads } from "@zettel/marginalia";
import { Client } from "@zettel/collaboration";
import { txnFromJson } from "@zettel/collaboration";
import { deriveAgentWork, mandateFromTxn, replyIsPending, type AgentWorkClaim } from "./agent-work.ts";

const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), "Shared record")));

const assigned = () => {
  const human = new Client("julian", base);
  const { handle } = human.comment(1, 7, "test", 100);
  const wake = human.replyMarkdown(handle, "@cc/codex audit the collaboration states", "test", 101, ["cc/codex"]);
  return { human, handle, wake };
};

describe("agent work state", () => {
  test("a minted agent mention makes the next move explicit", () => {
    const { human, handle } = assigned();
    const view = deriveAgentWork(readThreads(human.doc)[0]!, [], "julian");

    expect(view).toMatchObject({
      state: "waiting",
      seats: ["cc/codex"],
      title: "Waiting for cc/codex",
      detail: "audit the collaboration states",
      nextMove: "cc/codex has the next move.",
      action: "Follow up",
    });
    expect(readThreads(human.doc)[0]!.handle).toBe(handle);
  });

  test("a live claim replaces waiting with working and keeps the waking mandate", () => {
    const { human, handle, wake } = assigned();
    const env = txnFromJson(wake.json);
    const mandate = mandateFromTxn(env.ops, "cc/codex");
    const claims: AgentWorkClaim[] = [{ seat: "cc/codex", thread: handle, file: wake.name, since: 10, mandate: mandate! }];

    expect(deriveAgentWork(readThreads(human.doc)[0]!, claims, "julian")).toMatchObject({
      state: "working",
      title: "cc/codex is working",
      detail: "audit the collaboration states",
      nextMove: "cc/codex has the next move.",
      action: "Steer",
    });
  });

  test("a seat has the next move in a branch, not in a thread", () => {
    const { human, handle, wake } = assigned();
    // `wake` is the thread's root turn (no reply= of its own). A second, REFERENCED turn from
    // cc/codex roots a branch at it -- `foldBranches`'s own identity, not a handle this test
    // invents -- and the working claim carries THAT root, exactly as `branchRootFor`
    // (zettel-cli/src/index.ts, Task 10) resolves it before calling `markWorking`.
    const rootHandle = readThreads(human.doc)[0]!.replies[0]!.handle;
    const agent = new Client("cc/codex", base, human.files());
    agent.replyMarkdown(handle, "On it.", "test", 102, [], rootHandle);
    const claims: AgentWorkClaim[] = [
      { seat: "cc/codex", thread: handle, file: wake.name, since: 10, branch: rootHandle },
    ];

    const view = deriveAgentWork(readThreads(agent.doc)[0]!, claims, "julian");
    expect(view).toMatchObject({ state: "working", branch: rootHandle });
  });

  test("a working claim with no branch (older-CLI compat) yields a null branch, not a guess", () => {
    const { human, handle, wake } = assigned();
    const claims: AgentWorkClaim[] = [{ seat: "cc/codex", thread: handle, file: wake.name, since: 10 }];

    const view = deriveAgentWork(readThreads(human.doc)[0]!, claims, "julian");
    expect(view).toMatchObject({ state: "working", branch: null });
  });

  test("an unmarked agent reply is not falsely presented as a completion handoff", () => {
    const { human, handle } = assigned();
    const agent = new Client("cc/codex", base, human.files());
    agent.replyMarkdown(handle, "The interaction is ready to review.", "test", 102);

    expect(deriveAgentWork(readThreads(agent.doc)[0]!, [], "julian")).toBeNull();
  });

  test("an agent's minted mention of this reader is needs-input, not generic ready", () => {
    const { human, handle } = assigned();
    const agent = new Client("cc/codex", base, human.files());
    agent.replyMarkdown(handle, "@julian choose the tighter wording", "test", 102, ["julian"]);

    expect(deriveAgentWork(readThreads(agent.doc)[0]!, [], "julian")).toMatchObject({
      state: "needs-input",
      title: "cc/codex needs your input",
      detail: "choose the tighter wording",
      nextMove: "You have the next move.",
    });
  });

  test("plain @text is not promoted into workflow", () => {
    const human = new Client("julian", base);
    const { handle } = human.comment(1, 7, "test", 100);
    human.replyMarkdown(handle, "@cc/codex is plain because the seat was not mintable", "test", 101, []);

    expect(deriveAgentWork(readThreads(human.doc)[0]!, [], "julian")).toBeNull();
  });

  test("overlapping seat names are stripped from the mandate without leaving a suffix", () => {
    const human = new Client("julian", base);
    const { handle } = human.comment(1, 7, "test", 100);
    human.replyMarkdown(handle, "@cc/a @cc/ab compare both approaches", "test", 101, ["cc/a", "cc/ab"]);

    expect(deriveAgentWork(readThreads(human.doc)[0]!, [], "julian")).toMatchObject({
      state: "waiting",
      seats: ["cc/a", "cc/ab"],
      detail: "compare both approaches",
    });
  });
});

test("mandate extraction quarantines unrelated and malformed ops", () => {
  expect(mandateFromTxn([{ nope: true }, null], "cc/codex")).toBeNull();
  expect(mandateFromTxn([{ insert: { content: [{ kind: "text", text: "hello" }] } }], "cc/codex")).toBeNull();
});


test("a reply ends its pending indicator while a later summons in the same branch stays pending", () => {
  const { human, handle, wake } = assigned();
  const root = readThreads(human.doc)[0]!.replies[0]!.handle;
  const claim = { seat: "cc/codex", thread: handle, file: wake.name, since: 999999, branch: root, reply: root };
  expect(replyIsPending(readThreads(human.doc)[0]!, claim)).toBe(true);
  const agent = new Client("cc/codex", base, human.files());
  const answered = agent.replyMarkdown(handle, "Here is the answer", "test", 0);
  expect(replyIsPending(readThreads(agent.doc)[0]!, claim)).toBe(false);
  expect(deriveAgentWork(readThreads(agent.doc)[0]!, [claim], "julian")).toBeNull();
  human.integrate([answered]);
  human.replyMarkdown(handle, "One more question", "test", 0, [], root);
  const followup = readThreads(human.doc)[0]!.replies.at(-1)!.handle;
  expect(replyIsPending(readThreads(human.doc)[0]!, { ...claim, reply: followup })).toBe(true);
  expect(replyIsPending(readThreads(human.doc)[0]!, { ...claim, seat: "agent/other" })).toBe(true);
  expect(replyIsPending(readThreads(human.doc)[0]!, { ...claim, reply: undefined })).toBe(true);
});

test("a reply in another placement does not clear a staff claim", () => {
  const { human, handle, wake } = assigned();
  const root = readThreads(human.doc)[0]!.replies[0]!.handle;
  human.replyMarkdown(handle, "Ask within branch", "test", 102, [], root);
  const ask = readThreads(human.doc)[0]!.replies.at(-1)!.handle;
  const claim = { seat: "cc/codex", thread: handle, reply: ask, branch: root, file: wake.name, since: 10 };
  const bot = new Client("cc/codex", base, human.files());
  bot.replyMarkdown(handle, "An unrelated top-level answer", "test", 103);
  expect(replyIsPending(readThreads(bot.doc)[0]!, claim)).toBe(true);
  bot.replyMarkdown(handle, "Answer in the requested branch", "test", 104, [], root);
  expect(replyIsPending(readThreads(bot.doc)[0]!, claim)).toBe(false);
});
