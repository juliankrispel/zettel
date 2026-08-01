// tools/newsprint/web/marginalia.ts
import type { Doc } from "@zettel/model";
import { classify, groupLine, type ThreadView } from "./threads.ts";
import { measureAnchors, placeCards } from "./rail.ts";
import { selectorFor, THREAD_ACTIVE_CLASS } from "./thread-class.ts";

// The rail's anchored OPEN indicators are rebuilt per render because their geometry is tied to
// the current prose layout. The resolved/orphaned group is different: typing in the body usually
// changes none of its content, so rebuilding that list would make a reader's expanded resolved
// comments visibly churn under ordinary editing. Cache that one subtree by content signature and
// move the same `<details>` node through rail rebuilds until the group itself changes.
interface RailCache {
  readonly groupSignature: string;
  readonly groupEl: HTMLDetailsElement;
}

const cache = new WeakMap<HTMLElement, RailCache>();

const groupSignature = (group: readonly ThreadView[], counts: { resolved: number; orphaned: number }): string =>
  JSON.stringify({
    line: groupLine(counts),
    entries: group.map((v) => ({
      handle: v.thread.handle,
      resolved: v.resolved,
      orphaned: v.orphaned,
      anchorText: v.orphaned ? "" : v.thread.anchorText,
      replies: v.thread.replies.map((r) => ({
        handle: r.handle,
        author: r.author,
        deleted: r.deleted,
        blocks: r.blocks,
      })),
    })),
  });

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
  el.onclick = () => onOpen(v.thread.handle);
  return el;
};

const refreshGroupHandlers = (details: HTMLDetailsElement, group: readonly ThreadView[], onOpen: (handle: string) => void): void => {
  for (const v of group) {
    const el = details.querySelector<HTMLButtonElement>(`.rail-card[data-thread="${v.thread.handle}"]`);
    if (el) el.onclick = () => onOpen(v.thread.handle);
  }
};

export const renderMarginalia = (opts: {
  doc: Doc;
  railEl: HTMLElement;
  editorEl: HTMLElement;
  activeHandle: string | null;
  onOpen: (handle: string) => void;
}): void => {
  const { open, group, counts } = classify(opts.doc);
  const wasOpen = opts.railEl.querySelector("details.rail-group")?.hasAttribute("open") ?? false;
  const children: HTMLElement[] = open.map((v) => indicator(v, opts.onOpen));

  // Placement happens AFTER the cards are in the DOM (their heights are needed) and in the
  // SAME turn as the render -- mount re-renders synchronously, so a rect measured now is the
  // rect the reader sees (F3).
  opts.railEl.replaceChildren(...children);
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

  if (group.length === 0) {
    cache.delete(opts.railEl);
    return;
  }

  // The group EXPANDS. A line reading "1 orphaned" that cannot open is the marginalia-invisible
  // sin at one remove: the surface admits the record holds something and still will not show
  // it. Flat list, dimming as the only per-state treatment -- no pagination, no reordering.
  const signature = groupSignature(group, counts);
  const cached = cache.get(opts.railEl);
  const details = cached?.groupSignature === signature ? cached.groupEl : document.createElement("details");
  if (cached?.groupSignature !== signature) {
    details.className = "rail-group";
    const summary = document.createElement("summary");
    summary.textContent = groupLine(counts);
    details.replaceChildren(summary);
    for (const v of group) {
      const el = indicator(v, opts.onOpen);
      el.classList.add(v.resolved ? "is-resolved" : "is-orphaned");
      if (v.orphaned) el.querySelector(".rail-excerpt")!.textContent = "";
      details.append(el);
    }
    cache.set(opts.railEl, { groupSignature: signature, groupEl: details });
  } else {
    refreshGroupHandlers(details, group, opts.onOpen);
  }
  details.open = wasOpen;
  opts.railEl.append(details);
};
