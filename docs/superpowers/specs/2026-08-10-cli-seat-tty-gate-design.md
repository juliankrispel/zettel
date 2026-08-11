# The seat `init` stores and the next command refuses — implementation spec

- **Status:** Ready for implementation. The decision this slice exists to make is made (below,
  "The decision"); nothing about it is still open.
- **Source finding:** `docs/cli-seat-tty-gate-finding.md`, filed 2026-08-06 during the
  margin-editor slice and deliberately not fixed there. This spec does not restate its evidence;
  read it first.
- **Scope:** `tools/zettel-cli`'s seat *reporting*, and the newsprint e2e suites' write calls.
  No change to `resolveSeat`, to the TTY gate itself, or to any record.

## Question this slice answers

`zettel init` prints `seat stored : …/identity.json`, writes the file, and means it. The next
write verb in the same directory with the same `XDG_CONFIG_HOME` refuses with `no agent identity
for a write` — and advises running the very command whose stored result it is declining to read.

Can a reader of that output predict what the next command will do?

Today, no. The mechanism is real and deliberate: `requireAgent` calls

```ts
resolveSeat(dir, ARGV_AGENT, { allowGlobal: process.stdin.isTTY })   // index.ts:617
```

so the stored global default is consulted only from an interactive terminal. Anything driving
the CLI through `spawnSync`/`execFile` — a script, a CI step, a test harness — cannot see the
seat `init` announced. That is a promise made at one boundary and quietly broken at another,
which is ADR 021's shape.

## The decision

**Keep the gate. Fix what misdescribes it.**

**Ratified by Julian, 2026-08-10.** This is the one product-policy decision in the document, and
it is his to make rather than this spec's — the Status line's "nothing about it is still open" is
true because of this ratification, not before it. His reasoning on the record: a stored human
default flowing into unattended automation is the shared-seat failure the identity doctrine exists
to abolish, wearing a friendlier file path, and one line of `allowGlobal` relaxation would reopen
it in exchange for ten green tests. Doctrine-consistent, not a new position.

The finding offered two directions and called the choice someone else's. It is made here: the
TTY gate stays. `requireAgent`'s own comment names the failure it exists to abolish — an unnamed
session silently landing in a shared seat, "the exact `advisor/cli` failure this branch exists to
abolish, just moved to a new name." A stored *human* default flowing into unattended automation
is that failure with a friendlier file path. Dropping `allowGlobal: process.stdin.isTTY` would
turn ten red tests green in one line and reopen it.

What is not defensible is the pair. `init` may gate the seat or announce it; it may not do both
and describe only the announcement.

## Part 1 — the CLI tells the truth

`tools/zettel-cli/src/index.ts:665` prints:

```
  seat stored : /…/xdg/zettel/identity.json  (global human default — never inside the record,
                so it cannot travel with it)
```

The parenthetical says where the seat is not stored. It must also say when it is not read: the
default applies from a terminal, and a scripted caller passes `--agent` or sets `ZETTEL_AGENT`.

`zettel seat --global` makes the same promise in its own output and gets the same treatment. The
refusal text itself (`index.ts:617`) already names both escapes and needs no change.

This is a wording change to output that two test files already assert on —
`test/seat-verb.test.ts` and `test/seat-not-inherited.test.ts` — so it lands with its gate rather
than beside one.

## Part 2 — the suites name their seat

Thirteen bare write calls at `main` = `6e5bc21`, every one a setup line rather than a test's
subject:

| File | Lines | Verbs |
|---|---|---|
| `tools/newsprint/e2e/conversation.e2e.ts` | 81, 93, 160, 210, 255, 357, 361, 401, 406, 462, 625 | `append`, `comment`, `resolve` |
| `tools/newsprint/e2e/surface.e2e.ts` | 257, 311 | `comment` |

**Line 625 is PR #139's, and the count depends on merge order.** That branch
(`codex/docked-margin-v1`, open) changes exactly that call to `--agent julian-krispel` because the
test blocked its own work. If #139 lands first this slice finds twelve, not thirteen, and line
numbers below 625 are unaffected either way. Re-run the Acceptance §3 grep at the start of
implementation and work from what it returns — do not trust either number.

Each gains an explicit `--agent`, following the precedent already in the tree rather than a new
one: `docked-margin.e2e.ts` seeds an opening note as the session seat (`julian-krispel`) and names
a distinct seat (`agent/peer`) only where the gate is about a peer. #139's one-line fix is the
same edit; this slice is that edit stopping being one-at-a-time.

**The seat is named per call site, not injected by the harness.** A harness that supplied a
default whenever the caller omitted one would fix all thirteen with no test edits, but it would also
make the CLI's refusal path unreachable from the suite — the door this slice just decided to keep.
The harness's `zettel()` helper is therefore unchanged: it stays the thing that can express a
write with no seat, because something must be able to.

One additive harness change is required to say the seat without repeating a literal. `startSession`
already computes the session's seat (`harness.ts`, `birthRecord`'s return) and then discards it;
`SEAT` itself is module-private. Add `seat` to the returned `Session` so a call site reads
`zettel(["--agent", s.seat, "comment", …], s.home)` and stays correct if the constant moves. This
adds a field to a returned object — it does not put a seat inside `zettel()`, which is the thing
ruled out above. Do not export `SEAT` instead: two ways to name the same seat is how one of them
drifts.

The known cost of naming seats per site is that the next test can still be written bare. That is
accepted, and Part 3 is what makes its failure legible when it happens.

Acceptance §3's grep is scoped to these two files, which is the bar. The plan additionally runs it
once across all of `tools/newsprint/e2e/` as a **report-only survey** — no bar, no failure
condition — so the handoff can say what the rest of the estate looks like rather than only these
two files. A legitimately-bare call found there (a test whose subject IS the refusal) is the survey
working, not failing.

## Part 3 — the failure says why

Twelve of these thirteen assert a bare `.status`:

```ts
expect(zettel(["comment", s.rec, handle, "opening note"], s.home).status).toBe(0);
```

which fails as `expected 0, received 1` and says nothing. Only `surface.e2e.ts:258` passes the
process output as its assertion message, and it is the only one of the thirteen whose failure
named its own cause — measured: it is the sole failing site in either suite that printed `no agent
identity for a write` rather than `received 1`. `conversation.e2e.ts:358` is the near miss, holding
the result in a variable and then asserting `commented.status` with no message.

The finding records the price directly: the mechanism "had to be confirmed by the repro above
rather than read off nine stack traces." It was paid twice — again on 2026-08-10, diagnosing
PR #139.

Every CLI-setup assertion in both files takes the `surface.e2e.ts:258` form:

```ts
const r = zettel(["--agent", s.seat, "comment", s.rec, handle, "opening note"], s.home);
expect(r.status, r.stderr || r.stdout).toBe(0);
```

This is not limited to seat failures — it is what any future CLI setup failure in these suites
will say instead of `received 1`.

## Part 4 — the finding is corrected, not re-filed

`docs/cli-seat-tty-gate-finding.md` stays the evidence; this slice updates what has since drifted:

- **Line references.** It cites `index.ts:493` for the gate; it is `index.ts:617` today.
- **The cost table.** Its 10-of-13 count and per-line table predate four days of movement.
  Re-measured on 2026-08-10 (below).
- **The `BLOCKED` roadmap section.** It records that a roadmap row could not be filed because
  `zettel read docs/roadmap.zettel` crashed in `bodyReadings` on shadow containers, "verified
  blocked at `main` = `831a1cc`." Re-verified on 2026-08-10 at `main` = `6e5bc21`: the read
  returns `rc=0` and prints the roadmap. **That blocker is resolved.** The row it was waiting on
  can be filed with this slice.

## Measured cost — corrected 2026-08-11

**The 2026-08-10 table below this paragraph was wrong, and the error propagated into
Acceptance §5.** It read `conversation.e2e.ts | 8 failing | 8 this cause | — not this cause`.
That column was not measured: `surface.e2e.ts`'s four failures were each opened and their errors
read individually, and conversation's eight were not — they were assumed to share the cause
because they all died at a seat line. Two of them die at a seat line *and* have their own defect
underneath. Assuming a shared cause from a shared symptom is the whole mistake, and it is the one
this document spent a section warning against for `surface.e2e.ts`.

Corrected, measured on `main` at `a5e3fda` on 2026-08-11 (after PRs #139 and #140 merged, which
reduced conversation's baseline from 8 to 7 by repairing one call site):

| Suite | Before | Died at a seat line | Now pass | Still fail, own defect |
|---|---|---:|---:|---|
| `conversation.e2e.ts` | 7 failed, 3 passed | 7 | 5 | 2 — `:202` text-anchor click leaves `#pane` hidden; `:353` resolved group stays hidden |
| `surface.e2e.ts` | 4 failed, 5 passed | 2 | 2 | 0 (its other 2 never reached a seat line) |

So **nine tests died at a seat line; seven now pass; two reveal a defect the refusal was hiding.**
"Nine to zero" would be the overclaim this spec exists to prevent.

The two conversation survivors are **pre-existing and not caused by PR #139**, which is not an
assumption either: `conversation.e2e.ts` from `main` (seats named) was run against
`tools/newsprint/web` checked out at `6e5bc21`, the commit before #139 merged. Both fail there
identically, on the same `toBeVisible()`.

`surface.e2e.ts`'s two non-seat failures are unchanged in cause: `:124` (the surface process does
not start) and `:208`, now at `:209` after the edits shifted the line (`.record-path` has no
`title` attribute).

### The original, uncorrected table

At `main` = `6e5bc21`, `--project=newsprint`:

| Suite | Failing | This cause | Not this cause |
|---|---|---|---|
| `conversation.e2e.ts` | 8 | 8 | — |
| `surface.e2e.ts` | 4 | 2 (`:243`, `:304`) | 2 (`:124`, `:208`) |

Kept because a corrected number teaches nothing about how the wrong one was produced.

## Acceptance

1. `zettel init` in a non-TTY context prints a `seat stored` line that names the terminal
   condition and both scripted escapes. Asserted in `test/seat-verb.test.ts`, proven red against
   the current wording before the wording changes.
2. `zettel seat --global` does the same.
3. Every write call in `conversation.e2e.ts` and `surface.e2e.ts` names a seat. Re-runnable as
   written, from the repo root, and returns nothing:

   ```sh
   grep -rn 'zettel(\[' tools/newsprint/e2e/{conversation,surface}.e2e.ts \
     | grep -E '"(append|comment|reply|resolve|reopen|revise|react|retract|answer|init)"' \
     | grep -v '\-\-agent'
   ```
4. Every CLI-setup assertion in both files carries `r.stderr || r.stdout` as its message.
5. `conversation.e2e.ts`: 7 failing → 2, and the 2 that remain are `:202` and `:353`, failing on
   `toBeVisible()` rather than on a seat. **Amended 2026-08-11** — this bar read "8 failing → 0",
   which was unmeetable: it rested on the uncorrected table above.
6. `surface.e2e.ts`: 4 failing → 2, and the 2 that remain are `:124` and `:208`, unchanged in
   cause. A run that leaves a different pair standing has not met this bar.
7. `docs/cli-seat-tty-gate-finding.md` carries the corrections in Part 4, including the resolved
   blocker and its re-verification date and commit.
8. The roadmap row the finding was waiting to file exists.

## Out of scope

- `resolveSeat`, the TTY gate, and any change to which seats are honoured where. The decision
  above is to keep them exactly as they are.
- `surface.e2e.ts:124` and `:208`. Measured, named, and left.
- Any structural change to the harness's `zettel()` helper — see Part 2 for why the per-site form
  was chosen over an injected default, and what it costs.
- Records. This slice writes no transaction to any `.zettel` directory.
