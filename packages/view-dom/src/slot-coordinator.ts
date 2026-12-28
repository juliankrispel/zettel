import {
  docAtPath,
  islandReadingOf,
  marker,
  offsetOf,
  positionCount,
  spliceAt,
  type Allocator,
  type Doc,
  type Op,
  type Path,
  type Schema,
  type SkipSink,
  type Transaction,
} from "@zettel/model";
import { project, type ProjTree } from "@zettel/projection";
import type { AnchorSel, CommitOrigin, Sel, TxnLoop } from "@zettel/editor-core";
import { restoreCaretIfDisturbed } from "./dom-selection.js";
import { islandRegions } from "./render.js";

/** Caret restoration target owned by one binding (or held across a cross-host edit). */
export interface SelWriter {
  readonly host: HTMLElement;
  readonly getDoc: () => Doc;
  readonly writeSelection: (sel: Sel) => void;
  readonly restoreAnchors?: (snap: AnchorSel) => void;
}

/** Minimal surface a nested host binding exposes to the slot coordinator. */
export interface CoordinatedBinding {
  readonly host: HTMLElement;
  update(): void;
  seed(op: Op): void;
  focusSelection(sel: Sel): void;
  dispatch(op: Op | readonly Op[], opts?: { select?: Sel; caretIn?: SelWriter; caretFrom?: SelWriter }): void;
  selectionOffsets(): { from: number; to: number; backward?: boolean } | null;
  snapshotCaretAsAnchor(): AnchorSel | null;
  restoreCaretFromAnchor(snap: AnchorSel, doc: Doc): Sel;
  touched(): number;
  removed(): number;
  destroy(): void;
}

export interface SlotBindingSpec {
  readonly getDoc: () => Doc;
  readonly project: (d: Doc) => ProjTree;
  readonly pathPrefix: Path;
  readonly commit: (txn: Transaction, origin: CommitOrigin) => void;
  readonly applyHistory: (kind: "undo" | "redo") => boolean;
  readonly onCommitted: () => void;
}

export interface HeldCaret {
  readonly prefix: Path;
  readonly snap: AnchorSel;
  readonly focused: boolean;
}

export interface SlotCoordinator<B extends CoordinatedBinding> {
  readonly cellHostEls: Set<HTMLElement>;
  ensureCells(): void;
  refreshCellLayer(): void;
  activeBinding(): { binding: B; prefix: Path };
  bindingAt(prefix: Path): B | undefined;
  holdCaret(orRoot?: boolean): HeldCaret | null;
  restoreHeldCaret(held: HeldCaret | null): void;
  dispatchKeepingCaret(target: B, op: Op | readonly Op[], opts?: { select?: Sel }): void;
  updateAllCells(): void;
  debugCell(key: string): { touched(): number; removed(): number; host: HTMLElement } | undefined;
  destroy(): void;
}

export const pathKey = (prefix: Path): string =>
  prefix.map((s) => `${s.islandId.peer}:${s.islandId.counter}|${s.slotId}`).join("/");

export const createSlotCoordinator = <B extends CoordinatedBinding>(deps: {
  readonly rootEl: HTMLElement;
  readonly loop: TxnLoop;
  readonly alloc: Allocator;
  readonly schema: Schema;
  readonly onSkip?: SkipSink | undefined;
  readonly getRootBinding: () => B;
  readonly makeBinding: (host: HTMLElement, spec: SlotBindingSpec) => B;
  readonly applyTxn: (txn: Transaction, origin: CommitOrigin) => void;
  readonly applyHistoryShared: (kind: "undo" | "redo") => boolean;
}): SlotCoordinator<B> => {
  const { rootEl, loop, alloc, schema, onSkip, getRootBinding, makeBinding, applyTxn, applyHistoryShared } = deps;

  type CellEntry = { binding: B; prefix: Path; cleanup?: () => void };
  const cellBindings = new Map<string, CellEntry>();
  const cellHostEls = new Set<HTMLElement>();

  // Firefox keeps arrows inside a focused nested contenteditable host; move cleanly out of slots
  // when a plain arrow or document-edge shortcut leaves the caret unmoved inside a slot host.
  const editingHost = (n: Node | null | undefined): HTMLElement | null => {
    const host = (n instanceof Element ? n : n?.parentElement)?.closest<HTMLElement>("[contenteditable]") ?? null;
    return host?.getAttribute("contenteditable") === "true" && rootEl.contains(host) ? host : null;
  };
  const caretLine = (s: Selection, host: HTMLElement): number | null => {
    const range = s.rangeCount === 0 ? null : s.getRangeAt(0);
    const box = typeof range?.getBoundingClientRect === "function" ? range.getBoundingClientRect() : null;
    return box === null || box.height === 0 ? null : box.top - host.getBoundingClientRect().top;
  };
  const onSlotArrow = (e: KeyboardEvent): void => {
    const vertical = e.key === "ArrowDown" || e.key === "ArrowUp";
    const forward = e.key === "ArrowDown" || e.key === "ArrowRight" || e.key === "End";
    const toEdge = (vertical && e.metaKey && !e.ctrlKey) || ((e.key === "Home" || e.key === "End") && e.ctrlKey && !e.metaKey);
    const plain = !e.metaKey && !e.ctrlKey && (vertical || e.key === "ArrowLeft" || e.key === "ArrowRight");
    if (!(toEdge || plain) || e.shiftKey || e.altKey || e.isComposing) return;
    const s = document.getSelection();
    const host = editingHost(s?.focusNode);
    if (s === null || host === null || host === rootEl || !s.isCollapsed) return;
    const [node, offset, line] = [s.focusNode, s.focusOffset, caretLine(s, host)];
    setTimeout(() => {
      if (e.defaultPrevented || !s.isCollapsed || !host.isConnected) return;
      if (toEdge) {
        const at = forward ? positionCount(loop.getDoc()) : 1;
        if (host.contains(s.focusNode)) getRootBinding().focusSelection({ lo: at, hi: at });
        return;
      }
      const unmoved = s.focusNode === node && s.focusOffset === offset;
      const alongLine = vertical && host.contains(s.focusNode) && line !== null && caretLine(s, host) === line;
      if (!unmoved && !alongLine) return;
      const walker = document.createTreeWalker(rootEl, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
      const places: Node[] = [];
      while (walker.nextNode()) {
        const n = walker.currentNode;
        if (n instanceof Text || (n.nodeName === "BR" && n.parentElement?.textContent === "")) places.push(n);
      }
      const outside = places.filter((t) => !host.contains(t) && editingHost(t) !== null && (t.parentElement?.checkVisibility?.() ?? true));
      const next = forward
        ? outside.find((t) => host.compareDocumentPosition(t) & Node.DOCUMENT_POSITION_FOLLOWING)
        : outside.filter((t) => host.compareDocumentPosition(t) & Node.DOCUMENT_POSITION_PRECEDING).at(-1);
      if (next === undefined) return;
      editingHost(next)!.focus({ preventScroll: true });
      if (next instanceof Text) s.collapse(next, forward ? 0 : next.length);
      else s.collapse(next.parentNode, 0);
    }, 0);
  };
  rootEl.addEventListener("keydown", onSlotArrow);

  // Double-click past a line's end selects only the line break (or hidden body) in Chromium/WebKit;
  // collapse such an empty-text cross-node selection back to its start.
  const onDoubleClickUp = (e: MouseEvent): void => {
    const s = document.getSelection();
    const range = e.detail !== 2 || s === null || s.rangeCount === 0 ? null : s.getRangeAt(0);
    if (range === null || range.startContainer === range.endContainer) return;
    for (const island of rootEl.querySelectorAll("[data-z-island]")) {
      if (range.intersectsNode(island) && !island.contains(range.startContainer) && !island.contains(range.endContainer)) return;
    }
    const texts = document.createTreeWalker(range.commonAncestorContainer, NodeFilter.SHOW_TEXT);
    for (let t = texts.nextNode() as Text | null; t !== null; t = texts.nextNode() as Text | null) {
      const own = t.data.slice(t === range.startContainer ? range.startOffset : 0, t === range.endContainer ? range.endOffset : t.length);
      if (range.intersectsNode(t) && own !== "" && (t.parentElement?.checkVisibility?.() ?? true)) return;
    }
    s!.collapseToStart();
  };
  rootEl.addEventListener("mouseup", onDoubleClickUp);

  const makeHostBinding = (host: HTMLElement, prefix: Path): CellEntry => {
    let drawn: { doc: Doc; tree: ProjTree } | undefined;
    const binding = makeBinding(host, {
      getDoc: () => docAtPath(loop.getDoc(), prefix),
      project: (d) => drawn?.doc === d ? drawn.tree : (drawn = { doc: d, tree: project(d, undefined, { schema }) }).tree,
      pathPrefix: prefix,
      commit: (txn, origin) => {
        const prefixed: Transaction = {
          meta: txn.meta,
          ops: txn.ops.map((op): Op => ({ ...op, path: [...prefix, ...(op.path ?? [])] })),
        };
        applyTxn(prefixed, origin);
      },
      applyHistory: applyHistoryShared,
      onCommitted: () => {
        getRootBinding().update();
        refreshCellLayer();
      },
    });
    const ensureEditableSlot = (event: Event): void => {
      const current = docAtPath(loop.getDoc(), prefix);
      if (positionCount(current) !== 0) return;
      if (event.type === "pointerdown") {
        const pointer = event as MouseEvent;
        if (typeof pointer.button === "number" && pointer.button !== 0) return;
        event.preventDefault();
      }
      const selection = { lo: 1, hi: 1 };
      binding.seed(spliceAt(current, 0, 0, [marker(alloc.alloc(1)[0]!, schema.textBlock)]));
      const liveBinding = cellBindings.get(pathKey(prefix))?.binding ?? binding;
      liveBinding.focusSelection(selection);
    };
    host.addEventListener("pointerdown", ensureEditableSlot);
    host.addEventListener("focusin", ensureEditableSlot);
    return {
      binding,
      prefix,
      cleanup: () => {
        host.removeEventListener("pointerdown", ensureEditableSlot);
        host.removeEventListener("focusin", ensureEditableSlot);
      },
    };
  };

  const enumerateHostBindings = (): { key: string; host: HTMLElement; prefix: Path }[] => {
    const out: { key: string; host: HTMLElement; prefix: Path }[] = [];
    for (const run of islandReadingOf(loop.getDoc()).topLevelIslands()) {
      const islandEl = rootEl.querySelector<HTMLElement>(`[data-z-island="${run.id.peer}:${run.id.counter}"]`);
      if (islandEl === null) continue;
      for (const { slotId, host } of islandRegions(islandEl)) {
        if (!islandEl.contains(host)) continue;
        const prefix: Path = [{ islandId: run.id, slotId }];
        out.push({ key: pathKey(prefix), host, prefix });
      }
    }
    return out;
  };

  const ensureCells = (): void => {
    const wanted = new Set<string>();
    for (const { key, host, prefix } of enumerateHostBindings()) {
      wanted.add(key);
      const existing = cellBindings.get(key);
      if (existing !== undefined && existing.binding.host !== host) {
        cellHostEls.delete(existing.binding.host);
        existing.cleanup?.();
        existing.binding.destroy();
        cellBindings.delete(key);
      }
      if (!cellBindings.has(key)) {
        cellBindings.set(key, makeHostBinding(host, prefix));
        cellHostEls.add(host);
      }
    }
    for (const [key, entry] of [...cellBindings]) {
      if (!wanted.has(key) || !rootEl.contains(entry.binding.host)) {
        cellHostEls.delete(entry.binding.host);
        entry.cleanup?.();
        entry.binding.destroy();
        cellBindings.delete(key);
      }
    }
  };

  const refreshCellLayer = (): void => {
    ensureCells();
    for (const entry of cellBindings.values()) entry.binding.update();
  };

  const activeBinding = (): { binding: B; prefix: Path } => {
    const selection = rootEl.ownerDocument.defaultView?.getSelection() ?? null;
    const node = selection?.anchorNode ?? rootEl.ownerDocument.activeElement;
    if (node !== null) {
      for (const entry of cellBindings.values()) {
        if (entry.binding.host === node || entry.binding.host.contains(node)) {
          return { binding: entry.binding, prefix: entry.prefix };
        }
      }
    }
    return { binding: getRootBinding(), prefix: [] };
  };

  const bindingAt = (prefix: Path): B | undefined =>
    prefix.length === 0 ? getRootBinding() : cellBindings.get(pathKey(prefix))?.binding;

  const holdCaret = (orRoot = false): HeldCaret | null => {
    const { binding, prefix } = activeBinding();
    const snap = prefix.length === 0 && !orRoot ? null : binding.snapshotCaretAsAnchor();
    return snap === null ? null : { prefix, snap, focused: binding.host.contains(rootEl.ownerDocument.activeElement) };
  };

  const restoreHeldCaret = (held: HeldCaret | null): void => {
    if (held === null) return;
    const host = bindingAt(held.prefix);
    if (host !== undefined) restoreCaretIfDisturbed(host, held.snap, docAtPath(loop.getDoc(), held.prefix), held.focused, onSkip);
  };

  const heldCaretOwner = (held: HeldCaret): SelWriter => {
    const cell = () => bindingAt(held.prefix);
    const restore = (): void => {
      const live = cell();
      if (live !== undefined) {
        live.host.focus({ preventScroll: true });
        live.restoreCaretFromAnchor(held.snap, docAtPath(loop.getDoc(), held.prefix));
        return;
      }
      const doc = loop.getDoc();
      const at = offsetOf(doc, held.prefix[0]!.islandId);
      if (at === null) return;
      const after = Math.min(at + 1, positionCount(doc));
      getRootBinding().focusSelection({ lo: after, hi: after });
    };
    return {
      get host() { return cell()?.host ?? getRootBinding().host; },
      getDoc: () => docAtPath(loop.getDoc(), held.prefix),
      writeSelection: () => restore(),
      restoreAnchors: () => restore(),
    };
  };

  const dispatchKeepingCaret = (target: B, op: Op | readonly Op[], opts?: { select?: Sel }): void => {
    const held = holdCaret(true);
    if (held === null || bindingAt(held.prefix) === target) return target.dispatch(op, opts);
    const focused = rootEl.ownerDocument.activeElement;
    const owner = heldCaretOwner(held);
    if (opts?.select !== undefined) return target.dispatch(op, { select: opts.select, caretFrom: owner });
    target.dispatch(op, { caretIn: owner });
    const host = bindingAt(held.prefix);
    if (host === undefined) return owner.writeSelection({ lo: 0, hi: 0 });
    if (focused !== null && !focused.isConnected) host.host.focus({ preventScroll: true });
    restoreHeldCaret(held);
  };

  return {
    cellHostEls,
    ensureCells,
    refreshCellLayer,
    activeBinding,
    bindingAt,
    holdCaret,
    restoreHeldCaret,
    dispatchKeepingCaret,
    updateAllCells: () => { for (const entry of cellBindings.values()) entry.binding.update(); },
    debugCell: (key) => {
      const entry = cellBindings.get(key);
      return entry ? { touched: entry.binding.touched, removed: entry.binding.removed, host: entry.binding.host } : undefined;
    },
    destroy: () => {
      rootEl.removeEventListener("keydown", onSlotArrow);
      rootEl.removeEventListener("mouseup", onDoubleClickUp);
      for (const entry of cellBindings.values()) {
        entry.cleanup?.();
        entry.binding.destroy();
      }
      cellBindings.clear();
      cellHostEls.clear();
    },
  };
};
