import { test } from "node:test";
import assert from "node:assert/strict";
import { doc, marker, pid, serialize, text } from "@zettel/model";
import { registerCommentIsland } from "@zettel/island-comment";
import { readThreads } from "@zettel/marginalia";
import { Client } from "../../collab-proto/src/client-core.ts";
import { branchRootFor } from "../src/branch-root.ts";

// Review finding on Task 10 (reply-branches slice, 2026-08-21): `branchRootFor` had zero direct
// test coverage -- every existing suite exercised it only through hand-constructed `branch`
// values on the OTHER side of the wire (butler broadcast tests, agent-work derivation tests, pane
// DOM tests), never through the CLI's own resolution. This file drives the extracted function
// itself against real `Client`-built docs, the same fixture idiom `reply-branches.test.ts` and
// `reply-branches-render.test.ts` already use in this package.
//
// RED-first was proven by hand (not encoded as a self-mutating test): with
// `if (branch.turns.some((turn) => turn.reply.handle === replyHandle)) return branch.rootHandle;`
// temporarily changed to `return replyHandle;` (returning the LEAF instead of the root), test 1
// below failed with `r2 !== r0`, then the file was restored byte-for-byte from git before this
// suite was run for real. See the Task 10 fix report for the exact command sequence.

registerCommentIsland();

const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), "Shared record")));

const threadOf = (c: Client, handle: string) =>
  readThreads(c.doc, { showDeleted: true }).find((t) => t.handle === handle)!;

test("1: a wake answered into a multi-turn branch resolves to the branch ROOT, not the answered leaf turn", () => {
  const c = new Client("julian", base);
  const { handle: threadHandle } = c.comment(1, 7, "test", 100);
  c.replyMarkdown(threadHandle, "root turn", "test", 101); // r0: referenceless
  const r0 = readThreads(c.doc, { showDeleted: true })[0]!.replies[0]!.handle;
  c.replyMarkdown(threadHandle, "first follow-up", "test", 102, [], r0); // r1: answers r0
  const r1 = readThreads(c.doc, { showDeleted: true })[0]!.replies[1]!.handle;
  c.replyMarkdown(threadHandle, "second follow-up", "test", 103, [], r1); // r2: answers r1 (deep)
  const r2 = readThreads(c.doc, { showDeleted: true })[0]!.replies[2]!.handle;

  const thread = threadOf(c, threadHandle);
  assert.equal(thread.replies.length, 3, "fixture sanity: three live turns, one branch");

  // The wake that woke this seat named r2 -- the DEEPEST turn, two hops from the root -- exactly
  // the shape `printWake`/`cmdAttend`'s pickup hand `branchRootFor`: whichever turn's own marker
  // the wake txn minted, never necessarily the root.
  assert.equal(branchRootFor(c.doc, threadHandle, r2), r0, "the branch root, not the answered leaf");
  // The intermediate turn resolves the same way -- root resolution is not "one hop up".
  assert.equal(branchRootFor(c.doc, threadHandle, r1), r0);
  // And the root resolves to itself.
  assert.equal(branchRootFor(c.doc, threadHandle, r0), r0);
});

test("2: a top-level referenceless reply resolves to its own handle (branch-of-one)", () => {
  const c = new Client("julian", base);
  const { handle: threadHandle } = c.comment(1, 7, "test", 100);
  c.replyMarkdown(threadHandle, "no reference at all", "test", 101);
  const r0 = readThreads(c.doc, { showDeleted: true })[0]!.replies[0]!.handle;

  const thread = threadOf(c, threadHandle);
  assert.equal(thread.replies.some((r) => r.inReplyTo !== undefined), false, "fixture sanity: referenceless");

  // `foldBranches` roots a referenceless reply at ITSELF (branch-of-one) -- this must not read as
  // "no branch" and fall through to null; a branch of one member is still a branch.
  assert.equal(branchRootFor(c.doc, threadHandle, r0), r0);
});

test("3: replyHandle === null (a thread-level wake with no reply marker) resolves to no branch", () => {
  const c = new Client("julian", base);
  // A bare `comment` with no body text -- the CLI's own `cmdComment` mints only the anchor in
  // this case (index.ts: `textArg ? c.replyMarkdown(...) : null`), so a REAL wake from this file
  // has no reply marker of its own at all, matching what `wakeContextFromFile` hands in here.
  const { handle: threadHandle } = c.comment(1, 7, "test", 100);

  assert.equal(branchRootFor(c.doc, threadHandle, null), null);
});

test("4: an unknown handle -- never minted in this thread at all -- resolves to no branch, not a throw", () => {
  const c = new Client("julian", base);
  const { handle: threadHandle } = c.comment(1, 7, "test", 100);
  c.replyMarkdown(threadHandle, "root turn", "test", 101);

  // Well-formed (a real position id shape), but names no boundary this thread's fold ever
  // produced -- a stale or foreign reference, the same "quarantine, never guess" shape
  // `branches.ts`'s own `rootOf` documents for a missing carrier.
  const forged = "999999.anVsaWFu";
  assert.equal(branchRootFor(c.doc, threadHandle, forged), null);
});

test("5: an unknown thread handle resolves to no branch, not a throw", () => {
  const c = new Client("julian", base);
  const { handle: threadHandle } = c.comment(1, 7, "test", 100);
  c.replyMarkdown(threadHandle, "root turn", "test", 101);
  const r0 = readThreads(c.doc, { showDeleted: true })[0]!.replies[0]!.handle;

  assert.equal(branchRootFor(c.doc, "999999.anVsaWFu", r0), null);
});
