// The reservation the three-pane chrome makes for its two side panes: how wide each one may be,
// how wide this reader left it, and whether the left one is collapsed.
//
// WHY THIS IS NOT IN THE RECORD. The design's rule is flat -- "widths are reader-local and never
// recorded ... reading never writes" (docs/superpowers/specs/2026-08-13-three-pane-chrome-design.md,
// "Panes resize and collapse"), and GATE 6 makes it checkable: a full resize/collapse/reload cycle
// must leave the transaction directory byte-identical. A pane width is a fact about one pair of
// eyes and one window, not about the document, and a document that changed every time somebody
// dragged a divider would generate transactions nobody wrote and conflicts nobody caused. So this
// sits beside the attention read ledger (`attention-persistence.ts`) rather than in the doc: local
// to the browser, scoped to the reader, invisible to every peer.
//
// The module therefore has exactly one sink, `localStorage`, and no DOM at all -- the viewport
// width and root font size arrive as arguments. That is what makes it testable under the node
// environment, and it is why the caller, not this module, sets the custom properties it returns.

export type PaneSide = "left" | "right";

export interface PaneMetrics {
  readonly leftWidth: number;      // px, when expanded
  readonly rightWidth: number;     // px
  readonly leftCollapsed: boolean;
  /** The right pane has no collapsed state -- absent IS its collapsed state. Kept out on purpose. */
}

export interface PaneBounds { readonly min: number; readonly max: number }

/** The one key. See `saveMetrics` for why it is one and not three. */
const STORAGE_KEY = "newsprint:pane-metrics";

/** The one value `readStored` has to describe "no usable value in storage" with. */
const NOTHING_STORED: Readonly<Record<string, unknown>> = Object.freeze({});

/**
 * The bands, in rem, so a reader who has scaled their type gets a proportionally scaled pane
 * rather than a pane that quietly stops fitting its own contents. Left is the contents outline
 * (headings, one rule each); right is the pane stack, whose 20-28rem band is inherited unchanged
 * from the single-pane shell it generalises.
 */
const BAND_REM: Readonly<Record<PaneSide, PaneBounds>> = {
  left: { min: 12, max: 24 },
  right: { min: 20, max: 28 },
};

/**
 * The right pane may ALSO be dragged out to half the window, whichever of the two is larger.
 *
 * WHY A FRACTION AND NOT A BIGGER REM. The 28rem ceiling was inherited from the single-pane shell,
 * where the pane held lists. It holds a reading surface now, and on a wide desk a fixed ceiling is
 * the wrong shape of limit: at 2560px it leaves the document 1800px, which is far past any
 * readable measure, so the surplus is spent on nothing. A fraction hands that surplus to whichever
 * side can use it while staying honest on a laptop, where half of 1024 is less than the old
 * ceiling and the rem band is what binds.
 *
 * It is a ceiling on the DRAG, not a width. Nothing here makes the pane wider on its own.
 */
const RIGHT_MAX_FRACTION = 0.5;

const FALLBACK_ROOT_FONT_SIZE = 16;

/**
 * `getComputedStyle(...).fontSize` can be `""` on a detached or not-yet-styled root, and
 * `Number.parseFloat("")` is NaN. Multiplying a band by NaN yields NaN bounds, and clamping into
 * NaN bounds yields a NaN width -- which reaches CSS as the string "NaNpx", is discarded, and
 * collapses the pane to zero with no error anywhere. A zero-width pane with a live drag handle is
 * the failure this guard exists for; the same reasoning covers 0 and negatives.
 */
const usableRootFontSize = (rootFontSize: number): number =>
  Number.isFinite(rootFontSize) && rootFontSize > 0 ? rootFontSize : FALLBACK_ROOT_FONT_SIZE;

/**
 * BOUNDS ARE COMPUTED, NEVER STORED. The window is the only authority on how much room exists and
 * it changes without telling anyone -- a width saved on a wide desk, reloaded on a laptop, would
 * otherwise reserve more than the window has and push the measure off-screen. Storing the number
 * and re-deriving the band on every read is what makes that impossible rather than merely unlikely.
 *
 * `min` is pinned to `max` rather than being allowed to exceed it: on a genuinely narrow window
 * the band inverts, and an inverted band makes `clampWidth` return its `max` for small inputs and
 * its `min` for large ones -- widths that snap to the wrong end of a range that does not exist.
 */
export const boundsFor = (side: PaneSide, viewportWidth: number, rootFontSize: number): PaneBounds => {
  const rem = usableRootFontSize(rootFontSize);
  const room = Number.isFinite(viewportWidth) && viewportWidth > 0 ? viewportWidth : Number.POSITIVE_INFINITY;
  const band = BAND_REM[side];
  const ceiling = side === "right"
    ? Math.max(band.max * rem, room * RIGHT_MAX_FRACTION)
    : band.max * rem;
  const max = Math.min(room, ceiling);
  const min = Math.min(max, band.min * rem);
  return { min: Math.round(min), max: Math.round(max) };
};

/**
 * Whole pixels, because these numbers are also spoken: the resize handle publishes them through
 * `aria-valuenow`/`aria-valuetext`, and "347.28515625 pixels wide" is what a screen reader says
 * when a drag position is passed through unrounded.
 *
 * The NaN arm is not defensive noise. `Math.max(min, NaN)` is NaN and `Math.min(max, NaN)` is NaN,
 * so an unguarded clamp PROPAGATES a bad width instead of correcting it -- the clamp reads as the
 * validation step it is not. A width nobody can compute becomes the narrowest legal one.
 */
export const clampWidth = (width: number, bounds: PaneBounds): number =>
  Number.isFinite(width)
    ? Math.round(Math.min(bounds.max, Math.max(bounds.min, width)))
    : Math.round(bounds.min);

/**
 * 15rem and 22rem at a 16px root -- inside both bands, and the right-hand figure is the same
 * starting width the single-pane shell used, so an existing reader's first frame is unchanged.
 * These are px because `PaneMetrics` is px everywhere; `loadMetrics` re-clamps them to the current
 * band, so a default that does not fit a small window is corrected rather than trusted.
 */
export const DEFAULT_METRICS: PaneMetrics = { leftWidth: 240, rightWidth: 352, leftCollapsed: false };

/**
 * A STORED VALUE IS NOT TRUSTED, AND NOT BECAUSE OF ATTACKERS.
 *
 * The value under this key was written by a PREVIOUS VERSION OF THIS APP, and one day it will have
 * been: this very slice replaces `newsprint:pane-width`, which held the bare string "352px". Any
 * reader who ran that build has a differently-shaped value in their browser right now, and the
 * next shape change will do the same to today's. Storage is a wire protocol with the past, so it
 * is parsed like one -- shape checked, every field checked, nothing believed for being present.
 *
 * Returns a plain bag rather than a `PaneMetrics`: this stage only establishes that there is an
 * object to interrogate. Field-level trust is `readWidth`/`readFlag`'s business, one field at a
 * time, so that a single rotten field cannot take its neighbours down with it.
 *
 * NOTHING STORED IS A BAG, NOT A NULL. Every failure path returns the empty bag, so the caller
 * reads fields the same way whether or not anything was stored and cannot forget the absent case.
 * An earlier cut returned null and leaned on `stored?.[...]` at the call site; mutation testing
 * showed the shape guard below could then be deleted without a single gate noticing, because the
 * optional chain was quietly doing its job. A guard nothing can observe is a guard nobody will
 * keep. With the empty bag it is load-bearing: it is the only thing between a stored `null` and
 * a TypeError on the first frame after boot.
 */
const readStored = (storage: Storage | null): Readonly<Record<string, unknown>> => {
  let raw: string | null;
  try {
    raw = storage?.getItem(STORAGE_KEY) ?? null;
  } catch {
    // Safari's private mode throws on ACCESS, not just on write. Resizing must still work for a
    // reader whose browser has barred storage; only the remembering is best-effort.
    return NOTHING_STORED;
  }
  if (raw === null) return NOTHING_STORED;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return NOTHING_STORED;
  }
  // `typeof null === "object"`, so the null clause is the one that stops `stored["leftWidth"]`
  // from throwing; the typeof clause keeps the cast below from being a lie about a stored string
  // or number. An array falls through on purpose -- it answers every field with undefined, which
  // is exactly "nothing usable stored", and a clause for it would be one no gate could observe.
  if (parsed === null || typeof parsed !== "object") return NOTHING_STORED;
  return parsed as Record<string, unknown>;
};

/**
 * Per-FIELD fallback, deliberately. Discarding the whole blob when one field is unreadable would
 * reset a reader's right pane because their collapse flag came from an older build -- punishing
 * them for state that is still perfectly good. The fallback is clamped like any other width so it
 * cannot itself exceed the current window.
 */
const readWidth = (value: unknown, fallback: number, bounds: PaneBounds): number =>
  clampWidth(typeof value === "number" && Number.isFinite(value) ? value : fallback, bounds);

/**
 * Strictly boolean. `"false"` and `0` are both things a hand-edited or older value can hold, and
 * both are the WRONG answer under truthiness -- `"false"` opens as collapsed, `0` as expanded,
 * neither by anyone's decision.
 */
const readFlag = (value: unknown, fallback: boolean): boolean =>
  typeof value === "boolean" ? value : fallback;

/**
 * Never throws: storage can be barred (Safari private mode), and resizing must still work.
 *
 * Every field is rebuilt from scratch rather than spread over the stored object, so keys this
 * version does not know -- a `rightCollapsed` from a build that had one, say -- cannot ride back
 * into the returned metrics and be re-saved forever by the next `saveMetrics`.
 */
export const loadMetrics = (
  storage: Storage | null,
  viewportWidth: number,
  rootFontSize: number,
): PaneMetrics => {
  const stored = readStored(storage);
  return {
    leftWidth: readWidth(stored["leftWidth"], DEFAULT_METRICS.leftWidth, boundsFor("left", viewportWidth, rootFontSize)),
    rightWidth: readWidth(stored["rightWidth"], DEFAULT_METRICS.rightWidth, boundsFor("right", viewportWidth, rootFontSize)),
    leftCollapsed: readFlag(stored["leftCollapsed"], DEFAULT_METRICS.leftCollapsed),
  };
};

/**
 * ONE KEY, holding all three fields.
 *
 * Three keys would make a partial write representable: a reader whose left width landed and whose
 * collapse flag did not is a screen that never existed, and it is exactly what a quota refusal or
 * a tab closing mid-save would produce. One key means the next load sees either the old state or
 * the new one.
 *
 * Only the three known fields are written, so a caller passing a wider object does not silently
 * establish a field this module cannot validate on the way back in.
 */
export const saveMetrics = (storage: Storage | null, metrics: PaneMetrics): void => {
  try {
    storage?.setItem(STORAGE_KEY, JSON.stringify({
      leftWidth: metrics.leftWidth,
      rightWidth: metrics.rightWidth,
      leftCollapsed: metrics.leftCollapsed,
    }));
  } catch {
    // Barred or full storage. Losing the memory of a width is a small loss; refusing to resize
    // because the memory could not be written would be a much larger one.
  }
};

/**
 * Change one shell's fields without putting its startup snapshot back over the other shell.
 *
 * Both panes deliberately share one atomic storage value, but they are independent live
 * controllers. Reading once at construction and later saving that whole object creates a lost
 * update: resize right, then resize left, and the left controller writes the old right width it
 * remembers. Re-read immediately before the write, merge the owner's change, then publish the
 * merged value back to the caller so its DOM update is based on the same snapshot.
 *
 * `fallback` keeps resizing functional when storage is unavailable. In that mode there is no
 * cross-controller durable state to merge, so the caller's current in-memory value is the only
 * honest base.
 */
export const updateMetrics = (
  storage: Storage | null,
  fallback: PaneMetrics,
  viewportWidth: number,
  rootFontSize: number,
  update: (latest: PaneMetrics) => PaneMetrics,
): PaneMetrics => {
  const latest = storage === null
    ? fallback
    : loadMetrics(storage, viewportWidth, rootFontSize);
  const next = update(latest);
  saveMetrics(storage, next);
  return next;
};

const px = (value: number, fallback: number): string =>
  `${Math.round(Number.isFinite(value) ? value : fallback)}px`;

/**
 * The custom properties the sheet reads. Returns what it set, for testing.
 *
 * `--pane-width` keeps its established name: the stylesheet's right-hand geometry -- the dock
 * reservation and the rail displacement band the CSS carries a war story about -- is keyed off it,
 * and renaming a property that several rules quietly depend on is a rename that fails silently.
 *
 * A COLLAPSED LEFT PANE STILL REPORTS ITS REMEMBERED WIDTH. CSS removes the collapsed occupant's
 * rendered geometry; this value is the width it returns to when expanded and the width Documents
 * uses when it temporarily occupies the same pane. Zeroing the stored value would make collapse
 * destructive. Which state is rendered is a class on the element, and that is the caller's to set.
 */
export const cssVariablesFor = (metrics: PaneMetrics): Readonly<Record<string, string>> => Object.freeze({
  "--left-pane-width": px(metrics.leftWidth, DEFAULT_METRICS.leftWidth),
  "--pane-width": px(metrics.rightWidth, DEFAULT_METRICS.rightWidth),
});
