# Homepage-record — follow-ups for the main operator

*Filed 2026-07-24 after Phase 3 (the homepage adopted as a Zettel record) merged and the
adoption publish made the renderer's bytes canonical. Three findings need a home in the core
docs/roadmap; a fourth names the next slice. Dispositions below; the first two also landed
their own one-line notes (ADR 015 consumer note; `war-stories.md`).*

## 1 · LEAF_TARGET is a third-strike trap — schedule ADR 015 rule 6

The store splits text runs longer than `LEAF_TARGET` (64) at that boundary, so a logical span
serializes as several consecutive `text` runs. This has now bitten **three independent
consumers**:

1. the markdown importer's cross-validation writer (Phase 2) — output wasn't a `serialize` fixpoint
   until it pre-split at 64;
2. the homepage extractor's `jsonToBlocks` — read only the first run and **truncated the abstract
   at 64 chars**, silently dropping its glosses;
3. its cousin, dead-run concatenation — the "Revision 43" war story.

One constant, three consumers, three bugs. That pattern is the signal to **upgrade reserved
rule 6 (canonical run coalescing at serialize) from a nicety to scheduled work.** With coalescing
active, a registry-independent writer produces byte-canonical output without knowing `LEAF_TARGET`,
and "read the first run" stops being a footgun. Until it lands, `LEAF_TARGET` is an implicit part of
the format's compatibility surface (now stated in ADR 015's consumer note).

## 2 · Full-space is the default; live is a filter (war story filed)

Recorded in `docs/war-stories.md` ("Revision 43"). Tombstones mean the store always yields *all*
runs; live text is the `!run.deleted` filter a reader must apply, explicitly, per read. Every new
reader of run text is a candidate for this bug. No core change requested — this is a reading
discipline, captured so the next consumer is warned.

## 3 · For the mark-model docs — one sentence

> At identical ranges, mark nesting order is projection *policy*, not a fact the mark set determines.

Two marks over the *exact same* span (e.g. a link and an inner `xref` over the same text) carry no
intrinsic order; the record does not say which nests inside which. The renderer must supply that
order (the homepage projection captures each mark's source open-sequence and re-emits outer-first).
Any projection that turns co-extensive marks into nested markup owns that choice; the mark set does
not make it for you.

## 4 · Figure/table islandization is Phase 4 (designed, not built)

The homepage's figures and tables stayed chrome because their content is braided into the design:
figure captions + numbers are generated inside the drawing JS, and table cells are nested HTML. The
clean move is to model them as `@zettel/island-figure` / `@zettel/island-table` islands in the record
and have the renderer inject caption/number/cell content from the island. **Do Table 1 first** — the
measured-properties table is the block that changes every slice, so it earns the round-trip soonest,
and it exercises the table-island cell reconstruction end to end before the figure-JS caption
injection (the harder, JS-coupled half).
