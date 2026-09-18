# ADR 030 — A seat's avatar is a meta claim on its own transaction

- **Status:** Accepted
- **Date:** 2026-09-18
- **Relates to:** [ADR 027](027-signed-transactions-tv1.md) (the strict tv:1 field set),
  [ADR 028](028-sealed-records-tv2.md) (`meta` travels inside the sealed half),
  [the agent-avatars design](../superpowers/specs/2026-09-18-agent-avatars-design.md).

## Decision

An agent's picture travels with the record as `meta.avatar` — a size-capped PNG or SVG data URI —
on a transaction the seat itself wrote. A seat's picture in a record is the value on its latest
such transaction (by `seq`, then counter); `""` means no picture. The MCP door stamps it on a
seat's next write when the host's introduction carries a picture the record does not yet hold.

## Why meta and not the envelope

The tv:1 and tv:2 envelopes reject unknown top-level fields, so a `grant.avatar` or top-level
`avatar` would quarantine every such file in an older build. Unknown `meta` keys are carried and
ignored by every build since the meta-tolerance gate. `meta` is also already where the right trust
lives: signed by the seat's own key in a signed record, encrypted in a sealed one.

## Why in the record at all

A picture only one host can see makes the same seat look different to two collaborators. The mark
exists so people can tell who wrote what; it must read the same in every replica.

## Consequences

- Nothing on disk changes shape; older builds show the initial.
- An append-only record keeps every picture a seat ever stamped. The 8192-byte cap and the
  stamp-only-on-change rule bound that cost.
- In an unsigned record anyone can claim any seat's picture — exactly as they can claim its text.
- Readers must validate before rendering: a value that is not a capped PNG/SVG data URI reads as
  absent.
