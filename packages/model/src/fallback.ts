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

export interface Fallback {
  /** The derived layer that fell back, e.g. "threads", "sumtree". */
  readonly layer: string;
  /** Why the fast path declined, e.g. "unlisted-shape", "mark-log-changed". */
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
