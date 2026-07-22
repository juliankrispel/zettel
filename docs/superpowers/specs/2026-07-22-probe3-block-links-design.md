# DX Probe 3 — block links: a marker PositionId is a permanent handle

- **Status:** Approved for planning (Julian), 2026-07-22. DX-layer slice (Probe 3). NO new package. New branch
  `probe3-block-links` off `main`.
- **Relates to:** the [DX API brief](../../devx-api-brief.md) §8 Probe 3 (block links; the edit matrix; the
  backlinks mechanic) and §9.1 (Probe 3 as the DX second wave, held-package-free here); ADR 013
  (`{position, exact}` anchor-resolve exactness — block-link resolve is its block-level sibling); the
  [DX Probe 1 slice](../../dx-probe-editor-facade-verdict.md) (`@zettel/editor`, extended here). Probe 2
  (mentions) stays deferred until `@zettel/react` gets its own design slice (Julian).

## Purpose

A **block link** is a durable reference to a block by its marker's `PositionId` — a permanent name (every
position has one; renaming is forbidden) that survives arbitrary editing. This slice ships the resolver, a
URL-safe serialization of a `PositionId` (a mini-ADR), and — the substance the brief calls out — the **edit
matrix as permanent model-guarantee tests**: what a block handle resolves to across text edits, `turnInto`,
split, merge, delete, paste, and concurrent editing. Plus a thin `@zettel/editor` userland surface (the
brief's "~20 lines"). No `@zettel/model`/`@zettel/projection` behavior change beyond additive functions.

## Grounding (measured, not assumed)

Pure probes established that block-link resolve is `offsetOf` + `isDeleted` over the existing model — no new
machinery, tombstones do the work (ADR 006/013):
- **text edit elsewhere:** the handle's position tracks (+1 after an insert before it), `exact` stays true, id
  unchanged.
- **`turnInto(P, heading)`:** `{position: same, exact: true}` — the marker id is stable (turnInto sets marks,
  never re-mints the marker).
- **merge / delete** (the block's marker spliced out): `{position: <collapse point>, exact: false}` — resolve
  lands *inside* the merged/neighbor block (the "neighborhood"), tombstone-preserved.
- **split / paste / concurrent** (reasoned + to be pinned): split keeps the original marker with the first
  half (Enter mints a NEW marker for the second half); paste copies get fresh ids so the link stays on the
  original; concurrent edits touch agent-scoped ids, never the handle's.

## Scope

**In (`@zettel/model`):** `resolveBlock(doc, handle): { position: number; exact: boolean }`;
`serializePositionId(id): string` / `parsePositionId(token): PositionId` (the URL-safe format, §B); the
**edit-matrix guarantee tests** (§Gates) and the serialization property tests. **In (`@zettel/editor`):**
`editor.blockHandleAt(offset): string` (serialize the block marker covering an offset) and
`editor.resolveBlockHandle(token): { position, exact }`; a ~20-line userland integration probe. **In (docs):**
a mini-ADR `docs/decisions/014-positionid-url-serialization.md`.

**Out (deferred, each with a reason):** **range links** (anchor-pair links = the comments machinery) → later
slice. **The backlinks-index scan** (enumerate link marks whose value is a block token) → later slice; this
slice makes it *possible* (canonical tokens as map keys) but doesn't build it. **Dead-link target UX**
(tombstone-neighborhood vs notice) → app-level. **URL context** (a `#b:<token>` fragment convention) →
app-level, explicitly out of the ADR. **Probe 2** (mentions), **`@zettel/react`** → held. No
`@zettel/model`/`@zettel/projection` behavior change.

## Architecture

### A. `resolveBlock(doc, handle): { position, exact } | null` (`@zettel/model`)
```
const at = offsetOf(doc, handle);
if (at === null) return null;                                 // foreign id: this name was NEVER in this doc
return { position: at, exact: !isDeleted(doc, handle) };
```
Three distinct outcomes, deliberately kept apart (the deferred dead-link UX needs exactly this distinction):
- **`{ exact: true }`** — the block still exists; `position` is its live marker offset.
- **`{ exact: false }`** — the block WAS here and died (its marker is tombstoned by a merge/delete); `position`
  is the collapse point (its former offset), which after a merge falls inside the surviving/merged block — the
  neighborhood the brief names.
- **`null`** — the id was **never in this document** (a foreign/unknown handle) — no throw, no crash. This is
  categorically different from a dead-but-known block, and callers (and dead-link UX) must be able to tell
  "gone" from "not mine".

Sits beside `resolveAnchor` (ADR 013); block-level, not between-character.

### B. `serializePositionId` / `parsePositionId` (`@zettel/model`) — the mini-ADR format
**Format:** `` `${counter}.${base64urlUnpadded(utf8(agent))}` ``. **Canonical, mandated** so that **token
string-equality ≡ id equality** (tokens are map keys — backlink indexes, anchor caches):
- `counter`: decimal, **no leading zeros** (`String(counter)` for a non-negative integer; reject negative /
  non-integer).
- separator: a single `.`.
- `agent`: **unpadded base64url** of the agent's UTF-8 bytes (`+`→`-`, `/`→`_`, no `=`). Browser+Node safe
  (`TextEncoder` + `btoa`/`atob` with the url-alphabet swap — NOT Node `Buffer`, which isn't browser-safe).
- **`serialize` always emits canonical.** **`parse` is strict** — rejects a non-digit first char (reserved for
  future formats — versioning dispatch for free, no prefix today), a leading-zero counter, a missing/multiple
  `.` (split on the FIRST `.` only — base64url never contains `.`), invalid base64url, and an **empty agent**
  (invalid input). This makes both round-trip properties hold: `parse(serialize(id)) ≡ id` for every valid id,
  and `serialize(parse(t)) ≡ t` for every canonical token (parse throws on non-canonical).
- The **ADR** documents this, records that the base64url-of-JSON alternative was **rejected** (JSON-stringify
  canonicalization isn't guaranteed cross-language, breaking token≡id), states the digit-start version-dispatch
  reservation, notes in one sentence that URL *context* (fragment conventions like `#b:<token>`) is app-level
  and out of scope — the token is the bare id — and carries two `resolveBlock`-contract margins: **`null` means
  the id was never in this doc; `{exact:false}` means it was here and died** (the distinction dead-link UX
  needs), and **a handle names the marker, not the prose** (the split-at-start characterization).

### C. `@zettel/editor` userland surface
- `editor.blockHandleAt(offset: number): string | null` — `const m = blockAt(editor.doc, offset); return m ===
  null ? null : serializePositionId(m)`. The URL-safe handle for the block whose content covers `offset`
  (`blockAt` = nearest preceding marker). Returns **`null` for the implicit head block** — an offset with NO
  preceding marker (text in an unmarked head region) is **unlinkable** (there is no marker to name). Documented
  and tested, regardless of whether the façade currently seeds a leading paragraph marker (defensive by
  contract, not by the seed's happenstance).
- `editor.resolveBlockHandle(token: string): { position, exact } | null` =
  `resolveBlock(editor.doc, parsePositionId(token))`.
- Both require mount (the `need()` guard, like the other commands). Thin one-liners; no new engine state.

### D. Doc-purity / no substrate change
All additive pure functions over the existing store primitives (`offsetOf`/`isDeleted`/`blockAt`) and standard
web base64. No model/projection behavior change; convergence/undo untouched.

## Gates
- **Serialization round-trip + canonicality (property tests, hostile agents):** for agents including unicode,
  `.`, `:`, emoji, whitespace, and long strings — `parsePositionId(serializePositionId(id))` deep-equals `id`,
  AND `serializePositionId(parsePositionId(token))` string-equals `token` (canonical). Empty-agent input to
  `serialize` and an empty-agent-encoding token to `parse` are **rejected**. A non-digit-first token, a
  leading-zero counter, and a padded/invalid base64url are all **rejected** by `parse`. Two equal ids →
  identical tokens (map-key equality); two different ids → different tokens.
- **Edit matrix (the permanent model guarantees — the substance):** with `[P1 "one"][P2 "two"]` and
  `handle = P2`:
  - **text edit** in P1 → `resolveBlock` `{exact: true}`, position shifted by the insert width; id unchanged.
  - **`turnInto(P2, "heading")`** → `{exact: true}`, position unchanged, id unchanged.
  - **split** P1 (Enter mid-"one", e.g. "on|e") → the ORIGINAL P1 marker stays with the first half; a handle
    to P1 resolves to the first half `{exact: true}`; the second half is a NEW marker (different id).
  - **split-at-start** P1 (Enter at the CONTENT START of "one") → characterization: the split moves ALL the
    prose under the NEW marker, leaving P1's marker heading an EMPTY block. A handle to P1 resolves
    `{exact: true}` to that now-empty block — the handle names the MARKER, not the prose (which moved). Pin the
    observed behavior; the ADR margin notes "a handle names the marker, not the prose", and this implies an
    app-level healing option (detect an empty-block handle, re-point to the moved prose) for the dead-link
    conversation later.
  - **merge** (P2's marker spliced out, e.g. Backspace/Delete) → handle to P2 → `{exact: false}`, position =
    the collapse point inside the merged "onetwo" block (a valid in-doc offset, not null).
  - **delete** P2 (marker tombstoned) → `{exact: false}`.
  - **paste** (copy P2's subtree with FRESH ids appended) → the original P2 handle still `{exact: true}` at its
    place; the copy has a DIFFERENT id/token.
  - **concurrent** (a remote agent's edits rebased in) → the local handle's resolve is unchanged (agent-scoped
    ids; nothing the remote did touches P2's id).
- **`resolveBlock` foreign id:** a `PositionId` never in the doc → **`null`** (no throw/crash) — distinct from
  a dead-but-known block's `{exact: false}`.
- **`blockHandleAt` head block:** an offset with no preceding marker (an implicit/unmarked head block) →
  **`null`** (unlinkable), tested explicitly (construct a doc whose first content has no leading marker).
- **Userland probe (`@zettel/editor`, ~20 lines):** `createEditor()` → mount → type two blocks →
  `const h = editor.blockHandleAt(<offset in block 2>)` (a non-null string) → edit block 1 (type) →
  `editor.resolveBlockHandle(h)` still `{exact: true}` and points into block 2 → merge block 2 away →
  `resolveBlockHandle(h)` `{exact: false}` in the neighborhood. The handle is a plain string that survived real
  edits.

## Success criteria / verdict
A marker `PositionId` is a permanent block handle: `resolveBlock` returns `{position, exact}` (ADR-013's
block-level sibling), and a canonical URL-safe token round-trips with token≡id equality — proven by property
tests over hostile agents and by the edit-matrix guarantee tests (text-edit/turnInto/split/merge/delete/paste/
concurrent) that hold as permanent model invariants, plus a ~20-line `@zettel/editor` userland probe. The
verdict confirms the format's canonicality + version-dispatch reservation, that resolve reuses existing
primitives (no substrate change), and names the deferrals (range links, backlinks index, dead-link UX,
Probe 2 / `@zettel/react`).

## Deferrals
Range links (comments) → later slice. Backlinks-index scan → later slice (enabled, not built). Dead-link UX →
app-level. URL fragment convention → app-level (out of ADR). Probe 2 (mentions), `@zettel/react` → held for a
dedicated design slice.
