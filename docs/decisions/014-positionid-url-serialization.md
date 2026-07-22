# 014 — Canonical URL-safe `PositionId` serialization

- **Status:** Accepted — `serializePositionId`/`parsePositionId` are shipped, property-tested.
  The block-link consumer (`resolveBlock`, `@zettel/editor`'s `blockHandleAt`/
  `resolveBlockHandle`) is a later task in this slice; this ADR fixes the token format ahead
  of that consumer so the contract doesn't shift under it.
- **Date:** 2026-07-22
- **Relates to:** `packages/model/src/ids.ts` (`PositionId`, `pidEquals`,
  `serializePositionId`, `parsePositionId`), `packages/model/src/id-serialize.test.ts`,
  [ADR 013](013-anchor-resolve-exactness.md) (`resolveAnchor`'s `{ position, exact }` shape —
  `resolveBlock` is its block-level sibling), `docs/superpowers/specs/2026-07-22-probe3-block-links-design.md`.

## Context

A block link needs to name a `PositionId` (`{ agent: AgentId; counter: number }`) in
contexts a raw object can't survive: URLs, a backlink index's map keys, serialized anchor
caches. That requires a **string** encoding of a `PositionId` — and because the string is
going to be used as a map key (a backlink index keyed by block token) and compared for
equality across serialize/parse round-trips done by different code paths (an editor
producing a handle, a backlink index looking one up), the encoding has to be **canonical**:
there must be exactly one valid string for a given id, so that string equality on tokens
is equivalent to `pidEquals` on the ids they denote. A non-canonical encoding (e.g. one
where padded and unpadded base64 both decode to the same id) would silently break that
map-key contract — two semantically-identical ids could produce different-looking tokens,
or worse, two different-looking tokens could collide on decode without being flagged.

## Decision

### Format

```
${counter}.${base64urlUnpadded(utf8(agent))}
```

`serializePositionId(id: PositionId): string` always emits this canonical form:
- `counter` as its canonical decimal string — `String(counter)`, which for a non-negative
  integer has no leading zeros (`0` renders as `"0"`, not `""` or `"00"`).
- a single `.` separator.
- `agent`, UTF-8 encoded then base64url-encoded (RFC 4648 §5: `+`→`-`, `/`→`_`) with
  **padding stripped** (no trailing `=`).

`parsePositionId(token: string): PositionId` is **strict**, not lenient — it round-trips
canonical tokens and **rejects** everything else rather than normalizing it:
- **non-digit-start** tokens are rejected outright (see Version dispatch, below).
- the counter segment must match `0|[1-9][0-9]*` — no leading zeros, no `+`/`-` sign.
- the split is on the **first** `.` (base64url's alphabet never contains `.`, so this is
  unambiguous); a missing `.` is rejected.
- the agent segment must be non-empty, match the base64url alphabet (`[A-Za-z0-9_-]+`), and
  **re-encoding the decoded agent must reproduce the exact same segment** — this catches
  padded input (`==`), non-canonical padding, and any base64 variant that decodes but
  wouldn't have been what `serializePositionId` produced.
- an empty agent (id-side) is rejected by both `serializePositionId` and `parsePositionId`
  — there is no valid token for `{ agent: "" }`.
- the counter is bounded to the JS safe-integer range `[0, 2^53-1]`
  (`Number.MAX_SAFE_INTEGER`): `serializePositionId` rejects an out-of-range counter, and
  `parsePositionId` rejects any token whose counter segment isn't a canonical safe integer
  — shape (`0|[1-9][0-9]*`) alone isn't enough, since `Number(counterStr)` rounds lossily
  above `2^53-1` and would otherwise let two distinct out-of-range counter strings collide
  on the same parsed id, so `serialize(parse(t)) === t` holds for every token
  `parsePositionId` accepts.
- `parsePositionId` always throws a clean `Error` on a malformed token — including a
  malformed base64url segment, which would otherwise reach `atob` and throw a
  `DOMException` (not `instanceof Error` in browsers); the implementation re-throws that
  as an `Error` so callers filtering on `instanceof Error` never miss it.
- agent ids **must be well-formed Unicode** (no unpaired UTF-16 surrogates):
  `serializePositionId` rejects a non-well-formed agent rather than silently collapsing it.
  `TextEncoder.encode` maps every lone surrogate to the same U+FFFD replacement bytes, so
  without this guard distinct agents like `"\uD800"`, `"\uDC00"`, `"\uDFFF"` would all
  serialize to the identical token — a silent collision that breaks token≡id canonicality.
  This is a precondition on the otherwise-unvalidated `AgentId = string` type.

Implementation uses `TextEncoder`/`TextDecoder` and `btoa`/`atob` — available as globals in
both browsers and Node — rather than Node's `Buffer`, keeping `@zettel/model` environment-
agnostic (it targets `lib: ["ES2022"]` only, no `DOM`, no `@types/node`; `ids.ts` carries
local ambient declarations for these four globals rather than widening the package's lib).
`String.fromCharCode` is applied in `0x8000`-byte chunks when building the binary string for
`btoa`, so a multi-kilobyte `agent` doesn't blow the JS engine's argument-count limit on
spread calls.

### Why canonical (token ≡ id)

Canonicality is the entire point: it is what lets a token stand in for an id as a map key.
Concretely, this slice's two round-trip properties only *both* hold if the format is
canonical in both directions:
- `parsePositionId(serializePositionId(id))` deep-equals `id` (`pidEquals`) for every valid
  id — ordinary round-trip correctness.
- `serializePositionId(parsePositionId(token))` string-equals `token` for every token
  `parsePositionId` accepts — canonicality. This is the property that fails first if
  `parsePositionId` is lenient (e.g. if it accepted padded base64): a padded token and its
  unpadded canonical form would both parse to the same id, but only one of them would
  survive `serialize(parse(t)) === t`, and a consumer using either as a map key would miss
  hits produced by the other.

Given both properties, `serializePositionId(a) === serializePositionId(b) ⟺ pidEquals(a, b)`
falls out directly — the token-equality-mirrors-id-equality property this slice also tests.
Without it, a backlink index keyed by token could hold two entries for what's semantically
one block, or a lookup using a differently-encoded (but equal) token could silently miss.

### Version dispatch: digit-start reservation

`parsePositionId` rejects any token that doesn't start with `[0-9]`. This isn't accidental
strictness — it reserves the non-digit-start token space for a **future format** (e.g. a
versioned or prefixed encoding) without this slice having to pick a prefix scheme now.
Today there is exactly one format (this one, unprefixed, dispatched on "starts with a
digit" because the canonical counter always does), and `parsePositionId` throws on anything
else rather than guessing. A future format can claim any non-digit-start prefix it likes
(`v2:...`, `b:...`, etc.) and today's `parsePositionId` already rejects it correctly as
"not this format" rather than misparsing it.

### Rejected alternative: base64url-of-JSON

An earlier option was `base64urlUnpadded(JSON.stringify(id))` — encode the whole id as JSON,
then base64url the result. This was **rejected** because `JSON.stringify`'s canonicalization
is not guaranteed across implementations: while V8/Node/browsers today preserve
insertion-order keys for string-keyed objects, `JSON.stringify({ agent, counter })` and
`JSON.stringify({ counter, agent })` are different strings for the same logical value, and
nothing in the JSON or ECMAScript spec *requires* one canonical key order — it is
observed engine behavior, not a cross-language guarantee. A format whose canonicality
depends on an unenforced convention breaks exactly the property this ADR exists to
guarantee (token ≡ id), the moment two code paths construct the record with keys in a
different order, or the encoding needs to interoperate with a non-JS implementation. The
explicit `counter.base64url(agent)` format has no such ambiguity: there is exactly one
field order because there is no object, just two fixed positional segments.

### `resolveBlock` contract margins (forward reference)

This ADR's token format is the encoding for handles that a later task's `resolveBlock`
resolves back to a document position. Two margins of that (not-yet-implemented) contract
are recorded here because they shape what "the token" is allowed to mean, independent of
how it's resolved:
- **`null` means the id was never in this document** — a foreign/unknown handle — distinct
  from a handle that names a real, formerly-present block.
- **`{ exact: false }` means the block named by this id was here and died** (its marker
  was tombstoned by a merge or delete) — distinct from `null`. `resolveBlock` reports the
  collapse point, not a crash, so dead-link handling (deferred, app-level) can tell "gone"
  from "not mine."

A related margin for anything that *produces* a handle (not this ADR's concern to resolve,
but relevant to what the token names): **a handle names the marker, not the prose**. If a
block is split such that its prose moves under a new marker (split-at-start), a handle to
the original marker still resolves `{ exact: true }` — to the marker, now heading whatever
content it has (possibly empty) — not to wherever its original prose ended up. The token is
an id, not a content pointer.

### Out of scope: URL context

This ADR fixes the bare token format only. Any URL *context* around it — a fragment
convention such as `#b:<token>`, query-parameter placement, escaping within a larger URL —
is an app-level concern, not this ADR's.

## Consequences

- `packages/model/src/ids.ts` gains `serializePositionId`/`parsePositionId`; no existing
  export's signature or behavior changes.
- Any future consumer that needs a *different* format (e.g. a shorter or human-readable
  encoding) must use a non-digit-start prefix — it cannot silently coexist with unprefixed
  digit-start tokens, by construction.
- `parsePositionId`'s strictness means a hand-edited or subtly-corrupted token (extra
  padding, reordered fields — not applicable here since there are no named fields, but e.g.
  a manually re-padded base64 segment) is a **rejection**, not a silent misparse. Callers
  that need to tolerate legacy/foreign tokens must catch and handle the thrown error
  explicitly; there is no lenient fallback mode.
- The `resolveBlock`/`blockHandleAt`/`resolveBlockHandle` consumer surface and the
  edit-matrix guarantee tests referenced above are implemented in a later task of this
  slice; this ADR does not change `@zettel/model`'s resolve/query surface, only its
  serialization surface.
