// tools/newsprint/web/marginalia.ts
import type { Doc } from "@zettel/model";
import { classify, groupLine, type ThreadView } from "./threads.ts";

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
  onOpen: (handle: string) => void;
}): void => {
  const { open, group, counts } = classify(opts.doc);
  opts.railEl.replaceChildren();
  for (const v of open) opts.railEl.append(indicator(v, opts.onOpen));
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
