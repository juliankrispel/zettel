import { runLength, type AgentId, type Doc, type PositionId, type Run, type Transaction } from "@zettel/model";
import { agentColor } from "@zettel/marginalia";
import { txnFromJson } from "../../collab-proto/src/txn-io.ts";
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
    const env = txnFromJson(f.json);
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

export const createAttributionIndexCache = (
  build: (claims: readonly TxnClaim[]) => AttributionIndex = buildAttributionIndex,
): ((files: readonly { readonly json: string }[]) => AttributionIndex) => {
  let seenLength = -1;
  let cached: AttributionIndex | null = null;
  return (files) => {
    if (cached !== null && files.length === seenLength) return cached;
    seenLength = files.length;
    cached = build(claimsFromFiles(files));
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

export const formatClaimedTime = (time: number | undefined, now: number = Date.now()): { text: string; exact: string } => {
  if (time === undefined) return { text: "time unclaimed", exact: "time unclaimed" };
  const delta = Math.max(0, now - time);
  const minute = 60_000, hour = 60 * minute, day = 24 * hour;
  let text: string;
  if (delta < minute) text = "just now";
  else if (delta < hour) text = `${Math.floor(delta / minute)}m ago`;
  else if (delta < day) text = `${Math.floor(delta / hour)}h ago`;
  else if (delta < 7 * day) text = `${Math.floor(delta / day)}d ago`;
  else text = new Date(time).toISOString().slice(0, 10);
  return { text, exact: new Date(time).toISOString() };
};

export const captionText = (caption: BlockCaption, now?: number): string => {
  const owner = caption.others === 0 ? caption.seat : `${caption.seat} +${caption.others}`;
  return `${owner} · ${formatClaimedTime(caption.time, now).text}`;
};

export const captionAvatarText = (caption: BlockCaption): string =>
  `${initialOf(caption.seat)}${caption.others === 0 ? "" : `+${caption.others}`}`;

export const renderMastheadAttribution = (host: HTMLElement, masthead: MastheadAttribution, now?: number): void => {
  host.textContent = "";
  const seats = masthead.seats.length === 0 ? ["no live hands"] : masthead.seats.map((s) => s.seat);
  for (let i = 0; i < seats.length; i++) {
    if (i > 0) host.append(document.createTextNode(", "));
    const seat = seats[i]!;
    const el = agentShaped(seat) ? document.createElement("em") : document.createElement("span");
    el.className = "zattrib-seat";
    el.textContent = seat;
    host.append(el);
  }
  const revised = formatClaimedTime(masthead.revisedTime, now);
  host.append(document.createTextNode(` · revised ${revised.text}`));
  host.setAttribute("aria-label", `revised ${revised.exact}`);
};

export const applyBlockCaptions = (editorEl: HTMLElement, captions: readonly BlockCaption[], now?: number): void => {
  const byBlock = new Map(captions.map((caption) => [caption.blockId, caption]));
  for (const el of editorEl.querySelectorAll<HTMLElement>("[data-attribution-caption], [data-attribution-avatar]")) {
    el.removeAttribute("data-attribution-caption");
    el.removeAttribute("data-attribution-avatar");
    el.removeAttribute("data-attribution-time");
    el.removeAttribute("aria-label");
    el.removeAttribute("title");
    el.style.removeProperty("--zattrib-color");
    el.classList.remove("zattrib-hover");
    el.classList.remove("zattrib-caret");
  }
  for (const el of editorEl.querySelectorAll<HTMLElement>("[data-z]")) {
    const key = el.dataset["z"];
    const caption = key === undefined ? undefined : byBlock.get(key);
    if (caption === undefined) continue;
    const time = formatClaimedTime(caption.time, now);
    el.setAttribute("data-attribution-caption", captionText(caption, now));
    el.setAttribute("data-attribution-avatar", captionAvatarText(caption));
    el.setAttribute("data-attribution-time", time.text);
    el.setAttribute("aria-label", `${captionText(caption, now)}; ${time.exact}`);
    el.style.setProperty("--zattrib-color", agentColor(caption.seat));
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
    const block = start?.closest<HTMLElement>("[data-attribution-avatar]") ?? null;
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
  // with `() => editor!.doc` -- a non-null assertion over a variable that is LEGITIMATELY null for
  // the whole of a scrub session (`scrub-mode.ts` destroys the editor rather than hiding it, and
  // `main.ts`'s `destroyEditor` sets `editor = null`). `schedule()` defers, so any paint already
  // scheduled when the reader pressed the time machine ran AFTER the teardown and threw
  // `TypeError: Cannot read properties of null (reading 'doc')` -- uncaught, on every single
  // scrub entry.
  //
  // Widening the type is the fix at the responsible seam, rather than cancelling the pending paint
  // on teardown. Cancellation would silence THIS caller's throw while leaving the signature still
  // claiming a doc always exists, so the next deferred path (or the next caller that forgets to
  // cancel) reintroduces the same crash -- the guard would live at the call site while the lie
  // lived in the type. Absence refuses; it never substitutes (house law): there is no document to
  // attribute during a scrub session, so the honest paint is NO paint, and the caller is now
  // forced to say so in the type rather than assert it away.
  readonly doc: () => Doc | null;
  readonly index: () => AttributionIndex;
  readonly defer?: (fn: () => void) => void;
}): AttributionPainter => {
  const defer = opts.defer ?? ((fn) => { setTimeout(fn, 0); });
  let pending = false;
  let hoverInstalled = false;
  const paintNow = (): void => {
    // Cleared BEFORE the absence check, so a scrub session does not leave `pending` stuck true and
    // swallow the first real repaint after the editor comes back.
    pending = false;
    const d = opts.doc();
    if (d === null) return;
    const index = opts.index();
    renderMastheadAttribution(opts.mastheadEl, mastheadAttribution(d, index));
    applyBlockCaptions(opts.editorEl, blockCaptions(d, index));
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
  commitLocal: (txn: Transaction, time: number) => T,
  now: () => number = () => Date.now(),
): ((txn: Transaction) => T) => (txn) => commitLocal(txn, now());
