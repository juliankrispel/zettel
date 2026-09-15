# Kasten Sync — Slice 4 Design

*Status: draft for Julian's review. Brainstormed 2026-08-29 (Julian Krispel + Claude Code).*
*Sub-project 4 of the zettel-as-app decomposition (slice-1 spec §9). Slices 1–3 shipped:
Kasten holds records, speaks MCP, and its records prove themselves (ADR 027). This slice
makes two Kastens share one record — the headline feature of the founding brainstorm.*

## 1. What this is

P2P collaboration through a dumb self-hostable relay, as ruled at the founding: every sync
flows through the relay (relay-always; direct/LAN is a later pure optimization), and the
relay is a store-and-forward mailbox — peers never need to be online together. Slice 3 is
what makes this possible: a signed record verifies from its own bytes, so the relay can
move opaque files it cannot forge, and every host re-verifies at its own door.

The slice's tracer: host A **births** a signed record → **shares** it to a relay →
**invites** B with one pasteable blob → B **joins** (fresh keypair, auto-countersigned
grant) → both **write and converge** to the same digest → B goes **offline**, catches up
by manifest diff → A **revokes** B under a counter frontier → B's above-frontier work
quarantines everywhere, deterministically, while everything at-or-under stays valid
forever. Plus three adversarial arms (§9).

## 2. Record identity is the founding transaction's hash

- **`recordId = sha256(founding self-grant file bytes)`, base64url.** Self-certifying,
  like a git commit: any peer verifies "these files ARE record X" offline, with no naming
  authority anywhere. Every new signed founding carries `mint: {parents: [], salt}`:
  a fresh 16-byte random base64url salt, using the same shape in clear and sealed records.
  The salt is signed and hashed as part of the founding bytes. A seat reuses its Ed25519
  key across records, so the key alone cannot distinguish two births (row 143b).
  Clear records carry no encryption epoch; their `mint` only gives the founding its salt.
- **Existing identities do not change.** Legacy clear foundings without `mint` still parse
  and hash to their original IDs. Refusing unsalted sharing is the separate row 143c;
  this format addition neither migrates nor re-signs existing records.
- Readers and relays must understand the clear `mint` field before accepting these new
  births. Older strict tv:1 readers reject the field by name; they cannot safely read
  or share a newly salted clear record.
- Local directory names (`scratch.zettel`) stay human-friendly aliases; the id is what
  travels. The host keeps the mapping in its own sync state (§6), never inside the record.
- **Only signed records sync.** An unsigned record has no founding txn to hash and no
  trust story for a relay. `zettel_share` on an unsigned record refuses with a sentence
  naming the birth-property law (identity spec §2).
- The id is immutable by construction — it IS the founding txn — which has a consequence
  §7 must state honestly: it can never be rotated to evict a reader.

## 3. The relay — a mailbox with one reflex

A small self-hostable server: `zettel relay` (a CLI verb over the butler's HTTP engine,
relay handlers injected the way custody/MCP handlers are — the butler itself stays
zero-dependency, `import type` only). State: per-record mailboxes under
`$XDG_DATA_HOME/zettel/relay/<recordId>/` holding `base.json` plus the txn files,
append-only, retained forever (store-and-forward, no expiry).

**The capability model:** reads are capability-by-knowledge — the high-entropy record id
IS the read token; the relay authenticates nobody. Writes get exactly one check, the spam
gate: a posted txn must be **chain-valid against the mailbox's own current set** (the
fold of §5, frontier rule included, filename bound to envelope per ADR 027). The relay
imports `@zettel/collaboration` to run that fold — the confirmed price of the capability
model defending itself: without it, any vandal with the id makes every honest host pay
verification cost for unlimited landfill. "Dumb" is about semantics, and the relay still
makes no truth: it never merges, never orders, never adjudicates — hosts re-verify
everything at their own doors, and a relay that lied about bytes is caught by the very
signatures it moved.

Routes, under the unconstructible namespace (protocol precedent from slice 1):

- `POST /.well-known/zettel/relay/records` — create a mailbox: body carries `base.json`
  and the founding txn `{name, json}`. The relay verifies the founding txn is a
  chain-valid founding self-grant whose filename matches its envelope, derives
  `recordId = sha256(bytes)` itself, and answers with the id. Idempotent: re-creating an
  existing mailbox with identical bytes is 200; different bytes under a colliding id is
  a refused impossibility (the hash is the name).
- `GET  /.well-known/zettel/relay/records/<id>/manifest` — the sync unit: a list of
  `{name, hash}` entries (sha256 of file bytes), sorted by name. **Names alone never
  suffice** (§4).
- `GET  /.well-known/zettel/relay/records/<id>/base` and `…/txns/<name>` — the bytes,
  verbatim.
- `POST /.well-known/zettel/relay/records/<id>/txns` — body `{name, json}`, spam-gated as
  above. Re-posting an existing name with **identical bytes** is 200 (idempotent);
  with **different bytes** it is 409, loudly, naming both hashes — the mailbox never
  overwrites and never picks a winner (§4).
- `GET  /.well-known/zettel/relay/records/<id>/events` — SSE stream of newly landed txn
  names, for live sync. Catch-up after disconnect is always a manifest diff, never a
  replay of missed events.
- `POST /.well-known/zettel/relay/records/<id>/joins` and `GET …/joins` — the invite
  channel (§6). The relay cannot verify join tokens (only the inviter holds the secret's
  hash), so the joins box is the one place landfill is possible with just the id; it is
  bounded — a fixed cap on count and entry size, oldest evicted first — and its contents
  are claims, not truths: nothing happens until the inviter's host verifies the token.

## 4. Sync is set reconciliation on (name, hash) — never name alone

Txn files are immutable and their names are unique by construction *in the supported
flow* — but §8's one-seat-one-host law is enforced by flow, not mechanism, and a
restored-from-backup host is the standard way two devices end up signing **different
txns under the same name**. A name-only set difference would say "already have it" and
hide that divergence silently — T3's silent PositionId corruption arriving over the
network wearing a manifest. So:

- **The manifest entry is `(name, sha256(bytes))`**, everywhere: relay manifests, host
  sync state, the diff algorithm. Hashes are nearly free — the record id is already a
  file hash.
- **Same name, same hash** → already have it, skip. **Name absent** → fetch/push.
- **Same name, different hash** → a **collision**: never fetched, never overwritten,
  never resolved by the protocol. The colliding name enters a loud, persistent
  quarantine state in the host's sync status (and 409 at the relay door): the receipt
  names both hashes and the likely cause — "the same seat has signed different
  transactions under one name; a seat lives on exactly one host (§8) — mint a fresh seat
  for the second device." Sync of every *other* name continues; the collision never
  bricks the record (ADR 021).
- This is the tripwire that makes §8's law *detectable* when broken rather than merely
  declared — the two sections are one mechanism seen from two sides.

**The host sync engine** (runs inside `zettel serve`, per bound record): on local write
(the doorbell that already fires for Newsprint) → push new files to the relay; an SSE
subscription per bound record → on event, fetch the file and land it through the host's
own door (`acceptTxn`'s verified pass-through — arrivals are already tv:1; the host
re-verifies chain validity, frontier included, before anything touches the held record);
on (re)connect → manifest diff both directions. Sync state — relay URL, recordId ↔ local
dir binding, last-seen manifest, collisions — lives in host state
(`$XDG_DATA_HOME/zettel/sync/`), **never inside the record**: a record dir remains
exactly `base.json + txns/`, everywhere, always.

## 5. Revocation: the frontier — deterministic from bytes, at fold AND door

Ruled 2026-08-29: **doors refuse, the record keeps** — retirement-by-name (ADR 019)
applied to keys — with the frontier amendment closing the arrival-order hole, and one
extension past the doors that convergence forces (stated with its reasoning, since it
goes one step beyond the ruling as given):

- **The revoke transaction** is an ordinary tv:1 txn carrying
  `revoke: { grant: "<filename of the grant txn it retires>", frontier: <number> }` —
  ADR 027's strict field allowlist gains `revoke` (an amendment recorded in the ADR; an
  0.42.0 binary meeting a revoke txn strict-quarantines that one file and keeps reading,
  the designed degradation). Retirement by name: the revoke names the grant file it
  retires — never "the seat's current key," never anything resolved by order. The
  revoked seat is derived from the named grant. `frontier` is the highest counter of the
  revoked seat's writes the revoker's replica held at revocation time.
- **The rule, a pure function of the set:** where a chain-valid revoke retires a seat's
  grant, a txn signed by that seat is chain-valid **iff `rangeEnd(range) ≤ frontier`**.
  At-or-under: valid forever, every replica, every arrival order. Above: not chain-valid,
  every replica, every arrival order.
- **Why the fold and not only the doors** (the extension): doors-only still diverges
  through a third replica — B pushes an above-frontier write to C, then A revokes with a
  frontier below it (A never saw it); C holds the file forever while every door refuses
  it, and the replicas never agree. Putting the frontier in `classifyRecord` keeps
  admission AND reading a function of bytes: when the revoke reaches C by set union, C's
  copy quarantines the above-frontier txn retroactively, and all replicas converge on
  the same valid set. This *is* a re-read of history — but an order-free, bytes-only
  one, and everything at-or-under the frontier stays valid forever, which is the ADR 019
  line: no step ever consults when a file arrived, only what the set contains.
- **Doors still refuse** — host doors and the relay's spam gate apply the same rule, so
  refusal happens with a sentence at write time — verbatim, at both doors:
  `refused: <seat> revoked at frontier <N>: range ends above it` — instead of silent
  landfill, and the mailbox stays clean. Fold for convergence, doors for receipts: the enforcement split the house
  already trusts.
- **Authority mirrors granting**: the founder revokes anyone; a non-founder revokes only
  seats sorting strictly below their own (the §3a rank rule, same comparison); any seat
  may revoke itself (graceful departure). Where two chain-valid revokes retire the same
  seat, the canonically-first wins (the §3a rule-2 adjudication, reused verbatim,
  restart-to-stability and all).
- **A revoked seat name is never re-granted.** One-seat-one-key's canonical-first
  binding already forbids binding the name to a new key; revocation does not reopen it.
  A returning member is a fresh seat — consistent with the collision remedy in §4.
- **The cost, named plainly**: a departed member's genuinely-unsynced work above the
  frontier is lost — the honest price of leaving. And the cascade is real: grants or
  revokes the revoked seat signed above the frontier fall with it (the fold's existing
  restart machinery; each restart only grows the excluded set, so it terminates).
- **What revocation does not revoke: reading.** The record id is the read capability, it
  is immutable (§2 — it IS the founding txn's hash), and the mailbox is append-only
  forever. **A revoked member reads everything the record ever writes, forever, from any
  relay they remember.** Revocation is *write*-revocation, full stop. Read-eviction
  requires either E2E encryption (§7 — its biggest bite) or abandoning the mailbox for a
  fresh one, which is record succession by another name. Users will assume otherwise, so
  Kasten says it where they can hear it: the revoke receipt carries the sentence.
- **The honest limit**, per the ruling and its 2026-08-29 qualification: revocation
  ejects a departed or lost key from the conversation; it **cannot un-say anything
  at-or-under its frontier** — and the frontier itself is the revoker's *claim* of the
  highest counter they held, unverifiable by construction. A false-low frontier is
  member-grade **vandalism of the reading, not of the record**: visible (quarantine is
  loud), non-destructive (the files remain), recoverable by succession, and inside the
  trust boundary like every member-grade attack. A truly hostile member is handled by
  record succession — fork to a new record, new membership — exactly as today.

## 6. Invites: one pasteable blob; the grant stays a human signature

- **Mint** — `zettel_invite(record, seat)` produces one pasteable blob carrying
  `{relay URL, recordId, seat, one-time secret}`. The inviter's host stores only the
  secret's hash plus the promised seat in its sync state. **The §3a rules run at mint
  time**: an invite whose seat the inviter cannot legally grant — rank rule for
  non-founders, a name already bound or revoked — refuses when minted, with the rule's
  sentence, never at redemption when a stranger is standing in the doorway.
- **Possession is identity, said plainly**: whoever holds the blob IS the invitee — that
  is what a capability means, and interception is possession. The invite receipt says
  so ("anyone holding this invite can claim the seat <name>; send it over a channel you
  trust"). Sending secrets over trusted channels is the user's move; making the
  consequence legible at mint is Kasten's.
- **Redeem** — `zettel_join(blob)`: the invitee's Kasten fetches base + manifest by id
  (readable immediately — the id is the read capability), mints a fresh keypair for the
  promised seat in its own keystore, and posts `{proof, seat, pubkey}` to the joins
  box — **never the secret itself** (fix-wave amendment, C1). `proof = sha256(secret +
  "\n" + pubkey)`, computed over the invitee's own freshly-minted PUBLIC key; the
  private half never leaves either host. Because the joins box is served to anyone
  holding the record's (public) id — the same read capability spec §3 grants by
  design — a claim carrying the raw secret would have made *reading* that box a way to
  *mint* a write seat: whoever read it could repost the secret under their own key and
  win the countersign instead of the real invitee. A proof closes that: it is a
  one-way digest bound to one specific pubkey, so reading or replaying it under a
  *different* pubkey can never reproduce a match.
- **Countersign** — the inviter's host, on seeing the join-request (SSE while online,
  catch-up poll otherwise, or an independent bounded timer while any invite is
  pending — fix-wave amendment, I1), recomputes the identical proof over each
  candidate's stored secret (kept only on the inviter's own host — it never left
  it) and the claim's posted pubkey, re-checks §3a, signs a real grant txn with the
  inviter's own key, and pushes it. **Auto-grant, but the grant is still the
  inviter's signature** — the trust chain never contains a machine-only link. The
  secret is single-use: countersigning discards the stored secret, and a second
  redemption finds nothing to match.
- **Possession is identity, still — but bounded to a key, not a seat.** Interception
  still means the interceptor can join *as themselves*: holding the blob (and so the
  secret) lets them post a valid proof over *their own* pubkey and be granted the
  promised seat under their own key. What the fix-wave amendment removes is the
  stronger, unintended reading a raw-secret relay accidentally created — that
  merely *reading the joins box* (no blob required) was enough to *hijack* the
  named seat away from whoever had legitimately redeemed it first. The invite
  receipt's own sentence ("anyone holding this invite can claim the seat <name>;
  send it over a channel you trust") stays exactly as honest as it always was:
  holding the blob is still holding the seat's admission.
- **The pending state is visible and honest, not a spinner.** The join completes only
  when the inviter's host is next online to countersign — an invite redeemed while the
  inviter sleeps stays pending until they wake, and Kasten says so. The state is
  *derived from the record's own bytes*, never stored: joined-but-ungranted is exactly
  "my seat has no chain-valid grant yet," so write tools refuse with "your join is
  pending — <inviter seat> has not countersigned yet" and listings show `pending`
  against the seat. When the grant lands by sync, the pending state evaporates with
  nothing to clean up (absence refuses; it never substitutes).

## 7. Deferred, with the reasons named

**2026-09-10 amendment:** E2EE below is implemented as [ADR 028](../../decisions/028-sealed-records-tv2.md).
New signed records default to `tv:2`; clear `tv:1` records retain the properties described here.
The relay verifies signatures over ciphertext while the clear membership and epoch fields
remain foldable. Joins now post `{proof, seat, pubkey, box}` with
`proof = sha256(secret + "\n" + pubkey + "\n" + box)`; sealed countersigns require the box and
bind it to the proof. Legacy clear claims without a box keep §6's original proof.

- **E2E encryption** — the later option the founding brainstorm designed for. Where it
  bites, so the next slice inherits a map, biggest first: (1) **read-eviction** — §5's
  "revocation never revokes reading" is only fixable by encrypting the mailbox and
  rotating content keys on revoke; until then read-forever is a stated property, not a
  bug; (2) the relay's spam gate reads envelopes to verify chain validity — under E2EE
  the gate must be redesigned (verify over encrypted-payload signatures, or move the
  gate to a different proof); (3) join-requests carry public keys and seat names in the
  clear.
- **Direct/LAN transport** — a pure optimization under relay-always; nothing in this
  slice's protocol assumes it will never exist (the frontier living in the fold is
  precisely what keeps a second transport from reintroducing divergence).
- **Key rotation / multi-device seats** — the list-shaped keys of ADR 027 still hold the
  door open; §8's law is the interim answer.
- **The agent hub** — slice 5, unchanged.

## 8. One seat, one host — the law that closes T3

**A seat lives on exactly one host.** Its private key is minted there, never copied, and
every Client for that seat runs there. A second device is a second seat, granted like any
peer (`julian` invites `julian-desk`, or any name the human picks — the naming-order
consequences are §3a's, stated there). This closes the PositionId-collision hazard
carried out of slice 3 — two live Clients for one seat minting colliding ids that
`apply()` corrupts silently — **structurally**: in the supported flow the second Client
is never constructed. And when the law is broken anyway (a restored backup, a copied
key file), §4's content-hashed manifest is the tripwire that turns the silent corruption
into a loud, named collision. Law and tripwire are one design: the rule makes collisions
unconstructible in the supported flow; the hash makes them detectable outside it.

## 9. Surfaces and the tracer

New surface, all thin over the core:

- `zettel relay` — run a relay (port, state dir; the butler engine with injected relay
  handlers).
- MCP: `zettel_share` (bind a held signed record to a relay; refuses unsigned),
  `zettel_invite` (mint-time §3a validation), `zettel_join` (redeem a blob),
  `zettel_revoke` (frontier computed from the local replica; receipt carries the
  read-forever sentence). `zettel_list_records` and the lifecycle listing gain sync
  status: bound relay, pending seats, collisions.
- `@zettel/collaboration` gains: `recordIdOf`, manifest build/diff with content hashes,
  and the frontier rule inside `classifyRecord` (plus the `revoke` envelope field, as an
  ADR 027 amendment).

**Tracer** (definition of done): the §1 scene end-to-end against a real relay and two
real hosts on localhost, converging to identical digests. **Adversarial arms**:
(a) **offline-write-races-revocation** — B writes above the frontier, syncs after the
revoke lands; every replica (A, B, a third C that received B's write *before* the
revoke) converges on the same valid set and same digest, shuffled arrival orders
included; (b) **same-name-different-bytes** — two hosts holding divergent files under
one name: the collision quarantines loudly on both, names both hashes and the §8
remedy, and every other txn keeps syncing; (c) **the sleeping inviter** — an invite
redeemed while the inviter's host is down: the invitee sees the honest pending state,
their writes refuse with the pending sentence, and the grant lands when the inviter
returns — plus the mint-time refusal of an invite the §3a rules forbid.

## 10. Out of scope

No E2EE, no direct transport, no rotation, no agent hub (§7). No changes to `tv:0`
records, the Doc serialization (ADR 015), deletion-LWW, or the identity fold's slice-3
semantics beyond the `revoke` extension named here. The CLI stays filesystem-direct;
relays and sync belong to Kasten's doors. Multi-relay federation is not designed here —
but nothing above depends on there being exactly one relay, and the frontier-in-fold
decision is what keeps that future honest. One named future, noted not built: if the
re-offer-forever cost of §4 (permanently-invalid mailbox files re-checked each catch-up)
ever bites at real record scale, the move is a negative cache keyed by
`(file hash, membership-fold state)` — never by name or by time.
