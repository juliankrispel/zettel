import { parseAnyTxn, type Client } from "@zettel/collaboration";
import {
  createVisibleReadTracker,
  markOwnArrivalRead,
  observeReadableVisibility,
  type ObserveVisibility,
  type VisibleReadTracker,
} from "../attention-read.ts";
import { openAttentionReadLedger } from "../attention-persistence.ts";
import { formatClaimedTime } from "../attribution.ts";
import { createChangesLedger, createChangesView, type ChangeAct, type ChangesView } from "../changes.ts";
import { contentsEntries } from "../table-of-contents.ts";
import { handleFromClassList } from "../thread-class.ts";
import { openMarginThreads, positionMarginAnchors, type MarginAnchorFrame } from "./margin.ts";
import { bindDismissible } from "./transient.js";

type Target = {
  readonly element: HTMLElement;
  readonly label: string;
  readonly section: string;
  readonly kind: "heading" | "thread" | "ink";
  readonly top: number;
  readonly files?: readonly string[];
};

export interface DotCluster<T> {
  readonly top: number;
  readonly items: readonly T[];
}

/** Merge dots whose glyphs would overlap, preserving every individual target. */
export const clusterDots = <T extends { readonly top: number }>(
  dots: readonly T[],
  gap = 8,
): readonly DotCluster<T>[] => {
  const clusters: { top: number; items: T[] }[] = [];
  for (const dot of [...dots].sort((a, b) => a.top - b.top)) {
    const previous = clusters.at(-1);
    if (previous !== undefined && dot.top - previous.items.at(-1)!.top < gap) {
      previous.items.push(dot);
      previous.top = previous.items.reduce((sum, item) => sum + item.top, 0) / previous.items.length;
    } else clusters.push({ top: dot.top, items: [dot] });
  }
  return clusters;
};

export interface MinimapMount {
  /** Shared browser-local acknowledgement state; slice 3e consumes this, never another ledger. */
  readonly readFiles: ReadonlySet<string>;
  /** the dwell tracker is document-scoped; minimap and changes are both consumers. */
  readonly watchPassage: VisibleReadTracker["watch"];
  changes(): ChangesView;
  refresh(): void;
  destroy(): void;
}

export interface MinimapOptions {
  readonly document?: Document;
  readonly record?: string;
  readonly indexedDB?: IDBFactory | null;
  readonly observe?: ObserveVisibility;
  readonly dwellMs?: number;
  readonly now?: () => number;
  readonly publishMargin?: (frame: MarginAnchorFrame) => unknown;
}

const visibleTop = (element: HTMLElement, win: Window): number | null => {
  const folded = element.closest("details:not([open])");
  if (folded !== null && !element.matches("summary, summary *")) return null;
  const rect = element.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0 ? rect.top + win.scrollY : null;
};

const visibleAncestor = (element: HTMLElement): HTMLElement => {
  let visible = element;
  for (let parent = element.parentElement; parent !== null; parent = parent.parentElement) {
    if (!(parent instanceof HTMLDetailsElement) || parent.open) continue;
    const summary = parent.querySelector<HTMLElement>(":scope > summary");
    if (summary !== null && !summary.contains(visible)) visible = summary;
  }
  return visible;
};

const make = <K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className: string,
): HTMLElementTagNameMap[K] => {
  const element = doc.createElement(tag);
  element.className = className;
  return element;
};

const documentHeight = (doc: Document, win: Window): number =>
  Math.max(doc.documentElement.scrollHeight, doc.body.scrollHeight, win.innerHeight);

const nearestSection = (
  top: number,
  headings: readonly Target[],
): string => {
  let section = "Before the first heading";
  for (const heading of headings) {
    if (heading.top > top) break;
    section = heading.label;
  }
  return section;
};

export const mountMinimap = async (
  shell: { readonly client: Client } | null,
  opts: MinimapOptions = {},
): Promise<MinimapMount | null> => {
  if (shell === null) return null;
  const doc = opts.document ?? document;
  const win = doc.defaultView;
  const host = doc.getElementById("minimap");
  const editor = doc.getElementById("editor");
  if (!(host instanceof HTMLElement) || !(editor instanceof HTMLElement) || win === null) return null;

  host.replaceChildren();
  const rail = make(doc, "div", "minimap-rail");
  host.setAttribute("role", "scrollbar");
  host.setAttribute("aria-orientation", "vertical");
  host.setAttribute("aria-controls", "document-region");
  host.setAttribute("aria-label", "Document minimap");
  host.tabIndex = 0;
  const headingLayer = make(doc, "div", "minimap-layer minimap-headings");
  const threadLayer = make(doc, "div", "minimap-layer minimap-threads");
  const inkLayer = make(doc, "div", "minimap-layer minimap-ink");
  const band = make(doc, "div", "minimap-viewport");
  band.setAttribute("aria-hidden", "true");
  const panel = make(doc, "section", "minimap-panel");
  panel.hidden = true;
  rail.append(headingLayer, threadLayer, inkLayer, band);
  host.append(rail, panel);

  const client = shell.client;
  const initial = client.files().map(({ name }) => name);
  const ledger = await openAttentionReadLedger({
    record: opts.record ?? win.location.pathname.replace(/\/\.shell\/?$/, ""),
    reader: client.agent,
    initialFiles: initial,
    ...(opts.indexedDB === undefined ? {} : { indexedDB: opts.indexedDB }),
  });
  const arrivals = initial.map((file) => ({ file }));
  const known = new Set(initial);
  const changesLedger = createChangesLedger();
  const changesView = createChangesView();
  const now = opts.now ?? Date.now;
  const marks = new Map<HTMLElement, readonly Target[]>();
  let currentTargets: readonly Target[] = [];
  let currentChanges = changesView(changesLedger(arrivals, client.files(), client), ledger.readFiles, null);
  let frame = 0;
  let scrollFrame = 0;
  let settleTimer = 0;

  const closePanel = (): void => {
    panel.hidden = true;
    panel.replaceChildren();
    panel.style.removeProperty("--minimap-panel-top");
    doc.body.classList.remove("is-minimap-hover");
  };
  const panelDismissal = bindDismissible(panel, closePanel, () => host.focus({ preventScroll: true }));

  const navigate = (target: Target): void => {
    const handle = target.kind === "thread" ? handleFromClassList(target.element.classList) : null;
    if (handle !== null && target.element.dataset["threadTurn"] === "yours" && openMarginThreads([handle], true)) {
      closePanel();
      return;
    }
    target.element.scrollIntoView({ block: "center" });
    if (target.kind === "thread") target.element.click();
    if (target.kind === "heading") target.element.tabIndex = -1;
    target.element.focus({ preventScroll: true });
  };

  const showPanel = (targets: readonly Target[], at: number, enter = false): void => {
    if (targets.length === 0) return;
    const groups = new Map<string, Target[]>();
    for (const target of targets) {
      const group = groups.get(target.section) ?? [];
      group.push(target);
      groups.set(target.section, group);
    }
    const contents: HTMLElement[] = [];
    for (const [section, group] of groups) {
      const title = make(doc, "h2", "minimap-panel-title");
      title.textContent = section;
      const list = make(doc, "div", "minimap-panel-list");
      for (const target of group) {
        const button = make(doc, "button", `minimap-panel-target minimap-panel-${target.kind}`);
        button.type = "button";
        button.textContent = target.label;
        button.addEventListener("click", () => navigate(target));
        list.append(button);
      }
      contents.push(title, list);
    }
    const scroller = make(doc, "div", "minimap-panel-scroll");
    scroller.append(...contents);
    const cues = make(doc, "div", "minimap-panel-cues");
    const earlier = make(doc, "button", "minimap-panel-cue minimap-panel-earlier");
    earlier.type = "button";
    earlier.textContent = "↑ Earlier";
    earlier.setAttribute("aria-label", "Show earlier sections");
    const later = make(doc, "button", "minimap-panel-cue minimap-panel-later");
    later.type = "button";
    later.textContent = "Later ↓";
    later.setAttribute("aria-label", "Show later sections");
    const measureCues = (): void => {
      const tolerance = 1;
      const scrollable = scroller.scrollHeight > scroller.clientHeight + tolerance;
      earlier.hidden = !scrollable || scroller.scrollTop <= tolerance;
      later.hidden = !scrollable
        || scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - tolerance;
      cues.hidden = earlier.hidden && later.hidden;
    };
    const pageList = (direction: -1 | 1): void => {
      scroller.scrollBy({ top: direction * scroller.clientHeight * 0.82, behavior: "auto" });
      measureCues();
    };
    earlier.addEventListener("click", () => pageList(-1));
    later.addEventListener("click", () => pageList(1));
    scroller.addEventListener("scroll", measureCues, { passive: true });
    cues.append(earlier, later);
    panel.replaceChildren(scroller, cues);
    panel.hidden = false;
    scroller.scrollTop = 0;
    panel.style.setProperty("--minimap-panel-top", `${Math.max(0, Math.min(at, rail.clientHeight - panel.offsetHeight))}px`);
    doc.body.classList.add("is-minimap-hover");
    measureCues();
    if (enter) panel.querySelector<HTMLElement>(".minimap-panel-target")?.focus({ preventScroll: true });
  };

  const buttonFor = (
    className: string,
    top: number,
    label: string,
    targets: readonly Target[],
  ): HTMLButtonElement => {
    const button = make(doc, "button", className);
    button.type = "button";
    button.setAttribute("aria-label", label);
    button.dataset["minimapMark"] = "";
    button.style.top = `${top}px`;
    marks.set(button, targets);
    button.addEventListener("click", () => {
      const threads = targets.flatMap(({ element, kind }) => {
        const handle = kind === "thread" ? handleFromClassList(element.classList) : null;
        return handle === null ? [] : [handle];
      });
      if (threads.length === targets.length && openMarginThreads(threads,
        targets.length === 1 && targets[0]!.element.dataset["threadTurn"] === "yours")) {
        closePanel();
        return;
      }
      if (targets.length === 1) navigate(targets[0]!);
      else {
        showPanel(marks.get(button) ?? targets, top);
      }
    });
    return button;
  };

  const readTracker = createVisibleReadTracker({
    observe: opts.observe ?? observeReadableVisibility,
    ...(opts.dwellMs === undefined ? {} : { dwellMs: opts.dwellMs }),
    onRead: (files) => {
      if (ledger.markRead(files)) paint();
    },
  });

  const syncArrivals = (): void => {
    for (const file of client.files()) {
      if (known.has(file.name)) continue;
      known.add(file.name);
      arrivals.push({ file: file.name });
      try {
        markOwnArrivalRead(file.name, parseAnyTxn(file.json).agent, client.agent, ledger.markRead);
      } catch { /* A malformed arrival costs its mark, not the minimap. */ }
    }
  };

  const updateScrollbar = (): void => {
    if (host.hidden) return;
    const height = documentHeight(doc, win);
    const railHeight = rail.clientHeight || rail.getBoundingClientRect().height;
    const max = Math.max(0, height - win.innerHeight);
    band.hidden = max === 0;
    if (max === 0) {
      band.style.removeProperty("height");
      band.style.removeProperty("top");
    } else {
      const bandHeight = railHeight * win.innerHeight / height;
      band.style.height = `${bandHeight}px`;
      band.style.top = `${win.scrollY / max * (railHeight - bandHeight)}px`;
    }
    host.setAttribute("aria-valuemin", "0");
    host.setAttribute("aria-valuemax", String(Math.round(max)));
    host.setAttribute("aria-valuenow", String(Math.round(Math.max(0, Math.min(max, win.scrollY)))));
    host.setAttribute("aria-valuetext", max === 0 ? "Entire document visible" : `${Math.round(win.scrollY / max * 100)}% through document`);
  };

  const paint = (): void => {
    const oldScroller = panel.querySelector<HTMLElement>(".minimap-panel-scroll");
    const oldControls = [...panel.querySelectorAll<HTMLElement>("button")];
    const panelState = panel.hidden ? null : {
      at: Number.parseFloat(panel.style.getPropertyValue("--minimap-panel-top")) || 0,
      scrollTop: oldScroller?.scrollTop ?? 0,
      focus: oldControls.indexOf(doc.activeElement as HTMLElement),
    };
    syncArrivals();
    currentChanges = changesView(changesLedger(arrivals, client.files(), client), ledger.readFiles, null);
    marks.clear();
    headingLayer.replaceChildren();
    threadLayer.replaceChildren();
    inkLayer.replaceChildren();
    closePanel();

    const measurements = new Map<HTMLElement, number | null>();
    const topOf = (element: HTMLElement): number | null => {
      if (!measurements.has(element)) measurements.set(element, visibleTop(element, win));
      return measurements.get(element)!;
    };
    // Resolution belongs in the publishing measurement pass: frame consumers must never measure
    // the document to fill its gaps when a live anchor is folded behind a visible summary.
    const anchorTop = (element: HTMLElement): { readonly top: number; readonly resolvedByAncestor: boolean } | null => {
      const top = topOf(element);
      if (top !== null) return { top, resolvedByAncestor: false };
      for (let ancestor: HTMLElement | null = visibleAncestor(element); ancestor !== null; ancestor = ancestor.parentElement) {
        if (ancestor === element) continue;
        const ancestorTop = topOf(ancestor);
        if (ancestorTop !== null) return { top: ancestorTop, resolvedByAncestor: true };
      }
      return null;
    };

    const entries = contentsEntries(editor);
    const headingByKey = new Map<string, HTMLElement>();
    for (const heading of editor.querySelectorAll<HTMLElement>("h1[data-z], h2[data-z], h3[data-z]")) {
      if (topOf(heading) !== null) headingByKey.set(heading.dataset["z"]!, heading);
    }
    const headingTargets = entries.flatMap((entry): Target[] => {
      const element = headingByKey.get(entry.key);
      if (element === undefined) return [];
      return [{ element, label: entry.title, section: entry.title, kind: "heading", top: topOf(element)! }];
    });
    const paintedTargets: Target[] = [...headingTargets];

    const ink = new Map<string, { element: HTMLElement; files: string[]; acts: ChangeAct[] }>();
    for (const act of currentChanges.acts) {
      if (ledger.readFiles.has(act.file)) continue;
      for (const block of act.blocks) {
        const element = doc.getElementById(block.handle);
        if (!(element instanceof HTMLElement) || !editor.contains(element) || topOf(element) === null) continue;
        const existing = ink.get(block.key) ?? { element, files: [], acts: [] };
        existing.files.push(act.file);
        existing.acts.push(act);
        ink.set(block.key, existing);
      }
    }
    for (const item of ink.values()) readTracker.watch(item.element, item.files);

    const threadTargets: Target[] = [];
    const frameThreads = new Map<string, { readonly handle: string; readonly top: number; readonly resolvedByAncestor: boolean }>();
    const threadHandles = new Set<string>();
    for (const element of editor.querySelectorAll<HTMLElement>("[data-thread-count]")) {
      const handle = handleFromClassList(element.classList);
      if (handle !== null) {
        const resolved = anchorTop(element);
        const previous = frameThreads.get(handle);
        if (resolved !== null && (previous === undefined || (previous.resolvedByAncestor && !resolved.resolvedByAncestor))) {
          frameThreads.set(handle, { handle, ...resolved });
        }
      }
      const top = topOf(element);
      if (handle === null || threadHandles.has(handle) || top === null) continue;
      threadHandles.add(handle);
      const passage = element.textContent?.replace(/\s+/g, " ").trim().slice(0, 60) || handle;
      const yours = element.dataset["threadTurn"] === "yours";
      threadTargets.push({
        element,
        label: `Conversation on “${passage}”${yours ? " — waiting on you" : ""}`,
        section: nearestSection(top, headingTargets),
        kind: "thread",
        top,
      });
    }
    paintedTargets.push(...threadTargets);
    (opts.publishMargin ?? positionMarginAnchors)({
      threads: [...frameThreads.values()],
      blocks: [...editor.querySelectorAll<HTMLElement>("[data-z][id]")].flatMap((element) => {
        const top = topOf(element);
        return top === null ? [] : [{ handle: element.id, top }];
      }),
    });

    if (headingTargets.length < 4) {
      host.hidden = true;
      doc.documentElement.classList.remove("has-minimap");
      return;
    }
    host.hidden = false;
    doc.documentElement.classList.add("has-minimap");

    const height = documentHeight(doc, win);
    const railHeight = rail.clientHeight || rail.getBoundingClientRect().height;
    const scale = (top: number): number => Math.max(0, Math.min(railHeight, top / height * railHeight));
    const sectionTargets = new Map<string, Target[]>();
    const register = (target: Target): void => {
      const group = sectionTargets.get(target.section) ?? [];
      group.push(target);
      sectionTargets.set(target.section, group);
    };

    for (const target of headingTargets) {
      const entry = entries.find(({ key }) => key === target.element.dataset["z"])!;
      const button = buttonFor("minimap-mark minimap-heading", scale(target.top), `Go to ${target.label}`, [target]);
      button.dataset["level"] = String(entry.level);
      headingLayer.append(button);
    }

    for (const target of threadTargets) register(target);
    for (const cluster of clusterDots(threadTargets.map((target) => ({ ...target, top: scale(target.top) })))) {
      const yours = cluster.items.some(({ element }) => element.dataset["threadTurn"] === "yours");
      const spread = cluster.items.length === 3;
      const button = buttonFor(
        `minimap-mark minimap-thread${cluster.items.length > 1 ? " is-cluster" : ""}${spread ? " is-spread" : ""}${yours ? " is-yours" : ""}`,
        cluster.top,
        cluster.items.length > 1 ? `${cluster.items.length} conversations` : cluster.items[0]!.label,
        cluster.items,
      );
      if (spread) for (const item of cluster.items) {
        const dot = make(doc, "span", `minimap-thread-dot${item.element.dataset["threadTurn"] === "yours" ? " is-yours" : ""}`);
        button.append(dot);
      }
      threadLayer.append(button);
    }

    for (const item of ink.values()) {
      const top = topOf(item.element)!;
      const act = item.acts[0]!;
      const extra = item.acts.length > 1 ? ` +${item.acts.length - 1}` : "";
      const label = `New ink · ${act.seat}${extra} · ${formatClaimedTime(act.claimedTime, now(), "proportional").text}`;
      const target: Target = {
        element: item.element,
        label,
        section: nearestSection(top, headingTargets),
        kind: "ink",
        top,
        files: item.files,
      };
      paintedTargets.push(target);
      register(target);
      const button = buttonFor("minimap-mark minimap-tick", scale(top), label, [target]);
      button.style.setProperty("--minimap-tick-depth", String(Math.min(4, item.acts.length)));
      inkLayer.append(button);
    }

    for (const [button, targets] of marks) {
      if (!button.matches(".minimap-heading, .minimap-thread.is-cluster")) continue;
      const sections = new Set(targets.map(({ section }) => section));
      const sectionMarks = [...sections].flatMap((section) => sectionTargets.get(section) ?? []);
      marks.set(button, sectionMarks.length === 0 ? targets : sectionMarks);
    }

    currentTargets = paintedTargets.sort((a, b) => a.top - b.top);

    updateScrollbar();
    if (panelState !== null) {
      showPanel(currentTargets, panelState.at);
      const scroller = panel.querySelector<HTMLElement>(".minimap-panel-scroll");
      if (scroller !== null) {
        scroller.scrollTop = panelState.scrollTop;
        scroller.dispatchEvent(new Event("scroll"));
      }
      if (panelState.focus >= 0) {
        [...panel.querySelectorAll<HTMLElement>("button")][panelState.focus]?.focus({ preventScroll: true });
      }
    }
  };

  const schedule = (): void => {
    if (frame !== 0) return;
    frame = win.requestAnimationFrame(() => { frame = 0; paint(); });
  };
  const scheduleScroll = (): void => {
    host.classList.add("is-scrolling");
    if (settleTimer !== 0) win.clearTimeout(settleTimer);
    settleTimer = win.setTimeout(() => {
      settleTimer = 0;
      host.classList.remove("is-scrolling");
    }, 160);
    if (scrollFrame !== 0) return;
    scrollFrame = win.requestAnimationFrame(() => { scrollFrame = 0; updateScrollbar(); });
  };
  const scrollBy = (amount: number): void => win.scrollTo({ top: Math.max(0, win.scrollY + amount) });
  const onKey = (event: KeyboardEvent): void => {
    const amount = event.key === "ArrowDown" ? 40
      : event.key === "ArrowUp" ? -40
        : event.key === "PageDown" ? win.innerHeight
          : event.key === "PageUp" ? -win.innerHeight : null;
    if ((event.key === "Enter" || event.key === "ArrowRight") && event.target === host) {
      if (currentTargets.length > 0) {
        showPanel(currentTargets, rail.clientHeight * win.scrollY / documentHeight(doc, win), true);
        event.preventDefault();
      }
      return;
    }
    if (amount !== null) scrollBy(amount);
    else if (event.key === "Home") win.scrollTo({ top: 0 });
    else if (event.key === "End") win.scrollTo({ top: Math.max(0, documentHeight(doc, win) - win.innerHeight) });
    else return;
    event.preventDefault();
    scheduleScroll();
  };
  let dragging = false;
  let dragY = 0;
  let dragScroll = 0;
  const onPointerDown = (event: PointerEvent): void => {
    const rect = band.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) return;
    dragging = true;
    dragY = event.clientY;
    dragScroll = win.scrollY;
    event.preventDefault();
  };
  const onPointerMove = (event: PointerEvent): void => {
    if (!dragging) return;
    const railHeight = rail.clientHeight || rail.getBoundingClientRect().height;
    const max = Math.max(0, documentHeight(doc, win) - win.innerHeight);
    const travel = Math.max(1, railHeight - band.getBoundingClientRect().height);
    win.scrollTo({ top: dragScroll + (event.clientY - dragY) / travel * max });
  };
  const onPointerUp = (): void => {
    dragging = false;
  };
  const showFromEvent = (event: Event): void => {
    const button = (event.target as Element | null)?.closest<HTMLElement>("[data-minimap-mark]");
    if (!button || !host.contains(button)) return;
    const targets = marks.get(button);
    if (targets !== undefined) showPanel(targets, Number.parseFloat(button.style.top));
  };
  const onPointerLeave = (): void => { if (!panel.hidden) panelDismissal.dismiss(); };
  const onFocusOut = (): void => {
    win.setTimeout(() => {
      if (!panel.hidden && !host.contains(doc.activeElement) && !host.matches(":hover")) panelDismissal.dismiss();
    });
  };

  host.addEventListener("keydown", onKey);
  rail.addEventListener("pointerdown", onPointerDown);
  host.addEventListener("pointerover", showFromEvent);
  host.addEventListener("pointerleave", onPointerLeave);
  host.addEventListener("focusin", showFromEvent);
  host.addEventListener("focusout", onFocusOut);
  win.addEventListener("pointermove", onPointerMove);
  win.addEventListener("pointerup", onPointerUp);
  win.addEventListener("scroll", scheduleScroll, { passive: true });
  win.addEventListener("resize", schedule);
  const mutation = new MutationObserver(schedule);
  mutation.observe(editor, { childList: true, subtree: true, attributes: true });
  const resize = "ResizeObserver" in win ? new ResizeObserver(schedule) : null;
  resize?.observe(editor);
  const margin = doc.getElementById("margin");
  if (margin instanceof HTMLElement) resize?.observe(margin);
  paint();

  return {
    readFiles: ledger.readFiles,
    watchPassage: readTracker.watch,
    changes: () => currentChanges,
    refresh: paint,
    destroy() {
      if (frame !== 0) win.cancelAnimationFrame(frame);
      if (scrollFrame !== 0) win.cancelAnimationFrame(scrollFrame);
      if (settleTimer !== 0) win.clearTimeout(settleTimer);
      mutation.disconnect();
      resize?.disconnect();
      win.removeEventListener("pointermove", onPointerMove);
      win.removeEventListener("pointerup", onPointerUp);
      win.removeEventListener("scroll", scheduleScroll);
      win.removeEventListener("resize", schedule);
      host.removeEventListener("keydown", onKey);
      rail.removeEventListener("pointerdown", onPointerDown);
      host.removeEventListener("pointerover", showFromEvent);
      host.removeEventListener("pointerleave", onPointerLeave);
      host.removeEventListener("focusin", showFromEvent);
      host.removeEventListener("focusout", onFocusOut);
      doc.documentElement.classList.remove("has-minimap");
      doc.body.classList.remove("is-minimap-hover");
      panelDismissal.destroy();
      host.replaceChildren();
      host.hidden = true;
    },
  };
};
