# Kasten Identity — Slice 3 Design

*Status: draft for Julian's review. Brainstormed 2026-08-28 (Julian Krispel + Claude Code).*
*Companion ADR, reviewed as one with this spec:* `docs/decisions/027-signed-transactions-tv1.md`.
*Sub-project 3 of the zettel-as-app decomposition (slice-1 spec §9). Slices 1–2 shipped:
Kasten holds records and speaks MCP; this slice makes its records able to prove themselves.*

## 1. What this is

Keypair-backed seats, as ruled in the founding brainstorm: each writer's transactions are
signed, seat names remain the human-readable layer, and the keys that make a name
trustworthy are bound **inside the record**. A signed record is self-proving from
`base.json + txns/` alone — no registry, no server, no network — which is exactly the
property the p2p slice's dumb relay depends on.

The slice's tracer: a record is **born signed** (founder key in the birth transaction) →
a write arrives over MCP and is **signed at the door** → a **grant** admits a second
seat's key and that seat's write verifies → a **tampered** txn quarantines loudly → an
**unsigned** record round-trips byte-identical to today. Plus three adversarial arms
(§7).

## 2. The trust chain lives in the record

- **The birth transaction founds the trust chain, and the signedness anchor is ONE rule:**
  **a record is signed iff the canonically-first transaction of the whole set** — by the
  existing total order `(seq, agent, from-counter)`, a function of the txn *set*, never of
  arrival — **is a chain-valid founding self-grant** (`grant: { seat: <founder seat>,
  keys: [<founder pubkey>] }`, `grant.seat == agent`, signature verifying under its own
  granted key). First txn *of the record*, never "first self-grant found" — the gap
  between those two phrasings is an attack, and this rule closes it: a self-grant smuggled
  anywhere later in the order is just a `tv:1` file in whatever record it landed in.
  Three cases, exhaustively:
  1. Canonically-first txn is a chain-valid founding self-grant → **signed record**; every
     txn must be chain-valid `tv:1`; violations quarantine (§4).
  2. Canonically-first txn is `tv:1` but NOT a chain-valid founding self-grant — the
     tampered-or-missing-birth case → **every transaction is withheld**: the record reads
     as empty with a loud storm naming the cause ("signed transactions with no valid
     founding self-grant — likely a tampered or deleted birth; N transactions withheld").
     Denial, detectable, remediable, never forgery — filed here so nobody files it as a
     bug later.
  3. Canonically-first txn is `tv:0` → **unsigned record**, today's behavior byte-identical;
     any `tv:1` file present is a **named skip with a receipt** ("`tv:1` transaction in an
     unsigned record — skipped: signing is a birth property"), and the `tv:0` content is
     untouched. (An unsigned record was always defenseless against a hostile file — a
     splice can vandalize everything today; this rule adds no new, subtler costume for
     that attack: flipping a record's case requires winning the canonical order, the same
     power a vandal splice already has, and the result is a detectable storm, not quiet
     forgery.)
- **Membership grows by grant transactions.** A grant is an ordinary append-only txn
  (`tv:1` with a `grant` field) — no side files, no host state. Verifying membership needs
  only the record's own bytes.
- **Signing is a birth-time property.** A record born signed enforces signatures forever.
  Every record that exists today was born unsigned and stays unsigned forever,
  byte-identical, no migration — the born-under law. Kasten births records signed by
  default; `custody.birth` gains the founder-key step.
- Deletion-LWW stays name-ordered, unchanged. Membership is what makes those names
  trustworthy: a name in a signed record now provably belongs to whoever holds its key.

## 3. Chain validity is reachability, never sequence

This record has no time — only set union — and the definition of validity must not
smuggle in a temporal word. **A txn is chain-valid iff its signing key chains to the
founder's birth key through grant edges, as a property of the set of txns, independent of
arrival order.** Precisely, as a least fixpoint computed jointly:

- `authorized`: a map `seat → [keys]` (list-shaped per ADR 027; length one enforced this
  slice). Seeded by the founding self-grant.
- A txn is **chain-valid** iff its `sig` verifies (against the file's bytes, per ADR 027)
  under its `key`, and `key ∈ authorized[agent]`.
- A chain-valid txn carrying `grant` adds `grant.keys` under `grant.seat` to
  `authorized`, subject to the grant rules (§3a). Repeat to fixpoint. The closure is
  monotone over the set; no step consults directory order, arrival order, or clocks.

Two replicas holding the same set of files compute the same authorized map and the same
quarantine set. **The gate is adversarial, not friendly: shuffle txn arrival order across
replicas and assert the quarantine sets are identical.** A fold that walks files in
directory order and accumulates membership as it goes will pass every friendly test and
diverge on the first concurrent grant — that implementation shape is named here so a
reviewer can kill it on sight.

### 3a. Grant rules — the seat-name binding, ruled explicitly

The grant primitive is now the guardian of the "never mint a higher-sorting seat" law:
what AGENTS.md holds as honor code graduates to enforced invariant. The rules, each a
chain-validity condition (violations are quarantined on read, refused at the door on
write):

1. **Rank rule — binds every granter except the founder.** A non-founder grant is
   chain-valid only if `grant.seat` sorts **strictly below** the granter's own seat
   (plain string comparison, the same comparison liveness uses): a member cannot escalate
   above their own rank via a puppet seat — the impersonation attack closed structurally,
   with its own tracer arm. **Founder grants are unrestricted**: the founder admitting
   `nik` above `julian` is not escalation, it is the root of trust making a consensual
   choice about who can win LWW races — precisely the founder's to make (the alternative
   is a naming lottery: the flagship two-human collaboration failing on the founder's
   first grant because `nik` drew a later letter than `julian`). Stated with open eyes:
   a founder-admitted peer may outrank the founder in deletion-LWW — exactly the power
   today's unsigned records give everyone, now merely explicit and consensual.
2. **One seat, one key.** `grant.keys` has length exactly one, and a seat, once bound,
   is bound: where two chain-valid-but-for-this-rule grants bind the **same seat name to
   different keys**, the one that comes first in the canonical total order
   `(seq, agent, from-counter)` wins; every later conflicting grant is not chain-valid,
   and txns signed by its key quarantine. Deterministic over the set, gated under
   shuffled arrival.
3. **Self-grants exist only at birth.** After the founding txn, `grant.seat` must differ
   from the granter's seat (re-binding your own seat is rotation, which is deferred).

**Trust boundary, stated plainly:** these rules defend the record's *edge* — non-members
can write nothing, and members cannot escalate above their rank. They do not defend
against a hostile *member*: a member who back-dates a `seq` to win rule 2's canonical
order against a concurrent grant is inside the trust boundary, exactly as a member who
vandalizes text is today. Membership is the unit of trust; revocation (the remedy for a
bad member) is deferred with its reason (§6).

## 4. Enforcement: readers skip visibly, doors refuse

The two layers the house already trusts:

- **Read side — quarantine, exactly `loadDoc`'s existing rule.** A txn in a signed record
  that is not chain-valid (bad signature, unauthorized key, key/agent mismatch, rule
  violation, or a bare `tv:0` envelope) is quarantined: deterministic skip, loud warning
  naming the file and the failed rule, doc stays convergent. Every replica rejects the
  same files by the same rule. The record never bricks; the failure is never silent
  (ADR 021). Verification folds into the `loadDoc` path in `@zettel/collaboration` — the
  same package, no new deps (`node:crypto`).
- **Write side — the door refuses.** Kasten will not accept, sign, or store an
  unverifiable write to a signed record: MCP tools refuse with a sentence before minting;
  `POST /txn` on a signed record passes through an **injected** verify-and-sign hook
  (`ServeOptions`, the `custody`/`mcp`/`seatFor` seam — the butler stays zero-dependency)
  and a failure answers 4xx with the rule that refused it. Unsigned records keep today's
  verbatim byte-through path, untouched.

## 5. Kasten signs at the door

- **Keystore**: `$XDG_DATA_HOME/zettel/keys/`, one Ed25519 keypair per seat, minted on
  first use, files mode 0600, `node:crypto` only. Keys never leave the host. Loopback
  remains the local trust boundary exactly as today — the browser and existing tools are
  unchanged; Kasten signs Newsprint's arrivals, MCP writes, and lifecycle births with the
  acting seat's key.
- **The stored form is the canonical signed form** (ADR 027's fixed point): the door
  canonicalizes once, signs those bytes, appends `sig` via the same canonical writer, and
  writes exactly that string. From then on every mover — relay, copy, export — is
  verbatim again, and verification always runs against the file on disk.
- **Key loss, stated plainly and at birth.** Per-seat keys with no rotation means: a
  member who loses their key writes nothing until another member grants them a fresh one
  under a fresh seat name — workable at two-plus members. A **solo founder who loses
  their key holds a record that is readable forever and writable never.** This is an
  accepted consequence of deferring rotation, and Kasten says it where the user can hear
  it: the birth receipt names the key file and the sentence — "your key lives at …; if
  you lose it and you're the only member, this record becomes read-only." Honest at the
  door, like everything else.

## 6. Deferred, with the reasons named

- **Revocation** — deferred because it is where ADR 019's atemporality lesson bites
  hardest: a revoked key's earlier transactions must stay valid forever, and any design
  that re-reads history under a revocation is the LWW mistake wearing a certificate.
  Revocation gets designed against real p2p facts, with retirement-by-name as its model.
- **Key rotation and multi-device** — the format holds the door open (list-shaped keys,
  ADR 027) without building the room.
- **Invite flows** — a grant is the primitive; the UX of exchanging keys between people
  belongs to the sync slice where a second host actually exists.

## 7. Surfaces and the tracer

New surface this slice, all thin over the core:

- `custody.birth` births signed by default (founder self-grant, keystore key, the key-loss
  sentence in the receipt); an `unsigned: true` escape hatch preserves the old shape for
  tests and for callers who want today's records.
- MCP: `zettel_grant` (record, seat, pubkey — refuses by the §3a rules with sentences);
  `zettel_list_records` and the lifecycle list gain a `signed` flag; every existing write
  tool signs transparently via the keystore.
- Lifecycle route: grant via the records surface (`POST /.well-known/zettel/records`
  namespace, unconstructible as ever).
- `@zettel/collaboration` gains the identity leaf: envelope signing/verification
  (ADR 027), the reachability fold (§3), quarantine wiring.

**Tracer** (definition of done): birth signed → MCP write signed at door → grant admits a
second seat → its write verifies → tampered txn quarantines loudly → unsigned record
round-trips byte-identical. **Adversarial arms**: (a) shuffled-arrival determinism — same
set, permuted order, identical quarantine sets across replicas; (b) the impersonation
grant — a *member* binding a key to a name that outranks them — refused at the door AND
quarantined when smuggled in as a file, while the *founder* granting a higher-sorting
peer (`julian` grants `nik`) succeeds and that peer's writes verify; (c) a wrong-key
signature quarantining loudly with the rule named; (d) an unsigned record with a smuggled
`tv:1` file still round-trips its `tv:0` content, the intruder skipped with the named
receipt; (e) a signed record with its birth txn deleted reads as empty under the
denial storm, never as forged content.

## 8. Out of scope

No p2p, no relay, no invites, no revocation/rotation (§6). No changes to `tv:0` records,
`@zettel/model`, the Doc serialization (ADR 015), or deletion-LWW semantics. The CLI stays
filesystem-direct and unchanged for every record it can reach today.

**Where the CLI meets a signed record** — only one place this slice: an **exported copy**
(signed records are born app-held; `zettel init` keeps birthing unsigned). Reads come out
right for free — `loadDoc` lives in `@zettel/collaboration`, so the CLI verifies and
reports quarantines like every other reader. Writes are the edge: a filesystem-direct
write would land an unsigned `tv:0` txn beside signed ones — landfill that quarantines on
the next load, a receipt that lied. So **CLI write verbs refuse on a signed record** with
a sentence (the founding txn makes signedness a cheap check at the write choke point),
naming Kasten's doors as the remedy. A temporary asymmetry, named honestly, resolved by
the thin-client slice when demand arrives; its tracer arm: a CLI write against an exported
signed copy refuses whole-write, and the copy's quarantine set stays empty.
