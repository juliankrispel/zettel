// tools/newsprint/web/pane.ts
//
// The Study pane: the surface a thread is actually READ in, and the surface a summoned
// agent's reply lands in (Task 7's composer). Renders header + excerpt + replies ONLY --
// it must never touch `#pane-composer` (Task 7's draft-then-submit composer, whose subtree
// is never rebuilt: a render landing mid-compose once ate a half-typed draft on this
// project's other surface, tools/homepage/web). To make that safe by construction rather
// than by discipline, this module never calls `paneEl.replaceChildren()` -- it owns a sticky
// `#pane-sticky-header` plus one `#pane-body` child (creating them once, on first render, ahead
// of any composer the caller may already have appended). Any other child of `paneEl` -- today,
// only ever `#pane-composer` and the resize handle -- is never written or moved.
// `blocksToHtml`, not `blockToHtml`: a reply's blocks now carry a kind, and consecutive list
// items must group into ONE <ul> -- a fold over the sequence, which a per-block call cannot do.
import { blocksToHtml } from "@zettel/marginalia";
import type { AgentWorkView } from "./agent-work.ts";
import { ORPHAN_SENTENCE, type ThreadView } from "./threads.ts";
import { reactionRow, type OnReact } from "./reactions.ts";

export interface RenderPaneOpts {
  readonly view: ThreadView | null;
  readonly paneEl: HTMLElement;
  /** One honest answer to “who has the next move?”, derived outside this renderer. */
  readonly agentWork?: AgentWorkView | null;
  readonly onResolve: (handle: string) => void;
  readonly onReopen: (handle: string) => void;
  readonly onAgentWorkAction?: (seat: string) => void;
  /** Reveal the thread's live anchor in the document and briefly call attention to it. */
  readonly onGoToAnchor?: (handle: string) => void;
  readonly onClose: () => void;
  // The reader's own seat. Needed to tell "two people reacted" from "two people including me",
  // so the reaction row is rendered only when it and `onReact` are both supplied.
  readonly agent?: string;
  readonly onReact?: OnReact;
  // The reply currently open for editing, if any. Its turn is never rebuilt while this names
  // it -- see `syncTurns`.
  readonly editingHandle?: string | null;
  readonly onEdit?: (handle: string) => void;
  readonly onRetractReply?: (handle: string) => void;
  // Carries the HANDLE and nothing else, deliberately. The CALLER owns the mounted editor and
  // is the only thing that can serialize it to markdown; a pane that read `textContent` back
  // off the host would silently drop every mark the author applied.
  readonly onSaveEdit?: (handle: string) => void;
  readonly onCancelEdit?: () => void;
  /** Re-arm view-local observers when reconciliation replaces a durable turn node. */
  readonly onTurnReplaced?: (handle: string) => void;
}

/** The node a caller mounts the in-turn editor into. Empty; the pane never writes to it. */
export const TURN_EDIT_HOST_CLASS = "turn-edit-host";

// `#pane-body` is created once and reused -- `prepend` (not `append`) so that on the very
// first render, if the caller already mounted `#pane-composer` as a static sibling, the body
// lands BEFORE it rather than after, and the composer is never touched by this call.
const bodyHost = (paneEl: HTMLElement): HTMLElement => {
  const existing = paneEl.querySelector<HTMLElement>("#pane-body");
  if (existing) return existing;
  const body = document.createElement("div");
  body.id = "pane-body";
  paneEl.prepend(body);
  return body;
};

// A sticky element is bounded by its containing block. Keeping the header inside the short
// context wrapper made it leave as soon as the replies reached the top of the pane, and keeping
// it inside `#pane-body` would still make it leave while the sibling composer scrolled. This
// host is therefore a DIRECT child of the pane's scroll container and precedes every surface it
// must remain available over.
const stickyHeaderHost = (paneEl: HTMLElement, body: HTMLElement): HTMLElement => {
  const existing = paneEl.querySelector<HTMLElement>(":scope > #pane-sticky-header");
  if (existing) return existing;
  const el = document.createElement("div");
  el.id = "pane-sticky-header";
  paneEl.insertBefore(el, body);
  return el;
};

type PaneIconName = "close" | "edit" | "locate" | "reopen" | "resolve" | "retract";

const iconPaths: Record<PaneIconName, readonly string[]> = {
  close: ["M18 6 6 18", "M6 6l12 12"],
  edit: ["M12 20h9", "M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4Z"],
  locate: ["M3 7V5a2 2 0 0 1 2-2h2", "M17 3h2a2 2 0 0 1 2 2v2", "M21 17v2a2 2 0 0 1-2 2h-2", "M7 21H5a2 2 0 0 1-2-2v-2", "M7 8h10", "M7 12h7", "M7 16h10"],
  reopen: ["M3 12a9 9 0 1 0 3-6.7", "M3 3v5h5"],
  resolve: ["M20 11.4v.6a8 8 0 1 1-4.7-7.3", "m8.8 11.8 2.3 2.3 7-7"],
  retract: ["M3 6h18", "M8 6V4h8v2", "M19 6l-1 14H6L5 6", "M10 11v5", "M14 11v5"],
};

const paneIcon = (name: PaneIconName): SVGSVGElement => {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.classList.add("pane-control-icon");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  for (const d of iconPaths[name]) {
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", d);
    svg.append(path);
  }
  return svg;
};

let nextTooltipId = 0;

const describeIconButton = (button: HTMLButtonElement, label: string, icon: PaneIconName): HTMLElement => {
  const id = `pane-tooltip-${++nextTooltipId}`;
  button.setAttribute("aria-label", label);
  button.setAttribute("aria-describedby", id);
  button.title = label;
  button.append(paneIcon(icon));
  const tooltip = document.createElement("span");
  tooltip.id = id;
  tooltip.className = "pane-control-tooltip";
  tooltip.setAttribute("role", "tooltip");
  tooltip.textContent = label;
  const root = document.createElement("span");
  root.className = "pane-tooltip-root";
  root.append(button, tooltip);
  return root;
};

const lifecycleAction = (view: ThreadView, onResolve: RenderPaneOpts["onResolve"], onReopen: RenderPaneOpts["onReopen"]): HTMLElement => {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "pane-action";
  if (view.resolved) {
    button.addEventListener("click", () => onReopen(view.thread.handle));
    return describeIconButton(button, "Reopen thread", "reopen");
  } else {
    button.addEventListener("click", () => onResolve(view.thread.handle));
    return describeIconButton(button, "Resolve thread", "resolve");
  }
};

const locateAction = (view: ThreadView, onGoToAnchor?: RenderPaneOpts["onGoToAnchor"]): HTMLElement => {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "pane-locate";
  button.disabled = onGoToAnchor === undefined;
  if (onGoToAnchor !== undefined) {
    button.addEventListener("click", () => onGoToAnchor(view.thread.handle));
  }
  return describeIconButton(
    button,
    view.orphaned ? "Go to where the quoted text was removed" : "Go to quoted text",
    "locate",
  );
};

// The full work card below explains mandate and next move. The sticky header answers the
// narrower question that must survive scrolling: is somebody actively working this thread,
// and who? Waiting/needs-input are conversation states, not live work, so promoting either here
// would make the persistent chrome claim more than the ephemeral working roster proves.
const headerWork = (work?: AgentWorkView | null): HTMLElement | null => {
  if (work?.state !== "working") return null;
  const el = document.createElement("div");
  el.className = "pane-header-work";
  el.dataset["state"] = work.state;

  const dot = document.createElement("span");
  dot.className = "pane-header-work-dot";
  dot.setAttribute("aria-hidden", "true");
  const label = document.createElement("span");
  label.className = "pane-header-work-label";
  label.textContent = work.title;
  el.append(dot, label);
  return el;
};

const header = (view: ThreadView, opts: RenderPaneOpts): HTMLElement => {
  const el = document.createElement("div");
  el.className = "pane-header";
  const heading = document.createElement("div");
  heading.className = "pane-heading";
  const title = document.createElement("h2");
  title.className = "pane-title";
  title.textContent = "Thread";
  heading.append(title);
  const work = headerWork(opts.agentWork);
  if (work !== null) heading.append(work);
  const close = document.createElement("button");
  close.type = "button";
  close.className = "pane-close";
  close.addEventListener("click", () => opts.onClose());
  el.append(
    heading,
    locateAction(view, opts.onGoToAnchor),
    lifecycleAction(view, opts.onResolve, opts.onReopen),
    describeIconButton(close, "Close thread", "close"),
  );
  return el;
};

// The excerpt: the anchored prose, quoted, when the anchor is live; an EMPTY string when the
// thread is orphaned -- the record stores no excerpt (`CommentProps` is
// `{resolved, resolvedBy, reactions}`; `buildComment` files the island with an empty body), so
// there is nothing honest to show in its place. Never a guessed position, never silence: the
// orphan sentence below is what fills that silence instead.
const excerpt = (view: ThreadView): HTMLElement => {
  const el = document.createElement("blockquote");
  el.className = "pane-excerpt";
  el.textContent = view.orphaned ? "" : `“${view.thread.anchorText}”`;
  return el;
};

// The pane itself is the scroll container. Keep one listener per pane and express its state as
// a class on the durable sticky host, so repaints can replace the quote without multiplying
// listeners or holding stale thread views in closures.
const collapseListeners = new WeakSet<HTMLElement>();
const installQuoteCollapse = (paneEl: HTMLElement, sticky: HTMLElement): void => {
  const sync = (): void => { sticky.classList.toggle("is-collapsed", paneEl.scrollTop > 12); };
  if (!collapseListeners.has(paneEl)) {
    paneEl.addEventListener("scroll", sync, { passive: true });
    collapseListeners.add(paneEl);
  }
  sync();
};

const orphanNote = (): HTMLElement => {
  const el = document.createElement("p");
  el.className = "pane-note";
  el.textContent = ORPHAN_SENTENCE;
  return el;
};

const workLabel = (state: AgentWorkView["state"]): string => {
  switch (state) {
    case "waiting": return "Waiting";
    case "working": return "Working now";
    case "needs-input": return "Needs you";
  }
};

const agentWork = (work: AgentWorkView, onAction?: (seat: string) => void): HTMLElement => {
  const section = document.createElement("section");
  section.className = `pane-agent-work is-${work.state}`;
  section.dataset["state"] = work.state;
  section.setAttribute("aria-labelledby", "pane-agent-work-title");
  if (work.state === "working") section.setAttribute("aria-live", "polite");

  const eyebrow = document.createElement("div");
  eyebrow.className = "pane-agent-work-state";
  eyebrow.textContent = workLabel(work.state);
  const title = document.createElement("h3");
  title.id = "pane-agent-work-title";
  title.className = "pane-agent-work-title";
  title.textContent = work.title;
  const detail = document.createElement("p");
  detail.className = "pane-agent-work-detail";
  detail.textContent = work.detail;
  const footer = document.createElement("div");
  footer.className = "pane-agent-work-footer";
  const next = document.createElement("span");
  next.className = "pane-agent-work-next";
  next.textContent = work.nextMove;
  footer.append(next);

  if (onAction !== undefined) {
    const actionSeats = work.seats.length > 0 ? work.seats : [""];
    for (const seat of actionSeats) {
      const action = document.createElement("button");
      action.type = "button";
      action.className = "pane-agent-work-action";
      action.textContent = work.seats.length > 1 ? `${work.action} ${seat}` : work.action;
      action.addEventListener("click", () => onAction(seat));
      footer.append(action);
    }
  }

  section.append(eyebrow, title, detail, footer);
  return section;
};

type Reply = ThreadView["thread"]["replies"][number];

// A turn is rebuilt only when its CONTENT changed, so this is the whole staleness contract in
// one line. Reactions are content for this purpose -- a peer's 👍 must reach the screen -- and
// so is the author, because a reply's byline is a claim about who wrote it.
const revisionOf = (r: Reply): string => JSON.stringify([r.author, r.blocks, r.reactions]);

// One `.turn` per LIVE reply -- a retracted (`deleted`) reply carries its own flag
// independent of the thread's, and never renders here (readThreads hides deleted THREADS by
// default; a surviving thread can still hold individually-retracted replies).
const turn = (reply: Reply, opts: RenderPaneOpts): HTMLElement => {
  const el = document.createElement("div");
  el.className = "turn";
  // The reconcile key and the staleness fingerprint, both on the node itself: `syncTurns`
  // below is stateless between calls and reads them straight back off the DOM. The reply key
  // is also Attention's durable address for revealing the exact unread turn.
  el.dataset["reply"] = reply.handle;
  el.dataset["rev"] = revisionOf(reply);
  const byline = document.createElement("div");
  byline.className = "turn-byline";
  byline.textContent = reply.author;
  el.append(byline);

  if (reply.handle === opts.editingHandle) {
    // The static rendering steps ASIDE while an edit is open, rather than sitting beside the
    // editor: two copies of one reply on screen, one of them writable, is a question the
    // reader should never have to answer.
    el.dataset["editing"] = "true"; // read back by `syncTurns` -- see its `keep` rule
    const host = document.createElement("div");
    host.className = TURN_EDIT_HOST_CLASS;
    el.append(host, editControls(reply.handle, opts));
    return el;
  }

  const body = document.createElement("div");
  body.className = "turn-bodies";
  body.innerHTML = blocksToHtml(reply.blocks); // SAFE escaped HTML (see reply-render.ts) -- innerHTML, never textContent
  el.append(body);
  if (opts.agent !== undefined && opts.onReact !== undefined) {
    el.append(reactionRow(opts.agent, reply.handle, reply.reactions, opts.onReact));
  }
  // Authorship is the gate on editing and retracting, not presence in the thread -- anyone may
  // react to a reply, only its author may rewrite or withdraw it.
  if (opts.agent !== undefined && reply.author === opts.agent) {
    el.append(authorControls(reply.handle, opts));
  }
  return el;
};

const control = (label: string, text: string, onClick: () => void): HTMLButtonElement => {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "turn-control";
  b.setAttribute("aria-label", label);
  b.title = label;
  b.textContent = text;
  // The row sits inside a clickable turn; acting on a reply must not also toggle the thread.
  b.onclick = (e) => { e.stopPropagation(); onClick(); };
  return b;
};

const iconControl = (label: string, icon: PaneIconName, onClick: () => void): HTMLElement => {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "turn-control is-icon";
  b.onclick = (e) => { e.stopPropagation(); onClick(); };
  return describeIconButton(b, label, icon);
};

const authorControls = (handle: string, opts: RenderPaneOpts): HTMLElement => {
  const row = document.createElement("div");
  row.className = "turn-controls";
  row.append(
    iconControl("Edit reply", "edit", () => opts.onEdit?.(handle)),
    iconControl("Retract reply", "retract", () => opts.onRetractReply?.(handle)),
  );
  return row;
};

const editControls = (handle: string, opts: RenderPaneOpts): HTMLElement => {
  const row = document.createElement("div");
  row.className = "turn-controls is-editing";
  row.append(
    control("Save reply", "Save", () => opts.onSaveEdit?.(handle)),
    control("Cancel edit", "Cancel", () => opts.onCancelEdit?.()),
  );
  return row;
};

// `.pane-replies` is created ONCE and reused, for the same reason `#pane-body` is: a turn can
// hold a mounted editor (an in-place reply edit), and `replaceChildren()` on its parent would
// destroy the node the author is typing into.
const repliesHost = (body: HTMLElement): HTMLElement => {
  const existing = body.querySelector<HTMLElement>(".pane-replies");
  if (existing) return existing;
  const el = document.createElement("div");
  el.className = "pane-replies";
  body.append(el);
  return el;
};

// The context region has nothing that can hold a caret, so it keeps its rebuild-everything
// behaviour -- in its own child, so it cannot reach the replies list or sticky chrome.
const contextHost = (body: HTMLElement): HTMLElement => {
  const existing = body.querySelector<HTMLElement>(".pane-context");
  if (existing) return existing;
  const el = document.createElement("div");
  el.className = "pane-context";
  body.prepend(el);
  return el;
};

// Reconcile turns BY REPLY HANDLE. Unchanged turns keep their nodes; a vanished turn is
// removed; a new one is inserted in reply order.
//
// The turn named by `editingHandle` is never rebuilt while it is being edited, WHATEVER its
// content says -- a peer editing the same reply must not yank the node out from under the
// author's caret. That is the one case where showing slightly stale content is the correct
// trade: the edit is about to overwrite it anyway (Task 9's last-writer-wins).
const syncTurns = (
  host: HTMLElement,
  replies: readonly Reply[],
  opts: RenderPaneOpts,
  animateNew: boolean,
): void => {
  const live = replies.filter((r) => !r.deleted);
  const wanted = new Set(live.map((r) => r.handle));

  // Indexed by handle rather than looked up with an attribute selector: a reply handle is a
  // serialized position id, and building a selector out of a value means escaping it. jsdom
  // has no `CSS.escape`, and more to the point a lookup keyed on a Map cannot be wrong about
  // quoting in the first place.
  const byHandle = new Map<string, HTMLElement>();
  for (const node of [...host.children]) {
    const el = node as HTMLElement;
    const handle = el.dataset["reply"];
    if (handle === undefined || !wanted.has(handle)) { el.remove(); continue; }
    byHandle.set(handle, el);
  }

  // Two passes, because doing it in one is how the stale node gets left behind. The first
  // decides WHICH node represents each reply -- replacing a stale one IN PLACE, so it leaves
  // the DOM at the moment its successor enters it. The second puts the results in order.
  //
  // An earlier single-pass version inserted the fresh node and never removed the old, leaving
  // a duplicate that READ correctly (querySelector returns the first match, and the fresh node
  // was inserted first) while doubling every changed turn. It survived every other test in
  // pane.test.ts and was caught only by a red-first probe failing on turn count.
  const desired = live.map((reply) => {
    const existing = byHandle.get(reply.handle) ?? null;
    // Four transitions, and only ONE of them keeps a node unconditionally:
    //
    //   editing -> editing      KEEP, whatever the content says. This is the exemption: a
    //                           peer's reply beside it, or a peer's reaction ON it, must not
    //                           rebuild the node holding the author's caret.
    //   editing -> not editing  REBUILD, so the edit closes and every update withheld during
    //                           it lands at once.
    //   not editing -> editing  REBUILD, so the edit can OPEN. An earlier version keyed the
    //                           exemption on the handle alone and so refused this transition
    //                           too -- the edit host was never rendered and Save never
    //                           appeared. Caught by the controls test, not by reasoning.
    //   otherwise               keep only while the content fingerprint matches.
    const wasEditing = existing?.dataset["editing"] === "true";
    const willEdit = reply.handle === opts.editingHandle;
    const keep = existing !== null && (
      willEdit === wasEditing
      && (willEdit || existing.dataset["rev"] === revisionOf(reply))
    );
    if (keep) return existing;
    const fresh = turn(reply, opts);
    if (existing === null && animateNew) fresh.classList.add("is-arriving");
    existing?.replaceWith(fresh);
    if (existing !== null) opts.onTurnReplaced?.(reply.handle);
    return fresh;
  });

  desired.forEach((node, i) => {
    const at = host.children[i] ?? null;
    if (at !== node) host.insertBefore(node, at);
  });
};

export const renderPane = (opts: RenderPaneOpts): void => {
  const { view, paneEl } = opts;
  const body = bodyHost(paneEl);
  const sticky = stickyHeaderHost(paneEl, body);

  if (view === null) {
    // Closing empties both regions -- there is no thread to hold state for. `replaceChildren`
    // on `body` itself is still avoided so `#pane-body`'s own children survive as containers.
    sticky.replaceChildren();
    contextHost(body).replaceChildren();
    const replies = repliesHost(body);
    replies.replaceChildren();
    delete replies.dataset["thread"];
    sticky.classList.remove("is-collapsed");
    return;
  }

  sticky.replaceChildren(header(view, opts), excerpt(view));
  installQuoteCollapse(paneEl, sticky);
  const context = contextHost(body);
  context.replaceChildren();
  if (view.orphaned) context.append(orphanNote());
  if (opts.agentWork != null) context.append(agentWork(opts.agentWork, opts.onAgentWorkAction));

  const replies = repliesHost(body);
  const sameThread = replies.dataset["thread"] === view.thread.handle;
  syncTurns(replies, view.thread.replies, opts, sameThread);
  replies.dataset["thread"] = view.thread.handle;
};
