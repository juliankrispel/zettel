/// <reference lib="dom" />
// The comment-thread island — the THIRD type through the frozen defineIsland* seam
// (docs/sneakernet-collab.md §5) and the first with a *product* purpose: a thread of
// replies anchored to a commented range. Read top-to-bottom it is the whole extension:
// a single `body` slot (the replies, each a block), a `resolved` LWW prop, and the three
// facet registrations. It mirrors packages/island-figure/src/index.ts's structure exactly;
// the difference is deliberate — NO editable in-flow host (the margin rail owns reply
// editing), so the VIEW facet is a minimal fallback shell with no `binding`.
//
// Pin 1 (mirrors table/figure): imports ONLY the public `@zettel/model` /
// `@zettel/projection` seams + the `@zettel/view-dom/island-registry` subpath view seam —
// never a core-internal path, never a `../` escape. Carries the `dom` lib reference so the
// DOM-typed view facet still type-checks when this module is pulled into a DOM-less upstream
// program (model/projection/fuzz).
import { arrayStore, defineIslandModel, isLiveClaim, pidEquals, retiredSet, serializePositionId, stampCompare, withClock } from "@zettel/model";
import type { PositionId, SlotId, Doc, IslandRun, Path, IslandChange, Allocator, AgentId, Op, IslandReMint, Stamp } from "@zettel/model";
import { defineIslandProjection } from "@zettel/projection";
import type { IslandNode, ProjTree, Repair } from "@zettel/projection";
import { defineIslandView } from "@zettel/view-dom/island-registry";
import type { IslandRenderCtx } from "@zettel/view-dom/island-registry";

// A comment thread has exactly one slot: `body`, holding the replies — each reply a block,
// so replies get attribution, editing, undo, serialization, and convergence for free.
const BODY: SlotId = "body";

// The mark type whose VALUE is a thread handle — the anchor. It lives HERE, in the package that
// owns the thread island, because two things need it and only one of them used to have it:
// `@zettel/marginalia` writes and reads anchors (it imported this package already, so the
// direction is clean), and `reMint` below must re-point the anchor at a new handle, which it
// cannot do without naming the type. A second literal beside the second reader is the failure
// mode this move removes — the same argument `isBodyBlock` makes in marginalia.
export const COMMENT_MARK = "comment";

// `resolved` is an LWW register (like table's fields): `resolvedBy` records the stamp of the
// setResolved op that won it by `stampCompare` (the transaction's clock first, the writer's
// name only on a tie), so concurrent resolves converge and a later resolve always lands.
//
// A reaction is a toggleable claim by an agent about a seat (ADR 016 prop-taxonomy: mutable → LWW
// register). Register key = (target, claiming agent, emoji). Because the agent is IN the key, two
// agents' claims are separate registers and never LWW-override each other; only an agent's own
// toggle history competes with itself. `emoji`/`target`/`agent` are denormalized onto the entry so
// readers group chips without parsing the opaque key.
export interface ReactionEntry {
  readonly present: boolean;
  readonly opId: Stamp;
  readonly emoji: string;
  readonly target: PositionId;
  readonly agent: AgentId;
}

export interface IdRange {
  readonly id: PositionId;
  readonly length: number;
}

export type ProposalStatus = "open" | "accepted" | "rejected";

// THE DECISION'S SUBJECT, BY NAME (spec §2.3, §3.8): the atoms a proposal wants removed and the
// atoms it inserted, as run-shaped ranges. The marks paint; these decide.
export interface ProposalProps {
  /** Historical comparison only; decisions still operate exclusively on named atoms. */
  readonly wording?: { readonly original: string; readonly proposed: string };
  readonly conversation?: { readonly thread: PositionId; readonly reply: PositionId };
  readonly status: ProposalStatus;
  readonly decidedBy?: Stamp;
  readonly removes: readonly IdRange[];
  readonly inserts: readonly IdRange[];
}

// THE ONE SCOPE CLAIM (record-scoped-threads spec §3.1). A thread that says nothing is anchored
// -- the ground state, like `paragraph` for a reply block -- so "anchored" is never written and
// `ThreadScope` has exactly one member. Set at birth by `buildRecordThread` (marginalia); no
// CommentChange kind names it, so no verb can write or strip it after birth. `applyComment`
// spreads `...p` on every change, which is what carries it; G1 pins that.
export type ThreadScope = "record";

export interface CommentProps {
  readonly scope?: ThreadScope;
  readonly resolved?: boolean;
  readonly resolvedBy?: Stamp;
  readonly reactions?: Readonly<Record<string, ReactionEntry>>;
  readonly proposal?: ProposalProps;
}

export type CommentChange =
  | { readonly kind: "setResolved"; readonly id: PositionId; readonly value: boolean }
  | { readonly kind: "react"; readonly id: PositionId; readonly target: PositionId; readonly emoji: string; readonly value: boolean }
  | { readonly kind: "setProposal"; readonly id: PositionId; readonly status: ProposalStatus };

// A comment-thread island: a `body` doc of reply blocks; `props` starts empty (a fresh
// thread is unresolved — `resolved` absent).
export const commentThreadIsland = (id: PositionId, body: Doc, props: CommentProps = {}): IslandRun => ({
  kind: "island",
  id,
  islandType: "comment-thread",
  props: props as Readonly<Record<string, unknown>>,
  slots: { [BODY]: body },
});

export const expandIdRanges = (ranges: readonly IdRange[]): PositionId[] => {
  const out: PositionId[] = [];
  for (const r of ranges) for (let i = 0; i < r.length; i++) out.push({ agent: r.id.agent, counter: r.id.counter + i });
  return out;
};

const emptyDoc = (): Doc => ({ store: arrayStore([]), markOps: [], unplaced: new Map() });
const bodyDoc = (island: IslandRun): Doc => island.slots[BODY] ?? emptyDoc();

// The reaction register's map key. Never parsed back — used only for Map identity — so
// what correctness needs is INJECTIVITY over distinct (target, agent, emoji) triples, not
// un-parseability: `target.counter` is numeric and `emoji` trails greedily, so the only
// collision vector is an agent id literally containing "|" (agent ids are trusted → safe).
// Target first (as pidKey), then the claiming agent, then the emoji.
const pidKey = (id: PositionId): string => `${id.agent}:${id.counter}`;
export const reactionKey = (target: PositionId, agent: AgentId, emoji: string): string =>
  `${pidKey(target)}|${agent}|${emoji}`;

// LWW register write (ADR 016, mirrors island-table's writeLiveness): keep the entry whose opId
// wins stampCompare (clock, then name); a non-winning writer is stale and loses — so the same write twice, or two
// writers in either delivery order, converge on the same entry.
const writeReaction = (
  reg: Readonly<Record<string, ReactionEntry>> | undefined,
  key: string,
  entry: ReactionEntry,
): Readonly<Record<string, ReactionEntry>> => {
  const cur = (reg ?? {})[key];
  if (cur && stampCompare(entry.opId, cur.opId) <= 0) return reg ?? {}; // stale writer loses
  return { ...(reg ?? {}), [key]: entry };
};

// MODEL facet — the convergent apply reducer, dispatched per change kind. `setResolved` is an
// LWW register whose winner is the op's stamp by `stampCompare` (the transaction's clock first,
// the writer's name only on a tie), so applying two concurrent resolves in either order yields
// byte-identical props and the later write wins.
// `react` is the same LWW discipline over the (target, agent, emoji)-keyed register (ADR 016).
// An unknown change is identity (faithful — no throw, no schema rejection), matching the model's
// discipline.
const applyComment = (island: IslandRun, change: unknown, clock: number): IslandRun => {
  const c = change as CommentChange;
  const p = island.props as CommentProps;
  if (c.kind === "setResolved") {
    const stamp = withClock(c.id, clock);
    if (p.resolvedBy !== undefined && stampCompare(stamp, p.resolvedBy) <= 0) return island; // stale writer loses
    return { ...island, props: { ...p, resolved: c.value, resolvedBy: stamp } };
  }
  if (c.kind === "setProposal") {
    if (p.proposal === undefined) return island; // not a proposal: identity, faithful
    const stamp = withClock(c.id, clock);
    if (p.proposal.decidedBy !== undefined && stampCompare(stamp, p.proposal.decidedBy) <= 0) return island; // stale writer loses
    return { ...island, props: { ...p, proposal: { ...p.proposal, status: c.status, decidedBy: stamp } } };
  }
  if (c.kind === "react") {
    const key = reactionKey(c.target, c.id.agent, c.emoji);
    const entry: ReactionEntry = { present: c.value, opId: withClock(c.id, clock), emoji: c.emoji, target: c.target, agent: c.id.agent };
    return { ...island, props: { ...p, reactions: writeReaction(p.reactions, key, entry) } };
  }
  return island; // unknown change: identity (faithful — no throw)
};

// Pin 1 support (ADR 017, `applyExternal`'s clock-advance — island-registry.ts's
// `IslandModelFacet.idsInChange`/`idsInProps`): the ids a `CommentChange` payload / a
// full `CommentProps` object carries. Liberal, same rationale as table's: `resolvedBy`
// (props) is a reference to whichever `setResolved.id` last won the LWW race, and a
// `react` change's `target` / a reaction entry's `opId`/`target` are references too —
// included even though they're not freshly minted by THIS read; observing a reference
// is harmless (the clock-advance no-ops on an id it already knows).
//
// A `switch` on `c.kind` (not an if/else-if chain) — same discriminated-union narrowing
// pitfall as island-table's `idsInTableChange` (island-table/src/index.ts:177-196).
const idsInCommentChange = (c: CommentChange): PositionId[] => {
  const ids: PositionId[] = [c.id];
  switch (c.kind) {
    case "react":
      ids.push(c.target); // a reference, not freshly minted — harmless to observe (advance no-ops)
      break;
    case "setProposal":
      break; // carries no extra ids
    // setResolved carries no extra ids
  }
  return ids;
};

// The change's own register-write id is the only id minted here; reaction targets are references.
const mintedIdsInCommentChange = (c: CommentChange): PositionId[] => [c.id];

const idsInCommentProps = (props: CommentProps): PositionId[] => {
  const ids: PositionId[] = [];
  if (props.resolvedBy !== undefined) ids.push(props.resolvedBy);
  for (const e of Object.values(props.reactions ?? {})) ids.push(e.opId, e.target);
  if (props.proposal !== undefined) {
    if (props.proposal.conversation !== undefined) ids.push(props.proposal.conversation.thread, props.proposal.conversation.reply);
    if (props.proposal.decidedBy !== undefined) ids.push(props.proposal.decidedBy);
    // Both ends of every range: the clock-advance must see the LAST counter a range claims, not
    // only the first, or a replica that never independently minted that tail counter would never
    // learn it exists.
    for (const r of [...props.proposal.removes, ...props.proposal.inserts]) {
      ids.push(r.id);
      if (r.length > 1) ids.push({ agent: r.id.agent, counter: r.id.counter + r.length - 1 });
    }
  }
  return ids;
};

// Structural op builder — `setResolved` names the `props` fields it writes (LWW → they
// converge by the reducer above). Mirrors table's `change` helper (conditional `path`).
const change = (islandId: PositionId, c: CommentChange, path?: Path): IslandChange =>
  path && path.length ? { op: "island", islandId, change: c, path } : { op: "island", islandId, change: c };

export const setResolved = (islandId: PositionId, id: PositionId, value: boolean, path?: Path): IslandChange =>
  change(islandId, { kind: "setResolved", id, value }, path); // touches resolved, resolvedBy

export const setProposal = (islandId: PositionId, id: PositionId, status: ProposalStatus, path?: Path): IslandChange =>
  change(islandId, { kind: "setProposal", id, status }, path); // touches proposal.status, proposal.decidedBy

export const react = (islandId: PositionId, id: PositionId, target: PositionId, emoji: string, value: boolean, path?: Path): IslandChange =>
  change(islandId, { kind: "react", id, target, emoji, value }, path); // touches reactions

// Read model for chips: present reactions on `target`, grouped by emoji. Deterministic order
// (agents sorted, chips sorted by emoji) so CLI/web output is stable. Consumed by the CLI reader
// and the rail card.
export interface ReactionSummary {
  readonly emoji: string;
  readonly count: number;
  readonly agents: readonly AgentId[];
}

export const summarizeReactions = (props: CommentProps, target: PositionId): ReactionSummary[] => {
  const byEmoji = new Map<string, AgentId[]>();
  for (const e of Object.values(props.reactions ?? {})) {
    if (!e.present || !pidEquals(e.target, target)) continue;
    const agents = byEmoji.get(e.emoji) ?? [];
    agents.push(e.agent);
    byEmoji.set(e.emoji, agents);
  }
  return [...byEmoji.entries()]
    .map(([emoji, agents]) => ({ emoji, count: agents.length, agents: [...agents].sort() }))
    .sort((a, b) => (a.emoji < b.emoji ? -1 : a.emoji > b.emoji ? 1 : 0));
};

// The invert facet (ADR 016 / island-registry.ts's `IslandModelFacet.invertChange`,
// registered below) — the GENERALITY PROOF: a second, independent island type inverting
// through the SAME `invert` dispatch table's `invertTableChange` uses (transaction.ts's
// `getIslandModel(type).invertChange`, no per-island-type branch). BASE-DIFF style, like
// table's: it restores `island`'s (the PRE-op state) own value rather than telescoping a
// fixed "undo" rule, so undoing a REDUNDANT change (same value as before) is a
// no-visible-change restore, not a spurious flip. The inverse carries a FRESH `id` from
// `alloc` — never the original op's id. The undo carrying it is stamped with a fresh, higher
// clock, so it wins `stampCompare` on the clock; the fresh counter settles a same-agent tie at
// equal clocks (ADR 012).
//
// `setResolved`'s absent-at-creation state (a fresh thread has no `resolved` key) restores
// to `false` — the register's defined default (mirrors how `applyComment` reads an absent
// `resolvedBy` as "no prior writer"; `?? false` here is that same default surfacing on
// restore).
//
// `react` restores the target key's PRIOR `present` value from the SAME (target, agent,
// emoji)-keyed register `applyComment` writes — reading `c.id.agent`, not `alloc.agent`,
// to look up the key. INVARIANT: you only ever undo your OWN reactions (local History is
// local-agent-only), so `alloc.agent === c.id.agent`, meaning the inverse's key —
// `reactionKey(target, freshId.agent, emoji)` — equals the original key; the LWW race
// resolves within that one register.
const invertCommentChange = (island: IslandRun, c: CommentChange, alloc: Allocator): CommentChange => {
  const freshId = alloc.alloc(1)[0]!;
  const p = island.props as CommentProps;
  if (c.kind === "react") {
    const before = p.reactions?.[reactionKey(c.target, c.id.agent, c.emoji)]?.present ?? false;
    return { kind: "react", id: freshId, target: c.target, emoji: c.emoji, value: before };
  }
  if (c.kind === "setProposal") {
    return { kind: "setProposal", id: freshId, status: p.proposal?.status ?? "open" };
  }
  const before = p.resolved ?? false;
  return { kind: "setResolved", id: freshId, value: before };
};

// THE RE-MINT (spec §5, ADR 019 §5, registered below as the model facet's `reMint`) — the
// inverse of RETIRING this thread. Never an un-retirement: the retired set is grow-only and the
// old id stays in it forever. What comes back is a SECOND LIFE — a fresh island id carrying the
// same conversation, and an anchor over the same span valued with the NEW handle.
//
// `doc` is the transaction's overall PRE-doc (never a mid-transaction state — see the hook's own
// contract in island-registry.ts), so the anchor add is a live claim there no matter where the
// retirement sat in the op order. It is found exactly the way `readThreads`/`anchorAddOp` find it
// (a live `comment` add whose value is this thread's handle), because a re-mint that re-pointed
// some OTHER anchor would be worse than none.
//
// PIN 2, stated where the ops are minted: this facet OWNS the anchor add. `claimedTargets`
// names the retired anchor so `invert` can scope its base-diff to exclude it — only this
// function knows the new handle, and the only value the diff could restore is the old one.
//
// The slots come across AS-IS (`...island` keeps the same slot Docs). Interior position ids
// therefore RECUR under the new island's path — which is what a copy is: Docs here are
// immutable values, and a slot doc reachable from two island ids is one value with two names,
// not shared mutable state. Re-keying the slot content instead would orphan every mark inside
// every reply (each anchors on ids the re-key would have changed), which is a strictly worse
// trade than a recurring id in a distinct slot space.
const reMintComment = (doc: Doc, island: IslandRun, alloc: Allocator): IslandReMint => {
  const oldHandle = serializePositionId(island.id);
  const retired = retiredSet(doc.markOps);
  const anchor = doc.markOps.find(
    (op) => op.type === COMMENT_MARK && op.action === "add" && String(op.value) === oldHandle && isLiveClaim(op, retired),
  );
  const [newId, anchorOpId] = alloc.alloc(2);
  const ops: Op[] = [{ op: "island-file", island: { ...island, id: newId! } }];
  const claimedTargets: PositionId[] = [];
  // No live anchor to copy is an ORDINARY state, not a failure: a thread whose anchor was
  // already gone re-mints as a thread with no anchor, exactly as `buildRetractThread`'s own
  // no-anchor arm retires one. There is nothing to claim, so the base-diff keeps whatever it
  // would have done.
  if (anchor) {
    ops.push({
      op: "mark",
      markOp: {
        id: anchorOpId!, type: COMMENT_MARK, action: "add",
        start: anchor.start, end: anchor.end, value: serializePositionId(newId!),
      },
    });
    claimedTargets.push(anchor.id);
  }
  return { ops, claimedTargets };
};

// PROJECTION facet — a slots-only (non-grid) IslandNode projecting the single `body` slot
// via the layer's own `project`/`projectPure` callback (never a projection internal).
const projectComment = (island: IslandRun, projectSlot: (d: Doc) => ProjTree): IslandNode => ({
  kind: "island",
  id: island.id,
  islandType: island.islandType,
  props: island.props,
  slots: { [BODY]: projectSlot(bodyDoc(island)) },
});

// The `body` slot is always live (a thread has no tombstone/liveness shape), so the
// corrections recursion visits it.
const liveCommentSlots = (island: IslandRun): { slotId: string; slotDoc: Doc }[] => [
  { slotId: BODY, slotDoc: bodyDoc(island) },
];

// VIEW facet — a MINIMAL in-flow fallback: a read-only `<div class="comment-thread">` shell.
// The real thread UI is the margin rail (`layoutRail`, @zettel/marginalia), an overlay beside the text
// flow — so this island exposes NO editable host (no `binding`), keeping the ownership treaty
// (prose stream vs. overlay chrome) untouched.
const renderComment = (node: IslandNode, ctx: IslandRenderCtx): HTMLElement => {
  const el = document.createElement("div");
  el.className = "comment-thread";
  el.setAttribute("data-z-island", ctx.zid(node.id));
  el.setAttribute("contenteditable", "false");
  return el;
};

// The single explicit call (Pin 2) wiring comment-thread's facets into the SAME registries
// table/figure use. Idempotent — `defineIsland*` is a map set.
export const registerCommentIsland = (): void => {
  defineIslandModel("comment-thread", {
    applyChange: applyComment,
    fieldTouches: { setResolved: ["resolved", "resolvedBy"], setProposal: ["proposal"], react: ["reactions"] },
    invertChange: (island, c, alloc) => invertCommentChange(island, c as CommentChange, alloc),
    idsInChange: (c) => idsInCommentChange(c as CommentChange),
    mintedIdsInChange: (c) => mintedIdsInCommentChange(c as CommentChange),
    idsInProps: (props) => idsInCommentProps(props as CommentProps),
    reMint: (doc, island, alloc) => reMintComment(doc, island, alloc),
  });
  defineIslandProjection("comment-thread", {
    project: (island, projectSlot) => projectComment(island, projectSlot),
    liveSlots: (island) => liveCommentSlots(island),
    corrections: (): Repair[] => [], // a thread has no invalid-structure shape of its own to repair
  });
  defineIslandView("comment-thread", {
    render: (node, ctx) => renderComment(node, ctx),
    // no `binding`: no in-flow editing host — the margin rail owns reply editing
  });
};
