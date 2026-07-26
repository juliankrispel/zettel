import { createEditor, type Editor } from "@zettel/editor";
import {
  parsePositionId, offsetOf, resolveAnchor, positionCount, createAllocator,
  type Doc, type Transaction, type PositionId, type Op, type Allocator,
} from "@zettel/model";
import { extractRegion } from "./region-doc.ts";
import { markDecorations } from "./mark-decorations.ts";
import { glossTextAt, glossBodies, textIndexOf } from "./gloss-slips.ts";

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

// The DOM point (text node + intra-node offset) at plain-text index `textIndex` within `host`,
// walking `host`'s text nodes in document order. Past-the-end clamps to the host's own child-index
// end (a valid caret position). Used only by caret restoration after a re-render (Finding 2).
const domTextPoint = (host: HTMLElement, textIndex: number): { node: Node; k: number } | null => {
  let acc = 0;
  const wk = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
  for (let n = wk.nextNode(); n; n = wk.nextNode()) {
    const t = n as Text;
    if (acc + t.length >= textIndex) return { node: t, k: textIndex - acc };
    acc += t.length;
  }
  return { node: host, k: host.childNodes.length };
};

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

  // ONE shared, high-water-seeded Allocator for EVERY region editor (CRITICAL id-collision fix).
  // The editor's txn loop starts its default allocator at `agent`'s counter 1 and NEVER observes
  // the seed sub-doc -- so mounting a region under `agent === AGENT` (the record's own author)
  // would mint `AGENT:1` on the first keystroke, colliding with a position already live in the
  // AGENT-authored record (ids are map keys -> corrupted anchors/marks; the wire file `AGENT.1-...`
  // clashes). And N region editors each starting their OWN allocator at 1 would collide with each
  // other. Seeding ONE allocator to `seedCounter` (the full record's high-water next-counter for
  // AGENT -- doc-dir.ts's `nextCounterFor`) and sharing it across every `createEditor({ ..., alloc })`
  // draws all region edits from one monotonic counter space strictly ABOVE the record: no collision
  // with the record, none across regions.
  private readonly alloc: Allocator;

  constructor(
    private readonly pageEl: HTMLElement,
    private readonly getFullDoc: () => Doc,
    private readonly onLocalTxn: (t: Transaction) => void,
    private readonly agent: string,
    seedCounter: number,
  ) {
    this.alloc = createAllocator(agent, seedCounter);
  }

  mountAll(): void {
    for (const el of this.pageEl.querySelectorAll<HTMLElement>("[data-pos]")) {
      const token = el.getAttribute("data-pos")!;
      const markerId = parsePositionId(token);
      const ex = extractRegion(this.getFullDoc(), markerId);
      if (!ex) continue; // non-editable region (dateline/h2/etc.) stays read-only
      el.innerHTML = "";
      const editor = createEditor({ agent: this.agent, doc: ex.subDoc, decorations: markDecorations, alloc: this.alloc });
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

  // The region editor whose element currently holds DOM focus -- a collapsed caret counts.
  // What the runhead undo/redo controls and Cmd-Z/Cmd-Shift-Z route to (the editing-surface
  // spec's Undo contract, Finding 3): per-region typing/mark edits undo through the FOCUSED
  // region's own History, never the record-level Store's.
  //
  // Gloss/comment creation (Finding 1, RE-OPENED) does NOT consult DOM focus at all: both
  // resolve through `resolveSelectionRange`/`pointToRecordOffset` (selection-affordance.ts),
  // which map any DOM point straight off `[data-pos]` handles against the full doc, regardless
  // of whether a region editor happens to be focused. A method returning "the focused region's
  // selection" (there was one here, `focusedRange()`, keyed on `regionRange`) invites exactly
  // the bug this file's history already produced once: gating gloss creation on it silently
  // reintroduces the old refuse-with-a-flash-when-reading defect. It has been deleted rather
  // than merely left uncalled.
  focusedEditor(): Editor | null {
    for (const entry of this.entries.values()) if (entry.el.contains(document.activeElement)) return entry.editor;
    return null;
  }

  // The slip words behind a `.gloss` decoration span rendered INSIDE one of these editors —
  // the model-side half of gloss-slips.ts's delegated engine (see its doc comment for why the
  // words cannot ride on the decoration itself). Resolved at event time, so an edit to the
  // gloss's body shows through on the next hover with no rebinding and no remount.
  //
  // A region sub-doc is [marker, ...text], so the span's plain-text index `t` within the region
  // element is model offset `t + 1` -- the same mapping `writeRegionSelection` uses inverted.
  glossTextForSpan(span: HTMLElement): string | undefined {
    for (const entry of this.entries.values()) {
      if (!entry.el.contains(span)) continue;
      const t = textIndexOf(entry.el, span);
      return t === null ? undefined : glossTextAt(entry.editor.doc, t + 1, glossBodies(this.getFullDoc()));
    }
    return undefined;
  }

  // Caret survival across a FULL re-render (Finding 2). renderPage does `destroyAll(); new
  // RegionEditors(...); mountAll()` on several paths that are NOT the editing region's own commit
  // -- a showDeleted toggle, and an unroutable/multi-region remote txn (e.g. a remote gloss/comment
  // landing) whose fallback is a whole-page re-render. The pre-Task textarea path had a
  // captureCaret/restoreCaret pair that was deleted with it; without a replacement, any such
  // re-render yanks focus out of the region the user is editing. `captureFocus()` (before
  // destroyAll) records the focused region's data-pos token + its editor's selection offsets;
  // `restoreFocus()` (after mountAll) re-focuses that same region and rewrites the selection.
  // `from < 0` marks "focused but no resolvable selection" -> restore focus only. Returns null
  // when no region is focused (a re-render triggered while the user is elsewhere leaves focus be).
  captureFocus(): { token: string; from: number; to: number } | null {
    for (const [token, entry] of this.entries) {
      if (!entry.el.contains(document.activeElement)) continue;
      const sel = entry.editor.selectionOffsets();
      return sel ? { token, from: sel.from, to: sel.to } : { token, from: -1, to: -1 };
    }
    return null;
  }

  restoreFocus(snap: { token: string; from: number; to: number } | null): void {
    if (!snap) return;
    const entry = this.entries.get(snap.token);
    if (!entry) return; // the focused region no longer exists after the re-render (e.g. its block was deleted)
    entry.el.focus();
    if (snap.from < 0) return; // focus-only restore: nothing resolvable to select
    this.writeRegionSelection(entry, snap.from, snap.to);
  }

  // Rewrite the live DOM selection inside a freshly-remounted region to the sub-doc model offsets
  // captured before the re-render. A region sub-doc is [marker, ...text]: model offset 0 is the
  // (unrendered) block marker, so a content model offset `o` maps to the region element's plain-
  // text index `o - 1`. Editable prose regions are plain-text (no inline islands), so a text-node
  // walk is an exact inverse. Everything is guarded -- a failed map/setRange leaves the DOM caret
  // wherever `focus()` already put it rather than throwing mid-render.
  private writeRegionSelection(entry: Entry, from: number, to: number): void {
    const a = domTextPoint(entry.el, Math.max(0, from - 1));
    const b = from === to ? a : domTextPoint(entry.el, Math.max(0, to - 1));
    if (!a || !b) return;
    const sel = window.getSelection();
    if (!sel) return;
    const r = document.createRange();
    try { r.setStart(a.node, a.k); r.setEnd(b.node, b.k); } catch { return; }
    sel.removeAllRanges();
    sel.addRange(r);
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
