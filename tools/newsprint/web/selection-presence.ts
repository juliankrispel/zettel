// Live co-typing presence: where every other seat's caret and selection are, drawn on THIS
// screen.
//
// PRESENCE IS EPHEMERAL AND IS NEVER RECORDED (`docs/agent-presence.md` § 5, the same fence
// docket 007 puts around selection). Nothing in this module writes a byte to the record, and
// nothing that arrives here is allowed to: a frame is per-session state carried in the butler's
// memory, it dies with the connection, and the record remembers what was said rather than who
// hovered. That is a privacy stance and a tombstone-budget stance, and it is not negotiable on
// either ground. It is restated here because this is the first presence work since the ruling.
//
// ---------------------------------------------------------------------------------------
// THE FRAME CARRIES NAMES, NOT POSITIONS.
//
// This layer predates the house laws and was written under none of them. Its first wire format
// carried `from`/`to` as **integers** -- offsets into the sender's document. An offset is not a
// location; it is a claim about a document VERSION, and the receiver always has a different one.
// Two field findings from Julian's two-window walk, both reproduced by construction in
// `presence-duel.test.ts`, are the same defect wearing two costumes:
//
//   * the clairvoyant cursor -- the sender types, its caret advances to the post-insert offset,
//     and the receiver (whose render is deferred behind an open composition, ADR 023's boundary
//     rule) resolves that number in the doc still on its screen. Measured: the caret landed on
//     the first character of the FOLLOWING BLOCK, a whole version ahead of the text it belongs
//     to.
//   * the ghost selection -- a stale frame's integers re-bind to whatever content later occupies
//     those positions. Measured: a peer's five-character selection came back painted over the
//     letter "e" of unrelated merged text after a local backspace, and snapped back over a
//     revived block on undo. Nothing cached it; the numbers simply meant something else.
//
// So an endpoint is named the way everything else in this codebase names a place: an `Anchor`
// (`packages/model/src/anchor.ts`) -- a position id plus a bias, ADR 013's reserved shape. A name
// survives every edit either seat makes, because it refers to a character rather than to a count
// of characters.
//
// WHY NOT `resolveAnchor`. The model's own resolver ends its unknown-ref branch with
// `return positionCount(doc)` -- a foreign ref resolves to the END of the document. That branch
// is correct where it lives (in-doc anchors and tombstones make it unreachable there, ADR 013),
// and it is exactly wrong here: presence is the one caller whose refs routinely come from a
// document version this screen has not rendered yet, and "fail to the end of the reader's
// document" is this bug with a different costume. `resolveOnScreen` below returns `null`
// instead, and a `null` endpoint paints nothing.
import { isDeleted, offsetOf, positionCount, anchorAt, pidEquals, type Anchor, type AnchorRef, type Doc } from "@zettel/model";
import type { Decoration } from "@zettel/projection";

// One frame per seat. `from`/`to` are names; `since` is the butler's claimed arrival time, used
// only for ordering the roster. There is no doc version on the frame ON PURPOSE -- a name does
// not need one, and carrying one would invite the receiver to guess at a doc it does not have.
export interface RemoteSelection {
  readonly seat: string;
  readonly from: Anchor;
  readonly to: Anchor;
  readonly since: number;
}

// SENDER SIDE. `doc` must be the doc the offsets were measured against -- `editor.doc`, which is
// the doc on the sender's own screen (ADR 023 deliberately leaves it behind the Store while a
// composition is open, and `selectionOffsets()` resolves against that same doc, so the pair is
// always self-consistent).
//
// Two naming rules, because a caret and a range want different things named:
//   * A CARET is named by the character it sits before. `.remote-caret` draws as an inset bar on
//     the LEFT edge of the character it decorates, so "before" is not a preference here, it is
//     the rendering's own reading of the anchor. It also degrades in the right direction: when
//     the sender types, the character AFTER its caret is one that already existed, so the
//     receiver can place the caret at a boundary it has actually rendered instead of guessing.
//   * A RANGE is named by its first and last SELECTED characters (`before` on the low end,
//     `after` on the high end). A range that names only what it covers can never be re-read as
//     covering something the sender did not select -- which is the ghost, stated as an invariant.
export const selectionFrame = (doc: Doc, from: number, to: number): { from: Anchor; to: Anchor } => {
  const lo = Math.min(from, to);
  const hi = Math.max(from, to);
  if (lo === hi) {
    const caret = anchorAt(doc, lo, "before");
    return { from: caret, to: caret };
  }
  return { from: anchorAt(doc, lo, "before"), to: anchorAt(doc, hi, "after") };
};

const parseAnchor = (value: unknown): Anchor | null => {
  if (value === null || typeof value !== "object") return null;
  const a = value as { ref?: unknown; bias?: unknown };
  if (a.bias !== "before" && a.bias !== "after") return null;
  if (a.ref === "doc-start" || a.ref === "doc-end") return { ref: a.ref, bias: a.bias };
  if (a.ref === null || typeof a.ref !== "object") return null;
  const ref = a.ref as { agent?: unknown; counter?: unknown };
  if (typeof ref.agent !== "string" || ref.agent === "") return null;
  if (typeof ref.counter !== "number" || !Number.isInteger(ref.counter) || ref.counter < 0) return null;
  return { ref: { agent: ref.agent, counter: ref.counter }, bias: a.bias };
};

// A malformed frame costs its own seat's cursor and nothing else -- the loader-quarantine
// posture (bar item 4), applied to the one channel where a hostile or stale peer can put
// arbitrary JSON on your screen.
export const parseRemoteSelections = (value: unknown): readonly RemoteSelection[] => {
  if (!Array.isArray(value)) return [];
  const out: RemoteSelection[] = [];
  for (const raw of value) {
    if (raw === null || typeof raw !== "object") continue;
    const s = raw as { seat?: unknown; from?: unknown; to?: unknown; since?: unknown };
    if (typeof s.seat !== "string" || s.seat === "") continue;
    if (typeof s.since !== "number" || !Number.isFinite(s.since)) continue;
    const from = parseAnchor(s.from);
    const to = parseAnchor(s.to);
    if (from === null || to === null) continue;
    out.push({ seat: s.seat, from, to, since: s.since });
  }
  return out;
};

// `AnchorRef` is `PositionId | "doc-start" | "doc-end"` -- a `PositionId` is an object
// (`{ agent, counter }`), and `parseAnchor` mints a fresh one on every parse, so `===` on two
// refs from two separate SSE payloads is a reference compare that never matches even when the
// agent+counter are identical. Route object refs through `pidEquals`; the two sentinel strings
// are still fine under `===` (string primitives).
const sameRef = (a: AnchorRef, b: AnchorRef): boolean =>
  typeof a === "string" || typeof b === "string" ? a === b : pidEquals(a, b);

const sameAnchor = (a: Anchor, b: Anchor): boolean =>
  a.bias === b.bias && sameRef(a.ref, b.ref);

// Frame-set equality for the ECHO GATE (main.ts's SSE `selection` handler). The butler
// broadcasts the whole roster to every client including the seat that just posted, so a seat
// moving its own caret receives a frame back. That frame changes nothing this screen renders --
// the seat's own entry is filtered out before it is used -- and refreshing on it reconciles the
// document under the user's live gesture.
//
// Compared BY VALUE over the fields that reach the paint (`seat`, both anchors), NOT by
// reference and NOT including `since`: the butler stamps `since` per claim, so a reference
// compare never matches and a `since` compare makes every frame look new, which would defeat
// the gate silently rather than loudly.
//
// ORDER-SENSITIVE, and that is the assumption to know (named in the final review, Minor 2):
// this is an index-wise comparison, not a set comparison. Two rosters holding the same frames in
// a different order compare as DIFFERENT. It relies on the butler emitting the roster in a
// stable order; if it ever reorders, the gate reports "changed" for a frame that paints
// identically. That direction is the safe one -- an extra refresh, itself now deferred to the
// composition boundary by `PeerRenderBoundary` -- so it is a stated assumption rather than a
// defect. Sort or key by `seat` before comparing if the roster's order ever stops being stable.
export const sameSelectionFrames = (
  a: readonly RemoteSelection[],
  b: readonly RemoteSelection[],
): boolean => {
  if (a.length !== b.length) return false;
  return a.every((x, i) => {
    const y = b[i]!;
    return x.seat === y.seat && sameAnchor(x.from, y.from) && sameAnchor(x.to, y.to);
  });
};

// RECEIVER SIDE. Resolve a name against the doc THIS SCREEN IS SHOWING -- the caller hands in
// the doc it is about to render, never the Store's head.
//
// `null` means: this screen has never seen that character. Under ADR 023 that is an ordinary,
// self-correcting state rather than an error -- the Store folded the sender's transaction, the
// render is waiting for a flush-safe boundary, and the very next render resolves the same name
// exactly. The one thing that must not happen in the meantime is inventing a position for it.
const resolveOnScreen = (doc: Doc, a: Anchor): number | null => {
  if (a.ref === "doc-start") return 0;
  if (a.ref === "doc-end") return positionCount(doc);
  const at = offsetOf(doc, a.ref);
  // NOT a liveness test: `offsetOf` returns null for "never seen", and a collapse point for a
  // tombstone. Deleted characters still HAVE a rendered boundary, so `isDeleted` below keeps a
  // caret sitting where the text it named used to be -- which is where the sender's caret is.
  if (at === null) return null;
  if (isDeleted(doc, a.ref)) return at;
  return a.bias === "after" ? at + 1 : at;
};

// THE DECORATION SET IS A PURE FUNCTION OF (doc on screen, latest frame per seat).
//
// Fully re-derived at every render: no incremental patching, no per-block memo, nothing keyed to
// a block that could outlive the frame that caused it. That is the law rather than an
// implementation note -- a presence highlight that can survive the selection it depicts is
// indistinguishable from a live one, which is ADR 021's silence in visual form. It also makes
// the disconnect case free: a seat that leaves stops appearing in the frame list, and its
// decorations cease to exist on the next paint because there is nowhere for them to persist.
export const remoteSelectionDecorations = (
  doc: Doc,
  selections: readonly RemoteSelection[],
  self: string,
): Decoration[] => {
  const liveLength = positionCount(doc);
  const out: Decoration[] = [];
  for (const s of selections) {
    if (s.seat === self) continue;
    const from = resolveOnScreen(doc, s.from);
    const to = resolveOnScreen(doc, s.to);
    // The sender is ahead of this screen. Draw nothing for them this pass rather than a caret
    // whose position is a guess -- it reappears, in the right place, on the render that folds
    // the transaction it belongs to.
    if (from === null || to === null) continue;
    const lo = Math.max(0, Math.min(Math.min(from, to), liveLength));
    const hi = Math.max(0, Math.min(Math.max(from, to), liveLength));
    if (lo === hi) {
      if (liveLength === 0) continue;
      // A caret is drawn as a left-edge bar on the character it precedes, so a caret resting at
      // the very end of the document borrows the last character's left edge. KNOWN LIMITATION,
      // unchanged by this work and pre-dating it: when the character at the caret's offset is a
      // block marker (a caret at the end of a block), there is no text node to decorate and the
      // caret is invisible. Fixing that needs a zero-width boundary decoration, which
      // `Decoration` cannot currently express -- it is a range of characters by construction.
      const point = Math.min(lo, liveLength - 1);
      out.push({ from: point, to: point + 1, className: "remote-selection remote-caret" });
      continue;
    }
    out.push({ from: lo, to: hi, className: "remote-selection" });
  }
  return out;
};
