import {
  type Doc,
  type PositionId,
  type SkipSink,
} from "@zettel/model";
import { anchorsOf, resolveAnchors, type AnchorSel, type Sel } from "@zettel/editor-core";
import { offsetToDomPoint, domPointToOffset } from "./selection.js";
import { targetRangeToModel, type StaticRangeLike } from "./range.js";
import { chooseRange } from "./valve.js";
import { kidsOf, viewOwned, type OffsetMap } from "./render.js";

/** Selection read/write/normalization primitives for one mounted editing host. */
export interface DomSelection {
  renders(doc: Doc, offset: number): boolean;
  blockKeyOf(node: Node): string | null;
  readSelectionRange(): StaticRangeLike | null;
  selectionBackward(): boolean;
  selContainer(): Node | null;
  selectedAtomicIsland(): HTMLElement | null;
  renderedIsland(id: PositionId): HTMLElement | null;
  isForeign(node: Node | null): boolean;
  isViewOwnedEvent(target: EventTarget | null): boolean;
  selOfRange(range: StaticRangeLike | null): Sel | null;
  resolveRange(): Sel | null;
  selectionOffsets(): { from: number; to: number; backward?: boolean } | null;
  currentCaret(): number;
  writeCaret(offset: number): { node: Node; offset: number };
  writeSelection(sel: Sel): void;
  snapshotCaretAsAnchor(): AnchorSel | null;
  restoreCaretFromAnchor(snap: AnchorSel, doc: Doc): Sel;
  onSelectionChange(): void;
}

export interface DomSelectionDeps {
  readonly rootEl: HTMLElement;
  readonly hostEl: HTMLElement;
  readonly cellHostEls: ReadonlySet<HTMLElement>;
  readonly getDoc: () => Doc;
  readonly getMap: () => OffsetMap;
  readonly onWritten?: (() => void) | undefined;
  readonly getPendingMarks: () => ReadonlySet<string> | null;
  readonly getPendingExpectedCaret: () => number;
  readonly clearPending: () => void;
  readonly keepArmedAt: (sel: Sel) => void;
}

export const createDomSelection = (deps: DomSelectionDeps): DomSelection => {
  const { rootEl, hostEl, cellHostEls, getDoc, getMap } = deps;

  const isForeign = (node: Node | null): boolean => {
    if (node === null) return false;
    let cur: Node | null = node;
    while (cur && cur !== rootEl) {
      if (cur.nodeType === Node.ELEMENT_NODE && cellHostEls.has(cur as HTMLElement)) {
        return cur !== hostEl;
      }
      cur = cur.parentNode;
    }
    return hostEl !== rootEl;
  };

  const isViewOwnedEvent = (target: EventTarget | null): boolean => {
    for (let n: Node | null = target instanceof Node ? target : null; n !== null; n = n.parentNode) {
      if (viewOwned.has(n)) return true;
    }
    return false;
  };

  const renders = (d: Doc, offset: number): boolean => {
    try { offsetToDomPoint(d, getMap(), offset); return true; }
    catch { return false; }
  };

  const blockKeyOf = (node: Node): string | null => {
    let cur: Node | null = node;
    while (cur && cur !== hostEl) {
      if (cur.nodeType === Node.ELEMENT_NODE && (cur as Element).hasAttribute("data-z")) {
        return (cur as Element).getAttribute("data-z");
      }
      cur = cur.parentNode;
    }
    return null;
  };

  const readSelectionRange = (): StaticRangeLike | null => {
    const s = window.getSelection();
    if (!s || s.rangeCount === 0) return null;
    const r = s.getRangeAt(0);
    return {
      startContainer: r.startContainer,
      startOffset: r.startOffset,
      endContainer: r.endContainer,
      endOffset: r.endOffset,
    };
  };

  const selectionBackward = (): boolean => {
    const s = window.getSelection();
    if (!s || s.rangeCount === 0 || s.isCollapsed) return false;
    const r = s.getRangeAt(0);
    return s.anchorNode !== r.startContainer || s.anchorOffset !== r.startOffset;
  };

  const selContainer = (): Node | null => {
    const s = window.getSelection();
    return s && s.rangeCount > 0 ? s.getRangeAt(0).commonAncestorContainer : null;
  };

  const selectedAtomicIsland = (): HTMLElement | null => {
    const selection = window.getSelection();
    if (selection === null || selection.rangeCount !== 1) return null;
    const range = selection.getRangeAt(0);
    if (
      range.collapsed ||
      range.startContainer !== range.endContainer ||
      range.endOffset !== range.startOffset + 1
    ) return null;
    const node = kidsOf(range.startContainer)[range.startOffset];
    return node instanceof HTMLElement && node.hasAttribute("data-z-island") ? node : null;
  };

  const renderedIsland = (id: PositionId): HTMLElement | null => {
    const key = `${id.peer}:${id.counter}`;
    return [...hostEl.querySelectorAll<HTMLElement>("[data-z-island]")]
      .find((candidate) => candidate.getAttribute("data-z-island") === key) ?? null;
  };

  const selOfRange = (range: StaticRangeLike | null): Sel | null => {
    if (range === null) return null;
    try {
      const { lo, hi } = targetRangeToModel(range, getDoc(), getMap());
      return selectionBackward() ? { lo, hi, backward: true } : { lo, hi };
    } catch {
      return null;
    }
  };

  const resolveRange = (): Sel | null => selOfRange(chooseRange([], readSelectionRange()).range);

  const selectionOffsets = (): { from: number; to: number; backward?: boolean } | null => {
    if (isForeign(selContainer())) return null;
    const r = resolveRange();
    if (r === null) return null;
    return r.backward === true ? { from: r.lo, to: r.hi, backward: true } : { from: r.lo, to: r.hi };
  };

  const currentCaret = (): number => {
    const r = resolveRange();
    return r !== null && r.hi === r.lo ? r.lo : -1;
  };

  // Collapsed caret write: uses createRange + addRange (a caret has no direction).
  const writeCaret = (offset: number): { node: Node; offset: number } => {
    const point = offsetToDomPoint(getDoc(), getMap(), offset);
    const sel = window.getSelection();
    if (sel) {
      const range = document.createRange();
      range.setStart(point.node, point.offset);
      range.collapse(true);
      sel.removeAllRanges();
      sel.addRange(range);
      deps.onWritten?.();
    }
    return point;
  };

  // Preserves selection direction via setBaseAndExtent — NEVER addRange (enforced by write-selection.gate.test.ts).
  const writeSelection = (sel: Sel): void => {
    if (sel.lo === sel.hi) {
      writeCaret(sel.lo);
      return;
    }
    const doc = getDoc();
    const map = getMap();
    const start = offsetToDomPoint(doc, map, sel.lo);
    const end = offsetToDomPoint(doc, map, sel.hi);
    const s = window.getSelection();
    if (!s) return;
    if (sel.backward === true) s.setBaseAndExtent(end.node, end.offset, start.node, start.offset);
    else s.setBaseAndExtent(start.node, start.offset, end.node, end.offset);
    deps.onWritten?.();
  };

  const snapshotCaretAsAnchor = (): AnchorSel | null => {
    const r = resolveRange();
    return r === null ? null : anchorsOf(getDoc(), r);
  };

  const restoreCaretFromAnchor = (snap: AnchorSel, doc: Doc): Sel => {
    const sel = resolveAnchors(doc, snap);
    writeSelection(sel);
    deps.keepArmedAt(sel);
    return sel;
  };

  let normalizingTaskBoundary = false;
  const onSelectionChange = (): void => {
    if (isForeign(selContainer())) {
      if (deps.getPendingMarks() !== null) deps.clearPending();
      return;
    }
    const s = window.getSelection();
    const anchor = s?.anchorNode;
    const map = getMap();
    if (
      !normalizingTaskBoundary &&
      s?.isCollapsed === true &&
      anchor instanceof HTMLElement &&
      s.anchorOffset === 0 &&
      anchor.firstChild !== null &&
      viewOwned.has(anchor.firstChild) &&
      map.blocks.has(anchor)
    ) {
      const offset = domPointToOffset(getDoc(), map, anchor, 0);
      normalizingTaskBoundary = true;
      try { writeCaret(offset); } finally { normalizingTaskBoundary = false; }
      return;
    }
    // WebKit puts ArrowUp/Down into an emptied summary inside its non-editable toggle button,
    // where no beforeinput fires; move such a caret to the editable point it resolves to.
    const atEl = anchor instanceof Element ? anchor : anchor?.parentElement ?? null;
    const control = atEl?.closest<HTMLElement>('[contenteditable="false"]') ?? null;
    if (
      !normalizingTaskBoundary &&
      s?.isCollapsed === true &&
      control !== null &&
      hostEl.contains(control) &&
      !isForeign(control) &&
      !control.closest("[data-z-island]")
    ) {
      const r = resolveRange();
      if (r !== null && r.lo === r.hi) {
        normalizingTaskBoundary = true;
        try { writeCaret(r.lo); } finally { normalizingTaskBoundary = false; }
        return;
      }
    }
    if (deps.getPendingMarks() === null) return;
    if (currentCaret() !== deps.getPendingExpectedCaret()) deps.clearPending();
  };

  return {
    renders,
    blockKeyOf,
    readSelectionRange,
    selectionBackward,
    selContainer,
    selectedAtomicIsland,
    renderedIsland,
    isForeign,
    isViewOwnedEvent,
    selOfRange,
    resolveRange,
    selectionOffsets,
    currentCaret,
    writeCaret,
    writeSelection,
    snapshotCaretAsAnchor,
    restoreCaretFromAnchor,
    onSelectionChange,
  };
};

/** Restores `snap` on `binding` only if reconciliation actually disturbed the live selection
 *  (including direction), avoiding spurious `selectionchange` echoes on decoration refreshes. */
export const restoreCaretIfDisturbed = (
  binding: {
    readonly host: HTMLElement;
    selectionOffsets(): { from: number; to: number; backward?: boolean } | null;
    restoreCaretFromAnchor(snap: AnchorSel, doc: Doc): Sel;
  },
  snap: AnchorSel,
  docAfter: Doc,
  focus: boolean,
  onSkip?: SkipSink,
): void => {
  try {
    const want = resolveAnchors(docAfter, snap);
    const live = binding.selectionOffsets();
    const intact = live !== null
      && live.from === want.lo && live.to === want.hi
      && (live.backward === true) === (snap.backward === true);
    if (intact) return;
    if (focus) binding.host.focus({ preventScroll: true });
    binding.restoreCaretFromAnchor(snap, docAfter);
  } catch (e) {
    onSkip?.({
      code: "hook-threw",
      detail: `restoreCaret: ${e instanceof Error ? e.message : String(e)}`,
    });
  }
};
