# 015 — Canonical `Doc` serialization format (v1)

- **Status:** Accepted — the format for `@zettel/model`'s `serialize`/`deserialize`. Fixes the wire
  format and its canonicalization rules ahead of every persistence consumer (server, relay, migration
  script, headless CLI, digest/E2EE) so the contract does not shift under them.
- **Date:** 2026-07-23
- **Relates to:** `packages/model/src/serialize.ts`, `packages/model/src/canonical-json.ts`,
  [ADR 014](014-positionid-url-serialization.md) (strict-parse precedent — reject non-canonical rather
  than normalize), [ADR 006](006-tombstones-cross-agent-convergence.md) (tombstones + `livenessId` are
  part of the value, hence part of the record), the island freeze/extract verdict (islands = generic
  `slots: SlotId→Doc` + plain `props`), `docs/sneakernet-collab.md` (headless persistence consumer-zero),
  `docs/superpowers/specs/2026-07-23-doc-serialization-design.md`.

## Context

A `Doc` must persist to a form that is **byte-faithful** (the record, not a reading — tombstones,
`livenessId`, the mark-op log, and emergent structural malformation all survive; no corrections at this
boundary) and **canonical** (converged replicas serialize byte-identically; `serialize(deserialize(s))
=== s`). The second property is load-bearing: digest-comparison — is replica A's document identical to
replica B's? — is answered by comparing serialized bytes (or their hash), and the whole E2EE story builds
on it. That makes canonicalization **format semantics of the same permanence class as correction
policy**: change the rules silently and two converged replicas' digests stop matching, which under
digest-comparison reads as *divergence* — the worst possible false alarm (a claim that data differs when
it is identical). So the rules are pinned here and changed only as a versioned, documented event.

The value domain matters. Core's serialized values are safe: `PositionId` counters are safe integers,
agent/type/slot ids are strings, run text is a string — none carry float or exotic-unicode ambiguity. But
**island `props` are userland JSON** (`Props = Readonly<Record<string, unknown>>`), and a userland prop
like `aspectRatio: 1.7777777` is deterministic *within* ECMAScript (number-to-string is specified) yet
not guaranteed identical from a non-JS writer. The format must state where its determinism guarantee holds
and where the cross-runtime tripwire lies.

## Decision

### Format (v1)

`serialize(doc): string = canonicalJson({ v: 1, ...body(doc) })`, where `body(doc) = { runs, markOps }`:

- **`runs`** — the store's runs in sequence order (positional, deterministic), each its plain object.
  An `IslandRun`'s `slots: Record<SlotId, Doc>` is replaced by `Record<SlotId, body(slotDoc)>` —
  **recursive, zero per-type code, no registry lookup**. Full-space: `deleted` and `livenessId` are
  serialized (tombstones are part of the value — ADR 006).
- **`markOps`** — the doc's mark-op log **sorted by `pidCompare(op.id)`** (append order is
  replica-dependent; the sort is what makes the log canonical).
- **`v`** — the format version, at the **top envelope only**; nested slot bodies carry no `v`.

### Canonicalization rules (pinned)

1. **Object keys** are emitted in ascending UTF-16 code-unit order (JavaScript's default string `<`).
2. **Arrays preserve order** — `runs` are positional; `markOps` are pre-sorted by `pidCompare`; arrays
   inside `props` are ordered data.
3. **`markOps` order** is `pidCompare(a.id, b.id)` ascending. **Slot keys** are sorted by rule 1.
4. **Numbers** are emitted via ECMAScript `Number`→`String` (identical to `JSON.stringify`). `NaN` and
   `±Infinity` are **rejected** (thrown), never emitted.
5. Only `null | boolean | string | finite number | plain object | array` are emittable. `undefined`,
   functions, symbols, and non-plain objects (`Date`, `Map`, `Set`, class instances) are **rejected**
   (thrown) — a lossy record is impossible by construction.
6. **(Reserved — canonical run coalescing.)** Adjacent runs that are same-`kind`, same-agent,
   consecutive-counter, and same-liveness (both live, or both dead with the same `livenessId`) MAY be
   merged into one run at serialize time. This preserves the atom sequence exactly (a pure
   byte-normalization of replica-dependent RLE fragmentation). This rule is **reserved, not active in
   v1's initial form**: runs are emitted as-stored UNTIL the converged-replicas byte-identity gate
   demonstrates that convergence heals fragmentation *non-identically* across replicas. If that gate goes
   red on fragmentation, rule 6 activates here (still `v:1` — coalescing is a superset-safe normalization
   that only removes representational nondeterminism, never changes the atom sequence a reader sees). This
   is a **pre-committed** response, recorded before the gate runs so activation is a documented event, not
   a silent patch. Convergence guarantees atoms and values, not run boundaries — this rule closes that
   gap if it proves open.

### Prop value-domain (part of the frozen format)

Island (and inline-object) `props` MUST be **JSON-plain** per rule 5. Numbers serialize per ECMAScript
number-to-string; this is part of the frozen `v:1` format. The determinism guarantee is: **within an
ECMAScript runtime, `serialize` is a canonical fixpoint over any JSON-plain doc.** It does NOT promise
byte-identity against a non-ECMAScript writer for arbitrary float props — see the tripwire.

### Parse strictness

`deserialize` is **strict on the envelope and the run vocabulary**, faithful to the data:
- missing/unknown `v` → clear thrown error (no best-effort — ADR 014 precedent);
- unknown run `kind` (the `Run` union is closed) → reject; a run malformed for its `kind` → reject;
- unknown island **`type`** (open extension point) → **preserved** (round-trips losslessly);
- emergent tree malformation (orphaned parents, invalid nesting, tombstoned rows/axes, malformed merges)
  → **preserved verbatim** — no corrections.

### Digests are defined over canonical bytes only

`deserialize` is deliberately **tolerant** of non-canonical-but-valid input (hand-authored fixtures,
third-party tooling, pre-canonicalization files) — it rebuilds a `Doc` from any well-formed `v:1` body
regardless of key order or `markOps` order. This opens one hole: a non-canonical input file's hash differs
from its document's canonical hash, so a relay comparing a stored blob's hash against a recomputed one
could see a phantom mismatch. The format closes it by **defining what a digest is of**: a document digest
is `digest(doc) := hash(serialize(doc))` — the hash of the **canonical** bytes — **never** the hash of an
arbitrary input file. Comparers hash `serialize(deserialize(bytes))`, not `bytes`. This keeps `deserialize`
tolerant, scopes ADR 014's reject-don't-normalize precedent to the **envelope** (not the byte layout), and
keeps the digest/convergence story airtight.

### The `v:2` / RFC 8785 tripwire

The **first non-JS reader or writer** in the ecosystem makes RFC 8785 (JSON Canonicalization Scheme) the
required canonicalization, shipped as a **`v:2`** format change. Digests are **explicitly incomparable
across format versions** (a `v:1` digest and a `v:2` digest of the same document are not expected to
match; cross-version comparison must dispatch on `v` first). Until that trigger fires, `v:1`
minimal-sorted is the format.

## Consequences

- **Convergence becomes inspectable:** two replicas that converged serialize to identical bytes, so a
  digest equality check is a valid convergence check. A canonicalization bug would surface as a spurious
  digest mismatch — hence the converged-replicas byte-identity gate.
- **Persistence is registry-independent by construction:** because serialization is pure structural
  recursion over `slots`/`props`, a reader without a given island package installed opens, saves, and
  never destroys that island's data — proven by a model-only round-trip test with unregistered types.
- **Persistence is DOM-free:** the format and its stringifier live in `@zettel/model` (a DOM-less tsc
  program); every headless consumer persists without importing view-dom.
- **Fail-loud, never corrupt:** a non-JSON-plain prop throws at `serialize` rather than emitting a lossy
  record that would silently poison digests.
- **History is out of scope:** `serialize(doc)` is the document value only; history is a caller-owned
  separate value with its own (later) persistence question.
- **The tripwire is a scheduled event, not a lurking migration:** the cross-runtime risk is named, with a
  concrete trigger and a versioned response, so the future JCS swap is documented up front.

## Consumer note (added post-adoption, 2026-07-24) — text-run fragmentation

**Reading:** a block's text is *one or more* consecutive text runs, not one. Because runs are emitted
as-stored and the store (`sumtree.ts`) splits any text run longer than `LEAF_TARGET` (64 positions) at
that boundary, a single logical span serializes as several `text` runs with consecutive counters. **Always
concatenate consecutive text runs; never read just the first.** This has now bitten three independent
consumers (the markdown importer's cross-validation writer; the homepage extractor's `jsonToBlocks`,
which truncated a paragraph at 64 chars; and its dead-run cousin — see `docs/war-stories.md`,
"Revision 43"), which upgrades **reserved rule 6 (canonical run coalescing at serialize)** from a nicety
to *scheduled work*: coalescing at serialize would let a registry-independent writer produce byte-canonical
output without mirroring `LEAF_TARGET`, and would make "read the first run" harmless. Until rule 6 lands,
`LEAF_TARGET` is an implicit part of the format's compatibility surface, and this note is the contract for
every reader.
