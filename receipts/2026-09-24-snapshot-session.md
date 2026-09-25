# Record snapshots — session receipt, 2026-09-24

Where the work stands, what is on `main`, and what every unmerged branch is waiting on. Written so
the next session starts from paper rather than from anyone's memory.

## Landed on `main`

| version | merge | what |
|---|---|---|
| 0.173.0 | `30f0a20a` | `GET /txns?since=` refused — it compared filenames as a cursor (row 171) |
| 0.173.2 | — | `render.ts` cursor typed as a DOM `Node`; `main` had carried **88 type errors** since 0.169.3 |
| 0.174.0 | `78f54ab8` | **canonical `serialize`** — one document, one serialization (row 173) |
| — | `756070cd` | **`applyFrom`** — validate over the log, apply only what you are given (Task 3½) |
| — | `ce4fd470` | **`sameDocument`** + fixtures with a real history (Task 0) |

Also on `main`: `txn-identity` (`{agent, range}` naming + byte digest) and its barrel export, which
had been unreachable from the package since it landed on an unmerged branch.

## Board rows filed (uncommitted in `docs/task-board.md` — **Julian's commit**, rows 111–174)

- **171** `GET /txns?since=` compares filenames. Loaded gun on a public route, no caller. **DONE.**
- **172** `zettel init --help` says `--agent` "signs the record"; it writes `tv: 0`, unsigned.
- **173** canonical `serialize`. **DONE**, ahead of the snapshot as ruled.
- **174** `apply` drops ops with unresolved anchors silently. Downgraded — unreachable in
  production because the Store rewinds; still wants a report-rather-than-swallow count.

## Unmerged branches

| branch | state | waiting on |
|---|---|---|
| `cc/snapshot-spec` | spec + plan, current | nothing — merge when wanted |
| `cc/snapshot-core` | `dfc117a3`, committed **BLOCKED** | Task 3's revival (four items in the plan). The BLOCKED commit **stays** as the record of why |

Every other `cc/*` branch predates this work.

## The three corrections that cost the most, kept so they are not repeated

1. **A filename-ordered slice is not a causal prefix.** `readDir` returns name order. Slicing it
   defeated three experiments and produced a false conclusion each time — including one that
   condemned `serialize` and led to a ruling for a state format that was never needed.
2. **Byte equality is the wrong equivalence gate.** `meki` differed only in run grouping, with all
   61,552 characters identical. Hence `sameDocument`.
3. **Tests that strip types are not a typecheck.** A one-line declaration left `main` with 88 type
   errors across four releases. `node scripts/typecheck-all.mjs` is now in `AGENTS.md`, with
   "derive the version bump, do not type it" beside it.

## Retracted, so nobody builds on them

- `stateOf` / `fromState`: **cancelled.** `serialize` is a complete base for continued application.
- *"a reading-shaped base loses the tombstones"*: **false** — 8,413 deleted runs are in the bytes.
- *"`serialize` discards the anchors / identity"*: **false** — identity re-minting measured at zero.
- *"`applyFrom` takes a `Doc`"*: **superseded** — bytes-in, the store unseals.

## Still owed

- The **txn-loop code trace** (no peer transaction reaches the DOM mount in arrival order).
- **Row 174's gate** — `apply` reporting unresolved ops.
- The **sealed case is unproven**: four of six real records cannot be tested until Task 4 seals the
  snapshot's base. `apply-split.test.ts` pins that refusal and **starts failing when Task 4 lands**,
  which is the intended signal to delete it and prove the sealed case for real.
- `main` is **136 commits ahead of `origin`** and unpushed. Julian's call, as always.
