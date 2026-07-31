// tools/newsprint/web/marginalia.ts
import type { Doc } from "@zettel/model";
import { classify, groupLine, type ThreadView } from "./threads.ts";
import { measureAnchors, placeCards } from "./rail.ts";

// The rail's DOM, rebuilt per render. This is safe for the RAIL (it holds no user input); the
// composer is the opposite case and is never rebuilt -- see composer.ts.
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

  if (group.length === 0) return;

  // The group EXPANDS. A line reading "1 orphaned" that cannot open is the marginalia-invisible
  // sin at one remove: the surface admits the record holds something and still will not show
  // it. Flat list, dimming as the only per-state treatment -- no pagination, no reordering.
  const details = document.createElement("details");
  details.className = "rail-group";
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
