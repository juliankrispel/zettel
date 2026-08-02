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
import { blockToHtml } from "@zettel/marginalia";
import { ORPHAN_SENTENCE, type ThreadView } from "./threads.ts";

export interface RenderPaneOpts {
  readonly view: ThreadView | null;
  readonly paneEl: HTMLElement;
  readonly workingSeats?: readonly string[];
  readonly onResolve: (handle: string) => void;
  readonly onReopen: (handle: string) => void;
  readonly onClose: () => void;
}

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

const workingNote = (seats: readonly string[]): HTMLElement => {
  const el = document.createElement("div");
  el.className = "pane-working";
  el.textContent = `${seats.join(", ")} working`;
  return el;
};

// One `.turn` per LIVE reply -- a retracted (`deleted`) reply carries its own flag
// independent of the thread's, and never renders here (readThreads hides deleted THREADS by
// default; a surviving thread can still hold individually-retracted replies).
const turn = (reply: ThreadView["thread"]["replies"][number]): HTMLElement => {
  const el = document.createElement("div");
  el.className = "turn";
  const byline = document.createElement("div");
  byline.className = "turn-byline";
  byline.textContent = reply.author;
  el.append(byline);
  for (const block of reply.blocks) {
    const p = document.createElement("p");
    p.className = "turn-body";
    p.innerHTML = blockToHtml(block); // SAFE escaped HTML (see reply-render.ts) -- innerHTML, never textContent
    el.append(p);
  }
  return el;
};

export const renderPane = (opts: RenderPaneOpts): void => {
  const { view, paneEl } = opts;
  const body = bodyHost(paneEl);
  body.replaceChildren();

  if (view === null) {
    paneEl.classList.remove("is-open");
    paneEl.setAttribute("aria-hidden", "true");
    return;
  }
  paneEl.hidden = false;
  paneEl.classList.add("is-open");
  paneEl.setAttribute("aria-hidden", "false");

  body.append(header(view, opts), excerpt(view));
  if (view.orphaned) body.append(orphanNote());
  const workingSeats = opts.workingSeats ?? [];
  if (workingSeats.length > 0) body.append(workingNote(workingSeats));

  const replies = document.createElement("div");
  replies.className = "pane-replies";
  for (const reply of view.thread.replies) {
    if (reply.deleted) continue;
    replies.append(turn(reply));
  }
  body.append(replies);
};
