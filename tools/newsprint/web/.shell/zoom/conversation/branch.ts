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

/**
 * ARE BRANCHES A LEVEL, OR JUST A REFERENCE? Off since 2026-09-24, by the owner's call: "disable
 * deep threads for now, regular threads will do."
 *
 * OFF, every reply is a turn on the thread's one list, in the order it was written, and what a turn
 * answers is said in words by its reference label. ON, a branch is a second level -- a page of its
 * own behind a reply-count door, with the head at the top (Level 3).
 *
 * THE RECORD IS NOT INVOLVED EITHER WAY. `in-reply-to` marks are written, read and preserved
 * identically; `foldBranches` runs in both modes. Only the FOLD differs, so turning this back on
 * restores every branch that was ever written -- including the ones written while it was off --
 * with nothing to migrate. That reversibility is the whole reason this is a constant rather than a
 * deletion: the second level's code and its tests are still here, exercised through the `deep`
 * argument below.
 */
export const DEEP_THREADS = false;

export const conversationTree = (thread: Thread, deep: boolean = DEEP_THREADS): ConversationTree => {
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
      // A NULL `pointsAt` MEANS "ANSWERS THE HEAD". Deep, the branch says that by putting the turn
      // under the head, so a label would repeat it. Flat, position says nothing at all, so the head
      // becomes the turn's reference like any other -- otherwise the commonest case (a direct
      // answer) is the one that silently loses what it was answering.
      const points = turn.pointsAt ?? (deep ? null : branch.rootHandle);
      if (points !== null) references.set(turn.reply.handle, points);
    }
  }
  return {
    // ONE LIST WHEN FLAT, in the order it was written: every reply is a turn, nothing is withheld
    // for a second level, and nothing has a door because nothing is behind one.
    heads: deep
      ? thread.replies.filter(reply => !roots.has(reply.handle) || roots.get(reply.handle) === reply.handle)
      : thread.replies,
    childrenOf: handle => (deep ? children.get(handle) ?? [] : []),
    countOf: handle => (deep ? children.get(handle)?.length ?? 0 : 0),
    turnOf: handle => live.get(handle) ?? null,
    rootOf: handle => live.get(roots.get(handle) ?? handle) ?? null,
    referenceOf: handle => live.get(references.get(handle) ?? "") ?? null,
  };
};
