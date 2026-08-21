// @vitest-environment jsdom
// tools/newsprint/web/reply-branches-pane.test.ts
//
// Task 9 (reply-branches slice): the pane groups a thread's replies into branches -- one
// nesting level, ever -- gives every turn row a "Reply" affordance, and renders a dangling
// glyph for a reference naming no boundary the thread ever held. Every test below builds TWO
// SIBLING THREADS in one host (the multi-sibling lesson: a single-container fixture can mask a
// fast path that only works for the first/only mounted instance) and asserts on node COUNTS
// across the whole host, never on a bare `querySelector` result alone.
import { afterEach, test, expect, vi } from "vitest";
import {
  addMark, apply, createAllocator, doc, marker, offsetOf, parsePositionId, pid, requireIsland,
  serialize, text, tx, type Doc,
} from "@zettel/model";
import { registerCommentIsland } from "@zettel/island-comment";
import { IN_REPLY_TO_MARK } from "@zettel/marginalia";
import { Client } from "../../collab-proto/src/client-core.ts";
import { classify } from "./threads.ts";
import { renderPane, type RenderPaneOpts } from "./pane.ts";

registerCommentIsland();

// `Client` fixtures are DETERMINISTIC (same base doc, same op sequence -> same minted handles),
// so two tests can legitimately produce the identical `data-reply` value. The pointer control's
// production query (`scrollToReply`, pane-view.tsx) is a bare `document.querySelector` -- correct
// for the real page (one live pane at a time), but a prior test's un-cleaned DOM would otherwise
// let it resolve to a STALE node instead of this test's own. Clearing between tests is what keeps
// that collision from ever reaching an assertion here.
afterEach(() => { document.body.replaceChildren(); });

const PROSE = "Zettel is a rich text editing framework that is different, apparently, today.";

const seatFixture = (): Client => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  return new Client("julian", base);
};

// A monotonic `claimedTime` source, fresh per test -- these fixtures only need each write to
// have a distinct claim, never a particular value.
const timeSeq = (start = 1_785_000_000_000): (() => number) => {
  let t = start;
  return () => t++;
};

const viewOf = (c: Client, handle: string) =>
  classify(c.doc).open.find((v) => v.thread.handle === handle)!;

const lastReplyHandle = (c: Client, handle: string): string =>
  viewOf(c, handle).thread.replies.at(-1)!.handle;

// A plain two-reply thread, no reply carrying any reference -- the REFERENCELESS control every
// test pairs with its interesting sibling, so a defect that only shows up when a SECOND thread
// shares the host (a leaked module-level fold, a query that crosses into the wrong pane) has
// something to leak into.
const buildPlain = (c: Client, handle: string, nextTime: () => number): void => {
  c.replyMarkdown(handle, "first", "test", nextTime());
  c.replyMarkdown(handle, "second", "test", nextTime());
};

// Chain of three: r0 root, r1 answers r0, r2 answers r1 -- the smallest topology with both an
// "immediate" turn (points at the root, no pointer needed) and a "deep" one (points elsewhere,
// pointer required). Mirrors branches-fixture.ts's `scene()` (packages/marginalia), rebuilt here
// against a Client because this file's fixtures are Client-built throughout (pane.test.ts's own
// idiom) rather than reaching into another package's test-only source.
const buildChain = (c: Client, handle: string, nextTime: () => number): { r0: string; r1: string; r2: string } => {
  c.replyMarkdown(handle, "root turn", "test", nextTime());
  const r0 = lastReplyHandle(c, handle);
  c.replyMarkdown(handle, "answer", "test", nextTime(), [], r0);
  const r1 = lastReplyHandle(c, handle);
  c.replyMarkdown(handle, "follow-up", "test", nextTime(), [], r1);
  const r2 = lastReplyHandle(c, handle);
  return { r0, r1, r2 };
};

// Mints ONE raw `in-reply-to` mark op the way a hostile/foreign writer could -- bypassing
// `buildReplyRich`'s whole-write refusal -- so a "missing" carrier state (a value naming no
// boundary this slot ever held) is constructible. Mirrors
// packages/marginalia/src/branches-fixture.ts's `mintRawInReplyTo` (also inlined by
// tools/zettel-cli/test/reply-branches-render.test.ts for the same reason): this file does not
// reach into another package's test-only source.
const mintRawInReplyTo = (
  d: Doc, threadHandle: string, carrierHandle: string, value: string, agentName: string,
): Doc => {
  const threadId = parsePositionId(threadHandle);
  const hit = requireIsland(d, threadId);
  const slot = hit.island.slots["body"]!;
  const off = offsetOf(slot, parsePositionId(carrierHandle))!;
  const alloc = createAllocator(agentName, 0);
  const path = [{ islandId: threadId, slotId: "body" }];
  const markOp = addMark(slot, off, off + 1, IN_REPLY_TO_MARK, alloc.alloc(1)[0]!, value, path);
  return apply(d, tx({ origin: "mint-raw-in-reply-to", agent: agentName }, markOp));
};

const noop: Pick<RenderPaneOpts, "onResolve" | "onReopen" | "onClose"> = {
  onResolve: () => {}, onReopen: () => {}, onClose: () => {},
};

const twoPaneHost = (): { host: HTMLElement; paneA: HTMLElement; paneB: HTMLElement } => {
  const host = document.createElement("div");
  document.body.append(host);
  const paneA = document.createElement("div");
  const paneB = document.createElement("div");
  host.append(paneA, paneB);
  return { host, paneA, paneB };
};

test("a branch's turns render inside div.branch[data-branch-root], one nesting level ever", () => {
  const c = seatFixture();
  const nextTime = timeSeq();
  const a = c.comment(1, 7, "test", nextTime()).handle;
  const b = c.comment(20, 26, "test", nextTime()).handle;
  buildPlain(c, a, nextTime); // control sibling: no reference anywhere
  const { r0, r1, r2 } = buildChain(c, b, nextTime);

  const { host, paneA, paneB } = twoPaneHost();
  renderPane({ view: viewOf(c, a), paneEl: paneA, ...noop });
  renderPane({ view: viewOf(c, b), paneEl: paneB, ...noop });

  // CARDINALITY across the whole host, not a bare querySelector: the control sibling (thread A)
  // must contribute zero branches, so the ONE branch present is provably thread B's own.
  expect(host.querySelectorAll(".branch")).toHaveLength(1);
  expect(host.querySelectorAll(".branch .branch")).toHaveLength(0); // one level, ever
  const branch = host.querySelector(".branch")!;
  expect(branch.getAttribute("data-branch-root")).toBe(r0);
  // The root itself sits OUTSIDE the branch, at top level, exactly like an ungrouped reply.
  expect(host.querySelector(`[data-reply="${r0}"]`)!.closest(".branch")).toBeNull();
  // Both turns (r1, r2) are direct children of the branch.
  expect(branch.querySelectorAll(":scope > .turn").length).toBe(2);
  expect(branch.querySelector(`:scope > [data-reply="${r1}"]`)).not.toBeNull();
  expect(branch.querySelector(`:scope > [data-reply="${r2}"]`)).not.toBeNull();
  // Total turn count across the host: 2 (plain) + 3 (chain).
  expect(host.querySelectorAll(".turn")).toHaveLength(5);
});

test("a deep turn carries data-points-at, and its pointer control scrolls to the immediate target", () => {
  const c = seatFixture();
  const nextTime = timeSeq();
  const a = c.comment(1, 7, "test", nextTime()).handle;
  const b = c.comment(20, 26, "test", nextTime()).handle;
  buildPlain(c, a, nextTime);
  const { r1, r2 } = buildChain(c, b, nextTime);

  const { host, paneA, paneB } = twoPaneHost();
  renderPane({ view: viewOf(c, a), paneEl: paneA, ...noop });
  renderPane({ view: viewOf(c, b), paneEl: paneB, ...noop });

  const deepTurn = host.querySelector(`[data-reply="${r2}"]`)!;
  expect(deepTurn.getAttribute("data-points-at")).toBe(r1);
  // The immediate turn (answers the root directly) carries no pointer: the nesting already says it.
  const immediateTurn = host.querySelector(`[data-reply="${r1}"]`)!;
  expect(immediateTurn.hasAttribute("data-points-at")).toBe(false);
  // Cardinality: exactly one pointer-bearing row across the whole host.
  expect(host.querySelectorAll("[data-points-at]")).toHaveLength(1);

  const target = host.querySelector<HTMLElement>(`[data-reply="${r1}"]`)!;
  const scrollIntoView = vi.fn();
  target.scrollIntoView = scrollIntoView;
  const pointerControl = deepTurn.querySelector<HTMLButtonElement>("[aria-label='Go to the turn this replies to']")!;
  expect(pointerControl.tagName).toBe("BUTTON");
  pointerControl.click();
  expect(scrollIntoView).toHaveBeenCalledOnce();
});

test("each turn row's Reply control hands the pane its own handle as the composer's target", () => {
  const c = seatFixture();
  const nextTime = timeSeq();
  const a = c.comment(1, 7, "test", nextTime()).handle;
  const b = c.comment(20, 26, "test", nextTime()).handle;
  buildPlain(c, a, nextTime);
  const { r0 } = buildChain(c, b, nextTime);

  const { host, paneA, paneB } = twoPaneHost();
  const targets: string[] = [];
  const onReplyTarget = (h: string): void => { targets.push(h); };
  renderPane({ view: viewOf(c, a), paneEl: paneA, onReplyTarget, ...noop });
  renderPane({ view: viewOf(c, b), paneEl: paneB, onReplyTarget, ...noop });

  // Every turn in both panes gets exactly one Reply control -- cardinality, not presence.
  expect(host.querySelectorAll("[aria-label='Reply']")).toHaveLength(5); // 2 (plain) + 3 (chain)

  const rootRow = host.querySelector(`[data-reply="${r0}"]`)!;
  rootRow.querySelector<HTMLButtonElement>("[aria-label='Reply']")!.click();
  expect(targets).toEqual([r0]);

  // The rest of what this bullet claims -- that main.ts's send path forwards this handle as
  // `replyTo` to the write door, and that the thread-bottom composer sends `replyTo=undefined`
  // when no target was set -- is proved one layer down, at the write door itself:
  // writes.test.ts's "replyBlocks threads replyTo through to the carrier mark, and its absence
  // stays absent" (Task 9). main.ts has no dedicated test harness (it is the bootstrap entry,
  // exercised end-to-end); this pane-level assertion is the half of the chain this file owns.
});

test("a missing reference renders span.dangling[title], and the turn stays at top level", () => {
  const c = seatFixture();
  const nextTime = timeSeq();
  const a = c.comment(1, 7, "test", nextTime()).handle;
  const b = c.comment(20, 26, "test", nextTime()).handle;
  buildPlain(c, a, nextTime);
  c.replyMarkdown(b, "orphan turn", "test", nextTime());
  const orphan = lastReplyHandle(c, b);
  const forged = "999999.anVsaWFu"; // well-formed, never minted -- names no boundary this slot ever held
  const dangDoc = mintRawInReplyTo(c.doc, b, orphan, forged, "mallory");
  const bView = classify(dangDoc).open.find((v) => v.thread.handle === b)!;

  const { host, paneA, paneB } = twoPaneHost();
  renderPane({ view: viewOf(c, a), paneEl: paneA, ...noop });
  renderPane({ view: bView, paneEl: paneB, ...noop });

  expect(host.querySelectorAll(".branch")).toHaveLength(0); // quarantined to its own root, no turns
  const dangling = host.querySelectorAll("span.dangling");
  expect(dangling).toHaveLength(1);
  expect(dangling[0]!.getAttribute("title")).toBe(forged);
  const orphanTurn = host.querySelector(`[data-reply="${orphan}"]`)!;
  expect(orphanTurn.querySelector("span.dangling")).not.toBeNull();
  expect(orphanTurn.closest(".branch")).toBeNull(); // top level
  expect(orphanTurn.hasAttribute("data-points-at")).toBe(false);
});

test("a hidden retracted root renders div.branch > .retracted-root naming the retractor", () => {
  const c = seatFixture();
  const nextTime = timeSeq();
  const a = c.comment(1, 7, "test", nextTime()).handle;
  const b = c.comment(20, 26, "test", nextTime()).handle;
  buildPlain(c, a, nextTime);
  const { r0, r1 } = buildChain(c, b, nextTime);
  c.retractReply(b, r0, "test", nextTime());

  const { host, paneA, paneB } = twoPaneHost();
  renderPane({ view: viewOf(c, a), paneEl: paneA, ...noop });
  renderPane({ view: viewOf(c, b), paneEl: paneB, ...noop });

  expect(host.querySelectorAll(".branch")).toHaveLength(1);
  const branch = host.querySelector(".branch")!;
  expect(branch.getAttribute("data-branch-root")).toBe(r0);
  const placeholder = branch.querySelectorAll(":scope > .retracted-root");
  expect(placeholder).toHaveLength(1);
  expect(placeholder[0]!.textContent).toContain("julian");
  // The retracted root's own row never renders as a .turn -- only the placeholder speaks for it.
  expect(host.querySelector(`[data-reply="${r0}"]`)).toBeNull();
  // Its live turn (r1, and the chain's r2 through it) still renders inside the branch.
  expect(branch.querySelectorAll(".turn").length).toBe(2);
  expect(branch.querySelector(`[data-reply="${r1}"]`)).not.toBeNull();
});

test("a referenceless thread renders zero .branch containers and no controls beyond Reply", () => {
  const c = seatFixture();
  const nextTime = timeSeq();
  const a = c.comment(1, 7, "test", nextTime()).handle;
  const b = c.comment(20, 26, "test", nextTime()).handle;
  buildPlain(c, a, nextTime);
  buildPlain(c, b, nextTime);

  const { host, paneA, paneB } = twoPaneHost();
  const onReplyTarget = (): void => {};
  renderPane({ view: viewOf(c, a), paneEl: paneA, onReplyTarget, ...noop });
  renderPane({ view: viewOf(c, b), paneEl: paneB, onReplyTarget, ...noop });

  expect(host.querySelectorAll(".branch")).toHaveLength(0);
  expect(host.querySelectorAll(".retracted-root")).toHaveLength(0);
  expect(host.querySelectorAll("span.dangling")).toHaveLength(0);
  expect(host.querySelectorAll("[data-points-at]")).toHaveLength(0);
  expect(host.querySelectorAll(".turn")).toHaveLength(4); // 2 + 2
  // "no new controls beyond the Reply affordance": the pointer control (new, branch-only) is
  // absent everywhere, while Reply (also new, but granted unconditionally per this task) is on
  // every row.
  expect(host.querySelectorAll("[aria-label='Go to the turn this replies to']")).toHaveLength(0);
  expect(host.querySelectorAll("[aria-label='Reply']")).toHaveLength(4);
});

// Task 10 (reply-branches slice): the per-branch working indicator. `workingBranch` is
// `RenderPaneOpts`'s own field (the caller resolves a raw claim's `branch` before reaching
// here) -- these gates own the ROW half of the spinner; pane.test.ts owns the header half (the
// retired avatar card, and its one compat fallback when no branch is known at all).
test("a working claim with a known branch renders exactly one spinner, on the branch root's row", () => {
  const c = seatFixture();
  const nextTime = timeSeq();
  const a = c.comment(1, 7, "test", nextTime()).handle;
  const b = c.comment(20, 26, "test", nextTime()).handle;
  buildPlain(c, a, nextTime); // control sibling: nothing here should ever spin
  const { r0 } = buildChain(c, b, nextTime);

  const { host, paneA, paneB } = twoPaneHost();
  renderPane({ view: viewOf(c, a), paneEl: paneA, workingBranch: null, ...noop });
  renderPane({ view: viewOf(c, b), paneEl: paneB, workingBranch: r0, ...noop });

  // CARDINALITY across the whole host, exactly like the branch-grouping gates above: the control
  // sibling (thread A, no working claim at all) proves the spinner is not some ambient "first
  // turn" default, and the single spinner that IS present must land on thread B's own root row.
  const spinners = host.querySelectorAll(".working-spinner");
  expect(spinners).toHaveLength(1);
  expect(spinners[0]!.closest("[data-reply]")?.getAttribute("data-reply")).toBe(r0);
});

// A branch turn OTHER than the root can be the one that summoned the claim (any member's mention
// wakes the same branch), but `markWorking` always resolves to the ROOT (branchRootFor,
// zettel-cli/src/index.ts) -- so the spinner belongs on r0's row even when r1 is the turn a human
// would think of as "the latest one". Proves placement follows the claimed branch, not "whichever
// row is newest".
test("the spinner follows the claimed branch root even when a later turn exists in that branch", () => {
  const c = seatFixture();
  const nextTime = timeSeq();
  const b = c.comment(20, 26, "test", nextTime()).handle;
  const { r0, r1 } = buildChain(c, b, nextTime);

  const el = document.createElement("div");
  document.body.append(el);
  renderPane({ view: viewOf(c, b), paneEl: el, workingBranch: r0, ...noop });

  expect(el.querySelectorAll(".working-spinner")).toHaveLength(1);
  expect(el.querySelector(`[data-reply="${r0}"] .working-spinner`)).not.toBeNull();
  expect(el.querySelector(`[data-reply="${r1}"] .working-spinner`)).toBeNull();
});

test("a working claim with no branch renders no row spinner at all (the header carries it instead)", () => {
  const c = seatFixture();
  const nextTime = timeSeq();
  const a = c.comment(1, 7, "test", nextTime()).handle;
  const b = c.comment(20, 26, "test", nextTime()).handle;
  buildPlain(c, a, nextTime);
  buildChain(c, b, nextTime);

  const { host, paneA, paneB } = twoPaneHost();
  renderPane({ view: viewOf(c, a), paneEl: paneA, ...noop }); // workingBranch omitted entirely
  renderPane({ view: viewOf(c, b), paneEl: paneB, workingBranch: null, ...noop });

  expect(host.querySelectorAll(".working-spinner")).toHaveLength(0);
});
