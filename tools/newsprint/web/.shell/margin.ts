import { classify } from "../threads.ts";
import { paintSuggestionDoors, renderSuggestion, suggestionStyles } from "./suggestions.ts";
import { apply, parsePositionId, serializePositionId, type Allocator, type Doc, type Op } from "@zettel/model";
import { nextCounterFor } from "@zettel/collaboration";
import {
  blocksToHtml,
  buildComment,
  buildRecordThread,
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
import { agentShaped, createAttributionIndexCache, formatClaimedTime, idKey } from "../attribution.ts";
import { currentDocumentName } from "../documents.ts";
import { matchingMentionSeats, menuPlacement, type MentionableSeat } from "../mention-menu.ts";
import { decorateActiveAnchor, handleFromClassList, selectorFor, THREAD_ACTIVE_CLASS } from "../thread-class.ts";
import { bindDismissible } from "./transient.js";

type CreateEditorMount = (session: EditorMountSession) => EditorMount;
type CommentCallback = (from: number, to: number) => void;

interface LiveMargin {
  readonly host: HTMLElement;
  readonly comment: CommentCallback;
  open(handles: readonly string[]): void;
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
  readonly threads: readonly { readonly handle: string; readonly top: number }[];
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
export const openMarginThreads = (handles: readonly string[]): boolean => {
  if (liveMargin === null || !liveMargin.host.isConnected || handles.length === 0) return false;
  liveMargin.open(handles);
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

const button = (doc: Document, className: string, label: string): HTMLButtonElement => {
  const element = make(doc, "button", className);
  element.type = "button";
  element.textContent = label;
  return element;
};

const textAction = (doc: Document, className: string, label: string): HTMLAnchorElement => {
  const element = make(doc, "a", className);
  element.setAttribute("role", "button");
  element.tabIndex = 0;
  element.textContent = label;
  element.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      element.click();
    }
  });
  return element;
};

const passageGone = (thread: Thread): boolean => thread.scope === "anchored"
  && (thread.anchor === null || thread.anchor.from === thread.anchor.to);

const liveReplies = (thread: Thread): readonly Reply[] =>
  thread.replies.filter((reply) => !reply.deleted);

const oneLine = (text: string, width = 88): string => {
  const flat = text.replace(/\s+/gu, " ").trim();
  return flat.length <= width ? flat : `${flat.slice(0, width - 1)}…`;
};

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
  if (reply.blocks[0]?.kind !== "ruling" || reply.inReplyTo?.state !== "resolved") {
    return { decided: true };
  }
  const target = thread.replies.find((candidate) => candidate.handle === reply.inReplyTo!.value);
  const card = target === undefined ? null : questionCardOf(thread, target);
  return {
    decided: true,
    rulingQuoteMismatch: card?.decided?.rulingHandle === reply.handle
      && card.decided.quoteMatchesSlate === false,
  };
};

const renderByline = (doc: Document, author: string, self: string, claimedTime: number | undefined, now: number): HTMLElement => {
  const byline = make(doc, "div", "margin-byline");
  const seat = make(doc, "span", `margin-seat${author === self ? " is-self" : ""}`);
  seat.textContent = author;
  const time = make(doc, "time", "margin-time");
  const claim = formatClaimedTime(claimedTime, now);
  time.textContent = claim.text;
  time.title = claim.exact;
  if (claimedTime !== undefined) time.dateTime = claim.exact;
  byline.append(seat, time);
  return byline;
};

const renderTurn = (
  doc: Document,
  thread: Thread,
  row: TurnRow,
  self: string,
  claimedTime: number | undefined,
  now: number,
): HTMLElement => {
  const turn = make(doc, "article", `margin-turn${row.depth === 1 ? " is-branch" : ""}`);
  if (row.depth === 1) turn.dataset["auditRow"] = "33";
  if (row.reply === null) {
    turn.classList.add("is-retracted");
    turn.textContent = row.retractedBy === undefined
      ? "A reply was retracted."
      : `A reply was retracted by ${row.retractedBy}.`;
    return turn;
  }

  const byline = renderByline(doc, row.reply.author, self, claimedTime, now);
  const body = make(doc, "div", "margin-turn-body");
  body.innerHTML = blocksToHtml(row.reply.blocks, renderOptionsFor(thread, row.reply));
  // `blocksToHtml` safely owns rich text and links. Its legacy per-seat inline hue is not part of
  // this shell's token contract, so the margin removes it and gives every seat one identity role.
  for (const mention of body.querySelectorAll<HTMLElement>(".mention[style]")) mention.removeAttribute("style");
  if (questionCardOf(thread, row.reply) !== null) {
    turn.classList.add("is-question");
    turn.dataset["auditRow"] = "34";
  }
  turn.dataset["reply"] = row.reply.handle;
  turn.append(byline, body);
  return turn;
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

const parseMentionStaff = (body: unknown): MentionStaffSnapshot | null => {
  if (body === null || typeof body !== "object" || !Array.isArray((body as { runners?: unknown }).runners)
    || !Array.isArray((body as { records?: unknown }).records)) return null;
  const runners = (body as { runners: unknown[] }).runners;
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

let nextMcpId = 0;
const callMcpTool = async (name: "zettel_grant", args: Record<string, string>): Promise<void> => {
  const response = await fetch("/.well-known/zettel/mcp", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: ++nextMcpId,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  if (!response.ok) throw new Error(`signed write door answered ${response.status}`);
  const body: unknown = await response.json();
  if (body === null || typeof body !== "object") throw new Error("signed write door returned an unreadable reply");
  const rpcError = (body as { error?: unknown }).error;
  if (rpcError !== undefined) {
    const message = rpcError !== null && typeof rpcError === "object"
      && typeof (rpcError as { message?: unknown }).message === "string"
      ? (rpcError as { message: string }).message : "signed write door refused the call";
    throw new Error(message);
  }
  const result = (body as { result?: unknown }).result;
  if (result === null || typeof result !== "object" || typeof (result as { isError?: unknown }).isError !== "boolean") {
    throw new Error("signed write door returned an unreadable result");
  }
  if ((result as { isError: boolean }).isError) {
    const content = (result as { content?: unknown }).content;
    const sentence = Array.isArray(content) && content[0] !== null && typeof content[0] === "object"
      && typeof (content[0] as { text?: unknown }).text === "string"
      ? (content[0] as { text: string }).text : "signed write door refused the call";
    throw new Error(sentence);
  }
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
  const mentionMenus = new Set<() => void>();
  const mentionMenuRefresh = new WeakMap<HTMLFormElement, () => void>();
  let retainedGrantForm: HTMLFormElement | null = null;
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
    return anchor !== null && editorHost.contains(anchor) ? anchor : null;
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
  ): void => {
    const menuId = input.classList.contains("margin-compose-input")
      ? "margin-compose-mention-menu" : "margin-reply-mention-menu";
    let active = 0;
    let open = false;
    let visible: readonly MentionableSeat[] = [];
    let grantNeeded: ReadonlySet<string> = new Set();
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
      grantNeeded = new Set();
      input.setAttribute("aria-expanded", "false");
      input.removeAttribute("aria-controls");
      input.removeAttribute("aria-activedescendant");
    };

    const render = (): void => {
      const found = activeMention(input);
      if (found === null) { close(); return; }
      const options = mentionOptions(editor.doc, staff.current(recordName), editor.agent);
      grantNeeded = options.grantNeeded;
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
        const promise = grantNeeded.has(match.seat) ? "not yet granted on this document"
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
      input.setAttribute("aria-activedescendant", `${menuId}-option-${active}`);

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
      input.focus();
    };

    const confirmGrant = (
      seat: string,
      found: { readonly from: number; readonly to: number },
    ): void => {
      if (recordName === null || recordPath === "") return;
      const snapshot = {
        value: input.value,
        start: input.selectionStart,
        end: input.selectionEnd,
        mentions: [...mentions],
      };
      close();
      const card = make(doc, "section", "margin-card margin-grant-confirm");
      card.setAttribute("role", "dialog");
      card.setAttribute("aria-modal", "false");
      const title = make(doc, "h2", "margin-grant-title");
      title.id = `${menuId}-grant-title`;
      title.textContent = `Grant ${seat} on this document?`;
      card.setAttribute("aria-labelledby", title.id);
      const body = make(doc, "p", "margin-grant-body");
      body.textContent = `The grant is a signed act in this record, written under your seat. ${seat} can then read this document and answer here. You can revoke it later from the staff page.`;
      const actions = make(doc, "div", "margin-form-actions");
      const cancel = textAction(doc, "margin-cancel", "Cancel");
      const confirm = button(doc, "margin-send", "Grant and summon");
      const restore = (): void => {
        card.remove();
        input.value = snapshot.value;
        input.setSelectionRange(snapshot.start, snapshot.end);
        previous = snapshot.value;
        mentions = [...snapshot.mentions];
        save(snapshot.value, mentions);
      };
      const dismissal = bindDismissible(card, restore, () => input.focus());
      cancel.addEventListener("click", dismissal.dismiss);
      confirm.addEventListener("click", async () => {
        confirm.disabled = true;
        try {
          await callMcpTool("zettel_grant", { record: recordName, seat: editor.agent, grantee: seat });
          await staff.refresh();
          await observeRecordCounters(recordPath, editor.agent, alloc);
          dismissal.destroy();
          card.remove();
          input.value = snapshot.value;
          previous = snapshot.value;
          mentions = [...snapshot.mentions];
          insertMention(seat, found);
          form.requestSubmit();
        } catch (error) {
          callbacks.onRefusal(messageOf(error));
        } finally {
          confirm.disabled = false;
          if (card.isConnected) confirm.focus();
        }
      });
      actions.append(cancel, confirm);
      card.append(title, body, actions);
      form.append(card);
      confirm.focus();
    };

    const choose = (seat: string): void => {
      const found = activeMention(input);
      if (found === null) return;
      if (grantNeeded.has(seat)) confirmGrant(seat, found);
      else insertMention(seat, found);
    };

    const refresh = (): void => {
      if (activeMention(input) === null) { close(); return; }
      active = 0;
      open = true;
      render();
    };
    const repaintMenu = (): void => { if (open && input.isConnected) render(); };
    mentionMenus.add(repaintMenu);
    mentionMenuRefresh.set(form, repaintMenu);

    input.addEventListener("input", () => {
      mentions = [...shiftedMentions(previous, input.value, mentions)];
      previous = input.value;
      save(input.value, mentions);
      refresh();
    });
    input.addEventListener("keydown", (event) => {
      if (!open) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        menuDismissal?.dismiss();
      } else if ((event.key === "ArrowDown" || event.key === "ArrowUp") && visible.length > 0) {
        event.preventDefault();
        active = (active + (event.key === "ArrowDown" ? 1 : visible.length - 1)) % visible.length;
        render();
      } else if ((event.key === "Enter" || event.key === "Tab") && visible[active] !== undefined) {
        event.preventDefault();
        choose(visible[active]!.seat);
      }
    });
    input.addEventListener("blur", () => doc.defaultView?.setTimeout(() => {
      if (open) menuDismissal?.dismiss();
    }));
  };

  const submitReply = (thread: Thread): void => {
    const draft = state.replyDrafts.get(thread.handle) ?? "";
    if (draft.trim() === "") return;
    if (!write(() => dispatch(buildReplyRich(
      editor.doc, editor.agent, alloc, thread.handle,
      plainBlock(draft, editor.doc, state.replyMentions.get(thread.handle)),
    ).ops))) return;
    state.replyDrafts.delete(thread.handle);
    state.replyMentions.delete(thread.handle);
    state.replyOpen = null;
    paint();
  };

  const renderReplyForm = (thread: Thread): HTMLElement => {
    if (state.replyOpen !== thread.handle) {
      const open = button(doc, "margin-reply-input margin-reply-door", "Reply…");
      open.dataset["thread"] = thread.handle;
      open.setAttribute("aria-label", "Reply to this conversation");
      open.addEventListener("click", () => {
        state.replyOpen = thread.handle;
        nextFocus = "reply";
        paint();
      });
      open.addEventListener("keydown", (event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
      });
      return open;
    }
    if (retainedGrantForm?.dataset["marginMotionKey"] === `reply:${thread.handle}`) {
      const form = retainedGrantForm;
      retainedGrantForm = null;
      return form;
    }
    const form = make(doc, "form", "margin-reply-form");
    form.dataset["marginMotionKey"] = `reply:${thread.handle}`;
    const input = make(doc, "textarea", "margin-reply-input");
    input.rows = 3;
    input.placeholder = "Reply…";
    input.setAttribute("aria-label", "Reply to thread");
    input.value = state.replyDrafts.get(thread.handle) ?? "";
    attachMentionMenu(form, input, state.replyMentions.get(thread.handle) ?? [], (value, mentions) => {
      state.replyDrafts.set(thread.handle, value);
      state.replyMentions.set(thread.handle, mentions);
    });
    const actions = make(doc, "div", "margin-form-actions");
    const send = textAction(doc, "margin-reply", "Send reply");
    send.addEventListener("click", () => form.requestSubmit());
    const cancel = textAction(doc, "margin-cancel", "Cancel");
    const dismissal = bindDismissible(form, () => {
      state.replyOpen = null;
      paint();
    }, () => {
      [...marginHost.querySelectorAll<HTMLElement>(".margin-reply-door")]
        .find((door) => door.dataset["thread"] === thread.handle)?.focus({ preventScroll: true });
    });
    cancel.addEventListener("click", dismissal.dismiss);
    actions.append(send, cancel);
    form.append(input, actions);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      submitReply(thread);
    });
    return form;
  };

  const renderCard = (thread: Thread): HTMLElement => {
    const card = make(doc, "article", "margin-card");
    card.dataset["thread"] = thread.handle;
    card.dataset["marginMotionKey"] = `card:${thread.handle}`;
    card.dataset["auditRow"] = "32";
    card.tabIndex = -1;
    let hovered = false;
    let focused = false;
    const syncAnchor = (): void => setAnchorAssociation(thread.handle, hovered || focused);
    card.addEventListener("mouseenter", () => { hovered = true; syncAnchor(); });
    card.addEventListener("mouseleave", () => { hovered = false; syncAnchor(); });
    card.addEventListener("focusin", () => { focused = true; syncAnchor(); });
    card.addEventListener("focusout", (event) => {
      focused = event.relatedTarget instanceof Node && card.contains(event.relatedTarget);
      syncAnchor();
    });
    const head = make(doc, "header", "margin-card-head");
    const quote = make(doc, "span", "margin-quote");
    const fullText = currentVersions.get(thread.handle)!.original.trim();
    const currentText = oneLine(fullText);
    quote.textContent = thread.scope === "record" ? "to this document"
      : passageGone(thread) ? "the passage is gone" : currentText ? `on “${currentText}”` : "on this passage";
    if (currentText !== fullText) quote.title = fullText;
    head.append(quote);
    if (!thread.resolved) {
      const resolve = textAction(doc, "margin-resolve", "Resolve");
      resolve.addEventListener("click", () => {
        if (!write(() => dispatch(buildResolve(editor.doc, editor.agent, alloc, thread.handle).ops))) return;
        state.openThread = null;
        paint();
      });
      head.append(resolve);
    }
    card.append(head);

    const rows = turnsFor(thread);
    const suggestionReplies = new Set(currentThreads.flatMap((suggestion) =>
      proposalParents.get(suggestion.handle) === thread.handle && suggestion.proposal?.conversation?.reply !== undefined
        ? [suggestion.proposal.conversation.reply] : []));
    const contracted = new Set([0, rows.length - 1]);
    rows.forEach((row, index) => { if (row.reply !== null && suggestionReplies.has(row.reply.handle)) contracted.add(index); });
    const hidden = Math.max(0, rows.length - contracted.size);
    const expanded = expandedThreads.has(thread.handle);
    const threadBody = make(doc, "div", "margin-turns");
    let branch: HTMLElement | null = null;
    for (const [index, row] of rows.entries()) {
      if (index === 1 && hidden > 0) {
        const disclose = textAction(doc, "margin-turns-disclose", expanded
          ? `Hide ${hidden} earlier ${hidden === 1 ? "turn" : "turns"}`
          : `Show ${hidden} hidden ${hidden === 1 ? "turn" : "turns"}`);
        disclose.dataset["marginMotionKey"] = `history:${thread.handle}`;
        disclose.dataset["threadHistory"] = thread.handle;
        disclose.addEventListener("click", () => animateMarginChange(marginHost, () => {
          if (expanded) expandedThreads.delete(thread.handle);
          else expandedThreads.add(thread.handle);
          paint();
          [...marginHost.querySelectorAll<HTMLElement>("[data-thread-history]")]
            .find((node) => node.dataset["threadHistory"] === thread.handle)?.focus({ preventScroll: true });
        }));
        threadBody.append(disclose);
        branch = null;
      }
      if (!expanded && !contracted.has(index)) continue;
      const time = row.reply === null ? undefined : claims.byId.get(idKey(parsePositionId(row.reply.handle)))?.time;
      const turn = renderTurn(doc, thread, row, editor.agent, time, now);
      turn.dataset["marginMotionKey"] = `turn:${row.reply?.handle ?? `${thread.handle}:opening`}`;
      if (row === rows[0]) turn.classList.add("is-first");
      for (const suggestion of currentThreads) {
        if (proposalParents.get(suggestion.handle) === thread.handle && suggestion.proposal?.conversation?.reply === row.reply?.handle) {
          turn.append(renderSuggestion(editor, doc, suggestion, currentVersions.get(suggestion.handle)!, alloc, originalOpen, callbacks.onRefusal, decideSuggestion));
        }
      }
      if (row.depth === 1) {
        if (branch === null) {
          const group = make(doc, "div", "margin-branch");
          const rail = make(doc, "span", "margin-branch-rail");
          rail.setAttribute("aria-hidden", "true");
          branch = make(doc, "div", "margin-branch-turns");
          group.append(rail, branch);
          threadBody.append(group);
        }
        branch.append(turn);
      } else { branch = null; threadBody.append(turn); }
    }
    if (rows.length > 0) card.append(threadBody);
    if (thread.proposal !== undefined) {
      const proposal = renderSuggestion(editor, doc, thread, currentVersions.get(thread.handle)!, alloc, originalOpen, callbacks.onRefusal, decideSuggestion);
      if (rows.length === 0) {
        const identity = parsePositionId(thread.handle);
        const opening = make(doc, "div", "margin-turn");
        opening.append(renderByline(doc, identity.agent, editor.agent, claims.byId.get(idKey(identity))?.time, now), proposal);
        card.append(opening);
      } else card.append(proposal);
    }
    card.append(renderReplyForm(thread));
    return card;
  };

  const rowExcerpt = (thread: Thread): string => {
    if (thread.scope === "anchored") {
      return oneLine(passageGone(thread) ? "the passage is gone" : currentVersions.get(thread.handle)!.original);
    }
    return oneLine(liveReplies(thread).at(-1)?.text ?? "No turns yet");
  };

  const rowButton = (thread: Thread): HTMLButtonElement => {
    const open = button(doc, `margin-row${thread.resolved ? " is-resolved" : ""}`, "");
    open.dataset["thread"] = thread.handle;
    const latest = liveReplies(thread).at(-1);
    const copy = make(doc, "span", "margin-row-copy");
    const excerpt = make(doc, "span", "margin-row-text");
    excerpt.textContent = rowExcerpt(thread);
    copy.append(excerpt);
    if (latest !== undefined) {
      const seat = make(doc, "span", `margin-seat${latest.author === editor.agent ? " is-self" : ""}`);
      seat.textContent = latest.author;
      copy.append(seat);
    }
    const count = make(doc, "span", "margin-row-count");
    count.textContent = String(liveReplies(thread).length);
    const chevron = make(doc, "span", "margin-chevron");
    chevron.textContent = state.openThread === thread.handle ? "⌄" : "›";
    chevron.setAttribute("aria-hidden", "true");
    open.append(copy, count, chevron);
    if (owedHandles.has(thread.handle)) {
      const waiting = make(doc, "span", "margin-waiting");
      waiting.textContent = "waiting on you";
      open.append(waiting);
    }
    open.setAttribute(
      "aria-label",
      `${thread.scope === "record" ? "Thread to this document" : "Thread in the text"}: ${rowExcerpt(thread)}`
        + (thread.resolved ? ", resolved" : "")
        + (owedHandles.has(thread.handle) ? ", waiting on you" : ""),
    );
    open.setAttribute("aria-expanded", String(state.openThread === thread.handle));
    open.addEventListener("click", () => {
      animateMarginChange(marginHost, () => {
        state.footerOpen ||= open.closest("details")?.open === true;
        const closing = state.openThread === thread.handle;
        state.openThread = closing ? null : thread.handle;
        if (!closing) nextFocus = "thread";
        paint();
      });
    });
    return open;
  };

  const fanOut = (handles: readonly string[]): void => {
    animateMarginChange(marginHost, () => {
      const members = new Set(handles);
      for (const group of groups.values()) {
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

  const showThreads = (handles: readonly string[], arrive = true): void => {
    const unique = [...new Set(handles.map((handle) => proposalParents.get(handle) ?? handle))];
    if (unique.length > 1) fanOut(unique);
    else {
      animateMarginChange(marginHost, () => {
        state.openThread = unique[0] ?? null;
        for (const group of groups.values()) {
          if (group.threads.some((thread) => thread.handle === state.openThread)) {
            for (const thread of group.threads) state.fanned.add(thread.handle);
          }
        }
        state.footerOpen ||= footerThreads.some((thread) => thread.handle === state.openThread);
        if (arrive) nextFocus = "thread";
        paint();
      });
    }
    if (arrive) {
      const anchor = unique.flatMap((handle) => [...anchorsFor(handle)])[0];
      const target = anchor === undefined ? marginHost.querySelector<HTMLElement>(".margin-card")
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

  const renderThreadRow = (thread: Thread): HTMLElement => {
    const holder = make(doc, "div", "margin-row-holder");
    holder.dataset["marginMotionKey"] = `thread:${thread.handle}`;
    holder.append(rowButton(thread));
    if (state.openThread === thread.handle) holder.append(renderCard(thread));
    return holder;
  };

  const cluster = (threads: readonly Thread[]): HTMLElement => {
    const holder = make(doc, "div", "margin-row-holder margin-cluster-holder");
    holder.dataset["marginMotionKey"] = `cluster:${threads.map((thread) => thread.handle).sort().join("+")}`;
    const open = button(doc, "margin-cluster", "");
    const expanded = threads.every((thread) => state.fanned.has(thread.handle))
      || threads.some((thread) => thread.handle === state.openThread);
    if (expanded) for (const thread of threads) state.fanned.add(thread.handle);
    const title = make(doc, "span", "margin-cluster-title");
    const samePassage = threads.every((thread) => anchorKey(thread) === anchorKey(threads[0]!));
    title.textContent = `${threads.length} threads ${samePassage ? "on this passage" : "here"}`;
    const action = make(doc, "span", "margin-cluster-action");
    action.textContent = (threads.some((thread) => owedHandles.has(thread.handle)) ? "one is waiting on you — " : "")
      + (expanded ? "fold them here" : "fan them out here");
    open.append(title, action);
    open.setAttribute("aria-expanded", String(expanded));
    open.addEventListener("click", () => {
      const focused = doc.activeElement === open;
      fanOut(threads.map((thread) => thread.handle));
      if (focused) groups.get(threads.map((thread) => thread.handle).sort().join(" "))?.holder
        .querySelector<HTMLElement>(".margin-cluster")?.focus({ preventScroll: true });
    });
    holder.append(open);
    const members = make(doc, "div", "margin-cluster-members");
    members.hidden = !expanded;
    holder.append(members);
    return holder;
  };

  const renderCompose = (): HTMLElement => {
    if (!state.composeOpen) {
      const open = textAction(doc, "margin-compose-door", "Write to this document — @ a seat");
      open.addEventListener("click", () => {
        state.composeOpen = true;
        nextFocus = "compose";
        paint();
      });
      open.addEventListener("keydown", (event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
      });
      return open;
    }
    if (retainedGrantForm?.classList.contains("margin-compose-form")) {
      const form = retainedGrantForm;
      retainedGrantForm = null;
      return form;
    }
    const form = make(doc, "form", "margin-compose-form");
    const input = make(doc, "textarea", "margin-compose-input");
    input.rows = 4;
    input.setAttribute("aria-label", "Write to this document");
    input.placeholder = "Write to this document — @ a seat";
    input.value = state.composeDraft;
    attachMentionMenu(form, input, state.composeMentions, (value, mentions) => {
      state.composeDraft = value;
      state.composeMentions = mentions;
    });
    const actions = make(doc, "div", "margin-form-actions");
    const send = textAction(doc, "margin-send", "Send");
    send.addEventListener("click", () => form.requestSubmit());
    const cancel = textAction(doc, "margin-cancel", "Cancel");
    const dismissal = bindDismissible(form, () => {
      state.composeOpen = false;
      paint();
    }, () => marginHost.querySelector<HTMLElement>(".margin-compose-door")?.focus({ preventScroll: true }));
    cancel.addEventListener("click", dismissal.dismiss);
    actions.append(send, cancel);
    form.append(input, actions);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (state.composeDraft.trim() === "") return;
      let handle = "";
      if (!write(() => {
        const opened = buildRecordThread(editor.doc, editor.agent, alloc);
        const withThread = apply(editor.doc, opened.txn);
        const first = buildReplyRich(
          withThread, editor.agent, alloc, opened.handle,
          plainBlock(state.composeDraft, withThread, state.composeMentions),
        );
        handle = opened.handle;
        dispatch([...opened.txn.ops, ...first.ops]);
      })) return;
      state.composeDraft = "";
      state.composeMentions = [];
      state.composeOpen = false;
      state.openThread = handle;
      nextFocus = "thread";
      paint();
    });
    return form;
  };

  let owedHandles = new Set<string>();

  let anchoredThreads: readonly Thread[] = [];
  let footerThreads: readonly Thread[] = [];
  let field: HTMLElement;
  const rowHolders = new Map<string, HTMLElement>();
  const groups = new Map<string, { threads: readonly Thread[]; holder: HTMLElement }>();

  const arrange = (memberships: readonly (readonly Thread[])[]): void => {
    const keys = new Set<string>();
    let previous: HTMLElement | null = null;
    for (const threads of memberships) {
      const key = threads.map((thread) => thread.handle).sort().join(" ");
      keys.add(key);
      let group = groups.get(key);
      if (group === undefined) {
        const holder = threads.length === 1 ? rowHolders.get(threads[0]!.handle)! : cluster(threads);
        group = { threads, holder };
        groups.set(key, group);
      }
      const parent = threads.length === 1 ? field : group.holder.querySelector<HTMLElement>(".margin-cluster-members")!;
      for (const thread of threads) {
        const row = rowHolders.get(thread.handle)!;
        row.hidden = false;
        if (row.parentElement !== parent) parent.append(row);
        row.style.removeProperty("top");
      }
      const next: ChildNode | null = previous === null ? field.firstChild : previous.nextSibling;
      if (next !== group.holder) field.insertBefore(group.holder, next);
      previous = group.holder;
    }
    for (const [key, group] of groups) {
      if (!keys.has(key)) {
        if (group.threads.length > 1) group.holder.remove();
        groups.delete(key);
      }
    }
  };

  let currentThreads: readonly Thread[] = [];
  let currentVersions: ReturnType<typeof readProposalVersions> = new Map();

  function paintWorking(threads = currentThreads): void {
    marginHost.querySelectorAll(".margin-working").forEach((node) => node.remove());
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
      const status = make(doc, "div", "margin-working");
      status.setAttribute("role", "status");
      const identity = make(doc, "span", "margin-working-seat");
      identity.textContent = [...seats].join(" and ");
      const spinner = make(doc, "span", "working-spinner");
      spinner.setAttribute("aria-hidden", "true");
      status.append(identity, ` ${seats.size === 1 ? "is" : "are"} replying…`, spinner);
      target.append(status);
    }
  }

  function paint(): void {
    if (!alive) return;
    retainedGrantForm = marginHost.querySelector<HTMLElement>(".margin-grant-confirm")?.closest("form") ?? null;
    const grantFocus = retainedGrantForm?.contains(doc.activeElement)
      ? doc.activeElement as HTMLElement : null;
    const retainedMenuRefresh = retainedGrantForm === null ? undefined : mentionMenuRefresh.get(retainedGrantForm);
    mentionMenus.clear();
    if (retainedMenuRefresh !== undefined) mentionMenus.add(retainedMenuRefresh);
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
    const recordThreads = available.filter((thread) => thread.scope === "record" && !thread.resolved);
    anchoredThreads = available.filter((thread) => thread.scope === "anchored" && !thread.resolved && !passageGone(thread));
    footerThreads = available.filter((thread) => thread.resolved || passageGone(thread));
    const record = make(doc, "section", "margin-register margin-register-record");
    const heading = make(doc, "h2", "margin-register-title");
    heading.textContent = "TO THIS DOCUMENT";
    const recordRows = make(doc, "div", "margin-rows");
    recordRows.append(...recordThreads.map(renderThreadRow));
    record.append(heading, renderCompose(), recordRows);
    field = make(doc, "div", "margin-anchored-field");
    rowHolders.clear();
    groups.clear();
    for (const thread of anchoredThreads) {
      const row = renderThreadRow(thread);
      row.dataset["marginRow"] = thread.handle;
      rowHolders.set(thread.handle, row);
    }
    arrange(rowsFor(anchoredThreads));
    const contents: HTMLElement[] = [record, field];
    if (footerThreads.length > 0) {
      const footer = make(doc, "details", "margin-footer");
      footer.open = state.footerOpen;
      footer.addEventListener("toggle", () => { if (footer.isConnected) state.footerOpen = footer.open; });
      const summary = make(doc, "summary", "margin-footer-summary");
      const resolved = footerThreads.filter((thread) => thread.resolved).length;
      const gone = footerThreads.length - resolved;
      summary.textContent = [resolved > 0 ? `${resolved} resolved` : "", gone > 0 ? `${gone} whose passage is gone` : ""].filter(Boolean).join(" · ");
      const rows = make(doc, "div", "margin-rows");
      rows.append(...footerThreads.map(renderThreadRow));
      footer.append(summary, rows);
      contents.push(footer);
    }
    marginHost.replaceChildren(...contents);
    retainedGrantForm = null;
    paintWorking(threads);
    paintSuggestionDoors(editor, editorHost, threads, showThreads);
    if (lastFrame !== null) positionAnchoredRows(lastFrame);
    if (nextFocus === "compose" || nextFocus === "reply") {
      const input = marginHost.querySelector<HTMLTextAreaElement>(
        nextFocus === "compose" ? ".margin-compose-input" : ".margin-reply-input",
      );
      input?.focus({ preventScroll: true });
      input?.setSelectionRange(input.value.length, input.value.length);
    }
    else if (grantFocus !== null && grantFocus.isConnected) grantFocus.focus({ preventScroll: true });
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
    const summaryTops = new Map<HTMLElement, number>();
    const topFor = (thread: Thread): number | undefined => {
      const block = thread.anchor === null ? null : editor.doc.store.blockAt(thread.anchor.from);
      const blockHandle = block === null ? null : serializePositionId(block);
      const element = anchorsFor(thread.handle)[0] ?? (blockHandle === null ? null : doc.getElementById(blockHandle));
      if (element instanceof HTMLElement && editorHost.contains(element)) {
        const seat = visibleSeat(element);
        if (seat !== element) {
          if (!summaryTops.has(seat)) summaryTops.set(seat, seat.getBoundingClientRect().top + (doc.defaultView?.scrollY ?? 0));
          return summaryTops.get(seat);
        }
      }
      return threadTops.get(thread.handle) ?? (blockHandle === null ? undefined : blockTops.get(blockHandle));
    };
    const fieldTop = field.getBoundingClientRect().top + (doc.defaultView?.scrollY ?? 0);
    const seats = anchoredThreads.flatMap((thread) => {
      const top = topFor(thread);
      return top === undefined ? [] : [{ key: thread.handle, thread, top: top - fieldTop, height: 34 }];
    });
    const clustered = clusterMarginRows(seats);
    const measured = new Set(seats.map((seat) => seat.key));
    arrange([...clustered.map((group) => group.map(({ thread }) => thread)),
      ...anchoredThreads.filter((thread) => !measured.has(thread.handle)).map((thread) => [thread])]);
    const tops = new Map(seats.map((seat) => [seat.key, seat.top]));
    const active = [...groups].flatMap(([key, group]) => {
      const top = Math.min(...group.threads.flatMap((thread) => tops.has(thread.handle) ? [tops.get(thread.handle)!] : []));
      group.holder.hidden = !Number.isFinite(top);
      return Number.isFinite(top) ? [{ key, top, height: group.holder.getBoundingClientRect().height }] : [];
    });
    const narrow = doc.defaultView?.matchMedia?.("(max-width: 900px)").matches ?? false;
    field.classList.toggle("is-positioned", !narrow);
    let bottom = 0;
    const heights = new Map(active.map((item) => [item.key, item.height]));
    for (const row of solveMarginRows(active)) {
      const holder = groups.get(row.key)!.holder;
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
    open: showThreads,
    working(claims) { workingClaims = claims; paintWorking(); },
    position: positionAnchoredRows,
    claims(files) { claimFiles = files; paint(); },
  };

  const unsubscribe = editor.subscribe(paint);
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
      marginHost.replaceChildren();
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
