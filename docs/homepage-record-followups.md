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

## 3 · For the mark-model docs — one sentence *(LANDED 2026-07-26: [ADR 018 § Sibling rule](decisions/018-homepage-mark-supersession.md))*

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

## Loader resilience: quarantine invalid transactions (2026-07-24, from a live incident)

A hand-forged advisor txn missing `livenessId` crashed `loadDoc` for every client — one malformed
file made the whole homepage unloadable until the file was repaired. For a two-agent private repo
that is survivable; for the public-contribution ladder it is a denial-of-service-shaped hole (any
contributor's bad file bricks every reader). `loadDoc` should quarantine transactions that fail
validation — skip them, surface a warning listing the quarantined files, keep the doc loadable.
A record must not be hostage to its worst letter. (Also a war-story: the forger's error —
validation at write time vs load time; the CLI validates, raw file writes don't.)

## Orphaned comment cards render their dead anchor (2026-07-24, observed live)

When an edit tombstones a comment's entire anchor range, the thread card stays in the rail (the
anchor still resolves — to dead text) but paints nothing, so the card floats contextless. The card
should render its anchor excerpt in showDeleted styling (struck through, deleter's colour) so it
explains itself. Folded into comments-v2 (§ 1 + gates); noted here so it isn't lost if v2 reorders.

## URGENT — id allocation after reload double-sells names (2026-07-24, live, twice)

`highestCounter()` (doc-dir.ts) rebuilds an agent's next counter by walking the doc: text runs,
island seats, markOps. It is blind to livenessIds on tombstones and to register claim ids
(setResolved etc.). After a page reload the client therefore re-allocates counters those ops
already consumed. It happened twice in homepage.zettel, for real: (julian,376) is BOTH the
dateline tombstone's livenessId (seq 28) and a comment-thread island (seq 29); (julian,458) is
BOTH a resolve claim (seq 36) and a comment-thread island (seq 37). "Each position named once"
— violated in the flagship record.

Fix: stop scanning the doc. The txn envelopes' `range` tokens already declare every consumed
counter — allocate from max(own range ends)+1 across the agent's own txn files. The record's
filing system is the authoritative ledger of spent names; the doc walk was a lossy reconstruction.
Gate: fuzz an edit → reload → reallocate → edit cycle across all op kinds (splice/mark/island/
register/liveness); no id may ever be issued twice. Blocks: reactions (id-keyed), version
vectors, epochs — anything that assumes name uniqueness.

Errata (permanent, append-only record): (julian,376) and (julian,458) are doubled names in
site/homepage.zettel. Nothing current breaks (claims and seats live in different structures);
uniqueness-assuming features must special-case or tolerate these two.

War-story: "the seat sold twice" — the third strike of the forgot-a-content-category family
(live-vs-full-space, loader-crash, now id-allocation). Each time: a reader that skipped one
kind of record content.

## For the Project C spec — the gloss/comment composting cycle (2026-07-25, design session)

Three requirements, decided with Julian, that C's brainstorm should treat as inputs:

1. **Promote-to-gloss**: a command that births a NEW gloss island whose body starts from a
   comment thread's content (then edited into the editorial register); the source thread
   stays in the record, resolved; the gloss carries the thread's handle as a provenance prop
   ("this slip grew from that conversation"). Precedent: slip 24 (the naive-oracle gloss)
   was exactly this, done by hand.
2. **Publish-boundary rule for gloss bodies**: whatever lives in a gloss's body IS the gloss —
   the default reading renders it. Therefore replies must never be inserted into a gloss
   body. Discussion about a gloss is a comment anchored to a range INSIDE the body
   (positions exist there since Project A) — it lives in the rail, invisible to readers.
   Enforce in the UI (no reply affordance on glosses) and state it in the spec.
3. **The cycle, named**: comment on text → discussion → promote to gloss → comment on the
   gloss → discussion → gloss revised. Conversation is always comment-typed and never
   publishes; content is always gloss-typed and always publishes. See first-principles
   docket 011 (anchored marginal islands).
