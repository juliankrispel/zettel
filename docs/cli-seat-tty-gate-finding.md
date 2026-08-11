# `zettel init` promises a seat the next command refuses to honour

*Found 2026-08-06 during the margin-editor slice. **Not fixed there** — this is a CLI identity
question, not a margin-editor one. Filed so it stops living in another slice's spec section.
Closed 2026-08-11 by the keep-the-gate, tell-the-truth slice described below.*

---

## The claim

`zettel init` stores the seat and says so, in its own success output:

```
zettel init /tmp/…/r.zettel
  seat        : julian-krispel
  txns=1 · positions=1 · digest=sha256:c55649fd9be8ed84
  seat stored : /tmp/…/xdg/zettel/identity.json  (global human default — never inside the
                record, so it cannot travel with it)
```

The file is really written, and it really contains the seat:

```json
{ "seat": "julian-krispel", "chosen": "2026-08-06" }
```

The very next write verb, in the same directory, with the same `XDG_CONFIG_HOME`, refuses:

```
zettel: no agent identity for a write. Pass --agent <name>, set ZETTEL_AGENT, or run
'zettel seat --global <name>' from a terminal to store your human default.
```

Note the shape of the refusal: it advises running the exact command whose stored result it is
declining to read.

## The mechanism

`resolveSeat`'s global-identity arm is gated on the process having a terminal:

- `tools/zettel-cli/src/index.ts:615` — `resolveSeat(dir, ARGV_AGENT, { allowGlobal: globalSeatIsReadable() })`
- `tools/zettel-cli/src/seat.ts:220` — `if (opts?.allowGlobal === true) { … }`
- `tools/zettel-cli/src/seat.ts:241` — `globalSeatIsReadable = () => process.stdin.isTTY === true`

The first reference moved from `:493` as the file grew; the call and its behaviour did not
change. The gate was spelled `process.stdin.isTTY` inline at both write doors until the
follow-up pass below gave it the one name it is now called by.

So the stored global default is consulted **only from an interactive terminal**. A non-TTY
invocation — a script, a CI step, a test harness, anything driving the CLI through
`spawnSync`/`execFile` — cannot see a seat that `init` told the user it had stored for them.

Whether the TTY gate is right is a real design question (there is a plausible reason for it:
a *human* default should not silently attribute writes in an automated context). What is not
defensible is the pair: `init` announces the store as a durable fact and does not say it will
be ignored the moment there is no terminal. That is a promise at one boundary quietly broken at
another — **ADR 021's shape**.

## Minimal repro

Runnable as written, from the repo root. `$L` is the tsx loader; the harness resolves it the
same way.

```sh
S=$(mktemp -d)
L=$(node --input-type=module -e "import{fileURLToPath}from'node:url';console.log(fileURLToPath(import.meta.resolve('tsx')))")
CLI=tools/zettel-cli/src/index.ts

# 1. Birth the record through the real interactive prompt, answering "Julian Krispel".
( cd "$S" && { sleep 0.4; printf 'Julian Krispel\n'; sleep 0.6; printf '\n'; sleep 0.6; } \
  | ZETTEL_AGENT="" XDG_CONFIG_HOME="$S/xdg" script -q /dev/null \
    node --import "$L" "$OLDPWD/$CLI" init "$S/r.zettel" )

# 2. The seat really is stored.
cat "$S/xdg/zettel/identity.json"        # => {"seat":"julian-krispel","chosen":"…"}

# 3. Any write verb, non-TTY, same XDG_CONFIG_HOME:
( cd "$S" && ZETTEL_AGENT="" XDG_CONFIG_HOME="$S/xdg" \
    node --import "$L" "$OLDPWD/$CLI" comment "$S/r.zettel" <handle> "note" )
# => zettel: no agent identity for a write.
```

`<handle>` is any block handle from `zettel read "$S/r.zettel" --handles` (that verb reads, so
it works).

## The cost, measured

Re-measured on 2026-08-11 after PRs #139 and #140 merged. The merged baseline contained twelve
bare write call sites and **nine tests failing from this cause**:

| Suite | Before | Blocked at a seatless write | Turned green | After | Survivors, other causes |
|---|---:|---:|---:|---:|---|
| `conversation.e2e.ts` | 7 failed, 3 passed | 7 | 5 | 2 failed, 8 passed | text-anchor click leaves `#pane` hidden; resolved group stays hidden |
| `surface.e2e.ts` | 4 failed, 5 passed | 2 | 2 | 2 failed, 7 passed | `zettel edit` surface does not start; `.record-path` has no `title` |

**Read the two middle columns separately; they are not the same number.** Nine tests were
blocked at a seatless write (7 + 2); seven of the nine turned green (5 + 2). The four survivors
reached that state by two different routes, and the table would lie if it merged them:

- **`conversation.e2e.ts`, two tests** — blocked at the setup write *and* independently broken
  underneath it. They appear in the "blocked" column and in the "survivors" column, which is why
  that row does not subtract: 7 blocked, 5 green, 2 still red.
- **`surface.e2e.ts`, two tests** — never seat-blocked at all. They were 2 of that file's 4
  failures all along, and this slice never touched them: 2 blocked, 2 green, 2 still red.

An earlier version of this table published the "blocked" column directly beside the "after"
column with nothing between them, which invited the subtraction 7 − 7 = 0 and contradicted the
`2 failed` printed in the same row.

So **the seat cause goes from nine to zero, and the suite goes from eleven failures to four** —
those are different measurements of the same run, and only the first is this slice's claim. The
plan's earlier 10-test count predated #139, which had already repaired the refused-write gate's
setup call by merge time. The four survivors reproduce independently after their CLI writes
succeed; they are recorded here rather than misreported as seat failures or silently absorbed by
this slice.

Every CLI setup assertion now carries `stderr || stdout`. A deliberate one-call proof—removing
`--agent` from the G3 append, running that test, then restoring it—printed `no agent identity for
a write` at the assertion instead of only `expected 0, received 1`.

The harness cannot work around it: `tools/newsprint/e2e/harness.ts:67-71` deliberately blanks
`ZETTEL_AGENT` and isolates `XDG_CONFIG_HOME`, which is correct for hermetic tests, and calls
the CLI through `spawnSync`, which is inherently non-TTY.

**This was a fixture-coverage hole, not just a red suite.** The repaired gates now reach the rail,
mentions menu, refusal banner and object-replacement-glyph assertions they were written to
exercise. The remaining four failures are visible as their own behaviours rather than being
hidden behind an identity refusal.

## Decision and implementation

The original finding left two directions open:

1. **Honour the stored seat when it exists**, TTY or not — the file was written by a human
   answering a prompt, and that is a decision a person made.
2. **Keep the gate and tell the truth at `init`** — say the seat will be used from a terminal
   and that scripted invocations need `--agent` or `ZETTEL_AGENT`.

Julian ratified direction 2 on 2026-08-10. A stored human default flowing into unattended
automation would recreate the shared-seat failure the identity gate exists to prevent, so the
TTY gate stays. Commit `e3887c7` makes `init` and `seat --global` say that the default is read
from a terminal only and names both scripted escapes; commits `3e23ab9` and `dbc59df` make the
Newsprint setup calls name their session seat. The design record is
`docs/superpowers/specs/2026-08-10-cli-seat-tty-gate-design.md`.

### The same shape, at three more doors (follow-up pass)

Review of the branch found the defect still standing wherever `e3887c7` had not looked. Fixing
`init` fixed the door the finding was written from, not the class:

1. **`zettel seat` — the worst of the three, because of which verb it is.** `cmdSeat` and
   `cmdGlobalSeat`'s show branch resolved with `allowGlobal: true` unconditionally, so the one
   verb whose entire job is answering *"who will I write as?"* answered for a different process:
   the one at a terminal. Reproduced non-TTY with a stored default — `zettel seat <rec>` printed
   `julian (from …/identity.json)`, and the very next `zettel append` exited 1. A CI script that
   logs its identity before writing was told a name it would not be allowed to use. It now
   resolves twice — ungated to report what is stored, gated to predict the next write — and says
   so on stderr when the two differ.
2. **`init`'s advice when nothing was stored.** The sibling branch of the fixed function told a
   session seat to run `zettel seat --global`, with no caveat, to a caller that is non-TTY by
   construction and can never read the result back.
3. **The word "terminal".** The gate is `process.stdin.isTTY`, which a human at a real terminal
   fails the moment stdin is a pipe (`cat handles.txt | while read h; do zettel comment …; done`).
   Every message is now worded against stdin, from one exported sentence
   (`GLOBAL_SEAT_CONDITION`) rather than four copies, and the gate from one exported predicate
   (`globalSeatIsReadable`) rather than two inline spellings and a hard-coded `true`.

The same pass fixed an unrelated false claim in `cmdSeat`'s write branch: storing a record seat
over a global default announced that the global "takes priority over the stored seat", which is
backwards — `resolveSeat` ranks a record seat above the global. The warning now asks the
resolver what the next write will get instead of restating its precedence table.

## The roadmap row this deserves — unblocked and filed

Filing it as a roadmap row was blocked, and re-verified on 2026-08-06 at the end of the margin
slice rather than assumed: `zettel read docs/roadmap.zettel` failed with

```
TypeError: Cannot read properties of undefined (reading 'agent')
    at serializePositionId
    at walk (bodyReadings)   ← tools/zettel-cli/src/reading.ts:76
    at cmdRead
```

Cause (owner's diagnosis): the shadow-container merge `096836c`. `bodyReadings` walks
`project(doc).children` and calls `serializePositionId(block.id)` on every node — a `ShadowNode`
has no id, by design. `roadmap.zettel` is precisely the record the shadow fix heals, so it is
the record that crashes. `read`, `find` and `since` all route through `bodyReadings`, so **no
agent can read any record containing a stranded container**, and the CLI is the agents' only
door.

That fix belonged to the shadow slice's ledger and was not worked around here, because absorbing
another slice's defect to unblock this slice's paperwork would have hidden both. The historical
block was verified at `main` = `831a1cc`, with no shadow handling in
`tools/zettel-cli/src/reading.ts`.

Re-verified 2026-08-10 at `main` = `6e5bc21`: `zettel read docs/roadmap.zettel` returns `rc=0`
and prints the roadmap. This slice therefore files the completed-work comment on the Milestone B
block instead of leaving a stale task bullet.

## Newsprint write-call estate survey

The report-only survey on 2026-08-11 found no remaining bare write call in
`tools/newsprint/e2e/*.e2e.ts`. The harness still supplies no implicit seat, deliberately: a test
can continue to exercise the CLI refusal by omitting `--agent` at its own call site.
