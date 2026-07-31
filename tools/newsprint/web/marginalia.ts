// tools/newsprint/web/marginalia.ts
import type { Doc } from "@zettel/model";
import { classify, groupLine, type ThreadView } from "./threads.ts";
import { measureAnchors, placeCards } from "./rail.ts";
import { selectorFor, THREAD_ACTIVE_CLASS } from "./thread-class.ts";

// The rail's DOM, rebuilt per render. This is NOT the composer's case (composer.ts is never
// rebuilt because it holds a half-typed draft) -- the rail holds no COMPOSED input of its own.
// It does hold one piece of reader state that a rebuild can destroy: whether the resolved/
// orphaned `<details>` is open. `renderMarginalia` reads that state off the OLD rail (below,
// `wasOpen`) before replacing it, and restores it on the fresh `<details>` -- a repaint (the
// reader's own click on an entry inside the group, or a peer's txn landing mid-open) must not
// snap the group shut behind whoever is looking at it. See marginalia-group-persists.test.ts.
const indicator = (v: ThreadView, onOpen: (handle: string) => void): HTMLElement => {
  const el = document.createElement("button");
  el.type = "button";
  el.className = "rail-card";
  el.dataset["thread"] = v.thread.handle;
  const excerpt = document.createElement("span");
  excerpt.className = "rail-excerpt";
  excerpt.textContent = v.thread.anchorText;
  const meta = document.createElement("span");
  meta.className = "rail-meta";
  const n = v.thread.replies.length;
  meta.textContent = `${v.thread.replies[0]?.author ?? ""} · ${n} ${n === 1 ? "reply" : "replies"}`;
  el.append(excerpt, meta);
  el.addEventListener("click", () => onOpen(v.thread.handle));
  return el;
};

export const renderMarginalia = (opts: {
  doc: Doc;
  railEl: HTMLElement;
  editorEl: HTMLElement;
  activeHandle: string | null;
  onOpen: (handle: string) => void;
}): void => {
  const { open, group, counts } = classify(opts.doc);
  // Captured BEFORE the rail is torn down -- this is the one piece of reader state a repaint
  // must carry across the rebuild (see this module's own doc comment, above).
  const wasOpen = opts.railEl.querySelector("details.rail-group")?.hasAttribute("open") ?? false;
  opts.railEl.replaceChildren();
  for (const v of open) opts.railEl.append(indicator(v, opts.onOpen));

  // Placement happens AFTER the cards are in the DOM (their heights are needed) and in the
  // SAME turn as the render -- mount re-renders synchronously, so a rect measured now is the
  // rect the reader sees (F3).
  const handles = open.map((v) => v.thread.handle);
  const boxes = measureAnchors(opts.editorEl, handles, window.scrollY);
  const heights = new Map(handles.map((h) => [h, (opts.railEl.querySelector(`[data-thread="${h}"]`) as HTMLElement | null)?.offsetHeight ?? 0]));
  for (const p of placeCards(boxes, handles, heights, opts.activeHandle, 8)) {
    const el = opts.railEl.querySelector<HTMLElement>(`[data-thread="${p.id}"]`)!;
    el.style.position = "absolute";
    el.style.top = `${p.y}px`;
  }
  // An open thread with no measurable anchor is not placed at 0 (row 16's defect was a 0 that
  // looked like a position). It falls back to the group's own honesty: it is hidden from the
  // rail's absolute layer, and its conversation stays reachable through the group list.
  for (const h of handles) if (!boxes.has(h)) opts.railEl.querySelector<HTMLElement>(`[data-thread="${h}"]`)!.hidden = true;

  // D1 (spec §5): the OPEN thread's own anchor stays distinguished in the reading column, so
  // the connection to it survives the rail's own disappearance. Applied here as DIRECT class
  // toggling on the DOM spans view-dom's own decoration pass already painted (thread-class.ts's
  // identity channel) rather than threaded through `decorationsFor` into `createEditor`'s
  // `decorations` option: that provider only re-runs on an actual edit/dispatch/applyExternal
  // (view-dom's project() pass), so a decorations-based highlight would sit stale until the
  // reader's next keystroke -- opening a thread from the rail dispatches nothing. Toggling the
  // class here instead rides the SAME paint() cadence this rail already repaints on (mount,
  // every rail-card open, every editor.subscribe firing), and needs no change to packages/editor
  // or packages/view-dom. Cleared unconditionally first (never accumulates onto a thread that
  // was active a moment ago), then applied only if a thread is active.
  for (const el of opts.editorEl.querySelectorAll(`.${THREAD_ACTIVE_CLASS}`)) el.classList.remove(THREAD_ACTIVE_CLASS);
  if (opts.activeHandle !== null) {
    for (const el of opts.editorEl.querySelectorAll(selectorFor(opts.activeHandle))) el.classList.add(THREAD_ACTIVE_CLASS);
  }

  if (group.length === 0) return;

  // The group EXPANDS. A line reading "1 orphaned" that cannot open is the marginalia-invisible
  // sin at one remove: the surface admits the record holds something and still will not show
  // it. Flat list, dimming as the only per-state treatment -- no pagination, no reordering.
  const details = document.createElement("details");
  details.className = "rail-group";
  details.open = wasOpen;
  const summary = document.createElement("summary");
  summary.textContent = groupLine(counts);
  details.append(summary);
  for (const v of group) {
    const el = indicator(v, opts.onOpen);
    el.classList.add(v.resolved ? "is-resolved" : "is-orphaned");
    if (v.orphaned) el.querySelector(".rail-excerpt")!.textContent = "";
    details.append(el);
  }
  opts.railEl.append(details);
};
