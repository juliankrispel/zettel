// tools/newsprint/web/surfaces.ts
//
// WHAT A SURFACE MAY DO, and WHICH SURFACE A KEYSTROKE BELONGS TO.
//
// Before this module the newsprint page had one editable surface and three listeners bound on
// `document` with that editor captured in the closure (main.ts's heading chord, the vocabulary
// handler, the floating toolbar). The composer has been a real mounted editor since c39c931,
// which made those closures actively wrong rather than merely narrow: Cmd/Ctrl+Alt+1 pressed
// with the caret in the composer called setBlockType on the DOCUMENT. Two editable surfaces
// need routing, not capture.
//
// This module is PURE: it builds no DOM, constructs no editor, and registers no listener. It
// answers two questions -- "what may this surface do" and "whose keystroke is this" -- and
// nothing else. That is what makes it cheap to gate.
import type { Editor } from "@zettel/editor";
import type { MountCapabilities } from "@zettel/view-dom";

export type BlockFeature =
  | "heading" | "heading-2" | "heading-3"
  | "list" | "ordered-list" | "todo-list"
  | "blockquote" | "code-block";

export type MarkFeature = "bold" | "italic" | "code" | "link";

export interface SurfaceFeatures {
  readonly blocks: ReadonlySet<BlockFeature>;
  readonly marks: ReadonlySet<MarkFeature>;
  /** "Comment on selection" in the floating toolbar. */
  readonly comment: boolean;
  /** Paste/drop image ingest. */
  readonly image: boolean;
  /**
   * Whether this surface may hold NESTED structure -- a block with a parent.
   *
   * It sits beside `blocks` rather than inside it because it is not a block type: no entry in
   * `BlockFeature` can express "a list-item under a list-item", and an earlier draft that tried
   * (`blocks.has("indent")`) was VACUOUSLY false -- `indent` was never a member of that union, so
   * the assertion had no failure mode at all. A separate boolean has one.
   *
   * This is the newsprint-side ANSWER to a question view-dom asks in its own vocabulary. It is
   * not itself a gesture: `capabilitiesFor` below turns it into the plain booleans `mount` takes,
   * and mount closes the doors. Every door, not just the first one found.
   */
  readonly indent: boolean;
}

/**
 * The derivation the owner's ruling puts on THIS side of the boundary: newsprint reads its own
 * feature table and hands `mount` plain booleans. `packages/view-dom` predates `SurfaceFeatures`
 * and must never learn its name -- so the question stays here and only the answer travels down.
 *
 * ALL THREE capabilities come from `indent`, and that is the point rather than a shortcut. They
 * are three DOORS onto one property ("may this surface hold a parent?"): Tab builds a parent by
 * gesture, paste's block-context fold inherits one from wherever the caret happens to be standing,
 * and Enter's split fold turns a leaf blockquote into a container of paragraphs. A surface that
 * cannot keep a parent must have all three shut, and shutting them from one field is what stops
 * the next door from being missed the way the first two nearly were.
 *
 * Newsprint has ONE fact to state and states it once; mount keeps three options because it has
 * three branches to close, and no one guard has ever closed another's test.
 */
export const capabilitiesFor = (features: SurfaceFeatures): MountCapabilities => ({
  indent: features.indent,
  inheritBlockContextOnPaste: features.indent,
  inheritQuoteContextOnSplit: features.indent,
});

// `paragraph` is deliberately NOT a BlockFeature. Every surface has paragraphs; it is the
// ground state, not a grant. `setBlockType("paragraph")` is how any block is turned back into
// one, which is why the Pilcrow button and Cmd/Ctrl+Alt+0 are offered wherever ANY block
// feature is present rather than keyed to a feature of their own.
const ALL_BLOCKS: readonly BlockFeature[] = [
  "heading", "heading-2", "heading-3",
  "list", "ordered-list", "todo-list", "blockquote", "code-block",
];
const ALL_MARKS: readonly MarkFeature[] = ["bold", "italic", "code", "link"];

export const DOCUMENT_FEATURES: SurfaceFeatures = {
  blocks: new Set(ALL_BLOCKS),
  marks: new Set(ALL_MARKS),
  comment: true,
  image: true,
  // The document IS the record: whatever it can render, it can keep. Nesting included.
  indent: true,
};

// A REPLY CARRIES NO BLOCK VOCABULARY AT ALL, and that is a deliberate cut rather than an
// oversight -- the composer must advertise only what the record can keep.
//
// It briefly offered lists, ordered lists, todo lists, blockquotes and code blocks (owner's
// ruling 2026-08-06 excluded only headings). That shipped a lie in two acts: the input rule
// converted "- hello" into a real <ul> and showed the author a list, and the write path then
// flattened it back to the literal characters "- hello", because the reply format is
// `InlinePara[]` -- paragraphs with inline spans, and nothing else. Nobody chose that text.
//
// Compare the behaviour with the feature simply ABSENT: the rule is declined, `preventDefault`
// is never called, and the author's "- " survives as the characters they typed. That is honest.
// It is the same law as "absence refuses, never substitutes", applied to vocabulary instead of
// values -- a silently corrupting feature is strictly worse than a missing one.
//
// THE CUT IS TEMPORARY AND COUNTED, never quiet (ADR 021's shape): the gap is held by a
// `test.fail()` gate in tools/newsprint/e2e/composer-vocabulary.e2e.ts, which flips green the
// day the reply format can carry block types. These features return then, not by anyone
// remembering to bring them back.
//
// `comment` is false because a draft is not in the record yet, so there is nothing for a
// thread to anchor to. `image` is out of scope, not refused on principle.
export const REPLY_FEATURES: SurfaceFeatures = {
  blocks: new Set(),
  marks: new Set(ALL_MARKS),
  comment: false,
  image: false,
  // R-3: flat lists only. The reply format is a FLAT block sequence, so a nested block is
  // refused on the way in -- and a surface must never be able to build what its own Send would
  // refuse. That is `0b3d770`'s defect restated ("it gains the gestures, and the record cannot
  // hold the result"), and it is why this field is set here, one task BEFORE `blocks` opens.
  indent: false,
};

export interface RegisteredSurface {
  readonly host: HTMLElement;
  // A GETTER, never a captured value. The composer destroys and rebuilds its draft editor on
  // every thread switch (composer.ts's `replaceDraft`); a captured Editor would keep answering
  // with the destroyed one, and the failure would be silent.
  editor(): Editor | null;
  readonly features: SurfaceFeatures;
}

export interface SurfaceHandle {
  readonly id: string;
  unregister(): void;
}

/**
 * Stamped by `attachFloatingToolbar` on its shell, so focus that has legitimately LEFT the
 * host is still attributable to the surface it serves.
 *
 * This exists because of one specific door. The toolbar's buttons already refuse to take
 * focus (`IconButton` preventDefaults on mousedown, and `Button` spreads that through to the
 * DOM node), but the link form's `<input>` takes focus deliberately -- `attachFloatingToolbar`
 * focuses it on open, because a URL field the user cannot type into is not a URL field. The
 * shell is a SIBLING of the host, so a containment walk from that input finds no registered
 * surface and every chord issued while the link editor is open goes nowhere. Attributing the
 * shell is the fix; forbidding the focus move would break the feature.
 */
export const SURFACE_ATTR = "data-z-surface";

const registry = new Map<string, RegisteredSurface>();
let nextId = 0;

export const registerSurface = (surface: RegisteredSurface): SurfaceHandle => {
  const id = `surface-${++nextId}`;
  registry.set(id, surface);
  return { id, unregister: () => { registry.delete(id); } };
};

export const registeredSurfaceCount = (): number => registry.size;

/** Test-only: drop every registration, so one test's surfaces cannot answer another's lookup. */
export const resetSurfaceRegistry = (): void => { registry.clear(); };

// Walk UP from `node`. The first registered host encountered wins, which makes nesting
// innermost-wins without needing a second pass or a depth comparison.
//
// The SURFACE_ATTR branch is checked at each level too, and it is not redundant with
// containment: it is the only thing that answers for the toolbar shell, which is a sibling of
// the host rather than a descendant (see SURFACE_ATTR's own comment). A stamp naming a surface
// that has since unregistered falls through to the containment walk rather than resurrecting
// it -- a dead id must not become a live answer.
export const surfaceAt = (node: Node | null): RegisteredSurface | null => {
  let el: Element | null = node === null
    ? null
    : node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
  for (; el !== null; el = el.parentElement) {
    const stamped = el.getAttribute(SURFACE_ATTR);
    if (stamped !== null) {
      const bySt = registry.get(stamped);
      if (bySt !== undefined) return bySt;
    }
    for (const surface of registry.values()) if (surface.host === el) return surface;
  }
  return null;
};
