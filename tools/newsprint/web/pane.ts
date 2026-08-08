// tools/newsprint/web/pane.ts
//
// The Study pane: the surface a thread is actually READ in, and the surface a summoned
// agent's reply lands in (Task 7's composer). Renders header + excerpt + replies ONLY --
// it must never touch `#pane-composer` (Task 7's draft-then-submit composer, whose subtree
// is never rebuilt: a render landing mid-compose once ate a half-typed draft on this
// project's other surface, tools/homepage/web). To make that safe by construction rather
// than by discipline, this module never calls `paneEl.replaceChildren()` -- it owns a single
// `#pane-body` child of `paneEl` (creating it once, on first render, ahead of any composer
// the caller may already have appended) and rebuilds only THAT child's children. Any other
// child of `paneEl` -- today, only ever `#pane-composer` -- is never read, written, or moved.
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

const lifecycleAction = (view: ThreadView, onResolve: RenderPaneOpts["onResolve"], onReopen: RenderPaneOpts["onReopen"]): HTMLButtonElement => {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "pane-action";
  if (view.resolved) {
    button.textContent = "Reopen";
    button.addEventListener("click", () => onReopen(view.thread.handle));
  } else {
    button.textContent = "Resolve";
    button.addEventListener("click", () => onResolve(view.thread.handle));
  }
  return button;
};

const header = (view: ThreadView, opts: RenderPaneOpts): HTMLElement => {
  const el = document.createElement("div");
  el.className = "pane-header";
  const title = document.createElement("h2");
  title.className = "pane-title";
  title.textContent = "Thread";
  const close = document.createElement("button");
  close.type = "button";
  close.className = "pane-close";
  close.textContent = "Close";
  close.setAttribute("aria-label", "close thread");
  close.addEventListener("click", () => opts.onClose());
  el.append(title, lifecycleAction(view, opts.onResolve, opts.onReopen), close);
  return el;
};

// The excerpt: the anchored prose, quoted, when the anchor is live; an EMPTY string when the
// thread is orphaned -- the record stores no excerpt (`CommentProps` is
// `{resolved, resolvedBy, reactions}`; `buildComment` files the island with an empty body), so
// there is nothing honest to show in its place. Never a guessed position, never silence: the
// orphan sentence below is what fills that silence instead.
const excerpt = (view: ThreadView): HTMLElement => {
  const el = document.createElement("div");
  el.className = "pane-excerpt";
  el.textContent = view.orphaned ? "" : `“${view.thread.anchorText}”`;
  return el;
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
  b.textContent = text;
  // The row sits inside a clickable turn; acting on a reply must not also toggle the thread.
  b.onclick = (e) => { e.stopPropagation(); onClick(); };
  return b;
};

const authorControls = (handle: string, opts: RenderPaneOpts): HTMLElement => {
  const row = document.createElement("div");
  row.className = "turn-controls";
  row.append(
    control("Edit reply", "Edit", () => opts.onEdit?.(handle)),
    control("Retract reply", "Retract", () => opts.onRetractReply?.(handle)),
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

// The header region has nothing that can hold a caret, so it keeps its rebuild-everything
// behaviour -- in its own child, so it cannot reach the replies list.
const headHost = (body: HTMLElement): HTMLElement => {
  const existing = body.querySelector<HTMLElement>(".pane-head");
  if (existing) return existing;
  const el = document.createElement("div");
  el.className = "pane-head";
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
const syncTurns = (host: HTMLElement, replies: readonly Reply[], opts: RenderPaneOpts): void => {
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

  if (view === null) {
    // Closing empties both regions -- there is no thread to hold state for. `replaceChildren`
    // on `body` itself is still avoided so `#pane-body`'s own children survive as containers.
    headHost(body).replaceChildren();
    repliesHost(body).replaceChildren();
    paneEl.classList.remove("is-open");
    paneEl.setAttribute("aria-hidden", "true");
    return;
  }
  paneEl.hidden = false;
  paneEl.classList.add("is-open");
  paneEl.setAttribute("aria-hidden", "false");

  const head = headHost(body);
  head.replaceChildren(header(view, opts), excerpt(view));
  if (view.orphaned) head.append(orphanNote());
  if (opts.agentWork != null) head.append(agentWork(opts.agentWork, opts.onAgentWorkAction));

  syncTurns(repliesHost(body), view.thread.replies, opts);
};
