import { attributesAt, readingOf, serializePositionId, type Doc, type PositionId } from "@zettel/model";
import type { Editor } from "@zettel/editor";
import { idKey } from "./attribution.ts";
import { LAYOUT_CHANGE_EVENT } from "./layout-refresh.ts";

const HEADING_TYPES = new Set(["heading", "heading-2", "heading-3"]);
const PREAMBLE = "@preamble";

export interface FoldBlock {
  readonly id: PositionId;
  readonly key: string;
  readonly handle: string;
  readonly type: string;
  readonly title: string;
  readonly important: boolean;
  readonly descendants: ReadonlySet<string>;
}

export interface FoldSection {
  readonly id: string;
  readonly title: string;
  readonly anchor: FoldBlock;
  readonly hidden: readonly FoldBlock[];
}

export interface FoldPlan {
  readonly hidden: ReadonlySet<string>;
  readonly sections: readonly FoldSection[];
  readonly sectionByBlock: ReadonlyMap<string, string>;
}

const emptyPlan = (): FoldPlan => ({ hidden: new Set(), sections: [], sectionByBlock: new Map() });

/** The fold's whole policy, kept pure so the question-as-lede and no-heading arms stay cheap to gate. */
export const planDocumentFold = (
  blocks: readonly FoldBlock[],
  expanded: ReadonlySet<string> = new Set(),
): FoldPlan => {
  const groups: { id: string; title: string; blocks: FoldBlock[] }[] = [];
  let current = { id: PREAMBLE, title: "Beginning", blocks: [] as FoldBlock[] };
  groups.push(current);
  for (const block of blocks) {
    if (HEADING_TYPES.has(block.type)) {
      current = { id: block.key, title: block.title || "Untitled section", blocks: [block] };
      groups.push(current);
    } else {
      current.blocks.push(block);
    }
  }

  const hidden = new Set<string>();
  const sections: FoldSection[] = [];
  const sectionByBlock = new Map<string, string>();
  for (const group of groups) {
    if (group.blocks.length === 0) continue;
    const lede = group.blocks.find((block) => !HEADING_TYPES.has(block.type));
    const folded: FoldBlock[] = [];
    for (const block of group.blocks) {
      for (const key of block.descendants) sectionByBlock.set(key, group.id);
      const keep = expanded.has(group.id)
        || HEADING_TYPES.has(block.type)
        || block === lede
        || block.important;
      if (keep) continue;
      hidden.add(block.key);
      folded.push(block);
    }
    if (folded.length > 0) {
      const anchor = lede ?? group.blocks[0]!;
      sections.push({ id: group.id, title: group.title, anchor, hidden: folded });
    }
  }
  return { hidden, sections, sectionByBlock };
};

const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean =>
  a.size === b.size && [...a].every((value) => b.has(value));

const storageKey = (record: string): string => `newsprint:document-fold:${record}`;

const storedCondensed = (storage: Pick<Storage, "getItem"> | null, record: string): boolean => {
  try { return storage?.getItem(storageKey(record)) === "condensed"; }
  catch { return false; }
};

const remember = (
  storage: Pick<Storage, "setItem"> | null,
  record: string,
  condensed: boolean,
): void => {
  try { storage?.setItem(storageKey(record), condensed ? "condensed" : "expanded"); }
  catch { /* A barred store costs continuity, never the fold. */ }
};

const safeStorage = (win: Window): Storage | null => {
  try { return win.localStorage; }
  catch { return null; }
};

/**
 * Read the live record once, off the keypress task, and reduce it to top-level fold units.
 * Nested list items ride with their root container, so a question or changed option keeps the
 * whole card/list visible rather than tearing a structural block apart.
 */
export const documentFoldBlocks = (
  doc: Doc,
  lit: ReadonlySet<string>,
  include: (blockType: string) => boolean = () => true,
): readonly FoldBlock[] => {
  const reading = readingOf(doc);
  const infos: { id: PositionId; key: string; type: string; parent: PositionId | "root"; title: string }[] = [];
  for (const run of doc.store.runs()) {
    if (run.kind !== "marker" || run.deleted === true) continue;
    const info = reading.blockInfo(run.id);
    if (info === null) continue;
    infos.push({
      id: run.id,
      key: idKey(run.id),
      type: info.type,
      parent: info.parent,
      title: info.parent === "root"
        ? reading.blockSpan(run.id)?.text.replace(/\s+/g, " ").trim() ?? ""
        : "",
    });
  }
  const byKey = new Map(infos.map((info) => [info.key, info]));
  const rootMemo = new Map<string, string | null>();
  const rootOf = (info: (typeof infos)[number], seen = new Set<string>()): string | null => {
    const cached = rootMemo.get(info.key);
    if (cached !== undefined) return cached;
    if (seen.has(info.key)) return null;
    if (info.parent === "root") { rootMemo.set(info.key, info.key); return info.key; }
    seen.add(info.key);
    const parent = byKey.get(idKey(info.parent));
    const root = parent === undefined ? null : rootOf(parent, seen);
    rootMemo.set(info.key, root);
    return root;
  };

  const descendants = new Map<string, Set<string>>();
  const important = new Set<string>();
  for (const info of infos) {
    const root = rootOf(info);
    if (root === null) continue;
    const keys = descendants.get(root) ?? new Set<string>();
    keys.add(info.key);
    descendants.set(root, keys);
    const attrs = attributesAt(doc, doc.store.offsetOf(info.id) ?? -1);
    if (lit.has(info.key) || attrs["kind"] === "question" || attrs["kind"] === "ruling") important.add(root);
  }

  return infos
    .filter((info) => info.parent === "root" && include(info.type))
    .map((info) => ({
      id: info.id,
      key: info.key,
      handle: serializePositionId(info.id),
      type: info.type,
      title: info.title,
      important: important.has(info.key),
      descendants: descendants.get(info.key) ?? new Set([info.key]),
    }));
};

export interface DocumentFold {
  /** Predicate composed into the editor's existing safe top-level view filter. */
  showBlock(blockType: string, markerId?: PositionId): boolean;
  /** Queue a frame-coalesced re-read after an editor repaint. */
  refresh(): void;
  toggle(): void;
  /** Expand the section containing a block before navigation tries to find its DOM. */
  reveal(blockKey: string): boolean;
}

export const createDocumentFold = (opts: {
  readonly editorHost: HTMLElement;
  readonly linesHost: HTMLElement;
  readonly toggle: HTMLButtonElement;
  readonly record: string;
  editor(): Editor | null;
  lit(): ReadonlySet<string>;
  include?(blockType: string): boolean;
}): DocumentFold => {
  const win = opts.editorHost.ownerDocument.defaultView ?? window;
  const storage = safeStorage(win);
  let isCondensed = storedCondensed(storage, opts.record);
  let hidden: ReadonlySet<string> = new Set();
  let expanded = new Set<string>();
  let plan: FoldPlan = emptyPlan();
  let pending: number | null = null;

  const paintToggle = (): void => {
    opts.toggle.textContent = isCondensed ? "Expand · Find: visible only" : "Condense";
    opts.toggle.setAttribute("aria-pressed", String(isCondensed));
    opts.toggle.setAttribute("aria-label", isCondensed
      ? "Expand document; browser find searches visible blocks only"
      : "Condense document");
    opts.toggle.title = isCondensed
      ? "Expand document — browser find currently searches visible blocks only — Cmd/Ctrl+Shift+F"
      : "Condense document to headings, ledes, decisions, and unread changes — Cmd/Ctrl+Shift+F";
  };

  const paintLines = (): void => {
    opts.linesHost.replaceChildren();
    opts.linesHost.hidden = !isCondensed || plan.sections.length === 0;
    if (opts.linesHost.hidden) return;
    const style = opts.editorHost.ownerDocument.createElement("style");
    style.textContent = plan.sections.map((section) =>
      `#editor > #${CSS.escape(section.anchor.handle)}{margin-bottom:2.4rem}`).join("\n");
    opts.linesHost.append(style);

    const measure = opts.linesHost.parentElement;
    if (measure === null) return;
    const measureRect = measure.getBoundingClientRect();
    const editorRect = opts.editorHost.getBoundingClientRect();
    for (const section of plan.sections) {
      const anchor = opts.editorHost.ownerDocument.getElementById(section.anchor.handle);
      if (anchor === null || !opts.editorHost.contains(anchor)) continue;
      const button = opts.editorHost.ownerDocument.createElement("button");
      const count = section.hidden.length;
      button.type = "button";
      button.className = "document-fold-line";
      button.textContent = `${count} ${count === 1 ? "block" : "blocks"} condensed`;
      button.setAttribute("aria-label", `Expand ${section.title}: ${count} hidden ${count === 1 ? "block" : "blocks"}`);
      button.style.top = `${anchor.getBoundingClientRect().bottom - measureRect.top + measure.scrollTop + 4}px`;
      button.style.left = `${editorRect.left - measureRect.left + measure.scrollLeft}px`;
      button.style.width = `${editorRect.width}px`;
      button.addEventListener("click", () => {
        expanded.add(section.id);
        updateNow();
      });
      opts.linesHost.append(button);
    }
  };

  const updateNow = (): void => {
    pending = null;
    const editor = opts.editor();
    if (editor === null) { paintToggle(); return; }
    plan = isCondensed
      ? planDocumentFold(documentFoldBlocks(editor.doc, opts.lit(), opts.include), expanded)
      : emptyPlan();
    const changed = !sameSet(hidden, plan.hidden);
    hidden = plan.hidden;
    paintToggle();
    if (changed) editor.refresh();
    paintLines();
  };

  const schedule = (): void => {
    if (pending !== null) return;
    pending = win.requestAnimationFrame(() => updateNow());
  };

  const toggle = (): void => {
    isCondensed = !isCondensed;
    expanded = new Set();
    remember(storage, opts.record, isCondensed);
    updateNow();
  };
  const onToggle = (): void => toggle();
  const onLayout = (): void => schedule();
  opts.toggle.addEventListener("click", onToggle);
  win.addEventListener("resize", onLayout);
  opts.editorHost.ownerDocument.addEventListener(LAYOUT_CHANGE_EVENT, onLayout);
  paintToggle();
  schedule();

  return {
    showBlock: (_blockType, markerId) => markerId === undefined || !hidden.has(idKey(markerId)),
    refresh: schedule,
    toggle,
    reveal: (blockKey) => {
      if (!isCondensed) return false;
      const section = plan.sectionByBlock.get(blockKey);
      if (section === undefined || expanded.has(section)) return false;
      expanded.add(section);
      updateNow();
      return true;
    },
  };
};
