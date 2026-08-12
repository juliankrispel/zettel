import type { Doc, PositionId } from "@zettel/model";
import type { OffsetMapEntry } from "./render.js";

// THE ONE READER for block text. Block text and the production caret reader
// (`domPointToOffset`, selection.ts) both derive from the SAME `inlines` mapping render.ts
// builds, so the two reads cannot disagree about what "offset in this block" means.
//
// This module used to ALSO export the caret half directly (`blockCaretOffset`, a same-module
// walker over `entry.inlines`). Task 5 (gboard-composition) retired it: it refuses a caret
// addressed to a mark wrapper, to the block element itself, or to a container block --
// exactly the DOM shapes a real caret lands on at a composition boundary (Gboard ends
// compositions at word boundaries, and word boundaries are where marks live), where a refusal
// is not a safe decline (composed text never reaches the model, lost on the next reconcile).
// `domPointToOffset` is the ONE caret reader now -- it sums this same `inlines`/`len`
// accounting for the cases this module's walker handled, and additionally resolves the three
// it didn't. The retired walker survives ONLY as a non-exported test-side oracle in
// selection.test.ts, asserting `domPointToOffset` still agrees with it wherever it CAN answer.
//
// This is not a stylistic preference. Reading text one way and the caret another is how you
// get the half-safe failure: the text lands correctly while the caret teleports, which is
// harder to diagnose than either wholly-right or wholly-wrong. If you need a third thing
// measured in block space, add it HERE rather than walking the DOM again.
//
// Never use el.textContent for either job: it reaches into nested child blocks (an <li>'s
// nested <ul> is a DIFFERENT block whose text is not this one's), while `inlines` lists only
// the inlines this block actually owns.

// A placeholder-object-replacement character standing in for one opaque model position, used
// below for any inline whose DOM node is not itself the text (an island's shell element --
// see PLACEHOLDER_LEN's comment). Matches render.ts's own generic-placeholder text
// (captureInline's `target = inl.kind === "text" ? inl.text : "￼"`).
const OBJECT_REPLACEMENT = "￼";

// render.ts's captureInline records EITHER a Text node (for a `text` run, or the generic
// tracer placeholder for an inline-object with no view facet -- both cases keep
// `node.data`/`len` equal to each other by construction, render.ts:246-247) OR, for an island
// WITH a registered view facet (render.ts:216-242), that island's own rendered shell element
// (e.g. a table island's `<table>`) with `len: 1` -- "ONE opaque inline position, same as a
// live island offset" (render.ts:238). That shell's DOM textContent is the concatenation of
// everything rendered inside it (every cell of the table), which has nothing to do with the
// ONE model position it occupies -- selection.ts already treats this same shell element as
// opaque for exactly this reason (selection.ts:147-157, "Opaque islands are recorded as their
// shell element with len=1").
//
// blockTextOf must therefore NOT read `node.textContent` for an island shell: doing so would
// make this reader disagree with `domPointToOffset`'s `len`-based accumulation (selection.ts)
// whenever a block contains an island followed by more text -- blockTextOf's output would be
// longer than domPointToOffset expects, so an offset it computed for a later inline would
// point past the wrong character in blockTextOf's own string. That is the exact "text right,
// caret teleports" failure this module exists to prevent, reintroduced between the two
// readers instead of within one. A Text node is the only node kind whose textContent is
// guaranteed (by render.ts's construction) to equal `len`; anything else contributes exactly
// `len` placeholder characters.
export const blockTextOf = (entry: OffsetMapEntry): string => {
  let out = "";
  for (const inline of entry.inlines) {
    out += inline.node.nodeType === Node.TEXT_NODE
      ? (inline.node.textContent ?? "")
      : OBJECT_REPLACEMENT.repeat(inline.len);
  }
  return out;
};

// THE MODEL-SIDE HALF of the same reader. `blockTextOf` reads the DOM in DOM-derived-but-
// MODEL-OFFSET space (a placeholder char per opaque position, never raw textContent -- see
// above); this reads the Doc directly in that SAME model-offset space, so a caller diffing
// DOM text against model text is comparing two strings that mean the same thing position-for-
// position. `spanFrom`'s `BlockSpan.text` (reading.ts:523-558) does NOT mean the same thing --
// its own comment says "islands / inline-objects occupy an offset but contribute no text", so
// its text is TEXT-RUN-ONLY space: an island shifts every later hunk offset in that space by
// one position short of where it actually lives (measured: `materialize(doc)` of
// `[marker][text "ab"][island][text "c"]` is " ab￼c" -- 'c' sits at offset 4 -- while
// `spanFrom`'s text is "abc", where 'c' sits at index 2). Diffing DOM text against
// `BlockSpan.text` would silently misplace every splice in a block that follows an island.
// This function exists so nothing downstream is tempted to use `BlockSpan.text` for that job.
//
// Mirrors `spanFrom`'s own block-boundary walk (reading.ts:523-558) exactly -- same liveness
// checks, same "walk runsFrom(markerId) until the NEXT marker" boundary -- with one
// deliberate difference: where `spanFrom` accumulates ONLY `r.kind === "text"` runs (text-run
// space), this accumulates ONE character (text verbatim, or one `OBJECT_REPLACEMENT` per
// island/inline-object) per model position, matching `materialize`'s own per-run mapping
// (`doc.ts:26`: text -> its text, marker -> " ", everything else -> "￼") minus the marker
// itself (a block's OWN marker is the walk's starting boundary, not part of its content, same
// as `spanFrom`).
//
// Returns null in exactly the two cases `spanFrom` does: `markerId` was never seen
// (`doc.store.offsetOf` returns null), or it names a DELETED marker (a tombstoned marker has
// no block of its own to report text for) -- a refusal, not an empty-string default, so a
// caller cannot mistake "no such block" for "an empty block".
//
// COST CLASS: O(block) -- arrives via `doc.store.runsFrom`, never scans the record (never
// `doc.store.runs()`, which is one of the banned whole-record names inside this fenced
// directory -- scripts/whole-record-allowlist.ts). Also never calls `materialize(doc)`: that
// is an O(record) read, and the composition-boundary caller (Task 5's `onCompositionEnd`)
// runs this once per IME composition end, not once per keystroke, but still pays only for the
// one block being diffed, not the whole document.
//
// SCOPE BOUNDARY -- LIVE positions only, deliberately. `if (r.deleted) continue` above skips
// every tombstone, same as `spanFrom`. That is NOT automatically the same space `blockTextOf`
// reads: under `project(doc, undefined, { showDeleted: true })`, `segment.ts:106-111` surfaces
// each deleted TEXT run as real struck-through inline nodes in the DOM, one node per character
// -- and `segment.ts:111` is explicit that "a tombstone advances NO live offset", i.e. those
// characters occupy no model position at all. Pair a `showDeleted` projection's DOM with THIS
// function and the two readers disagree by construction: `blockTextOf` would include the
// struck characters, this would not -- exactly the kind of reader disagreement a caller (an
// inverter diffing DOM text against model text) would misread as a real edit.
//
// Safe TODAY, and here is why rather than an assertion: `mount()` has no `showDeleted` option
// at all (the string appears nowhere in `packages/view-dom/src/mount.ts`), so no live,
// composable, caret-mapped surface can ever produce a `showDeleted` DOM in the first place.
// The only `showDeleted` consumer in this repo is a READ-ONLY track-changes panel
// (`packages/view-dom/demo/playground.ts:190-199`), which calls `render(doc, project(doc,
// undefined, { showDeleted: true }))` directly -- a separate, freshly-built render, never a
// `mount()` -- so no composition and no caret mapping ever runs against it, and these two
// readers are never asked to agree over it.
//
// Binding on future work: anyone adding a `showDeleted`-capable EDITING surface (a mount, not
// just a read-only render) must resolve this divergence before reusing `blockTextOf` and
// `blockModelTextOf` together against it. This module's own framing invites exactly that reuse
// ("if you need a third thing measured in block space, add it HERE"), so the invitation needs
// its boundary written down here too.
export const blockModelTextOf = (doc: Doc, markerId: PositionId): string | null => {
  const off = doc.store.offsetOf(markerId);
  if (off === null) return null; // never seen -- offsetOf's ONLY null case
  // offsetOf is NOT a liveness test: a deleted id still returns a live collapse point. Test
  // liveness explicitly, before the runsFrom walk below has a chance to skip past the dead
  // marker's own run (`if (r.deleted) continue`) and silently adopt the NEXT marker it meets.
  if (doc.store.isDeleted(markerId)) return null;
  let seenOwnMarker = false;
  let out = "";
  for (const r of doc.store.runsFrom(markerId)) {
    if (r.deleted) continue;
    if (r.kind === "marker") {
      if (seenOwnMarker) break; // the NEXT marker ends this block
      seenOwnMarker = true;
      continue;
    }
    if (!seenOwnMarker) return null; // arrived mid-run before our marker: not a block start
    out += r.kind === "text" ? r.text : OBJECT_REPLACEMENT;
  }
  if (!seenOwnMarker) return null;
  return out;
};
