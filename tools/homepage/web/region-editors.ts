import { createEditor, type Editor } from "@zettel/editor";
import {
  parsePositionId, offsetOf, resolveAnchor, positionCount,
  type Doc, type Transaction, type PositionId, type Op,
} from "@zettel/model";
import { extractRegion, regionRange } from "./region-doc.ts";
import { markDecorations } from "./mark-decorations.ts";

type Entry = {
  readonly editor: Editor;
  readonly markerId: PositionId;
  readonly el: HTMLElement;
  composing: boolean;
  queued: Transaction[];
};

// A representative "touched" record offset for one op, resolved against `fullDoc` -- used
// ONLY to find which region's live record range CONTAINS the edit, never to re-derive doc
// content. `inclusiveEnd` marks an INSERTION POINT (a splice's `insert.after`, resolved
// "after"-biased -- same rule anchor.ts's `anchorAt` uses), which may legally land exactly at
// a region's end (appending to it); every other touch (an existing position -- `deleteIds`, a
// mark anchor, an island id) is a point strictly INSIDE its region, checked half-open like any
// other live content offset.
type Touch = { readonly offset: number; readonly inclusiveEnd: boolean };

const touchesOf = (fullDoc: Doc, op: Op): Touch[] => {
  const out: Touch[] = [];
  if (op.op === "splice") {
    for (const id of op.deleteIds) {
      const o = offsetOf(fullDoc, id);
      if (o !== null) out.push({ offset: o, inclusiveEnd: false });
    }
    if (op.insert) out.push({ offset: resolveAnchor(fullDoc, { ref: op.insert.after, bias: "after" }), inclusiveEnd: true });
  } else if (op.op === "mark") {
    out.push({ offset: resolveAnchor(fullDoc, op.markOp.start), inclusiveEnd: false });
  } else if (op.op === "island") {
    const o = offsetOf(fullDoc, op.islandId);
    if (o !== null) out.push({ offset: o, inclusiveEnd: false });
  }
  return out;
};

// Owns one @zettel/editor per editable `[data-pos]` region under `pageEl` (region-doc.ts's
// EDITABLE_ROLES; non-editable regions like the dateline/h2 are skipped and stay read-only
// newsprint chrome). `getFullDoc` is the caller's single source of truth (Pin 5's dual
// representation: the caller keeps the FULL doc, each region editor holds only that region's
// record-native sub-doc) -- `onLocalTxn` is how a region's own commit reaches the caller so it
// can fold the txn back into the full doc.
export class RegionEditors {
  private readonly entries = new Map<string, Entry>(); // data-pos token (serializePositionId) -> entry

  constructor(
    private readonly pageEl: HTMLElement,
    private readonly getFullDoc: () => Doc,
    private readonly onLocalTxn: (t: Transaction) => void,
    private readonly agent: string,
  ) {}

  mountAll(): void {
    for (const el of this.pageEl.querySelectorAll<HTMLElement>("[data-pos]")) {
      const token = el.getAttribute("data-pos")!;
      const markerId = parsePositionId(token);
      const ex = extractRegion(this.getFullDoc(), markerId);
      if (!ex) continue; // non-editable region (dateline/h2/etc.) stays read-only
      el.innerHTML = "";
      const editor = createEditor({ agent: this.agent, doc: ex.subDoc, decorations: markDecorations });
      editor.mount(el);
      const entry: Entry = { editor, markerId, el, composing: false, queued: [] };
      editor.onCommit((txn) => this.onLocalTxn(txn));
      el.addEventListener("compositionstart", () => { entry.composing = true; });
      el.addEventListener("compositionend", () => {
        entry.composing = false;
        for (const t of entry.queued.splice(0)) entry.editor.applyExternal(t); // Pin 6: flush deferred remote txns
      });
      this.entries.set(token, entry);
    }
  }

  // Route a remote transaction to the ONE region editor whose block range contains it and
  // integrate it there. If the region is mid-IME-composition, the txn is queued and flushed on
  // `compositionend` instead (Pin 6) -- still counts as routed (`true`). `false` = unroutable:
  // either the txn touches NO mounted region's range (e.g. a cross-region structural op or a
  // brand-new block), or it touches MORE THAN ONE region (e.g. a remote gloss/comment creation
  // that both drops an island in the marginalia region and a mark anchor in the anchored block)
  // -- applying a multi-region txn to a single region editor would silently drop the ops meant
  // for the other region, so both cases fall back to the caller doing a full re-render.
  //
  // CALLER CONTRACT: the caller MUST fold every txn passed here into the full doc (the one
  // `getFullDoc` returns), in the same order, before/around this call -- `applyExternal` (see
  // below) advances only the region editor, not the full doc; routing of subsequent external
  // txns and the dual-representation invariant (Pin 5) depend on it.
  applyExternal(txn: Transaction): boolean {
    const entry = this.route(txn);
    if (!entry) return false;
    if (entry.composing) { entry.queued.push(txn); return true; }
    entry.editor.applyExternal(txn);
    return true;
  }

  // The focused region's selection, mapped to record offsets -- what `buildGloss` (record-
  // level, gloss-command.ts) needs for its `[from, to)`. `null` if no mounted region has both
  // DOM focus and a real (non-collapsed) resolvable selection.
  focusedRange(): { markerId: PositionId; from: number; to: number } | null {
    for (const entry of this.entries.values()) {
      const sel = entry.editor.selectionOffsets();
      if (sel && sel.to > sel.from && entry.el.contains(document.activeElement)) {
        const r = regionRange(this.getFullDoc(), entry.markerId, sel.from, sel.to);
        return { markerId: entry.markerId, ...r };
      }
    }
    return null;
  }

  // The region editor whose element currently holds DOM focus -- a collapsed caret counts,
  // unlike `focusedRange()` above (which needs a real, non-collapsed selection for gloss
  // creation). What the runhead undo/redo controls and Cmd-Z/Cmd-Shift-Z route to (the
  // editing-surface spec's Undo contract, Finding 3): per-region typing/mark edits undo
  // through the FOCUSED region's own History, never the record-level Store's.
  focusedEditor(): Editor | null {
    for (const entry of this.entries.values()) if (entry.el.contains(document.activeElement)) return entry.editor;
    return null;
  }

  destroyAll(): void {
    for (const entry of this.entries.values()) entry.editor.destroy();
    this.entries.clear();
  }

  // TEST/DEBUG ONLY: type into a region by its data-pos token -- the headless stand-in for a
  // real contenteditable keystroke, since jsdom has no native input pipeline to dispatch
  // through. Mirrors `Editor.type`'s own fallback (mount.ts's `insertText`): with no
  // resolvable DOM selection it appends at the region's live end.
  debugType(token: string, str: string): void {
    this.entries.get(token)?.editor.type(str);
  }

  // TEST/DEBUG ONLY: the region editor's own live sub-doc, for the Pin-5 dual-representation
  // assertion (re-extracting the region from the caller's full doc must equal this).
  debugRegionDoc(token: string): Doc | null {
    return this.entries.get(token)?.editor.doc ?? null;
  }

  // Re-extracts every mounted region's CURRENT record range from `fullDoc` on every call
  // (never cached at mountAll) so routing stays correct as earlier regions grow/shrink and
  // shift later ones' offsets. Collects EVERY region hit by ANY touched offset from ANY op in
  // `txn` (a txn is one atomic commit, and e.g. a remote gloss/comment creation can touch two
  // regions at once -- an island in the marginalia region plus a mark anchor in the anchored
  // block). Returns that region ONLY if it's the single region hit; zero or multiple hits both
  // return `undefined` so the caller falls back to a full re-render rather than risk applying
  // part of a multi-region txn to the wrong single editor.
  private route(txn: Transaction): Entry | undefined {
    const fullDoc = this.getFullDoc();
    const hits = new Set<Entry>();
    for (const op of txn.ops) {
      for (const touch of touchesOf(fullDoc, op)) {
        for (const entry of this.entries.values()) {
          const ex = extractRegion(fullDoc, entry.markerId);
          if (!ex) continue;
          const start = ex.recordStart;
          const end = start + (positionCount(ex.subDoc) - 1); // subDoc = [marker, ...text] -> len - 1
          const hit = touch.inclusiveEnd ? touch.offset >= start && touch.offset <= end : touch.offset >= start && touch.offset < end;
          if (hit) hits.add(entry);
        }
      }
    }
    return hits.size === 1 ? hits.values().next().value : undefined;
  }
}
