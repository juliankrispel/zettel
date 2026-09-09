// @vitest-environment jsdom
import { afterEach, expect, test } from "vitest";
import { apply, createAllocator, doc, marker, materialize, pid, text, type Doc } from "@zettel/model";
import { buildComment, buildRecordThread, buildReplyRich, buildResolve, readThreads } from "@zettel/marginalia";
import { registerCommentIsland } from "@zettel/island-comment";
import { unansweredFor } from "../../../../zettel-cli/src/unanswered.ts";
import { classFor } from "../../thread-class.ts";
import { conversationsOnPassage, contextOf, passageRowsOf } from "./passage.ts";

// Without this every thread reads back with `replies: []` -- no throw, and every assertion below
// would pass while measuring nothing.
registerCommentIsland();

afterEach(() => { document.body.replaceChildren(); });

const PROSE = "Insulin is a peptide hormone. Treatment requires care.";

// OFFSETS ARE DOC OFFSETS, NOT STRING INDICES, and the difference is exactly one here: the
// paragraph MARKER occupies offset 0, so `materialize` of this doc is
// " Insulin is a peptide hormone. Treatment requires care." -- measured, not assumed. "peptide
// hormone" is therefore 14..29 and "Treatment" is 31..40. (The plan's brief said 11..26 and
// 29..38, which are the string indices minus the marker; 11..26 anchors " a peptide horm".)
const PEPTIDE_HORMONE = { from: 14, to: 29 } as const;
const TREATMENT = { from: 31, to: 40 } as const;

/** Two conversations on the SAME range, and a third somewhere else. */
const seeded = () => {
  const nik = createAllocator("nik", 100);
  let current: Doc = doc(marker(pid("seed", 0), "paragraph"), text(pid("seed", 1), PROSE));
  const a = buildComment(current, nik.agent, nik, PEPTIDE_HORMONE.from, PEPTIDE_HORMONE.to);
  current = apply(current, a.txn);
  const b = buildComment(current, nik.agent, nik, PEPTIDE_HORMONE.from, PEPTIDE_HORMONE.to);
  current = apply(current, b.txn);
  const other = buildComment(current, nik.agent, nik, TREATMENT.from, TREATMENT.to);
  current = apply(current, other.txn);
  return { nik, current, a: a.handle, b: b.handle, other: other.handle };
};

/** An editor host whose one span carries `handles`, the way `buildClassAt` merges them live. */
const hostWith = (handles: readonly string[]): HTMLElement => {
  const host = document.body.appendChild(document.createElement("div"));
  host.id = "editor";
  const span = host.appendChild(document.createElement("span"));
  span.className = ["zthread", ...handles.map((h) => classFor(h).split(" ")[1]!)].join(" ");
  span.append(document.createTextNode("peptide hormone"));
  return host;
};

test("a passage's conversations are every live thread on its span, in document order", () => {
  const { current, a, b } = seeded();
  const found = conversationsOnPassage(hostWith([a, b]), current, a);
  expect(found.map((t) => t.handle)).toEqual([a, b]);
});

test("a thread on a DIFFERENT span is not on this passage", () => {
  const { current, a, b, other } = seeded();
  // The fixture is only worth anything if `other` is a live thread the record really holds --
  // otherwise "not on this passage" would hold for a handle that is nowhere at all.
  expect(readThreads(current).map((t) => t.handle)).toContain(other);
  const found = conversationsOnPassage(hostWith([a, b]), current, a);
  expect(found.map((t) => t.handle)).toEqual([a, b]);
  expect(found.map((t) => t.handle)).not.toContain(other);
});

test("with no span in the DOM at all, the addressed thread is what is known", () => {
  const { current, a } = seeded();
  const bare = document.body.appendChild(document.createElement("div"));
  expect(conversationsOnPassage(bare, current, a).map((t) => t.handle)).toEqual([a]);
});

test("a resolved thread on the span is not one of the passage's conversations", () => {
  const { nik, current, a, b } = seeded();
  expect(readThreads(current).map((t) => t.handle)).toContain(b);
  // `buildResolve` (packages/marginalia/src/comments.ts:689) returns a BARE `Transaction`, unlike
  // `buildComment`'s `{ txn, handle }` -- the thread it resolves already has a handle.
  const resolved = apply(current, buildResolve(current, nik.agent, nik, b));
  expect(readThreads(resolved).find((t) => t.handle === b)?.resolved).toBe(true);
  // Both handles are still on the span; only the record's `resolved` decides.
  const host = hostWith([a, b]);
  expect(conversationsOnPassage(host, current, a).map((t) => t.handle)).toEqual([a, b]);
  expect(conversationsOnPassage(host, resolved, a).map((t) => t.handle)).toEqual([a]);
});

test("contextOf gives the sentence around an anchored passage", () => {
  const { current, a } = seeded();
  const thread = readThreads(current).find((t) => t.handle === a)!;
  // The leading space in `before` is the paragraph MARKER, which `materialize` renders as one
  // character at offset 0. It is the pre-existing reading `conversation/mount.ts:81-83` produces
  // today, moved here unchanged.
  expect(contextOf(thread, current)).toEqual({
    before: " Insulin is a ", passage: "peptide hormone", after: ".",
  });
  expect(materialize(current)).toContain(PROSE);
});

test("contextOf on a record-scoped thread is the bare passage, not a crash", () => {
  const nik = createAllocator("nik", 500);
  let current: Doc = doc(marker(pid("seed", 0), "paragraph"), text(pid("seed", 1), PROSE));
  const opened = buildRecordThread(current, nik.agent, nik);
  current = apply(current, opened.txn);
  const thread = readThreads(current).find((t) => t.handle === opened.handle)!;
  expect(thread.scope).toBe("record");
  // Literal "", not `thread.anchorText` -- a record thread's `anchorText` is "" unconditionally,
  // so echoing it back would be an assertion that cannot fail.
  expect(contextOf(thread, current)).toEqual({ before: "", passage: "", after: "" });
  // And the emptiness is the THREAD's, not an empty document's.
  expect(materialize(current)).toContain(PROSE);
});

test("a row names the opening turn's author, its first line, and the turns after it", () => {
  const { nik, current, a } = seeded();
  let next = apply(current, buildReplyRich(current, nik.agent, nik, a,
    [{ text: "What does this mean?\nA second line nobody sees.", spans: [] }]));
  next = apply(next, buildReplyRich(next, nik.agent, nik, a, [{ text: "It is a protein.", spans: [] }]));
  const threads = readThreads(next).filter((t) => t.handle === a);
  const [row] = passageRowsOf(threads, next, "julian");
  expect(row).toEqual({
    handle: a, author: "nik", firstLine: "What does this mean?", replies: 1, owed: false,
  });
});

test("a thread nobody has spoken in yet has no author and no first line", () => {
  const { current, a } = seeded();
  const threads = readThreads(current).filter((t) => t.handle === a);
  const [row] = passageRowsOf(threads, current, "julian");
  expect(row).toMatchObject({ author: "", firstLine: "", replies: 0 });
});

// THE OWED CLAUSE, AND THE ONE THAT DISTINGUISHES IT FROM THE COMPOSER'S. `unansweredFor`
// MEMBERSHIP is what the rest of the page uses (marks.ts:46, page.ts:17) -- a thread this seat is
// involved in where someone else spoke last. The composer's own label reads `.mentioned`, which is
// narrower; a row must not.
test("owed follows unansweredFor membership -- the same treatment the rest of the page uses", () => {
  const { nik, current, a } = seeded();
  let next = apply(current, buildReplyRich(current, nik.agent, nik, a,
    [{ text: "@julian what do you think?", spans: [] }]));
  const threads = readThreads(next).filter((t) => t.handle === a);
  expect(passageRowsOf(threads, next, "julian")[0]!.owed).toBe(true);
  expect(passageRowsOf(threads, next, "someone-else")[0]!.owed).toBe(false);
  // And it clears when this seat has the last word.
  const julian = createAllocator("julian", 900);
  next = apply(next, buildReplyRich(next, "julian", julian, a, [{ text: "a protein", spans: [] }]));
  const after = readThreads(next).filter((t) => t.handle === a);
  expect(passageRowsOf(after, next, "julian")[0]!.owed).toBe(false);

  // AND HERE IS WHERE MEMBERSHIP AND `.mentioned` COME APART, which is the whole point of the
  // clause: nik now speaks last WITHOUT naming julian. `unansweredFor` still owes it (julian has
  // replied, so he is involved), while the composer's `.mentioned` reading of that same last turn
  // is false. Without this case the test passes against a `.mentioned` implementation.
  next = apply(next, buildReplyRich(next, nik.agent, nik, a, [{ text: "no it is not", spans: [] }]));
  const unnamed = readThreads(next).filter((t) => t.handle === a);
  expect(unansweredFor(next, "julian").find((r) => r.thread === a)?.mentioned).toBe(false);
  expect(passageRowsOf(unnamed, next, "julian")[0]!.owed).toBe(true);
});

test("a first line longer than the cap is cut at a word boundary with an ellipsis", () => {
  const { nik, current, a } = seeded();
  const long = "a ".repeat(80).trim();
  const next = apply(current, buildReplyRich(current, nik.agent, nik, a, [{ text: long, spans: [] }]));
  const threads = readThreads(next).filter((t) => t.handle === a);
  const line = passageRowsOf(threads, next, "julian")[0]!.firstLine;
  expect(line.length).toBeLessThanOrEqual(91);
  expect(line.endsWith("…")).toBe(true);
  // The cut is on a word boundary: no half-word before the ellipsis, and the text really was
  // longer than the cap to begin with.
  expect(long.length).toBeGreaterThan(91);
  expect(line.slice(0, -1).endsWith("a")).toBe(true);
});
