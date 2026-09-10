# Colophon E2EE — sealed records over a blind relay

Status: design, brainstormed 2026-09-02 with Julian. Rulings recorded in §0. Supersedes the
provisional metadata list in `docs/e2ee-demo-plan.zettel` (that record's open decisions are all
answered here) and amends the sync design's §7 map (`2026-08-29-kasten-sync-design.md`). The host
app is **Colophon**; "Kasten" in earlier specs is the retired name for the same thing.

## 0. Rulings

1. **Guarantee at launch: blind relay plus read-eviction.** The relay and whoever runs it never
   read content. Revoking a member closes the future to them: nothing sealed after the revoke's
   epoch is readable by the revoked seat. Erasure of a seat's past contributions is out of scope
   and stays the hosted-workspace record's open problem.
2. **Epochs ride in the record.** Key material travels inside signed transactions the record
   already has (grant, revoke) and one new minting shape (heal). No side channel.
3. **Chain in clear, content sealed.** The relay sees exactly the fields its fold reads today.
   Operations and metadata are one authenticated ciphertext.
4. **Design both riders, build neither yet.** Packs and newcomer snapshots are specified (§9) and
   their envelope slots reserved; this slice ships sealed base plus full ciphertext replay.
5. **Sealed is a birth property, and the default.** A record is sealed from its founding
   transaction or never. Records born at the host seal unless the caller says `clear` at birth
   (`zettel_create_record`); a share carries whatever regime the record was born under.
   Existing clear records stay clear; sealing one means export and re-create, the same law as
   signing. (Corrected 2026-09-02: an earlier draft put the flag on `zettel_share`, which
   contradicts birth.)
6. **Approach A, sealed everywhere.** The sealed envelope is the canonical signed form on the
   host's disk, at the relay, and in exports. The host unseals on read. One byte form per
   transaction, so manifests agree and ADR 027's "canonical is stored" law stands.
7. **Epoch identity is a transaction, never a counter** (Julian's push 1). Concurrent revokes
   coexist as distinct epochs; the fold decides when a heal is owed; duplicated heals are wasteful,
   not wrong.
8. **Nonce safety is structural** (push 2): a per-file subkey derived from the epoch key.
9. **Wraps are ephemeral-static, specified to the byte, with frozen vectors** (push 3). No
   hand-rolled Ed25519-to-X25519 map: each seat publishes a second, X25519 box key.
10. **One record, one regime, enforced at door, gate, and fold** (push 4).

## 1. What this is, and the threat it answers

A sealed record is a signed record (ADR 027) whose transactions carry their operations as
ciphertext. Members hold the content keys; the relay holds bytes it cannot read; hosts re-verify
signatures over the ciphertext and unseal only for seats whose key they hold.

The adversary is the relay and anyone who can read its disk, logs, or wire: they must not learn
document content, comments, mentions, or claimed metadata. They do learn who wrote, how much, in
what order, and when it arrived (§2.4). The adversary is **not** a member: a member who leaks is a
member, and revocation is the only remedy for that, applied by the existing rank rules.

Signing is unchanged. Sealing sits beside it at the same doors.

## 2. The `tv:2` envelope

### 2.1 Fields

A `tv:2` transaction is a `tv:1` transaction with `ops` and `meta` removed from the clear and
sealed into `enc`, plus the fields that carry keys. The strict allowlist for `tv:2`:

| field    | clear | meaning                                                                          |
|----------|-------|----------------------------------------------------------------------------------|
| `tv`     | yes   | `2`                                                                              |
| `agent`  | yes   | seat, as `tv:1`                                                                  |
| `range`  | yes   | counter range, as `tv:1`; with `agent` it is the file name                       |
| `seq`    | yes   | Lamport seq, as `tv:1` (the frontier rule reads it)                              |
| `key`    | yes   | signing public key, as `tv:1`                                                    |
| `grant`  | yes   | as `tv:1`, plus `box`: the grantee's X25519 public key (§3.1)                    |
| `revoke` | yes   | as `tv:1` (sync amendment to ADR 027)                                            |
| `mint`   | yes   | this transaction mints a new epoch named by its own file name (§4.2)             |
| `wraps`  | yes   | list of wrapped epoch keys, each to one seat (§3.3)                              |
| `epoch`  | yes   | the epoch name whose key seals `enc`                                             |
| `enc`    | yes   | base64url of nonce ‖ ciphertext ‖ tag over the sealed half (§2.2)                |
| `sig`    | yes   | Ed25519 over the canonical envelope with `sig` absent, exactly as `tv:1`         |

Reserved, refused by the allowlist until their slices land: `pack`, `snapshot` (§9).

The signature covers the ciphertext, so tampering fails at the signature check, before any
unsealing and without any key. That is what lets the relay's gate keep working unchanged.

### 2.2 The sealed half

The plaintext is the canonical JSON of `{ meta, ops }`, exactly the two objects a `tv:1` envelope
carries under those names, serialised by the same canonical writer. Nothing else goes inside:
grants, revokes, mints, and wraps are clear by construction, because the fold reads them.

Sealing is AES-256-GCM under a **per-file subkey**, never the epoch key directly:

```
subkey = HKDF-SHA256(ikm = epochKey, salt = empty,
                     info = "zettel/seal/v1" ‖ 0x00 ‖ recordSalt ‖ 0x00 ‖ epochName ‖ 0x00 ‖ fileName,
                     length = 32)
nonce  = 12 random bytes
aad    = recordSalt ‖ 0x00 ‖ fileName
enc    = base64url(nonce ‖ AES-256-GCM(subkey, nonce, plaintext, aad))
```

`fileName` is `<agent>.<range>.json`, known before signing because the allocator fixes the range
first. `recordSalt` is the record's binding token (§2.3). The subkey makes nonce reuse across
files unconstructible; the random nonce covers the one case a subkey cannot, a client re-sealing
different plaintext under the same file name after a crash. The associated data binds the
ciphertext to this record and this file for a decryptor that skipped signature verification,
which no shipped reader does, and it costs nothing.

### 2.3 The record salt

Every construction here binds to the record. The record id is the hash of the founding
transaction's bytes (sync §2), and the founding transaction's own `enc` and wraps must bind to
something, so the id cannot be it. The founding transaction's `mint` therefore carries `salt`:
16 random bytes, base64url. Every info string and associated datum in this spec uses
`recordSalt` where a reader would expect the record id. The salt is inside the founding bytes, so
the record id covers it; two records with the same founder and the same first file name still
seal under different salts.

### 2.4 What the relay sees, exactly

This list replaces the demo plan's provisional one. Nothing is hidden merely because no surface
displays it.

- Every clear field of §2.1: seats, signing keys, box keys, grants, revokes, mints, wraps (which
  seats could read which epoch, and when), the epoch each file is sealed under, seq, range.
- File names, so authorship and volume per seat; ciphertext lengths; arrival times; request
  timing and endpoints.
- The manifest: `(name, hash)` per file.
- Join requests: seat, signing key, box key, proof (sync §6).
- **Not** seen: operations, inserted or deleted text, marks, links, comments, replies, mentions,
  the `-m` message, the claimed time, the door, the origin.

Presence, selection, and working-state frames never reach the relay today and still do not; they
are loopback-only between Newsprint and its host and are named here as out of the boundary.

### 2.5 Regime

The founding transaction's `tv` fixes the record's regime: `tv:2` is sealed, `tv:1` is clear,
forever. `classifyRecord` reports `regime: "sealed" | "clear"` beside signedness.

A `tv:1` file into a sealed record, or a `tv:2` file into a clear record, is:

- **refused at the host's door**, before minting, with the exact sentence
  `sealed record: <name> is a clear (tv:1) transaction, and this record has been sealed since
  birth; nothing was written.` (mirror: `clear record: <name> is a sealed (tv:2) transaction, and
  this record has been clear since birth; nothing was written.`);
- **refused at the relay's gate** with the same sentence in the 4xx body;
- **skipped by the fold** with a loud receipt in the existing `skipped` list, reason
  `regime: clear transaction in a sealed record` (mirror), never silently applied and never
  fatal.

An older build that does not know `tv:2` refuses the file at `parseAnyTxn`'s version dispatch
(`identity: unsupported txn format tv 2`, which fires before the allowlist) and quarantines it by
name, the same path the `revoke` amendment proved: a reader that cannot read a file says so and
keeps reading the rest. The plan's first task proves this claim red-first rather than trusting it.

## 3. Keys

### 3.1 The box key

Every seat holds two keys in the keystore (`$XDG_DATA_HOME/zettel/keys/<seat>.pem`, 0600): the
Ed25519 signing key it has today and an X25519 box key, minted together the first time either is
needed. The box public key is published in the clear as `grant.box` on the seat's grant, SPKI DER
base64url like `key`. The founding self-grant publishes the founder's. A grant without `box` in a
sealed record is refused at the door: a member who cannot be wrapped cannot read, so admitting
them would be a lie about what membership means.

The birational Ed25519-to-X25519 map is deliberately not used. One extra published field is
cheap; a hand-written curve map in the one file where a slip is the whole game is not.

### 3.2 Epoch keys

An epoch key is 32 random bytes from the host's CSPRNG, held in memory by the host and persisted
only wrapped. A host recovers every epoch it can read by unwrapping from the record on load, so
the keystore holds seat keys only and the record holds the rest. Nothing about epochs lives in
sync state.

### 3.3 The wrap, to the byte

A wrap seals one epoch key to one seat. Ephemeral-static: a fresh X25519 pair per wrap, so the
same granter-grantee pair never derives the same secret twice and no nonce discipline is asked of
anyone.

```
eph            = fresh X25519 key pair
shared         = X25519(eph.private, grantee.box)
okm            = HKDF-SHA256(ikm = shared, salt = empty,
                   info = "zettel/wrap/v1" ‖ 0x00 ‖ recordSalt ‖ 0x00 ‖ epochName ‖ 0x00
                          ‖ granterSeat ‖ 0x00 ‖ granteeSeat ‖ 0x00 ‖ grantee.boxRaw32
                          ‖ 0x00 ‖ eph.publicRaw32,
                   length = 44)
wrapKey        = okm[0..32]
wrapNonce      = okm[32..44]
aad            = recordSalt ‖ 0x00 ‖ epochName ‖ 0x00 ‖ granteeSeat
ct             = AES-256-GCM(wrapKey, wrapNonce, epochKey, aad)        // 32 + 16 bytes
wrap           = { epoch: epochName, to: granteeSeat, eph: base64url(eph.publicRaw32),
                   ct: base64url(ct) }
```

The nonce is derived, not random, because the ephemeral secret is fresh per wrap and the
derivation is then unique by construction; this is libsodium's sealed-box shape. Seats are their
UTF-8 bytes. `0x00` is a single separator byte, which no seat name and no file name contains.

The info binds the grantee's key bytes, not only the seat name, so a wrap is sealed to the exact
key it was made for rather than to a name a different key could one day answer for. Both ends
already hold those bytes.

An all-zero shared secret is refused before derivation, on both the wrapping and the unwrapping
side (RFC 7748's contributory-behaviour check). The chain already stops a non-member injecting a
low-order public key; this is the one-line belt in the one file where a slip is the whole game.

Unwrapping is the same derivation with `X25519(grantee.boxPrivate, eph.public)`. A wrap that
fails its tag is reported and skipped; it never poisons the fold.

### 3.4 Vectors

Frozen fixtures under `packages/collaboration/src/fixtures/e2ee-vectors/`: for the seal, the
subkey, and the wrap, each with fixed inputs (keys, salt, names, ephemeral secret, nonce) and the
expected bytes. Every host implementation must reproduce them. A vector suite is the only way two
hosts prove they agree on info strings and byte orders, which is the whole of interoperability
here. Corrected 2026-09-02: no Ed25519 vectors exist in this repository, every signing test mints
a fresh key pair, so these are the first frozen-vector fixtures. The nearest precedent is the
CLI's characterization goldens under `tools/zettel-cli/test/fixtures/characterization/`, loaded
and asserted byte-identical.

Node's own `node:crypto` provides X25519, HKDF, and AES-256-GCM. No dependency is added. The
browser bundle's `node:crypto` stub stays a throwing stub: the browser never holds a key. The stub
today exports only the six names signing needs; the sealing module's imports (`randomBytes`,
`hkdfSync`, `createCipheriv`, `createDecipheriv`, `diffieHellman`, `generateKeyPairSync`) must
gain matching throwing exports in the same stub, or esbuild fails to resolve them and the bundle
does not build at all. Both build sites alias the one stub file.

## 4. Epochs

### 4.1 What an epoch is

An epoch is a content key with a name. The name is the file name of the transaction that minted
it. Three transactions mint: the founding self-grant (epoch zero), a revoke, and a heal. There is
no counter, so two concurrent mints are two epochs with two names and two keys, and set union
holds both.

### 4.2 The minting shape

A minting transaction carries `mint: { parents: [epochName…], salt? }` and, in `wraps`, the new
key wrapped to every seat that may read it. `parents` lists the tips (§4.3) the minter observed.
`salt` appears only on the founding transaction. One shape covers all three cases:

| case     | `grant`   | `revoke` | `mint.parents`        | `wraps` carry                                                  |
|----------|-----------|----------|-----------------------|----------------------------------------------------------------|
| founding | self, box | —        | `[]`                  | epoch zero to the founder                                      |
| grant    | grantee   | —        | *(no mint)*           | every epoch the granter holds, to the grantee                  |
| revoke   | —         | target   | all current tips      | the new key to every member except the target                  |
| heal     | —         | —        | all current tips (≥1) | the new key to every member; plus re-wraps of any parent's key to members lacking it |

A grant does not mint: the grantee joins the current epochs. A revoke on a quiet record has one
parent. A revoke observed against a fork is a heal that also revokes, same shape, and that is the
only way a revoke lists more than one parent.

The minting transaction's own `enc` is sealed under the epoch it mints; the reader unwraps from
the same transaction's clear `wraps` first. The founding transaction's `enc` seals the founder's
first operations under epoch zero.

### 4.3 What the fold computes

Over chain-valid transactions only (a wrap by a non-member is not a wrap), reading clear fields:

- **Epoch DAG**: nodes are minting transactions, edges from `mint.parents`. Rooted at the
  founding transaction.
- **Tips**: epochs with no child.
- **Coverage** of an epoch: the member seats holding a wrap for it.
- **Tainted** tip: its coverage intersects the merged fold's revoked set.
- **Under-covered** tip: a merged member lacks a wrap for it.
- **Heal owed**: any tip is tainted or under-covered.
- **Eligible healer**: a merged member holding a wrap for every tip.
- **Expected healer**: the canonically-first eligible member (the fold's existing canonical
  order over seat names).

All of it is linear in the number of minting transactions, which is a handful per record.

### 4.4 Writer rule

**An eligible writer always heals when a heal is owed, whatever the cause.** Heal first, then
seal under the heal: two files. That one sentence is what makes "the next write heals"
unconditionally true. Without it a third case lingers: tips {k₁ untainted, h tainted}, say a heal
minted concurrently with a revoke, where every writer holds k₁, nobody ever seals under h, and
`heal owed: yes` stands in every report forever, a signal permanently red and therefore never
acted on. No confidentiality is lost in that case; the debt signal is what rots.

The two causes of heal-owed differ only in what an **ineligible** writer may do.

**Taint is a confidentiality boundary.** A writer never seals under a tainted tip. It seals under
the canonically-first untainted tip for which it holds a wrap. An ineligible writer holding
such a tip proceeds under it, with the receipt below. If it holds none, the write refuses:
`write: this record's epochs forked and a heal is owed; you hold no wrap for epoch <name>, so you
cannot heal; <seat> can. Nothing was written.` When no member is eligible, the last clause
becomes: `no member currently can; history stays split until a grant or heal changes that.
Nothing was written.`

**Under-coverage is an availability defect.** Sealing under an under-covered untainted tip leaks
nothing, so an ineligible writer proceeds under it and leaves the debt standing. Its receipt,
which is also the receipt for an ineligible writer sealing under a safe tip while a tainted tip
lingers, says so: `sealed under epoch <name>; a heal is owed and <seat> can mint it.` When no
member is eligible: `sealed under epoch <name>; a heal is owed; no member currently can mint it.`
Under-coverage adds to the first form how many members cannot read the file: `sealed under epoch
<name>, which <n> member(s) cannot read; a heal is owed and <seat> can mint it.` Without the
unifying sentence above, the concurrent grant-and-revoke case of §4.5 locks the new member out
forever while every old member writes happily and the fold reports a debt to nobody.

### 4.5 The heal

One transaction, one new key, `parents` equal to every current tip, wraps of the new key to
exactly the merged member set and never to a revoked seat, plus re-wraps of each parent's key to
any merged member lacking one. Eligibility requires holding every tip precisely so the heal can
carry history: the concurrent-grant case (A grants W while B mints k₂ without knowing W) leaves W
without a k₂ wrap until someone holding k₂ re-wraps it. After union, k₂ is the only tip and it is
untainted, so nothing forces a refusal; it is §4.4's unifying sentence that makes the next
eligible writer heal, which is what "the next write heals" (§8.3) rests on.

If no eligible member exists, history stays split: some members cannot read some pre-heal files,
each of which renders as sealed to others (§4.6). The fold never fails over it, and the reading
names it.

### 4.6 Reader rule

A file sealed under an epoch this reader holds no wrap for is a **named absence**, "sealed to
others", beside removed and since-removed. It occupies its positions in the fold (the chain and
the frontier still see it) and contributes no content to the projection. It never stops the fold.

### 4.7 The partition, worked

A revokes X minting k₁, wrapped to members minus X. Concurrently B revokes Y minting k₂, wrapped
to members minus Y, which includes X. After union both are tips and both are tainted: k₁ wrapped
Y, k₂ wrapped X. Content B sealed under k₂ before union is readable by X forever. **That is the
inherent cost of a partition and this spec accepts it in this sentence**: B would have let X read
through the relay regardless. Everything after union is closed by the writer rule: no writer
seals under a tainted tip, so the next write heals, and the heal wraps neither X nor Y.

Two eligible members heal concurrently: two tips, both untainted, both fully covered. Nothing is
owed; writers pick the canonically-first; readers hold both. **Duplicated heals are wasteful, not
wrong**, and no coordination is built to prevent them.

## 5. The relay

The gate is unchanged in kind: fold the posted file against the mailbox's set over clear fields,
plus the regime check of §2.5. The relay learns nothing new, because `tv:2` kept every field the
fold reads. The record id stays the hash of the founding transaction's bytes, which now include
the salt, epoch zero's wrap, and the founder's box key; it is still self-certifying.

The wake channel is untouched. The 2026-08-30 transport ruling replaced SSE with WebSockets on
both relays and fixed the wake payload as information-poor (the hosted relay's wake carries at
most `changed`; the Node relay follows the same contract suite); this spec does not reopen that. The ruling is recorded in §1 of the consolidated hosted-relay
kickoff, a delivered document outside this repository; the plan carries the pointer, and the
kickoff is to be committed under `docs/superpowers/` when the hosted-relay slice opens, so the
authority has a citable home before code depends on it. Until that slice ships, the sync design's
§3 and the Node relay's events route still describe SSE, as expected.
A name in a wake would leak nothing new (§2.4 already grants the relay file names), but the
information-poor rule was about correctness-trust, not privacy, and this is not the place a name
sneaks back into a frame. Catch-up is a manifest diff, as today. Mention dispatch (the agent hub)
happens at a member's host after unsealing, never at the relay, which is already true and is now
the only possible place.

Join requests gain `box` beside the signing key. They stay in the clear: both keys are public on
the grant anyway, and the joins box's contents were already claims, not truths. The inviter's
host countersigns as today and, being a member, holds the epochs to wrap. Founder-mint-only
invites stand. The proof is `sha256(secret + "\n" + pubkey + "\n" + box)`, binding both keys
so a relay cannot substitute a box key while replaying the invitee's claim. Only legacy clear
claims without a box use the previous two-field proof; sealed countersigns require a box.

## 6. The base document

At share time the host seals the base under epoch zero as one object of the same shape as a
transaction's sealed half: `{ tv: 2, epoch: <founding name>, enc }`, with `fileName` and the
associated datum's file part equal to the literal `base.json`. The relay stores and serves it
verbatim. On disk it is the same sealed bytes: a held directory has one form everywhere. A record
sealed at birth by the host has a base with no content, sealed all the same, so no reader has to
special-case an empty base.

## 7. Eviction, stated

A revoked seat is never wrapped again, by the minting shape. Its reading stops at the last tip it
holds. After any untainted tip exists, nothing new is readable to it.

`revokeReadForeverSentence` is replaced for sealed records by:
`revocation keeps history readable to <target> up to epoch(s) <tips> and closes the future: nothing
sealed after epoch <name> is readable by that seat.` Clear records keep the old sentence
verbatim; it was always true of them.

The revoke receipt names the epoch minted, how many members were wrapped, and whether a heal was
folded in. Rank rules for who may revoke whom are untouched.

## 8. Surfaces

### 8.1 The host

Sealing happens beside signing at the doors: `writeAtDoor`, `grantAtDoor`, `revokeAtDoor`, and
the sync engine's landing through `acceptTxn`. Unsealing happens in `loadDoc` through an
injected unsealer backed by the keystore, the same injection idiom as `signedOf` and `acceptTxn`,
so the butler stays zero-dependency (type-only imports) and `@zettel/collaboration` gains the
crypto with `node:crypto` alone. Unsealed plaintext per file is memoized on the sealed bytes'
hash and reader identity in a shared 4,096-entry process cache (§10's cost gate). Repeated
reads reuse successful decryptions while resident; eviction can require another decryption.
Missing-key results and authentication failures never become cached plaintext.

### 8.2 The CLI

`zettel read` and every reading verb unseal where the keystore is, which is the same machine and
user as the host. Elsewhere they refuse:
`read: <dir> is sealed and this terminal holds no key for any of its seats; read it through the
host that does (zettel edit <dir>, or the MCP door). Nothing was read.` The CLI still cannot
write a signed record, sealed or not; that refusal is unchanged.

### 8.3 MCP

- `zettel_create_record` gains `clear: true`, an opt-out that names itself in the receipt.
  `zettel_share` takes no flag: it shares the regime the record was born under, and its receipt
  names it.
- `zettel_export_record` gains `clear: true`, which writes an unsealed copy. Signatures cover the
  ciphertext, so an unsealed copy's signatures do not verify: **a plaintext export is a reading,
  not a record.** It cannot be re-shared, re-imported, or presented as the chain. The receipt says
  exactly that: `this export is plaintext: a reading, not a record; its signatures do not verify
  and it cannot be re-shared or re-imported.` Default exports carry sealed bytes.
- `zettel_read` reports the regime, the current tips, and `heal owed: <yes|no>` with the expected
  healer when yes.
- `zettel_revoke`'s receipt is §7's.
- No heal verb: the next write by an eligible member heals, whatever the cause (§4.4), and a
  record nobody writes to has nothing new to seal.

### 8.4 Newsprint

Corrected 2026-09-02: Newsprint does not read a projected document. It fetches `base.json` and
transaction bytes (`GET /doc`, `GET /txns`, the record's SSE frames) and folds them in the
browser, so a sealed record's bytes would be unreadable there. The host therefore serves
**unsealed views** over loopback: for a sealed record, each transaction is handed to the browser
as the `tv:1`-shaped envelope it would have been unsealed, `sig` omitted (the browser verifies
nothing; its crypto is a throwing stub), and the base as its plaintext. A file sealed to others
is served with `ops: []` and `meta.origin: "sealed"`, which is the marker the reading renders
as the named absence. The butler does this through one injected view function, so it stays
zero-dependency; the loopback is already the trust boundary that signs on the browser's behalf,
and the record on disk is untouched by any of this. Writes are unchanged: Newsprint posts clear
operations and the host seals and signs. The browser never holds a key. The record pill shows the regime.
A file sealed to others renders as a named absence in the reading, joining the family that
already carries "This passage was removed." and the anchor liveness states (the scrubber is
retired; there is no second history surface). The sentence is §4.6's: `sealed to others`, with
the epoch name on hover. Refusals from §2.5 and §4.4 land in the existing banner path. Newsprint stays
newsprint inside the surface; Colophon is the installed artifact's name only.

## 9. Riders, designed and reserved

Row 93 pins both to this spec so neither is designed without the other in the room. Both are
specified here and built later; the allowlist reserves `pack` and `snapshot` now.

**Packs.** A pack is one file of concatenated sealed transaction files with an index of
`{name, offset, length, hash}`, produced by a member and signed by them (a `pack` transaction
whose clear body is the index). The relay serves it as opaque bytes and lists it in the manifest
beside loose files. A reader verifies each entry's hash against the manifest exactly as it
verifies a loose file, so packing changes cost and never meaning: a pack is a reading of the set.
Only members can pack, because only members hold keys; the relay cannot repack ciphertext, which
is row 93's point. Row 91's trigger opens the build.

**Snapshots.** A snapshot is a sealed materialised document at a named frontier (a set of file
names), signed by a member, sealed under the epoch the member writes under. A newcomer accepts a
snapshot when two distinct members' snapshots at the same frontier agree on the content digest,
the two-fingerprint corroboration from the snapshot design, and replays history otherwise.

**Size.** `enc` is base64url, so sealed operations grow by about a third over their canonical
JSON. Row 91's tripwire already watches file count and bytes; packing's co-design must weigh
this growth, and a pack may carry raw bytes with base64url only at the index.

## 10. Gates

Red-first, at gate granularity.

**Vectors.** The seal, the subkey, and the wrap each reproduce their frozen fixture exactly.
Mutation: change one info string; every vector for that construction goes red and nothing else.
Two more mutations: drop `grantee.boxRaw32` from the wrap info, red; remove the all-zero shared
secret check and feed a low-order point, red.

**Regime.** A `tv:1` file into a sealed record and a `tv:2` file into a clear one are refused at
the door with §2.5's sentence, refused at the relay's gate, and skipped by the fold with the
receipt. Contract-suite scenarios beside the landfill ones, both directions.

**Signature before unsealing.** A flipped ciphertext byte fails the signature check before any
key is touched; a flipped byte in a file with a re-computed valid signature by a non-member fails
the chain; a tag failure on a genuine member's file is reported as sealed-unreadable and never
integrated.

**The partition.** Three replicas. Concurrent revokes fork; after union both tips are tainted;
the next write heals; all three converge, and the revoked seats cannot unseal any file sealed
after the heal, proven by trying with their keys. Mutation: let a writer seal under a tainted
tip; the eviction assertion goes red.

**Concurrent grant and revoke.** A member granted on one side lacks the other side's epoch, which
is the only tip and untainted; the next write by an eligible member heals (the under-coverage
arm) and re-wraps it; the member reads the whole history afterwards. Mutation one: drop the
re-wraps; red. Mutation two: remove the unifying sentence so an eligible writer holding a safe tip seals without
healing; the member-reads-everything assertion goes red while every old member's write still
lands. **Lingering taint.** Tips {k₁ untainted, h tainted}; the next eligible write heals and the
report's `heal owed` goes to no. Mutation: same removal; `heal owed: yes` stands forever; red.

**Duplicate heals.** Two eligible members heal concurrently; the fold reports nothing owed; no
third heal is minted by the next writer. Mutation: make the fold treat two untainted covered tips
as owed; the writer mints a third; red.

**Older build.** A `tv:2` file under a build that knows only `tv:1` is quarantined by name with
the allowlist reason; the rest of the record still reads.

**The scene.** The demo plan's tracer: Alice, a relay inspector, Bob. Alice writes a sentinel;
the sentinel is absent from the relay's disk, its logs, and captured request bodies; Bob
converges; replay of the same stored object is idempotent; a relay restart reconstructs Bob's
state. This is the sync tracer's pattern with an inspector arm.

**Cost.** Unsealing is counted per file; a second read of the same file in one process unseals
zero times. Gate as a count, never a duration.

## 11. Out of scope

Assets and their encryption (row 92, designed before the hosted relay's storage layout is fixed).
Multi-device seats and rotation without revoke (ADR 027's list-shaped keys keep the door open).
Hiding ordering or authorship from the relay. Presence and selection frames. Direct or LAN
transport. Building packs or snapshots. Erasure of a seat's past contributions.

## 12. Versioning

- CLI: **minor**. New flags (`clear`), new receipts, a new envelope: a reader of the help
  text has plenty to learn.
- `PROTOCOL_VERSION` 5 → 6: the relay's create route and join box carry new fields.
- **ADR 028**: the `tv:2` envelope, the epoch DAG, and the writer rule. ADR 027 gains an
  amendment naming `tv:2` as a sibling regime, not a successor: `tv:1` records are not migrated.
- `docs/e2ee-demo-plan.zettel` gets a reply pointing here; its open decisions are answered in
  §2.4 (envelope), §6 (base), §2.1 (file names stay), §5 (arrival is a name on the stream), §2.1
  (signature outside, over the ciphertext), §8.4 (browser-visible state).
