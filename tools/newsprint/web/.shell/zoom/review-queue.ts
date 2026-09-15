import type { Doc } from "@zettel/model";
import { mentionsIn, readThreads, unansweredFor } from "@zettel/marginalia";
import { conversationTree } from "./conversation/branch.ts";
import { createTimeLookup, shortTime } from "./conversation/times.ts";
import type { Level } from "./levels.ts";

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
      context: thread.anchorText || "Conversation on this record",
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

/** Private, explicit per-reply markers. Separate from Attention's automatic viewport dwell reads. */
export const mountReviewQueue = (opts: ReviewQueueOptions) => {
  const page = opts.trigger.ownerDocument;
  const win = page.defaultView!;
  const panel = page.createElement("section");
  panel.className = "zoom-review-queue";
  panel.id = "zoom-review-queue";
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", "Updates for you");
  panel.hidden = true;
  panel.inert = true;
  page.body.append(panel);
  opts.trigger.setAttribute("aria-haspopup", "dialog");
  opts.trigger.setAttribute("aria-controls", panel.id);
  opts.trigger.setAttribute("aria-expanded", "false");
  const times = createTimeLookup();
  let scope = "";
  let recordDoc: Doc | null = null;
  let items: ReviewReply[] = [];
  let order: string[] = [];
  let read = new Set<string>();
  let awaiting: string[] = [];
  let current: string | null = null;
  let undo: string | null = null;
  let all = false;
  let answers = false;
  let storageFailed = false;
  let initialized = false;
  let alive = true;
  let focusFrame = 0;
  let closeTimer: ReturnType<typeof setTimeout> | undefined;
  const key = (handle: string) => `colophon:review:${scope}:${handle}`;
  const stored = (handle: string) => {
    try { return win.localStorage.getItem(key(handle)) === "read"; }
    catch { storageFailed = true; return read.has(handle); }
  };
  const save = (handle: string, value: boolean) => {
    if (value) read.add(handle); else read.delete(handle);
    try { win.localStorage.setItem(key(handle), value ? "read" : "unread"); }
    catch { storageFailed = true; }
  };
  const unread = () => items.filter(item => !read.has(item.handle));
  const ordered = () => order.flatMap(handle => { const item = items.find(i => i.handle === handle); return item ? [item] : []; });
  const shown = () => answers ? items.filter(i => awaiting.includes(i.handle)) : ordered().filter(i => !read.has(i.handle));
  const active = () => items.find(i => i.handle === current);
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
  const decorate = () => {
    const known = new Map(items.map(i => [i.handle, i]));
    for (const el of page.querySelectorAll<HTMLElement>(".zoom-turn[data-handle]")) {
      const handle = el.dataset["handle"]!;
      const state = known.has(handle) ? (read.has(handle) ? (handle === current ? "read" : null) : "unread") : null;
      const selected = handle === current && !panel.hidden;
      if (selected) el.dataset["reviewCurrent"] = ""; else delete el.dataset["reviewCurrent"];
      if (state === null) { delete el.dataset["reviewState"]; el.querySelector(":scope > .zoom-review-state")?.remove(); continue; }
      el.dataset["reviewState"] = state;
      let label = el.querySelector<HTMLElement>(":scope > .zoom-review-state");
      if (!label) { label = make("span", "zoom-review-state"); el.append(label); }
      const text = state === "read" ? "Read by you" : "New response";
      if (label.textContent !== text) label.textContent = text;
    }
  };
  const close = (focus = false) => {
    if (panel.hidden || panel.inert) return;
    panel.inert = true;
    delete panel.dataset["open"];
    delete page.body.dataset["reviewOpen"];
    opts.trigger.setAttribute("aria-expanded", "false");
    closeTimer = setTimeout(() => { panel.hidden = true; decorate(); }, 160);
    if (focus) opts.trigger.focus();
  };
  const visit = (handle: string) => {
    const item = items.find(i => i.handle === handle);
    if (!item) return;
    const focused = panel.contains(page.activeElement) ? (page.activeElement as HTMLElement).dataset["reviewAction"] : undefined;
    current = handle;
    opts.open(item);
    render();
    if (focused) restoreFocus(focused);
    win.cancelAnimationFrame(focusFrame);
    focusFrame = win.requestAnimationFrame(() => { if (alive) decorate(); });
  };
  const step = (direction: number) => {
    const list = ordered();
    const at = list.findIndex(i => i.handle === current);
    const target = list[at + direction];
    if (target) visit(target.handle);
  };
  const acknowledge = (next: boolean) => {
    if (!current || read.has(current)) return;
    const focused = panel.contains(page.activeElement) ? (page.activeElement as HTMLElement).dataset["reviewAction"] : undefined;
    const last = current;
    save(last, true); undo = last;
    if (next) {
      const list = ordered().filter(i => !read.has(i.handle));
      const after = order.indexOf(last);
      const target = list.find(i => order.indexOf(i.handle) > after) ?? list[0];
      current = target?.handle ?? null;
      if (target) opts.open(target);
    }
    render(); if (focused) restoreFocus(focused); decorate(); opts.changed();
  };
  const undoRead = () => {
    if (!undo) return;
    const handle = undo; undo = null; save(handle, false);
    answers = false; visit(handle); opts.changed();
  };
  const restoreFocus = (action: string) => {
    const buttons = [...panel.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
    (buttons.find(b => b.dataset["reviewAction"] === action) ?? buttons.find(b => b.classList.contains("zoom-review-primary")) ?? buttons[0])?.focus({ preventScroll: true });
  };
  const render = () => {
    if (panel.hidden) return;
    // Preserve keyboard focus across a changed count or a peer arrival.
    const focused = panel.contains(page.activeElement) ? (page.activeElement as HTMLElement).dataset["reviewAction"] : undefined;
    const children: HTMLElement[] = [];
    const heading = make("div", "zoom-review-heading");
    heading.append(make("h2", "", answers ? "Awaiting your reply" : "Updates for you"), make("span", "zoom-review-count", `${unread().length} unread`), button("Close", () => close(true)));
    children.push(heading);
    const item = active();
    if (item) {
      const summary = make("div", "zoom-review-summary");
      summary.append(make("div", "zoom-review-kicker", read.has(item.handle) ? "READ BY YOU" : "READING NOW"), make("strong", "", `${item.author} · ${flatten(item.context, 64)}`), make("p", "", flatten(item.text)));
      const same = unread().filter(i => i.thread === item.thread).length;
      if (same > 1) summary.append(make("small", "", `${same} new responses in this conversation`));
      children.push(summary);
      const primary = button(read.has(item.handle) ? "Next unread →" : "Mark as read & next →", () => {
        if (read.has(item.handle)) { const next = unread().find(i => i.handle !== current); if (next) visit(next.handle); }
        else acknowledge(true);
      }, "zoom-review-primary");
      primary.dataset["reviewAction"] = "primary";
      primary.disabled = read.has(item.handle) && unread().length === 0;
      children.push(primary);
      const actions = make("div", "zoom-review-actions");
      if (!read.has(item.handle)) actions.append(button("Mark as read & stay", () => acknowledge(false)));
      const nav = make("div", "zoom-review-navigation");
      const at = order.indexOf(item.handle);
      for (const [label, direction, disabled] of [["← Previous", -1, at <= 0], ["Next →", 1, at === order.length - 1]] as const) {
        const b = button(label, () => step(direction)); b.disabled = disabled; b.dataset["reviewAction"] = direction < 0 ? "previous" : "next"; nav.append(b);
      }
      actions.append(nav); children.push(actions);
    } else {
      const empty = make("div", "zoom-review-summary");
      empty.append(make("h3", "", unread().length ? "Choose a response" : "You’re caught up."), make("p", "", unread().length ? "The previews below take you to the exact reply." : "All updates are marked as read."), button("Back to reading →", () => close(true)));
      children.push(empty);
    }
    if (undo) {
      const receipt = make("div", "zoom-review-receipt"); receipt.setAttribute("role", "status");
      receipt.append(make("span", "", "Marked as read"), button("Undo", undoRead)); children.push(receipt);
    }
    const list = shown().filter(i => i.handle !== current);
    if (list.length) {
      const title = make("div", "zoom-review-list-heading");
      title.append(make("span", "", all ? "ALL RESPONSES" : "UP NEXT"), button(all ? "Show less" : `View all ${list.length}`, () => { all = !all; render(); })); children.push(title);
      const previews = make("div", "zoom-review-previews");
      for (const row of all ? list : list.slice(0, 3)) {
        const b = button("", () => visit(row.handle), "zoom-review-preview"); b.dataset["reply"] = row.handle; b.dataset["reviewAction"] = row.handle;
        const dot = make("span", "zoom-review-preview-dot", read.has(row.handle) ? "" : "•"); dot.setAttribute("aria-hidden", "true");
        const copy = make("span", "zoom-review-preview-copy"); copy.append(make("strong", "", `${row.author} · ${flatten(row.context, 42)}`), make("span", "", flatten(row.text, 100)));
        b.append(dot, copy, make("span", "zoom-review-time", shortTime(row.time)));
        previews.append(b);
      }
      children.push(previews);
    }
    if (awaiting.length) children.push(button(answers ? "Back to unread updates" : `${awaiting.length} conversation${awaiting.length === 1 ? "" : "s"} awaiting your reply →`, () => {
      answers = !answers; all = true;
      if (answers) for (const handle of awaiting) if (!order.includes(handle)) order.push(handle);
      const target = shown()[0]; if (target) visit(target.handle); else { current = null; render(); }
    }, "zoom-review-awaiting"));
    children.push(make("small", "zoom-review-privacy", storageFailed ? "Read markers can only be kept for this session." : "Read markers are private to you on this device."));
    panel.replaceChildren(...children);
    if (focused) restoreFocus(focused);
  };
  const open = () => {
    clearTimeout(closeTimer); panel.hidden = false; panel.inert = false; panel.dataset["open"] = "";
    page.body.dataset["reviewOpen"] = "";
    opts.trigger.setAttribute("aria-expanded", "true");
    answers = false; all = false;
    order = items.filter(i => !read.has(i.handle)).map(i => i.handle);
    const target = order[0];
    if (target) visit(target); else { current = null; render(); }
    (panel.querySelector<HTMLButtonElement>(".zoom-review-primary") ?? panel.querySelector<HTMLButtonElement>(".zoom-review-awaiting") ?? panel.querySelector<HTMLButtonElement>("button"))?.focus({ preventScroll: true });
  };
  const outside = (event: PointerEvent) => {
    const target = event.target as Node | null;
    if (target && !panel.contains(target) && !opts.trigger.contains(target)) close();
  };
  const escape = (event: KeyboardEvent) => {
    if (event.key === "Escape" && !event.defaultPrevented && !panel.hidden && !panel.inert) {
      event.preventDefault(); event.stopPropagation(); close(true);
    }
  };
  const sync = (event: StorageEvent) => {
    if (!event.key?.startsWith(`colophon:review:${scope}:`)) return;
    const handle = event.key.slice(`colophon:review:${scope}:`.length);
    if (event.newValue === "read") read.add(handle); else read.delete(handle);
    render(); decorate(); opts.changed();
  };
  page.addEventListener("pointerdown", outside);
  win.addEventListener("keydown", escape, true);
  win.addEventListener("storage", sync);
  const observer = new win.MutationObserver(decorate);
  const turns = page.getElementById("zoom-convo-body");
  if (turns) observer.observe(turns, { childList: true, subtree: true });
  return {
    toggle: () => { if (panel.hidden || panel.inert) open(); else close(true); },
    count: () => unread().length,
    update: (doc: Doc, record: string, files: readonly { json: string }[]) => {
      const nextScope = JSON.stringify([record, opts.seat]);
      if (nextScope === scope && doc === recordDoc) return;
      if (nextScope !== scope) { close(); scope = nextScope; current = null; undo = null; order = []; read = new Set(); initialized = false; }
      recordDoc = doc; times.refresh(files);
      items = reviewReplies(doc, opts.seat, times.of);
      // On first use only, history preceding the reader's own replies is the baseline.
      // Once initialized, only an explicit click changes read state, including after replying.
      let firstUse = false;
      try { firstUse = win.localStorage.getItem(key("initialized")) === null; }
      catch { firstUse = !initialized; storageFailed = true; }
      for (const item of items) if (stored(item.handle) || (firstUse && item.historical)) { read.add(item.handle); if (firstUse) save(item.handle, true); }
      try { win.localStorage.setItem(key("initialized"), "yes"); } catch { storageFailed = true; }
      initialized = true;
      awaiting = unansweredFor(doc, opts.seat).map(row => row.lastReply);
      const live = new Set(items.map(i => i.handle));
      order = order.filter(handle => live.has(handle));
      if (undo && !live.has(undo)) undo = null;
      for (const item of items) if (!order.includes(item.handle) && !read.has(item.handle)) order.push(item.handle);
      if (current && !live.has(current)) current = null;
      render(); decorate();
    },
    reset: () => { close(); scope = ""; recordDoc = null; items = []; order = []; current = null; undo = null; },
    destroy: () => {
      alive = false; clearTimeout(closeTimer); win.cancelAnimationFrame(focusFrame); observer.disconnect();
      page.removeEventListener("pointerdown", outside); win.removeEventListener("keydown", escape, true); win.removeEventListener("storage", sync);
      delete page.body.dataset["reviewOpen"]; panel.remove();
    },
  };
};
