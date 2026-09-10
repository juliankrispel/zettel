# 028 — Sealed records: the `tv:2` envelope

Status: Implemented, 2026-09-10. Extends [ADR 027](027-signed-transactions-tv1.md).
The [E2EE design](../superpowers/specs/2026-09-02-colophon-e2ee-design.md) specifies the wire constructions and epoch rules.

## Context

A signature proves authorship but leaves the relay able to read a record. Removing membership
also cannot remove plaintext already copied. Sealed records keep the relay blind to content
and close future epochs to revoked members, while retaining offline verification and append-only sync.

## Decision

New signed records are sealed by default. `clear: true` at birth chooses the existing `tv:1`
regime. The founding transaction fixes the regime forever; mixed-regime files are refused or
quarantined. Existing clear and unsigned records retain their format.

| `tv:2` field | Meaning |
| --- | --- |
| `tv` | Format version, `2` |
| `agent`, `range`, `seq` | Seat, counter range, Lamport sequence; the filename stays `<agent>.<range>.json` |
| `key`, `sig` | Ed25519 public key and signature over the canonical envelope without `sig` |
| `grant` | Membership grant, including the grantee's X25519 `box` public key |
| `revoke` | Grant identifier and accepted frontier |
| `mint` | Epoch creation; parents and, at birth, a random record salt |
| `wraps` | Epoch keys wrapped to named members |
| `epoch` | Epoch sealing this file |
| `enc` | AES-256-GCM ciphertext of canonical `{meta, ops}`, including nonce and authentication tag |

HKDF-SHA256 derives a separate content key per record salt, epoch, and filename. Ephemeral-static
X25519 wraps deliver epoch keys. The signature covers the ciphertext and all chain fields, so
the relay verifies without decryption. Frozen vectors pin the byte-level constructions.

Epochs are transactions in the same record. Grants wrap readable history to the new member;
revokes mint an epoch for the survivors. A writer uses an untainted, fully covered tip or first
heals the joined tips. When no member holds enough history to heal, the write refuses by name.
Concurrent fully covered heals are valid; no leader or coordination service is introduced.

Content B sealed under a partition's epoch before learning A's revocation is readable by the
revoked seat forever. **That is the inherent cost of a partition and this spec accepts it in
this sentence**: B would have let that seat read through the relay regardless. After union, a
writer heals tainted tips before writing; the new epoch excludes all revoked seats.

Join proofs bind both the signing and box public keys. A relay cannot replay an honest claim
with its own box key. Older clear claims without a box retain the previous two-field proof;
sealed claims require a box.

Canonical disk, relay, and default export bytes remain sealed, including `base.json`. Hosts
unseal using their local keystore. Protocol 6 adds the regime to record metadata and serves
unsigned, `tv:1`-shaped readings over loopback. The browser never holds a key or performs crypto.
The butler receives one `readView` snapshot callback; its relay routes still return stored bytes.
SSE arrivals carry filenames, and subsequent reads obtain the current view.

Unreadable transactions retain their identity as empty views labelled “sealed to others,” with
their epoch named. A later grant can replace a placeholder without duplicating its log entry.
A missing base key prevents replaying later operations against a false base. Authentication or
signature failure is corruption, not an unreadable-member placeholder.

## Consequences

- CLI reads require a member key in this machine's keystore. MCP reads report the regime,
  epoch tips, heal debt, and named absences. Revocation receipts state precisely what closed.
- A plaintext export is a reading: its signatures do not verify and it cannot be re-shared or
  re-imported as the original record. Default export preserves ciphertext.
- The relay still sees membership, public keys, epoch relationships, filenames, sequence and
  counter ranges, ciphertext sizes, timing, and join claims. Local hosts and browser sessions
  have plaintext access; this does not protect against a compromised member endpoint.
- Revocation preserves already-readable history. It cannot undo disclosure before revocation,
  including writes made by a partitioned member who has not learned the revocation.
- Assets, key rotation, multiple devices per seat, packs, snapshots, and direct transport remain
  separate work. Record E2EE does not promise encrypted asset bytes.
- Successful decryptions share a bounded 4,096-entry process cache across durable and browser
  reads. Evicted entries may be decrypted again; absent keys and authentication failures are
  never cached as plaintext.

The completion checks and departures from the original task breakdown are recorded in the
[implementation plan](../superpowers/plans/2026-09-02-colophon-e2ee.md).
