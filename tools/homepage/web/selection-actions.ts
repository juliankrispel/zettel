import type { Doc, Transaction, Allocator } from "@zettel/model";
import { buildGloss } from "./gloss-command.ts";
import { resolveSelectionRange } from "./selection-affordance.ts";

// Pulled out of main.ts's selection-affordance handlers (mirrors rail.ts/panel.ts/
// selection-affordance.ts's own extraction) so the comment/gloss action WIRING itself -- not
// just `resolveSelectionRange`'s mapping -- is testable headless. Finding (review of 5a69c68):
// the historical bug lived exactly here, in the handler that decides whether to gate on a
// focused region before calling `resolveSelectionRange`; no test importing only
// `selection-affordance.ts` can catch a gate re-added at this layer, because that layer never
// existed as an importable module before now. `main.ts` has import-time side effects (butler
// fetch, `$("id")` lookups) that make it un-importable in a test, so `main.ts` itself can never
// be the pinned surface.
//
// `SelectionActionDeps` deliberately has NO focus/region/editor member of any kind -- gloss
// creation is RECORD-LEVEL (the gloss island lives in the marginalia region, no single block's
// sub-doc contains it; buildGloss/gloss-command.ts), so a focused region editor is simply not
// an input to this decision. Because the type has no such member, a gate like the historical
// `const gate = regions?.focusedRange(); if (!gate) { flash(...); return; }` cannot be written
// inside `createSelectionActions` at all -- there is nothing to gate on.
export interface SelectionActionDeps {
  readonly getDoc: () => Doc;
  readonly agent: string;
  readonly alloc: () => Allocator;
  // Fold an already-built gloss transaction into the full doc + wire (main.ts:
  // `post(client.commitLocal(txn))`).
  readonly commitGloss: (txn: Transaction) => void;
  // File a comment thread over [from, to) and report its handle (main.ts: `client.comment(...)`
  // -> post + `activeHandle`).
  readonly comment: (from: number, to: number) => string;
  // Open the just-created gloss's panel in edit mode, focused (main.ts: `panelHandle`/
  // `activeHandle`/`focusGlossHandle` + `renderPage`).
  readonly openGlossForEditing: (handle: string) => void;
  readonly flash: (msg: string) => void;
  readonly clearSelection: () => void;
}

export interface SelectionActions {
  readonly onComment: (range: Range) => void;
  readonly onGloss: (range: Range) => void;
}

// Requirement B (Finding 1): BOTH actions resolve the same DOM Range through the SAME path --
// `resolveSelectionRange` -- once, regardless of which the user picked. Preserves the pre-
// extraction behaviour exactly: single-block clamp + honest flash messages (both live inside
// `resolveSelectionRange`), an empty gloss body, and the comment path unchanged.
export const createSelectionActions = (deps: SelectionActionDeps): SelectionActions => ({
  onComment: (range) => {
    const res = resolveSelectionRange(deps.getDoc(), range);
    if ("error" in res) { deps.flash(res.error); return; }
    deps.comment(res.from, res.to);
    deps.clearSelection();
  },
  onGloss: (range) => {
    const res = resolveSelectionRange(deps.getDoc(), range);
    if ("error" in res) { deps.flash(res.error); return; }
    // Requirement C: created with an EMPTY body (never the old placeholder filler text) --
    // `buildGloss`'s slip param feeds straight into `glossBody` (gloss-command.ts), which
    // already omits the text run entirely when `slip` is "".
    const { txn, handle } = buildGloss(deps.getDoc(), deps.agent, deps.alloc(), res.from, res.to, "");
    deps.commitGloss(txn);
    deps.openGlossForEditing(handle);
    deps.clearSelection();
  },
});
