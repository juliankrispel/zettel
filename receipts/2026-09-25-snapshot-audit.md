# Auditing the record-snapshot plan's claims

**Date:** 2026-09-25 · **Branch:** `cc/snapshots` · **Plan:**
`docs/superpowers/plans/2026-09-24-record-snapshots.md`

## Why

Three of the plan's factual claims had already been found wrong while executing it, each the same
shape: **a sentence about how a named mechanism behaves, written from reasoning, then trusted
because it sat under prose that had been corrected after a ruling.** The third is where that stops
being bad luck, so the rest of the plan was audited before more code was written against it.

The audit's rule is now a global constraint in the plan: *every claim about how a named mechanism
behaves carries the file and line it was read from, or is marked unverified in the text.* An
unverified claim is a step's first job, not its premise.

This table is here so the next person can see **what was checked**, rather than take "audited" on
faith.

## The table

| # | Claim in the plan | Checked against | Verdict |
|---|---|---|---|
| 1 | `replayRecord(snap.baseJson, tail, …)` applies a snapshot | `read-record.ts:73-83` | **WRONG.** Classifies the *tail*, finds no founding self-grant, withholds everything. Was in Task 3's proof **and in Task 5's reader**, inside a `catch` that cannot fire because the failure does not throw. Fixed `111cb5c5`. |
| 2 | `serialize(a) === serialize(b)` proves equivalence | plan's own Global Constraints | **WRONG.** Byte equality is forbidden four lines above; a full replay's encoding is order-dependent even when its document is not. Five occurrences across Tasks 3, 5, 6. Fixed `111cb5c5`. |
| 3 | A mis-named seal "decrypts to nothing, silently" | `seal.ts:69-95`, `doc-dir.ts:142-146`; probed directly | **WRONG.** `fileName` is in BOTH the HKDF key derivation (`contentSubkey`) and the GCM AAD (`contentAad`), so it fails authentication and **throws** — probed: `Unsupported state or unable to authenticate data`. `unsealBaseCached` propagates it deliberately: *"a defect worth a hard stop, not a quarantine."* Fixed `be00f551`. |
| 4 | `Snapshot.epoch` can be sabotaged to test epoch movement | Task 3's type, `snapshot.ts` | **STALE.** The field is `epochTips: readonly string[] \| null` — a sorted tip SET, since a record can stand on several. `{ ...goodSnap, epoch: … }` sets a field that does not exist, leaves `epochTips` valid, and **the case passes while proving nothing.** In the fallback suite, exactly where a wrong claim becomes a test that passes for the wrong reason. Fixed this commit. |
| 5 | `insertSorted` is where the full replay meets equal keys | `store.ts:291-303` | **VERIFIED, with a refinement.** It replaces the previous entry only when that entry is an empty *sealed placeholder* at an equal key; two real transactions both splice in, ordered by arrival. So the full replay does not error on a counter collision — **it silently accepts both**, which strengthens the case for the reader's reason naming the collision, since nothing else will. |
| 6 | "The reload fix closed the double-sold counter" | `store.ts:75-79` | **VERIFIED.** The Store advances its id clock from `consumed` (the range token's end), never a walk of the replayed doc, "so a same-agent reload never re-sells a counter an earlier op already consumed." |
| 7 | `applyFrom` takes bytes, not a `Doc` | `read-record.ts:100-126` | **VERIFIED.** Signature is `(baseJson, apply, cls, chain, subject, opts)`; its own comment states the chain/apply split and why. |
| 8 | `sigDigestOf` fingerprints a set byte-sensitively | `txn-identity.ts:40-47` | **VERIFIED — and it found a defect in our own Task 3 code.** It reads each envelope's `sig`, and an UNSIGNED record has none, so `buildSnapshot` **threw** `transaction cc/fixture-peer:0-33 has no sig; cannot fingerprint it` against a contract that promises `Snapshot \| null`. An unsigned record is a legitimate record, not an error. Now refused with `null`, with a test. Fixed this commit. |
| 9 | `listAll` (Task 6 snippet) | repo-wide search | **UNDEFINED.** No such symbol. A snippet helper that must be written before the step runs. Marked, not invented. |
| 10 | `readDirTuple` (Task 6 snippet) | repo-wide search | **UNDEFINED.** Same. |

## What the audit cost and returned

Roughly twenty minutes. Of ten claims: **four wrong or stale, two undefined, four verified** — one
of which (#8) exposed a defect in code already written and passing its own tests, because the test
suite only ever built snapshots of *signed* fixtures.

#5 is worth keeping for its own sake even though it verified: the plan said the full replay "meets"
a counter collision, which is true, but the replay does not complain. It applies both transactions
in arrival order and produces a document no replica need agree with. That is the strongest argument
in the plan for the reader's collision message existing at all.

## The pattern, stated plainly

Every one of #1–#4 would have produced a **test that passed for the wrong reason**: a proof calling
the function whose failure it exists to catch, an equivalence gate asking a stricter question than
the design allows, a tripwire asserting a silence that never happens, and a sabotage setting a
field that is not there. None would have failed loudly. Three sat under prose that had been
carefully corrected, which is what made them credible.

The defence is not more care. It is provenance: a claim that carries `file:line` can be checked in
seconds by anyone, and a claim marked *unverified* announces itself as work rather than as
knowledge.
