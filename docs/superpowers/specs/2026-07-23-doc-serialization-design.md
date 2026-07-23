# Doc serialization — registry-independent, canonical, byte-faithful

- **Status:** Approved for planning (Julian), 2026-07-23. Order-2 slice (persistence foundation). New
  branch `doc-serialization` off `main`.
- **Relates to:** [ADR 014](../../decisions/014-positionid-url-serialization.md) (strict-parse precedent —
  reject non-canonical, don't normalize); the new [ADR 015](../../decisions/015-doc-serialization-format.md)
  (this format's spec); the [island freeze/extract verdict](../../island-freeze-extract-verdict.md)
  (islands as generic `slots: SlotId→Doc` + plain `props`); `docs/sneakernet-collab.md` (the headless CLI —
  persistence's consumer-zero, model-only). Current impl: `packages/editor/src/serialize.ts` (throws on
  island runs, `v:1`, full-space).

## Purpose

Make a `Doc` — including one containing islands (tables, figures) — round-trip through a serialized form
losslessly, deterministically, and **without any per-island-type code or registry dependency**. This is
the persistence foundation: the record every headless consumer (server, relay, migration script, CLI,
test harness) writes and reads. Two doctrinal commitments shape it:

1. **Serialization is the record, not a reading.** Byte-faithful: tombstones, liveness ids, the mark-op
   log, and emergent structural malformation (orphaned parents, invalid nesting, tombstoned rows,
   malformed merges) all survive verbatim. **No corrections run at this boundary** — a save that "fixes"
   documents is the normalization sin relocated. (Export-as-readings — HTML/Markdown — is a different,
   later boundary; the two must not blur.)
2. **Canonical form is a model-level theorem.** Converged replicas serialize **byte-identically**, and
   `serialize(deserialize(s)) === s`. Digest-comparison and the E2EE story hang off this, so the
   canonicalization rules are format semantics of the same permanence class as correction policy — pinned
   in an ADR, changed only as a versioned event.

## Grounding (measured, not assumed)

- `packages/editor/src/serialize.ts` is already `JSON.stringify({ v:1, runs, markOps })`, full-space
  (tombstones + `livenessId` serialized), strict on version, doc-only. It **throws** on island runs solely
  because a slot's `Doc.store` is a `RunStore` object `JSON.stringify` can't capture — but `store.runs()`
  is plain data, so the fix is structural recursion, not new per-type machinery.
- `IslandRun = { kind:"island", id, islandType, props: Props, slots: Readonly<Record<SlotId, Doc>>,
  deleted?, livenessId? }`. Slots are generic nested `Doc`s (recursive); `props` is `Props =
  Readonly<Record<string, unknown>>` — **not** JSON-plain-typed, so the JSON-plain contract must be
  enforced at runtime (the canonical stringifier), not by the type.
- `Run` is a **closed** union (`text | marker | island | inline-object`) — an unknown `kind` is a format
  error. `islandType` is an **open** string — an unknown type is preserved data.
- `pidCompare` gives the LWW total order (agent-first, then counter) — the deterministic `markOps` sort.
- `packages/model/tsconfig.json` is a DOM-less program; the format + its stringifier must add no
  environmental assumptions (no DOM, no Node globals).

## Scope

**In (`@zettel/model` — the format is a property of the `Doc` value):**
- **Move** `serialize`/`deserialize` from `@zettel/editor` into a new `packages/model/src/serialize.ts`.
  `@zettel/editor` **re-exports** them (API continuity; delete its local impl). Persistence must work where
  no DOM exists — `@zettel/editor` is downstream of `view-dom`.
- **`canonical-json.ts`** — a strict canonical stringifier (the format's engine, moves with the format).
- **Recursive island serialization** — an `IslandRun`'s `slots` serialize by recursing each slot `Doc` to
  its `{ runs, markOps }` body. Zero per-type code; no registry lookup.

**In (`docs/decisions/015`):** the format ADR (rules, prop value-domain, JCS tripwire).

**In (`@zettel/fuzz`):** round-trip + canonical-byte-identity + convergence differentials.

**Out (deferred, each with cause):**
- **History persistence** — history is a caller-owned separate value (`serialize(doc)` is the document
  value ONLY). Its persistence is a different, later question; it must not creep in.
- **Export-as-readings (HTML/Markdown)** — a different boundary (a reading, not the record); the real
  future package-shaped thing, not this slice.
- **RFC 8785 / JCS** — tripwired: the first non-JS reader or writer in the ecosystem makes it the required
  move, as a versioned `v:2` format change with digests explicitly incomparable across versions.

## Architecture

### A. Format shape (envelope + recursive body)
`serialize(d): string = canonicalJson({ v: 1, ...body(d) })`, where `body(d) = { runs, markOps }`:
- `runs` — `[...d.store.runs()]` in sequence order (positional, deterministic), each run its plain object,
  EXCEPT an `IslandRun` whose `slots: Record<SlotId, Doc>` is replaced by `Record<SlotId, body(slotDoc)>`
  (recursive; slot keys canonicalized by the stringifier).
- `markOps` — `[...d.markOps]` **sorted by `pidCompare(op.id)`** (append-order is replica-dependent; the
  sort makes it canonical).
- Version `v` lives ONLY at the top envelope; nested slot bodies carry no `v`.

`deserialize(str): Doc` — `JSON.parse`, strict-check `v === 1`, then rebuild: `body → { store:
sumTree(runs-with-slots-rehydrated), markOps }`, recursing island slots back to `Doc`s. The rebuilt `Doc`
carries canonical (`pidCompare`-sorted) `markOps`; this is semantically identical to the original
(marks resolve by LWW winner regardless of array order — the projection is unchanged).

### B. The strict canonical stringifier (`canonical-json.ts`)
`canonicalJson(value): string` — NOT `JSON.stringify`:
- **Object keys** emitted in sorted (UTF-16 code-unit, i.e. JS default `<`) order; **arrays** preserve
  order (runs positional, `markOps` pre-sorted, prop arrays are ordered data).
- **Numbers** via ECMAScript `Number`→`String` (same as `JSON.stringify`); **throws** on `NaN`/`Infinity`.
- **Throws** on `undefined`, functions, symbols, and non-plain objects (`Date`, `Map`, `Set`, class
  instances) — only `null | boolean | string | finite number | plain object | array` are emittable. This
  makes a lossy record **impossible by construction** and IS the fail-loud enforcement of the JSON-plain
  prop contract (since `Props` is `unknown`-typed, the type can't enforce it).

### C. The strict / faithful boundary
- **Strict-reject:** missing/unknown `v` (clear thrown error, ADR-014 style); unknown run `kind`; a run
  whose shape is malformed for its `kind` (e.g. a text run missing `startId`/`text`). These are corrupt
  input, not faithful records.
- **Faithful-preserve:** unknown island `type` (round-trips — the registry-independence theorem); emergent
  tree malformation (orphaned parents, invalid nesting, tombstoned rows/axes, malformed merges) — all
  well-formed runs/props, preserved verbatim, **no corrections**.
- **Two equalities:** *byte fixpoint* `serialize(deserialize(s)) === s`; *semantic round-trip*
  `deserialize(serialize(d)) ≡ d` = projection-identical + full-space (live+dead atoms, `livenessId`) +
  effective marks identical (NOT `markOps` array-identity — that canonicalizes).

### D. Pre-commitment: run fragmentation → canonical coalescing (ADR 015 rule 6, if it fires)
The converged-replicas byte-identity gate tests something convergence does NOT obviously guarantee.
Convergence guarantees the **atoms** and their values; it does not guarantee that **RLE run
fragmentation** — where runs got split by interleaved inserts/deletes — healed *identically* on both
replicas. If two replicas converge to the same atom sequence but different run boundaries, the gate goes
red with both docs **semantically identical**. The pre-committed response (not an improvised patch): the
fix is **canonical run coalescing at serialize time** — merge adjacent runs that are same-`kind`,
same-agent, consecutive-counter, and same-liveness (both live, or both dead with the same `livenessId`),
which preserves the atom sequence exactly and is a pure byte-normalization. This is written into ADR 015
now as **reserved canonicalization rule 6**, activated iff the byte-identity gate demonstrates divergent
fragmentation — **never a silent patch**. A red gate with a pre-committed answer costs a day; a red gate
with an improvised answer costs a debate.

## Gates
- **Table with spans + tombstoned rows + a MARKED cell round-trips** — `props` +
  `merges`/`deletedMerges` + dead row/col axes all survive AND a cell containing **bold text** round-trips
  (its slot doc's `markOps` are a NESTED log — this pins that the `pidCompare` sort applies at *every*
  recursion level, not just the top). The rehydrated doc projects identically.
- **Inline-object round-trips** — a doc containing an `inlineObject(id, objectType, props)` run (with
  JSON-plain `props`) round-trips losslessly (the fourth closed run kind, exercised so the generic
  props/value-domain path is not island-only).
- **Fuzz round-trip** (`@zettel/fuzz`) — over the corpus, `deserialize(serialize(d)) ≡ d` (semantic) AND
  `project()` identical before/after. Generous `numRuns`.
- **Canonical idempotence** — `serialize(deserialize(s)) === s`, INCLUDING an island whose `props` contain
  a **float** (e.g. `aspectRatio: 1.7777777`) AND a **non-ASCII string**, AND an island cell carrying
  **bold text** (nested-log canonicalization) — pinning today's actual byte behaviour for exactly the
  values most likely to bite cross-runtime later.
- **Registry-independence (MODEL-ONLY test)** — zero island registrations; a doc with **unregistered**
  island types (nested slots + props) round-trips losslessly. Persistence never touches the registry.
- **Converged-replicas byte-identity** — two replicas that converged (both rebase orders) serialize to
  identical bytes. Convergence made inspectable.
- **DOM-less `tsc`** — `packages/model` still builds with no DOM/Node libs; `serialize`/`canonicalJson`
  added no environmental assumptions. `@zettel/editor`'s re-export keeps its API green.
- **Version strictness** — unknown `v` throws a clear error (no best-effort).
- **Fail-loud** — a non-JSON-plain prop value throws at `serialize` (no silent-lossy record).

## Success criteria / verdict
A `Doc` with islands (tables with spans, figures) round-trips losslessly and byte-canonically through
`@zettel/model`'s `serialize`/`deserialize`, with **zero per-type code and zero registry dependency** — an
unregistered island type round-trips, proven by a model-only test. Serialization is byte-faithful (no
corrections; tombstones/liveness/malformation survive), canonical (converged replicas → identical bytes;
`serialize∘deserialize` a fixpoint), versioned (`v:1`, strict parse), and DOM-free. ADR 015 pins the
canonicalization rules, the prop value-domain, and the `v:2`/JCS tripwire. The verdict confirms
record-not-reading, registry-independence as a theorem, the canonical byte-identity, and names the
deferrals (history persistence; export-as-readings; JCS).
