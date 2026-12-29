import {
  canonicalJson,
  ROOT,
  positionCount,
  positionIdAt,
  attributesAt,
  addMark,
  removeMark,
  tx,
  offsetOf,
  resolveAnchor,
  spliceAt,
  docAtPath,
  readingOf,
  setIslandAttr,
  type Doc,
  type PositionId,
  type Op,
  type Transaction,
  type Path,
  type Anchor,
  type Allocator,
  type SkipSink,
  type Reading,
  type BlockInfo,
  type Schema,
  type AttrTypes,
  type MarkDef,
} from "@zettel/model";
import { projector, type Decoration, type ProjTree } from "@zettel/projection";
import {
  anchorsOf,
  blockModelTextOf,
  buildEditorState,
  clampSel,
  createTxnLoop,
  createUndoSelectionStore,
  keptMarker,
  kindAt,
  lastCommitUnit,
  lastTargetUnit,
  planEdit,
  pointsOfSel,
  rangeFullyMarked,
  resolveAnchors,
  selOfEditSelection,
  type ActiveSelection,
  type AnchorSel,
  type CommitOrigin,
  type EditingSession,
  type Intent,
  type Sel,
  type TxnLoop,
} from "@zettel/editor-core";
import { redraw } from "./reconcile.js";
import { markNear, type Grouping, type GroupPass } from "./groups.js";
import { domPointToOffset } from "./selection.js";
import { defaultPaste } from "./default-paste.js";
import { slotPath, viewsByType, type OffsetMap } from "./render.js";
import type { Command, Edit, EditPoint, EditorState, Keymap, PasteHandler } from "./commands.js";
import type { View } from "./islands/island-view.js";
import { createCompositionGate, type CompositionGate } from "./composition.js";
import { createDomSelection, restoreCaretIfDisturbed, type Rect } from "./dom-selection.js";
import {
  blocksUnder,
  createCompositionInverter,
  createEscapeTracker,
  type DivergenceEntry,
} from "./composition-inverter.js";
import { createSlotCoordinator, pathKey, type CoordinatedBinding, type SelWriter } from "./slot-coordinator.js";
import type { DriverHost, InputDriver } from "./driver.js";
import { createContentEditableDriver } from "./drivers/contenteditable.js";

export type { CommitOrigin, Sel, ActiveSelection } from "@zettel/editor-core";
export type { Rect } from "./dom-selection.js";
export type { BlockInfo } from "@zettel/model";
export type { DivergenceEntry } from "./composition-inverter.js";

export const blockInfoForMarker = (reading: Reading, markerId: PositionId): BlockInfo | null =>
  reading.blockInfo(markerId);

/** What a test reads of a mount: its counters and debug hooks, reached through
 *  `@zettel/view-dom/testing`'s `probe(handle)`, never through the handle a host holds. */
export interface MountProbe {
  escapes(): number;
  composedMutations(): number;
  crossBlockDeclines(): number;
  staleMapDeclines(): number;
  bailed(): number;
  fallbacks(): number;
  flushedEnters(): number;
  multiRange(): number;
  states(): number;
  placeVisits(): number;
  touched(): number;
  removed(): number;
  debugResolveDomPoint(node: Node, offset: number): number;
  debugCell(key: string): { touched(): number; removed(): number; host: HTMLElement } | undefined;
  debugSnapshotCaretAsAnchor(): { lo: Anchor; hi: Anchor; backward?: boolean } | null;
  debugRestoreCaretFromAnchor(snap: { lo: Anchor; hi: Anchor; backward?: boolean }, doc: Doc): Sel;
  debugWriteSelection(sel: Sel): void;
  selectionHandlers(): number;
  compositionState: { composing(): boolean; drained(): number };
}

const probes = new WeakMap<MountHandle, MountProbe>();

/** Returns the test probe for `handle`. */
export const probeOf = (handle: MountHandle): MountProbe => {
  const found = probes.get(handle);
  if (found === undefined) throw new Error("probe: not a handle mount made");
  return found;
};

export interface MountHandle {
  getDoc(): Doc;
  divergence(): DivergenceEntry[];
  undo(): void;
  redo(): void;
  run(command: Command): boolean;
  select(selection: NonNullable<Edit["selection"]>): void;
  state(): EditorState | null;
  insertText(text: string): void;
  dispatch(op: Op | readonly Op[], opts?: { select?: Sel }): void;
  dispatchRoot(op: Op | readonly Op[], opts?: { select?: Sel }): void;
  onCommit(listener: (txn: Transaction, meta: { origin: CommitOrigin }) => void): () => void;
  applyExternal(txn: Transaction | readonly Transaction[]): void;
  observeIds(txn: Transaction | readonly Transaction[]): void;
  isComposing(): boolean;
  refresh(): void;
  selectionOffsets(): { from: number; to: number; backward?: boolean } | null;
  activeSelection(): ActiveSelection | null;
  rectAt(target: EditPoint | Anchor): Rect | null;
  selectionRect(): Rect | null;
  subscribe(listener: () => void): () => void;
  onSelectionChange(listener: () => void): () => void;
  checkSelection(): void;
  destroy(): void;
}

interface BindingCtx {
  getDoc(): Doc;
  project(doc: Doc): ProjTree;
  pathPrefix: Path;
  commit(txn: Transaction, origin: CommitOrigin): void;
  applyHistory(kind: "undo" | "redo"): boolean;
  onCommitted?(): void;
  groups?: Grouping & { drawn(): void };
}

interface MountBinding extends CoordinatedBinding {
  repairRemoved(removedKeys: readonly string[]): void;
  undo(): void;
  redo(): void;
  run(command: Command): boolean;
  select(s: NonNullable<Edit["selection"]>): boolean;
  state(): EditorState | null;
  insertText(text: string): void;
  divergence(): DivergenceEntry[];
  resolveDomPoint(node: Node, offset: number): number;
  writeSelection(sel: Sel): void;
  rectAt(target: EditPoint | Anchor): Rect | null;
  selectionRect(): Rect | null;
}

const own = <T>(table: Readonly<Record<string, T>>, name: string): T | undefined =>
  Object.hasOwn(table, name) ? table[name] : undefined;

const agrees = (mine: AttrTypes, theirs: AttrTypes, all: boolean): boolean =>
  Object.entries(mine).every(([name, type]) =>
    Object.hasOwn(theirs, name) ? canonicalJson(theirs[name]) === canonicalJson(type) : !all);

const declares = (schema: Schema, d: View["definition"]): boolean | undefined => {
  const { blocks, marks, islands, inlineObjects } = schema.data;
  if (d.kind === "mark") { const theirs = own(marks, d.name); return theirs && theirs.value === d.value; }
  if (d.kind === "island") { const theirs = own(islands, d.name); return theirs && agrees(d.attrs, theirs.attrs, true) && agrees(d.props, theirs.props, true); }
  const theirs = d.kind === "block" ? own(blocks, d.name)?.attrs : own(inlineObjects, d.name)?.props;
  return theirs && agrees(d.kind === "block" ? d.attrs : d.props, theirs, false);
};

/** Of `views`, those `schema` declares as they do. */
export const declaredViews = (schema: Schema, views: readonly View[]): readonly View[] =>
  views.filter((v) => declares(schema, v.definition) === true);

/** The views a surface on `schema` draws and reads with: `views`, else none. */
export const viewsOf = (schema: Schema, views?: readonly View[]): readonly View[] => {
  const listed = new Set<string>();
  for (const { definition } of views ?? []) {
    const { kind, name } = definition;
    const declared = declares(schema, definition);
    if (declared === undefined) throw new Error(`mount: ${kind} "${name}" is listed but the schema does not declare it: add its definition to the schema, or leave it out of views`);
    if (!declared) throw new Error(`mount: ${kind} "${name}" is declared differently in the schema`);
    if (listed.has(`${kind} ${name}`)) throw new Error(`mount: ${kind} "${name}" is listed twice`);
    listed.add(`${kind} ${name}`);
  }
  return views ?? [];
};

const boundDelete = /^delete(Content|Word|SoftLine|HardLine)(Backward|Forward)$/;

export interface MountOptions {
  peer?: string;
  decorations?: (doc: Doc) => readonly Decoration[];
  alloc?: Allocator;
  onSkip?: SkipSink;
  schema: Schema;
  views?: readonly View[] | undefined;
  keys?: readonly Keymap[];
  paste?: readonly PasteHandler[];
  groups?: Grouping;
  /** Optional swappable `InputDriver` adapter; defaults to `createContentEditableDriver()`. */
  driver?: InputDriver;
  /** Optional headless `EditingSession` to attach to (used by `@zettel/editor`'s `createEditor`). */
  session?: EditingSession<View>;
}

export const mount = (rootEl: HTMLElement, initialDoc: Doc, opts: MountOptions): MountHandle => {
  const { schema, keys = [], paste = [defaultPaste()] } = opts;
  if (opts.groups !== undefined && !(Number.isInteger(opts.groups.size) && opts.groups.size >= 1)) {
    throw new Error(`mount: groups.size must be a whole number of at least 1, not ${opts.groups.size}`);
  }
  const undispatched = new Set(["Mod-z", "Mod-Shift-z", "Mod-Alt-z", "Mod-Alt-Shift-z"]);
  for (const key of keys.flatMap((k) => Object.keys(k.bindings))) {
    if (key.startsWith("input:") ? !(key.startsWith("input:format") || boundDelete.test(key.slice(6))) : undispatched.has(key)) {
      throw new Error(`mount: the key "${key}" cannot be bound yet`);
    }
  }
  const boundTo = (key: string): readonly Command[] =>
    keys.flatMap((k) => Object.hasOwn(k.bindings, key) ? k.bindings[key] ?? [] : []);
  const asksText = keys.some((k) => Object.keys(k.bindings).some((key) => key.startsWith("text:")));
  const valued = <V extends MarkDef["value"]>(mark: MarkDef | undefined, value: V): mark is MarkDef<V> =>
    mark !== undefined && mark.value === value;
  const views = viewsOf(schema, opts?.views);

  const session = opts.session;
  const loop: TxnLoop = session?.loop ?? createTxnLoop(initialDoc, {
    peer: opts?.peer ?? "user",
    ...(opts?.alloc === undefined ? {} : { alloc: opts.alloc }),
    ...(opts?.onSkip === undefined ? {} : { onSkip: opts.onSkip }),
    schema,
  });
  const alloc = loop.alloc;
  const currentDecorations = (): readonly Decoration[] | undefined =>
    opts?.decorations ? opts.decorations(loop.getDoc()) : undefined;
  const p = projector(schema);

  const driver: InputDriver = opts.driver ?? createContentEditableDriver();

  let bailed = 0;
  let fallbacks = 0;
  let multiRange = 0;
  let flushedEnters = 0;
  let states = 0;
  let placeVisits = 0;

  let gate!: CompositionGate;
  const tracker = createEscapeTracker(rootEl, () => gate, () => { bailed++; });

  let groupSeq = 0;
  const nextGroup = (): string => session ? session.nextGroup() : `group-${groupSeq++}`;

  // Anchor-backed undo/redo selection store keyed by HistoryEntry.unitId (ADR-0003).
  const undoSels = createUndoSelectionStore<SelWriter>();

  const listeners = new Set<() => void>();
  const notify = (): void => {
    for (const listener of [...listeners]) listener();
    session?.notify();
  };
  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  };

  const selListeners = new Set<() => void>();
  let lastSelSig = "";
  const activeSelectionNow = (): ActiveSelection | null => {
    if (rootBinding === undefined) return null;
    const active = slots.activeBinding();
    const range = active.binding.selectionOffsets();
    return range === null ? null : { ...range, path: active.prefix };
  };
  const selSigOf = (a: ActiveSelection | null): string =>
    a === null ? "" : `${pathKey(a.path)}|${a.from}|${a.to}|${a.backward === true ? 1 : 0}`;
  const emitSelectionChange = (): void => {
    if (rootBinding === undefined) return;
    const sig = selSigOf(activeSelectionNow());
    if (sig === lastSelSig) return;
    lastSelSig = sig;
    for (const listener of [...selListeners]) listener();
    session?.notifySel();
  };
  const onSelectionChange = (listener: () => void): (() => void) => {
    selListeners.add(listener);
    return () => { selListeners.delete(listener); };
  };

  const selectionHandlers = new Set<() => void>();
  const onDocumentSelectionChange = (): void => {
    for (const handler of [...selectionHandlers]) if (selectionHandlers.has(handler)) handler();
    emitSelectionChange();
  };
  document.addEventListener("selectionchange", onDocumentSelectionChange);

  rootEl.setAttribute("contenteditable", "true");
  const addedRole = !rootEl.hasAttribute("role");
  if (addedRole) rootEl.setAttribute("role", "textbox");
  const addedMultiline = !rootEl.hasAttribute("aria-multiline");
  if (addedMultiline) rootEl.setAttribute("aria-multiline", "true");
  // Blink and WebKit collapse trailing ASCII spaces under `white-space: normal`, snapping a
  // collapsed caret backward before the space on subsequent keystrokes. Ensure `pre-wrap` unless
  // the host explicitly configured `style.whiteSpace`.
  const addedWhiteSpace = rootEl.style.whiteSpace === "";
  if (addedWhiteSpace) rootEl.style.whiteSpace = "pre-wrap";
  while (rootEl.firstChild) rootEl.removeChild(rootEl.firstChild);

  const byType = viewsByType(views, (definition, el, id, name, value) => {
    if (definition.kind === "block" && !Object.hasOwn(own(schema.data.blocks, definition.name)?.attrs ?? {}, name)) {
      throw new Error(`setAttr: the schema declares no attribute "${name}" on block "${definition.name}"`);
    }
    loop.runExclusive(() => {
      const path = slotPath(el, rootEl);
      if (path === undefined) return;
      const cell = path.length === 0 ? undefined : slots.bindingAt(path);
      const op = setIslandAttr(id, name, value, alloc.alloc(1)[0]!, cell === undefined ? path : []);
      slots.dispatchKeepingCaret(cell ?? rootBinding, op);
    });
  });

  const applyTxn = (txn: Transaction, origin: CommitOrigin): void => loop.commit(txn, origin);
  const applyHistoryShared = (kind: "undo" | "redo"): boolean => loop.undoRedo(kind);

  let rootBinding!: MountBinding;
  const createBinding = (hostEl: HTMLElement, ctx: BindingCtx): MountBinding => {
    const grouped = (): GroupPass | undefined =>
      ctx.groups === undefined ? undefined : { size: ctx.groups.size, focus: document.getSelection()?.focusNode ?? null };
    let tree = ctx.project(ctx.getDoc());
    let gen = redraw(hostEl, tree, undefined, byType, false, grouped());
    let drawnAt = tracker.getDrift();
    let map: OffsetMap = gen.drawn.offsetMap;
    let lastTouched = gen.touched;
    let lastRemoved = gen.removed;

    let lastGroup: string | null = null;
    let lastCaretAfter = -1;
    let lastBlock: string | null = null;

    let pendingMarks: Set<string> | null = null;
    let pendingExpectedCaret = -1;
    const clearPending = (): void => {
      pendingMarks = null;
      pendingExpectedCaret = -1;
    };
    const keepArmedAt = (sel: Sel): void => {
      if (pendingMarks !== null && (sel.lo !== sel.hi || sel.lo !== pendingExpectedCaret)) clearPending();
    };

    const domSel = createDomSelection({
      rootEl,
      hostEl,
      cellHostEls: slots.cellHostEls,
      getDoc: ctx.getDoc,
      getMap: () => map,
      onWritten: () => {
        ctx.groups?.drawn();
        emitSelectionChange();
      },
      getPendingMarks: () => pendingMarks,
      getPendingExpectedCaret: () => pendingExpectedCaret,
      clearPending,
      keepArmedAt,
    });

    const infoForMarker = (markerId: PositionId, doc: Doc = ctx.getDoc()): BlockInfo | null =>
      readingOf(doc).blockInfo(markerId);

    const markerOfZid = (key: string): BlockInfo | null => {
      const sep = key.indexOf(":");
      if (sep <= 0) return null;
      const counter = Number(key.slice(sep + 1));
      if (!Number.isInteger(counter) || counter < 0) return null;
      return infoForMarker({ peer: key.slice(0, sep), counter });
    };

    const blockInfo = (caretOffset: number): BlockInfo | null => {
      const doc = ctx.getDoc();
      const id = doc.store.blockAt(caretOffset);
      return id === null ? null : infoForMarker(id, doc);
    };

    const isBlockEmpty = (bi: { markerId: PositionId }): boolean =>
      blockModelTextOf(ctx.getDoc(), bi.markerId) === "";

    const hasChildBlocks = (parentId: PositionId): boolean =>
      readingOf(ctx.getDoc()).hasChildren(parentId);

    const islandImmediatelyBefore = (block: { off: number }): PositionId | null => {
      if (block.off <= 0) return null;
      const doc = ctx.getDoc();
      const prevId = positionIdAt(doc, block.off - 1);
      for (const run of doc.store.runsFrom(prevId)) {
        if (run.deleted) continue;
        return run.kind === "island" ? run.id : null;
      }
      return null;
    };

    // Resolve the live binding for this path prefix on undo/redo even if a table shell redraw
    // replaced the original cell host element.
    const selfWriter: SelWriter = {
      get host() { return slots.bindingAt(ctx.pathPrefix)?.host ?? hostEl; },
      getDoc: () => docAtPath(loop.getDoc(), ctx.pathPrefix),
      writeSelection: (sel) => {
        const live = slots.bindingAt(ctx.pathPrefix);
        if (live !== undefined) live.writeSelection(sel);
        else domSel.writeSelection(sel);
      },
    };

    const recordUndo = (
      unitId: string,
      beforeDoc: Doc,
      selBefore: Sel,
      afterDoc: Doc,
      selAfter: Sel,
      owner: SelWriter = selfWriter,
      ownerBefore: SelWriter = owner,
    ): void => {
      undoSels.record(
        unitId,
        anchorsOf(beforeDoc, selBefore),
        anchorsOf(afterDoc, selAfter),
        owner,
        ownerBefore,
      );
      undoSels.prune(loop.getHistory());
    };

    const restoreSel = (owner: SelWriter, snap: AnchorSel): void => {
      if (owner.restoreAnchors !== undefined) {
        owner.restoreAnchors(snap);
        return;
      }
      if (owner.host !== hostEl && typeof owner.host.focus === "function") owner.host.focus();
      owner.writeSelection(resolveAnchors(owner.getDoc(), snap));
    };

    const reconcileHost = (): void => {
      tree = ctx.project(ctx.getDoc());
      if (tracker.observer.takeRecords().some((m) => m.type === "childList")) tracker.bumpDrift();
      gen = redraw(hostEl, tree, gen.drawn, byType, drawnAt !== tracker.getDrift(), grouped());
      drawnAt = tracker.getDrift();
      map = gen.drawn.offsetMap;
      lastTouched = gen.touched;
      lastRemoved = gen.removed;
      ctx.groups?.drawn();
      tracker.observer.takeRecords();
    };

    const syncDom = (): void => {
      reconcileHost();
      ctx.onCommitted?.();
      notify();
      loop.drainCommits();
    };

    const resetBurst = (): void => {
      lastGroup = null;
      lastCaretAfter = -1;
      lastBlock = null;
    };

    const doHistory = (kind: "undo" | "redo"): void => {
      if (pendingMarks !== null) clearPending();
      const snap = ctx.groups ? domSel.snapshotCaretAsAnchor() : null;
      if (!ctx.applyHistory(kind)) return;
      syncDom();
      const target = lastTargetUnit(loop.getHistory());
      const entry = target === undefined ? undefined : undoSels.get(target);
      resetBurst();
      if (entry !== undefined) {
        if (kind === "undo") restoreSel(entry.ownerBefore, entry.before);
        else restoreSel(entry.owner, entry.after);
      } else if (target !== undefined && session !== undefined) {
        const headlessEntry = session.undoSels.get(target);
        if (headlessEntry !== undefined) {
          const anchor = kind === "undo" ? headlessEntry.before : headlessEntry.after;
          restoreSel(selfWriter, anchor);
        } else if (snap !== null) {
          domSel.restoreCaretFromAnchor(snap, ctx.getDoc());
        }
      } else if (snap !== null) {
        domSel.restoreCaretFromAnchor(snap, ctx.getDoc());
      }
    };

    const stateAt = (r: Sel): EditorState | null => {
      const doc = ctx.getDoc();
      states++;
      return buildEditorState(doc, tree, r, {
        schema,
        views,
        alloc,
        nextClock: () => loop.nextClock(),
        nextMarks: pendingMarks,
        projector: p,
        onPlaceVisit: (n) => { placeVisits += n; },
      });
    };

    const editAt = (r: Sel, commands: readonly Command[], key: string): Edit | null => {
      const state = stateAt(r);
      if (state === null) return null;
      for (const command of commands) {
        try {
          const edit = command(state);
          if (edit !== null) return edit;
        } catch (e) {
          opts?.onSkip?.({ code: "hook-threw", detail: `a command for "${key}" threw and was skipped: ${e instanceof Error ? e.message : String(e)}` });
        }
      }
      return null;
    };

    const applyEdit = (before: Sel, edit: Edit): void => {
      if (edit.ops !== undefined && edit.ops.length > 0) {
        if (pendingMarks !== null) clearPending();
        const beforeDoc = ctx.getDoc();
        const kept = edit.selection ?? pointsOfSel(beforeDoc, before);
        const beforeAnchors = edit.selection === undefined ? anchorsOf(beforeDoc, before) : undefined;
        const group = nextGroup();
        ctx.commit({ ops: edit.ops, meta: { origin: "user", peer: alloc.peer, undoGroup: group } }, "edit");
        syncDom();
        const afterDoc = ctx.getDoc();
        const selAfter = clampSel(afterDoc, selOfEditSelection(afterDoc, kept) ?? (beforeAnchors === undefined ? before : resolveAnchors(afterDoc, beforeAnchors)));
        domSel.writeSelection(selAfter);
        recordUndo(group, beforeDoc, before, afterDoc, selAfter);
        resetBurst();
      } else if (edit.selection !== undefined) {
        const doc = ctx.getDoc();
        const sel = clampSel(doc, selOfEditSelection(doc, edit.selection) ?? before);
        if (sel.hi - sel.lo === 1 && kindAt(doc, sel.lo) === "island") {
          domSel.renderedIsland(positionIdAt(doc, sel.lo))?.focus({ preventScroll: true });
        }
        domSel.writeSelection(sel);
        keepArmedAt(sel);
      } else if (edit.nextMarks !== undefined) {
        pendingMarks = new Set([...edit.nextMarks].filter((name) => valued(schema.mark(name), undefined)));
        pendingExpectedCaret = before.lo;
        notify();
      } else {
        bailed++;
      }
    };

    const claim = (
      e: Event | null,
      r: Sel | null,
      commands: readonly Command[],
      key: string,
      at: Sel | null = r,
    ): boolean => {
      const edit = at === null ? null : editAt(at, commands, key);
      if (r === null || edit === null) return false;
      e?.preventDefault();
      loop.runExclusive(() => applyEdit(r, edit));
      return true;
    };

    const run = (command: Command): boolean => {
      const r = domSel.resolveRange();
      const edit = r === null ? null : editAt(r, [command], "run");
      if (r === null || edit === null) return false;
      applyEdit(r, edit);
      return true;
    };

    const commitOps = (ops: readonly Op[], caretAfter: number, selBefore?: Sel): boolean => {
      if (ops.length === 0) return false;
      const beforeDoc = ctx.getDoc();
      const group = nextGroup();
      ctx.commit({ ops, meta: { origin: "user", peer: alloc.peer, undoGroup: group } }, "edit");
      syncDom();
      const afterDoc = ctx.getDoc();
      const clamped = Math.max(0, Math.min(caretAfter, positionCount(afterDoc)));
      const selAfter: Sel = { lo: clamped, hi: clamped };
      domSel.writeSelection(selAfter);
      if (selBefore === undefined) {
        const netDelta = positionCount(afterDoc) - positionCount(beforeDoc);
        const derived = Math.max(0, Math.min(caretAfter - netDelta, positionCount(beforeDoc)));
        selBefore = { lo: derived, hi: derived };
      }
      recordUndo(group, beforeDoc, selBefore, afterDoc, selAfter);
      resetBurst();
      return true;
    };

    const commitInsertAt = (range: Sel, str: string): boolean => {
      const doc = ctx.getDoc();
      const plan = planEdit(doc, alloc, { kind: "replace", lo: range.lo, hi: range.hi, text: str }, undefined, schema);
      if (!plan) return false;
      return commitOps(plan.txn.ops, plan.caretAfter, range);
    };

    const commitAtomicDelete = (range: Sel): boolean => {
      const beforeDoc = ctx.getDoc();
      const group = nextGroup();
      const plan = planEdit(beforeDoc, alloc, { kind: "delete", lo: range.lo, hi: range.hi }, group, schema);
      if (!plan) return false;
      ctx.commit(plan.txn, "edit");
      syncDom();
      const afterDoc = ctx.getDoc();
      const caret = Math.max(0, Math.min(plan.caretAfter, positionCount(afterDoc)));
      domSel.writeCaret(caret);
      const selAfter: Sel = { lo: caret, hi: caret };
      recordUndo(group, beforeDoc, range, afterDoc, selAfter);
      resetBurst();
      return true;
    };

    const commitEmptyBlockBeforeIsland = (
      block: { markerId: PositionId; off: number },
      range: Sel,
      islandId: PositionId,
    ): void => {
      const beforeDoc = ctx.getDoc();
      const group = nextGroup();
      const txn = tx({ origin: "user", peer: alloc.peer, undoGroup: group }, spliceAt(beforeDoc, block.off, 1, [], undefined, undefined, alloc.alloc(1)[0]!));
      ctx.commit(txn, "edit");
      syncDom();
      const afterDoc = ctx.getDoc();
      const islandOffset = block.off - 1;
      const selectedIsland: Sel = { lo: islandOffset, hi: islandOffset + 1 };
      domSel.renderedIsland(islandId)?.focus({ preventScroll: true });
      domSel.writeSelection(selectedIsland);
      recordUndo(group, beforeDoc, range, afterDoc, selectedIsland);
      resetBurst();
    };

    const docEnd = (d: Doc): Sel => {
      const end = positionCount(d);
      return { lo: end, hi: end };
    };

    const insertText = (str: string): void => {
      const doc = ctx.getDoc();
      if (str.length === 0) return;
      const r = domSel.resolveRange() ?? docEnd(doc);
      commitInsertAt(r, str);
    };

    const dispatch = (op: Op | readonly Op[], dispatchOpts?: { select?: Sel; caretIn?: SelWriter; caretFrom?: SelWriter }): void => {
      const ops: Op[] = Array.isArray(op) ? [...op] : [op];
      if (ops.length === 0) return;
      const beforeDoc = ctx.getDoc();
      const before = positionCount(beforeDoc) === 0 ? { lo: 0, hi: 0 } : domSel.resolveRange() ?? docEnd(beforeDoc);
      const group = nextGroup();
      ctx.commit({ ops, meta: { origin: "user", peer: alloc.peer, undoGroup: group } }, "dispatch");
      syncDom();
      const afterDoc = ctx.getDoc();
      const selAfter = clampSel(afterDoc, dispatchOpts?.select ?? before);
      if (dispatchOpts?.caretIn === undefined) domSel.writeSelection(selAfter);
      recordUndo(group, beforeDoc, before, afterDoc, selAfter, dispatchOpts?.caretIn ?? selfWriter, dispatchOpts?.caretFrom ?? dispatchOpts?.caretIn ?? selfWriter);
      resetBurst();
    };

    const applyIntent = (
      rawIntent: Intent,
      intentOpts: { readonly selBefore: Sel; readonly curBlock: string | null; readonly inputType?: string | undefined },
    ): boolean => {
      const beforeDoc = ctx.getDoc();
      let intent = rawIntent;
      const { lo, hi } = intent;

      if (intent.kind === "paste" && intent.sibling === undefined) {
        const bi = blockInfo(lo);
        if (bi) {
          const parent = bi.parent === "root" ? undefined : bi.parent;
          const holds = schema.canContain(parent === undefined ? ROOT : infoForMarker(parent)?.type ?? "", schema.textBlock);
          intent = { ...intent, sibling: { type: holds ? schema.textBlock : bi.type, ...(parent === undefined ? {} : { parent }) } };
        }
      }

      const isPureInsert = intent.kind === "replace" && hi === lo;
      const isCollapsedBackDelete = intent.kind === "delete" && intentOpts.inputType === "deleteContentBackward" && hi - lo <= 1;
      const caretAdjacent = isPureInsert ? lo === lastCaretAfter : isCollapsedBackDelete ? hi === lastCaretAfter : false;
      const tailUnit = lastCommitUnit(loop.getHistory());
      const tailOwnedByMe = tailUnit !== undefined && undoSels.get(tailUnit)?.owner === selfWriter;
      const continues = lastGroup !== null && intentOpts.curBlock !== null && intentOpts.curBlock === lastBlock && caretAdjacent && tailOwnedByMe;
      const group = continues ? lastGroup! : nextGroup();

      const textless = (bi: BlockInfo | null): boolean => bi !== null && schema.block(bi.type)?.text === false;
      if (intent.kind === "delete" && hi - lo === 1 && blockInfo(hi)?.off === lo && (textless(blockInfo(lo)) || textless(blockInfo(hi)))) {
        bailed++;
        return false;
      }
      if (intent.kind === "delete" && hi - lo === 1 && keptMarker(beforeDoc, lo, hi)?.at === lo) {
        const backward = intentOpts.inputType?.endsWith("Backward") === true;
        const into = backward ? lo - 1 : hi;
        if (kindAt(beforeDoc, into) !== "island") domSel.writeCaret(backward ? lo : hi);
        else {
          domSel.renderedIsland(positionIdAt(beforeDoc, into))?.focus({ preventScroll: true });
          domSel.writeSelection({ lo: into, hi: into + 1 });
        }
        return true;
      }

      const plan = planEdit(beforeDoc, alloc, intent, group, schema);
      if (!plan) return false;

      loop.runExclusive(() => {
        ctx.commit(plan.txn, "edit");
        if (pendingMarks !== null && intent.kind === "replace" && hi === lo && plan.caretAfter > lo && lo === pendingExpectedCaret) {
          const meta = { origin: "user" as const, peer: alloc.peer, undoGroup: group };
          const postInsert = ctx.getDoc();
          const ops: Op[] = [];
          const from = plan.caretAfter - intent.text.length;
          for (const mark of pendingMarks) {
            if (!rangeFullyMarked(postInsert, from, plan.caretAfter, mark)) {
              ops.push(addMark(postInsert, from, plan.caretAfter, mark, alloc.alloc(1)[0]!, true, undefined, schema));
            }
          }
          for (const [mark, def] of Object.entries(schema.data.marks)) {
            if (def.value === undefined && !pendingMarks.has(mark) && attributesAt(postInsert, from)[mark] === true) {
              ops.push(removeMark(postInsert, from, plan.caretAfter, mark, alloc.alloc(1)[0]!, undefined, schema));
            }
          }
          if (ops.length > 0) ctx.commit({ ops, meta }, "edit");
          pendingExpectedCaret = Math.max(0, Math.min(plan.caretAfter, positionCount(ctx.getDoc())));
        } else if (pendingMarks !== null) {
          clearPending();
        }

        syncDom();
        const afterDoc = ctx.getDoc();
        const clamped = Math.max(0, Math.min(plan.caretAfter, positionCount(afterDoc)));
        const caret = domSel.writeCaret(clamped);
        const selAfter: Sel = { lo: clamped, hi: clamped };
        recordUndo(group, beforeDoc, intentOpts.selBefore, afterDoc, selAfter);

        if (intent.kind === "split" || intent.kind === "paste") resetBurst();
        else {
          lastGroup = group;
          lastCaretAfter = clamped;
          lastBlock = domSel.blockKeyOf(caret.node);
        }
      });
      return true;
    };

    const inverter = createCompositionInverter({
      getDoc: ctx.getDoc,
      getMap: () => map,
      schema,
      alloc,
      loop,
      tracker,
      getGate: () => gate,
      readSelectionRange: domSel.readSelectionRange,
      isViewOwnedEvent: domSel.isViewOwnedEvent,
      infoForMarker,
      commitOps,
    });

    const driverHost: DriverHost = {
      hostEl,
      schema,
      alloc,
      loop,
      paste,
      asksText,
      domSel,
      inverter,
      tracker,
      getGate: () => gate,
      onSkip: opts?.onSkip,
      getDoc: ctx.getDoc,
      getMap: () => map,
      boundTo,
      blockInfo,
      infoForMarker,
      isBlockEmpty,
      hasChildBlocks,
      islandImmediatelyBefore,
      claim,
      applyIntent,
      doHistory,
      commitAtomicDelete,
      commitEmptyBlockBeforeIsland,
      onFallback: () => { fallbacks++; },
      onMultiRange: () => { multiRange++; },
      onBail: () => { bailed++; },
      onFlushedEnter: () => { flushedEnters++; },
    };

    const attached = driver.attach(driverHost);
    selectionHandlers.add(domSel.onSelectionChange);

    return {
      host: hostEl,
      update: reconcileHost,
      repairRemoved: (removedKeys) => {
        reconcileHost();
        for (const key of removedKeys) {
          const info = markerOfZid(key);
          if (info === null) continue;
          hostEl.focus({ preventScroll: true });
          domSel.writeSelection({ lo: info.off + 1, hi: info.off + 1 });
          return;
        }
      },
      touched: () => lastTouched,
      removed: () => lastRemoved,
      undo: () => doHistory("undo"),
      redo: () => doHistory("redo"),
      run,
      select: (s) => {
        const doc = ctx.getDoc();
        const r = selOfEditSelection(doc, s);
        if (r === null) return false;
        const clamped = clampSel(doc, r);
        domSel.writeSelection(clamped);
        keepArmedAt(clamped);
        return true;
      },
      state: () => { const r = domSel.resolveRange(); return r === null ? null : stateAt(r); },
      insertText,
      dispatch,
      seed: (op) => {
        ctx.commit(tx({ origin: "seed", peer: alloc.peer }, op), "dispatch");
        syncDom();
      },
      focusSelection: (sel) => {
        hostEl.focus({ preventScroll: true });
        domSel.writeSelection(sel);
      },
      selectionOffsets: domSel.selectionOffsets,
      snapshotCaretAsAnchor: domSel.snapshotCaretAsAnchor,
      restoreCaretFromAnchor: domSel.restoreCaretFromAnchor,
      writeSelection: domSel.writeSelection,
      rectAt: (target) => {
        const doc = ctx.getDoc();
        let off: number;
        if ("block" in target) {
          const text = blockModelTextOf(doc, target.block);
          const blockOff = text === null ? null : offsetOf(doc, target.block);
          if (text === null || blockOff === null) return null;
          off = blockOff + 1 + Math.max(0, Math.min(target.offset, text.length) || 0);
        } else {
          if (typeof target.ref === "object" && doc.store.offsetOf(target.ref) === null) return null;
          off = resolveAnchor(doc, target);
        }
        return domSel.rectAtOffset(off);
      },
      selectionRect: domSel.selectionRect,
      divergence: inverter.divergence,
      resolveDomPoint: (node, offset) => domPointToOffset(ctx.getDoc(), map, node, offset),
      destroy: () => {
        attached.destroy();
        selectionHandlers.delete(domSel.onSelectionChange);
      },
    };
  };

  const slots = createSlotCoordinator<MountBinding>({
    rootEl,
    loop,
    alloc,
    schema,
    onSkip: opts?.onSkip,
    getRootBinding: () => rootBinding,
    makeBinding: createBinding,
    applyTxn,
    applyHistoryShared,
  });

  let near: readonly HTMLElement[] = [];
  const markNearFocus = (): void => {
    const s = document.getSelection();
    const focus = s?.focusNode ?? null;
    const was = near;
    near = markNear(rootEl, focus, near);
    if (s === null || focus === null || s.anchorNode === null || gate.composing()) return;
    if (near.some((g) => g.contains(focus) && !was.includes(g))) {
      s.setBaseAndExtent(s.anchorNode, s.anchorOffset, focus, s.focusOffset);
    }
  };

  rootBinding = createBinding(rootEl, {
    getDoc: () => loop.getDoc(),
    project: (d) => p.project(d, currentDecorations()),
    pathPrefix: [],
    commit: applyTxn,
    applyHistory: applyHistoryShared,
    onCommitted: () => slots.refreshCellLayer(),
    ...(opts.groups === undefined ? {} : { groups: { size: opts.groups.size, drawn: markNearFocus } }),
  });
  if (opts.groups !== undefined) document.addEventListener("selectionchange", markNearFocus);

  const applyExternalNow = (txn: Transaction | readonly Transaction[]): void => {
    loop.runExclusive(() => {
      const held = slots.holdCaret();
      const applied = loop.applyExternal(txn, {
        snapshotCaret: () => (held === null ? rootBinding.snapshotCaretAsAnchor() : null),
        afterApply: () => {
          rootBinding.update();
          slots.refreshCellLayer();
        },
        restoreCaret: (snap, postDoc) => rootBinding.restoreCaretFromAnchor(snap, postDoc),
      });
      slots.restoreHeldCaret(held);
      if (applied) {
        notify();
        emitSelectionChange();
      }
    });
  };
  gate = createCompositionGate((txns) => applyExternalNow(txns));

  const applyExternalPublic = (txn: Transaction | readonly Transaction[]): void => {
    const list = Array.isArray(txn) ? (txn as readonly Transaction[]) : [txn as Transaction];
    if (gate.composing()) {
      for (const t of list) gate.enqueue(t);
    } else {
      applyExternalNow(list);
    }
  };

  slots.ensureCells();

  tracker.setRepair((removedKeys) => {
    if (blocksUnder(rootEl).length > 0) return;
    slots.updateAllCells();
    rootBinding.repairRemoved(removedKeys);
    tracker.observer.takeRecords();
  });
  tracker.observe();

  const run = (command: Command): boolean => {
    let had = false;
    loop.runExclusive(() => { had = slots.activeBinding().binding.run(command); });
    return had;
  };

  const handle: MountHandle = {
    getDoc: () => loop.getDoc(),
    undo: () => loop.runExclusive(() => rootBinding.undo()),
    redo: () => loop.runExclusive(() => rootBinding.redo()),
    run,
    select: (s) => loop.runExclusive(() => { if (!rootBinding.select(s)) slots.activeBinding().binding.select(s); }),
    state: () => slots.activeBinding().binding.state(),
    insertText: (text) => loop.runExclusive(() => slots.activeBinding().binding.insertText(text)),
    dispatch: (op, dispatchOpts) => loop.runExclusive(() => slots.activeBinding().binding.dispatch(op, dispatchOpts)),
    dispatchRoot: (op, dispatchOpts) => loop.runExclusive(() => slots.dispatchKeepingCaret(rootBinding, op, dispatchOpts)),
    onCommit: (listener) => loop.onCommit(listener),
    applyExternal: (txn) => applyExternalPublic(txn),
    refresh: () => loop.runExclusive(() => {
      const snap = slots.holdCaret() === null ? rootBinding.snapshotCaretAsAnchor() : null;
      rootBinding.update();
      slots.refreshCellLayer();
      if (snap !== null) restoreCaretIfDisturbed(rootBinding, snap, loop.getDoc(), false, opts?.onSkip);
      notify();
    }),
    observeIds: (txn) => loop.observeIds(txn),
    isComposing: () => gate.composing(),
    selectionOffsets: () => rootBinding.selectionOffsets(),
    activeSelection: activeSelectionNow,
    rectAt: (target) => {
      const fromRoot = rootBinding.rectAt(target);
      if (fromRoot !== null) return fromRoot;
      if ("block" in target) {
        const active = slots.activeBinding().binding;
        if (active !== rootBinding) return active.rectAt(target);
      }
      return null;
    },
    selectionRect: () => slots.activeBinding().binding.selectionRect(),
    divergence: () => rootBinding.divergence(),
    subscribe,
    onSelectionChange,
    checkSelection: emitSelectionChange,
    destroy: () => {
      tracker.disconnect();
      document.removeEventListener("selectionchange", markNearFocus);
      document.removeEventListener("selectionchange", onDocumentSelectionChange);
      slots.destroy();
      rootBinding.destroy();
      if (addedRole) rootEl.removeAttribute("role");
      if (addedMultiline) rootEl.removeAttribute("aria-multiline");
      if (addedWhiteSpace && rootEl.style.whiteSpace === "pre-wrap") rootEl.style.removeProperty("white-space");
      listeners.clear();
      selListeners.clear();
    },
  };

  probes.set(handle, {
    escapes: tracker.getEscapes,
    selectionHandlers: () => selectionHandlers.size,
    composedMutations: tracker.getComposedMutations,
    crossBlockDeclines: tracker.getCrossBlockDeclines,
    staleMapDeclines: tracker.getStaleMapDeclines,
    bailed: () => bailed,
    fallbacks: () => fallbacks,
    flushedEnters: () => flushedEnters,
    multiRange: () => multiRange,
    states: () => states,
    placeVisits: () => placeVisits,
    touched: () => rootBinding.touched(),
    removed: () => rootBinding.removed(),
    debugResolveDomPoint: (node, offset) => rootBinding.resolveDomPoint(node, offset),
    debugSnapshotCaretAsAnchor: () => rootBinding.snapshotCaretAsAnchor(),
    debugRestoreCaretFromAnchor: (snap, doc) => rootBinding.restoreCaretFromAnchor(snap, doc),
    debugWriteSelection: (sel) => rootBinding.writeSelection(sel),
    debugCell: (key) => slots.debugCell(key),
    compositionState: {
      composing: () => gate.composing(),
      drained: () => gate.drainedCount(),
    },
  });

  return handle;
};
