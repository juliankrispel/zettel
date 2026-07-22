# DX Probe 3 verdict — a marker PositionId is a permanent block handle

- **Status:** Written for human sign-off (Julian) — the block-links exit deliverable (Task 4).
- **Date:** 2026-07-22.
- **Scope:** `@zettel/model` — `serializePositionId`/`parsePositionId` (canonical URL-safe token, ADR 014) and
  `resolveBlock`; `@zettel/editor` — `blockHandleAt`/`resolveBlockHandle` + a userland probe. NO new package.
  Measured: **544 unit tests passed (6 skipped)** across the full suite; model + editor together **170/170**;
  `tsc -b` clean.
- **Basis:** DX brief §8 Probe 3. A block link is a marker `PositionId` — a permanent name; the whole slice is
  thin queries over existing model primitives (`offsetOf`/`isDeleted`/`blockAt`) plus a serialization format.
  **No `@zettel/model`/`@zettel/projection` behavior change.**

## What shipped

- **`resolveBlock(doc, handle): { position, exact } | null`** — the block-level sibling of `resolveAnchor`
  (ADR 013), with a deliberate **three-way** outcome:
  - `{ exact: true }` — the block is live; `position` is its offset.
  - `{ exact: false }` — the block WAS here and died (merge/delete); `position` is the collapse point, which
    falls **inside the merged/neighbor block** (the neighborhood).
  - `null` — the id was **never in this doc**. Kept categorically distinct from a dead-but-known block, because
    the deferred dead-link UX must tell "gone" from "not mine".
- **`serializePositionId`/`parsePositionId`** — a **canonical** URL-safe token `` `${counter}.${base64url(agent)}` ``
  (decimal counter no leading zeros, single `.`, unpadded base64url), so **token string-equality ≡ id equality**
  — the contract that lets tokens be map keys (backlink indexes, anchor caches). `serialize` always emits
  canonical; `parse` is strict (rejects non-digit-start [reserved for future formats — free version dispatch],
  leading-zero counter, missing dot, empty agent, non-canonical base64). Base64url is browser+node safe
  (`TextEncoder` + `btoa`/`atob`, chunked `fromCharCode`), documented in **ADR 014**.
- **`@zettel/editor`** userland surface — `editor.blockHandleAt(offset): string | null` (the implicit head
  block, with no preceding marker, is **unlinkable → null**) and `editor.resolveBlockHandle(token)` — plus a
  ~20-line probe: a handle to block 2 survives typing into block 1 (`{exact:true}`, position live-tracks), then
  a real merge flips it to `{exact:false}`.

## The edit matrix (the permanent model guarantees — the substance)

Each row is a permanent invariant, asserted precisely (not just an `exact` check), fixtures built with spaced
ids (no marker/text-counter collision), the split shape faithful to the real editor's split (`input.ts`):

| Edit | Guarantee |
|---|---|
| text edit elsewhere | `{exact: true}`, position **tracks** the insert width (+2), id unchanged |
| `turnInto(P, heading)` | `{exact: true}`, position + id unchanged (pure mark op) |
| split mid-block | original marker → **first half** `{exact:true}`; second half a **new** id |
| split-at-start (characterization) | original marker heads an **empty** block `{exact:true}`; prose moves to a new marker — *a handle names the marker, not the prose* |
| merge / delete | `{exact: false}`, position = the **collapse point inside** the merged block (a live offset) |
| paste | copy gets **fresh ids**; the original handle still `{exact:true}`, unchanged |
| concurrent | a real second agent's edit → the local handle's resolve **unchanged** (agent-scoped ids) |
| foreign id | **`null`**, no throw |

## Findings named

1. **Task 1 — a real Spec failure, found and fixed.** The sonnet review caught that `TextEncoder.encode`
   collapses every unpaired UTF-16 surrogate to `U+FFFD`, so distinct agents (`"\uD800"`, `"\uDC00"`,
   `"\uDFFF"`) silently serialized to the **same token** — a direct violation of the token≡id map-key contract,
   reachable because `AgentId` is an unvalidated string and agents can come from untrusted CRDT peers. The
   property tests missed it (`fc.string()` never generates lone surrogates — a structural blind spot, not bad
   luck). **Fixed** (commit `52f133b`): `serializePositionId` now rejects non-well-formed agents (a portable
   surrogate scan), pinned by deterministic lone-surrogate-throw tests + a valid-pair round-trip; a 200K-char
   agent test makes the base64url chunking genuinely load-bearing; ADR 014 records the well-formed-Unicode
   precondition. The ambient-`declare` workaround for the DOM-less model tsconfig was adjudicated acceptable
   (module-scoped, correct signatures, runtime-safe).
2. **Task 2/3 clean.** Task 2 (opus) confirmed every edit-matrix row is non-vacuous and the split shape
   faithful; Task 3 (sonnet) traced the probe's merge as a genuine block-2 marker delete (independent of the
   report) and found one Minor — a misattributed corroborating-test citation in a comment, **fixed** (commit
   `e18b351`).
3. **Final whole-branch review (opus): one Important + two Minors, all fixed (commit `c3dfe8f`).** The Important
   was the *same class* of blind spot as the surrogate bug, on the counter field: `parsePositionId` validated
   the counter's shape but not its magnitude, then `Number(counterStr)` — so two distinct tokens with counters
   above 2⁵³ (`"9007199254740992.QQ"` / `"…993.QQ"`) both parsed to one id, violating the ADR's absolute
   `serialize(parse(t)) === t`. `fc.nat()` (≤ 2³¹) never generated a large counter, so the property tests missed
   it. **Fixed:** the counter is bounded to the JS safe-integer range — `serialize` rejects `> MAX_SAFE_INTEGER`,
   and `parse` rejects any counter that doesn't round-trip through `Number` **and** any `> MAX_SAFE_INTEGER`
   (the fixer caught that `2⁵³` itself round-trips cleanly yet exceeds the safe bound — both checks are needed to
   keep serialize/parse symmetric). Pinned by deterministic large-counter throw/round-trip tests. The two Minors:
   a length-≡1-mod-4 base64 segment leaked a `DOMException` from `atob` (not `instanceof Error` in browsers) →
   now re-thrown as a clean `Error`; and `resolveBlockHandle`'s JSDoc omitted the parse-throws path → documented.
   ADR 014 records the safe-integer counter bound and the clean-`Error` guarantee.

## Deferrals (each with a cause)

- **Range links** (anchor-pair links = the comments machinery) → later slice.
- **The backlinks-index scan** (enumerate link marks whose value is a block token) → later slice; this slice
  makes it *possible* (canonical tokens as map keys) but doesn't build it.
- **Dead-link target UX** (tombstone-neighborhood vs notice) → app-level; the `null`-vs-`{exact:false}`
  distinction and the empty-block "handle names the marker" characterization give it what it needs.
- **URL fragment convention** (`#b:<token>`) → app-level, out of the ADR (the token is the bare id).
- **Probe 2** (mentions) and **`@zettel/react`** → held for a dedicated design slice.

## Bottom line

A marker `PositionId` is a permanent block handle: `resolveBlock` returns `{position, exact} | null` — live,
died-with-neighborhood, or never-here — and a canonical URL-safe token round-trips with token≡id equality
(the map-key contract, now hardened against non-well-formed agents). The edit matrix holds as permanent model
invariants across text-edit / turnInto / split / split-at-start / merge / delete / paste / concurrent / foreign,
and a ~20-line `@zettel/editor` probe shows a plain-string handle surviving real edits. It composes existing
primitives with no substrate change, across 544 tests and a clean typecheck — the backlinks-that-cannot-rot
mechanic the brief named, as a substrate property.
