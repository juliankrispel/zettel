import type { Doc } from "@zettel/model";
import { mentionsIn, readThreads } from "@zettel/marginalia";
import { conversationTree, DEEP_THREADS } from "./conversation/branch.ts";
import type { ComposerTarget } from "./conversation/composer.ts";
import { type Level } from "./levels.ts";

export interface ReviewReply {
  readonly handle: string;
  readonly thread: string;
  readonly level: Level;
  readonly historical: boolean;
}

/**
 * All replies in conversations the reader joined or was named in. Never infer read from viewing.
 *
 * `level` says WHERE a reply is answered from. With `DEEP_THREADS` off (2026-09-24) there is no
 * second level, so every reply is at its conversation -- which is not a degraded answer but the
 * true one: a branch page is not somewhere a reader can be sent any more. `deep` keeps the
 * branch-level derivation exercised for the day the constant flips back.
 */
export const reviewReplies = (doc: Doc, seat: string, deep: boolean = DEEP_THREADS): ReviewReply[] => {
  return readThreads(doc).filter(t => !t.deleted && !t.resolved).flatMap(thread => {
    const replies = thread.replies.filter(r => !r.deleted);
    if (!replies.some(r => r.author === seat || mentionsIn(r, seat))) return [];
    const lastOwn = replies.findLastIndex(r => r.author === seat);
    const tree = conversationTree(thread, deep);
    const parent = new Map<string, string>();
    for (const r of replies) for (const child of tree.childrenOf(r.handle)) parent.set(child.handle, r.handle);
    return replies.flatMap((r, i): ReviewReply[] => r.author === seat ? [] : [{
      handle: r.handle, thread: thread.handle,
      level: parent.has(r.handle) ? { kind: "turn", handle: parent.get(r.handle)! } : { kind: "conversation", handle: thread.handle },
      historical: i < lastOwn,
    }]);
  });
};

export interface ReviewQueueOptions {
  readonly trigger: HTMLButtonElement;
  readonly seat: string;
  /** Whether a branch is a level when deriving a reply's `level`. Defaults to `DEEP_THREADS`. */
  readonly deepThreads?: boolean;
  readonly open: (reply: ReviewReply) => void;
  readonly changed: () => void;
}

/** Navigate full conversations; only reading, explicit acknowledgement and replies mark them read. */
export const mountReviewQueue = (opts: ReviewQueueOptions) => {
  const page = opts.trigger.ownerDocument, win = page.defaultView!;
  const navigation = page.createElement("nav");
  navigation.className = "zoom-review-navigation";
  navigation.setAttribute("aria-label", "Review updates"); navigation.hidden = true;
  const label = page.createElement("span");
  const next = page.createElement("button"); next.type = "button"; next.textContent = "Next reply →";
  // A WAY OUT OF THE SEQUENCE, NOT OUT OF THE READING. Closing keeps the reader where they are and
  // marks nothing: the count stays on the state dot, so the same review can be picked up again.
  const close = page.createElement("button"); close.type = "button";
  close.className = "zoom-review-close"; close.textContent = "Close review";
  const arriving = page.createElement("button"); arriving.type = "button"; arriving.hidden = true;
  arriving.className = "zoom-review-arrivals"; arriving.setAttribute("aria-live", "polite");
  arriving.setAttribute("aria-atomic", "true");
  navigation.append(label, next, close, arriving); page.body.append(navigation);
  const boundary = page.createElement("div");
  boundary.className = "zoom-review-boundary"; boundary.textContent = "New since you last read";
  let scope = "", recordDoc: Doc | null = null;
  let items: ReviewReply[] = [], order: string[] = [];
  let read = new Set<string>(), current: string | null = null, view: ComposerTarget | null = null;
  let firstNew: string | null = null, initialized = false, disposed = false;
  const seenStarts = new Set<string>();
  const arrivals = new Set<string>();
  let readingUntil = 0, lastY = win.scrollY;
  /** Set by "Close review"; cleared when a review is started again. */
  let closed = false;
  const key = (handle: string) => `colophon:review:${scope}:${handle}`;
  const storageFailed = () => opts.trigger.setAttribute("aria-description", "Read markers last for this session.");
  const stored = (handle: string) => {
    try { return win.localStorage.getItem(key(handle)) === "read"; }
    catch { storageFailed(); return read.has(handle); }
  };
  const save = (handle: string) => {
    read.add(handle);
    try { win.localStorage.setItem(key(handle), "read"); } catch { storageFailed(); }
  };
  const unread = () => items.filter(item => !read.has(item.handle));
  const inView = (item: ReviewReply) => view && item.thread === view.thread && (item.handle === view.replyTo
    || (item.level.kind === "conversation" ? view.replyTo === null : item.level.kind === "turn" && item.level.handle === view.replyTo));
  const turns = () => [...page.querySelectorAll<HTMLElement>("#zoom-convo-body .zoom-turn[data-handle]")];
  const visit = (handle: string) => {
    const item = items.find(i => i.handle === handle);
    if (!item) return;
    readingUntil = 0; seenStarts.clear(); closed = false;
    current = handle; renderNavigation(); opts.open(item); decorate();
  };
  close.addEventListener("click", () => { closed = true; renderNavigation(); });
  next.addEventListener("click", () => {
    const handle = order[order.indexOf(current ?? "") + 1];
    if (handle) visit(handle);
  });
  const belowFold = () => {
    if (arrivals.size === 0) return [];
    const bottom = Math.min(win.innerHeight,
      page.getElementById("zoom-level-foot")?.getBoundingClientRect().top || win.innerHeight);
    const rows = new Map(turns().map(el => [el.dataset["handle"], el]));
    return items.filter(item => {
      if (!arrivals.has(item.handle) || !inView(item)) return false;
      if (read.has(item.handle)) { arrivals.delete(item.handle); return false; }
      const rect = rows.get(item.handle)?.getBoundingClientRect();
      if (!rect || rect.height <= 0) return false; // Wait for the conversation's paint.
      if (rect.top < bottom) { arrivals.delete(item.handle); return false; }
      return true;
    });
  };
  arriving.addEventListener("click", () => {
    const first = belowFold()[0];
    if (first) visit(first.handle);
  });
  const renderNavigation = () => {
    const item = items.find(i => i.handle === current), at = order.indexOf(current ?? "");
    const reviewing = !closed && !!item && !!inView(item) && at >= 0 && at < order.length - 1;
    const pending = belowFold();
    label.hidden = next.hidden = close.hidden = !reviewing;
    arriving.hidden = reviewing || pending.length === 0;
    // "Reply", not "Update": the sequence is somebody's replies, and the reader is about to answer
    // one. `reviewReplies` has always been the derivation (row 164); this names it.
    label.textContent = reviewing ? `Reply ${at + 1} of ${order.length}` : "";
    const announcement = pending.length ? `↓ ${pending.length} new ${pending.length === 1 ? "reply" : "replies"}` : "";
    if (arriving.textContent !== announcement) arriving.textContent = announcement;
    navigation.hidden = !reviewing && pending.length === 0;
    if (navigation.hidden && navigation.contains(page.activeElement)) opts.trigger.focus({ preventScroll: true });
  };
  const acknowledge = (handles: readonly string[]) => {
    if (!handles.some(handle => !read.has(handle))) return;
    const focused = page.activeElement?.closest<HTMLElement>(".zoom-turn[data-handle]");
    if (focused && handles.includes(focused.dataset["handle"]!)) { focused.tabIndex = -1; focused.focus({ preventScroll: true }); }
    handles.forEach(save); decorate(); opts.changed();
  };
  function decorate(): void {
    if (disposed) return;
    const known = new Set(unread().map(i => i.handle)), rows = turns();
    const first = rows.find(el => el.dataset["handle"] === firstNew)
      ?? rows.find(el => known.has(el.dataset["handle"]!));
    firstNew = first?.dataset["handle"] ?? null;
    const at = first ? rows.indexOf(first) : -1;
    for (const [index, el] of rows.entries()) {
      const handle = el.dataset["handle"]!, isUnread = known.has(handle);
      el.toggleAttribute("data-review-past", at >= 0 && index < at);
      // EVERY TURN SAYS WHICH IT IS. `data-review-past` only ever described the run above the
      // divider; the ink weight in zoom.css keys off THIS, so a turn read out of order looks read
      // where it stands rather than only once the divider has moved past it.
      el.dataset["read"] = String(!isUnread);
      // An unread turn is the control that marks itself read, so it is reachable by keyboard; a
      // read one is not actionable (reading is one-way here) and leaves the tab order.
      el.tabIndex = isUnread ? 0 : -1;
      el.querySelector<HTMLElement>(".zoom-review-read")?.remove();
    }
    if (!first) boundary.remove();
    else if (boundary.nextElementSibling !== first) first.before(boundary);
    renderNavigation();
  }
  // ponytail: a short gesture window covers inertial scrolling; scrollbar-only movement
  // keeps explicit Mark read. Focus and pointer actions cancel it before UI-driven scrolling.
  const readingEdge = () => Math.max(0,
    page.getElementById("zoom-topbar")?.getBoundingClientRect().bottom ?? 0,
    page.getElementById("zoom-passage")?.getBoundingClientRect().bottom ?? 0);
  const observeReading = (passed: boolean) => {
    const edge = readingEdge(), bottom = Math.min(win.innerHeight,
      page.getElementById("zoom-level-foot")?.getBoundingClientRect().top || win.innerHeight);
    const done: string[] = [];
    for (const el of turns()) {
      const handle = el.dataset["handle"]!, rect = el.getBoundingClientRect();
      if (rect.height <= 0) continue;
      if (rect.top >= edge && rect.top < bottom) seenStarts.add(handle);
      if (passed && seenStarts.has(handle) && rect.bottom <= edge && !read.has(handle)
        && items.some(item => item.handle === handle)) done.push(handle);
    }
    if (done.length) acknowledge(done);
  };
  const readGesture = (event: Event) => {
    if (!event.isTrusted) return;
    if (event instanceof win.KeyboardEvent && (!['ArrowDown', 'PageDown', ' ', 'End'].includes(event.key)
      || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey
      || (event.target as HTMLElement)?.closest?.('input, textarea, button, [contenteditable="true"]'))) return;
    readingUntil = win.performance.now() + 1500; lastY = win.scrollY; observeReading(false);
  };
  const stopReading = () => { readingUntil = 0; };
  /**
   * THE TURN IS THE CONTROL (ruled 2026-09-21). A click on a turn marks it read -- and only read:
   * clicking again does nothing, because putting something back on your list is a heavier act than
   * a stray click deserves, and it will get its own door when it gets one.
   *
   * TWO CLICKS ARE NOT THIS ONE. A click on a control inside the turn ("N replies ›", Reply, a
   * mention, a suggestion's Accept) belongs to that control; and a click that ENDS a selection is
   * the end of a drag across the words, which is quoting, not acknowledging.
   */
  const claimable = (target: EventTarget | null): HTMLElement | null => {
    const el = target instanceof win.HTMLElement ? target : null;
    if (el === null || el.closest('button, a, input, textarea, select, [contenteditable="true"], [role="button"]')) return null;
    const turn = el.closest<HTMLElement>(".zoom-turn[data-handle]");
    return turn !== null && turn.dataset["read"] === "false" ? turn : null;
  };
  const readByHand = (event: Event): void => {
    const turn = claimable(event.target);
    if (turn === null) return;
    const selection = win.getSelection();
    if (selection !== null && !selection.isCollapsed && selection.toString().trim().length > 0) return;
    acknowledge([turn.dataset["handle"]!]);
  };
  const readByKey = (event: KeyboardEvent): void => {
    if (event.key !== "Enter" && event.key !== " ") return;
    if (claimable(event.target) === null) return;
    event.preventDefault();
    readByHand(event);
  };
  const scroll = () => {
    const down = win.scrollY > lastY; lastY = win.scrollY;
    if (down && win.performance.now() < readingUntil && !page.hidden) observeReading(true);
    renderNavigation();
  };
  const sync = (event: StorageEvent) => {
    if (!event.key?.startsWith(`colophon:review:${scope}:`)) return;
    const handle = event.key.slice(`colophon:review:${scope}:`.length);
    if (event.newValue === "read") read.add(handle); else read.delete(handle);
    decorate(); opts.changed();
  };
  win.addEventListener("resize", renderNavigation);
  win.addEventListener("storage", sync); win.addEventListener("scroll", scroll, { passive: true });
  // Measure before the compositor scrolls; passive wheel delivery can arrive after the turn is gone.
  page.addEventListener("wheel", readGesture, { passive: false });
  page.addEventListener("touchmove", readGesture, { passive: false });
  page.addEventListener("keydown", readGesture);
  page.addEventListener("focusin", stopReading); page.addEventListener("pointerdown", stopReading);
  page.addEventListener("click", readByHand); page.addEventListener("keydown", readByKey);
  const observer = new win.MutationObserver(decorate);
  const host = page.getElementById("zoom-convo-body");
  if (host) observer.observe(host, { childList: true, subtree: true });
  // New turns animate from zero height; measure again when their layout settles.
  host?.addEventListener("animationend", renderNavigation);
  host?.addEventListener("animationcancel", renderNavigation);
  return {
    start: () => { order = unread().map(i => i.handle); if (order[0]) visit(order[0]); },
    count: () => unread().length,
    setView: (target: ComposerTarget | null) => {
      if (view?.thread !== target?.thread || view?.replyTo !== target?.replyTo) {
        firstNew = null; seenStarts.clear(); arrivals.clear(); readingUntil = 0;
      }
      view = target;
      page.getElementById("zoom-conversation")?.toggleAttribute("data-update-space", target !== null);
      decorate();
    },
    // The pre-send snapshot excludes later arrivals and other branches.
    replied: (target: ComposerTarget, before: Doc) => {
      acknowledge(reviewReplies(before, opts.seat, opts.deepThreads ?? DEEP_THREADS).filter(item => item.thread === target.thread &&
        (item.handle === target.replyTo || (target.replyTo === null ? item.level.kind === "conversation"
          : item.level.kind === "turn" && item.level.handle === target.replyTo))).map(item => item.handle));
    },
    update: (doc: Doc, record: string) => {
      const nextScope = JSON.stringify([record, opts.seat]);
      if (nextScope === scope && doc === recordDoc) return;
      if (nextScope !== scope) {
        scope = nextScope; current = null; order = []; read = new Set(); initialized = false;
        view = null; firstNew = null; seenStarts.clear(); arrivals.clear(); readingUntil = 0;
      }
      const previous = new Set(items.map(item => item.handle));
      recordDoc = doc; items = reviewReplies(doc, opts.seat, opts.deepThreads ?? DEEP_THREADS);
      if (initialized && view) for (const item of items) {
        if (!previous.has(item.handle) && inView(item)) arrivals.add(item.handle);
      }
      let firstUse = false;
      try { firstUse = win.localStorage.getItem(key("initialized")) === null; }
      catch { firstUse = !initialized; storageFailed(); }
      for (const item of items) if (stored(item.handle) || (firstUse && item.historical)) { read.add(item.handle); if (firstUse) save(item.handle); }
      try { win.localStorage.setItem(key("initialized"), "yes"); } catch { storageFailed(); }
      initialized = true;
      const live = new Set(items.map(i => i.handle));
      order = order.filter(handle => live.has(handle));
      for (const handle of arrivals) if (!live.has(handle)) arrivals.delete(handle);
      if (current && !live.has(current)) current = null;
      decorate();
    },
    reset: () => {
      scope = ""; recordDoc = null; items = []; order = []; current = null; view = null;
      firstNew = null; seenStarts.clear(); arrivals.clear(); readingUntil = 0;
      page.getElementById("zoom-conversation")?.removeAttribute("data-update-space"); decorate();
    },
    destroy: () => {
      page.getElementById("zoom-conversation")?.removeAttribute("data-update-space");
      win.removeEventListener("resize", renderNavigation);
      host?.removeEventListener("animationend", renderNavigation);
      host?.removeEventListener("animationcancel", renderNavigation);
      disposed = true; observer.disconnect(); boundary.remove(); navigation.remove();
      page.querySelectorAll(".zoom-review-read").forEach(el => el.remove());
      turns().forEach(el => el.removeAttribute("data-review-past"));
      win.removeEventListener("storage", sync); win.removeEventListener("scroll", scroll);
      page.removeEventListener("focusin", stopReading); page.removeEventListener("pointerdown", stopReading);
      page.removeEventListener("wheel", readGesture); page.removeEventListener("touchmove", readGesture); page.removeEventListener("keydown", readGesture);
      page.removeEventListener("click", readByHand); page.removeEventListener("keydown", readByKey);
    },
  };
};
