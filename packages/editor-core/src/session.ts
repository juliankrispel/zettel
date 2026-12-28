import {
  addMark,
  apply,
  attributesAt,
  createAllocator,
  offsetOf,
  positionCount,
  positionIdAt,
  readingOf,
  removeMark,
  serializePositionId,
  type Allocator,
  type AttrType,
  type AttrTypes,
  type AttrValue,
  type AttrValues,
  type Doc,
  type Op,
  type Path,
  type PositionId,
  type Schema,
  type SkipSink,
  type Transaction,
} from "@zettel/model";
import { attrFits, project, projector, type ChildNode, type ProjTree } from "@zettel/projection";
import { placesOf, type Place } from "@zettel/projection/internal";
import { blockModelTextOf } from "./block-text.js";
import { type BlockHandle, type Command, type Edit, type EditPoint, type EditorSelection, type EditorState, type Point } from "./commands.js";
import { planEdit } from "./input.js";
import { anchorsOf, clampSel, resolveAnchors, type ActiveSelection, type Sel } from "./selection-model.js";
import { createTxnLoop, type CommitListener, type TxnLoop } from "./txn-loop.js";
import { createUndoSelectionStore, lastCommitUnit, lastTargetUnit, type UndoSelectionStore } from "./undo-selection.js";

const fit = (value: unknown, type: AttrType): AttrValue<AttrType> | undefined =>
  attrFits(value, type) ? value as AttrValue<AttrType> : undefined;

const fitting = (values: Readonly<Record<string, unknown>>, declared: AttrTypes): AttrValues<AttrTypes> =>
  Object.fromEntries(Object.entries(declared).flatMap(([name, type]) => {
    const value = fit(values[name], type);
    return value === undefined ? [] : [[name, value] as const];
  }));

/** Options for building an `EditorState` snapshot over `(doc, drawn, sel)`. */
export interface BuildStateOpts<V = unknown> {
  readonly schema: Schema;
  readonly views: readonly V[];
  readonly alloc: Allocator;
  readonly nextClock: () => number;
  readonly nextMarks?: ReadonlySet<string> | null | undefined;
  readonly projector?: ReturnType<typeof projector> | undefined;
  readonly onPlaceVisit?: ((count: number) => void) | undefined;
}

const blockInfoAt = (doc: Doc, offset: number) => {
  const id = doc.store.blockAt(offset);
  return id === null ? null : readingOf(doc).blockInfo(id);
};

/** Builds lazy `BlockHandle` lookup for `doc` against projected `drawn`. */
export const createBlockHandles = (
  doc: Doc,
  drawn: ProjTree,
  schema: Schema,
  sessionProjector?: ReturnType<typeof projector>,
  onPlaceVisit?: (count: number) => void,
) => {
  const reading = readingOf(doc);
  const made = new Map<string, BlockHandle | undefined>();
  let placed: Map<string, Place> | undefined;
  const placeOf = (id: PositionId): Place | undefined => {
    const kept = placed === undefined && sessionProjector !== undefined ? placesOf(sessionProjector, drawn) : undefined;
    if (kept !== undefined) {
      const place = kept(id);
      onPlaceVisit?.(place === undefined ? 1 : 1 + place.children.length);
      return place;
    }
    if (placed === undefined) {
      const index = new Map<string, Place>();
      const visit = (nodes: readonly ChildNode[], parent: PositionId | undefined): void => {
        for (const n of nodes) {
          onPlaceVisit?.(1);
          if (n.kind === "block") index.set(serializePositionId(n.id), { parent, children: n.children.map((c) => c.id) });
          visit(n.children, n.kind === "block" ? n.id : parent);
        }
      };
      visit(drawn.children, undefined);
      placed = index;
    }
    return placed.get(serializePositionId(id));
  };
  const handleOf = (id: PositionId): BlockHandle | undefined => {
    const key = serializePositionId(id);
    if (!made.has(key)) {
      const bi = reading.blockInfo(id);
      const text = bi === null ? null : blockModelTextOf(doc, id);
      made.set(key, bi === null || text === null ? undefined : {
        id,
        type: bi.type,
        attrs: fitting(attributesAt(doc, bi.off), schema.block(bi.type)?.attrs ?? {}),
        text,
        length: text.length,
        isEmpty: text.length === 0,
        get parent() {
          const parent = placeOf(id)?.parent;
          return parent === undefined ? undefined : handleOf(parent);
        },
        get children() {
          return (placeOf(id)?.children ?? []).flatMap((c) => handleOf(c) ?? []);
        },
      });
    }
    return made.get(key);
  };
  return { handleOf, block: (id: PositionId) => (placeOf(id) === undefined ? undefined : handleOf(id)) };
};

/** Converts offset selection `r` in `doc` into an `EditorSelection`, or null if no block holds it. */
export const selectionAt = (
  doc: Doc,
  r: Sel,
  handleOf: (id: PositionId) => BlockHandle | undefined,
): EditorSelection | null => {
  const pointAt = (o: number): Point | null => {
    const bi = blockInfoAt(doc, o);
    const block = bi === null ? undefined : handleOf(bi.markerId);
    return bi === null || block === undefined ? null : { block, offset: o - bi.off - 1 };
  };
  const start = pointAt(r.lo);
  if (start === null) return null;
  if (r.hi === r.lo + 1) {
    for (const run of doc.store.runsFrom(positionIdAt(doc, r.lo))) {
      if (run.kind === "island") return { kind: "island", island: { id: run.id, type: run.islandType }, ...start };
      break;
    }
  }
  const end = r.hi === r.lo ? start : pointAt(r.hi);
  if (end === null) return null;
  if (r.hi === r.lo) return { kind: "cursor", ...start };
  return r.backward === true
    ? { kind: "range", anchor: end, focus: start, start, end }
    : { kind: "range", anchor: start, focus: end, start, end };
};

/** Builds an `EditorState<V>` over `(doc, drawn)` using `selectionIn` to resolve its selection. */
export const buildStateWith = <V>(
  doc: Doc,
  drawn: ProjTree,
  selectionIn: (handles: ReturnType<typeof createBlockHandles>) => EditorSelection | null,
  opts: BuildStateOpts<V>,
): EditorState<V> | null => {
  const handles = createBlockHandles(doc, drawn, opts.schema, opts.projector, opts.onPlaceVisit);
  const selection = selectionIn(handles);
  if (selection === null) return null;
  const nextMarks = opts.nextMarks ?? null;
  return {
    doc,
    schema: opts.schema,
    views: opts.views,
    selection,
    block: handles.block,
    ...(nextMarks === null ? {} : { nextMarks }),
    id: (count) => opts.alloc.alloc(count ?? 1)[0]!,
    after: (ops) => {
      const next = apply(doc, { ops, meta: { origin: "user", peer: opts.alloc.peer, clock: opts.nextClock() } });
      return buildStateWith(next, project(next, undefined, { schema: opts.schema }), ({ block }) => {
        const kept = (p: Point): Point => {
          const moved = block(p.block.id);
          if (moved === undefined) throw new Error(`after: the selection's block ${p.block.id.peer}:${p.block.id.counter} is no longer drawn`);
          return { block: moved, offset: p.offset };
        };
        const s = selection;
        if (s.kind === "cursor") return { kind: "cursor", ...kept(s) };
        if (s.kind === "island") {
          const at = next.store.isDeleted(s.island.id) ? null : offsetOf(next, s.island.id);
          const owner = at === null ? null : next.store.blockAt(at);
          const moved = owner === null ? undefined : block(owner);
          if (at === null || moved === undefined) throw new Error(`after: the selected island ${s.island.id.peer}:${s.island.id.counter} is no longer drawn`);
          return { ...s, block: moved, offset: at - offsetOf(next, moved.id)! - 1 };
        }
        const start = kept(s.start), end = kept(s.end);
        return s.anchor === s.start
          ? { kind: "range", anchor: start, focus: end, start, end }
          : { kind: "range", anchor: end, focus: start, start, end };
      }, opts)!;
    },
  };
};

/** Builds an `EditorState<V>` at offset selection `r`. */
export const buildEditorState = <V>(
  doc: Doc,
  drawn: ProjTree,
  r: Sel,
  opts: BuildStateOpts<V>,
): EditorState<V> | null =>
  buildStateWith(doc, drawn, ({ handleOf }) => selectionAt(doc, r, handleOf), opts);

/** Resolves an `Edit["selection"]` into live doc offsets; null when omitted or naming a missing block. */
export const selOfEditSelection = (doc: Doc, s: Edit["selection"]): Sel | null => {
  const offset = (p: EditPoint): number | null => {
    const text = blockModelTextOf(doc, p.block);
    return text === null ? null : offsetOf(doc, p.block)! + 1 + Math.max(0, Math.min(p.offset, text.length) || 0);
  };
  const anchor = s === undefined ? null : offset(s.anchor);
  const focus = s?.focus === undefined ? anchor : offset(s.focus);
  if (anchor === null || focus === null) return null;
  return focus < anchor ? { lo: focus, hi: anchor, backward: true } : { lo: anchor, hi: focus };
};

/** Expresses offset selection `r` in `doc` as block-anchored `Edit["selection"]`. */
export const pointsOfSel = (doc: Doc, r: Sel): Edit["selection"] => {
  const at = (o: number): EditPoint | null => {
    const bi = blockInfoAt(doc, o);
    return bi === null ? null : { block: bi.markerId, offset: o - bi.off - 1 };
  };
  const lo = at(r.lo), hi = at(r.hi);
  if (lo === null || hi === null) return undefined;
  return r.backward === true ? { anchor: hi, focus: lo } : { anchor: lo, focus: hi };
};

/** Computes the mark ops needed so `[lo, hi)` in `postDoc` carries the exact plain-mark set `pending`. */
export const pendingMarkOpsFor = (
  postDoc: Doc,
  lo: number,
  hi: number,
  pending: ReadonlySet<string>,
  alloc: Allocator,
  schema: Schema,
): Op[] => {
  if (hi <= lo) return [];
  const ops: Op[] = [];
  const inherited = attributesAt(postDoc, lo);
  for (const [name, def] of Object.entries(schema.data.marks)) {
    if (def.value !== undefined) continue;
    const want = pending.has(name);
    const has = inherited[name] === true;
    if (want && !has) ops.push(addMark(postDoc, lo, hi, name, alloc.alloc(1)[0]!, true, undefined, schema));
    else if (!want && has) ops.push(removeMark(postDoc, lo, hi, name, alloc.alloc(1)[0]!, undefined, schema));
  }
  return ops;
};

/** Configuration for a headless `EditingSession`. */
export interface SessionOptions<V = unknown> {
  readonly doc: Doc;
  readonly schema: Schema;
  readonly peer: string;
  readonly alloc?: Allocator | undefined;
  readonly views?: readonly V[] | undefined;
  readonly onSkip?: SkipSink | undefined;
  readonly maxUndoDepth?: number | undefined;
}

/** DOM-free headless editing session: owns `TxnLoop`, headless selection, pending marks,
 *  anchor-backed undo selection snapshots, and command execution. Drives both headless `Editor`
 *  usage and mounted DOM views. */
export interface EditingSession<V = unknown> {
  readonly peer: string;
  readonly schema: Schema;
  readonly alloc: Allocator;
  readonly views: readonly V[];
  readonly loop: TxnLoop;
  readonly undoSels: UndoSelectionStore<Path>;
  getDoc(): Doc;
  getSel(): Sel;
  setSel(sel: Sel): void;
  nextGroup(): string;
  state(): EditorState<V> | undefined;
  type(text: string): void;
  run(command: Command<V>): boolean;
  select(selection: NonNullable<Edit["selection"]>): boolean;
  selectAll(): void;
  undo(): boolean;
  redo(): boolean;
  dispatch(op: Op | readonly Op[], opts?: { select?: Sel }): void;
  applyExternal(txn: Transaction | readonly Transaction[]): boolean;
  observeIds(txn: Transaction | readonly Transaction[]): void;
  onCommit(listener: CommitListener): () => void;
  subscribe(listener: () => void): () => void;
  notify(): void;
  onSelChange(listener: () => void): () => void;
  notifySel(): void;
  selectionOffsets(): { from: number; to: number; backward?: boolean } | null;
  activeSelection(): ActiveSelection | null;
}

const initialCaret = (doc: Doc): Sel => {
  const at = Math.min(1, positionCount(doc));
  return { lo: at, hi: at };
};

/** Finds `[first, last]` covering all non-marker live positions in `doc`, or null when none exist. */
const allContentSpan = (doc: Doc): Sel | null => {
  const count = positionCount(doc);
  if (count === 0) return null;
  let at = 0;
  let first = -1;
  let last = -1;
  for (const r of doc.store.runsFrom(positionIdAt(doc, 0))) {
    if (r.deleted === true) continue;
    const len = r.kind === "text" ? r.text.length : 1;
    if (r.kind !== "marker") {
      if (first === -1) first = at;
      last = at + len;
    }
    at += len;
  }
  return first === -1 ? null : { lo: first, hi: last };
};

export const createSession = <V = unknown>(opts: SessionOptions<V>): EditingSession<V> => {
  const { schema, peer, onSkip } = opts;
  const views = opts.views ?? [];
  const alloc = opts.alloc ?? createAllocator(peer, 1);
  const loop = createTxnLoop(opts.doc, {
    peer,
    alloc,
    schema,
    ...(onSkip === undefined ? {} : { onSkip }),
  });
  const proj = projector(schema);
  const undoSels = createUndoSelectionStore<Path>();
  const listeners = new Set<() => void>();
  const selListeners = new Set<() => void>();
  let sel: Sel = initialCaret(loop.getDoc());
  const selSig = (s: Sel): string => `${s.lo}|${s.hi}|${s.backward === true ? 1 : 0}`;
  let lastSelSig = selSig(sel);
  let pendingMarks: Set<string> | null = null;
  let groupSeq = 0;
  let lastGroup: string | null = null;
  let lastCaretAfter = -1;

  const notify = (): void => {
    for (const listener of [...listeners]) listener();
  };

  const notifySel = (): void => {
    for (const listener of [...selListeners]) listener();
  };

  const emitSelIfChanged = (): void => {
    const next = selSig(clampSel(loop.getDoc(), sel));
    if (next === lastSelSig) return;
    lastSelSig = next;
    notifySel();
  };

  const nextGroup = (): string => `group-${groupSeq++}`;

  const resetBurst = (): void => {
    lastGroup = null;
    lastCaretAfter = -1;
  };

  const buildCurrentState = (r: Sel): EditorState<V> | null => {
    const doc = loop.getDoc();
    return buildEditorState(doc, proj.project(doc), clampSel(doc, r), {
      schema,
      views,
      alloc,
      nextClock: () => loop.nextClock(),
      nextMarks: pendingMarks,
      projector: proj,
    });
  };

  const recordUndo = (beforeDoc: Doc, beforeSel: Sel, afterDoc: Doc, afterSel: Sel): void => {
    const unitId = lastCommitUnit(loop.getHistory());
    if (unitId === undefined) return;
    undoSels.record(unitId, anchorsOf(beforeDoc, beforeSel), anchorsOf(afterDoc, afterSel), [], []);
    undoSels.prune(loop.getHistory());
  };

  const applyEdit = (before: Sel, edit: Edit): void => {
    if (edit.ops !== undefined && edit.ops.length > 0) {
      pendingMarks = null;
      const beforeDoc = loop.getDoc();
      const kept = edit.selection ?? pointsOfSel(beforeDoc, before);
      const beforeAnchors = anchorsOf(beforeDoc, before);
      const group = nextGroup();
      loop.commit({ ops: edit.ops, meta: { origin: "user", peer: alloc.peer, undoGroup: group } }, "edit");
      const afterDoc = loop.getDoc();
      sel = clampSel(afterDoc, selOfEditSelection(afterDoc, kept) ?? (edit.selection === undefined ? resolveAnchors(afterDoc, beforeAnchors) : before));
      recordUndo(beforeDoc, before, afterDoc, sel);
      resetBurst();
      notify();
      emitSelIfChanged();
      loop.drainCommits();
    } else if (edit.selection !== undefined) {
      const doc = loop.getDoc();
      const next = clampSel(doc, selOfEditSelection(doc, edit.selection) ?? before);
      if (next.lo !== sel.lo || next.hi !== sel.hi) pendingMarks = null;
      sel = next;
      emitSelIfChanged();
    } else if (edit.nextMarks !== undefined) {
      pendingMarks = new Set([...edit.nextMarks].filter((name) => {
        const def = schema.mark(name);
        return def !== undefined && def.value === undefined;
      }));
      notify();
    }
  };

  const session: EditingSession<V> = {
    peer,
    schema,
    alloc,
    views,
    loop,
    undoSels,
    getDoc: () => loop.getDoc(),
    getSel: () => clampSel(loop.getDoc(), sel),
    setSel(next) {
      const clamped = clampSel(loop.getDoc(), next);
      if (clamped.lo !== sel.lo || clamped.hi !== sel.hi) pendingMarks = null;
      sel = clamped;
      emitSelIfChanged();
    },
    nextGroup,
    state: () => buildCurrentState(sel) ?? undefined,
    type(str) {
      if (str.length === 0) return;
      loop.runExclusive(() => {
        const beforeDoc = loop.getDoc();
        const r = clampSel(beforeDoc, sel);
        const continuing = lastGroup !== null && r.lo === r.hi && r.lo === lastCaretAfter && pendingMarks === null;
        const group = continuing ? lastGroup! : nextGroup();
        const plan = planEdit(beforeDoc, alloc, { kind: "replace", lo: r.lo, hi: r.hi, text: str }, group, schema);
        if (plan === null) return;
        loop.commit(plan.txn, "edit");
        if (pendingMarks !== null) {
          const postDoc = loop.getDoc();
          const markOps = pendingMarkOpsFor(postDoc, r.lo, plan.caretAfter, pendingMarks, alloc, schema);
          pendingMarks = null;
          if (markOps.length > 0) {
            loop.commit({ ops: markOps, meta: { origin: "user", peer: alloc.peer, undoGroup: group } }, "edit");
          }
        }
        const afterDoc = loop.getDoc();
        const afterSel: Sel = { lo: Math.min(plan.caretAfter, positionCount(afterDoc)), hi: Math.min(plan.caretAfter, positionCount(afterDoc)) };
        sel = afterSel;
        recordUndo(beforeDoc, r, afterDoc, afterSel);
        lastGroup = group;
        lastCaretAfter = afterSel.lo;
        notify();
        emitSelIfChanged();
        loop.drainCommits();
      });
    },
    run(command) {
      let ran = false;
      loop.runExclusive(() => {
        const r = clampSel(loop.getDoc(), sel);
        const state = buildCurrentState(r);
        if (state === null) return;
        let edit: Edit | null = null;
        try {
          edit = command(state);
        } catch (e) {
          onSkip?.({ code: "hook-threw", detail: `a command for "run" threw and was skipped: ${e instanceof Error ? e.message : String(e)}` });
          return;
        }
        if (edit === null) return;
        ran = true;
        applyEdit(r, edit);
      });
      return ran;
    },
    select(selection) {
      let ok = false;
      loop.runExclusive(() => {
        const doc = loop.getDoc();
        const next = selOfEditSelection(doc, selection);
        if (next === null) return;
        const clamped = clampSel(doc, next);
        if (clamped.lo !== sel.lo || clamped.hi !== sel.hi) pendingMarks = null;
        sel = clamped;
        ok = true;
        emitSelIfChanged();
      });
      return ok;
    },
    selectAll() {
      loop.runExclusive(() => {
        const span = allContentSpan(loop.getDoc());
        if (span === null) return;
        pendingMarks = null;
        sel = span;
        emitSelIfChanged();
      });
    },
    undo() {
      let ok = false;
      loop.runExclusive(() => {
        pendingMarks = null;
        if (!loop.undoRedo("undo")) return;
        ok = true;
        resetBurst();
        const target = lastTargetUnit(loop.getHistory());
        const rec = target === undefined ? undefined : undoSels.get(target);
        const afterDoc = loop.getDoc();
        sel = rec !== undefined ? resolveAnchors(afterDoc, rec.before) : clampSel(afterDoc, sel);
        notify();
        emitSelIfChanged();
        loop.drainCommits();
      });
      return ok;
    },
    redo() {
      let ok = false;
      loop.runExclusive(() => {
        pendingMarks = null;
        if (!loop.undoRedo("redo")) return;
        ok = true;
        resetBurst();
        const target = lastTargetUnit(loop.getHistory());
        const rec = target === undefined ? undefined : undoSels.get(target);
        const afterDoc = loop.getDoc();
        sel = rec !== undefined ? resolveAnchors(afterDoc, rec.after) : clampSel(afterDoc, sel);
        notify();
        emitSelIfChanged();
        loop.drainCommits();
      });
      return ok;
    },
    dispatch(op, dispatchOpts) {
      const ops = Array.isArray(op) ? op as readonly Op[] : [op as Op];
      if (ops.length === 0) return;
      loop.runExclusive(() => {
        pendingMarks = null;
        const beforeDoc = loop.getDoc();
        const beforeSel = clampSel(beforeDoc, sel);
        const group = nextGroup();
        loop.commit({ ops, meta: { origin: "user", peer: alloc.peer, undoGroup: group } }, "dispatch");
        const afterDoc = loop.getDoc();
        sel = clampSel(afterDoc, dispatchOpts?.select ?? beforeSel);
        recordUndo(beforeDoc, beforeSel, afterDoc, sel);
        resetBurst();
        notify();
        emitSelIfChanged();
        loop.drainCommits();
      });
    },
    applyExternal(txn) {
      let applied = false;
      loop.runExclusive(() => {
        const snap = anchorsOf(loop.getDoc(), sel);
        applied = loop.applyExternal(txn, {
          snapshotCaret: () => snap,
          restoreCaret: (_s, postDoc) => { sel = resolveAnchors(postDoc, snap); },
        });
        if (applied) {
          notify();
          emitSelIfChanged();
        }
      });
      return applied;
    },
    observeIds: (txn) => loop.observeIds(txn),
    onCommit: (listener) => loop.onCommit(listener),
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    notify,
    onSelChange(listener) {
      selListeners.add(listener);
      return () => { selListeners.delete(listener); };
    },
    notifySel,
    selectionOffsets() {
      const s = clampSel(loop.getDoc(), sel);
      return s.backward === true ? { from: s.lo, to: s.hi, backward: true } : { from: s.lo, to: s.hi };
    },
    activeSelection() {
      const off = session.selectionOffsets();
      return off === null ? null : { ...off, path: [] };
    },
  };

  return session;
};
