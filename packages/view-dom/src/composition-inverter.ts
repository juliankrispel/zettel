import { readingOf, type Allocator, type BlockInfo, type Doc, type Op, type PositionId, type Schema } from "@zettel/model";
import { blockModelTextOf, type TxnLoop } from "@zettel/editor-core";
import { blockTextOf } from "./block-text.js";
import { invertBlockText } from "./invert.js";
import { domPointToOffset, findBlock } from "./selection.js";
import { GROUP, NEAR } from "./groups.js";
import { elementsOf, inlineObjectElements, kidsOf, viewOwned, zid, type OffsetMap, type OffsetMapEntry } from "./render.js";
import type { CompositionGate } from "./composition.js";
import type { StaticRangeLike } from "./range.js";

export type Decline = "crossBlock" | "staleMap" | "bailed";

/** One entry of `MountHandle.divergence()`'s result. */
export type DivergenceEntry =
  | { readonly kind: "diverged"; readonly blockId: string; readonly domText: string; readonly modelText: string }
  | { readonly kind: "unchecked"; readonly blockId: string; readonly modelText: string };

/** Walks `el`'s live DOM subtree collecting inline leaves at `OffsetMapEntry.inlines` granularity. */
export const liveInlineLeaves = (el: HTMLElement, map: OffsetMap): Node[] => {
  const out: Node[] = [];
  const walk = (node: Node): void => {
    if (viewOwned.has(node) || (node !== el && node instanceof HTMLElement && map.blocks.has(node))) return;
    if ((node instanceof HTMLElement && node.hasAttribute("data-z-island")) || inlineObjectElements.has(node)) { out.push(node); return; }
    if (node.nodeType === Node.TEXT_NODE) { out.push(node); return; }
    for (const child of kidsOf(node)) walk(child);
  };
  walk(el);
  return out;
};

/** True when `entry`'s recorded inline node identities no longer match `el`'s live inline leaves
 *  (e.g. Gboard splitting a text node mid-composition). */
export const mapIsStaleFor = (el: HTMLElement, entry: OffsetMapEntry, map: OffsetMap): boolean => {
  const live = liveInlineLeaves(el, map);
  if (live.length !== entry.inlines.length) return true;
  for (let i = 0; i < live.length; i++) if (live[i] !== entry.inlines[i]!.node) return true;
  return false;
};

/** Compares live DOM block text against model block text across every block in `map`. */
export const computeDivergence = (doc: Doc, map: OffsetMap): DivergenceEntry[] => {
  const out: DivergenceEntry[] = [];
  for (const [el, entry] of map.blocks) {
    const modelText = blockModelTextOf(doc, entry.markerId);
    if (modelText === null) continue;
    const blockId = el.getAttribute("data-z") ?? zid(entry.markerId);
    if (mapIsStaleFor(el, entry, map)) {
      out.push({ kind: "unchecked", blockId, modelText });
      continue;
    }
    const domText = blockTextOf(entry);
    if (domText !== modelText) {
      out.push({ kind: "diverged", blockId, domText, modelText });
    }
  }
  return out;
};

const blocksAt = (el: Element): Element[] =>
  el.hasAttribute(GROUP) || el.hasAttribute("data-z-shadow") ? elementsOf(el).flatMap(blocksAt) : el.hasAttribute("data-z") ? [el] : [];

export const blocksUnder = (el: Element): Element[] => elementsOf(el).flatMap(blocksAt);

/** Shared mount-wide MutationObserver + escape/composition mutation tracker + zero-block backstop. */
export interface EscapeTracker {
  readonly observer: MutationObserver;
  getDrift(): number;
  bumpDrift(): void;
  getEscapes(): number;
  getComposedMutations(): number;
  addComposedMutations(n: number): void;
  getCrossBlockDeclines(): number;
  getStaleMapDeclines(): number;
  countDecline(d: Decline): void;
  readonly dirtiedDuringComposition: Set<string>;
  readonly enterDeclines: Set<Decline>;
  clearCompositionEvidence(): void;
  dataZKeyOf(node: Node): string | null;
  setRepair(fn: (removedKeys: readonly string[]) => void): void;
  observe(): void;
  disconnect(): void;
}

export const createEscapeTracker = (
  rootEl: HTMLElement,
  getGate: () => CompositionGate,
  onBail: () => void,
): EscapeTracker => {
  let escapes = 0;
  let composedMutations = 0;
  let crossBlockDeclines = 0;
  let staleMapDeclines = 0;
  let drift = 0;
  let repairEscapedRemoval: ((removedKeys: readonly string[]) => void) | null = null;
  const dirtiedDuringComposition = new Set<string>();
  const enterDeclines = new Set<Decline>();

  const dataZKeyOf = (node: Node): string | null => {
    let cur: Node | null = node;
    while (cur !== null && cur !== rootEl) {
      if (cur instanceof Element) {
        const key = cur.getAttribute("data-z");
        if (key !== null) return key;
      }
      cur = cur.parentNode;
    }
    return null;
  };

  const countDecline = (d: Decline): void => {
    if (d === "crossBlock") crossBlockDeclines++;
    else if (d === "staleMap") staleMapDeclines++;
    else onBail();
  };

  const ownedKeysRemovedBy = (muts: readonly MutationRecord[]): readonly string[] => {
    const keys: string[] = [];
    for (const m of muts) {
      for (const node of m.removedNodes) {
        if (node instanceof Element) for (const el of blocksAt(node)) keys.push(el.getAttribute("data-z")!);
      }
    }
    return keys;
  };

  const observer = new MutationObserver((all) => {
    const muts = all.filter((m) => m.attributeName !== NEAR);
    if (muts.length === 0) return;
    if (muts.some((m) => m.type === "childList")) drift++;
    if (getGate().composing()) {
      composedMutations += muts.length;
      for (const m of muts) {
        const key = dataZKeyOf(m.target);
        if (key !== null) dirtiedDuringComposition.add(key);
      }
      return;
    }
    escapes += muts.length;
    const removedKeys = ownedKeysRemovedBy(muts);
    if (removedKeys.length > 0 && repairEscapedRemoval !== null) {
      repairEscapedRemoval(removedKeys);
    }
  });

  return {
    observer,
    getDrift: () => drift,
    bumpDrift: () => { drift++; },
    getEscapes: () => escapes,
    getComposedMutations: () => composedMutations,
    addComposedMutations: (n) => { composedMutations += n; },
    getCrossBlockDeclines: () => crossBlockDeclines,
    getStaleMapDeclines: () => staleMapDeclines,
    countDecline,
    dirtiedDuringComposition,
    enterDeclines,
    clearCompositionEvidence: () => {
      dirtiedDuringComposition.clear();
      enterDeclines.clear();
    },
    dataZKeyOf,
    setRepair: (fn) => { repairEscapedRemoval = fn; },
    observe: () => { observer.observe(rootEl, { childList: true, subtree: true, characterData: true, attributes: true }); },
    disconnect: () => { observer.disconnect(); },
  };
};

/** Per-binding IME composition inverter: diffs composed DOM text against model text at
 *  compositionend (or Enter-during-composition) and commits the net effect as one undo unit. */
export interface CompositionInverter {
  caretInProse(): boolean;
  onCompositionStart(event: CompositionEvent): void;
  onCompositionEnd(event: CompositionEvent): void;
  flushComposition(): true | Decline;
  endComposition(): void;
  divergence(): DivergenceEntry[];
}

export interface CompositionInverterDeps {
  readonly getDoc: () => Doc;
  readonly getMap: () => OffsetMap;
  readonly schema: Schema;
  readonly alloc: Allocator;
  readonly loop: TxnLoop;
  readonly tracker: EscapeTracker;
  readonly getGate: () => CompositionGate;
  readonly readSelectionRange: () => StaticRangeLike | null;
  readonly isViewOwnedEvent: (target: EventTarget | null) => boolean;
  readonly infoForMarker: (id: PositionId, doc?: Doc) => BlockInfo | null;
  readonly commitOps: (ops: readonly Op[], caretAfter: number) => boolean;
}

export const createCompositionInverter = (deps: CompositionInverterDeps): CompositionInverter => {
  const { getDoc, getMap, schema, alloc, loop, tracker, getGate } = deps;

  const caretInProse = (): boolean => {
    const sel = deps.readSelectionRange();
    if (sel === null) return false;
    let markerId: PositionId;
    try {
      markerId = findBlock(getMap(), sel.startContainer).entry.markerId;
    } catch {
      return false;
    }
    const type = deps.infoForMarker(markerId)?.type;
    return type !== undefined && schema.block(type)?.multiline !== true;
  };

  const endComposition = (): void => {
    tracker.clearCompositionEvidence();
    getGate().end();
  };

  const flushComposition = (): true | Decline => {
    const records = tracker.observer.takeRecords();
    tracker.addComposedMutations(records.length);
    if (records.some((m) => m.type === "childList")) tracker.bumpDrift();

    for (const record of records) {
      const key = tracker.dataZKeyOf(record.target);
      if (key !== null) tracker.dirtiedDuringComposition.add(key);
    }
    if (tracker.dirtiedDuringComposition.size > 1) return "crossBlock";

    const sel = deps.readSelectionRange();
    if (sel === null) return "bailed";

    const map = getMap();
    let resolved: { el: HTMLElement; entry: OffsetMapEntry } | null = null;
    try {
      resolved = findBlock(map, sel.startContainer);
    } catch {
      resolved = null;
    }
    if (resolved === null) return "crossBlock";
    const { el, entry } = resolved;

    if (tracker.dirtiedDuringComposition.size === 1 && !tracker.dirtiedDuringComposition.has(el.getAttribute("data-z") ?? "")) {
      return "crossBlock";
    }
    if (mapIsStaleFor(el, entry, map)) return "staleMap";

    const doc = getDoc();
    let caretOffset: number;
    try {
      caretOffset = domPointToOffset(doc, map, sel.startContainer, sel.startOffset);
    } catch {
      return "bailed";
    }

    const domText = blockTextOf(entry);
    const span = readingOf(doc).blockSpan(entry.markerId);
    const modelText = span === null ? null : blockModelTextOf(doc, entry.markerId);
    if (span === null || modelText === null) return "bailed";

    const ops = invertBlockText(doc, alloc, span.contentStart, modelText, domText);
    if (ops !== null) {
      loop.runExclusive(() => { deps.commitOps(ops, caretOffset); });
    }
    return true;
  };

  const onCompositionStart = (event: CompositionEvent): void => {
    if (deps.isViewOwnedEvent(event.target)) return;
    if (!getGate().composing()) tracker.dirtiedDuringComposition.clear();
    getGate().start();
  };

  const onCompositionEnd = (event: CompositionEvent): void => {
    if (deps.isViewOwnedEvent(event.target)) return;
    const flush = flushComposition();
    if (flush !== true && !tracker.enterDeclines.has(flush)) tracker.countDecline(flush);
    endComposition();
  };

  return {
    caretInProse,
    onCompositionStart,
    onCompositionEnd,
    flushComposition,
    endComposition,
    divergence: () => computeDivergence(getDoc(), getMap()),
  };
};
