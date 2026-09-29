import { classify } from "../threads.ts";
import { paintSuggestionDoors, suggestionStyles } from "./suggestions.ts";
import { apply, parsePositionId, serializePositionId, type Allocator, type Doc, type Op } from "@zettel/model";
import { blockedDeleteRefusal, blockedDeletes, nextCounterFor } from "@zettel/collaboration";
import {
  buildAccept,
  buildComment,
  buildRecordThread,
  buildReject,
  buildReplyRich,
  buildResolve,
  foldBranches,
  parseMentions,
  questionCardOf,
  readThreads,
  readProposalVersions,
  proposalInsertions,
  seatsInDoc,
  type BlockRenderOpts,
  type Reply,
  type ReplyInputBlock,
  type Thread,
} from "@zettel/marginalia";
import { unansweredFor } from "../../../zettel-cli/src/unanswered.ts";
import type { Editor } from "@zettel/editor";
import type { EditorMount } from "../editor-mount-contract.ts";
import type { EditorMountSession } from "../editor-mount.ts";
import { replyIsPending, type AgentWorkClaim } from "../agent-work.ts";
import { agentShaped, createAttributionIndexCache, idKey } from "../attribution.ts";
import { currentDocumentName } from "../documents.ts";
import { matchingMentionSeats, menuPlacement, type MentionableSeat } from "../mention-menu.ts";
import { decorateActiveAnchor, handleFromClassList, selectorFor, THREAD_ACTIVE_CLASS } from "../thread-class.ts";
import { bindDismissible } from "./transient.js";
import { renderMarginView, unmountMarginView, type MarginGroup, type ComposerState } from "./margin/view.tsx";

type CreateEditorMount = (session: EditorMountSession) => EditorMount;
type CommentCallback = (from: number, to: number) => void;

interface LiveMargin {
  readonly host: HTMLElement;
  readonly comment: CommentCallback;
  open(handles: readonly string[], reply?: boolean): void;
  working(claims: readonly AgentWorkClaim[]): void;
  position(frame: MarginAnchorFrame): void;
  claims(files: () => readonly { readonly json: string }[]): void;
}

interface MarginState {
  openThread: string | null;
  readonly fanned: Set<string>;
  footerOpen: boolean;
  composeOpen: boolean;
  replyOpen: string | null;
  composeDraft: string;
  composeMentions: readonly PickedMention[];
  readonly replyDrafts: Map<string, string>;
  readonly replyMentions: Map<string, readonly PickedMention[]>;
}

export interface MarginAnchorFrame {
  readonly threads: readonly {
    readonly handle: string;
    readonly top: number;
    /** True when the minimap seated a hidden anchor at its nearest visible ancestor. */
    readonly resolvedByAncestor?: boolean;
  }[];
  readonly blocks: readonly { readonly handle: string; readonly top: number }[];
}

interface PositionedMarginRow {
  readonly key: string;
  readonly top: number;
  readonly height: number;
}

interface TurnRow {
  readonly reply: Reply | null;
  readonly depth: 0 | 1;
  readonly retractedBy?: string;
}

interface PickedMention {
  readonly from: number;
  readonly to: number;
  readonly seat: string;
}

const MARGIN_ROW_GAP = 9;
export const MARGIN_COLLISION_TOLERANCE = 12;
export const MARGIN_REVEAL_MS = 140;
export const MARGIN_STATE_MS = 180;
export const MARGIN_REFLOW_MS = 220;
const MARGIN_MOTION_EASE = "cubic-bezier(.2,.8,.2,1)";
const ASSOCIATED_ANCHOR = "is-margin-associated";
const ASSOCIATED_CARD = "is-anchor-associated";
let liveMargin: LiveMargin | null = null;

const reducedMotion = (doc: Document): boolean =>
  doc.defaultView?.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;

export const animateMarginChange = (host: HTMLElement, change: () => void, reduce = reducedMotion(host.ownerDocument)): void => {
  const before = new Map<string, DOMRect>();
  if (!reduce) for (const node of host.querySelectorAll<HTMLElement>("[data-margin-motion-key]")) {
    const rect = node.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) before.set(node.dataset["marginMotionKey"]!, rect);
  }
  change();
  if (reduce) return;
  for (const node of host.querySelectorAll<HTMLElement>("[data-margin-motion-key]")) {
    const rect = node.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0 || typeof node.animate !== "function") continue;
    const previous = before.get(node.dataset["marginMotionKey"]!);
    if (previous === undefined) {
      if (node.hasAttribute("data-margin-motion-state")) {
        node.animate([{ opacity: 0 }, { opacity: 1 }], { duration: MARGIN_STATE_MS, easing: MARGIN_MOTION_EASE });
      } else node.animate([{ opacity: 0, transform: "translateY(-4px)" }, { opacity: 1, transform: "translateY(0)" }],
        { duration: MARGIN_REVEAL_MS, easing: MARGIN_MOTION_EASE });
      continue;
    }
    const x = previous.left - rect.left;
    const y = previous.top - rect.top;
    if (x !== 0 || y !== 0) node.animate([{ transform: `translate(${x}px, ${y}px)` }, { transform: "translate(0, 0)" }],
      { duration: MARGIN_REFLOW_MS, easing: MARGIN_MOTION_EASE });
  }
};

export const bindMarginClaims = (files: () => readonly { readonly json: string }[]): void => {
  liveMargin?.claims(files);
};

export const clusterMarginRows = <T extends PositionedMarginRow>(
  rows: readonly T[],
  gap = MARGIN_ROW_GAP,
  tolerance = MARGIN_COLLISION_TOLERANCE,
): readonly (readonly T[])[] => {
  const groups: T[][] = [];
  for (const row of [...rows].sort((a, b) => a.top - b.top)) {
    const previous = groups.at(-1)?.at(-1);
    if (previous !== undefined && previous.top + previous.height + gap - row.top > tolerance) {
      groups.at(-1)!.push(row);
    } else groups.push([row]);
  }
  return groups;
};

export const solveMarginRows = <T extends PositionedMarginRow>(
  rows: readonly T[],
  gap = MARGIN_ROW_GAP,
): readonly { readonly key: string; readonly top: number }[] => {
  let bottom: number | null = null;
  return [...rows].sort((a, b) => a.top - b.top).map((row) => {
    const top = Math.max(0, row.top, bottom === null ? 0 : bottom + gap);
    bottom = top + row.height;
    return { key: row.key, top };
  });
};

export const marginCommentCallback = (): CommentCallback | undefined =>
  liveMargin?.host.isConnected === true ? liveMargin.comment : undefined;

/** Open the mounted margin from another shell surface. False keeps that surface's old fallback honest. */
export const openMarginThreads = (handles: readonly string[], reply = false): boolean => {
  if (liveMargin === null || !liveMargin.host.isConnected || handles.length === 0) return false;
  liveMargin.open(handles, reply);
  return true;
};

/** Update only activity ink: incoming status must not replace a draft or move focus. */
export const setMarginWorking = (claims: readonly AgentWorkClaim[]): boolean => {
  if (liveMargin === null || !liveMargin.host.isConnected) return false;
  liveMargin.working(claims);
  return true;
};

/** Apply the minimap's one shared geometry reading without rebuilding margin forms or drafts. */
export const positionMarginAnchors = (frame: MarginAnchorFrame): boolean => {
  if (liveMargin === null || !liveMargin.host.isConnected) return false;
  liveMargin.position(frame);
  return true;
};

const make = <K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className: string,
): HTMLElementTagNameMap[K] => {
  const element = doc.createElement(tag);
  element.className = className;
  return element;
};

const passageGone = (thread: Thread): boolean => thread.scope === "anchored"
  && (thread.anchor === null || thread.anchor.from === thread.anchor.to);

const anchorKey = (thread: Thread): string =>
  thread.anchor === null ? `thread:${thread.handle}` : `${thread.anchor.from}:${thread.anchor.to}`;

const rowsFor = (threads: readonly Thread[]): Thread[][] => {
  const grouped = new Map<string, Thread[]>();
  for (const thread of threads) {
    const key = anchorKey(thread);
    const group = grouped.get(key) ?? [];
    group.push(thread);
    grouped.set(key, group);
  }
  return [...grouped.values()];
};

const turnsFor = (thread: Thread): TurnRow[] => {
  const rows: TurnRow[] = [];
  for (const branch of foldBranches(thread)) {
    rows.push(branch.root === null
      ? { reply: null, depth: 0, ...(branch.rootRetractedBy === undefined ? {} : { retractedBy: branch.rootRetractedBy }) }
      : { reply: branch.root, depth: 0 });
    rows.push(...branch.turns.map(({ reply }) => ({ reply, depth: 1 as const })));
  }
  return rows;
};

const renderOptionsFor = (thread: Thread, reply: Reply): BlockRenderOpts => {
  if (reply.blocks[0]?.kind === "ruling" && reply.inReplyTo?.state === "resolved") {
    const target = thread.replies.find((candidate) => candidate.handle === reply.inReplyTo!.value);
    const card = target === undefined ? null : questionCardOf(thread, target);
    return {
      decided: true,
      rulingQuoteMismatch: card?.decided?.rulingHandle === reply.handle
        && card.decided.quoteMatchesSlate === false,
    };
  }
  // `decided` is the flag that RETIRES the Choose tap (reply-render.ts: "a decided card no
  // longer offers one"), so for a question turn it has to be that card's own state. This
  // returned a constant `true` on every path, which is why the shell rendered options, the
  // Recommended badge and no door at all -- "clicking choose on one of those doesnt work"
  // (Julian, 2026-09-23) was a card with nothing to click.
  const card = questionCardOf(thread, reply);
  if (card !== null) return { decided: card.decided !== null };
  return { decided: true };
};

const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error);

interface SignedMentionRecord {
  readonly name: string;
  readonly signed: true;
  readonly founder: string;
  readonly granted: readonly string[];
  readonly revoked: readonly string[];
}

interface MentionStaff {
  readonly runners: readonly string[];
  readonly record: { readonly name: string; readonly signed: false } | SignedMentionRecord | null;
}

const emptyMentionStaff = (): MentionStaff => ({ runners: [], record: null });

interface MentionStaffSnapshot {
  readonly runners: readonly string[];
  readonly records: readonly unknown[];
}

/**
 * `runners` IS OPTIONAL HERE, AND ABSENT IN PRACTICE (board row 180, 2026-09-28). The host publishes
 * no runner table any more -- nothing in the app spawns an agent -- so requiring the key would make
 * every poll of a current host fail its parse and leave this reading permanently null. Absent reads
 * as "no runner-backed seat", which is exactly what it means. `records` stays required: the key is
 * still sent (empty while nothing publishes per-record grant state), and its absence would mean the
 * reading is not the one this parser knows.
 */
const parseMentionStaff = (body: unknown): MentionStaffSnapshot | null => {
  if (body === null || typeof body !== "object" || !Array.isArray((body as { records?: unknown }).records)) return null;
  const runners = (body as { runners?: unknown }).runners ?? [];
  if (!Array.isArray(runners)) return null;
  if (!runners.every((row) => row !== null && typeof row === "object"
    && typeof (row as { seat?: unknown }).seat === "string" && (row as { seat: string }).seat.length > 0)) return null;
  return {
    runners: runners.map((row) => (row as { seat: string }).seat),
    records: (body as { records: unknown[] }).records,
  };
};

const staffFor = (snapshot: MentionStaffSnapshot | null, recordName: string | null): MentionStaff => {
  if (snapshot === null) return emptyMentionStaff();
  const record = snapshot.records.find((row) => row !== null && typeof row === "object"
    && (row as { name?: unknown }).name === recordName);
  if (record === undefined || typeof (record as { signed?: unknown }).signed !== "boolean") {
    return emptyMentionStaff();
  }
  if ((record as { signed: boolean }).signed === false) {
    return { runners: snapshot.runners, record: record as MentionStaff["record"] };
  }
  const signed = record as Record<string, unknown>;
  if (typeof signed["founder"] !== "string" || !Array.isArray(signed["granted"])
    || !(signed["granted"] as unknown[]).every((seat) => typeof seat === "string")
    || !Array.isArray(signed["revoked"])
    || !(signed["revoked"] as unknown[]).every((seat) => typeof seat === "string")) {
    return emptyMentionStaff();
  }
  return { runners: snapshot.runners, record: signed as unknown as SignedMentionRecord };
};

interface StaffReading {
  readonly document: Document;
  readonly current: (recordName: string | null) => MentionStaff;
  readonly subscribe: (listener: () => void) => () => void;
  readonly refresh: () => Promise<void>;
  readonly timer: number | null;
  readonly onVisibility: () => void;
}

let staffReading: StaffReading | null = null;

export const resetMarginStaff = (): void => {
  if (staffReading === null) return;
  if (staffReading.timer !== null) staffReading.document.defaultView?.clearInterval(staffReading.timer);
  staffReading.document.removeEventListener("visibilitychange", staffReading.onVisibility);
  staffReading = null;
};

const primeMarginStaff = (doc: Document): StaffReading => {
  if (staffReading?.document === doc) return staffReading;
  resetMarginStaff();
  let snapshot: MentionStaffSnapshot | null = null;
  let snapshotJson = "";
  let etag: string | null = null;
  let reading: Promise<void> | null = null;
  const listeners = new Set<() => void>();
  const refresh = (): Promise<void> => {
    if (reading !== null) return reading;
    if (doc.hidden) return Promise.resolve();
    const current = (async () => {
      try {
        const response = await fetch("/.well-known/zettel/staff", {
          method: "GET",
          ...(etag === null ? {} : { headers: { "If-None-Match": etag } }),
        });
        const nextEtag = response.headers?.get("etag") ?? null;
        if (nextEtag !== null) etag = nextEtag;
        if (response.status === 304 || !response.ok) return;
        const next = parseMentionStaff(await response.json());
        if (next === null) return;
        const nextJson = JSON.stringify(next);
        if (nextJson === snapshotJson) return;
        snapshot = next;
        snapshotJson = nextJson;
        for (const listener of listeners) listener();
      } catch {
        // The last honest reading remains available; a failed refresh invents no replacement.
      }
    })();
    const result = current.finally(() => { if (reading === result) reading = null; });
    reading = result;
    return result;
  };
  const onVisibility = (): void => { if (!doc.hidden) void refresh(); };
  doc.addEventListener("visibilitychange", onVisibility);
  const timer = doc.defaultView?.setInterval(refresh, 5_000) ?? null;
  staffReading = {
    document: doc,
    current: (recordName) => staffFor(snapshot, recordName),
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    refresh,
    timer,
    onVisibility,
  };
  void refresh();
  return staffReading;
};

const mentionOptions = (
  doc: Doc,
  staff: MentionStaff,
  self: string,
): { readonly seats: readonly MentionableSeat[]; readonly grantNeeded: ReadonlySet<string> } => {
  const backed = new Set(staff.runners);
  const grantNeeded = new Set<string>();
  const availableRunners = new Set<string>();
  if (staff.record?.signed === false) {
    for (const seat of backed) availableRunners.add(seat);
  } else if (staff.record?.signed === true) {
    const granted = new Set(staff.record.granted);
    const revoked = new Set(staff.record.revoked);
    const viewerLive = granted.has(self) && !revoked.has(self);
    for (const seat of backed) {
      const targetLive = granted.has(seat) && !revoked.has(seat);
      const mayAct = viewerLive && (self === staff.record.founder || seat < self);
      if (revoked.has(seat)) continue;
      if (targetLive) availableRunners.add(seat);
      else if (mayAct) {
        availableRunners.add(seat);
        grantNeeded.add(seat);
      }
    }
  }
  // A runner-less agent-shaped seat may still be typed and parsed through seatsInDoc, then wake on
  // another machine after sync. Omission here refuses only a promise this machine cannot keep.
  const seats = [...new Set([...staff.runners, ...seatsInDoc(doc)])]
    .filter((seat) => seat !== self && (availableRunners.has(seat) || (!backed.has(seat) && !agentShaped(seat))))
    .map((seat) => ({ seat, present: availableRunners.has(seat) }));
  return { seats, grantNeeded };
};

// THE PAGE GRANTS THROUGH THE BUTLER'S OWN ROUTE, NOT THE MCP DOOR (2026-09-14). This used to
// post a `zettel_grant` tools/call to /.well-known/zettel/mcp under the person's seat -- the one
// legitimate human-seat caller of that door. The MCP door now refuses a bare human seat outright
// (people write through the browser; an agent writes as itself), so the page uses the route the
// butler already had for exactly this: `POST /.well-known/zettel/records/grant`, the SAME
// `grantAtDoor` behind both ("two doors, one law"). A refusal comes back as `{error}` with a 403.
const grantAtDoor = async (args: { readonly record: string; readonly seat: string; readonly grantee: string }): Promise<void> => {
  const response = await fetch("/.well-known/zettel/records/grant", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(args),
  });
  if (response.ok) return;
  let reason = `signed write door answered ${response.status}`;
  try {
    const body: unknown = await response.json();
    if (body !== null && typeof body === "object" && typeof (body as { error?: unknown }).error === "string") {
      reason = (body as { error: string }).error;
    }
  } catch { /* an unreadable refusal keeps the status line */ }
  throw new Error(reason);
};

const observeRecordCounters = async (recordPath: string, agent: string, alloc: Allocator): Promise<void> => {
  const response = await fetch(`${recordPath}/txns`, { method: "GET" });
  if (!response.ok) throw new Error(`${recordPath}/txns answered ${response.status}`);
  const body: unknown = await response.json();
  const txns = body !== null && typeof body === "object" ? (body as { txns?: unknown }).txns : undefined;
  if (!Array.isArray(txns) || !txns.every((txn) => txn !== null && typeof txn === "object"
    && typeof (txn as { name?: unknown }).name === "string")) {
    throw new Error(`${recordPath}/txns did not return transactions`);
  }
  const next = nextCounterFor(txns.map((txn) => (txn as { name: string }).name), agent);
  if (next > 0) alloc.observe({ agent, counter: next - 1 });
};

const activeMention = (input: HTMLTextAreaElement): { readonly from: number; readonly to: number; readonly query: string } | null => {
  const caret = input.selectionStart;
  if (caret !== input.selectionEnd) return null;
  const head = input.value.slice(0, caret);
  const from = head.lastIndexOf("@");
  if (from < 0) return null;
  const query = head.slice(from + 1);
  const previous = from === 0 ? undefined : head[from - 1];
  if (/\s/u.test(query) || (previous !== undefined && /[\p{L}\p{N}]/u.test(previous))) return null;
  return { from, to: caret, query };
};

const shiftedMentions = (
  before: string,
  after: string,
  mentions: readonly PickedMention[],
): readonly PickedMention[] => {
  let from = 0;
  while (from < before.length && from < after.length && before[from] === after[from]) from++;
  let beforeTo = before.length;
  let afterTo = after.length;
  while (beforeTo > from && afterTo > from && before[beforeTo - 1] === after[afterTo - 1]) {
    beforeTo--;
    afterTo--;
  }
  const shift = afterTo - beforeTo;
  return mentions.flatMap((mention) => {
    if (beforeTo <= mention.from) return [{ ...mention, from: mention.from + shift, to: mention.to + shift }];
    if (from >= mention.to) return [mention];
    return [];
  });
};

const plainBlock = (
  raw: string,
  doc: Doc,
  mentions: readonly PickedMention[] = [],
): readonly ReplyInputBlock[] => {
  const start = raw.length - raw.trimStart().length;
  const end = raw.trimEnd().length;
  const source = raw.slice(start, end);
  const chosen = mentions
    .map((mention) => ({ ...mention, from: mention.from - start, to: mention.to - start }))
    .filter((mention) => mention.from >= 0 && mention.to <= source.length
      && source.slice(mention.from, mention.to) === `@${mention.seat}`)
    .sort((a, b) => a.from - b.from);
  let text = "";
  let cursor = 0;
  const objects: { offset: number; seat: string }[] = [];
  for (const mention of chosen) {
    if (mention.from < cursor) continue;
    text += source.slice(cursor, mention.from);
    objects.push({ offset: text.length + objects.length, seat: mention.seat });
    cursor = mention.to;
  }
  text += source.slice(cursor);
  return parseMentions([{
    kind: "paragraph",
    text,
    spans: [],
    ...(objects.length === 0 ? {} : { objects }),
  }], seatsInDoc(doc));
};

const mountMargin = (
  editor: Editor,
  editorHost: HTMLElement,
  marginHost: HTMLElement,
  alloc: Allocator,
  callbacks: Parameters<EditorMount>[2],
): { readonly api: LiveMargin; destroy(): void } => {
  const doc = marginHost.ownerDocument;
  const proposalStyle = suggestionStyles(doc);
  const originalOpen = new Set<string>();
  const expandedThreads = new Set<string>();
  const proposalParents = new Map<string, string>();
  const state: MarginState = {
    openThread: null,
    fanned: new Set(),
    footerOpen: false,
    composeOpen: false,
    replyOpen: null,
    composeDraft: "",
    composeMentions: [],
    replyDrafts: new Map(),
    replyMentions: new Map(),
  };
  let workingClaims: readonly AgentWorkClaim[] = [];
  let nextFocus: "compose" | "reply" | "thread" | null = null;
  let replyOpener: HTMLElement | null = null;
  let claimFiles = (): readonly { readonly json: string }[] => [];
  const attributionIndex = createAttributionIndexCache();
  let claims = attributionIndex([]);
  let now = Date.now();
  let lastFrame: MarginAnchorFrame | null = null;
  let alive = true;
  const route = doc.defaultView?.location.pathname ?? "";
  const recordPath = route.replace(/\/+$/, "");
  const recordName = currentDocumentName(recordPath);
  const staff = primeMarginStaff(doc);
  let countersNeedRefresh = false;
  const mentionMenus = new Set<() => void>();
  const stopStaff = staff.subscribe(() => {
    for (const repaint of [...mentionMenus]) repaint();
  });

  const anchorsFor = (handle: string): NodeListOf<HTMLElement> =>
    editorHost.querySelectorAll<HTMLElement>(selectorFor(handle));

  const setAnchorAssociation = (handle: string, associated: boolean): void => {
    for (const anchor of anchorsFor(handle)) anchor.classList.toggle(ASSOCIATED_ANCHOR, associated);
  };

  const clearAnchorStates = (): void => {
    for (const anchor of editorHost.querySelectorAll<HTMLElement>(".zthread")) {
      delete anchor.dataset["marginOwed"];
      anchor.classList.remove(ASSOCIATED_ANCHOR);
    }
  };

  const setCardAssociation = (handle: string, associated: boolean): void => {
    for (const card of marginHost.querySelectorAll<HTMLElement>(".margin-card")) {
      if (card.dataset["thread"] === handle) card.classList.toggle(ASSOCIATED_CARD, associated);
    }
  };

  const anchorAt = (target: EventTarget | null): HTMLElement | null => {
    const start = target instanceof Element
      ? target : target instanceof Node ? target.parentElement : null;
    const anchor = start?.closest<HTMLElement>(".zthread");
    return anchor && editorHost.contains(anchor) ? anchor : null;
  };

  const anchorHandles = (target: EventTarget | null): readonly string[] => {
    const anchor = anchorAt(target);
    if (anchor === null) return [];
    return [...new Set([...anchor.classList].flatMap((token) => {
      if (token === THREAD_ACTIVE_CLASS) return [];
      const handle = handleFromClassList([token]);
      return handle === null ? [] : [handle];
    }))];
  };

  const anchorHandle = (target: EventTarget | null): string | null => anchorHandles(target)[0] ?? null;

  const enterAnchor = (event: MouseEvent | FocusEvent): void => {
    const handle = anchorHandle(event.target);
    if (handle !== null && handle !== anchorHandle(event.relatedTarget)) setCardAssociation(handle, true);
  };
  const leaveAnchor = (event: MouseEvent | FocusEvent): void => {
    const handle = anchorHandle(event.target);
    if (handle !== null && handle !== anchorHandle(event.relatedTarget)) setCardAssociation(handle, false);
  };
  editorHost.addEventListener("mouseover", enterAnchor);
  editorHost.addEventListener("mouseout", leaveAnchor);
  editorHost.addEventListener("focusin", enterAnchor);
  editorHost.addEventListener("focusout", leaveAnchor);

  const write = (act: () => void): boolean => {
    try {
      act();
      callbacks.onRefusal();
      return true;
    } catch (error) {
      callbacks.onRefusal(messageOf(error));
      return false;
    }
  };

  const dispatch = (ops: readonly Op[]): void => editor.dispatchRoot(ops);

  /**
   * Choosing an option on a question card.
   *
   * The tap is RAW HTML inside a `dangerouslySetInnerHTML` body (margin/view.tsx's `RichBody`),
   * so there is no vdom node to hang a handler on; a delegated listener on the stable host is
   * the only way in, the same reasoning the legacy page's `#pane` listener records.
   *
   * EVERY FACT IS RE-READ FROM THE LIVE DOC HERE, never taken from the render the click happened
   * to land on: two hosts may legally race an edit to a still-un-ruled question against a ruling
   * on a different ordinal, so the only text this write can honour is the record's own, now.
   * That is the discipline `writes.ts`'s `ruleMargin` and `zettel_rule`'s margin arm both keep.
   */
  const tapOptionToRule = (event: MouseEvent): void => {
    const target = event.target instanceof Element ? event.target : null;
    const tap = target?.closest<HTMLElement>("[data-margin-option-tap]") ?? null;
    if (tap === null) return;
    const questionHandle = tap.closest<HTMLElement>("[data-reply]")?.dataset["reply"];
    const ordinal = Number(tap.dataset["marginOptionTap"]);
    const threadHandle = state.openThread;
    if (threadHandle === null || questionHandle === undefined || !Number.isInteger(ordinal)) return;
    write(() => {
      const thread = readThreads(editor.doc).find((row) => row.handle === threadHandle);
      if (thread === undefined) throw new Error("rule: this thread was removed from this record. Nothing was written.");
      const turn = thread.replies.find((row) => row.handle === questionHandle);
      if (turn === undefined) throw new Error("rule: this question turn was removed from this record. Nothing was written.");
      const slate = turn.blocks.filter((block) => block.kind === "option");
      if (ordinal < 0 || ordinal >= slate.length) {
        throw new Error(`rule: option ${ordinal} is out of range — this question has ${slate.length} option(s). Nothing was written.`);
      }
      const card = questionCardOf(thread, turn);
      if (card?.decided) {
        throw new Error(`rule: this question was decided by ${card.decided.rulingHandle}; further turns are dissent — reply instead. Nothing was written.`);
      }
      // The object at offset 0 carries the ASKER's seat: the ruling summons whoever asked
      // (spec §4, "the summon is the branch"), which is how the decision reaches them at all.
      const blocks: ReplyInputBlock[] = [
        { kind: "ruling", ordinal, text: slate[ordinal]!.text, spans: [], objects: [{ offset: 0, seat: turn.author }] },
      ];
      dispatch(buildReplyRich(editor.doc, editor.agent, alloc, threadHandle, blocks, questionHandle).ops);
    });
    // No explicit repaint: this is a pure record write and rides the editor's own commit ->
    // repaint path. The `paint()` calls elsewhere in this file exist for MARGIN-LOCAL state
    // (which thread is open, which are fanned), which this does not touch.
  };
  marginHost.addEventListener("click", tapOptionToRule);

  const decideSuggestion = (thread: Thread, verb: "accept" | "reject", commit: () => void): void => {
    const block = thread.anchor === null ? null : editor.blockHandleAt(thread.anchor.from);
    animateMarginChange(marginHost, commit);
    if (verb !== "accept" || block === null) return;
    const target = doc.getElementById(block);
    if (!(target instanceof HTMLElement)) return;
    if (reducedMotion(doc) || typeof target.animate !== "function") {
      target.classList.add("suggestion-landed");
      doc.defaultView?.setTimeout(() => target.classList.remove("suggestion-landed"), 600);
      return;
    }
    const background = doc.defaultView?.getComputedStyle(target).backgroundColor ?? "transparent";
    target.animate([{ backgroundColor: "rgba(241, 188, 38, 0.22)" }, { backgroundColor: background }],
      { duration: 600, easing: MARGIN_MOTION_EASE });
  };

  const attachMentionMenu = (
    form: HTMLFormElement,
    input: HTMLTextAreaElement,
    initialMentions: readonly PickedMention[],
    save: (value: string, mentions: readonly PickedMention[]) => void,
    paintComposer: (state: ComposerState) => void,
    submit: () => void,
  ): (() => void) => {
    const menuId = input.classList.contains("margin-compose-input")
      ? "margin-compose-mention-menu" : "margin-reply-mention-menu";
    let active = -1;
    let mentionRange = "";
    let open = false;
    let visible: readonly MentionableSeat[] = [];
    let options: ReturnType<typeof mentionOptions>;
    let pendingGrants: readonly PickedMention[] = [];
    let sending = false;
    let mentions = [...initialMentions];
    let previous = input.value;
    let menu: HTMLElement | null = null;
    let menuDismissal: ReturnType<typeof bindDismissible> | null = null;
    input.setAttribute("role", "combobox");
    input.setAttribute("aria-haspopup", "listbox");
    input.setAttribute("aria-autocomplete", "list");
    input.setAttribute("aria-expanded", "false");

    const close = (): void => {
      open = false;
      menuDismissal?.destroy();
      menuDismissal = null;
      menu?.remove();
      menu = null;
      visible = [];
      input.setAttribute("aria-expanded", "false");
      input.removeAttribute("aria-controls");
      input.removeAttribute("aria-activedescendant");
    };

    const paint = (): void => {
      options = mentionOptions(editor.doc, staff.current(recordName), editor.agent);
      pendingGrants = mentions.filter((mention) => options.grantNeeded.has(mention.seat));
      paintComposer({ pendingGrants: [...new Set(pendingGrants.map((mention) => mention.seat))], sending });
    };

    const send = async (event: SubmitEvent): Promise<void> => {
      event.preventDefault();
      if (sending || input.value.trim() === "") return;
      sending = true;
      close();
      paint();
      try {
        for (const grantee of new Set(pendingGrants.map((mention) => mention.seat))) {
          await grantAtDoor({ record: recordName!, seat: editor.agent, grantee });
          countersNeedRefresh = true;
        }
        if (countersNeedRefresh) {
          await staff.refresh();
          await observeRecordCounters(recordPath, editor.agent, alloc);
          countersNeedRefresh = false;
        }
        if (input.isConnected) submit();
      } catch (error) {
        callbacks.onRefusal(messageOf(error));
      } finally {
        sending = false;
        if (input.isConnected) paint();
      }
    };
    form.addEventListener("submit", send);

    const render = (): void => {
      const found = activeMention(input);
      if (found === null) { close(); return; }
      const matches = matchingMentionSeats(options.seats, found.query);
      visible = matches;
      menu?.remove();
      menu = null;
      if (matches.length === 0) {
        input.setAttribute("aria-expanded", "false");
        input.removeAttribute("aria-controls");
        input.removeAttribute("aria-activedescendant");
        return;
      }
      if (active >= matches.length) active = 0;
      menu = make(doc, "div", "margin-mention-menu");
      menu.id = menuId;
      menu.setAttribute("role", "listbox");
      menu.setAttribute("aria-label", "Mention a seat");
      matches.forEach((match, index) => {
        const promise = options.grantNeeded.has(match.seat) ? "not yet granted on this document"
          : match.present ? "answers in minutes" : "sees it next time they read";
        const option = make(doc, "div", "margin-mention-option");
        option.id = `${menuId}-option-${index}`;
        option.setAttribute("role", "option");
        option.setAttribute("aria-selected", String(index === active));
        option.setAttribute("aria-label", `${match.seat} — ${promise}`);
        const seat = make(doc, "span", "margin-mention-seat");
        seat.textContent = match.seat;
        const words = make(doc, "span", "margin-mention-promise");
        words.textContent = promise;
        option.append(seat, words);
        option.addEventListener("mousedown", (event) => event.preventDefault());
        option.addEventListener("click", () => choose(match.seat));
        menu!.append(option);
      });
      form.append(menu);
      menuDismissal ??= bindDismissible(input, close, () => input.focus());
      input.setAttribute("aria-expanded", "true");
      input.setAttribute("aria-controls", menuId);
      if (active >= 0) input.setAttribute("aria-activedescendant", `${menuId}-option-${active}`);
      else input.removeAttribute("aria-activedescendant");

      const field = input.getBoundingClientRect();
      const frame = form.getBoundingClientRect();
      const box = menu.getBoundingClientRect();
      const viewportHeight = doc.defaultView?.innerHeight ?? 0;
      const below = menuPlacement(field.top, field.bottom, box.height, viewportHeight) === "below";
      menu.classList.toggle("is-below", below);
      menu.style.left = `${Math.max(0, field.left - frame.left)}px`;
      menu.style.width = `${field.width}px`;
      menu.style.maxHeight = `${Math.max(0, Math.min(viewportHeight * 0.4, below
        ? viewportHeight - field.bottom - 4 : field.top - 4))}px`;
      menu.style.top = below ? `${field.bottom - frame.top + 4}px` : "auto";
      menu.style.bottom = below ? "auto" : `${frame.bottom - field.top + 4}px`;
    };

    const insertMention = (
      seat: string,
      found: { readonly from: number; readonly to: number },
    ): void => {
      const token = `@${seat}`;
      input.setRangeText(`${token} `, found.from, found.to, "end");
      input.dispatchEvent(new Event("input", { bubbles: true }));
      mentions = [...mentions, { from: found.from, to: found.from + token.length, seat }];
      save(input.value, mentions);
      paint();
      input.focus();
    };

    const choose = (seat: string): void => {
      const found = activeMention(input);
      if (found === null) return;
      insertMention(seat, found);
    };

    const refresh = (): void => {
      const found = activeMention(input);
      mentionRange = `${found?.from}:${found?.to}`;
      if (found === null) { close(); return; }
      active = found.query === "" ? -1 : 0;
      open = true;
      render();
    };
    const refreshAtCaret = (): void => {
      if (!open) return;
      const found = activeMention(input);
      if (`${found?.from}:${found?.to}` !== mentionRange) refresh();
    };
    input.addEventListener("selectionchange", refreshAtCaret);
    const repaintMenu = (): void => {
      if (!input.isConnected) return;
      paint();
      if (open) render();
    };
    paint();
    mentionMenus.add(repaintMenu);

    input.addEventListener("input", () => {
      mentions = [...shiftedMentions(previous, input.value, mentions)];
      previous = input.value;
      save(input.value, mentions);
      paint();
      refresh();
    });
    input.addEventListener("keydown", (event) => {
      refreshAtCaret();
      if (!open) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        menuDismissal?.dismiss();
      } else if ((event.key === "ArrowDown" || event.key === "ArrowUp") && visible.length > 0) {
        event.preventDefault();
        active = active < 0 ? (event.key === "ArrowDown" ? 0 : visible.length - 1)
          : (active + (event.key === "ArrowDown" ? 1 : visible.length - 1)) % visible.length;
        render();
      } else if ((event.key === "Enter" || event.key === "Tab") && visible[active] !== undefined) {
        event.preventDefault();
        choose(visible[active]!.seat);
      }
    });
    input.addEventListener("blur", () => doc.defaultView?.setTimeout(() => {
      if (open) menuDismissal?.dismiss();
    }));
    return () => {
      close();
      mentionMenus.delete(repaintMenu);
      form.removeEventListener("submit", send);
    };
  };

  let owedHandles = new Set<string>();
  let anchoredThreads: readonly Thread[] = [];
  let footerThreads: readonly Thread[] = [];
  let currentThreads: readonly Thread[] = [];
  let currentVersions: ReturnType<typeof readProposalVersions> = new Map();
  let anchorGroups: readonly MarginGroup[] = [];
  let field: HTMLElement | null = null;
  const groupHolders = new Map<string, HTMLElement>();

  const submitReply = (handle: string): void => {
    const draft = state.replyDrafts.get(handle) ?? "";
    if (draft.trim() === "") return;
    if (!write(() => dispatch(buildReplyRich(
      editor.doc, editor.agent, alloc, handle,
      plainBlock(draft, editor.doc, state.replyMentions.get(handle)),
    ).ops))) return;
    state.replyDrafts.delete(handle);
    state.replyMentions.delete(handle);
    state.replyOpen = null;
    paint();
  };

  const fanOut = (handles: readonly string[]): void => {
    animateMarginChange(marginHost, () => {
      const members = new Set(handles);
      for (const group of anchorGroups) {
        if (group.threads.some((thread) => members.has(thread.handle))) {
          for (const thread of group.threads) members.add(thread.handle);
        }
      }
      const closing = [...members].every((handle) => state.fanned.has(handle));
      for (const handle of members) {
        if (closing) state.fanned.delete(handle);
        else state.fanned.add(handle);
      }
      if (closing && state.openThread !== null && members.has(state.openThread)) state.openThread = null;
      paint();
    });
  };

  const showThreads = (handles: readonly string[], arrive = true, reply = false): void => {
    const unique = [...new Set(handles.map((handle) => proposalParents.get(handle) ?? handle))];
    if (unique.length > 1) fanOut(unique);
    else {
      animateMarginChange(marginHost, () => {
        state.openThread = unique[0] ?? null;
        for (const group of anchorGroups) {
          if (group.threads.some((thread) => thread.handle === state.openThread)) {
            for (const thread of group.threads) state.fanned.add(thread.handle);
          }
        }
        state.footerOpen ||= footerThreads.some((thread) => thread.handle === state.openThread);
        if (reply) state.replyOpen = state.openThread;
        if (arrive) nextFocus = reply ? "reply" : "thread";
        paint();
      });
    }
    if (arrive) {
      const anchor = unique.flatMap((handle) => [...anchorsFor(handle)])[0];
      const target = reply ? marginHost.querySelector<HTMLElement>(".margin-exit-row textarea")
        : anchor === undefined ? marginHost.querySelector<HTMLElement>(".margin-card")
        : visibleSeat(anchor);
      target?.scrollIntoView?.({ block: "nearest" });
    }
  };

  const activateAnchor = (handles: readonly string[]): void => {
    if (handles.length > 0) showThreads(handles, false);
  };

  const clickAnchor = (event: MouseEvent): void => {
    const selection = doc.defaultView?.getSelection();
    if (selection?.isCollapsed !== true) return;
    activateAnchor(anchorHandles(event.target));
  };

  const enterAtAnchor = (event: KeyboardEvent): void => {
    if (event.key !== "Enter" || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.isComposing) return;
    const selection = doc.defaultView?.getSelection();
    if (selection?.isCollapsed !== true) return;
    const handles = anchorHandles(selection.anchorNode);
    if (handles.length === 0) return;
    event.preventDefault();
    activateAnchor(handles);
  };
  editorHost.addEventListener("click", clickAnchor);
  editorHost.addEventListener("keydown", enterAtAnchor, true);

  const attachComposer = (
    form: HTMLFormElement,
    input: HTMLTextAreaElement,
    cancel: HTMLAnchorElement,
    kind: "compose" | "reply",
    handle: string | null,
    paintComposer: (state: ComposerState) => void,
  ): (() => void) => {
    const reply = kind === "reply" ? handle! : null;
    input.value = reply === null ? state.composeDraft : state.replyDrafts.get(reply) ?? "";
    const stopMenu = attachMentionMenu(
      form,
      input,
      reply === null ? state.composeMentions : state.replyMentions.get(reply) ?? [],
      (value, mentions) => {
        if (reply === null) {
          state.composeDraft = value;
          state.composeMentions = mentions;
        } else {
          state.replyDrafts.set(reply, value);
          state.replyMentions.set(reply, mentions);
        }
      },
      paintComposer,
      () => { if (reply === null) submitCompose(); else submitReply(reply); },
    );
    const dismissal = bindDismissible(form, () => {
      if (reply === null) state.composeOpen = false;
      else state.replyOpen = null;
      paint();
    }, () => {
      const door = reply === null ? marginHost.querySelector<HTMLElement>(".margin-compose-door")
        : [...marginHost.querySelectorAll<HTMLElement>(".margin-reply-door")]
          .find((candidate) => candidate.dataset["thread"] === reply);
      (reply !== null && replyOpener?.isConnected ? replyOpener : door)?.focus({ preventScroll: true });
    });
    cancel.addEventListener("click", dismissal.dismiss);
    return () => {
      cancel.removeEventListener("click", dismissal.dismiss);
      dismissal.destroy();
      stopMenu();
    };
  };

  const submitCompose = (): void => {
    if (state.composeDraft.trim() === "") return;
    let handle = "";
    if (!write(() => {
      const opened = buildRecordThread(editor.doc, editor.agent, alloc);
      const withThread = apply(editor.doc, opened.txn);
      const first = buildReplyRich(withThread, editor.agent, alloc, opened.handle,
        plainBlock(state.composeDraft, withThread, state.composeMentions));
      handle = opened.handle;
      dispatch([...opened.txn.ops, ...first.ops]);
    })) return;
    state.composeDraft = "";
    state.composeMentions = [];
    state.composeOpen = false;
    state.openThread = handle;
    nextFocus = "thread";
    paint();
  };

  const groupsFrom = (memberships: readonly (readonly Thread[])[]): readonly MarginGroup[] => memberships.map((threads) => ({
    key: threads.map((thread) => thread.handle).sort().join(" "),
    threads,
  }));

  const paintView = (): void => renderMarginView(marginHost, {
    self: editor.agent,
    recordThreads: currentThreads.filter((thread) => !thread.deleted && !proposalParents.has(thread.handle)
      && thread.scope === "record" && !thread.resolved),
    anchoredGroups: anchorGroups,
    footerThreads,
    openThread: state.openThread,
    replyOpen: state.replyOpen,
    composeOpen: state.composeOpen,
    footerOpen: state.footerOpen,
    fanned: state.fanned,
    owed: owedHandles,
    expandedThreads,
    proposalParents,
    allThreads: currentThreads,
    versions: currentVersions,
    now,
    claimedTime: (handle) => claims.byId.get(idKey(parsePositionId(handle)))?.time,
    turns: turnsFor,
    renderOptions: renderOptionsFor,
    isQuestion: (thread, reply) => questionCardOf(thread, reply) !== null,
    attachComposer,
    onComposeOpen: () => { state.composeOpen = true; nextFocus = "compose"; paint(); },
    onReplyOpen: (handle, opener) => {
      replyOpener = opener ?? null;
      showThreads([handle], true, true);
    },
    onThread: (thread, inFooter) => animateMarginChange(marginHost, () => {
      state.footerOpen ||= inFooter;
      const closing = state.openThread === thread.handle;
      state.openThread = closing ? null : thread.handle;
      if (!closing) nextFocus = "thread";
      paint();
    }),
    onResolve: (thread) => {
      const ordered = [...anchoredThreads].sort((a, b) => a.anchor!.from - b.anchor!.from);
      const index = ordered.findIndex((row) => row.handle === thread.handle);
      const next = index < 0 && thread.scope !== "record" ? undefined : ordered[index + 1];
      animateMarginChange(marginHost, () => {
        if (!write(() => dispatch(buildResolve(editor.doc, editor.agent, alloc, thread.handle).ops))) return;
        state.openThread = null;
        if (next !== undefined) {
          for (const group of anchorGroups) if (group.threads.some((row) => row.handle === next.handle)) {
            for (const row of group.threads) state.fanned.add(row.handle);
          }
        }
        paint();
        const target = next === undefined ? null : [...marginHost.querySelectorAll<HTMLElement>(".margin-anchored-field .margin-row")]
          .find((row) => row.dataset["thread"] === next.handle);
        (target ?? marginHost.querySelector<HTMLElement>(".margin-footer-summary"))?.focus({ preventScroll: true });
      });
    },
    onHistory: (handle) => animateMarginChange(marginHost, () => {
      if (expandedThreads.has(handle)) expandedThreads.delete(handle); else expandedThreads.add(handle);
      paint();
      [...marginHost.querySelectorAll<HTMLElement>("[data-thread-history]")]
        .find((node) => node.dataset["threadHistory"] === handle)?.focus({ preventScroll: true });
    }),
    onFan: (handles, focused) => {
      fanOut(handles);
      if (focused) groupHolders.get([...handles].sort().join(" "))?.querySelector<HTMLElement>(".margin-cluster")
        ?.focus({ preventScroll: true });
    },
    onFooterToggle: (open) => { state.footerOpen = open; },
    onAssociate: setAnchorAssociation,
    originalOpen,
    onSuggestion: (thread, verb) => {
      try {
        const txn = (verb === "accept" ? buildAccept : buildReject)(editor.doc, editor.agent, alloc, thread.handle);
        const blocked = blockedDeletes(editor.doc, txn);
        if (blocked.length > 0) throw new Error(blockedDeleteRefusal(blocked, verb));
        decideSuggestion(thread, verb, () => editor.dispatchRoot(txn.ops));
        callbacks.onRefusal();
        return null;
      } catch (error) {
        const message = messageOf(error);
        callbacks.onRefusal(message);
        return message;
      }
    },
    onSuggestionOriginal: (handle, open) => {
      if (open) originalOpen.add(handle); else originalOpen.delete(handle);
    },
    fieldRef: (node) => { field = node; },
    groupRef: (key, node) => { if (node === null) groupHolders.delete(key); else groupHolders.set(key, node); },
  });

  function paintWorking(threads = currentThreads): void {
    const stale = new Set(marginHost.querySelectorAll(".margin-working"));
    const open = new Map(threads.filter((thread) => !thread.resolved && !thread.deleted).map((thread) => [thread.handle, thread]));
    const targets = new Map<HTMLElement, Set<string>>();
    const cards = [...marginHost.querySelectorAll<HTMLElement>(".margin-card")];
    const rows = [...marginHost.querySelectorAll<HTMLElement>(".margin-row")];
    for (const claim of workingClaims) {
      const thread = open.get(claim.thread);
      if (thread === undefined || !replyIsPending(thread, claim)) continue;
      const card = cards.find((node) => node.dataset["thread"] === claim.thread);
      const turn = [...(card?.querySelectorAll<HTMLElement>("[data-reply]") ?? [])]
        .find((node) => node.dataset["reply"] === claim.branch);
      const target = turn
        ?? card?.querySelector<HTMLElement>(".margin-card-head")
        ?? rows.find((node) => node.dataset["thread"] === claim.thread);
      if (target === undefined || target === null) continue;
      const seats = targets.get(target) ?? new Set();
      seats.add(claim.seat);
      targets.set(target, seats);
    }
    for (const [target, seats] of targets) {
      const label = `${[...seats].join(" and ")} ${seats.size === 1 ? "is" : "are"} replying…`;
      const existing = [...stale].find((node) => node.parentElement === target && node.textContent === label);
      // Geometry updates must retain the node or restart its CSS animation every frame.
      if (existing !== undefined) { stale.delete(existing); continue; }
      const status = make(doc, "div", "margin-working");
      status.setAttribute("role", "status");
      const identity = make(doc, "span", "margin-working-seat");
      identity.textContent = [...seats].join(" and ");
      const spinner = make(doc, "span", "working-spinner");
      spinner.setAttribute("aria-hidden", "true");
      status.append(identity, ` ${seats.size === 1 ? "is" : "are"} replying…`, spinner);
      target.append(status);
    }
    for (const node of stale) node.remove();
  }

  function paint(): void {
    if (!alive) return;
    claims = attributionIndex(claimFiles());
    now = Date.now();
    const threads = readThreads(editor.doc);
    currentThreads = threads;
    currentVersions = readProposalVersions(editor.doc, threads);
    owedHandles = new Set(unansweredFor(editor.doc, editor.agent).map((row) => row.thread));
    proposalParents.clear();
    for (const suggestion of threads) {
      const link = suggestion.proposal?.conversation;
      if (link === undefined) continue;
      const parent = threads.find((thread) => thread.handle === link.thread && !thread.deleted);
      if (parent?.replies.some((reply) => reply.handle === link.reply && !reply.deleted)) proposalParents.set(suggestion.handle, parent.handle);
    }
    const available = threads.filter((thread) => !thread.deleted && !proposalParents.has(thread.handle));
    if (state.openThread !== null) state.openThread = proposalParents.get(state.openThread) ?? state.openThread;
    const liveHandles = new Set(available.map((thread) => thread.handle));
    if (state.openThread !== null && !liveHandles.has(state.openThread)) state.openThread = null;
    if (state.replyOpen !== state.openThread) state.replyOpen = null;
    for (const handle of state.fanned) {
      if (!liveHandles.has(handle)) state.fanned.delete(handle);
    }
    decorateActiveAnchor(editorHost, state.openThread);
    clearAnchorStates();
    for (const handle of owedHandles) {
      for (const anchor of anchorsFor(handle)) anchor.dataset["marginOwed"] = "";
    }
    anchoredThreads = available.filter((thread) => thread.scope === "anchored" && !thread.resolved && !passageGone(thread));
    footerThreads = available.filter((thread) => thread.resolved || passageGone(thread));
    const byHandle = new Map(anchoredThreads.map((thread) => [thread.handle, thread]));
    const retainedGroups = anchorGroups.map((group) => group.threads.flatMap((thread) => {
      const current = byHandle.get(thread.handle);
      return current === undefined ? [] : [current];
    })).filter((group) => group.length > 0);
    const retainedHandles = new Set(retainedGroups.flatMap((group) => group.map((thread) => thread.handle)));
    anchorGroups = groupsFrom(retainedHandles.size === anchoredThreads.length
      ? retainedGroups : rowsFor(anchoredThreads));
    paintView();
    paintSuggestionDoors(editor, editorHost, threads, showThreads);
    if (lastFrame !== null) positionAnchoredRows(lastFrame);
    paintWorking(threads);
    if (nextFocus === "compose" || nextFocus === "reply") {
      const input = marginHost.querySelector<HTMLTextAreaElement>(
        nextFocus === "compose" ? ".margin-compose-input" : ".margin-reply-input",
      );
      input?.focus({ preventScroll: true });
      input?.setSelectionRange(input.value.length, input.value.length);
    }
    else if (nextFocus === "thread" && state.openThread !== null) {
      [...marginHost.querySelectorAll<HTMLElement>(".margin-card")]
        .find((card) => card.dataset["thread"] === state.openThread)?.focus({ preventScroll: true });
    }
    nextFocus = null;
  }

  // A nested closed details can itself be hidden. The outermost closed ancestor is actionable.
  const visibleSeat = (element: HTMLElement): HTMLElement => {
    let visible = element;
    for (let parent: HTMLElement | null = element; parent !== null && editorHost.contains(parent); parent = parent.parentElement) {
      if (parent instanceof HTMLDetailsElement && !parent.open) visible = parent.querySelector<HTMLElement>(":scope > summary") ?? parent;
    }
    return visible;
  };

  const positionAnchoredRows = (reading: MarginAnchorFrame): void => {
    lastFrame = reading;
    const threadTops = new Map(reading.threads.map(({ handle, top }) => [handle, top]));
    const blockTops = new Map(reading.blocks.map(({ handle, top }) => [handle, top]));
    const topFor = (thread: Thread): number | undefined => {
      const block = thread.anchor === null ? null : editor.doc.store.blockAt(thread.anchor.from);
      const blockHandle = block === null ? null : serializePositionId(block);
      return threadTops.get(thread.handle) ?? (blockHandle === null ? undefined : blockTops.get(blockHandle));
    };
    if (field === null) return;
    const fieldTop = field.getBoundingClientRect().top + (doc.defaultView?.scrollY ?? 0);
    const seats = anchoredThreads.flatMap((thread) => {
      const top = topFor(thread);
      return top === undefined ? [] : [{ key: thread.handle, thread, top: top - fieldTop, height: 34 }];
    });
    const clustered = clusterMarginRows(seats);
    const measured = new Set(seats.map((seat) => seat.key));
    const memberships = [...clustered.map((group) => group.map(({ thread }) => thread)),
      ...anchoredThreads.filter((thread) => !measured.has(thread.handle)).map((thread) => [thread])];
    const nextGroups = groupsFrom(memberships);
    if (nextGroups.map(({ key }) => key).join("\n") !== anchorGroups.map(({ key }) => key).join("\n")) {
      anchorGroups = nextGroups;
      for (const group of anchorGroups) {
        if (group.threads.some((thread) => thread.handle === state.openThread)) {
          for (const thread of group.threads) state.fanned.add(thread.handle);
        }
      }
      paintView();
    }
    const tops = new Map(seats.map((seat) => [seat.key, seat.top]));
    const active = anchorGroups.flatMap((group) => {
      const top = Math.min(...group.threads.flatMap((thread) => tops.has(thread.handle) ? [tops.get(thread.handle)!] : []));
      const holder = groupHolders.get(group.key);
      if (holder === undefined) return [];
      holder.hidden = !Number.isFinite(top);
      holder.style.removeProperty("top");
      return Number.isFinite(top) ? [{ key: group.key, top, height: holder.getBoundingClientRect().height }] : [];
    });
    const narrow = doc.defaultView?.matchMedia?.("(max-width: 900px)").matches ?? false;
    field.classList.toggle("is-positioned", !narrow);
    let bottom = 0;
    const heights = new Map(active.map((item) => [item.key, item.height]));
    for (const row of solveMarginRows(active)) {
      const holder = groupHolders.get(row.key)!;
      holder.style.top = narrow ? "" : `${row.top}px`;
      bottom = Math.max(bottom, row.top + heights.get(row.key)!);
    }
    field.style.height = narrow ? "" : `${bottom}px`;
  };

  const api: LiveMargin = {
    host: marginHost,
    comment(from, to) {
      let handle = "";
      if (!write(() => {
        const opened = buildComment(editor.doc, editor.agent, alloc, from, to);
        handle = opened.handle;
        dispatch(opened.txn.ops);
      })) return;
      state.openThread = handle;
      state.replyOpen = handle;
      nextFocus = "reply";
      paint();
    },
    open: (handles, reply) => {
      replyOpener = reply && doc.activeElement instanceof HTMLElement
        && doc.activeElement.matches("button, [role=button]") ? doc.activeElement : null;
      showThreads(handles, true, reply);
    },
    working(claims) { workingClaims = claims; paintWorking(); },
    position(frame) { positionAnchoredRows(frame); paintWorking(); },
    claims(files) { claimFiles = files; paint(); },
  };

  const unsubscribe = editor.subscribe(() => {
    paint();
    for (const repaint of [...mentionMenus]) repaint();
  });
  liveMargin = api;
  paint();
  return {
    api,
    destroy() {
      proposalStyle.remove();
      editorHost.querySelectorAll(".suggestion-door").forEach((node) => node.remove());
      if (!alive) return;
      alive = false;
      unsubscribe();
      stopStaff();
      mentionMenus.clear();
      if (liveMargin === api) liveMargin = null;
      decorateActiveAnchor(editorHost, null);
      editorHost.removeEventListener("mouseover", enterAnchor);
      editorHost.removeEventListener("mouseout", leaveAnchor);
      editorHost.removeEventListener("focusin", enterAnchor);
      editorHost.removeEventListener("focusout", leaveAnchor);
      editorHost.removeEventListener("click", clickAnchor);
      editorHost.removeEventListener("keydown", enterAtAnchor, true);
      clearAnchorStates();
      unmountMarginView(marginHost);
    },
  };
};

export const withShellMargin = (createMount: CreateEditorMount): CreateEditorMount => (session) => {
  const mount = createMount({ ...session, extraDecorations: (doc) => {
    // mountConversation has already classified this document for its anchor decorations.
    const classified = classify(doc);
    const threads = [...classified.open, ...classified.group].map((view) => view.thread);
    return [...(session.extraDecorations?.(doc) ?? []),
      ...proposalInsertions(doc, threads).map((span) => ({ ...span, className: "suggestion-pending-insert" }))];
  } });
  return (record, editorHost, callbacks) => {
    const editor = mount(record, editorHost, callbacks);
    const marginHost = editorHost.ownerDocument.getElementById("margin");
    if (!(marginHost instanceof HTMLElement)) return editor;
    // session.alloc is optional on EditorMountSession in general (mountConversation itself does
    // not always need one), but the shell margin always allocates ids for proposal/reply ops, so
    // it is a genuine caller invariant here -- fail fast and legibly rather than let `alloc`
    // silently propagate as undefined into mountMargin's internals.
    if (session.alloc === undefined) throw new Error("withShellMargin requires session.alloc");
    const mounted = mountMargin(editor, editorHost, marginHost, session.alloc, callbacks);
    const destroy = editor.destroy.bind(editor);
    let live = true;
    editor.destroy = () => {
      if (!live) return;
      live = false;
      try { mounted.destroy(); }
      finally { destroy(); }
    };
    return editor;
  };
};
