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
  // TWO GUARDS, not one belt-and-suspenders pair with a visible difference: seen.has(target) is
  // the FAST-PATH cycle exit -- the first repeat it meets, mid-walk, it returns. The hop cap
  // below is the CORRECTNESS BOUND: it guarantees rootOf terminates on ANY topology, including
  // one a future change to seen's own bookkeeping gets wrong. Both arms quarantine IDENTICALLY,
  // by design (return start.handle) -- that identity is exactly why this is NOT a mechanism a
  // test can distinguish by output: no assertion can tell which arm fired by the return value
  // alone, since they are built to return the same thing. The gate this pair earns is therefore
  // BEHAVIORAL, not mechanism-level: does a real cycle, self-reference, or mutual-reference
  // topology quarantine every member to its own root with no member dropped and none
  // re-parented, and does every turn still appear exactly once across all branches
  // (cardinality)? See branches.test.ts's self-reference and mutual-cycle cases, and the Task 4
  // fix report for the proof that removing seen.has alone (cap absent) hangs on a genuine
  // mutual reference, and that the cap alone (seen.has absent) turns that same hang into a
  // fast, bounded return.
  const hopCap = byHandle.size + 1;
  let hops = 0;
  while (cur.inReplyTo !== undefined) {
    if (hops++ > hopCap) return start.handle;
    const target = cur.inReplyTo.value;
    if (cur.inReplyTo.state === "missing" || seen.has(target)) return start.handle;
    seen.add(target);
    const next = byHandle.get(target);
    if (next === undefined) {
      // A boundary the slot held but whose ROW IS NOT ON THIS VIEW — in practice: a retracted
      // target, read without `showDeleted`. There is no row to read a further reference off, so
      // the retracted boundary is where this view's branch roots, and `foldBranches` renders it
      // as the `[retracted by X]` placeholder (spec §4: grouped through the retracted target,
      // never re-parented onto the thread root).
      //
      // THIS IS A PRESENTATION BOUNDARY, NOT A DIFFERENT TRUTH. Under `showDeleted` the retracted
      // row IS present and — since references are read BY NAME and survive the tombstone
      // (comments.ts `referenceOf`, spec §3.1) — the walk continues THROUGH it to the true root,
      // which is what the butler's envelope fold derives for routing. The two folds agree on the
      // record; they differ only in what a default view chooses to draw. Before the by-name fix
      // a retracted turn's reference was unreadable in EVERY view, so the showDeleted fold rooted
      // at the tombstone too, and routing and reading genuinely disagreed
      // (tools/butler/test/branch-routing.test.ts, "a reply targeting a RETRACTED turn").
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
