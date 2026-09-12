import { beforeEach, expect, test } from "vitest";
import {
  addMark, apply, arrayStore, createAllocator, marker, text, tx, spliceAt, materialize, isDeleted, authorOf, deleterOf,
  positionIdAt, attributesAt, type Doc, type PositionId, type Allocator,
} from "@zettel/model";
import { registerCommentIsland, type CommentProps } from "@zettel/island-comment";
import { readThreads, buildRetractThread, buildComment, buildRecordThread, buildResolve } from "./comments.js";
import {
  buildSuggestion, buildAccept, buildReject, ProposalRefusedError, SUGGEST_INSERT_MARK, SUGGEST_DELETE_MARK,
} from "./proposals.js";

registerCommentIsland();
const STALE = "accept: this proposal is stale — the wording has changed since it was suggested. Reject it or request a new suggestion. Nothing was written.";

// One paragraph: marker at 0, "the quick brown fox" at 1..20. Same allocator returned, same
// reason question-ruling.test.ts's seed returns its own: a second createAllocator for one
// agent would restart at counter 0 and collide.
// ONE allocator per seat per test (beforeEach clears): a second createAllocator for a seat that already
// minted here would restart at counter 0 and collide with those ids.
const allocs = new Map<string, Allocator>();
const allocFor = (seat: string): Allocator => { let a = allocs.get(seat); if (a === undefined) { a = createAllocator(seat); allocs.set(seat, a); } return a; };
beforeEach(() => allocs.clear());

const seed = (agent = "julian"): { doc: Doc; alloc: Allocator; from: number; to: number } => {
  const alloc = allocFor(agent);
  const m = alloc.alloc(1)[0]!;
  const t = alloc.alloc(19)[0]!;
  const doc: Doc = { store: arrayStore([marker(m, "paragraph"), text(t, "the quick brown fox")]), markOps: [], unplaced: new Map() };
  return { doc, alloc, from: 1, to: 20 };
};
const suggest = (doc: Doc, from: number, to: number, newText: string, note?: string) => {
  const agent = allocFor("cc/bot");
  const r = buildSuggestion(doc, "cc/bot", agent, from, to, newText, note);
  return { ...r, after: apply(doc, r.txn), agent };
};
const decide = (doc: Doc, seat: string, handle: string, verb: "accept" | "reject") => {
  const alloc = allocFor(seat);
  const txn = (verb === "accept" ? buildAccept : buildReject)(doc, seat, alloc, handle);
  return { txn, after: apply(doc, txn) };
};
const claimsFor = (doc: Doc, handle: string) =>
  doc.markOps.filter((op) => (op.type === SUGGEST_INSERT_MARK || op.type === SUGGEST_DELETE_MARK) && String(op.value) === handle);

test("suggest files marked inserts, marked removes, a thread with the proposal prop, and NO delete (spec §3.1)", () => {
  const { doc, from, to } = seed();
  const { txn, handle, hunks, after } = suggest(doc, from, to, "the slow brown pug", "tighter");
  expect(txn.ops.some((op) => op.op === "splice" && op.deleteIds.length > 0)).toBe(false);
  expect(hunks).toEqual([{ deleted: "quick", inserted: "slow" }, { deleted: "fox", inserted: "pug" }]);
  // Old then new, in the sequence (the reading order §3.1 fixes). `materialize` renders the
  // marker as one space, hence the slice(1) every assertion in this file uses.
  expect(materialize(after).slice(1)).toBe("the quickslow brown foxpug");
  const thread = readThreads(after).find((t) => t.handle === handle)!;
  expect(thread.proposal).toMatchObject({ status: "open", survives: true });
  expect(thread.proposal!.deletes.map((s) => s.text)).toEqual(["quick", "fox"]);
  expect(thread.proposal!.inserts.map((s) => s.text)).toEqual(["slow", "pug"]);
  expect(thread.replies.map((r) => r.text)).toEqual(["tighter"]);
  // The unchanged middle keeps its author; the inserted words are the agent's.
  const full = materialize(after);
  expect(authorOf(positionIdAt(after, full.indexOf("brown")))).toBe("julian");
  expect(authorOf(positionIdAt(after, full.indexOf("slow")))).toBe("cc/bot");
  // Paint: attributesAt sees both marks valued with the handle.
  expect(attributesAt(after, full.indexOf("quick"))[SUGGEST_DELETE_MARK]).toBe(handle);
  expect(attributesAt(after, full.indexOf("slow"))[SUGGEST_INSERT_MARK]).toBe(handle);
});

test("suggest with no note files a thread with zero replies", () => {
  const { doc, from, to } = seed();
  const { handle, after } = suggest(doc, from, to, "the quick brown cat");
  expect(readThreads(after).find((t) => t.handle === handle)!.replies).toEqual([]);
});

test("suggest refuses an unchanged text before minting", () => {
  const { doc, from, to } = seed();
  expect(() => buildSuggestion(doc, "cc/bot", allocFor("cc/bot"), from, to, "the quick brown fox"))
    .toThrow(ProposalRefusedError);
});

test("accept: the block reads as proposed, authorship is exact, no live claim names the handle (spec §3.2)", () => {
  const { doc, from, to } = seed();
  const { handle, after: proposed } = suggest(doc, from, to, "the slow brown pug");
  const { after } = decide(proposed, "julian", handle, "accept");
  const full = materialize(after);
  expect(full.slice(1)).toBe("the slow brown pug");
  expect(authorOf(positionIdAt(after, full.indexOf("slow")))).toBe("cc/bot");
  const quickId = positionIdAt(proposed, materialize(proposed).indexOf("quick"));
  expect(isDeleted(after, quickId)).toBe(true);
  expect(deleterOf(after, quickId)).toBe("julian");
  expect(claimsFor(after, handle).filter((op) => op.action === "add").length).toBeGreaterThan(0); // history keeps the adds
  const thread = readThreads(after).find((t) => t.handle === handle)!;
  expect(thread.proposal).toMatchObject({ status: "accepted", decidedBy: "julian", survives: true, inserts: [], deletes: [] });
});

test("reject: the block reads as before, the agent's words are tombstoned under the decider", () => {
  const { doc, from, to } = seed();
  const { handle, after: proposed } = suggest(doc, from, to, "the slow brown pug");
  const { after } = decide(proposed, "julian", handle, "reject");
  expect(materialize(after).slice(1)).toBe("the quick brown fox");
  const slowId = positionIdAt(proposed, materialize(proposed).indexOf("slow"));
  expect(deleterOf(after, slowId)).toBe("julian");
  const thread = readThreads(after).find((t) => t.handle === handle)!;
  expect(thread.proposal).toMatchObject({ status: "rejected", decidedBy: "julian", survives: true, inserts: [], deletes: [] });
});

test("a second decision refuses by name and writes nothing (spec §3.4)", () => {
  const { doc, from, to } = seed();
  const { handle, after: proposed } = suggest(doc, from, to, "the slow brown pug");
  const { after } = decide(proposed, "julian", handle, "accept");
  expect(() => buildAccept(after, "julian", allocFor("julian"), handle)).toThrow(/already accepted by julian/);
  expect(() => buildReject(after, "julian", allocFor("julian"), handle)).toThrow(/already accepted by julian/);
});

test("accept on a plain comment thread refuses: not a proposal", () => {
  const { doc, alloc } = seed();
  const comment = buildComment(doc, "julian", alloc, 1, 4);
  const after = apply(doc, comment.txn);
  expect(() => buildAccept(after, "julian", alloc, comment.handle)).toThrow(/is a comment, not a proposal/);
  expect(() => buildReject(after, "julian", alloc, comment.handle)).toThrow(/is a comment, not a proposal/);
});

test("accept on a RESOLVED proposal lands without reopening it (spec §3.7: two state machines)", () => {
  const { doc, from, to } = seed();
  const { handle, after: proposed } = suggest(doc, from, to, "the slow brown pug");
  const julian = allocFor("julian");
  const resolved = apply(proposed, buildResolve(proposed, "julian", julian, handle));
  const open = readThreads(resolved).find((t) => t.handle === handle)!;
  expect(open.resolved).toBe(true);
  expect(open.proposal!.status).toBe("open"); // resolve did not decide
  expect(open.proposal!.inserts.length).toBeGreaterThan(0); // still painting
  const decided = apply(resolved, buildAccept(resolved, "julian", julian, handle));
  const t = readThreads(decided).find((x) => x.handle === handle)!;
  expect(t.resolved).toBe(true); // deciding did not reopen
  expect(t.proposal!.status).toBe("accepted");
});

test("a human word inside the INSERT span makes Accept stale; the agent's own Reject preserves it", () => {
  const { doc, from, to } = seed();
  const { handle, after: proposed } = suggest(doc, from, to, "the slow brown pug");
  const julian = allocFor("julian");
  const at = materialize(proposed).indexOf("slow") + 2; // inside "slow"
  const typed = apply(proposed, tx({ origin: "type", agent: "julian" }, spliceAt(proposed, at, 0, [text(julian.alloc(2)[0]!, "XY")])));
  expect(materialize(typed)).toContain("slXYow");
  expect(() => decide(typed, "julian", handle, "accept")).toThrow(new ProposalRefusedError(STALE));
  const rejected = decide(typed, "cc/bot", handle, "reject");
  const bid = rejected.txn.ops.find((op) => op.op === "splice");
  expect(bid !== undefined && bid.op === "splice" && bid.deleteIds.every((id) => id.agent === "cc/bot")).toBe(true); // the agent's bid names only its own atoms
  expect(materialize(rejected.after).slice(1)).toBe("the quickXY brown fox");
});

test("a human word inside the DELETE span makes Accept stale and survives Reject", () => {
  const { doc, from, to } = seed();
  const { handle, after: proposed } = suggest(doc, from, to, "the slow brown pug");
  const julian = allocFor("julian");
  const at = materialize(proposed).indexOf("quick") + 2;
  const typed = apply(proposed, tx({ origin: "type", agent: "julian" }, spliceAt(proposed, at, 0, [text(julian.alloc(2)[0]!, "XY")])));
  expect(() => decide(typed, "julian", handle, "accept")).toThrow(new ProposalRefusedError(STALE));
  expect(materialize(decide(typed, "julian", handle, "reject").after).slice(1)).toBe("the quXYick brown fox");
});

test("marked text hand-deleted before the decision makes Accept stale before allocating", () => {
  const { doc, from, to } = seed();
  const { handle, after: proposed } = suggest(doc, from, to, "the slow brown pug");
  const julian = allocFor("julian");
  const q = materialize(proposed).indexOf("quick");
  const cut = apply(proposed, tx({ origin: "cut", agent: "julian" }, spliceAt(proposed, q, 5, undefined, undefined, undefined, julian.alloc(1)[0]!)));
  const neverAllocate: Allocator = { ...julian, alloc: () => { throw new Error("must not mint"); } };
  expect(() => buildAccept(cut, "julian", neverAllocate, handle)).toThrow(new ProposalRefusedError(STALE));
  expect(materialize(decide(cut, "julian", handle, "reject").after).slice(1)).toBe("the  brown fox");
});

test("TWO DECISIONS (spec §3.6): accept and reject from two replicas converge to neither text, status = pidCompare winner, survives = false", () => {
  const { doc, from, to } = seed();
  const { handle, after: proposed } = suggest(doc, from, to, "the slow brown pug");
  const accept = buildAccept(proposed, "julian", allocFor("julian"), handle);
  const reject = buildReject(proposed, "nik", allocFor("nik"), handle);
  const ar = apply(apply(proposed, accept), reject);
  const ra = apply(apply(proposed, reject), accept);
  expect(materialize(ar)).toBe(materialize(ra));
  expect(materialize(ar).slice(1)).toBe("the  brown ");
  const quickId = positionIdAt(proposed, materialize(proposed).indexOf("quick"));
  const slowId = positionIdAt(proposed, materialize(proposed).indexOf("slow"));
  expect(deleterOf(ar, quickId)).toBe("julian");
  expect(deleterOf(ar, slowId)).toBe("nik");
  for (const d of [ar, ra]) {
    const p = readThreads(d).find((t) => t.handle === handle)!.proposal!;
    expect(p.status).toBe("rejected"); // "nik" sorts above "julian"
    expect(p.decidedBy).toBe("nik");
    expect(p.survives).toBe(false);
    expect(p.inserts).toEqual([]); expect(p.deletes).toEqual([]);
  }
  // Control: one decision alone survives.
  expect(readThreads(apply(proposed, accept)).find((t) => t.handle === handle)!.proposal!.survives).toBe(true);
});

test("retract refuses an OPEN proposal and points at reject; a decided one retracts (spec §3.7)", () => {
  const { doc, from, to } = seed();
  const { handle, after: proposed } = suggest(doc, from, to, "the slow brown pug");
  expect(() => buildRetractThread(proposed, "cc/bot", allocFor("cc/bot"), handle)).toThrow(/reject/);
  const { after } = decide(proposed, "julian", handle, "reject");
  expect(() => buildRetractThread(after, "cc/bot", allocFor("cc/bot"), handle)).not.toThrow();
});

test("a linked suggestion creates a real reply in the existing conversation and preserves the link through a decision", () => {
  const { doc, alloc, from, to } = seed();
  const opened = buildComment(doc, "julian", alloc, from, to);
  const parent = apply(doc, opened.txn);
  const built = buildSuggestion(parent, "cc/bot", allocFor("cc/bot"), from, to, "the slow brown fox", "More precise", { thread: opened.handle });
  const proposed = apply(parent, built.txn);
  const rows = readThreads(proposed);
  const reply = rows.find((t) => t.handle === opened.handle)!.replies[0]!;
  const link = { thread: opened.handle, reply: reply.handle };
  expect(reply.text).toBe("More precise");
  expect(rows.find((t) => t.handle === built.handle)!.replies).toHaveLength(0);
  expect(rows.find((t) => t.handle === built.handle)!.proposal?.conversation).toEqual(link);
  const accepted = decide(proposed, "julian", built.handle, "accept").after;
  expect(readThreads(accepted).find((t) => t.handle === built.handle)!.proposal?.conversation).toEqual(link);
  expect(() => buildSuggestion(parent, "cc/bot", allocFor("cc/bot"), from, to, "the slow brown fox", "More precise",
    { thread: opened.handle, replyTo: built.handle })).toThrow(/names no reply/);
  const retracted = apply(parent, buildRetractThread(parent, "julian", alloc, opened.handle));
  expect(() => buildSuggestion(retracted, "cc/bot", allocFor("cc/bot"), from, to, "the slow brown fox", undefined,
    { thread: opened.handle })).toThrow(/live ordinary thread/);
  const recordThread = buildRecordThread(doc, "julian", alloc);
  const recordParent = apply(doc, recordThread.txn);
  const recordRetracted = apply(recordParent, buildRetractThread(recordParent, "julian", alloc, recordThread.handle));
  expect(() => buildSuggestion(recordRetracted, "cc/bot", allocFor("cc/bot"), from, to, "the slow brown fox", undefined,
    { thread: recordThread.handle })).toThrow(/live ordinary thread/);
});

test("clean versions isolate overlapping proposals and preserve human text inside both marked spans", async () => {
  const { readProposalVersions, proposalInsertions } = await import("./proposals.js");
  const { doc, from, to } = seed();
  const a = suggest(doc, from, to, "the slow brown fox");
  const b = buildSuggestion(doc, "other", allocFor("other"), from, to, "the quick brown pug");
  const together = apply(a.after, b.txn);
  const rows = readThreads(together);
  expect(readProposalVersions(together, rows).get(a.handle))
    .toEqual({ original: "the quick brown fox", proposed: "the slow brown fox" });
  expect(readProposalVersions(together, rows).get(b.handle))
    .toEqual({ original: "the quick brown fox", proposed: "the quick brown pug" });
  for (const kind of ["inserts", "deletes"] as const) {
    const span = rows.find((t) => t.handle === a.handle)!.proposal![kind][0]!;
    const at = span.from + 1;
    const current = apply(together, tx({ agent: "julian", origin: "test" }, spliceAt(together, at, 0, [text(allocFor("julian").alloc(5)[0]!, "HUMAN")])));
    const threads = readThreads(current);
    const versions = readProposalVersions(current, threads).get(a.handle)!;
    expect(versions.original).toContain("HUMAN");
    expect(versions.proposed).toContain("HUMAN");
    expect(proposalInsertions(current, threads).some((s) => s.from <= at && s.to > at)).toBe(false);
  }
});

test("suggest refuses a rendered marker before allocating, using the effective block kind", () => {
  const { doc, alloc, from, to } = seed();
  const converted = apply(doc, tx({ agent: "julian", origin: "test" }, addMark(doc, 0, 1, "blockType", alloc.alloc(1)[0]!, "list-item")));
  const neverAllocate: Allocator = { ...allocFor("cc/bot"), alloc: () => { throw new Error("must not mint"); } };
  expect(() => buildSuggestion(converted, "cc/bot", neverAllocate, from, to, "  - new words"))
    .toThrow(/list-item.*Pass the text only/);
  expect(() => suggest(converted, from, to, "new words")).not.toThrow();
  // Punctuation in plain prose, and a negative number in a list, are not rendered markers.
  expect(() => suggest(doc, from, to, "- literal prose")).not.toThrow();
  expect(() => suggest(converted, from, to, "-5 degrees")).not.toThrow();
});

// Attach uses the existing boundary; allocator identity owns both that boundary and the edit.
test("attach validates live reply ownership and incompatible options before allocating", async () => {
  const { buildReplyRich, buildRetractReply } = await import("./comments.js");
  const { serializePositionId, pid } = await import("@zettel/model");
  const { doc, alloc, from, to } = seed();
  const opened = buildComment(doc, "julian", alloc, from, to);
  let current = apply(doc, opened.txn);
  current = apply(current, buildReplyRich(current, "metadata-only", allocFor("cc/bot"), opened.handle, [{ text: "One answer", spans: [] }]));
  const target = readThreads(current)[0]!.replies[0]!;
  expect(target.author).toBe("cc/bot");
  const other = buildComment(current, "julian", alloc, from, to);
  current = apply(current, other.txn);
  const dead = apply(current, buildRetractReply(current, "cc/bot", allocFor("cc/bot"), opened.handle, target.handle));
  const attempts = [
    { name: "missing", doc: current, thread: opened.handle, attach: serializePositionId(pid("cc/bot", 99999)), seat: "cc/bot", error: /live reply/ },
    { name: "deleted", doc: dead, thread: opened.handle, attach: target.handle, seat: "cc/bot", error: /live reply/ },
    { name: "other thread", doc: current, thread: other.handle, attach: target.handle, seat: "cc/bot", error: /live reply/ },
    { name: "not author", doc: current, thread: opened.handle, attach: target.handle, seat: "other", error: /only the reply's author/ },
    { name: "note", doc: current, thread: opened.handle, attach: target.handle, seat: "cc/bot", note: "", error: /cannot be combined/ },
    { name: "replyTo", doc: current, thread: opened.handle, attach: target.handle, seat: "cc/bot", replyTo: target.handle, error: /cannot be combined/ },
  ];
  for (const attempt of attempts) {
    const snapshot = JSON.stringify(attempt.doc);
    const neverAllocate = { ...allocFor(attempt.seat), alloc: () => { throw new Error("must not mint"); } };
    expect(() => buildSuggestion(attempt.doc, "cc/bot", neverAllocate, from, to, "new words", attempt.note,
      { thread: attempt.thread, attach: attempt.attach, ...(attempt.replyTo === undefined ? {} : { replyTo: attempt.replyTo }) }), attempt.name).toThrow(attempt.error);
    expect(JSON.stringify(attempt.doc), attempt.name).toBe(snapshot);
  }
  expect(() => buildSuggestion(current, "metadata-only", allocFor("cc/bot"), from, to, "new words", undefined,
    { thread: opened.handle, attach: target.handle })).not.toThrow();
});

for (const note of [undefined, "", "  \n "]) test(`row 121: a conversation without attach refuses empty note ${JSON.stringify(note)} before allocating`, () => {
  const { doc, alloc, from, to } = seed();
  const parent = buildComment(doc, "julian", alloc, from, to);
  const current = apply(doc, parent.txn);
  const neverAllocate: Allocator = { ...allocFor("cc/bot"), alloc: () => { throw new Error("allocated before refusal"); } };
  expect(() => buildSuggestion(current, "cc/bot", neverAllocate, from, to, "the slow brown fox", note,
    { thread: parent.handle })).toThrow(/suggest:.*attach.*non-empty note.*Nothing was written\./);
});

test("another pending proposal does not make unedited wording stale", () => {
  const { doc, from, to } = seed();
  const first = suggest(doc, from, to, "the slow brown fox");
  const second = buildSuggestion(doc, "other", allocFor("other"), from, to, "the quick brown pug");
  const together = apply(first.after, second.txn);
  const accepted = decide(together, "julian", first.handle, "accept").after;
  expect(readThreads(accepted).find(t => t.handle === first.handle)!.proposal!.status).toBe("accepted");
  expect(() => decide(accepted, "julian", second.handle, "accept")).toThrow(new ProposalRefusedError(STALE));
});
