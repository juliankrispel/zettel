// B-G4 (spec §6): the identical conversation written into a PLACED and an UNPLACED thread reads
// back deep-equal branch rows. Storage is the ONLY variable — the probe's founding pattern.
// The conversation includes: root, a two-turn branch (second turn carrying an INLINE MARK — the
// one-plain-reply gate is green against both known builder defects and does not count, per the
// island-lookup lesson), a second branch that itself carries a retracted target (a later turn
// referencing a since-retracted sibling), and a forged missing reference minted the way a
// hostile/foreign writer could, bypassing every builder.
//
// placedFixture()/unplacedFixture() are copied VERBATIM from unplaced-threads.test.ts (same
// THREAD id, same prose, same anchor) — this gate's whole point is that storage is the only
// variable, so the fixture vocabulary must be the SAME vocabulary that vocabulary's own gates use.
import { test, expect, beforeAll } from "vitest";
import {
  anchorAt, apply, createAllocator, doc as mkDoc, emptyDoc, marker, pid, serializePositionId, text, tx,
  type Doc, type MarkOp,
} from "@zettel/model";
import { commentThreadIsland, registerCommentIsland } from "@zettel/island-comment";
import {
  COMMENT_MARK, MARGINALIA, buildReply, buildReplyRich, buildRetractReply, readThreads, type ReplyInputBlock,
} from "./comments.js";
import { foldBranches, branchMembers } from "./branches.js";
import { mintRawInReplyTo } from "./branches-fixture.js";

beforeAll(() => registerCommentIsland());

// ---- the two fixtures, copied verbatim from unplaced-threads.test.ts -------------------------

const THREAD = pid("t", 0);
const HANDLE = serializePositionId(THREAD);
const ANCHOR_ID = pid("k", 0);

// " hello world" split as marker(a,0)="hello"'s marker, text(a,1)="hello", marker(b,0)="world"'s
// marker, text(b,1)="world" — 12 positions, 0..11. The anchor covers "hello" at [1, 6) in BOTH
// fixtures: prose is what the anchor points at, and prose is identical between the two forms.
const prose = (): Doc => mkDoc(
  marker(pid("a", 0), "paragraph"), text(pid("a", 1), "hello"),
  marker(pid("b", 0), "paragraph"), text(pid("b", 1), "world"),
);

const anchorOp = (d: Doc): MarkOp => ({
  id: ANCHOR_ID, type: COMMENT_MARK, action: "add",
  start: anchorAt(d, 1, "before"), end: anchorAt(d, 6, "after"), value: HANDLE,
});

/** TODAY: the thread occupies two positions at the document's end (region marker + island). */
const placedFixture = (): Doc => {
  const base = mkDoc(
    marker(pid("a", 0), "paragraph"), text(pid("a", 1), "hello"),
    marker(pid("b", 0), "paragraph"), text(pid("b", 1), "world"),
    marker(pid("m", 0), MARGINALIA),
    commentThreadIsland(THREAD, mkDoc()),
  );
  return { ...base, markOps: [anchorOp(base)] };
};

/** PROPOSED: the same thread, in the doc-level collection. The body sequence is pure prose. */
const unplacedFixture = (): Doc => {
  const base = prose();
  const withMark: Doc = { ...base, markOps: [anchorOp(base)] };
  return apply(withMark, tx({ origin: "test", agent: "t" }, { op: "island-file", island: commentThreadIsland(THREAD, mkDoc()) }));
};

/** RECORD-SCOPED: the same conversation in a thread with no anchor at all (record-scoped-threads G9). */
const recordFixture = (): Doc => {
  const d = prose();
  const island = commentThreadIsland(THREAD, emptyDoc(), { scope: "record" });
  return apply(d, tx({ origin: "comment", agent: "t" }, { op: "island-file", island }));
};

// ---- the scripted conversation, identical for both storage forms ------------------------------

// A trailing retraction can leave later appends physically ahead of the tombstone it retracted
// (spliceAt inserts at the LIVE end, and a dead run contributes no live width) — so "the reply
// just minted" is never safe to find by array position. Diffing the handle SET before/after is
// order-blind and finds the one genuinely new handle regardless of where the walk puts it.
const repliesOf = (d: Doc): readonly { readonly handle: string }[] =>
  readThreads(d, { showDeleted: true }).find((x) => x.handle === HANDLE)?.replies ?? [];

/** One reply turn: applies the builder's transaction, then reads the newly-minted handle back. */
const turn = (d: Doc, agent: string, alloc: ReturnType<typeof createAllocator>, body: string, replyTo?: string): { d: Doc; handle: string } => {
  const before = new Set(repliesOf(d).map((r) => r.handle));
  const next = apply(d, buildReply(d, agent, alloc, HANDLE, body, replyTo));
  const added = repliesOf(next).find((r) => !before.has(r.handle))!;
  return { d: next, handle: added.handle };
};

/** Same, but through buildReplyRich — used once, for the turn that must carry an inline mark. */
const turnRich = (
  d: Doc, agent: string, alloc: ReturnType<typeof createAllocator>, paras: readonly ReplyInputBlock[], replyTo?: string,
): { d: Doc; handle: string } => {
  const before = new Set(repliesOf(d).map((r) => r.handle));
  const next = apply(d, buildReplyRich(d, agent, alloc, HANDLE, paras, replyTo));
  const added = repliesOf(next).find((r) => !before.has(r.handle))!;
  return { d: next, handle: added.handle };
};

/**
 * Same agents, same counters, same text, same spans, same replyTo values, applied in the same
 * order — regardless of which fixture it lands on. This is the whole test: storage is the only
 * variable, so the SAME script must be run over both docs, never two hand-written scripts that
 * merely look alike.
 */
const writeConversation = (doc: Doc): Doc => {
  const j = createAllocator("julian", 0);
  const a = createAllocator("advisor/claude", 0);
  let d = doc;

  // root
  let step = turn(d, "julian", j, "root turn"); d = step.d;
  const r0 = step.handle;

  // two-turn branch: turn one plain, turn two carries an INLINE MARK (bold, [0,4))
  step = turn(d, "advisor/claude", a, "branch one, turn one", r0); d = step.d;
  const a1 = step.handle;
  step = turnRich(
    d, "julian", j,
    [{ text: "bold word marks this second turn", spans: [{ type: "bold", from: 0, to: 4 }] }],
    a1,
  );
  d = step.d;

  // second branch, itself carrying a retracted target: a root, a reply, the reply retracted,
  // then a follow-up that references the now-retracted reply (inReplyTo.state === "retracted")
  step = turn(d, "advisor/claude", a, "branch two root"); d = step.d;
  const b0 = step.handle;
  step = turn(d, "julian", j, "branch two, reply to root", b0); d = step.d;
  const b1 = step.handle;
  d = apply(d, buildRetractReply(d, "advisor/claude", a, HANDLE, b1));
  step = turn(d, "julian", j, "branch two, reply to the retracted turn", b1); d = step.d;

  // forged missing reference: a turn no builder ever pointed anywhere, given a raw in-reply-to
  // claim naming a handle this thread never held — the shape a hostile/foreign writer could mint
  // directly, bypassing buildReplyRich's whole-write refusal (B-G12).
  step = turn(d, "advisor/claude", a, "orphan turn, forged reference follows"); d = step.d;
  const e0 = step.handle;
  d = mintRawInReplyTo(d, HANDLE, e0, serializePositionId(pid("nobody", 99)), "mallory");

  return d;
};

// ---- the gate -----------------------------------------------------------------------------

const branchView = (d: Doc) => {
  const t = readThreads(d, { showDeleted: true })[0]!;
  return foldBranches(t).map((b) => ({
    root: b.rootHandle,
    retractedBy: b.rootRetractedBy ?? null,
    turns: b.turns.map((x) => ({ h: x.reply.handle, at: x.pointsAt, ref: x.reply.inReplyTo ?? null })),
    members: branchMembers(t, b),
  }));
};

test("B-G4: branch rows are deep-equal across storage forms", () => {
  const placed = writeConversation(placedFixture());
  const unplaced = writeConversation(unplacedFixture());
  const record = writeConversation(recordFixture());

  const placedThread = readThreads(placed, { showDeleted: true })[0]!;
  const unplacedThread = readThreads(unplaced, { showDeleted: true })[0]!;
  const recordThread = readThreads(record, { showDeleted: true })[0]!;

  // `replies` and `replyBoundaries` compare deep-equal across all three forms -- the ONE known
  // difference (`scope`/`anchor`/`anchorText`) lives on the Thread row itself and is never
  // compared here, per the brief: whole-`Thread` equality would fail on that difference alone.
  for (const [name, t] of [["unplaced", unplacedThread], ["record", recordThread]] as const) {
    expect(t.replies, name).toEqual(placedThread.replies);
    expect(t.replyBoundaries, name).toEqual(placedThread.replyBoundaries);
  }

  // `foldBranches`/`branchMembers` (branchView folds both in, plus each turn's `inReplyTo`).
  const placedView = branchView(placed);
  for (const [name, d] of [["unplaced", unplaced], ["record", record]] as const) {
    expect(branchView(d), name).toEqual(placedView);
  }
});
