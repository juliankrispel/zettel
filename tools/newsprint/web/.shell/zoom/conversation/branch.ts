// Reply references name the message being answered, never another level of nesting.
// Use the same flat branch fold as CLI readings and agent routing.
import type { Reply, Thread } from "@zettel/marginalia";
import { foldBranches } from "@zettel/marginalia";

export const replyCountLabel = (count: number): string =>
  count === 0 ? "" : `${count} ${count === 1 ? "reply" : "replies"}`;

export interface ConversationTree {
  readonly heads: readonly Reply[];
  childrenOf(handle: string): readonly Reply[];
  countOf(handle: string): number;
  turnOf(handle: string): Reply | null;
  /** Canonical first-level thread, including when opening an old deeper link. */
  rootOf(handle: string): Reply | null;
  /** The specific message answered within a flat thread. */
  referenceOf(handle: string): Reply | null;
}

export const conversationTree = (thread: Thread): ConversationTree => {
  const live = new Map(thread.replies.map(reply => [reply.handle, reply]));
  const roots = new Map<string, string>();
  const references = new Map<string, string>();
  const children = new Map<string, readonly Reply[]>();
  for (const branch of foldBranches(thread)) {
    // A missing head has no door. Keep its surviving messages on the main list.
    if (branch.root === null) continue;
    roots.set(branch.rootHandle, branch.rootHandle);
    children.set(branch.rootHandle, branch.turns.map(turn => turn.reply));
    for (const turn of branch.turns) {
      roots.set(turn.reply.handle, branch.rootHandle);
      if (turn.pointsAt !== null) references.set(turn.reply.handle, turn.pointsAt);
    }
  }
  return {
    heads: thread.replies.filter(reply => !roots.has(reply.handle) || roots.get(reply.handle) === reply.handle),
    childrenOf: handle => children.get(handle) ?? [],
    countOf: handle => children.get(handle)?.length ?? 0,
    turnOf: handle => live.get(handle) ?? null,
    rootOf: handle => live.get(roots.get(handle) ?? handle) ?? null,
    referenceOf: handle => live.get(references.get(handle) ?? "") ?? null,
  };
};
