# 027 — Signed transactions: the `tv:1` envelope

*Status: Proposed (slice 3 of the Kasten decomposition). Companion spec:*
`docs/superpowers/specs/2026-08-28-kasten-identity-design.md` *— they are reviewed as one.*

## Context

`txn-io.ts` has said since its first line that `tv:0` is explicitly NOT frozen — "a real
format starts at a declared version with its own ADR." This is that ADR. Kasten's identity
slice needs transactions that carry proof of who wrote them, verifiable from the record's
own bytes with no registry anywhere, because the p2p slice's relay is dumb by design and a
record that travels must prove itself.

## Decision

### The envelope

`tv:1` is `tv:0` plus three optional-by-position, mandatory-by-context fields:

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
