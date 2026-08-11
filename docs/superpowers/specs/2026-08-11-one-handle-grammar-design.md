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

## Follow-ups (Task 8, 2026-08-11)

Decisions and residues this slice produced, recorded here so the next reader finds them without
re-deriving them.

**(a) `FindResult`'s `thread` arm has no producer.** After Task 5, every conversation match
`find` emits is a `reply` row — nothing constructs `kind: "thread"` any more. **Ruled by Julian:
kept, not deleted.** Add-don't-repurpose holds even when an arm loses its last producer: a
`--json` consumer switching on `kind` today keeps typechecking, and an arm that produces nothing
is a smaller sin than an arm that quietly changed meaning. The arm is marked HISTORICAL at both
sites that matter — the type itself
([`src/find.ts:17-22`](../../../tools/zettel-cli/src/find.ts)) and `find`'s own help prose — so a
new reader does not build against a value that will never arrive. Deletion is Julian's own
announced act, later, as its own change; this slice does not schedule it.

**(b) The four door-specific sibling pointers are a `(door, grain)` map of exactly four entries,
one per table row.** `SIBLING` in
[`src/handles.ts:48-53`](../../../tools/zettel-cli/src/handles.ts) hand-codes
`read --block:thread`, `read --block:reply`, `read --thread:block`, and `retract:block` — the
four cells in the spec's refusal/courtesy table whose wording is bespoke rather than the
grain-generic sentence every other cell gets. The alternative (making `PRINTED_BY` door-aware)
was rejected because it buys a bespoke-wording obligation on every door forever, for a promise
the reviewed spec table already states once. **Revisit trigger, ordered by the owner:** if a
fifth door-specific mismatch ever appears, that is evidence the map is becoming a door-aware
table by accretion, and the honest move is then to rekey the tables door-aware — justified by a
real count, not a hypothesis. Do not add a fifth `SIBLING` entry without a fifth row in the spec
table first (the source comment says the same).

**(c) `watch --next --json`'s `reply` field has no butler-free door, so the grammar gate cannot
harvest it.** `printWake` builds `reply` from `wakeContextFromFile(...).reply`
([`src/index.ts:83-105`](../../../tools/zettel-cli/src/index.ts)), and nothing else prints that
exact value: `watch` refuses to start without `--butler <url>`, and once a butler is set
`runWatch` takes its wakes from the butler's SSE stream rather than the filesystem feed, so there
is no butler-free path to a live wake to harvest from. `test/handle-grammar.test.ts`'s header
names this precisely: the field's *form* (a bare handle) is covered by the matrix, because bare
is what `react` and `retract` print and every slot is already exercised against that form — but
that `printWake` specifically still emits that form is a measurement this file cannot make, not a
claim it does. Closing it needs a deterministic butler stub; a follow-up, not a silent hole.

**(d) `wakeContextFromFile` recognises only a reply's ops, never the thread-creation op.**
[`src/index.ts:83-105`](../../../tools/zettel-cli/src/index.ts) sets `reply` from any op whose
inserted content contains a `marker` run, and sets `thread` only by matching an op's island id
against an already-known thread handle. A lone `zettel comment` call writes ops that mint a *new*
thread (an island) and its opening reply's marker in the same transaction file, and this function
has no way to prefer one new thing over the other — which of the two counts as "the wake file" is
therefore filesystem-order-dependent for that specific case. **No shipped path hits it today**:
watch's dispatch always supplies a reply-bearing file (a comment made by someone else's live
mention always lands as a reply the mentioned seat is answering, not as the mentioning seat's own
freshly-opened thread). Pre-existing behaviour, found during this slice while auditing
`wakeContextFromFile`'s two call sites — not introduced by it, and not fixed by it.

**(e) Two places where this slice's own plan was wrong, and the shipped code is right.** Recorded
so the archive does not read as if the plan predicted everything:

- The plan's Task 4 snippet for `read --thread`'s reply-handle courtesy was silent — it showed
  only `console.log(renderThread(target.thread))`, with no announcement. The law (stated in this
  same spec, and in the plan's own Global Constraints) requires every courtesy to be announced.
  The shipped code corrects this: `read --thread` given a reply handle prints an explicit notice
  to **stderr** — `read --thread: reply=<handle> is a courtesy — reading its owning
  thread=<handle>` — never to stdout, because `read`'s stdout *is* the document (a reader pipes it
  to a file), the same reasoning ADR 021 already applies to the markdown exit's
  unrepresentable-content notice a few lines below it in `cmdRead`.
- The plan's file table (`## File structure`) does not list `src/structured-writes.ts`. Review
  found it needed conversion anyway: `append --before/--after` is a handle-taking slot like any
  other, and shipping the slice without routing it through the one resolver would have left one
  more unconverted door for the class of bug this slice exists to close. It was added and
  converted in review rounds 2-3 (`bca40a7`, `0b6bb9d`), not in the original task breakdown.

**(f) `retract --replace-with` remains the separate conversation the spec already named,
unprejudged by this slice.** See "Deliberate exclusions" above — nothing in Task 8's acceptance
walk or reproduction bears on it, and this follow-up changes nothing about that scoping.

## The whole-branch review found two silent-success paths in `react`, and they are closed (2026-08-11)

Read as one diff rather than commit by commit, the branch showed a residue its own gate could not
see: **the arity change that bought `react`'s three-argument form removed the arity check that had
been standing behind it.** Both paths were in the strikeable feature; both reported success; one of
them wrote into an append-only record. Recorded here because the section above, written at Task 8,
reads as if that change left no residue.

**(g) `react` swallowed a handle as an emoji and wrote it into the record.** With the emoji last,
`zettel react <dir> <thread> reply=<handle>` is a well-formed three-argument call: the target slid
into the emoji slot, and an emoji is validated neither in the CLI nor in `island-comment`, so the
literal string `reply=20.anVsaWFu` became a permanent reaction chip — reported as
`reacted reply=20.anVsaWFu on 9.anVsaWFu`, exit 0, recoverable only by `--off` with the same
literal string. **On `main` this exact argv hit `usage()` and wrote nothing.** That is this slice's
own named failure class — a success message as the receipt — reintroduced by the slice.
**Closed:** the three-argument branch of `cmdReact` ([`src/index.ts`](../../../tools/zettel-cli/src/index.ts))
now resolves the emoji argument through the same resolver every other slot uses, and refuses
*before any write* when it names a BLOCK, THREAD or REPLY, showing both forms.

**(h) `react`'s four-argument form accepted a target from another thread.** The second positional
was resolved but never checked against the first, so `react <dir> <thread-A> reply=<beat-of-B> 🎯`
wrote a reaction against a thread that does not contain its target: it renders nowhere, and the
caller is told it worked. `retract`'s two-positional form got exactly this check during this slice;
`react`'s own help already promised it ("name the thread first and a separate target **within
it**"), so the code contradicted the documented behaviour. **Closed:** the target's owner (its
thread, or itself when it *is* a thread) must equal the first positional, and the refusal names
where the target actually lives plus the command that works — the same shape as `retract`'s. The
documented `target == thread` case is unaffected and is pinned by its own test.

Attribution, stated precisely: the BARE-handle spelling of (h) is older than this branch. What the
branch changed is that the LABELLED spelling — the exact spelling this slice exists to make work —
went from a loud refusal to a silent false success.

**Where the tests live, and why there.** Both went into
[`test/resolve-react-grain.test.ts`](../../../tools/zettel-cli/test/resolve-react-grain.test.ts),
alongside `react`'s other arity rules, rather than into the 47-cell matrix. The matrix varies the
SPELLING of a handle across every slot; neither of these is a spelling — one OMITS an argument, the
other varies `react`'s FIRST positional — so neither is a cell that matrix can hold, and adding
them there would have made its shape mean two things. Five tests, asserting on RECORD STATE (the
whole record's reaction rendering, before and after) rather than on exit codes: four refusals, each
run against BOTH the bare and the labelled spelling, and one positive test pinning the documented
`target == thread` case so the two containment refusals cannot be satisfied by refusing
everything. Each guard was then mutated away: deleting the emoji-slot
guard reds exactly the two omission tests, on "accepted an argv it must refuse"; deleting the
containment check reds exactly the two cross-thread tests; nothing else moves in either case.

**(i) The refusal's sibling clause had no sentence terminator, and the gate could not see it.**
`'…--handles' prints one for every block Try 'zettel read <dir> --thread 27.x' instead.` — one
run-on, because `requireHandle`'s base ended in a `PRINTED_BY` fragment and the R9 clause was
joined with a bare space. Task 4 had patched the SYMPTOM downstream in `src/structured-writes.ts`
with an `endsWith(".")` test; the base sentence is now terminated at the source and that local
patch is deleted. The gate was blind because it asserted the sentence and the clause with two
independent `.includes()` calls, which cannot see what sits between them; it now asserts
`". " + clause`, and reverting the terminator reds exactly the five sibling cells.

## Carried follow-ups (final fix wave, 2026-08-11)

Recorded here because the ledger they were first written in is deleted at the end of this process.

**(j) Five copies of a dead type-narrowing throw.** `src/index.ts` at `requireBodyBlock` (:72-73),
`cmdRead --thread` (:199-200), `cmdReply` (:477-478) and `cmdRetract`'s two-positional form
(:616-617), plus `src/structured-writes.ts:330-331`, each re-check a grain that `requireHandle`'s
`accept` has already enforced, solely because the return type does not depend on `accept`. A
generic signature — `requireHandle<K extends HandleKind>(…, { accept: readonly K[] }):
Extract<Resolved, { kind: K }>` — deletes all five. Five spellings of one fact, in the slice whose
thesis is that two spellings of one fact is a defect.

**(k) The R9 revisit trigger counts the wrong population.** (b) above says "a fifth door-specific
mismatch ⇒ rekey door-aware", and counts `SIBLING`'s entries — but two door-specific refusals
already live OUTSIDE that map, hand-written in `src/index.ts`: `react`'s four-argument reply-first
refusal, and `retract`'s cross-thread refusal (now three, with (h)'s). The guard is real; its
accounting is evadable by writing the message in `index.ts` instead of the map.

**(l) Three dialects of the courtesy announcement.** `resolve` normalises to `via reply=<handle>`,
`reply` echoes the caller's raw spelling, and `read --thread` uses a third shape on stderr. The
law requires the announcement; it does not yet fix its form.

**(m) `resolve --help` and `read --help` never mention the reply-handle courtesy**, though
`retract` and `react` both had their verb prose updated in this slice. The two doors that most
need it — a reply handle is *only* a courtesy there — are the two that do not say so.

**(n) `react`'s FOUR-argument form still writes a handle into the record as an emoji.** (g) closed
the three-argument form's emoji slot. The four-argument form's was left alone, and it is open
today:

```
$ zettel react <dir> 9.anVsaWFu 9.anVsaWFu reply=20.anVsaWFu
reacted reply=20.anVsaWFu on 9.anVsaWFu as julian
[exit 0]

$ zettel read <dir> --comments
● “Anchor.”  thread=9.anVsaWFu  reply=20.anVsaWFu1
```

The chip `reply=20.anVsaWFu1` is the handle string, permanent in an append-only record, removable
only by `--off` with the same literal string. **Same failure class as (g)** — a handle written as
an emoji, reported as a success — reached through the other arity.

**Pre-existing, not a residue of this slice's arity change.** Verified against `main`'s `cmdReact`,
which passes both `target` and `emoji` to `c.react()` raw and unvalidated: the four-argument form
has never checked either one, so this argv behaved identically before the branch existed. That is
the opposite of (g), whose whole weight was that `main` refused the argv and the branch did not.

**The fix is one line**: put the four-argument form's emoji argument through `resolveHandle` the
way (g) already does for the three-argument form, and refuse before the write. It was left out of
the fix wave because the wave's mandate named the branch-introduced regressions and instructed that
a further defect be reported rather than folded in — **not** because writing a handle into a record
as an emoji is acceptable in one arity and not the other.

**The root the guard works around: emoji are validated nowhere.** Neither the CLI nor
`@zettel/island-comment` constrains the reaction string, so *any* argument in that slot is written
verbatim. `resolveHandle` in the emoji slot is a guard against the one wrong value we can name, not
a definition of what an emoji is. Whoever takes emoji validation as its own change subsumes both
(g)'s guard and this one.
