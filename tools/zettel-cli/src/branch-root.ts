import type { Doc } from "@zettel/model";
import { readThreads, foldBranches } from "@zettel/marginalia";

// Resolves a wake's reply= address to the branch it belongs to's ROOT (reply-branches slice, Task
// 10): `markWorking`'s branch claim has to name the root, not the turn that happened to summon
// this wake, so a spinner placed on ANY turn in the branch lands on the same row no matter which
// member's mention woke this seat -- `foldBranches`'s own `rootHandle` is exactly that identity.
// A referenceless (top-level) reply is a branch of ONE: `foldBranches` roots every reply at
// itself when it carries no reference, so `branch.rootHandle === replyHandle` still matches on
// the very first iteration and this returns that reply's own handle, not null.
//
// `null` fires in exactly two cases, both "nothing to resolve" rather than "found no branch":
// `replyHandle === null` (a thread-level wake with no reply marker of its own at all -- e.g. a
// bare `comment` with no body text, which mints an anchor and no turn), or a handle `foldBranches`
// never produced for this thread at all (the thread does not exist under `threadHandle`, or the
// handle names something this fold never saw -- a stale reference, a foreign handle). Every
// EXTANT reply in a real thread resolves to SOME root; there is no third "found the reply but it
// has no branch" case, because branch-of-one is still a branch.
//
// Extracted to its own module (2026-08-21, review finding on Task 10) so it can be imported and
// unit-tested directly: `index.ts` is a script, not a library -- its top level parses `argv` and
// can `process.exit` on load, so no other test in this suite imports functions out of it, and this
// one should not have been the first to try. `branch-root.test.ts` covers the three cases above
// directly; `branch-root-working-claim.test.ts` proves the wiring into a real `POST /working` body
// end to end through `watch --next`.
export const branchRootFor = (doc: Doc, threadHandle: string, replyHandle: string | null): string | null => {
  if (replyHandle === null) return null;
  const thread = readThreads(doc, { showDeleted: true }).find((t) => t.handle === threadHandle);
  if (thread === undefined) return null;
  for (const branch of foldBranches(thread)) {
    if (branch.rootHandle === replyHandle) return branch.rootHandle;
    if (branch.turns.some((turn) => turn.reply.handle === replyHandle)) return branch.rootHandle;
  }
  return null;
};
