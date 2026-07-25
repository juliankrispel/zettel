import { offsetOf, parsePositionId, type Doc } from "@zettel/model";

// Pulled out of main.ts (mirrors rail.ts/panel.ts's own extraction) so BOTH the DOM<->record
// mapping and the floating selection affordance are pure, DOM-only code a test file can
// exercise headless -- main.ts has import-time side effects (butler fetch, `$("id")` lookups)
// that make it un-importable in a test.
//
// Finding 1 (RE-OPENED): the old code showed independent #commentBtn/#glossBtn on every
// `selectionchange` (continuous mid-drag), and glossBtn.onclick REQUIRED a focused region
// editor's own selection (region-editors.ts's `focusedRange()`, since deleted -- it had no
// other caller) -- so a selection made while reading (no focused region editor) showed a
// button that refused with a flash. `resolveSelectionRange` below is the ONE mapping path both
// Comment and Gloss creation now share (wired through selection-actions.ts's
// `createSelectionActions`); its signature has no `regions`/focused-range parameter at all, so
// gloss creation structurally cannot gate on one.

// nearest `[data-pos]` ancestor span for a DOM node/text-node.
export const spanOf = (node: Node): HTMLElement | null =>
  (node.nodeType === 3 ? node.parentElement : (node as HTMLElement))?.closest("[data-pos]") ?? null;

// the live offset just after a block's marker (its content start), from the data-pos handle.
export const contentStartOf = (doc: Doc, span: HTMLElement): number | null => {
  const off = offsetOf(doc, parsePositionId(span.getAttribute("data-pos")!));
  return off === null ? null : off + 1;
};

// a DOM (text node, intra-node offset) point -> its record offset, via the nearest data-pos
// span's content start (mirrors main.ts's old private `pointToRecordOffset`, now doc-parameterized
// instead of closing over a module-level `client`).
export const pointToRecordOffset = (doc: Doc, node: Node, k: number): number | null => {
  const span = spanOf(node);
  if (!span) return null;
  const start = contentStartOf(doc, span);
  if (start === null) return null;
  let acc = 0;
  const wk = document.createTreeWalker(span, NodeFilter.SHOW_TEXT);
  for (let n = wk.nextNode(); n; n = wk.nextNode()) {
    if (n === node) return start + acc + k;
    acc += (n as Text).length;
  }
  return start + acc; // caret at block end
};

export type ResolvedRange = { readonly from: number; readonly to: number };
export type RangeResolution = ResolvedRange | { readonly error: string };

// Requirement B: resolve ANY DOM Range to record `[from, to)` offsets -- the single path both
// Comment and Gloss creation call, once, regardless of which action the user picks. Clamped to
// a single addressable block (mirrors the old comment-only clamp: `spanOf(start) === spanOf(end)`).
export const resolveSelectionRange = (doc: Doc, range: Range): RangeResolution => {
  const startSpan = spanOf(range.startContainer), endSpan = spanOf(range.endContainer);
  if (!startSpan || !endSpan) return { error: "select some text" };
  if (startSpan !== endSpan) return { error: "selection must stay within one block" };
  const a = pointToRecordOffset(doc, range.startContainer, range.startOffset);
  const b = pointToRecordOffset(doc, range.endContainer, range.endOffset);
  if (a === null || b === null || a === b) return { error: "select some text" };
  return a < b ? { from: a, to: b } : { from: b, to: a };
};

export interface SelectionAffordanceHandlers {
  readonly onComment: (range: Range) => void;
  readonly onGloss: (range: Range) => void;
}

export interface SelectionAffordance {
  readonly el: HTMLElement;
  hide(): void;
}

// Requirement A: ONE floating affordance, slip-styled (`.slip.selection-affordance`, so it
// picks up the existing `.slip` palette in index.html's `<style>` and reads as the slips'
// family rather than browser chrome), offering Comment | Gloss as quiet small-caps text-actions
// (`.text-action`, index.html styles it like the old `#commentBtn`/`#glossBtn` rules it replaces).
//
// Trigger: shown on **mouseup** over a real (non-collapsed) selection whose start resolves
// inside an addressable span under `pageEl` (`isAddressable`) -- NOT on every `selectionchange`
// (that fires continuously mid-drag). `selectionchange` is wired ONLY to hide it once the
// selection collapses. A keyboard selection (Shift+arrows) also shows it, cheaply, on `keyup`.
// Escape and either action hide it too.
export const mountSelectionAffordance = (
  pageEl: HTMLElement,
  isAddressable: (node: Node) => boolean,
  handlers: SelectionAffordanceHandlers,
): SelectionAffordance => {
  const el = document.createElement("div");
  el.className = "slip selection-affordance";
  el.hidden = true;

  const comment = document.createElement("button");
  comment.className = "text-action";
  comment.textContent = "Comment";
  const gloss = document.createElement("button");
  gloss.className = "text-action";
  gloss.textContent = "Gloss";
  el.append(comment, gloss);

  const currentRange = (): Range | null => {
    const sel = getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
    const r = sel.getRangeAt(0);
    if (!pageEl.contains(r.commonAncestorContainer) || !isAddressable(r.startContainer)) return null;
    return r;
  };

  const hide = (): void => { el.hidden = true; };

  const show = (): void => {
    const r = currentRange();
    if (!r) { hide(); return; }
    // Positioning is best-effort: jsdom's Range has no `getBoundingClientRect` at all (no
    // layout engine), so a headless test exercising show/hide never gets real coordinates --
    // that must not stop the affordance from actually SHOWING (the door itself), only from
    // being precisely placed.
    const rect = r.getBoundingClientRect?.();
    if (rect) {
      el.style.position = "absolute";
      el.style.left = `${rect.left + scrollX}px`;
      el.style.top = `${rect.bottom + scrollY + 4}px`;
    }
    el.hidden = false;
  };

  comment.onclick = () => { const r = currentRange(); hide(); if (r) handlers.onComment(r); };
  gloss.onclick = () => { const r = currentRange(); hide(); if (r) handlers.onGloss(r); };

  document.addEventListener("mouseup", (e) => { if (!el.contains(e.target as Node)) show(); });
  document.addEventListener("keyup", (e) => { if (e.shiftKey && e.key.startsWith("Arrow")) show(); });
  document.addEventListener("selectionchange", () => { if (getSelection()?.isCollapsed !== false) hide(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") hide(); });

  return { el, hide };
};
