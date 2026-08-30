/** @jsxImportSource preact */
// tools/newsprint/web/anchor-preview.tsx
//
// THE ANCHOR STAYS; THE FLOATING CARD LAYER GOES. A thread lives where its words are, so the
// inline anchor in the prose is the thread's address and always was. What retires is the layer of
// cards over the document (`marginalia.ts` + `rail.ts`): to sit beside their anchors those cards
// had to be positioned from measured rects on every commit, which made them a SURFACE competing
// with the prose rather than an index of it.
//
// What replaces it is deliberately small: hovering an anchor shows who, when, the first line, and
// ONE control that opens the thread in the right pane. The popover previews; the pane reads. Every
// rule below follows from that sentence being true rather than aspirational --
//
//   * it must not take the caret, because a reader who hovers a word has not asked to stop
//     writing, and a surface that moves the insertion point on hover is a surface you learn to
//     steer around;
//   * it must not reflow the prose, because a preview that moves the thing being previewed is a
//     preview you cannot aim at. Enforced structurally, not by taste: the popover renders into a
//     host OUTSIDE `#editor` (refused at attach if it is not) and is `position: fixed`, so there
//     is no box in the paragraph's flow to push anything;
//   * it must not go quiet when the anchored text is damaged. The three liveness states are
//     RENDERED, in words -- a preview that hid itself for a half-deleted anchor would take the
//     conversation with it exactly when a reader most needs to know what happened to it.
//
// TOUCH HAS NO HOVER, so on a touch pointer the anchor is a link: tap opens the thread and no
// popover appears at all. A hover affordance replayed on touch either never fires or fires as a
// tap-to-reveal, which is a preview that costs the same gesture as the destination.
import { render } from "preact";
import type { JSX } from "preact";
import { formatClaimedTime } from "./attribution.ts";
import { handleFromClassList, THREAD_CLASS } from "./thread-class.ts";
import { ORPHAN_SENTENCE } from "./threads.ts";

export type AnchorLiveness = "live" | "partially-removed" | "removed";

export interface AnchorPreviewState {
  readonly handle: string;
  /**
   * Who opened the conversation, or absent when nobody has spoken in it yet.
   *
   * A thread exists from the moment it is opened and its first turn is written after. In between
   * it has no author to name, and naming one anyway -- "unknown seat" -- would describe a person
   * who does not exist. Absent is the true answer.
   */
  readonly author?: string | undefined;
  /** A claimed time, or `undefined`. NEVER a substitute -- see the note on the time element below. */
  readonly claimedTime: number | undefined;
  readonly firstLine: string;
  readonly liveness: AnchorLiveness;
}

export interface AnchorPreviewOptions {
  readonly editorEl: HTMLElement;
  readonly hostEl: HTMLElement;
  /** `null` is a real answer: a decoration whose thread this caller cannot resolve previews nothing. */
  readonly previewFor: (handle: string) => AnchorPreviewState | null;
  readonly onOpen: (handle: string) => void;
  /**
   * The reader's clock, for the claimed-time phrasing. Absent means `Date.now()` AT RENDER TIME
   * (`formatClaimedTime`'s own default), which is what production wants -- a number pinned at
   * attach would freeze "5h ago" for the life of the session. Tests pass it to make the phrasing
   * deterministic.
   */
  readonly now?: number;
}

/**
 * Damage, in words, or `null` when there is none to report.
 *
 * The removed arm reuses `ORPHAN_SENTENCE` rather than inventing a second phrasing, because the
 * Comments root already says exactly this about exactly this state and two surfaces describing one
 * fact differently is how a reader learns to distrust both.
 */
const DAMAGE_SENTENCE: Readonly<Record<AnchorLiveness, string | null>> = {
  live: null,
  "partially-removed": "partly removed — some of the anchored words are gone",
  removed: ORPHAN_SENTENCE,
};

/** Where the popover sits, in viewport coordinates. Read from the anchor's rect at show time. */
interface Anchorage { readonly left: number; readonly top: number }

const Preview = ({ state, at, now, onOpen }: {
  readonly state: AnchorPreviewState;
  readonly at: Anchorage;
  readonly now: number | undefined;
  readonly onOpen: (handle: string) => void;
}) => {
  const claimed = formatClaimedTime(state.claimedTime, now);
  const damage = DAMAGE_SENTENCE[state.liveness];
  return (
    <div
      className={`anchor-preview is-${state.liveness}`}
      // The enumerable name. A page-level gate counts popovers by this attribute, so every
      // floating layer on this page has to be findable without knowing its class names.
      data-popover="anchor-preview"
      data-thread={state.handle}
      data-liveness={state.liveness}
      // POSITION IS INLINE, ON PURPOSE, and it is the only styling this module owns. `fixed` is
      // what takes the box out of flow -- the property the "does not reflow the prose" gate reads
      // -- and the coordinates come from a measured rect, so they cannot live in a stylesheet. The
      // sheet owns everything else through the classes above.
      // `--anchor-preview-gap` is the SAME number that opened the gap (GAP_PX, below), handed to
      // the sheet so the hover bridge cannot drift from the distance it has to span. A literal in
      // the stylesheet would be a second writer of one measurement, and the failure it produces is
      // silent: the popover simply stops being reachable again.
      style={{
        position: "fixed",
        left: `${at.left}px`,
        top: `${at.top}px`,
        "--anchor-preview-gap": `${GAP_PX}px`,
      } as JSX.CSSProperties}
      // THE CARET RULE, and it is one line because the browser makes it one line. Cancelling
      // mousedown suppresses the focus-and-caret-move default while leaving activation intact, so
      // the button below still fires its click and the reader's place in the prose survives
      // reaching for it. Nothing here ever calls `.focus()`: hover is not a request to move focus.
      onMouseDown={(event) => { event.preventDefault(); }}
    >
      <span className="anchor-preview-head">
        {state.author !== undefined &&
          <span className="anchor-preview-author">{state.author}</span>}
        {/*
          A claimed time is a claim: the envelope carries whatever clock its writer felt like
          carrying and nothing verifies it. `formatClaimedTime` renders an absent one as "time
          unclaimed" rather than filling the gap with an arrival time or "just now", and this
          surface must not be the place that quietly starts substituting.
        */}
        <span className="anchor-preview-time" title={claimed.exact}>{claimed.text}</span>
      </span>
      <span className="anchor-preview-line">{state.firstLine}</span>
      {damage === null ? null : <span className="anchor-preview-damage">{damage}</span>}
      {/*
        ONE control. The popover previews and the pane reads, so the only thing to do from here is
        go there; a second button would make this a small reading surface, which is the layer being
        retired.
      */}
      <button
        type="button"
        className="anchor-preview-open"
        onClick={() => { onOpen(state.handle); }}
      >
        Open thread
      </button>
    </div>
  );
};

/**
 * The popover's own host, created once and reused.
 *
 * Same reasoning as `pane-chrome.tsx`'s `chromeHost`: `render(vnode, parent)` claims a
 * container's existing children as excess DOM the first time it renders into it, so a layer that
 * shared a container with another root would eat it. Optional -- `attachAnchorPreview` takes any
 * element outside the editor -- but this is the shape the rest of the page uses.
 */
export const ANCHOR_PREVIEW_HOST_ID = "anchor-preview-host";

export const anchorPreviewHost = (parentEl: HTMLElement): HTMLElement => {
  const existing = parentEl.querySelector<HTMLElement>(`#${ANCHOR_PREVIEW_HOST_ID}`);
  if (existing !== null) return existing;
  const host = parentEl.ownerDocument.createElement("div");
  host.id = ANCHOR_PREVIEW_HOST_ID;
  parentEl.append(host);
  return host;
};

/** How far below the anchor the popover sits, before the sheet's own offsets. */
const GAP_PX = 6;

// HOW LONG THE POPOVER SURVIVES THE POINTER LEAVING IT.
//
// The bridge below the anchor rescues exactly one path -- straight down. Every other way out of a
// word fires `pointerout` with a paragraph as `relatedTarget`: a jitter off the top edge, a curve
// that leaves sideways before descending, a pointer moving faster than the anchor is wide. Hiding
// on the first such event means the card is only reachable by a deliberate, straight, slow
// movement, which is not how anyone uses a mouse -- reported as "it disappears as soon as I reach
// for it", and still true after the bridge alone.
//
// So leaving SCHEDULES the hide rather than performing it, and arriving anywhere that counts --
// the anchor again, or the card -- cancels it. Long enough to cross a gap and correct a wobble;
// short enough that a card you have actually left does not follow you around the page.
const CLOSE_GRACE_MS = 280;

const isTouch = (event: PointerEvent): boolean => event.pointerType === "touch";

/**
 * Attach the preview to an editor. Returns a teardown that unmounts the popover and stops
 * listening -- a listener outliving its editor would resolve handles against a dead DOM.
 */
export const attachAnchorPreview = (opts: AnchorPreviewOptions): (() => void) => {
  const { editorEl, hostEl, previewFor, onOpen } = opts;

  // REFUSED, NOT DOCUMENTED. The single way this popover could reflow the prose is by being part
  // of it, and "pass a host outside the editor" is exactly the kind of rule a wiring session obeys
  // once and a later one forgets. Absence refuses; it never substitutes -- so a host in the wrong
  // place is unconstructible rather than a caveat in a comment.
  if (editorEl.contains(hostEl)) {
    throw new Error("anchor-preview: hostEl must live outside the editor, or the popover reflows the prose it previews");
  }

  // The anchor the popover currently belongs to, or `null` for "nothing is shown". Held as the
  // ELEMENT rather than the handle because the hide rule has to ask whether the pointer went
  // somewhere that still counts as "on the anchor".
  let shownFor: HTMLElement | null = null;
  // The handle a touch gesture went DOWN on. A tap is down-and-up on the same anchor; opening on
  // `pointerdown` alone would fire on the start of a scroll or a long-press, and opening on both
  // would open twice.
  let touchStart: string | null = null;

  // THE SAME MECHANISM THE DECORATION PAINTS WITH, run backwards. `classFor` puts the handle into
  // a class TOKEN because a `Decoration` is `{from, to, className}` and has no attribute channel
  // (thread-class.ts); `handleFromClassList` is that encoding's own inverse. Re-deriving the
  // handle here from, say, a `data-` attribute would be a second reader of an encoding with one
  // writer, free to drift out of agreement with it.
  const anchorAt = (target: EventTarget | null): { readonly el: HTMLElement; readonly handle: string } | null => {
    const start = target instanceof Element
      ? target
      : target instanceof Node ? target.parentElement : null;
    const el = start?.closest<HTMLElement>(`.${THREAD_CLASS}`) ?? null;
    if (el === null || !editorEl.contains(el)) return null;
    const handle = handleFromClassList(el.classList);
    return handle === null ? null : { el, handle };
  };

  // The scheduled hide, or `null` when none is pending. Held so that arriving at the popover can
  // cancel a hide the pointer's own departure started a moment earlier.
  let hideTimer: ReturnType<typeof setTimeout> | null = null;
  const cancelHide = (): void => {
    if (hideTimer === null) return;
    clearTimeout(hideTimer);
    hideTimer = null;
  };

  const hide = (): void => {
    cancelHide();
    if (shownFor === null) return;
    shownFor = null;
    render(null, hostEl);
  };

  // Leaving asks; arriving answers. Every departure routes through here rather than `hide` so a
  // pointer on its way to the card is never punished for the route it took. Touch, teardown and
  // "a different anchor is now showing" all still hide FLATLY -- none of them is a journey.
  const hideAfterGrace = (): void => {
    if (shownFor === null || hideTimer !== null) return;
    hideTimer = setTimeout(() => { hideTimer = null; hide(); }, CLOSE_GRACE_MS);
  };

  const show = (el: HTMLElement, handle: string): void => {
    const state = previewFor(handle);
    // A handle the caller cannot resolve is silence, not an error and not an empty card: a
    // decoration painted from a doc one transaction ahead of the thread classification is a
    // normal, transient disagreement.
    if (state === null) { hide(); return; }
    const rect = el.getBoundingClientRect();
    shownFor = el;
    render(
      <Preview
        state={state}
        at={{ left: rect.left, top: rect.bottom + GAP_PX }}
        now={opts.now}
        onOpen={onOpen}
      />,
      hostEl,
    );
  };

  const onOver = (event: PointerEvent): void => {
    // A touch pointer fires `pointerover` on its way to `pointerdown`. Ignoring it here is what
    // keeps "touch has no hover" true rather than "touch has hover, briefly".
    if (isTouch(event)) { hide(); return; }
    const found = anchorAt(event.target);
    // Prose between the anchor and the card is part of the journey, not an exit from it, so
    // crossing it ASKS to hide on the same grace as any other departure.
    if (found === null) { hideAfterGrace(); return; }
    cancelHide();
    show(found.el, found.handle);
  };

  // Arriving at the card cancels the hide its own approach began. This is the half the bridge
  // could not supply: the bridge makes the direct path continuous, and this forgives every
  // other path that ends up here anyway.
  const onHostOver = (): void => { cancelHide(); };

  // Leaving the anchor hides the popover -- unless the pointer is on its way INTO the popover.
  //
  // That exception is the whole reason this reads `relatedTarget` instead of hiding flatly, and it
  // is the reason the shell stays hit-testable rather than `pointer-events: none`: the pointer has
  // to cross the popover to reach its one button, and a flat hide would tear the button away
  // during the journey to it. Bound on both the editor and the host, so it fires whichever of the
  // two the pointer is leaving.
  const onOut = (event: PointerEvent): void => {
    if (shownFor === null) return;
    const related = event.relatedTarget;
    if (related instanceof Node && (hostEl.contains(related) || shownFor.contains(related))) return;
    hideAfterGrace();
  };

  const onDown = (event: PointerEvent): void => {
    if (!isTouch(event)) return;
    hide();
    touchStart = anchorAt(event.target)?.handle ?? null;
  };

  const onUp = (event: PointerEvent): void => {
    if (!isTouch(event)) return;
    const started = touchStart;
    touchStart = null;
    const found = anchorAt(event.target);
    if (found === null || started === null || found.handle !== started) return;
    hide();
    onOpen(found.handle);
  };

  editorEl.addEventListener("pointerover", onOver);
  editorEl.addEventListener("pointerout", onOut);
  editorEl.addEventListener("pointerdown", onDown);
  editorEl.addEventListener("pointerup", onUp);
  hostEl.addEventListener("pointerout", onOut);
  hostEl.addEventListener("pointerover", onHostOver);

  return () => {
    cancelHide();
    editorEl.removeEventListener("pointerover", onOver);
    editorEl.removeEventListener("pointerout", onOut);
    editorEl.removeEventListener("pointerdown", onDown);
    editorEl.removeEventListener("pointerup", onUp);
    hostEl.removeEventListener("pointerout", onOut);
    hostEl.removeEventListener("pointerover", onHostOver);
    shownFor = null;
    // Unconditional: a torn-down layer leaving its last popover on the screen is a card floating
    // over a document, which is the thing being retired.
    render(null, hostEl);
  };
};
