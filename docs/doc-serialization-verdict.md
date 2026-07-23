# Doc serialization verdict — registry-independent, canonical, byte-faithful persistence

- **Status:** Written for human sign-off (Julian) — the exit deliverable for the doc-serialization slice
  (order 2). Branch `doc-serialization`.
- **Date:** 2026-07-23.
- **Scope:** `@zettel/model` (`canonical-json.ts` — the format engine; `serialize.ts` — recursive
  canonical serialize/deserialize), `@zettel/editor` (re-export), `@zettel/fuzz` (round-trip +
  converged-replicas byte-identity), plus model-only gate tests. Measured: **303 unit/property tests
  passed (6 skipped)** across `@zettel/model` + `@zettel/fuzz`; `tsc -b` clean (the model program stays
  DOM-less). New: [ADR 015](decisions/015-doc-serialization-format.md) — the permanent format contract.
- **Basis:** [ADR 014](decisions/014-positionid-url-serialization.md) (strict-parse — reject, don't
  normalize); the [doc-serialization design](superpowers/specs/2026-07-23-doc-serialization-design.md);
  the island freeze/extract verdict (islands = generic `slots: SlotId→Doc` + plain `props`);
  `docs/sneakernet-collab.md` (headless persistence consumer-zero).

## What shipped

A `Doc` — including one with islands (tables with spans, figures, unregistered types) — round-trips
through `@zettel/model`'s `serialize`/`deserialize` **losslessly, byte-canonically, byte-faithfully, and
with zero per-type code / zero registry dependency**. Two doctrinal commitments held:

1. **The record, not a reading.** Full-space: tombstones, `livenessId`, the mark-op log, and emergent
   structural malformation all survive verbatim — **no corrections at this boundary**. A "fixing" save is
   the normalization sin relocated; the export-as-readings boundary stays separate and deferred.
2. **Canonical form is a model-level theorem.** Converged replicas serialize **byte-identically** and
   `serialize(deserialize(s)) === s`, so a digest equality check is a valid convergence check — pinned by
   a fuzz gate, not asserted by prose.

**The headline: registry-independence as a theorem.** Because serialization is pure structural recursion
over `slots`/`props` (no registry lookup, no `toJSON` facet), a reader without a given island package
installed opens, saves, and never destroys that island's data — proven by a **model-only** round-trip test
over an *unregistered* island type. Forward-compatibility is now a demonstrated fact.

## The format (ADR 015)

`serialize(d) = canonicalJson({ v:1, ...body(d) })`, `body = { runs, markOps }`; an island's
`slots: Record<SlotId, Doc>` recurses to `Record<SlotId, body>`; `markOps` sorted by `pidCompare` **at
every recursion level**. The engine is a **strict canonical stringifier**: sorted keys (UTF-16 code-unit),
arrays preserve order, finite numbers per ECMAScript, and — crucially — it **throws** on any non-JSON-plain
value (`NaN`/`Infinity`/`undefined`/`Date`/`Map`/function/…). Since `Props` is `unknown`-typed, the type
system can't enforce JSON-plainness, so the stringifier's throw *is* the enforcement — **a lossy record is
impossible by construction**, not by discipline. ADR 015 pins the canonicalization rules, the prop
value-domain (JSON-plain; numbers per ECMAScript; part of the frozen format), the digest definition
(`digest(doc) := hash(serialize(doc))` — canonical bytes only, keeping `deserialize` tolerant of
non-canonical valid input), and the `v:2`/RFC-8785 tripwire (first non-JS reader/writer).

The strict/faithful boundary is drawn on the closed/open distinction: **reject** a bad `v`, an unknown run
`kind` (closed core enum), or a run missing its kind's identity field; **preserve** an unknown island
`type` (open extension point) and all emergent tree malformation.

## Proven

- **Round-trip fuzz** — `deserialize(serialize(d)) ≡ d` (projection-identical via an independent `project()`
  read path AND full-space atom identity) and the byte fixpoint, over the corpus.
- **Converged-replicas byte-identity** — concurrent two-agent edits applied in both rebase orders serialize
  to identical bytes, including a purpose-built **cross-agent-interleaved** family (the run-boundary-
  divergence shape). Convergence made inspectable.
- **Named model-only gates** — registry-independence (unregistered type, zero registrations); table with
  spans + tombstoned rows + a **bold cell** (nested markOps canonicalized); inline-object; canonical
  idempotence over an island whose props carry a **float + non-ASCII string** (byte behaviour pinned for
  the exact values most likely to bite cross-runtime); **fail-loud** (NaN/Date props throw); `livenessId`
  survives a tombstone round-trip.
- **DOM-free** — the format lives where no DOM exists; every headless consumer (server, relay, CLI) can
  persist without importing view-dom.

## The pre-commitment that did NOT fire

ADR 015 reserved **rule 6 (canonical run coalescing)** as the pre-committed answer to a likely RED:
convergence guarantees atoms and values, not RLE **run boundaries**, so two converged replicas *could*
serialize to different bytes via divergent fragmentation. The convergence gate (with its cross-agent-
interleaved family, ~54k draws across reseeded runs) stayed **green** — so **fragmentation heals
identically across replicas** (`sumTree` bulk-construction doesn't coalesce; `deserialize`→re-`serialize`
reproduces the exact run list). Rule 6 stays **reserved**, its wording consistent with the shipped
runs-as-stored code. A red gate would have had a day's answer waiting; instead we learned the answer wasn't
needed — and now *know* it rather than assume it.

## Findings named

Per-task reviews (opus on the crux serialize task, direct diff review on the mechanical ones) passed clean.
The **final whole-branch review (opus)** returned **READY TO MERGE**, no Critical/Important, and triaged
three residuals:
- **[Fixed — folded before merge] M4:** `deserialize` threw a raw `TypeError` on a non-array `runs`/`markOps`
  body. Hardened to a namespaced `@zettel/model:` error (two new tests), so a corrupt-body diagnostic reads
  like the other strict-envelope errors — squarely the diagnostic quality ADR 015 exists to give an
  external reader. Still envelope-scoped (containers checked, contents faithful).
- **[Deferred — covered] M3:** the model-unit `sameDoc` helper shares `canonicalJson` with production, and
  the byte-fixpoint guard does not catch a *consistent* field-drop — but the fuzz layer's independent
  `stableStringify` + `project()` read path does, so the blind spot is backstopped.
- **[Residual, acceptable] Convergence corpus is one-edit-per-agent** — deep multi-edit histories under-
  exercised; precisely what rule 6 is pre-committed to absorb if it ever fires.

## Deferrals (each with cause)

- **History persistence** — `serialize(doc)` is the document value only; history is a caller-owned separate
  value with its own later question (confirmed absent from the format — no history field).
- **Export-as-readings (HTML/Markdown)** — a different boundary (a reading, not the record); the real
  future package-shaped thing.
- **RFC 8785 / `v:2`** — tripwired on the first non-JS reader/writer; digests explicitly incomparable
  across versions.

## Bottom line

Documents with islands persist losslessly, byte-canonically, and byte-faithfully through `@zettel/model` —
zero per-type code, zero registry dependency (an unregistered island type round-trips, proven model-only),
DOM-free (headless consumers persist without a DOM), fail-loud (a non-JSON-plain prop throws, never
corrupts). Canonical form is convergence made inspectable, pinned by a converged-replicas byte-identity
gate; the reserved coalescing rule 6 was pre-committed and did not need to fire. ADR 015 is the permanent
contract — written, as a format spec should be, for the non-author who will one day implement against it.
