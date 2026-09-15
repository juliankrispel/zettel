# 027 — Signed transactions: the `tv:1` envelope

*Status: Proposed (slice 3 of the Kasten decomposition). Companion spec:*
`docs/superpowers/specs/2026-08-28-kasten-identity-design.md` *— they are reviewed as one.*

## Context

**2026-09-10 amendment:** [ADR 028](028-sealed-records-tv2.md) adds sealed `tv:2` records and
becomes the default for new signed births. This ADR remains the clear `tv:1` contract. Regime
is fixed at birth; neither format may be mixed into the other. Signatures on `tv:2` cover
ciphertext, so the relay retains offline chain verification without reading operations.

`txn-io.ts` has said since its first line that `tv:0` is explicitly NOT frozen — "a real
format starts at a declared version with its own ADR." This is that ADR. Kasten's identity
slice needs transactions that carry proof of who wrote them, verifiable from the record's
own bytes with no registry anywhere, because the p2p slice's relay is dumb by design and a
record that travels must prove itself.

## Decision

### The envelope

`tv:1` is `tv:0` plus five optional-by-position, mandatory-by-context fields (`revoke` added by
the 2026-08-29 amendment and founding `mint` by the 2026-09-15 amendment below):

```
{
  "tv": 1,
  "agent": <seat name>,          — unchanged
  "range": <counter range>,      — unchanged
  "seq": <lamport>,              — unchanged
  "meta": { ... },               — unchanged (door, message, claimed time)
  "ops": [ ... ],                — unchanged
  "key": <pubkey>,               — the SIGNER's Ed25519 public key, base64url, 32 bytes decoded
  "grant": { "seat": <name>, "keys": [<pubkey>] },   — present on grant txns only
  "revoke": { "grant": <filename>, "frontier": <n> },— present on revoke txns only (§ amendment)
  "mint": { "parents": [], "salt": <base64url> },  — present on new clear foundings (§ amendment)
  "sig": <signature>             — base64url Ed25519. Field ORDER in the stored bytes is
                                   canonicalJson's alphabetical order (so `sig` precedes
                                   `tv`, not the reverse) — the invariant that matters is
                                   not position but that the signed payload IS the canonical
                                   serialization with `sig` absent, produced by the one
                                   canonical writer; a bespoke non-alphabetical ordering
                                   would be a second canonicalization, which this ADR rejects
}
```

- **`key` is the signer's full public key, embedded.** No key ids, no indirection: the
  record must verify offline from its own bytes. 32 bytes per txn is cheap; a registry is
  not.
- **`grant.keys` is a LIST, length exactly one in this slice.** The membership lookup is
  list-shaped from birth (`key ∈ binding[agent]`), so key rotation someday is a length
  change, not a format change. The door is unlocked; the room is not built. Enforced:
  a grant whose `keys` length is not 1 is not chain-valid.
- `tv:0` envelopes are untouched, byte-identical, forever. A `tv:0` txn in an unsigned
  record is the only kind there is; a `tv:0` txn in a *signed* record quarantines (spec §4).

### The signing payload — and the fixed point

The signature covers **the canonical serialization of the envelope with `sig` absent** —
absent, not null. Concretely: `sign(privkey, utf8(txnToJson(envelope_without_sig)))`.

The envelope already carries `agent` and `range`, and the filename derives from exactly
those two, so the file's identity is inside the signed bytes; a renamed file fails
verification by construction: `classifyRecord`'s fold quarantines any `tv:1` file whose name
differs from its own envelope's `<agent>.<range>.json` (Ruling 12, task-7 review) — the
signature alone covers `agent`/`range`, but says nothing about the filename a hostile write
carried them under, and `POST /txn` is the first surface where a caller can supply the two
independently. The door (`tools/zettel-cli/src/txn-door.ts`) enforces the identical check
before signing or accepting a write, so the gap closes on both the read side and the write
side, not just one.

**For signed records, the canonical serialization IS the stored form.** The door
canonicalizes once to sign, and the byte string it signed — plus the appended `sig` field,
emitted by the same canonical writer — is what lands on disk. After that instant, "moves
opaque JSON verbatim" and "canonical" coincide: relays, copies, and exports move the bytes
untouched and the signature keeps verifying. The doctrinal carve-out from the butler's
verbatim law exists only at the moment of signing, then collapses.

Two gates make this real rather than claimed:

1. **Idempotence**: `canonicalize(canonical bytes) === canonical bytes`, byte-for-byte,
   for `tv:1` envelopes with and without `sig`.
2. **Verify-against-disk**: verification in every test reads the FILE, never the in-memory
   object that produced it. A signature that verifies pre-write and fails post-round-trip
   is the failure class this gate exists for.

`canonicalizeTxn` (client-core) learns `tv:1`: it must round-trip `key`, `grant`, and
`sig` byte-stably. A canonicalization that drops or reorders them is a signature-breaking
bug, gated by (1)+(2).

### Verification is a property of the SET, never of arrival order

(Normative here because the envelope is where the temptation lives; the full fold is the
spec's §3.) A `tv:1` txn is **chain-valid** iff its `sig` verifies under `key` AND `key`
is authorized for `agent` by the record's membership — where membership is the least
fixpoint over the *set* of txn files:

- seed: the founding self-grant — and the signedness anchor is one rule, spec §2: a
  record is signed iff the **canonically-first transaction of the whole set** is a
  chain-valid founding self-grant (first txn of the record, never "first self-grant
  found"). It puts the founder key in the authorized set, bound to the founder seat;
- closure: a chain-valid grant txn adds `grant.keys` bound to `grant.seat`.

No step of the fold may consult arrival order, directory order, or wall clock. Two
replicas holding the same set of files compute the same authorized set and the same
quarantine set, whatever order the files arrived in. The gate is adversarial: shuffle
arrival order across replicas, assert identical quarantine sets.

## Consequences

- The txn format has a declared version at last; `PROTOCOL_VERSION` bumps when the wire
  starts carrying `tv:1` (the serve routes' shapes are unchanged; the bump is for the
  frame's payload dialect).
- Every reader of raw envelopes (`decideWake`'s envelope-only parse, the browser's
  integrate path, `loadDoc`) must tolerate the three new fields — additive, so `tv:0`
  readers of `tv:1` files degrade to quarantine-or-skip, never to misreading.
- Signing adds one Ed25519 operation per write and one per txn per cold load —
  `node:crypto`, no new dependencies. Measured before merge; a cold-load fold over a
  300-txn record must stay unnoticeable.

## Amendment (2026-08-29, sync slice)

Kasten's sync slice (design doc `docs/superpowers/specs/2026-08-29-kasten-sync-design.md` §5)
needs a way to eject a departed or lost key from a record's write authority. The mechanism is
retirement-by-name (ADR 019) applied to keys, and it is a strict-schema amendment to the `tv:1`
envelope this ADR defines — not a new format.

**The allowlist gains `revoke`.** `parseAnyTxn`'s top-level field set for `tv:1` is now
`{tv, agent, range, seq, meta, ops, key, grant, revoke, sig}`; an envelope carrying any other
top-level key is still strict-rejected, unchanged. The new field's own shape is equally strict:

```
"revoke": { "grant": <filename of the grant txn being retired>, "frontier": <non-negative integer> }
```

no extra keys, `grant` a string, `frontier` a non-negative integer. `grant` is the FILENAME of the
chain-valid grant txn the revoke retires — never "the seat's current key," never anything resolved
by arrival order; the revoked seat is derived from that named grant's own `grant.seat`. `frontier`
is the revoker's *claim* of the highest counter of the revoked seat's writes their replica held at
revocation time — unverifiable by construction (spec §5's "the honest limit").

**The frontier rule, a pure function of the set:** where a chain-valid revoke retires a seat's
grant at frontier F, a txn signed by that seat is chain-valid iff `rangeEnd(range) ≤ F` — at or
under, valid forever, in every replica and every arrival order; above, never, in every replica and
every arrival order. This is checked in `classifyRecord`'s fold, not only at the door, for the
reason spec §5 names: doors-only still lets a third replica diverge (one replica accepts an
above-frontier write before the revoke arrives, and the frontier alone can never retroactively
un-admit it without a set-level check on read). Authority to revoke mirrors granting (founder
revokes anyone; a non-founder revokes only seats sorting strictly below their own; self-revocation
is always allowed), and where two chain-valid revokes retire the same seat, §3a rule 2's
canonical-first adjudication governs, reused verbatim. A revoked seat name is never re-granted.

**Binary compatibility.** A pre-amendment (0.41.x and earlier) binary meeting a `revoke` txn does
not recognize the field, so `parseAnyTxn`'s strict allowlist rejects that ONE file — the txn
carrying `revoke` strict-quarantines, named, and every other file in the record keeps reading
normally. This is the designed degradation: an 0.42.0 binary that has never heard of revocation
still converges on every txn it CAN parse, and loses nothing about the revoke itself beyond not
knowing to enforce it — it does not brick, and it does not silently misread the revoke as some
other kind of txn.

**Why this is retirement-by-name, not a new register**, in Julian's own words (2026-08-29 ruling,
near-verbatim): "Frontier-quarantine is retirement-by-name over a counter range — the revoke names
the grant file it retires and the frontier is part of the retirement's content, a pure set function
whose excluded set only grows; it is ADR 019's lineage, never a comparison-resolved register —
re-reading history was never the sin, consulting arrival was, and no step here does."

**The paradox law** (fix round 2, controller ruling, 2026-08-29): a self-defeating revocation —
one that would invalidate itself through the frontier it declares — is deterministically void: the
record reads as if that revoke instrument were never written, chosen over letting the fold
oscillate forever the same way canonical-first is chosen over a tie, and by the identical
discipline — a pure function of the set, never of arrival order.


## Amendment — 2026-09-15: a salt in clear founding bytes (row 143b)

The tv:1 allowlist gains `mint`, with the same `{ parents: string[], salt?: string }`
shape and strict parser used by tv:2. New clear foundings carry `mint: { parents: [],
salt: <fresh 16-byte base64url salt> }`. When a clear founding carries a mint, it must
have a salt and no parents. It creates no encryption epoch.

The canonical serializer and signature include `mint`; changing or removing it fails
signature verification. `recordIdOf` stays the SHA-256 hash of the founding file bytes.
A seat's reused signing key no longer makes two new clear births byte-identical.

Legacy clear foundings omit `mint`, still verify, and keep their IDs. Nothing rewrites
stored transactions. Row 143c separately rules refusal of sharing unsalted records.
Older strict readers reject the new field by name; update hosts and relays before
using newly salted clear records with them.
