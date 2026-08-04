// Where a recompute-from-scratch path announces itself.
//
// ADR 021 settled that a reader's omission must be "a counted, surfaced skip, never a quiet one".
// A fallback is the same category of silence -- the system doing something expensive and
// unintended without saying so -- so it gets the same seam rather than a new one. See
// `skip.ts`, whose shape this mirrors on purpose.
//
// ADR 022, as amended: a recompute-from-scratch path must not only NAME its known clients in a
// header comment, it must COUNT its invocations through a sink a test can observe. The comment
// is a claim; this is the assertion that goes red when the claim stops being true.
//
// ── THE HONEST LIMIT OF WHAT THIS SHIPS ───────────────────────────────────────────────────────
//
// Written down here, 2026-08-03, by the whole-branch review, because it was written down nowhere
// and the difference between these two seams is easy to assume away.
//
// `SkipSink` (skip.ts), whose shape this mirrors, is a THREADED PARAMETER and is wired in
// production: `tools/newsprint/web/main.ts` constructs one collector for the page's lifetime and
// hands it to both integration paths (`new Client(..., skips.sink)` and `mountConversation`'s
// `onSkip`). A skip on the live page is therefore observed on the live page.
//
// `FallbackSink` is NOT threaded. Each instrumented layer holds a module-level sink defaulting to
// a no-op, and the ONLY setter is that layer's `debugSetFallbackSinkForTest`. So what actually
// ships is:
//
//   a fallback is observable IN CI, for the shapes `packages/fuzz/src/op-corpus.ts` carries.
//   At RUNTIME it is exactly as invisible as it was before this work.
//
// That is WITHIN the spec's stated mechanism — the deliverable was gates that fail for the right
// reason, not a production telemetry surface — and it is NOT a defect to go fix. It is the limit
// on what any claim about this seam may say. In particular: "a recompute-from-scratch path cannot
// be silent" is true of the test suite and false of the browser. Anyone wiring a production sink
// later should thread it the way `SkipSink` is threaded rather than adding a second global.

export interface Fallback {
  /** The derived layer that fell back: "threads", "projector", "sumtree". */
  readonly layer: string;
  /**
   * Why the fast path declined. Examples are drawn from reasons that ACTUALLY SHIP (checked
   * 2026-08-03; an earlier version of this comment cited "unlisted-shape" and "mark-log-changed"
   * before either existed, and `fallback.test.ts` cited a "revive-splice" no layer has ever
   * emitted): `threads.ts` emits "cold-start" / "mark-log-changed" / "foreign-lineage" /
   * "unlisted-shape" / "unpatchable-anchor"; `projector.ts` emits "unverified-successor",
   * "new-chunk-id", "cycle-broken" and six more; `sumtree.ts` emits the positional composite of
   * its two fast paths' declines, e.g. "multi-leaf-span+scattered-revive".
   *
   * Each layer owns its vocabulary and documents it in a table beside its own sink. There is no
   * shared enum on purpose: a decline is only meaningful relative to the fast path that declined.
   */
  readonly reason: string;
}

/** Injectable everywhere it is accepted, exactly as `SkipSink` already is. */
export type FallbackSink = (fallback: Fallback) => void;

export interface FallbackCollector {
  readonly sink: FallbackSink;
  readonly count: () => number;
  readonly byLayer: () => ReadonlyMap<string, number>;
  readonly all: () => readonly Fallback[];
}

export const fallbackCollector = (): FallbackCollector => {
  const all: Fallback[] = [];
  const byLayer = new Map<string, number>();
  return {
    sink: (f) => {
      all.push(f);
      byLayer.set(f.layer, (byLayer.get(f.layer) ?? 0) + 1);
    },
    count: () => all.length,
    byLayer: () => byLayer,
    all: () => all,
  };
};
