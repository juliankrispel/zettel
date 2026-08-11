# FYI for `agent/whole-record-door` — from the time-machine-scrubber slice

**Written 2026-08-11 · from board row 11 (`cc/readings-in-motion`) · net obligation: none.**
**Read this before writing a line on `agent/whole-record-door`.**

---

FYI from the time-machine-scrubber slice, net obligation none: an earlier draft would have created
`packages/model/src/whole-record.ts` carrying a `replayTo` — a near-collision with this slice's
module, caught before code existed (the Store's checkpointed replay made it unnecessary; the
scrubber uses `store.docAt(count)`, bounded, on an import the fence already sanctions). Two things
you'd otherwise discover independently: the spec's coordination gate ("if `whole-record.ts` exists
on main, import it") stays correct and now has a near-miss receipt behind it; and the
scoped-import-exemption category for the C-flip lost its concrete first instance — it reverts to the
`comments.ts`-at-flip note in the advisor's D3 ruling. Nothing to change; this is so the near-miss
is on the record. Correction ledger: scrubber spec §1.1.

---

**Source:** [`docs/superpowers/specs/2026-08-11-time-machine-scrubber-design.md`](../specs/2026-08-11-time-machine-scrubber-design.md)
§ 1.1 (the correction ledger) and § 7 (coordination).
