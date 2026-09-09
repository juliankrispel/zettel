// THE TREE THE PAGE IS RENDERED AT. Spec §2 ("a level shows its children and nothing else"),
// board 22W-0 ("there is no 'thread of a thread' component — there is one page, rendered at a
// node").
//
// A conversation is a thread node whose children are the turns nobody is answering; a branch is a
// TURN node whose children are the turns answering it. Both are the same question asked of a
// different handle, which is why this file returns one structure that answers both and why
// `conversation/mount.ts` has one `paint()` for two levels.
//
// DERIVED FROM `foldBranches`, NOT FROM `Reply.inReplyTo` DIRECTLY, and that is the whole reason
// this file is short. Reading `inReplyTo` by hand looks like two lines until the record is not
// well-formed: a reply pointing at a retracted turn, a dangling handle, a reference cycle. Every
// one of those is already decided -- and tested -- inside `foldBranches`'s `rootOf`, whose
// quarantine rule ("never drop, never guess") is exactly what a page must not re-litigate. So the
// fold's own output is read as the edge list:
//
//   * a branch's `turns[i].pointsAt` is the true parent when it is not the branch root;
//   * `pointsAt === null` means the member answers the root itself;
//   * a branch whose `root` is null answers a turn that is not on this view (retracted), so its
//     members that pointed AT that root have no parent to sit under and surface at the thread
//     node instead -- visible where they were before, rather than behind a door that cannot be
//     drawn. Members of that branch that point at each other keep their own parent.
//   * a reply `foldBranches` quarantined (cycle, self-reference) is its own branch root, so it
//     arrives here as a thread-node child. Nothing is lost and nothing is duplicated.
//
// THE COUNT IS DIRECT CHILDREN, NOT BRANCH SIZE, and this is a ruling. `foldBranches` is a FLAT
// two-level fold -- every descendant of a root is one of that root's `turns`, however deep the
// `inReplyTo` chain ran -- but board 22W-0 rules depth "unbounded and uniform": zooming into "3
// replies" must show three replies. A count taken from the branch's size would promise three and
// paint two the moment one of those replies had a reply of its own. So the number printed is the
// number of turns the door actually opens onto.

import type { Reply, Thread } from "@zettel/marginalia";
import { foldBranches } from "@zettel/marginalia";

/** "1 reply" / "3 replies", and nothing at all for a turn nobody has answered. */
export const replyCountLabel = (count: number): string =>
  count === 0 ? "" : `${count} ${count === 1 ? "reply" : "replies"}`;

export interface ConversationTree {
  /** The turns shown at the THREAD node (Level 2), in record order. */
  readonly heads: readonly Reply[];
  /** The turns shown at one TURN node (Level 3+), in record order. Empty for an unknown handle. */
  childrenOf(handle: string): readonly Reply[];
  /** How many turns that door opens onto -- direct children, per the ruling above. */
  countOf(handle: string): number;
  /** The reply with this handle, or null when this thread carries no live turn by that name. */
  turnOf(handle: string): Reply | null;
}

export const conversationTree = (thread: Thread): ConversationTree => {
  const live = new Map(thread.replies.map((reply) => [reply.handle, reply]));

  const parents = new Map<string, string>();
  for (const branch of foldBranches(thread)) {
    for (const turn of branch.turns) {
      // `pointsAt` is set only when the member answers something OTHER than the branch root, so
      // null means "answers the root" -- whatever that root turns out to be.
      parents.set(turn.reply.handle, turn.pointsAt ?? branch.rootHandle);
    }
  }

  const heads: Reply[] = [];
  const children = new Map<string, Reply[]>();
  // RECORD ORDER, ONCE, FOR EVERY BUCKET. Walking `thread.replies` rather than the fold's own
  // grouping is what makes both the head list and every child list read in the order the record
  // was written, without any bucket needing its own sort.
  for (const reply of thread.replies) {
    const parent = parents.get(reply.handle);
    // ONE RULE, NOT TWO, AND THAT IS A CORRECTION THE RED-FIRST PASS MADE. This first read as a
    // PAIR -- the loop above declined to record a parent at all when `branch.root === null`, and
    // this line ALSO rescued a parent naming no live row. Each mutation left the other standing, so
    // neither could be turned red on its own: a redundant guard whose partner hides it is exactly
    // the shape a suite cannot tell apart from a load-bearing one. Collapsed to the single question
    // that answers both cases -- a retracted branch root has no live row either -- and removing this
    // clause now turns the retracted-turn fixture red (proven 2026-09-09).
    //
    // What it buys: a reply whose parent cannot be drawn surfaces at the thread node, where it was
    // before, rather than disappearing behind a door that cannot exist. CARDINALITY is the property,
    // and every fixture in branch.test.ts checks it.
    if (parent === undefined || !live.has(parent)) { heads.push(reply); continue; }
    const bucket = children.get(parent);
    if (bucket === undefined) children.set(parent, [reply]);
    else bucket.push(reply);
  }

  return {
    heads,
    childrenOf: (handle) => children.get(handle) ?? [],
    countOf: (handle) => (children.get(handle) ?? []).length,
    turnOf: (handle) => live.get(handle) ?? null,
  };
};
