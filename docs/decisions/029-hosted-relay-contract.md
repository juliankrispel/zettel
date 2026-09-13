# 029 — The hosted relay's contract

Status: Decided by Julian, 2026-09-11; recorded 2026-09-13. Records the six rulings in
[task-board row 126](../task-board.md), with its ciphertext premise corrected against the
shipping code. This is the contract for the hosted service, not a claim that it has landed.

## Context

The relay already ships as `zettel relay`. Its protocol is
[the Kasten sync design §3](../superpowers/specs/2026-08-29-kasten-sync-design.md#3-the-relay--a-mailbox-with-one-reflex):
a self-hostable, append-only mailbox per record, retained forever, with capability-by-knowledge
reads and one chain-validity write gate. The record id is the read token; the relay authenticates
nobody. That section remains the wire contract; this ADR does not restate its routes.

The missing part is the operated instance and its policy. Rows 92, 93, 107, 116 and 118 each
depend on an answer about that service. Row 126 ruled six answers, then posed a choice between
keeping the whole-record fold and weakening verification for encrypted mailboxes. Its premise —
“That gate cannot run on ciphertext” — is false. [ADR 028](028-sealed-records-tv2.md) and the
implementation already preserve the fold's inputs outside the encrypted content.

## Decision

### 1. Storage belongs to the mailbox; the format belongs to the model

A mailbox per record holds segments and a manifest. The model/CLI defines the manifest format
through row 107's segment work; the relay stores and serves it without interpreting its content
semantics. The current transaction-file manifest is not evidence that the future segment format
has shipped. **Settles row 107:** segmentation defines the storage unit once, not separately for
the hosted relay.

### 2. The relay never repacks

Neither encrypted nor plain mailboxes are consolidated by the relay. Consolidation is a member's
act — row 109's compaction epoch — signed like any other write. The relay applies the ordinary
write gate and stores the bytes; a member-side repack is indistinguishable to it from ordinary
writes. **Settles row 93:** member-side packing is the rule in both regimes, not a restriction
introduced by E2EE. This does not decide row 109's compaction design.

### 3. Verification is regime-independent

The relay verifies a write against the record's grant set derived from the signed files it
already holds, without reading content. For sealed records the signature covers ciphertext and
the clear envelope fields that bind its identity. The contract's “ciphertext plus manifest row”
means the write's identity and bytes must be bound; it does not introduce a second validity rule.
Today the signature covers the canonical envelope without `sig`, including `agent` and `range`;
the fold checks the filename against them, and the manifest names that file and hashes its bytes
([`verifySignature` and `classifyRecord`](../../packages/collaboration/src/identity.ts),
[`manifestOf`](../../packages/collaboration/src/sync-manifest.ts)). Row 107 owns the future segment
manifest format; this ADR does not invent a separately signed manifest-row wire field.

**Keep `classifyRecord` as the write gate.** The fold is the per-write signature check plus
membership, canonical ordering and the frontier rule, applied to the mailbox's current set plus
the posted file. Ordering is derived from the signed set, never arrival time; the relay does not
choose a new order or maintain an independent source of grant authority. It accepts a posted
file only when the fold puts it in `valid`, and quotes the fold's refusal otherwise. A signature
under a granted key alone is not sufficient to bypass the other chain rules.

The evidence is already executable:

- [`TxnEnvelopeV2`](../../packages/collaboration/src/identity.ts) leaves `agent`, `range`, `seq`,
  `key`, `sig`, `epoch`, `grant`, `revoke`, `mint` and `wraps` in the clear envelope. Only
  `{ops, meta}` become ciphertext in `enc`, as `sealedHalfOf` also shows. The comment above the
  type states why: “Everything the FOLD reads stays clear by construction” so a relay can keep
  verifying signatures and enforcing the chain without reading content. Wrapped key material
  remains encrypted inside the visible `wraps` structure.
- [`txnPost`](../../tools/zettel-cli/src/relay-handlers.ts) already classifies the current
  mailbox, branches on `before.regime === "sealed"` to refuse a clear write into it, and then
  calls `classifyRecord([...currentTxns, postedFile])`. Only membership in `cls.valid` admits the
  new file. This is the same gate for clear and sealed mailboxes, with no decryption step.
- [`sealed-sync.test.ts`](../../tools/zettel-cli/test/sealed-sync.test.ts) runs sealed records
  through a real HTTP relay. Its four tests passed on 2026-09-13 with
  `cd tools/zettel-cli && node --import tsx --test test/sealed-sync.test.ts`: ciphertext tampering
  is refused while relay storage and requests reveal no plaintext sentinel; replay and restart
  converge; concurrent revocations heal; concurrent grant/revoke supplies missing history; and
  duplicate concurrent heals leave safe tips.

**E2EE costs the spam gate nothing in verification strength.** It neither requires a weaker
encrypted-mailbox gate nor a replacement grant tracker. This is not a claim that verification
has no computational cost. **Settles row 116's relay-authorization assumption** and closes row
126's purported open fork; it does not decide the rest of row 116's identity design.

### 4. Assets count against the mailbox

An image is a blob under the same bytes-never-change rule, referenced from the record and
charged to that mailbox's quota. **Settles row 92's sequencing:** this contract states the rule
first; row 92 designs assets under it. Asset layout and fetching remain that row's work.

### 5. APNs is a subscriber to the wake channel

The wake channel has subscribers, and APNs is one. The relay holds device tokens and sends
“something changed in a record you hold,” never what changed. APNs receives no record bytes,
ever; no per-record content path is introduced. Losing every wake costs exactly one manifest
diff on reconnect, followed by the transfers that diff identifies. Wakes accelerate discovery;
they are not the durable record. **Settles row 118's push assumption.**

### 6. Quotas are operator policy, never validity

An operator's rejection means this relay will not carry these bytes; another relay may. It
does not invalidate a signed write or alter the fold. Self-hosting is available from day one,
and the protocol is versioned like the butler's. Quota ceilings belong to the operated service,
not the record's meaning. This bounds the hosted policy layer without reopening the five
dependent rows' contracts.

## Consequences

- Verification is the only server-side validity decision: a well-formed write from an ungranted
  key is refused; a chain-valid write from a granted key lands over opaque content, subject to
  the operator's carriage policy. Hosts still re-verify. The relay learns the clear membership
  and envelope metadata named in ADR 028, not the sealed operations or messages.
- Rows 92, 116 and 118 can design against this contract; rows 93 and 107 inherit the same relay
  boundary. Row 103 remains the hosted milestone, now with a defined service to carry.
- Segments, compaction, assets, APNs delivery and hosted quota enforcement remain their slices'
  implementation work. This ADR changes no behaviour and does not mark row 126 landed.
