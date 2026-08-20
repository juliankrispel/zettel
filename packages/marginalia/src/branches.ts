// The branch fold (spec §3): a reading over Reply.inReplyTo, bounded by the thread, storage-
// blind by construction (B-G5: this module sees Thread rows and nothing else — the both-forms
// identity is inherited from readThreads, not re-earned here).
import type { AgentId } from "@zettel/model";
import type { Reply, Thread } from "./comments.js";

export interface BranchTurn { readonly reply: Reply; readonly pointsAt: string | null }
export interface Branch {
  readonly rootHandle: string;
  readonly root: Reply | null;
  readonly rootRetractedBy?: AgentId | undefined;
  readonly turns: readonly BranchTurn[];
}

// Root resolution with defensive termination (spec §3.3): a hop to a handle that is not a
// boundary this slot ever held, a revisit (cycle), or a self-reference stops the walk and the
// turn roots ITSELF — quarantine, never drop, never guess.
const rootOf = (start: Reply, byHandle: ReadonlyMap<string, Reply>, boundaries: Thread["replyBoundaries"]): string => {
  const seen = new Set<string>([start.handle]);
  let cur: Reply = start;
  // HOP CAP, belt-and-suspenders alongside `seen`: `seen` is what actually detects a revisit
  // (the fast, correct guard), but a walk can visit at most every reply in the thread once
  // before it MUST have either terminated or revisited something. Bounding the loop by
  // `byHandle.size` (== thread.replies.length) means that if `seen`'s own bookkeeping were ever
  // wrong or removed, the failure mode a battery sees is a red assertion (this returns whatever
  // the walk reached, which then fails the caller's expectations), never a hung process — proved
  // by task-4-report.md's red-proof: without this cap, a genuine mutual reference (unreachable
  // through the shipped scene, which only forges FORWARD references that classify as `missing`
  // before `seen` is ever consulted) spins `rootOf` forever.
  const hopCap = byHandle.size + 1;
  let hops = 0;
  while (cur.inReplyTo !== undefined) {
    if (hops++ > hopCap) return start.handle;
    const target = cur.inReplyTo.value;
    if (cur.inReplyTo.state === "missing" || seen.has(target)) return start.handle;
    seen.add(target);
    const next = byHandle.get(target);
    if (next === undefined) {
      // A boundary the slot held but whose row is hidden (retracted, default view): the chain
      // continues THROUGH it only if its own reference were readable — it is not on this Thread
      // view, so the retracted boundary is the branch's root (spec §4: grouped through the
      // retracted target; the placeholder row carries it).
      return boundaries.has(target) ? target : start.handle;
    }
    cur = next;
  }
  return cur.handle;
};

export const foldBranches = (thread: Thread): readonly Branch[] => {
  const byHandle = new Map(thread.replies.map((r) => [r.handle, r]));
  const groups = new Map<string, Reply[]>();          // rootHandle -> member turns, record order
  const rootRows = new Map<string, Reply>();
  for (const r of thread.replies) {
    const root = rootOf(r, byHandle, thread.replyBoundaries);
    if (root === r.handle) { rootRows.set(root, r); groups.set(root, groups.get(root) ?? []); continue; }
    const g = groups.get(root) ?? [];
    g.push(r);
    groups.set(root, g);
  }
  const out: Branch[] = [];
  const emitted = new Set<string>();
  for (const r of thread.replies) {                    // record order over roots…
    const root = rootOf(r, byHandle, thread.replyBoundaries);
    if (emitted.has(root)) continue;
    emitted.add(root);
    const rootRow = rootRows.get(root) ?? null;
    const dead = thread.replyBoundaries.get(root);
    out.push({
      rootHandle: root,
      root: rootRow,
      ...(rootRow === null && dead?.deletedBy !== undefined ? { rootRetractedBy: dead.deletedBy } : {}),
      turns: (groups.get(root) ?? []).map((reply) => ({
        reply,
        pointsAt: reply.inReplyTo !== undefined && reply.inReplyTo.value !== root ? reply.inReplyTo.value : null,
      })),
    });
  }
  return out;
};

// Membership (spec §3.4, Q3 ruling): seats that authored a LIVE turn in the branch, root
// included; EMPTY once the thread is resolved (§3.5 — a resolved branch has no standing
// addresses). Derived, stored nowhere.
export const branchMembers = (thread: Thread, branch: Branch): readonly string[] => {
  if (thread.resolved) return [];
  const seats = new Set<string>();
  if (branch.root !== null && !branch.root.deleted) seats.add(branch.root.author);
  for (const t of branch.turns) if (!t.reply.deleted) seats.add(t.reply.author);
  return [...seats].sort();
};
