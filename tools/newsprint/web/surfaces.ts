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
import type { ReplyBlockKind } from "@zettel/marginalia";

export type BlockFeature =
  | "heading" | "heading-2" | "heading-3"
  | "list" | "ordered-list" | "todo-list"
  | "blockquote" | "code-block" | "details";

export type MarkFeature = "bold" | "italic" | "underline" | "strikethrough" | "code" | "link";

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
 * The three structural capabilities come from `indent`, and that is the point rather than a shortcut. They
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
  markdownHeadings: features.blocks.has("heading"),
  markdownImages: features.image,
  nestedMarkdown: features.indent,
});

// `paragraph` is deliberately NOT a BlockFeature. Every surface has paragraphs; it is the
// ground state, not a grant. `setBlockType("paragraph")` is how any block is turned back into
// one, which is why the Pilcrow button and Cmd/Ctrl+Alt+0 are offered wherever ANY block
// feature is present rather than keyed to a feature of their own.
const ALL_BLOCKS: readonly BlockFeature[] = [
  "heading", "heading-2", "heading-3",
  "list", "ordered-list", "todo-list", "blockquote", "code-block", "details",
];
const ALL_MARKS: readonly MarkFeature[] = ["bold", "italic", "underline", "strikethrough", "code", "link"];

export const DOCUMENT_FEATURES: SurfaceFeatures = {
  blocks: new Set(ALL_BLOCKS),
  marks: new Set(ALL_MARKS),
  comment: true,
  image: true,
  // The document IS the record: whatever it can render, it can keep. Nesting included.
  indent: true,
};

// THE MAPPING FROM UI GESTURE TO RECORD BLOCK, written down ONCE so `REPLY_FEATURES.blocks`
// (this file's UI vocabulary) and `ReplyBlockKind` (`@zettel/marginalia`'s Task 1, the RECORD
// vocabulary) cannot drift into two hand-maintained literals that happen to agree.
//
// They are not the same words for the same things -- a UI feature names a GESTURE SET
// ("offer the bulleted-list toolbar button and the '- ' input rule"), a record kind names ONE
// BLOCK the format can actually hold. Do not "unify" them into a single enum: `code-block` is a
// feature you can turn a paragraph INTO from several entry points, `code` is the one shape that
// results. This constant is the mapping, not a merger -- and `REPLY_FEATURES.blocks` below is
// its `Object.keys`, so "re-derived from the format" is a mechanical fact about this file rather
// than a claim that has to be checked by eye against `comments.ts`.
// The VALUES are `Exclude<ReplyBlockKind, "paragraph">`, not bare `ReplyBlockKind`: paragraph is
// the ground state of a reply block, not something a toolbar button turns a block INTO, so a
// mapping that named it would be a UI gesture pointing at the absence of one. The exclusion is
// derived from the record's own vocabulary (`REPLY_BLOCK_KINDS`), so it tracks a rename.
export const BLOCK_FEATURE_TO_REPLY_KIND: Readonly<Record<
  "heading" | "heading-2" | "heading-3" | "list" | "ordered-list" | "todo-list" | "blockquote" | "code-block",
  Exclude<ReplyBlockKind, "paragraph">
>> = {
  "heading": "heading",
  "heading-2": "heading-2",
  "heading-3": "heading-3",
  "list": "list-item",
  "ordered-list": "ordered-list-item",
  "todo-list": "task-list-item",
  "blockquote": "blockquote",
  "code-block": "code",
};

// A REPLY'S BLOCK VOCABULARY IS A READING OF WHAT THE FORMAT ACCEPTS, not a judgement about
// what a composer should offer. That distinction is the whole point: REPLY_FEATURES was first
// written as a guess (0b3d770 -- "it gains the gestures, and the record cannot hold the
// result"), and the 2026-08-07 slice made the guess unnecessary. `buildReplyRich` (Task 1) takes
// `InlinePara.kind: ReplyBlockKind`, so every block `BLOCK_FEATURE_TO_REPLY_KIND` names above is
// one the record can actually keep -- the set below is that mapping's domain, nothing more.
//
// R-1 originally excluded headings as outline vocabulary; images were out as scope.
// Reversed by the owner, Julian, 2026-09-10: "almost full parity would be good with the
// exception of nesting, no collapsibles or nested lists". H1-H3 and asset figures are now in.
//
// R-3: flat lists only in v1. Tab-to-indent is absent rather than declined-with-a-message --
// honest by absence. Nested input through the CLI refuses; see client-core's parseMarkdownToParas.
//
// `comment` is false because a draft is not in the record yet, so there is nothing for a
// thread to anchor to. Images now use the document's asset-backed figure islands.
export const REPLY_FEATURES: SurfaceFeatures = {
  blocks: new Set(Object.keys(BLOCK_FEATURE_TO_REPLY_KIND) as BlockFeature[]),
  marks: new Set(ALL_MARKS),
  comment: false,
  image: true,
  // R-3: flat lists only. The reply format is a FLAT block sequence, so a nested block is
  // refused on the way in -- and a surface must never be able to build what its own Send would
  // refuse. That is `0b3d770`'s defect restated ("it gains the gestures, and the record cannot
  // hold the result"), and it is why this field stays false here even though `blocks` is now
  // open: granting a block type is not granting nesting. Task 9's doors
  // (composer-doors.test.ts, turn-editor-doors.test.ts) are what keep that true under the
  // opened vocabulary; Task 10's own proof of the same fact sits beside them.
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
