import type { Doc } from "@zettel/model";
import { mentionsIn, readThreads, unansweredFor } from "@zettel/marginalia";
import { conversationTree } from "./conversation/branch.ts";
import { createTimeLookup, shortTime } from "./conversation/times.ts";
import type { ComposerTarget } from "./conversation/composer.ts";
import { hashFor, type Level } from "./levels.ts";

export interface ReviewReply {
  readonly handle: string;
  readonly thread: string;
  readonly level: Level;
  readonly author: string;
  readonly text: string;
  readonly context: string;
  readonly historical: boolean;
  readonly time?: number;
}

/** All replies in conversations the reader joined or was named in. Never infer read from viewing. */
export const reviewReplies = (doc: Doc, seat: string, timeOf: (handle: string) => number | undefined = () => undefined): ReviewReply[] => {
  return readThreads(doc).filter(t => !t.deleted && !t.resolved).flatMap(thread => {
    const replies = thread.replies.filter(r => !r.deleted);
    if (!replies.some(r => r.author === seat || mentionsIn(r, seat))) return [];
    const lastOwn = replies.findLastIndex(r => r.author === seat);
    const tree = conversationTree(thread);
    const parent = new Map<string, string>();
    for (const r of replies) for (const child of tree.childrenOf(r.handle)) parent.set(child.handle, r.handle);
    return replies.flatMap((r, i): ReviewReply[] => r.author === seat ? [] : [{
      handle: r.handle, thread: thread.handle, author: r.author, text: r.text,
      context: (parent.has(r.handle) ? tree.turnOf(parent.get(r.handle)!)?.text : thread.anchorText) || "Conversation on this record",
      level: parent.has(r.handle) ? { kind: "turn", handle: parent.get(r.handle)! } : { kind: "conversation", handle: thread.handle },
      historical: i < lastOwn, time: timeOf(r.handle),
    }]);
  });
};

const flatten = (text: string, size = 120) => {
  const flat = text.replace(/\s+/gu, " ").trim();
  return flat.length > size ? `${flat.slice(0, size - 1)}…` : flat;
};

export interface ReviewQueueOptions {
  readonly trigger: HTMLButtonElement;
  readonly seat: string;
  readonly open: (reply: ReviewReply) => void;
  readonly changed: () => void;
}

/** Private per-response markers. Opening or navigating never acknowledges a response. */
export const mountReviewQueue = (opts: ReviewQueueOptions) => {
  const page = opts.trigger.ownerDocument;
  const win = page.defaultView!;
  const make = (tag: string, className: string, text?: string) => {
    const el = page.createElement(tag); el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  };
  const button = (text: string, action: () => void, className = "zoom-review-link") => {
    const el = page.createElement("button"); el.type = "button"; el.className = className; el.textContent = text;
    el.dataset["reviewAction"] = text;
    el.addEventListener("click", action); return el;
  };
  const panel = make("section", "zoom-review-queue");
  panel.id = "zoom-review-queue";
  panel.setAttribute("role", "dialog"); panel.setAttribute("aria-label", "Updates for you");
  panel.hidden = true; panel.inert = true; page.body.append(panel);
  opts.trigger.setAttribute("aria-haspopup", "dialog");
  opts.trigger.setAttribute("aria-controls", panel.id);
  opts.trigger.setAttribute("aria-expanded", "false");
  const navigation = make("nav", "zoom-review-navigation");
  navigation.setAttribute("aria-label", "Review updates"); navigation.hidden = true;
  page.getElementById("zoom-passage")?.before(navigation);
  const boundary = make("div", "zoom-review-boundary", "New since your last visit");
  const times = createTimeLookup();
  let scope = "", recordDoc: Doc | null = null;
  let items: ReviewReply[] = [], order: string[] = [], awaiting: string[] = [];
  let read = new Set<string>();
  let current: string | null = null, view: ComposerTarget | null = null;
  let filter: "unread" | "awaiting" | "all" = "unread";
  let storageFailed = false, initialized = false;
  const key = (handle: string) => `colophon:review:${scope}:${handle}`;
  const stored = (handle: string) => {
    try { return win.localStorage.getItem(key(handle)) === "read"; }
    catch { storageFailed = true; return read.has(handle); }
  };
  const save = (handle: string) => {
    read.add(handle);
    try { win.localStorage.setItem(key(handle), "read"); } catch { storageFailed = true; }
  };
  const unread = () => items.filter(item => !read.has(item.handle));
  const ordered = () => order.flatMap(handle => { const item = items.find(i => i.handle === handle); return item ? [item] : []; });
  const shown = () => filter === "all" ? items : filter === "awaiting" ? items.filter(i => awaiting.includes(i.handle)) : unread();
  const restoreFocus = (host: HTMLElement, action: string) => {
    const buttons = [...host.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
    (buttons.find(b => b.dataset["reviewAction"] === action) ?? buttons[0])?.focus({ preventScroll: true });
  };
  const close = (focus = false) => {
    panel.hidden = true; panel.inert = true;
    opts.trigger.setAttribute("aria-expanded", "false");
    if (focus) opts.trigger.focus({ preventScroll: true });
  };
  const position = () => {
    const rect = opts.trigger.getBoundingClientRect();
    panel.style.top = `${rect.bottom + 8}px`;
    panel.style.right = `${Math.max(12, win.innerWidth - rect.right)}px`;
    panel.style.maxHeight = `calc(100dvh - ${rect.bottom + 20}px)`;
  };
  const visit = (handle: string) => {
    const item = items.find(i => i.handle === handle);
    if (!item) return;
    current = handle; close(); opts.open(item); decorate();
  };
  const acknowledge = (handle: string) => {
    if (read.has(handle)) return;
    const turn = [...page.querySelectorAll<HTMLElement>(".zoom-turn[data-handle]")].find(el => el.dataset["handle"] === handle);
    // The activated control disappears. Keep keyboard focus in its response.
    if (turn?.contains(page.activeElement)) { turn.tabIndex = -1; turn.focus({ preventScroll: true }); }
    save(handle); render(); decorate(); opts.changed();
  };
  const renderNavigation = () => {
    const item = items.find(i => i.handle === current);
    const inView = view && item?.thread === view.thread && (item.handle === view.replyTo
      || (item.level.kind === "conversation" ? view.replyTo === null : item.level.kind === "turn" && item.level.handle === view.replyTo));
    navigation.hidden = !inView;
    if (!inView) return;
    const focused = navigation.contains(page.activeElement) ? (page.activeElement as HTMLElement).dataset["reviewAction"] : undefined;
    const list = ordered(), at = list.findIndex(i => i.handle === current);
    const label = make("span", "", `Update ${at + 1} of ${list.length}`);
    const controls = [-1, 1].map(direction => {
      const target = list[at + direction];
      const b = button(direction < 0 ? "← Previous" : "Next →", () => { if (target) visit(target.handle); });
      b.disabled = !target; return b;
    });
    navigation.replaceChildren(label, ...controls);
    if (focused) restoreFocus(navigation, focused);
  };
  const decorate = () => {
    const known = new Set(unread().map(i => i.handle));
    let first: HTMLElement | undefined;
    for (const el of page.querySelectorAll<HTMLElement>("#zoom-convo-body .zoom-turn[data-handle]")) {
      const handle = el.dataset["handle"]!;
      const isUnread = known.has(handle);
      if (isUnread && !first) first = el;
      const action = el.querySelector<HTMLElement>(".zoom-review-read");
      if (!isUnread) { action?.remove(); continue; }
      if (!action) {
        const mark = button("Mark read", () => acknowledge(handle), "zoom-review-link zoom-review-read");
        (el.querySelector(".zoom-turn-actions") ?? el).append(mark);
      }
    }
    if (!first) boundary.remove();
    else if (boundary.nextElementSibling !== first) first.before(boundary);
    renderNavigation();
  };
  const groupsOf = (rows: readonly ReviewReply[]) => {
    const groups = new Map<string, ReviewReply[]>();
    for (const row of rows) {
      const key = hashFor(row.level);
      const group = groups.get(key);
      if (group) group.push(row); else groups.set(key, [row]);
    }
    return [...groups.values()];
  };
  const render = () => {
    if (panel.hidden) return;
    const scroll = panel.querySelector(".zoom-review-previews")?.scrollTop ?? 0;
    const focused = panel.contains(page.activeElement) ? (page.activeElement as HTMLElement).dataset["reviewAction"] : undefined;
    const heading = make("div", "zoom-review-heading");
    const dismiss = button("×", () => close(true)); dismiss.setAttribute("aria-label", "Close conversations");
    heading.append(make("h2", "", "Conversations"), dismiss);
    const filters = make("div", "zoom-review-filters");
    filters.setAttribute("role", "group"); filters.setAttribute("aria-label", "Show responses");
    for (const [label, value] of [[`Unread ${unread().length}`, "unread"], [`Awaiting reply ${awaiting.length}`, "awaiting"], ["All", "all"]] as const) {
      const b = button(label, () => { filter = value; render(); }, "zoom-review-filter");
      b.dataset["reviewAction"] = value; b.setAttribute("aria-pressed", String(filter === value)); filters.append(b);
    }
    const previews = make("div", "zoom-review-previews");
    const rows = shown();
    if (!rows.length) {
      const empty = make("div", "zoom-review-empty");
      empty.append(make("h3", "", filter === "unread" ? "You’re caught up." : "No responses here."),
        make("p", "", "Your conversations remain available under All.")); previews.append(empty);
    }
    const groups = groupsOf(rows);
    for (const group of groups) {
      const row = group[0]!;
      const b = button("", () => { order = groups.map(group => group[0]!.handle); visit(row.handle); }, "zoom-review-preview");
      b.dataset["reply"] = row.handle; b.dataset["reviewAction"] = row.handle;
      const indicator = make("span", "zoom-review-indicator");
      if (!read.has(row.handle)) { indicator.dataset["unread"] = ""; indicator.setAttribute("aria-label", "Unread"); }
      const copy = make("span", "zoom-review-copy"), meta = make("span", "zoom-review-meta");
      meta.append(make("span", "zoom-review-context", flatten(row.context, 75)), make("span", "zoom-review-time", shortTime(row.time)));
      copy.append(meta, make("span", "zoom-review-excerpt", flatten(row.text, 110)), make("span", "zoom-review-author", `${row.author} · ${group.length} ${filter === "unread" ? "new " : ""}${group.length === 1 ? "reply" : "replies"}`));
      b.append(indicator, copy); previews.append(b);
    }
    const foot = make("div", "zoom-review-footer");
    foot.append(make("small", "", storageFailed ? "Read markers last for this session." : "On this page"));
    const review = button("Review updates →", () => { const next = groupsOf(unread()).map(group => group[0]!); order = next.map(i => i.handle); if (next[0]) visit(next[0].handle); });
    review.disabled = unread().length === 0; foot.append(review);
    panel.replaceChildren(heading, filters, previews, foot);
    previews.scrollTop = scroll;
    if (focused) restoreFocus(panel, focused);
  };
  const open = () => {
    panel.hidden = false; panel.inert = false; filter = "unread";
    opts.trigger.setAttribute("aria-expanded", "true"); position(); render();
    panel.querySelector<HTMLButtonElement>(".zoom-review-preview, button")?.focus({ preventScroll: true });
  };
  const escape = (event: KeyboardEvent) => {
    if (event.key === "Escape" && !event.defaultPrevented && !panel.hidden) {
      event.preventDefault(); event.stopPropagation(); close(true);
    }
  };
  const outside = (event: Event) => {
    if (!panel.hidden && event.target instanceof win.Node && !panel.contains(event.target) && !opts.trigger.contains(event.target)) close();
  };
  const sync = (event: StorageEvent) => {
    if (!event.key?.startsWith(`colophon:review:${scope}:`)) return;
    const handle = event.key.slice(`colophon:review:${scope}:`.length);
    if (event.newValue === "read") read.add(handle); else read.delete(handle);
    render(); decorate(); opts.changed();
  };
  win.addEventListener("keydown", escape, true); win.addEventListener("storage", sync); win.addEventListener("resize", position);
  page.addEventListener("pointerdown", outside); page.addEventListener("focusin", outside);
  const observer = new win.MutationObserver(decorate);
  const turns = page.getElementById("zoom-convo-body");
  if (turns) observer.observe(turns, { childList: true, subtree: true });
  return {
    toggle: () => { if (panel.hidden) open(); else close(true); },
    count: () => unread().length,
    setView: (target: ComposerTarget | null) => { view = target; renderNavigation(); },
    // Snapshot taken before the successful dispatch: later arrivals and other branches stay unread.
    replied: (target: ComposerTarget, before: Doc) => {
      for (const item of reviewReplies(before, opts.seat)) {
        if (item.thread !== target.thread) continue;
        if (item.handle === target.replyTo || (target.replyTo === null ? item.level.kind === "conversation"
          : item.level.kind === "turn" && item.level.handle === target.replyTo)) save(item.handle);
      }
      render(); decorate(); opts.changed();
    },
    update: (doc: Doc, record: string, files: readonly { json: string }[]) => {
      const nextScope = JSON.stringify([record, opts.seat]);
      if (nextScope === scope && doc === recordDoc) return;
      if (nextScope !== scope) { close(); scope = nextScope; current = null; order = []; read = new Set(); initialized = false; view = null; }
      recordDoc = doc; times.refresh(files); items = reviewReplies(doc, opts.seat, times.of);
      let firstUse = false;
      try { firstUse = win.localStorage.getItem(key("initialized")) === null; }
      catch { firstUse = !initialized; storageFailed = true; }
      for (const item of items) if (stored(item.handle) || (firstUse && item.historical)) { read.add(item.handle); if (firstUse) save(item.handle); }
      try { win.localStorage.setItem(key("initialized"), "yes"); } catch { storageFailed = true; }
      initialized = true; awaiting = unansweredFor(doc, opts.seat).map(row => row.lastReply);
      const live = new Set(items.map(i => i.handle));
      order = order.filter(handle => live.has(handle));
      if (current && !live.has(current)) current = null;
      render(); decorate();
    },
    reset: () => { close(); scope = ""; recordDoc = null; items = []; order = []; current = null; view = null; decorate(); },
    destroy: () => {
      observer.disconnect(); boundary.remove(); navigation.remove();
      page.querySelectorAll(".zoom-review-read").forEach(el => el.remove());
      win.removeEventListener("keydown", escape, true); win.removeEventListener("storage", sync); win.removeEventListener("resize", position);
      page.removeEventListener("pointerdown", outside); page.removeEventListener("focusin", outside); panel.remove();
    },
  };
};
