/** @jsxImportSource preact */
// tools/newsprint/web/changes-pane.tsx
//
// The record talking about the document, in one time-ordered ledger. Newest act first.
//
// NO TABS, NO SORT CONTROL, NO MODE SELECTOR. A tab strip with one live option is furniture,
// and a mode implies a persistence question ("does it stick, per record or globally?") that
// not having modes deletes. Scope (below) is a STATE the reader can see and clear, not a mode.
//
// WHAT A ROW SPENDS ITSELF ON, because the first cut spent it wrongly and the result was a
// better-typeset version of the panel this pane replaced:
//
//   the INK is the row.        The derived before/after is the primary content. It is the only
//                              thing here the record actually knows.
//   the MESSAGE is a quote.    `-m` is what the writer SAID they did. It sits beside the ink,
//                              marked as their words, and it can never stand in for them --
//                              a row whose only content is the author's own account of what
//                              they did is the author marking their own homework.
//   the SEAT is a run header.  Six rows repeating one bold seat name differ in the one place
//                              they do not emphasise. Consecutive acts by one hand say the hand
//                              ONCE; the row spends its weight on what happened and where.
//
// TWO RULES THIS FILE MUST NOT BREAK:
//
// (1) UNREAD IS FILE IDENTITY. `readFiles` is the reader-local set of transaction filenames the
//     bell already keeps (attention-persistence.ts). A late-merged offline transaction carries
//     a LOW sequence and is unread the moment it arrives, which is exactly what a seq watermark
//     cannot express -- that module's own header says so. Never derive unread from an index,
//     a count, or arithmetic on either.
// (2) RENDERING AN ACT DOES NOT ACKNOWLEDGE IT. The excerpt below is not the block. Only the
//     block itself, staying readable in the viewport, acknowledges an arrival
//     (attention-read.ts). This module therefore takes NO acknowledgement callback -- it cannot
//     acknowledge anything, which is stronger than remembering not to.
import { agentColor } from "@zettel/marginalia";
import { Fragment, render } from "preact";
import { activityNoun } from "./activity.ts";
import { formatClaimedTime } from "./attribution.ts";
import { inkSegments, sectionCounts, type ActBlock, type ActGroup, type ActInk, type ChangeAct } from "./changes.ts";
import { SeatInitial } from "./seat-initial.tsx";

export interface ChangesPaneState {
  /** The rows, newest first, already run together by `groupActs`. */
  readonly groups: readonly ActGroup[];
  /** The reader-local read set, straight off `AttentionReadLedger.readFiles`. One set, two consumers. */
  readonly readFiles: ReadonlySet<string>;
  /** The block handle the pane is scoped to, or null for the whole ledger. */
  readonly scope: string | null;
  /** A human-readable name for the scoped block, when one is available. */
  readonly scopeLabel?: string;
  /** The selected row's group key. Lights its block on the page; never changes what a row shows. */
  readonly selected: string | null;
  /** Group keys the reader has opened to see the individual transactions inside them. */
  readonly expanded: ReadonlySet<string>;
  /**
   * Each OPENED row's ink, by group key. One entry per changed block, spanning the run.
   *
   * THE CALLER COMPUTES IT, and that is deliberate rather than incidental: `groupInk` replays the
   * document twice per row. A view that fetched its own ink would put those replays on the paint
   * path, where a repaint nobody asked for costs a full history read. Keeping the read at the call
   * site keeps it countable -- and keeps this module a pure function of what it is handed.
   *
   * Amendment 2 narrowed WHICH rows are in here. The ink used to be drawn on every collapsed
   * card, so the pane replayed the document twice for every row on screen whether or not anyone
   * was reading it. The collapsed card is three lines now and the ink lives in the expansion, so
   * a closed pane full of rows costs no replays at all.
   */
  readonly ink: ReadonlyMap<string, readonly ActInk[]>;
  /** One member act's own ink, by transaction filename. Only ever populated for expanded rows. */
  readonly memberInk: ReadonlyMap<string, readonly ActInk[]>;
  /** What arrived since this reader was last here, for the summary line. */
  readonly since: { readonly acts: number; readonly hands: number };
  /** Injected so a test can assert a rendered time without racing the clock. */
  readonly now?: number;
}

export interface ChangesPaneHandlers {
  readonly onSelect: (key: string) => void;
  readonly onToggleExpand: (key: string) => void;
  readonly onClearScope: () => void;
}

/** How much of a block's own text is enough to recognise it in a row. */
const ADDRESS_CHARS = 56;

const clip = (text: string, max: number): string =>
  text.length <= max ? text : `${text.slice(0, max).trimEnd()}…`;

const SeatChip = ({ seat }: { readonly seat: string }) => (
  <span className="changes-seat-chip" style={{ "--agent-color": agentColor(seat) }} aria-hidden="true">
    <SeatInitial seat={seat} />
  </span>
);

/**
 * Where the act landed: the section, then the block inside it. THE EXPANSION'S address.
 *
 * THE HEADING ALONE WAS NOT AN ADDRESS -- it repeated identically down every row of a busy thread
 * and could not tell a reply from a resolve. The block's own words are what distinguish one row
 * from its neighbour, so they are what the row shows; the heading survives as the coarser half of
 * the address. A block that IS its heading says it once rather than twice.
 *
 * This is the OPENED card's grain. Amendment 2 took it off the collapsed card, where one
 * breadcrumb per block joined into prose spent four hundred characters saying "mostly in the
 * Architecture section" -- see `SectionCounts` below.
 */
const Where = ({ block }: { readonly block: ActBlock }) => {
  const own = block.text.trim();
  const heading = block.heading;
  const sameAsHeading = heading !== undefined && heading.trim() === own;
  return (
    <span className="changes-act-where" data-handle={block.handle} data-key={block.key}>
      {heading !== undefined && <span className="changes-where-section">{clip(heading, ADDRESS_CHARS)}</span>}
      {heading !== undefined && !sameAsHeading && <span className="changes-where-sep" aria-hidden="true"> › </span>}
      {!sameAsHeading && (
        own === ""
          ? <span className="changes-where-block is-empty">an empty block</span>
          : <span className="changes-where-block">{clip(own, ADDRESS_CHARS)}</span>
      )}
    </span>
  );
};

/** How many sections a collapsed card will name before it starts counting the rest. */
const SECTIONS_SHOWN = 3;

/**
 * The collapsed card's where-line: sections and counts, loudest first.
 *
 * "Architecture 8 · Presence 1" is the whole of amendment 2 in one line. What it replaced was
 * eight copies of *"Architecture: the easiest thing that is also the right t…"* comma-joined into
 * a paragraph -- every copy truncated at the same character count, every one of them mid-word.
 *
 * NEVER ENUMERATE BLOCK PATHS HERE. The blocks are not lost: they are one line each, with their
 * own ink, inside the expansion. A collapsed card answers *where did the work happen*; the
 * opened one answers *what happened to each block*.
 */
const SectionCounts = ({ blocks }: { readonly blocks: readonly ActBlock[] }) => {
  const sections = sectionCounts(blocks);
  const shown = sections.slice(0, SECTIONS_SHOWN);
  const rest = sections.length - shown.length;
  return (
    <span className="changes-act-line changes-act-places">
      {shown.map((section, index) => (
        <Fragment key={section.label}>
          {index > 0 && <span aria-hidden="true"> · </span>}
          <span className="changes-act-section">{section.label}</span>
          {" "}
          <span className="changes-act-section-count">{section.count}</span>
        </Fragment>
      ))}
      {rest > 0 && <span className="changes-act-more"> · +{rest} more</span>}
    </span>
  );
};

/**
 * The derived change, inside the pane. This is the row's reason to exist.
 *
 * Clipping is drawn as an ellipsis HERE and is never written into the derived text itself, so an
 * assertion about what changed reads the record's characters and not the view's decoration.
 */
const Ink = ({ ink }: { readonly ink: ActInk }) => {
  const segments = inkSegments(ink.before, ink.after);
  if (segments.length === 0) {
    return <p className="changes-ink is-empty">an empty block</p>;
  }
  const changed = segments.some((segment) => segment.kind !== "same");
  return (
    <p className={`changes-ink${changed ? "" : " is-unchanged"}`} data-block={ink.key}>
      {!changed && <span className="changes-ink-note">touched, words unchanged: </span>}
      {segments.map((segment, index) => (
        <Fragment key={index}>
          {segment.clipped === "start" && <span className="changes-ink-clip" aria-hidden="true">…</span>}
          <span className={`changes-ink-${segment.kind}`}>{segment.text}</span>
          {segment.clipped === "end" && <span className="changes-ink-clip" aria-hidden="true">…</span>}
        </Fragment>
      ))}
    </p>
  );
};

/** The writer's own words, marked as a claim and never as a description of the ops. */
const Message = ({ message }: { readonly message: string }) => (
  <blockquote className="changes-act-message" title="the writer's own words, not a description of the ops">
    {message}
  </blockquote>
);

const When = ({ time, now }: { readonly time: number | undefined; readonly now: number | undefined }) => {
  // PROPORTIONAL TO AGE, and still honest about an absent claim, which reads as unclaimed rather
  // than as a manufactured instant. This was `fine` -- minutes inside the hour, then minutes
  // inside the DAY -- which was the overcorrection from six rows all reading "5h ago": nothing
  // five hours old is improved by knowing it was thirteen minutes past. The exact stamp rides on
  // a native `title`: a styled tooltip would be clipped by the pane's own scroll box, and a
  // native one is drawn outside the document flow.
  const claimed = formatClaimedTime(time, now, "proportional");
  return (
    <span
      className={`changes-act-when${time === undefined ? " is-unclaimed" : ""}`}
      title={time === undefined ? "this writer claimed no time" : `claimed by the writer: ${claimed.exact}`}
    >
      {claimed.text}
    </span>
  );
};

/** One transaction, shown inside an opened row. The grain the run was hiding. */
const Member = ({ act, unread, ink, now }: {
  readonly act: ChangeAct;
  readonly unread: boolean;
  readonly ink: readonly ActInk[];
  readonly now: number | undefined;
}) => (
  <li className={`changes-member${unread ? " is-unread" : ""}`} data-file={act.file}>
    <span className="changes-member-head">
      {act.sealedEpoch === undefined ? activityNoun(act.kind, 1) : <span title={`Epoch: ${act.sealedEpoch}`}>sealed to others</span>}
      <When time={act.claimedTime} now={now} />
    </span>
    {ink.map((line) => <Ink key={line.key} ink={line} />)}
    {act.message !== undefined && <Message message={act.message} />}
  </li>
);

const Row = ({ group, readFiles, selected, expanded, ink, memberInk, now, onSelect, onToggleExpand }: {
  readonly group: ActGroup;
  readonly readFiles: ReadonlySet<string>;
  readonly selected: boolean;
  readonly expanded: boolean;
  readonly ink: readonly ActInk[];
  readonly memberInk: ReadonlyMap<string, readonly ActInk[]>;
  readonly now: number | undefined;
  readonly onSelect: (key: string) => void;
  readonly onToggleExpand: (key: string) => void;
}) => {
  const unread = isUnread(group, readFiles);
  const count = group.acts.length;
  // The NEWEST member's claim labels the row, because the row is ordered by its newest arrival.
  const newest = group.acts[0];
  return (
    <li
      className={`changes-act${unread ? " is-unread" : ""}${selected ? " is-selected" : ""}`}
      data-file={group.key}
      data-activity={group.kind}
      data-acts={count}
    >
      {/* THREE LINES, NEVER MORE, collapsed: what happened and when, where it happened, and the
          door to the detail. Two of them live inside the button so the whole card is one click
          target -- the where-line is not a separate destination, it is part of saying which card
          this is. */}
      <button type="button" className="changes-act-go" onClick={() => onSelect(group.key)}>
        <span className="changes-act-line changes-act-head">
          <span className="changes-act-verb" title={newest?.sealedEpoch}>{newest?.sealedEpoch === undefined ? `${count} ${activityNoun(group.kind, count)}` : "sealed to others"}</span>
          <When time={newest?.claimedTime} now={now} />
        </span>
        {group.blocks.length > 0 && <SectionCounts blocks={group.blocks} />}
      </button>
      {/* ALWAYS, not only for runs of more than one. The expansion is where the ink lives now, so
          a card that cannot open is a card whose ink is unreachable -- which is what the control
          being conditional on `count > 1` would mean. */}
      <button
        type="button"
        className="changes-act-expand"
        aria-expanded={expanded}
        onClick={() => onToggleExpand(group.key)}
      >
        {expanded ? "hide" : count === 1 ? "show the ink" : `show ${count} ${activityNoun(group.kind, count)}`}
      </button>
      {expanded && (
        <div className="changes-detail">
          {/* ONE ROW PER CHANGED BLOCK, each on its own line, each with its own before-and-after.
              Never comma-joined -- that instruction is the whole of amendment 2, and the
              collapsed card is where it was being broken. The excerpt spans the RUN: the
              document before the row's oldest act and after its newest. */}
          {/* Driven by the BLOCKS, not by the ink. The blocks are what the record holds; the ink
              is derived from them and can legitimately be absent (a caller that has not read the
              history yet). Iterating the ink instead would make a block with no excerpt vanish
              address and all, which reads as "this act touched nothing". */}
          <ol className="changes-blocks">
            {group.blocks.map((block) => {
              const line = ink.find((candidate) => candidate.key === block.key);
              return (
                <li className="changes-block" key={block.key}>
                  <Where block={block} />
                  {line !== undefined && <Ink ink={line} />}
                </li>
              );
            })}
          </ol>
          {/* BESIDE the diff, never in place of it. A row whose only content is the author's own
              account of what they did is the author marking their own homework. */}
          {newest?.message !== undefined && <Message message={newest.message} />}
          {count > 1 && (
            <ol className="changes-members">
              {group.acts.map((act) => (
                <Member
                  key={act.file}
                  act={act}
                  unread={!readFiles.has(act.file)}
                  ink={memberInk.get(act.file) ?? []}
                  now={now}
                />
              ))}
            </ol>
          )}
        </div>
      )}
      {selected && (
        /* Reserved, not delivered. Doctrine already banked: a revert is an attributed
           counter-write, never history rewriting -- so the control exists to say the slice
           knows where it goes, and is disabled to say it is not this slice. */
        <button
          type="button"
          className="changes-revert"
          disabled
          title="Revert arrives in a later slice — it is an attributed counter-write, never a rewrite of history"
        >
          Revert this act
        </button>
      )}
    </li>
  );
};

/**
 * Where the reader was last: the boundary between unread and read rows.
 *
 * INVARIANT: no unread row ever sits below the rule. That is the whole meaning of the line --
 * "everything below this, you have already read" -- so the rule is anchored to the OLDEST
 * unread row, not to the first (newest) read one.
 *
 * Read rows MAY appear above the rule, and that is correct, not a bug: `markOwnArrivalRead`
 * (GATE 2) puts your own act into `readFiles` the instant it echoes back, and rows render
 * newest-first, so your own act can sit read at the very HEAD of the list while an older act
 * from another seat, further down, is still genuinely unread. A prefix-scan implementation --
 * "the boundary is one before the first read row" -- silently assumes `readFiles` is a
 * contiguous suffix of arrival order, and stops at that head read row even when unread rows
 * remain beneath it. Fix round 1 replaced that scan with this one; do not revert it back to a
 * prefix assumption, however tempting the earlier code reads.
 *
 * A boundary, not a timestamp -- and therefore drawn only when there IS one:
 * - no unread row at all -> nothing is new, no line.
 * - the OLDEST row is itself unread -> there is no read row beneath any unread one, so there is
 *   nothing to mark "last read" against; a rule at the very bottom would be noise.
 */
const boundaryAfter = (
  groups: readonly ActGroup[],
  readFiles: ReadonlySet<string>,
): number | null => {
  let lastUnread = -1;
  for (let index = groups.length - 1; index >= 0; index--) {
    if (isUnread(groups[index]!, readFiles)) { lastUnread = index; break; }
  }
  if (lastUnread === -1) return null;                 // everything read
  if (lastUnread === groups.length - 1) return null;  // the oldest row is itself unread
  return lastUnread;
};

/** A row is unread while ANY transaction inside it is. Read straight off the set -- rule (1). */
const isUnread = (group: ActGroup, readFiles: ReadonlySet<string>): boolean =>
  group.acts.some((act) => !readFiles.has(act.file));

/**
 * The boundary, SAID rather than drawn.
 *
 * "Since you were last here" is the honest anchor because it is the one the ledger actually keeps
 * -- a set of transaction files this reader has seen, not a clock reading and not a sequence
 * number. It used to be a sentence at the top of the pane and a bare copper hairline three
 * hundred pixels down it, and the two were never in the same glance: the sentence said HOW MUCH
 * was new, the rule said WHERE it stopped, and the reader had to hold one while finding the
 * other. A heading does both, and does it where the rows change meaning.
 *
 * The second heading is not decoration either. Without it the rows below the rule belong to no
 * stated group, so the rule reads as a divider whose bottom half is unnamed.
 */
const Boundary = ({ since }: {
  readonly since: { readonly acts: number; readonly hands: number };
}) => (
  <li className="changes-band" data-band="since">
    <span className="changes-band-label">Since you were last here</span>
    <span className="changes-band-count">
      {since.acts} {since.acts === 1 ? "act" : "acts"}
      {", "}
      {since.hands} {since.hands === 1 ? "hand" : "hands"}
    </span>
  </li>
);

const Earlier = () => (
  <li className="changes-band" data-band="earlier">
    <span className="changes-band-label">Earlier</span>
  </li>
);

/**
 * NOTHING NEW IS STILL AN ANSWER, and it needs a different shape from the bands.
 *
 * A band is a heading over a group of rows. With nothing new there is no group to head, and a
 * band reading "Nothing new since you were last here" would sit above every row in the record,
 * claiming them all as news. So the empty case stays a sentence -- which is what it is.
 */
const NothingNew = ({ total }: { readonly total: number }) => (
  <p className="changes-since">
    Nothing new since you were last here — {total} {total === 1 ? "act" : "acts"} in all.
  </p>
);

/** Exported so `pane-chrome.tsx` can compose it into the pane's one tree. */
export const ChangesPane = ({ state, handlers }: {
  readonly state: ChangesPaneState;
  readonly handlers: ChangesPaneHandlers;
}) => {
  const boundary = boundaryAfter(state.groups, state.readFiles);
  return (
    <div className="changes">
      {/* NO HEADER HERE. The title and the close control moved to `pane-stack.tsx`, which draws
          `[back] Title [close]` once for every root and every depth. A root that draws its own is
          the per-root header logic the three-pane design exists to delete, and
          `pane-stack.test.ts` reddens when the three roots stop producing an identical shape. */}
      {state.scope !== null && (
        <p className="changes-scope" data-handle={state.scope}>
          Showing {state.scopeLabel ?? "one block"} — {state.groups.length} {state.groups.length === 1 ? "act" : "acts"}
          {" · "}
          <button type="button" className="changes-scope-clear" onClick={handlers.onClearScope}>show all</button>
        </p>
      )}
      {state.since.acts === 0 && state.groups.length > 0 && <NothingNew
        total={state.groups.reduce((sum, group) => sum + group.acts.length, 0)}
      />}
      {state.groups.length === 0
        ? <p className="changes-empty">nothing has happened here yet</p>
        : (
          <ol className="changes-list">
            {/* Only when there IS something new. A band saying "0 acts, 0 hands" is a heading for
                an empty group, which is worse than the sentence it replaced. */}
            {state.since.acts > 0 && <Boundary since={state.since} />}
            {/* The key belongs on the MAPPED element -- the Fragment -- not on a child inside
                it. A keyless fragment in a `.map` reconciles by position, which is exactly wrong
                for a list whose head grows as new acts arrive. */}
            {state.groups.map((group, index) => {
              // A run header appears when the hand CHANGES, so consecutive rows by one seat name
              // that seat once. The chip carries identity; the rows carry what happened.
              const previous = index === 0 ? undefined : state.groups[index - 1];
              const newHand = previous === undefined || previous.seat !== group.seat;
              return (
                <Fragment key={group.key}>
                  {newHand && (
                    <li className="changes-run" data-seat={group.seat}>
                      <SeatChip seat={group.seat} />
                      {group.agentShaped
                        ? <em className="changes-seat">{group.seat}</em>
                        : <span className="changes-seat">{group.seat}</span>}
                    </li>
                  )}
                  <Row
                    group={group}
                    readFiles={state.readFiles}
                    selected={state.selected === group.key}
                    expanded={state.expanded.has(group.key)}
                    ink={state.ink.get(group.key) ?? []}
                    memberInk={state.memberInk}
                    now={state.now}
                    onSelect={handlers.onSelect}
                    onToggleExpand={handlers.onToggleExpand}
                  />
                  {boundary === index && <Earlier />}
                </Fragment>
              );
            })}
          </ol>
        )}
      {/* ACTS, not rows. The cards count acts ("4 revisions"); a header counting GROUPS made two
          true numbers read as a contradiction -- see `ChangesView.since`. It sits at the foot
          because it is the scale of the whole record, which is context rather than news. */}
      <p className="changes-footnote">
        {(() => {
          const acts = state.groups.reduce((sum, group) => sum + group.acts.length, 0);
          const seats = new Set(state.groups.map((group) => group.seat)).size;
          return `${acts} ${acts === 1 ? "act" : "acts"} in this record, by ${seats} ${seats === 1 ? "seat" : "seats"}.`;
        })()}
        <br />
        Ordered by arrival. Times are the writer's own claim.
      </p>
    </div>
  );
};

/**
 * Mount the ledger into a host the CALLER owns.
 *
 * This module no longer mints a host, and no longer exports an unmounter. The pane used to build
 * its own `#pane-changes` inside `#pane` and hand back a clear function that every site moving the
 * stack had to remember to call. Both belong to `pane-chrome.tsx` now: it owns the one
 * host (`chromeHost` / `PANE_CHROME_HOST_ID`) that answers the reason a host is needed at all --
 * preact's `render(vnode, parent)` claims a container's existing children as excess DOM the first
 * time it renders into one, which against this exact dock REBRANDED `#pane-body`, id stripped and
 * class overwritten, because it was a `div` in the right position. Unmounting is the renderer's
 * job there: a root the chrome tree does not render is gone, with nobody remembering anything.
 *
 * This function survives because a test can point it at a bare `div` and read the result.
 */
export const renderChangesPane = (
  host: HTMLElement,
  state: ChangesPaneState,
  handlers: ChangesPaneHandlers,
): void => {
  render(<ChangesPane state={state} handlers={handlers} />, host);
};
