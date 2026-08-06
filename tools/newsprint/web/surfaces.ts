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
}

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
};

// Owner's ruling, 2026-08-06: NO headings in a reply. A thread reply is prose and structure,
// never a titled section. `comment` is false because a draft is not in the record yet, so
// there is nothing for a thread to anchor to. `image` is out of scope for this slice, not
// refused on principle -- if it is wanted later it is one flag, not a redesign.
export const REPLY_FEATURES: SurfaceFeatures = {
  blocks: new Set(ALL_BLOCKS.filter((b) => !b.startsWith("heading"))),
  marks: new Set(ALL_MARKS),
  comment: false,
  image: false,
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
