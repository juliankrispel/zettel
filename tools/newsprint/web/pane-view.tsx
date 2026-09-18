import { bindAttachmentStatus } from "@zettel/island-figure";
import { agentColor, blocksToHtml, foldBranches, questionCardOf, type Branch, type BlockRenderOpts, type Thread } from "@zettel/marginalia";
import { Fragment } from "preact";
import { useRef, useState } from "preact/hooks";
import type { AgentWorkView } from "./agent-work.ts";
import { SeatInitial } from "./seat-initial.tsx";
import { ReactionRow } from "./reactions-view.tsx";
import { ORPHAN_SENTENCE, summariseThread, type ThreadView } from "./threads.ts";
import type { RenderPaneOpts } from "./pane.ts";
import { Button } from "./ui.tsx";

export const TURN_EDIT_HOST_CLASS = "turn-edit-host";

type PaneIconName = "close" | "edit" | "locate" | "reopen" | "resolve" | "retract";

const iconPaths: Record<PaneIconName, readonly string[]> = {
  close: ["M18 6 6 18", "M6 6l12 12"],
  edit: ["M12 20h9", "M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4Z"],
  // A CROSSHAIR, which is what the drawings use and what the verb means: point at the passage in
  // the page. The frame-with-lines glyph that stood here drew a small document, so the control
  // that finds a place in the prose was illustrated as a piece of prose.
  locate: ["M12 3v3", "M12 18v3", "M3 12h3", "M18 12h3", "M12 10.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3"],
  reopen: ["M3 12a9 9 0 1 0 3-6.7", "M3 3v5h5"],
  resolve: ["M20 11.4v.6a8 8 0 1 1-4.7-7.3", "m8.8 11.8 2.3 2.3 7-7"],
  retract: ["M3 6h18", "M8 6V4h8v2", "M19 6l-1 14H6L5 6", "M10 11v5", "M14 11v5"],
};

const PaneIcon = ({ name }: { readonly name: PaneIconName }) =>
  <svg className="pane-control-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
    {iconPaths[name].map((d) => <path d={d} key={d} />)}
  </svg>;

let nextTooltipId = 0;

const IconButton = ({
  label,
  icon,
  className,
  disabled,
  onClick,
}: {
  readonly label: string;
  readonly icon: PaneIconName;
  readonly className: string;
  readonly disabled?: boolean;
  readonly onClick?: () => void;
}) => {
  const id = useRef(`pane-tooltip-${++nextTooltipId}`).current;
  return <span className="pane-tooltip-root">
    <button
      type="button"
      className={className}
      aria-label={label}
      aria-describedby={id}
      title={label}
      disabled={disabled}
      onClick={(event) => {
        event.stopPropagation();
        onClick?.();
      }}
    ><PaneIcon name={icon} /></button>
    <span id={id} className="pane-control-tooltip" role="tooltip">{label}</span>
  </span>;
};

/**
 * The thread's own controls, for the pane stack's header slot.
 *
 * Live workers, go-to-anchor, and resolve/reopen belong to the THREAD as opposed to the pane
 * showing it -- which is exactly why they belong in a slot rather than in a header of their own:
 * the header is one component, and a frame contributes to it.
 *
 * `Close thread` is NOT here. Leaving a thread is `back` now, and the stack draws that: a control
 * labelled "close" beside one labelled "close the pane", doing different things, is the two-closes
 * confusion this slot exists to end.
 */
export interface ThreadActionOpts {
  readonly onGoToAnchor?: (handle: string) => void;
  readonly onResolve: (handle: string) => void;
  readonly onReopen: (handle: string) => void;
  readonly onAgentWorkAction?: (seat: string) => void;
  readonly onAccept?: (handle: string) => void;
  readonly onReject?: (handle: string) => void;
}

const workTooltip = (work: AgentWorkView, seat: string): string => {
  switch (work.state) {
    case "working": return `${seat} is responding to “${work.detail}”`;
    case "waiting": return `Waiting for ${seat} to respond to “${work.detail}”`;
    case "needs-input": return `${seat} is waiting for your response to “${work.detail}”`;
  }
};

const ThreadWorkers = ({ work, onAction }: {
  readonly work: AgentWorkView | null | undefined;
  readonly onAction?: (seat: string) => void;
}) => {
  if (work == null) return null;
  return <>
    {work.seats.map((seat) => {
      const label = workTooltip(work, seat);
      return <Button
        key={seat}
        type="button"
        className="pane-worker-avatar"
        data-state={work.state}
        style={{ "--agent-color": agentColor(seat) }}
        aria-label={`${work.action} ${seat}`}
        tooltip={label}
        onClick={() => onAction?.(seat)}
      ><SeatInitial seat={seat} /></Button>;
    })}
  </>;
};

// The WORKING NOW card's retirement (reply-branches slice, Task 10): a `state: "working"` claim
// no longer draws an avatar here at all -- it draws a spinner on its branch root's own turn row
// instead (`TurnView` below). This renders NOTHING in the one case a row spinner cannot be
// placed: `work.branch === null`, an older CLI's claim that never learned branches exist. That
// is the sole remaining reason the header still has to say anything for "working" -- when the
// branch IS known, this returns null too, because the row already speaks for the claim and a
// second signal for one fact is the bug this task's binding constraint forbids.
const WorkingIndicator = ({ work }: { readonly work: AgentWorkView }) => {
  if (work.branch !== null) return null;
  return <span className="working-spinner" aria-hidden="true" title={work.title} />;
};

const decisionLine = (p: NonNullable<ThreadView["thread"]["proposal"]>): string => {
  const by = `${p.status} by ${p.decidedBy ?? "?"}`;
  if (p.survives) return by;
  return p.status === "accepted" ? `${by}, but the accepted text was since removed` : `${by}, but the kept text was since removed`;
};

// THE PROPOSAL HEADER (spec §5): the diff, from the reading's live spans, in document order.
const ProposalHeader = ({ proposal }: { readonly proposal: NonNullable<ThreadView["thread"]["proposal"]> }) => {
  if (proposal.status !== "open") return <p className="pane-proposal-decided">{decisionLine(proposal)}</p>;
  const parts = [
    ...proposal.deletes.map((s) => ({ from: s.from, to: s.to, node: <del>{s.text}</del> })),
    ...proposal.inserts.map((s) => ({ from: s.from, to: s.to, node: <ins>{s.text}</ins> })),
  ].sort((a, b) => a.from - b.from);
  // A delete immediately followed by its insert reads joined ("quick" struck, "slow" underlined);
  // separate hunks are joined by an ellipsis, same as the CLI's `proposes:` line.
  return <p className="pane-proposal">{parts.map((p, i) => <span key={`${p.from}-${p.to}`}>{i > 0 && parts[i - 1]!.to < p.from ? " … " : null}{p.node}</span>)}</p>;
};

export const PaneThreadActions = ({ view, work, opts }: {
  readonly view: ThreadView;
  readonly work?: AgentWorkView | null;
  /** NARROW on purpose: header controls receive only their own handlers, not the pane opts bag. */
  readonly opts: ThreadActionOpts;
}) => <>
  {work != null && work.state === "working"
    ? <WorkingIndicator work={work} />
    : <ThreadWorkers work={work} onAction={opts.onAgentWorkAction} />}
  {view.thread.proposal?.status === "open" && opts.onAccept !== undefined && <button type="button" className="pane-proposal-accept" data-proposal-accept onClick={() => opts.onAccept?.(view.thread.handle)}>Accept</button>}
  {view.thread.proposal?.status === "open" && opts.onReject !== undefined && <button type="button" className="pane-proposal-reject" data-proposal-reject onClick={() => opts.onReject?.(view.thread.handle)}>Reject</button>}
  {view.scope === "anchored" && (
    <IconButton
      className="pane-locate"
      label={view.orphaned ? "Go to where the quoted text was removed" : "Go to quoted text"}
      icon="locate"
      disabled={opts.onGoToAnchor === undefined}
      onClick={opts.onGoToAnchor === undefined ? undefined : () => opts.onGoToAnchor?.(view.thread.handle)}
    />
  )}
  <IconButton
    className="pane-action"
    label={view.resolved ? "Reopen thread" : "Resolve thread"}
    icon={view.resolved ? "reopen" : "resolve"}
    onClick={() => view.resolved
      ? opts.onReopen(view.thread.handle)
      : opts.onResolve(view.thread.handle)}
  />
</>;

/**
 * The head of an open thread: where it is, and how big it is.
 *
 * NOT THE QUOTED BAND. A `.pane-excerpt` repeating the anchored prose used to live here and was
 * deliberately removed -- with the document beside the pane it duplicated words already on screen,
 * and pane.test.ts still holds that line. This says what the prose cannot: which section the
 * conversation is in, and how many turns it runs to, which matters most exactly when the fold has
 * hidden most of them.
 *
 * Both parts are omitted when unknown rather than filled in. A record with no headings has no
 * section, and "Untitled" would be a worse answer than silence.
 */
/**
 * THE PASSAGE THIS THREAD IS ABOUT, QUOTED AT ITS HEAD.
 *
 * This is the answer to the oldest complaint against a margin: "there is a bit of mental work to
 * do in order to associate the highlighted passage with the talk." The underline in the prose and
 * the thread in the dock are two columns apart, and once the reader has scrolled, they are two
 * columns apart with nothing in common. Naming the section was the first attempt and it does not
 * do it -- "§02 Approach" is true of every thread in that section.
 *
 * IN THE DOCUMENT'S FACE, because that is what it is: the document speaking, not somebody talking
 * about it -- the same rule `.comments-row-anchor` follows in the list.
 *
 * An anchor's text can legitimately be empty (measured: thread 379.anVsaWFu, {from:1125,to:1125}),
 * and a thread whose passage was deleted has no passage to show. Both render nothing rather than
 * an empty pair of quotation marks, and the orphan note below already says what happened.
 */
/**
 * Everyone who has actually spoken here, in the order they first did.
 *
 * Live turns only: a retracted turn is not a contribution, and listing its author would tell a
 * reader somebody is in a conversation they have withdrawn from.
 */
/** How many seats the head names before it starts counting the rest. The drawings show three. */
const SEATS_SHOWN = 3;

const speakersOf = (thread: ThreadView["thread"]): readonly string[] => {
  const seen = new Set<string>();
  for (const reply of thread.replies) {
    if (reply.deleted) continue;
    seen.add(reply.author);
  }
  return [...seen];
};

const PaneQuote = ({ view, viewer }: { readonly view: ThreadView; readonly viewer?: string }) => {
  if (view.scope === "record") return null;
  const passage = view.thread.anchorText?.trim() ?? "";
  if (passage === "" || view.orphaned) return null;
  // THE SAME QUESTION THE UNDERLINE ANSWERS, so the quote here and the mark in the prose agree at
  // a glance. Read from `summariseThread` rather than recomputed: one writer decides whose turn a
  // thread is on, and the chip, the list row and this rule all read it.
  //
  // The attribute goes on the ELEMENT the stylesheet selects. An earlier draft hung it on `#pane`
  // and styled `#pane[data-thread-turn] .pane-quote` -- nothing in the app writes that attribute
  // on `#pane`, so both coloured variants were rules that could never match.
  const turn = viewer === undefined
    ? undefined
    : summariseThread(view.thread, viewer).lastSpeaker === null
      ? "none"
      : summariseThread(view.thread, viewer).yourTurn ? "yours" : "theirs";
  return <blockquote className="pane-quote" data-thread-turn={turn}>{`\u201C${passage}\u201D`}</blockquote>;
};

export const PaneContextView = ({ view, section, turns, viewer }: {
  readonly view: ThreadView;
  readonly section?: { readonly ordinal?: number; readonly title: string } | null;
  readonly turns?: number;
  /** The seat reading. Absent in callers that have no seat; the quote then takes no side's colour. */
  readonly viewer?: string;
}) => {
  const speakers = speakersOf(view.thread);
  return <>
  <PaneQuote view={view} viewer={viewer} />
  {view.thread.proposal !== undefined && <ProposalHeader proposal={view.thread.proposal} />}
  {(section != null || turns !== undefined) && <p className="pane-where">
    {section != null && <>
      {section.ordinal !== undefined &&
        <span className="pane-where-ordinal">§{String(section.ordinal).padStart(2, "0")}</span>}
      <span className="pane-where-section">{section.title}</span>
    </>}
    {/* A COUNT, NOT A STATE. The list row says "no turns yet" because a row has no body to say it
        in; this pane does, two lines below, and saying it twice on one screen is how a reader
        learns to stop reading either. So the head carries the number when there is one and says
        nothing when there is not. */}
    {turns !== undefined && turns > 0 &&
      <span className="pane-where-turns">{turns} {turns === 1 ? "turn" : "turns"}</span>}
    {/* WHO IS IN IT. The drawings carry this and the app did not, so the only way to learn
        whether an agent had been in a thread was to read the whole thread.
        FULL SEATS, not the drawings' short names: "atlas, julian" is prettier and throws away the
        namespace, which is the half distinguishing `agent/atlas` from a person called Atlas.
        BUT NOT ALL OF THEM. The drawings show three, and a real record has six -- measured on
        margin.zettel, where the untrimmed list wrapped to a second line and buried the address and
        the count it was meant to sit beside. Three and a remainder; the whole list is on the
        line's `title`, so nothing is hidden, only folded. */}
    {speakers.length > 0 && <span
      className="pane-where-seats"
      title={speakers.length > SEATS_SHOWN ? speakers.join(", ") : undefined}
    >
      {speakers.slice(0, SEATS_SHOWN).join(", ")}
      {speakers.length > SEATS_SHOWN && ` +${speakers.length - SEATS_SHOWN}`}
    </span>}
  </p>}
  {view.orphaned && <p className="pane-note">{ORPHAN_SENTENCE}</p>}
  </>;
};

type Reply = ThreadView["thread"]["replies"][number];

export const replyRevision = (reply: Reply): string =>
  JSON.stringify([reply.author, reply.blocks, reply.reactions]);

export const replyRenderKey = (reply: Reply, editingHandle?: string | null): string =>
  `${reply.handle}:${reply.handle === editingHandle ? "editing" : replyRevision(reply)}`;

const TextControl = ({ label, children, onClick }: {
  readonly label: string;
  readonly children: string;
  readonly onClick: () => void;
}) => <button
  type="button"
  className="turn-control"
  aria-label={label}
  title={label}
  onClick={(event) => {
    event.stopPropagation();
    onClick();
  }}
>{children}</button>;

// The raw carrier value, ONLY when this reply's own in-reply-to claim names no boundary the
// thread ever held (spec §4's "missing" state). `foldBranches`'s `rootOf` always quarantines a
// missing reply to its own root (branches.ts), so this only ever fires on a row rendered at
// TOP LEVEL -- never on a branch turn -- which is what keeps the glyph honest about where the
// break is: on the reference itself, not on the row's position in the tree.
const danglingValue = (reply: Reply): string | null =>
  reply.inReplyTo !== undefined && reply.inReplyTo.state === "missing" ? reply.inReplyTo.value : null;

// Scrolls to a turn ELSEWHERE in the pane, by the one attribute every turn row already stamps
// (`data-reply`, pane.ts line ~170). Handles are position ids serialized per-record, so a bare
// `document` query is safe even with two threads' turns sharing one host (the multi-sibling
// fixture rule) -- there is nothing to disambiguate.
const scrollToReply = (handle: string): void => {
  document.querySelector<HTMLElement>(`[data-reply="${handle}"]`)?.scrollIntoView();
};

// margin-questions Task 8 (spec §5): DECIDED-ness and slate-drift are THREAD-level facts --
// `questionCardOf` folds a turn's own blocks together with the rulings branched onto it, which
// `blocksToHtml` (one turn's blocks, in isolation) cannot see -- so this is computed HERE, once
// per turn, and handed down as `blocksToHtml`'s optional bag. Two turn shapes care:
//   - a QUESTION turn (its own first block is kind "question") gets `decided`, straight from
//     `questionCardOf(thread, reply).decided !== null` -- this is the controller ruling verbatim.
//   - a RULING turn (its own first block is kind "ruling") gets `rulingQuoteMismatch`, but ONLY
//     when this reply IS the fold's own decided ruling for the question turn it targets
//     (`decided.rulingHandle === reply.handle`) AND that ruling's quote no longer matches the
//     current slate (`decided.quoteMatchesSlate === false`) -- a later, non-deciding ruling (the
//     fold's "dissent" case, spec §4) renders as an ordinary turn, no drift notice, because it
//     never won the paint in the first place.
// Every other turn shape gets `undefined`: `blocksToHtml`'s bag is optional precisely so a
// plain-paragraph turn compiles and renders unchanged.
const marginBlockOpts = (thread: Thread, reply: Reply): BlockRenderOpts | undefined => {
  if (reply.blocks[0]?.kind === "question") {
    const card = questionCardOf(thread, reply);
    return card === null ? undefined : { decided: card.decided !== null };
  }
  if (reply.blocks[0]?.kind === "ruling") {
    if (reply.inReplyTo?.state !== "resolved") return undefined;
    const target = thread.replies.find((r) => r.handle === reply.inReplyTo!.value);
    if (target === undefined) return undefined;
    const card = questionCardOf(thread, target);
    if (card === null || card.decided === null) return undefined;
    return {
      rulingQuoteMismatch: card.decided.rulingHandle === reply.handle && card.decided.quoteMatchesSlate === false,
    };
  }
  return undefined;
};

const TurnView = ({ reply, opts, arriving, pointsAt, thread }: {
  readonly reply: Reply;
  readonly opts: RenderPaneOpts;
  readonly thread: Thread;
  readonly arriving: boolean;
  /**
   * The immediate target of THIS turn's own carrier, when it names something other than the
   * branch's root (a "deep" turn -- spec §3, `foldBranches`'s `BranchTurn.pointsAt`). `null` for
   * every top-level row and for a turn that answers the root directly: the indentation already
   * says that without a pointer.
   */
  readonly pointsAt?: string | null;
}) => {
  const editing = reply.handle === opts.editingHandle;
  const dangling = danglingValue(reply);
  const deepPointer = pointsAt ?? null;
  return <div
    className={`turn${arriving ? " is-arriving" : ""}`}
    data-reply={reply.handle}
    data-rev={replyRevision(reply)}
    data-editing={editing ? "true" : undefined}
    data-points-at={deepPointer ?? undefined}
  >
    <div className="turn-byline">
      {reply.author}
      {dangling !== null && <span className="dangling" title={dangling}>↩</span>}
      {/* The row half of the working spinner (reply-branches slice, Task 10): `opts.workingBranch`
          reaches every `TurnView` for free, because it is a field of the SAME `RenderPaneOpts`
          bag `opts` already is (pane.ts's `renderPane` passes the caller's opts straight through
          `PaneRepliesView`/`BranchGroup` with no extra prop threading) -- so this is the one row,
          root or branch turn alike, whose handle matches the claimed branch. */}
      {opts.workingBranch != null && opts.workingBranch === reply.handle &&
        <span className="working-spinner" aria-hidden="true" title="Working" />}
    </div>
    {editing ? <>
      <div className={TURN_EDIT_HOST_CLASS} />
      <div className="turn-controls is-editing">
        <TextControl label="Save reply" onClick={() => opts.onSaveEdit?.(reply.handle)}>Save</TextControl>
        <TextControl label="Cancel edit" onClick={() => opts.onCancelEdit?.()}>Cancel</TextControl>
      </div>
    </> : <>
      <div className="turn-bodies" ref={root => bindAttachmentStatus(root)} dangerouslySetInnerHTML={{ __html: blocksToHtml(reply.blocks, marginBlockOpts(thread, reply)) }} />
      {opts.agent !== undefined && opts.onReact !== undefined && <ReactionRow
        agent={opts.agent}
        target={reply.handle}
        summaries={reply.reactions}
        onReact={opts.onReact}
      />}
      {(deepPointer !== null || opts.onReplyTarget !== undefined
        || (opts.agent !== undefined && reply.author === opts.agent)) && <div className="turn-controls">
        {deepPointer !== null && <IconButton
          className="turn-control is-icon"
          label="Go to the turn this replies to"
          icon="locate"
          onClick={() => scrollToReply(deepPointer)}
        />}
        {opts.onReplyTarget !== undefined && <TextControl
          label="Reply"
          onClick={() => opts.onReplyTarget?.(reply.handle)}
        >Reply</TextControl>}
        {opts.agent !== undefined && reply.author === opts.agent && <>
          {/* A ruling is a decision, not prose (spec §4): its correction mechanism is a later
              ruling read as dissent, never an in-place edit of the decision itself. Retract
              still applies -- withdrawing a ruling is different from rewriting what it said. */}
          {reply.blocks[0]?.kind !== "ruling" && <IconButton
            className="turn-control is-icon"
            label="Edit reply"
            icon="edit"
            onClick={() => opts.onEdit?.(reply.handle)}
          />}
          <IconButton
            className="turn-control is-icon"
            label="Retract reply"
            icon="retract"
            onClick={() => opts.onRetractReply?.(reply.handle)}
          />
        </>}
      </div>}
    </>}
  </div>;
};

// One branch's worth of rows: the root (top level, exactly as an ungrouped reply renders) when
// it is live, followed by its turns nested inside `div.branch[data-branch-root]` -- ONE level,
// always, because `Branch.turns` (branches.ts) is flat by construction, never a tree. A branch
// with no turns draws NO container at all: that is what keeps a referenceless thread (every
// reply trivially its own root, no turns) byte-identical to the pre-branches flat rendering
// below, the same discipline `renderThread` (zettel-cli/src/reading.ts) already keeps on the
// text side.
const BranchGroup = ({ branch, opts, existingHandles, animateNew, thread }: {
  readonly branch: Branch;
  readonly opts: RenderPaneOpts;
  readonly existingHandles: ReadonlySet<string>;
  readonly animateNew: boolean;
  readonly thread: Thread;
}) => {
  const rootNode = branch.root === null ? null : <TurnView
    reply={branch.root}
    opts={opts}
    arriving={animateNew && !existingHandles.has(branch.root.handle)}
    thread={thread}
    key={replyRenderKey(branch.root, opts.editingHandle)}
  />;

  if (branch.turns.length === 0) return rootNode;

  return <>
    {rootNode}
    <div className="branch" data-branch-root={branch.rootHandle}>
      {branch.root === null && <div className="retracted-root">
        [retracted by {branch.rootRetractedBy ?? "?"}]
      </div>}
      {branch.turns.map((turn) => <TurnView
        reply={turn.reply}
        opts={opts}
        arriving={animateNew && !existingHandles.has(turn.reply.handle)}
        pointsAt={turn.pointsAt}
        thread={thread}
        key={replyRenderKey(turn.reply, opts.editingHandle)}
      />)}
    </div>
  </>;
};

/**
 * How many turns a thread shows before it starts folding, and how many stay visible when it does.
 *
 * Not tuned to a screen height -- the pane scrolls, so height is not the problem. The problem is
 * that the turn waiting on you is the LAST one, and a long thread puts it furthest from where the
 * pane opens.
 *
 * SIX WAS TOO PATIENT. The drawings show a fourteen-turn thread with TWO turns visible and the
 * rest behind one line, and that is the reading the owner asked for -- "at first glance we only
 * see the last 2 or 3 messages". At a ceiling of six a thread had to run past half a dozen turns
 * before it folded anything, so the common case -- four or five turns, one of them owed -- opened
 * as a wall. Four in, three out: a five-turn thread folds two, which is the first point at which
 * folding buys more than the line it costs.
 */
const TURNS_CEILING = 4;
const TURNS_TAIL = 3;

export const PaneRepliesView = ({
  thread,
  opts,
  existingHandles,
  animateNew,
}: {
  readonly thread: ThreadView["thread"];
  readonly opts: RenderPaneOpts;
  readonly existingHandles: ReadonlySet<string>;
  readonly animateNew: boolean;
}) => {
  // The grouping path only engages when some reply actually carries a reference (mirrors
  // `renderThread`'s own `grouped` guard, zettel-cli/src/reading.ts): a referenceless thread's
  // every reply is trivially its own root with no turns, and this keeps that path physically
  // unreachable for the compat arm rather than relying on the fold happening to be a no-op.
  const grouped = thread.replies.some((reply) => reply.inReplyTo !== undefined);

  // A CEILING ON A LONG THREAD.
  //
  // A thread you return to after a week opens on its beginning, and the turn that is actually
  // waiting on you is the one furthest from where the pane starts. Fourteen turns is a wall with
  // the answer at the bottom of it. So past a ceiling the older turns fold, the recent ones stay,
  // and the fold says how many it is holding.
  //
  // REMEMBERED PER THREAD, not per pane: the state is the HANDLE that was expanded, so opening a
  // different thread folds again without an effect to run or a reset to forget. Nothing is
  // destroyed by folding -- every turn is one click away, and the record never changed.
  //
  // ONLY THE FLAT PATH. A branched thread is a tree, and "the last three turns" is not a thing a
  // tree has -- taking the last three of a flattened branch list would cut children away from
  // parents and produce a shape the conversation never had. Branched threads render whole until
  // there is a fold that understands branches.
  const [expandedFor, setExpandedFor] = useState<string | null>(null);
  if (!grouped) {
    const live = thread.replies.filter((reply) => !reply.deleted);
    const folded = expandedFor !== thread.handle && live.length > TURNS_CEILING;
    const shown = folded ? live.slice(-TURNS_TAIL) : live;
    const hidden = live.length - shown.length;
    // A THREAD WITH NO TURNS IS NOT AN EMPTY PANE. It is a conversation somebody opened and has
    // not written in yet -- which is where every comment begins -- so the pane says that, and says
    // whose move it is. A void says only that something is broken.
    if (live.length === 0) {
      return <p className="pane-empty">No turns yet. Write the first below.</p>;
    }
    return <>
      {folded && <button
        type="button"
        className="turns-earlier"
        onClick={() => setExpandedFor(thread.handle)}
      >{hidden} earlier {hidden === 1 ? "turn" : "turns"}</button>}
      {shown.map((reply) => <TurnView
        reply={reply}
        opts={opts}
        arriving={animateNew && !existingHandles.has(reply.handle)}
        thread={thread}
        key={replyRenderKey(reply, opts.editingHandle)}
      />)}
    </>;
  }
  return <>
    {foldBranches(thread).map((branch) => <BranchGroup
      key={branch.rootHandle}
      branch={branch}
      opts={opts}
      existingHandles={existingHandles}
      animateNew={animateNew}
      thread={thread}
    />)}
  </>;
};
