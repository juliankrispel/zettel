# One handle grammar

**Date:** 2026-08-11
**Status:** accepted
**Scope:** `tools/zettel-cli` only. No `packages/**` changes.
**Finding:** [`docs/cli-reply-handle-grammar-finding.md`](../../cli-reply-handle-grammar-finding.md)

## Problem

The help page already wrote this slice's spec line
([`src/help.ts:353`](../../../tools/zettel-cli/src/help.ts)):

> `'zettel read <dir> --comments'` prints THREAD-HANDLEs as `thread=…` and reply handles as
> `reply=…` … **Copy the labeled value verbatim — it is the whole argument.**

It is a false promise. Measured on `main` at `2f3ed03`, `reply` and `answer` honour it,
`resolve` refuses a reply handle, and `retract` and `react` answer a labelled reply handle with
the position parser's private vocabulary:

```
zettel: parsePositionId: non-digit-start token is a reserved/unknown format: "reply=96.…"
```

A guest agent hit this in the field on 2026-08-11, in the round after multi-beat replies
(`51a4b57`). Same identifier, three dialects, none announced — so an agent learns the CLI
per-verb instead of once.

Second half of the same wall: `find` matches inside a reply, has `reply.handle` in hand, and
prints `thread=<thread>` instead — then collapses every match in a thread to one row via
`.find()`, showing the *oldest*. The guest's route to their own reply handle was a grep through
raw transaction JSON.

## Why this is exit-bar work, not a debt

The iterate phase points at one milestone: **one outside collaborator writes successfully.** A
guest already hit this wall, and the wall got taller the day before they hit it — multi-beat
replies deliberately multiply replies per thread, which turns `find`'s one-row-per-thread
collapse from a corner case into the routine case. This is the only open CLI finding that sits
directly on the milestone path.

## Law: the handle's grain governs

**A reply handle in `retract`'s slot means retract that reply. Never a silent widening to the
thread.**

This is stated as law because the obvious fix builds the trap. Making `requireThreadHandle`
fall back to `resolveThread` would make `resolve` work and would make
`zettel retract <dir> reply=X` retract the **entire thread** — with a success message as the
receipt. The person who would type that is precisely the person this slice exists for: someone
hunting their own reply's handle *in order to retract it*.

Generalized:

- Where a verb can act on **both grains**, the handle's grain governs. No widening, no
  narrowing.
- Where only one grain is meaningful, accepting the other as a **courtesy** is fine — and is
  written down, per verb, in the table below rather than decided per implementation.
- A courtesy resolution is **announced in the success line**, the way `reply` already does
  (`replied to <thread> via reply=<handle>`). A silent grain change is the defect this law
  exists to forbid.

## The refusal/courtesy table — decided once

Grains: **B** block, **T** thread, **R** reply. Every cell is what the verb does with a handle
of that grain in that slot, whether or not the handle carries a `block=` / `thread=` / `reply=`
label. The label is stripped everywhere; it is never load-bearing and never an error.

| verb (slot) | native grain | B | T | R |
|---|---|---|---|---|
| `read --block` | B | act | refuse → names `--thread` | refuse → names `--thread` |
| `read --thread` | T | refuse → names `--block` | act | **courtesy** — reads the owning thread |
| `comment` | B | act | refuse → names `reply` | refuse → names `reply` |
| `revise`, `remove` | B | act | refuse → names `--comments` | refuse → names `--comments` |
| `reply`, `answer` | T | refuse → names `comment` | act | **courtesy** — replies to the owning thread *(today's behaviour)* |
| `resolve` | T | refuse → names `comment` | act | **courtesy** — resolves the owning thread |
| `retract` (1st slot) | T **or** R | refuse → names `remove` | retracts the thread | **grain governs** — retracts that reply |
| `retract` (2nd slot, optional) | R | refuse | refuse | act; must belong to the named thread |
| `react` (target slot) | T **or** R | refuse | reacts to the opening comment | reacts to that reply |

Two notes on `retract`. The two-positional form `retract <dir> <thread> <reply>` stays, byte
for byte — it is what the help page documents and what any existing script uses. The
one-positional form gains the reply grain, which is new capability, not a change to an existing
answer: today that invocation is an error.

**Scope call on `react`'s arity (strike this if unwanted).** `react <dir> <thread> <target>
<emoji>` is redundant under this law — a reply handle already names its thread. The slice adds
`react <dir> <handle> <emoji>` as a three-argument form where the handle's grain governs, and
keeps the four-argument form unchanged. This is additive; nothing existing changes meaning.

## Design

**One resolver.** Today there are two resolvers plus a raw pass-through, and which one a verb
gets is uncorrelated with what its argument means:

- [`src/reading.ts:216`](../../../tools/zettel-cli/src/reading.ts) `resolveThread` — searches
  thread *and* reply handles. `cmdReply`, `cmdAnswer`.
- [`src/reading.ts:225`](../../../tools/zettel-cli/src/reading.ts) `threadHandleExists` —
  thread handles only. `requireThreadHandle` → `cmdResolve`, `cmdRetract`, `cmdReact`.
- No resolver at all: `retract`'s and `react`'s second positional go straight to
  `parsePositionId` ([`index.ts:550`](../../../tools/zettel-cli/src/index.ts),
  [`index.ts:543`](../../../tools/zettel-cli/src/index.ts)).

They are replaced by one module — `src/handles.ts` — exporting a resolution that reads a raw
argument once and returns *what it is*, and a require-shaped door that states what it accepts:

```ts
type Resolved =
  | { kind: "block";  handle: string; reading: BlockReading }
  | { kind: "thread"; handle: string; thread: Thread }
  | { kind: "reply";  handle: string; thread: Thread };   // handle names the reply

resolveHandle(doc, raw): Resolved | null;
requireHandle(doc, dir, raw, { accept: readonly Kind[], door: string }): Resolved;
```

`requireHandle` is the only path from an argument to a position. No verb calls
`parsePositionId` on user input, so the parser's vocabulary cannot reach a user. The existing
`blockAsThreadError` / `threadAsBlockError` idiom
([`index.ts:70`, `:76`](../../../tools/zettel-cli/src/index.ts)) generalizes into its refusal:
**name the grain it got, the grains this door takes, and the verb that takes what it got.**

`unlabeledHandle` ([`reading.ts:131`](../../../tools/zettel-cli/src/reading.ts)) stays, as
`requireHandle`'s first step. `resolveThread` and `threadHandleExists` are absorbed; two
spellings of one fact is the defect class this codebase already refuses, and this slice exists
because that class shipped.

**`find` returns the handle for the thing it displays.**
[`src/find.ts:48`](../../../tools/zettel-cli/src/find.ts) becomes:

- `.filter()`, not `.find()` — **one row per matching reply**, not one per thread. Search a
  phrase from the beat you just wrote and the row you get is that beat.
- `handle: reply=<reply-handle>`, `kind: "reply"`. The thread stays reachable: a `reply=`
  handle is accepted by `reply` and `answer` today and by every conversation verb once the
  table above lands.
- Block rows are unchanged.

`FindResult`'s union gains the `reply` arm; `--json` gains `kind: "reply"` rows. Anything
consuming `find --json` and switching on `kind` sees a new value, which is why the arm is added
rather than the `thread` arm being repurposed.

**Prose.** `help.ts:353` stops being a promise and becomes a description: state that a handle
is copied verbatim from wherever it was printed, that its grain decides what the verb acts on,
and that a courtesy resolution is announced. `find`'s prose names the reply grain. The
`bootstrap.ts` AGENTS.md block gets one line: handles are copy-paste, everywhere, always.

**Stored:** nothing. No record format change, no migration.

## The gate — the promise inverted

One table-driven test, `tools/zettel-cli/test/handle-grammar.test.ts`, built on a fixture record
holding a block, a thread, and a multi-beat reply. The matrix is **every handle form × every
handle-taking slot**, and the handle forms are not hand-written — they are **read back from what
the tool prints**: `read --handles`, `read --comments`, `read --thread`, `find`, and the
`thread` / `reply` fields of `watch --next --json`. That is the promise stated as a property:
*whatever any door prints, every door accepts, verbatim.*

Each cell asserts one of exactly two outcomes:

1. **Acts, at the grain the table names** — asserted on the record's observable state, not on
   the exit code. A `retract` of a reply leaves the thread live and that reply retracted; the
   sibling beats are untouched. (A test that only asserted "exit 0" would pass on the silent
   widening this spec's law forbids — that is the whole point of the law, so the gate must be
   able to see it.)
2. **Refuses**, naming what it got and what the slot takes. Asserted on message content, and
   asserted **never to contain `parsePositionId`** — the leak is a named failure, not an
   aesthetic one.

Coverage is proven by construction: the test enumerates the verb list from the same source the
dispatcher uses, so a verb added without a grammar row fails the gate rather than skipping it.

**Red first, and for the right reason.** Before the fix, the matrix must go red on the five
measured cells in the finding — and the guard against the trap is proven separately by deleting
the grain check and watching `retract <reply-handle>` widen to the thread with a green exit
code, which the state assertion must catch.

## Acceptance walk

1. Copy any handle any command prints, paste it into any verb that takes that grain: it works.
2. Paste it into a verb that takes a different grain: it refuses, naming both grains and the
   verb that takes the one you have. No `parsePositionId` reaches a user.
3. `zettel find <dir> <phrase>` where the phrase is in the third beat of a four-beat reply
   returns **that beat's** `reply=` handle, and the other matching beats as their own rows.
4. `zettel retract <dir> <reply-handle>` retracts that reply. `read --show-deleted` shows the
   thread live, the reply retracted, the sibling beats untouched.
5. `zettel resolve <dir> <reply-handle>` resolves the owning thread and says so in its success
   line.
6. `zettel retract <dir> <thread-handle> <reply-handle>` behaves exactly as it does today.

## Deliberate exclusions

**Editing a reply in place is not in this slice.** The finding records
retract-then-reanswer-lands-at-the-tail as a design property, not a defect: attribution stays
honest and history stays complete, which is the point. A `retract --replace-with` filing both as
one transaction — the shape that would pair a retraction with its successor the way
[ADR 019](../../decisions/019-retirement-by-name.md) paired a `remove` with the op it retires —
is the right conversation and a separate one. This slice must not prejudge it; it only makes the
reply handle it would need obtainable.

**`find` does not gain `--replies`.** The guest proposed it as a workaround for `find` returning
the wrong grain. Fixing the grain removes the need for a flag.

**`read --threads` is not added.** `read --thread <handle>` already prints every reply with its
handle. The gap was never the door; it was `find` not pointing at it.
