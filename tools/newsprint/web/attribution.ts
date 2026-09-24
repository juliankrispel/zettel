import { runLength, type AgentId, type Doc, type PositionId, type Run, type Transaction } from "@zettel/model";
import { agentColor } from "@zettel/marginalia";
import { clearEnvelopeOf, parseAnyTxn } from "@zettel/collaboration";
import { h, render } from "preact";
import { MastheadAttributionView } from "./attribution-view.tsx";
import { initialOf } from "./mention-menu.ts";

export interface TxnClaim {
  readonly agent: AgentId;
  readonly range: string;
  readonly time?: number;
}

export interface AttributionIndex {
  readonly byId: ReadonlyMap<string, { readonly seat: AgentId; readonly time?: number }>;
  readonly newestRecordTime?: number;
}

export interface MastheadSeat {
  readonly seat: AgentId;
  readonly liveCount: number;
  readonly agentShaped: boolean;
}

export interface MastheadAttribution {
  readonly seats: readonly MastheadSeat[];
  readonly revisedTime?: number;
}

export interface BlockCaption {
  readonly blockId: string;
  readonly seat: AgentId;
  readonly others: number;
  readonly time?: number;
}

export interface AttributionPainter {
  readonly paintNow: () => void;
  readonly schedule: () => void;
  readonly selectionChanged: () => void;
}

export const idKey = (id: PositionId): string => `${id.agent}:${id.counter}`;

export const agentShaped = (seat: AgentId): boolean => seat.includes("/");

export const claimsFromFiles = (files: readonly { readonly json: string }[]): readonly TxnClaim[] =>
  files.map((f) => {
    const env = clearEnvelopeOf(parseAnyTxn(f.json));
    return env.meta.time === undefined
      ? { agent: env.agent, range: env.range }
      : { agent: env.agent, range: env.range, time: env.meta.time };
  });

const rangeBounds = (range: string): { from: number; to: number } => {
  const [a, b] = range.split("-");
  const from = Number(a);
  return { from, to: b === undefined ? from : Number(b) };
};

export const buildAttributionIndex = (claims: readonly TxnClaim[]): AttributionIndex => {
  const byId = new Map<string, { seat: AgentId; time?: number }>();
  let newestRecordTime: number | undefined;
  for (const claim of claims) {
    if (claim.time !== undefined && (newestRecordTime === undefined || claim.time > newestRecordTime)) {
      newestRecordTime = claim.time;
    }
    const { from, to } = rangeBounds(claim.range);
    for (let counter = from; counter <= to; counter++) {
      const key = `${claim.agent}:${counter}`;
      if (!byId.has(key)) {
        byId.set(key, claim.time === undefined ? { seat: claim.agent } : { seat: claim.agent, time: claim.time });
      }
    }
  }
  return newestRecordTime === undefined ? { byId } : { byId, newestRecordTime };
};

/** Fold claims into an existing index in place, preserving buildAttributionIndex's first-wins rule. */
const foldClaimsInto = (
  byId: Map<string, { seat: AgentId; time?: number }>,
  claims: readonly TxnClaim[],
  newestSoFar: number | undefined,
): number | undefined => {
  let newest = newestSoFar;
  for (const claim of claims) {
    if (claim.time !== undefined && (newest === undefined || claim.time > newest)) newest = claim.time;
    const { from, to } = rangeBounds(claim.range);
    for (let counter = from; counter <= to; counter++) {
      const key = `${claim.agent}:${counter}`;
      // FIRST WINS, exactly as buildAttributionIndex does. Sound incrementally because the
      // earlier claims were folded in on an earlier call, in order -- so "first" still means
      // the same claim it would have in a whole-history rebuild.
      if (!byId.has(key)) {
        byId.set(key, claim.time === undefined ? { seat: claim.agent } : { seat: claim.agent, time: claim.time });
      }
    }
  }
  return newest;
};

/**
 * THE CACHE KEY WAS THE THING THAT ALWAYS CHANGES.
 *
 * This memoized on `files.length`, so it hit only while the record stood still -- and a keystroke
 * appends a transaction. Every keystroke therefore re-parsed EVERY transaction in the record
 * (`claimsFromFiles` -> `parseAnyTxn` over the whole log) and rebuilt the index by walking every
 * counter of every claim. Cost is O(entire history) per character, so it degrades as a record
 * grows and is invisible on a young one. Measured in Chrome on a real board (2,000 transactions,
 * counters to ~43,800) on 2026-09-24: one keystroke = 459ms, of which buildAttributionIndex was
 * 139ms self (59%) and parseAnyTxn 39ms (17%) -- 77% of the frame, reported as "typing has got
 * slow".
 *
 * Transactions are APPEND-ONLY (the record's central invariant), so the previous answer is never
 * wrong, only short: when the file list has grown and the prefix we already folded in is still
 * intact, parse and fold ONLY the new tail. A shrunk list, or a changed prefix (a different
 * record, a reload), falls back to the full `build` -- which stays injectable for callers and is
 * still the only path on a cold start.
 */
export const createAttributionIndexCache = (
  build: (claims: readonly TxnClaim[]) => AttributionIndex = buildAttributionIndex,
): ((files: readonly { readonly json: string }[]) => AttributionIndex) => {
  let seenLength = -1;
  let lastFile: { readonly json: string } | null = null;
  let lastJson: string | null = null;
  let byId: Map<string, { seat: AgentId; time?: number }> | null = null;
  let newestRecordTime: number | undefined;
  let cached: AttributionIndex | null = null;
  return (files) => {
    if (cached !== null && files.length === seenLength) return cached;
    // The prefix is intact when the file that ENDED it is still the same file. Identity first --
    // a caller that keeps its array costs nothing to check -- then the text, for one that rebuilds
    // its wrappers around the same append-only log. Either way one comparison, never a scan.
    const boundary = seenLength > 0 ? files[seenLength - 1] : undefined;
    const prefixIntact = seenLength === 0
      || (boundary !== undefined && (boundary === lastFile || boundary.json === lastJson));
    if (cached !== null && byId !== null && files.length > seenLength && prefixIntact) {
      const tail = files.slice(seenLength);
      newestRecordTime = foldClaimsInto(byId, claimsFromFiles(tail), newestRecordTime);
    } else {
      const fresh = build(claimsFromFiles(files));
      byId = new Map(fresh.byId);
      newestRecordTime = fresh.newestRecordTime;
    }
    seenLength = files.length;
    lastFile = files.length > 0 ? (files[files.length - 1] ?? null) : null;
    lastJson = lastFile === null ? null : lastFile.json;
    // A NEW wrapper each time the content changed, so a caller memoizing on the index's identity
    // still sees a change; the map inside is shared, which is what makes the fold O(new claims).
    cached = newestRecordTime === undefined ? { byId } : { byId, newestRecordTime };
    return cached;
  };
};

const authorOfRun = (run: Run): AgentId => run.kind === "text" ? run.startId.agent : run.id.agent;

export const mastheadAttribution = (doc: Doc, index: AttributionIndex): MastheadAttribution => {
  const counts = new Map<AgentId, number>();
  for (const run of doc.store.runs()) {
    if (run.deleted === true) continue;
    if (run.kind !== "text") continue;
    const seat = authorOfRun(run);
    counts.set(seat, (counts.get(seat) ?? 0) + runLength(run));
  }
  const seats = [...counts]
    .map(([seat, liveCount]) => ({ seat, liveCount, agentShaped: agentShaped(seat) }))
    .sort((a, b) => b.liveCount - a.liveCount || a.seat.localeCompare(b.seat));
  return index.newestRecordTime === undefined ? { seats } : { seats, revisedTime: index.newestRecordTime };
};

interface PendingBlockCaption {
  readonly id: PositionId;
  readonly counts: Map<AgentId, number>;
  length: number;
  time?: number;
}

export const blockCaptions = (doc: Doc, index: AttributionIndex): readonly BlockCaption[] => {
  const out: BlockCaption[] = [];
  let current: PendingBlockCaption | undefined;
  const flush = (): void => {
    if (current === undefined || current.length === 0) return;
    const ranked = [...current.counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    const [seat] = ranked[0]!;
    out.push(current.time === undefined
      ? { blockId: idKey(current.id), seat, others: ranked.length - 1 }
      : { blockId: idKey(current.id), seat, others: ranked.length - 1, time: current.time });
  };

  for (const run of doc.store.runs()) {
    if (run.deleted === true) continue;
    if (run.kind === "marker") {
      flush();
      current = { id: run.id, counts: new Map(), length: 0 };
      continue;
    }
    if (current === undefined) continue;
    const len = runLength(run);
    const seat = authorOfRun(run);
    current.length += len;
    current.counts.set(seat, (current.counts.get(seat) ?? 0) + len);
    if (run.kind === "text") {
      for (let i = 0; i < run.text.length; i++) {
        const claim = index.byId.get(`${run.startId.agent}:${run.startId.counter + i}`);
        if (claim?.time !== undefined && (current.time === undefined || claim.time > current.time)) current.time = claim.time;
      }
    } else {
      const claim = index.byId.get(idKey(run.id));
      if (claim?.time !== undefined && (current.time === undefined || claim.time > current.time)) current.time = claim.time;
    }
  }
  flush();
  return out;
};

/**
 * How much resolution a surface wants.
 *
 * `coarse` is the caption's and the masthead's answer -- one number beside a name, where "5h ago"
 * is as much as the glance can use.
 *
 * `fine` was the changes pane's, and it was the OVERCORRECTION from six rows all reading
 * "5h ago": the ledger's job is to separate acts from each other, so the pane reached for
 * minutes. `5h 13m ago` is false precision -- nothing five hours old is improved by a minute --
 * and amendment 2 replaced it with `proportional`. Nothing in this codebase asks for `fine` any
 * more; it survives as the name of a decision, and the next surface tempted by it should read
 * this sentence first.
 *
 * `proportional` is the answer the pane takes now: minutes under an hour, whole hours under a
 * day, the weekday beyond that. The resolution follows the age rather than the surface, so rows
 * separate where separation is real and stop pretending where it is not.
 */
export type TimePrecision = "coarse" | "fine" | "proportional";

/**
 * A claimed time, in words. NEVER FAKED: an absent claim says so.
 *
 * `time unclaimed` is the whole point of the `undefined` arm. A writer's envelope carries the
 * clock it felt like carrying, and nothing verifies it; a surface that filled the gap with the
 * arrival time, or with "just now", would be manufacturing a fact the record does not hold. The
 * pane repeats the same honesty on its face -- order is arrival, time is a claim -- so the two
 * statements agree.
 */
export const formatClaimedTime = (
  time: number | undefined,
  now: number = Date.now(),
  precision: TimePrecision = "coarse",
): { text: string; exact: string } => {
  if (time === undefined) return { text: "time unclaimed", exact: "time unclaimed" };
  const delta = Math.max(0, now - time);
  const minute = 60_000, hour = 60 * minute, day = 24 * hour;
  let text: string;
  if (delta < minute) text = "just now";
  else if (delta < hour) text = `${Math.floor(delta / minute)}m ago`;
  else if (delta < day) {
    const hours = Math.floor(delta / hour);
    const minutes = Math.floor((delta % hour) / minute);
    text = precision === "fine" && minutes > 0 ? `${hours}h ${minutes}m ago` : `${hours}h ago`;
  }
  // PROPORTIONAL, past a day, names the DAY. `5d ago` is a subtraction the reader has to
  // perform; "Sunday" is the thing they were going to work out. Amendment 2 to the changes-pane
  // spec asks for precision proportional to age, and this is the step the coarse scale was
  // missing -- it went straight from hours to an arithmetic count of days.
  else if (precision === "proportional" && delta < 7 * day) {
    text = new Intl.DateTimeFormat("en-US", { weekday: "long", timeZone: "UTC" })
      .format(new Date(time));
  }
  else if (delta < 7 * day) text = `${Math.floor(delta / day)}d ago`;
  else text = new Date(time).toISOString().slice(0, 10);
  return { text, exact: new Date(time).toISOString() };
};

/**
 * HOW LONG AGO THE SERVER SAW THIS RECORD CHANGE -- an OBSERVATION, not a claim.
 *
 * `formatClaimedTime` above exists because a transaction's `meta.time` is whatever clock the
 * writer felt like carrying, so it refuses to fill an absent claim. This is the other kind: the
 * server's own `stat` of its own filesystem (`ShelfDocument.active`), which can be stated plainly
 * and ordered on. Two functions, because the difference between them is the whole point.
 *
 * `short` is what a shelf row prints beside a disc ("8m"); `long` is the sentence's tail
 * ("8m ago"). An unparseable or absent observation yields null -- the row then says nothing about
 * time rather than inventing a moment.
 */
export const formatObservedTime = (
  observed: string | undefined,
  now: number = Date.now(),
): { readonly short: string; readonly long: string } | null => {
  if (observed === undefined) return null;
  const seen = Date.parse(observed);
  if (!Number.isFinite(seen)) return null;
  const delta = Math.max(0, now - seen);
  const minute = 60_000, hour = 60 * minute, day = 24 * hour;
  if (delta < minute) return { short: "now", long: "just now" };
  if (delta < hour) return { short: `${Math.floor(delta / minute)}m`, long: `${Math.floor(delta / minute)}m ago` };
  if (delta < day) return { short: `${Math.floor(delta / hour)}h`, long: `${Math.floor(delta / hour)}h ago` };
  if (delta < 7 * day) return { short: `${Math.floor(delta / day)}d`, long: `${Math.floor(delta / day)}d ago` };
  const date = new Date(seen).toISOString().slice(0, 10);
  return { short: date.slice(5), long: `on ${date}` };
};

export const captionText = (caption: BlockCaption, now?: number): string => {
  const owner = caption.others === 0 ? caption.seat : `${caption.seat} +${caption.others}`;
  return `${owner} · ${formatClaimedTime(caption.time, now).text}`;
};

export const laneMarkText = (caption: BlockCaption): string =>
  `${initialOf(caption.seat)}${caption.others === 0 ? "" : `+${caption.others}`}`;

export const renderMastheadAttribution = (host: HTMLElement, masthead: MastheadAttribution, now?: number): void => {
  const revised = formatClaimedTime(masthead.revisedTime, now);
  render(h(MastheadAttributionView, { masthead, revised: revised.text }), host);
  host.setAttribute("aria-label", `revised ${revised.exact}`);
};

/**
 * The lane mark: ABSENT BY DEFAULT, present only when it has something to say.
 *
 *   default            nothing                                   --
 *   changed            a VERTICAL rule in amber, spanning        changed since you last read
 *                      the block's height                        (reader-local)
 *   hover, on a mark   the seat's initials, today's pill          who
 *   click, on a mark   scopes the changes pane to this block      why       (main.ts)
 *
 * This replaces "one mark, three depths" (amendment 1 to the changes-pane spec). The resting
 * hairline said "this block has a recorded hand", which is true of every block in the document
 * -- a mark beside everything, always, which a reader learns within a day to stop looking at.
 * The lane is where the amber has to work, so the lane is kept empty until there is amber.
 *
 * Hover is CONDITIONAL ON CLICK, and that is a delivery rule, not a taste: initials on hover are
 * a preview of a destination. `main.ts` wires the click to `openChanges(block.id, ...)`, and if
 * that wiring ever leaves, the pill leaves with it rather than telling a reader a name and
 * offering nothing to do about it.
 *
 * The vertical rule SPANS THE BLOCK because the extent is information -- it says *this block,
 * this much of it* -- and because a short horizontal dash in the left margin reads as list
 * furniture in a document full of lists. In the gutter the height is the block's and the sheet
 * may not pin it; the one exception is below 760px, where the lane has collapsed, there is no
 * gutter to stand in, and the mark falls back to sitting above its block.
 *
 * The retired L1 avatar's geometry claims still travel -- the blockquote offset, and the
 * sub-760px fallback where the lane collapses and the mark moves above its block -- and they now
 * apply to the amber state alone, since it is the only state there is.
 *
 * `lit` is a set of `agent:counter` block keys, supplied by the caller from the reader-local
 * read ledger. It is not derived here and it is not persisted here: this function paints what
 * it is told, and clears every mark it is not told about, so a stale lit block cannot survive
 * a repaint. That seam is unchanged by the amendment; only what an unlit block gets is.
 */
/**
 * Above this many attributed blocks, an all-lit lane is a wall rather than a pointer.
 *
 * A judgement, not a derivation -- see the note inside `applyBlockCaptions`. Named so it is one
 * number in one place rather than a literal somebody re-tunes in a hurry.
 */
const LANE_WALL_BLOCKS = 4;

export const applyBlockCaptions = (
  editorEl: HTMLElement,
  captions: readonly BlockCaption[],
  now?: number,
  lit: ReadonlySet<string> = new Set(),
): void => {
  const byBlock = new Map(captions.map((caption) => [caption.blockId, caption]));
  for (const el of editorEl.querySelectorAll<HTMLElement>("[data-attribution-caption], [data-lane-mark]")) {
    el.removeAttribute("data-attribution-caption");
    el.removeAttribute("data-lane-mark");
    el.removeAttribute("data-lane-lit");
    el.removeAttribute("data-attribution-time");
    el.removeAttribute("aria-label");
    el.removeAttribute("title");
    el.style.removeProperty("--zattrib-color");
    el.classList.remove("zattrib-hover");
    el.classList.remove("zattrib-caret");
  }
  // A MARK THAT MARKS EVERYTHING MARKS NOTHING -- once "everything" is enough to be a wall.
  //
  // The lane is a POINTER: these blocks changed since you were last here, those did not. When the
  // lit set covers every attributed block there is no "those", and a rule beside every paragraph
  // carries as much information as no rule at all -- while costing a copper stripe down the whole
  // length of a document somebody is trying to read. Reported from a real record: 64 blocks, 64
  // rules.
  //
  // THE SIZE TEST IS A JUDGEMENT AND IS WRITTEN AS ONE. My first cut suppressed on the ratio
  // alone -- all-lit means no contrast at any size -- and a test caught it doing the wrong thing
  // to a ONE-block document, where the mark still points at something a reader can hold and the
  // stripe costs nothing. Uninformative and unbearable are different properties, and it is the
  // second one that hurts. Four is where a column of them stops reading as a few marks; it is not
  // derived from anything and should be moved if a real record argues for it.
  const attributed: { readonly el: HTMLElement; readonly key: string; readonly caption: BlockCaption }[] = [];
  for (const el of editorEl.querySelectorAll<HTMLElement>("[data-z]")) {
    const key = el.dataset["z"];
    const caption = key === undefined ? undefined : byBlock.get(key);
    if (caption === undefined || key === undefined) continue;
    attributed.push({ el, key, caption });
  }
  const litHere = attributed.filter(({ key }) => lit.has(key)).length;
  const everythingIsNew = attributed.length > LANE_WALL_BLOCKS && litHere === attributed.length;

  for (const { el, key, caption } of attributed) {
    const time = formatClaimedTime(caption.time, now);
    el.setAttribute("data-attribution-caption", captionText(caption, now));
    el.setAttribute("data-attribution-time", time.text);
    el.setAttribute("aria-label", `${captionText(caption, now)}; ${time.exact}`);
    el.style.setProperty("--zattrib-color", agentColor(caption.seat));
    // ABSENT BY DEFAULT. A block with a recorded hand and nothing new to say gets its caption
    // (which is aria and title, not lane furniture) and no mark at all. `data-lane-mark` is the
    // selector everything downstream keys on -- the sheet's rule, the hover resolver below, and
    // main.ts's click-to-scope -- so an unchanged block is untouchable and unhoverable by
    // construction rather than by a second condition each of those three has to remember.
    if (!lit.has(key) || everythingIsNew) continue;
    // Set TOGETHER, always. `data-lane-mark` carries the pill's text and is what the hit tests
    // find; `data-lane-lit` is what the sheet paints under. Two attributes for one state is
    // deliberate belt-and-braces after the amendment: a future edit that reinstates a resting
    // mark by emitting `data-lane-mark` for every block still paints nothing.
    el.setAttribute("data-lane-mark", laneMarkText(caption));
    el.setAttribute("data-lane-lit", "");
  }
};

/**
 * The card's TIME (Task 6, docs/question-cards spec). `packages/view-dom` renders the HAND
 * (`decorateQuestion`, from ids already in the `Doc`) but cannot render the TIME: `Doc` is
 * `{ store, markOps }` with no timestamps, and `MarkOp` carries none either -- a claimed time
 * lives only in a txn envelope's `meta.time`, and CLAUDE.md forbids wall-clock time inside Doc
 * content, so threading a time map into `render()` would smuggle envelope data into a pure
 * projection: the second attribution path the spec forbids. This is the ONE additional consumer
 * of the SAME `AttributionIndex`/`blockCaptions` this file already builds for every other
 * caption on the surface -- no new derivation, no new path.
 *
 * `[data-z-question-asked]` is decorated with the QUESTION's OWN block caption (the block whose
 * marker+text run is the question's own prose -- exactly what `blockCaptions` reports for that
 * block, the same fold every other captioned block on this surface reads by). `[data-z-question-
 * ruled]`, when present (only once `data-z-question="decided"` and a live `chosen` claim exist --
 * see `decorateQuestion`'s own guard), is decorated with the CHOSEN OPTION's own block caption --
 * found via `question.querySelector("[data-z-chosen]")`, a bare first-match query.
 *
 * That query is safe, but NOT because the record holds at most one live `chosen` claim -- it
 * can lawfully hold two (fix round 1's amendment, "Singular is a property of the READING, not
 * of the record": a union merge of two concurrent rulings). What makes the first DOM match the
 * ONLY DOM match is the READ-TIME render fix in `decorateQuestion` (render.ts): it resolves the
 * sibling contest itself (`resolveAmongSiblings`, @zettel/model) and sets `data-z-chosen` on
 * EXACTLY the resolved winner, never on every option carrying a live claim -- so this function
 * re-derives no "which option won" logic of its own, but it is *depending on* `decorateQuestion`
 * to keep that invariant (at most one `[data-z-chosen]` per question), not on anything the
 * record itself guarantees. A future change to `decorateQuestion` that ever set the attribute on
 * more than one option would silently break this call, not loudly.
 *
 * Sets `data-attribution-time`/`title`/`aria-label`, the SAME trio `applyBlockCaptions` sets on
 * every `[data-z]` block -- so a reader (or a test) reads a question card's time exactly where it
 * already reads every other block's, not through a second convention grown just for cards.
 *
 * Idempotent and re-applied on every paint (called from `paintNow`, below, right after
 * `applyBlockCaptions`): `decorateQuestion` rebuilds the asked/ruled spans FROM SCRATCH on every
 * reconcile pass (`clearQuestionDecoration` removes them, a fresh render re-creates them), so a
 * time set once at initial mount would not survive the next edit anywhere in the document.
 *
 * Fix round 1 minor: `blockCaptions(doc, index)` is an O(doc) fold, and `paintNow` already ran
 * it once for `applyBlockCaptions` -- calling it again here unconditionally cost ~0.95ms/300
 * blocks on EVERY paint (local edit, peer arrival), including documents with zero question
 * cards. The querySelectorAll below is the doc-free guard (a document with no `[data-z-
 * question]` has nothing for this function to do), matching `decorateQuestion`'s own doc-free
 * pre-filters (render.ts) rather than passing `blockCaptions`' own array in, which would change
 * this function's public signature for a cost that is already zero on the common case.
 */
export const applyQuestionCardTimes = (editorEl: HTMLElement, doc: Doc, index: AttributionIndex, now?: number): void => {
  const questions = editorEl.querySelectorAll<HTMLElement>("[data-z-question]");
  if (questions.length === 0) return;
  const captions = new Map(blockCaptions(doc, index).map((c) => [c.blockId, c] as const));
  const decorate = (el: HTMLElement, blockKey: string | undefined): void => {
    const caption = blockKey === undefined ? undefined : captions.get(blockKey);
    const time = formatClaimedTime(caption?.time, now);
    el.setAttribute("data-attribution-time", time.text);
    el.setAttribute("title", time.exact);
    el.setAttribute("aria-label", time.exact);
  };
  for (const question of questions) {
    const questionKey = question.dataset["z"];
    const asked = question.querySelector<HTMLElement>("[data-z-question-asked]");
    if (asked !== null) decorate(asked, questionKey);
    const ruled = question.querySelector<HTMLElement>("[data-z-question-ruled]");
    if (ruled !== null) {
      const chosen = question.querySelector<HTMLElement>("[data-z-chosen]");
      decorate(ruled, chosen?.dataset["z"]);
    }
  }
};

const hoverState = new WeakMap<HTMLElement, HTMLElement | null>();
const hoverCleanup = new WeakMap<HTMLElement, () => void>();

const setHoverCaption = (editorEl: HTMLElement, next: HTMLElement | null): void => {
  const prev = hoverState.get(editorEl) ?? null;
  if (prev === next) return;
  prev?.classList.remove("zattrib-hover");
  if (next !== null) next.classList.add("zattrib-hover");
  hoverState.set(editorEl, next);
};

export const syncHoverCaption = (editorEl: HTMLElement): void => {
  hoverCleanup.get(editorEl)?.();
  const onMove = (event: PointerEvent) => {
    const start = event.target instanceof Element
      ? event.target
      : event.target instanceof Node ? event.target.parentElement : null;
    const block = start?.closest<HTMLElement>("[data-lane-mark]") ?? null;
    setHoverCaption(editorEl, block !== null && editorEl.contains(block) ? block : null);
  };
  const onLeave = () => setHoverCaption(editorEl, null);
  editorEl.addEventListener("pointermove", onMove);
  editorEl.addEventListener("pointerleave", onLeave);
  hoverCleanup.set(editorEl, () => {
    editorEl.removeEventListener("pointermove", onMove);
    editorEl.removeEventListener("pointerleave", onLeave);
  });
};

export const syncCaretCaption = (editorEl: HTMLElement): void => {
  for (const el of editorEl.querySelectorAll<HTMLElement>(".zattrib-caret")) el.classList.remove("zattrib-caret");
};

export const createAttributionPainter = (opts: {
  readonly editorEl: HTMLElement;
  readonly mastheadEl: HTMLElement;
  // `Doc | null`, AND NULL IS A REAL ANSWER. This used to be `() => Doc`, and main.ts satisfied it
  // with `() => editor!.doc` -- a non-null assertion over a variable that is LEGITIMATELY null
  // before boot's first mount completes and, in general, for any window between an
  // `editor.destroy()` and the next `mountEditor()` call (a future remount; `main.ts`'s `editor`
  // module variable starts and stays `null` until `mountEditor` first assigns it). `schedule()`
  // defers, so any paint already scheduled before that assignment completes runs AFTER it and
  // threw `TypeError: Cannot read properties of null (reading 'doc')` -- uncaught, on every
  // affected paint. (The original way this was discovered was the time machine's scrub mode,
  // which tore the editor down for the whole of a scrub session; Task 8 retired scrub, but the
  // null window it exposed is a property of the mount lifecycle, not of scrub.)
  //
  // Widening the type is the fix at the responsible seam, rather than cancelling the pending paint
  // on teardown. Cancellation would silence THIS caller's throw while leaving the signature still
  // claiming a doc always exists, so the next deferred path (or the next caller that forgets to
  // cancel) reintroduces the same crash -- the guard would live at the call site while the lie
  // lived in the type. Absence refuses; it never substitutes (house law): there is no document to
  // attribute while no editor is mounted, so the honest paint is NO paint, and the caller is now
  // forced to say so in the type rather than assert it away.
  readonly doc: () => Doc | null;
  readonly index: () => AttributionIndex;
  readonly defer?: (fn: () => void) => void;
  /**
   * Block keys changed since this reader last read, for the lit state. Reader-local and
   * DERIVED, never stored: it comes from the same read ledger the bell and the pane share.
   * Absent means nothing is lit, which is the correct answer before the ledger has hydrated.
   */
  readonly lit?: () => ReadonlySet<string>;
}): AttributionPainter => {
  const defer = opts.defer ?? ((fn) => { setTimeout(fn, 0); });
  let pending = false;
  let hoverInstalled = false;
  const paintNow = (): void => {
    // Cleared BEFORE the absence check, so an editor-absent window (e.g. across a remount) does
    // not leave `pending` stuck true and swallow the first real repaint after the editor comes
    // back.
    pending = false;
    const d = opts.doc();
    if (d === null) return;
    const index = opts.index();
    renderMastheadAttribution(opts.mastheadEl, mastheadAttribution(d, index));
    applyBlockCaptions(opts.editorEl, blockCaptions(d, index), undefined, opts.lit?.() ?? new Set());
    // Task 6: one more consumer of the SAME index this paint already built -- see
    // `applyQuestionCardTimes`'s own doc comment for why this can't live in view-dom.
    applyQuestionCardTimes(opts.editorEl, d, index);
    if (!hoverInstalled) {
      syncHoverCaption(opts.editorEl);
      hoverInstalled = true;
    }
  };
  return {
    paintNow,
    schedule: () => {
      if (pending) return;
      pending = true;
      defer(paintNow);
    },
    selectionChanged: () => syncCaretCaption(opts.editorEl),
  };
};

export const timestampedCommitLocal = <T>(
  commitLocal: (txn: Transaction, door: string, time: number) => T,
  now: () => number = () => Date.now(),
): ((txn: Transaction, door: string) => T) => (txn, door) => commitLocal(txn, door, now());
