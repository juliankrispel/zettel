# A reply's handle is the hardest one to get, and the verbs disagree on how to spell it

*Reported 2026-08-11 by a guest agent, in the round after multi-beat replies landed
(`51a4b57`). Two claims about reply-handling, plus one design observation about editing a
comment. Verified against `main` at `2f3ed03` by reproduction, transcript at the foot of this
file.*

***FIXED on branch `claude/one-handle-grammar` (2026-08-11), except where named below.** All five
measured defects in the reproduction transcript are closed and the whole-branch review could not
break them: one resolver (`tools/zettel-cli/src/handles.ts`) answers "what is this string?" for
every verb, the handle's grain governs where a verb acts on both grains, `resolve` and
`read --thread` announce the reply-handle courtesy instead of taking it silently, `find` emits one
row per matching beat under that beat's own `reply=` handle, and no refusal anywhere reaches a user
with `parsePositionId`. The gate is `tools/zettel-cli/test/handle-grammar.test.ts`: every handle
form* as printed *× every handle-taking slot, 14 slots × 3 grains plus 5 structural tests, with the
verb population derived from `VERBS` so a new handle-taking verb cannot be added without a row. The
final whole-branch review found two silent-success paths the arity change had opened in `react`
(a handle swallowed as an emoji and written into the record; a four-argument target from another
thread) — both closed in the same wave, both pinned by state-asserting tests in
`test/resolve-react-grain.test.ts`.*

***Still open, and named rather than left silent:** `watch --next --json`'s `reply` field has no
butler-free door, so the grammar gate cannot harvest it — its* form *is covered, that `printWake`
still emits that form is not. Closing it needs a deterministic butler stub. That and the other
carried residues are recorded in
[`docs/superpowers/specs/2026-08-11-one-handle-grammar-design.md`](superpowers/specs/2026-08-11-one-handle-grammar-design.md)
§ Follow-ups (c) and (j)-(m). The third field-report item — editing a comment in place — was a
design observation, not a defect, and is untouched by this slice.*

---

## The field report, verbatim

> 1. Finding my own reply's handle was the hardest handle-hunt yet — `find` returns only the
>    thread handle, `read --handles` doesn't list thread replies, so I ended up grepping raw
>    txn JSON for the marker id. A `zettel read --threads <thread-handle>` that lists replies
>    with handles (or `find --replies`) would make the retract-and-replace flow first-class.
> 2. Handle grammar is inconsistent between verbs: `watch` emits `reply=14461…` and `answer`
>    accepts that form, but `retract` rejected `reply=` with a parser error and wanted the
>    bare handle as a positional. Same identifier, two spellings — an agent has to learn
>    per-verb dialects.
>
> Also worth saying: retract-then-reanswer as the only edit mechanism for comments is
> defensible (attribution stays honest, history complete), but it means the "edited" version
> is a new leaf at the thread's end rather than in-place — fine for last-reply edits like this
> one, awkward if you ever want to fix an early reply in a long thread.

## Claim 1 — `find` holds the reply handle and throws it away

Half-true as stated, and the true half is worse than reported.

**The requested door already exists.** `zettel read <dir> --thread <thread-handle>` prints the
whole conversation with `reply=` on every line, and so does `--comments`
([`src/reading.ts:202`](../tools/zettel-cli/src/reading.ts)). `--handles` genuinely does not
list replies, and should not — it is the *block* door, and `comment` is its consumer. So the
grep through raw txn JSON was avoidable in one hop.

**But `find` is what made that hop necessary, and it is a real defect.** When the match is in
a reply, `find` has `reply.handle` in the local variable it just matched against and pushes
`thread=<thread>` instead ([`src/find.ts:48`](../tools/zettel-cli/src/find.ts)):

```ts
const reply = thread.replies.find((candidate) =>
  foldWhitespace(candidate.text).toLocaleLowerCase().includes(needle));
if (reply === undefined) continue;
results.push({
  handle: `thread=${thread.handle}`,   // ← reply.handle is right there, and discarded
  kind: "thread",
  snippet: snippetAround(`${reply.author}: ${reply.text}`, query),
});
```

Two consequences, both measured:

- **The handle names a coarser thing than the snippet.** The row shows you a reply and hands
  you its thread. Every other `find` row is addressable at the granularity it displays.
- **`.find()`, not `.filter()` — one row per thread, and it is the *oldest* match.** Search
  for a phrase you know is in the reply you just wrote and you get a snippet of somebody
  else's earlier reply, under a handle that is neither. Reproduced below with two matching
  replies in one thread.

That second point is newly load-bearing: multi-beat replies (`51a4b57`) deliberately multiply
replies per thread, so the case where one thread holds several matches is now the normal case,
not the corner. The feature that makes `find`'s collapse routine rather than rare shipped the day before
the report.

## Claim 2 — the reply slot does not speak the reply grammar

True, and the parser error the guest saw is an internal one leaking through the door.

The help page states the contract plainly ([`src/help.ts:353`](../tools/zettel-cli/src/help.ts)):

> `'zettel read <dir> --comments'` prints THREAD-HANDLEs as `thread=…` and reply handles as
> `reply=…` … **Copy the labeled value verbatim — it is the whole argument.**

Measured against that promise:

| verb | thread slot: `thread=X` | thread slot: a *reply* handle | reply/target slot: `reply=X` |
|---|---|---|---|
| `reply`   | accepted | **accepted** — resolves to the thread | n/a |
| `answer`  | accepted | **accepted** — resolves to the thread | n/a |
| `resolve` | accepted | ✗ `thread handle not found: <reply>` | n/a |
| `retract` | accepted | ✗ `thread handle not found: <reply>` | ✗ `parsePositionId: non-digit-start token is a reserved/unknown format` |
| `react`   | accepted | ✗ `thread handle not found: <reply>` | ✗ same `parsePositionId` error |

Three separate spellings of the same identifier, none of them announced.

### The mechanism

There are two resolvers, and which one a verb gets is uncorrelated with what its argument means.

- [`src/reading.ts:131`](../tools/zettel-cli/src/reading.ts) — `unlabeledHandle` strips a
  `thread=` / `reply=` / `block=` label. Every verb that calls it tolerates the labelled form.
- [`src/reading.ts:216`](../tools/zettel-cli/src/reading.ts) — `resolveThread` searches thread
  handles **and reply handles**, returning the containing thread. `cmdReply`
  ([`index.ts:474`](../tools/zettel-cli/src/index.ts)) and `cmdAnswer`
  ([`index.ts:496`](../tools/zettel-cli/src/index.ts)) use it. Hence the two accepting rows.
- [`src/reading.ts:225`](../tools/zettel-cli/src/reading.ts) — `threadHandleExists` matches
  thread handles only. `requireThreadHandle` ([`index.ts:82`](../tools/zettel-cli/src/index.ts))
  is built on it, and `cmdResolve`, `cmdRetract` and `cmdReact` are built on *that*. Hence the
  three refusing rows.

The `parsePositionId` error is a fourth path: the second positional never passes through any
resolver at all. `cmdRetract` ([`index.ts:550`](../tools/zettel-cli/src/index.ts)) hands it
straight to the model —

```ts
const file = reply ? c.retractReply(targetThread, reply, Date.now()) : c.retractThread(...);
```

— and `cmdReact` does the same at [`index.ts:543`](../tools/zettel-cli/src/index.ts). So the
user sees a parser's private vocabulary ("non-digit-start token", "reserved/unknown format")
for what is, at the door, a one-word grammar mismatch. This is the same shape as the errors
that door already knows how to write well: `blockAsThreadError` and `threadAsBlockError`
([`index.ts:70`, `:76`](../tools/zettel-cli/src/index.ts)) both catch a wrong-kind handle and
name the verb that *would* accept it.

### The hazard in the obvious fix

Making `requireThreadHandle` fall back to `resolveThread` would fix `resolve`, and would make
`zettel retract <dir> reply=X` **retract the entire thread** — silently, with a success
message, because `retract`'s reply argument is optional and the reply handle would have been
consumed by the thread slot. A guest hunting their own reply's handle in order to retract it
is precisely the person who would type that.

So the reply handle in `retract`'s first slot must mean *retract that reply*, not *retract its
thread*. The identifier already carries its kind; the door should read it.

## The third note — an edit lands at the end, not in place

Not a defect; recorded because it is a real property of the design and the guest is right
about where it bites.

Retract-then-reanswer keeps attribution honest and history complete, which is the point. The
cost is that the corrected text becomes a new leaf at the thread's tail. For the last reply in
a thread that reads as an edit. For an early reply in a long thread, the retraction and its
replacement are separated by everything said in between, and a reader arriving later has to
reconstruct the pairing.

Nothing to decide here yet. Worth noting that the retraction op knows which reply it retires
and the replacement does not name it — a `retract --replace-with` that filed both as one
transaction, or a rendering that showed a retracted reply with its successor inline, would
close the gap without touching the append-only covenant. Adjacent in spirit to
[ADR 019](decisions/019-retirement-by-name.md), where a `remove` naming the op it retires was
what made retirement legible.

## What would close claims 1 and 2

- **`find` returns the handle for the thing it displays.** A reply match yields
  `reply=<reply-handle>` with `kind: "reply"`, and **one row per matching reply**, not one per
  thread. The thread handle stays reachable — a `reply=` handle is accepted by `reply` and
  `answer` today, and by the rest once the second bullet lands.
- **One handle grammar, all verbs.** Every handle-taking slot accepts the labelled form, and
  every slot that names a conversation position resolves a reply handle **to the right
  granularity for that verb** — for `retract`, the reply itself; for `resolve`, its thread.
  No slot passes an unresolved string to `parsePositionId`.
- **Refusals name the door that works**, in the existing `blockAsThreadError` idiom, rather
  than surfacing the position parser's vocabulary.
- **Gate:** a test that asserts the dialect table above is uniform — same handle, every verb,
  same acceptance — so the next verb added inherits the grammar instead of choosing one.

## Reproduction

Built from `main` at `2f3ed03` (`node tools/zettel-cli/build.mjs`) against a fresh
record: one block, one thread, one three-beat reply of which **two beats contain "narwhals"**.
Verbatim, in order, `$ZETTEL_AGENT=cc/cli-feedback`, record path shortened to `r.zettel`:

```
$ zettel find r.zettel "narwhals"
thread=27.Y2MvY2xpLWZlZWRiYWNr	thread	cc/cli-feedback: Beat two: narwhals.

$ zettel read r.zettel --thread 27.Y2MvY2xpLWZlZWRiYWNr
● “The argument begins here.”  thread=27.Y2MvY2xpLWZlZWRiYWNr
    cc/cli-feedback: Is this the strongest form?   reply=30.Y2MvY2xpLWZlZWRiYWNr
    cc/cli-feedback: Beat one: zebras.   reply=58.Y2MvY2xpLWZlZWRiYWNr
    cc/cli-feedback: Beat two: narwhals.   reply=76.Y2MvY2xpLWZlZWRiYWNr
    cc/cli-feedback: Beat three: narwhals again.   reply=96.Y2MvY2xpLWZlZWRiYWNr

$ zettel retract r.zettel reply=96.Y2MvY2xpLWZlZWRiYWNr
zettel: thread handle not found: 96.Y2MvY2xpLWZlZWRiYWNr

$ zettel retract r.zettel 96.Y2MvY2xpLWZlZWRiYWNr
zettel: thread handle not found: 96.Y2MvY2xpLWZlZWRiYWNr

$ zettel retract r.zettel thread=27.Y2MvY2xpLWZlZWRiYWNr reply=96.Y2MvY2xpLWZlZWRiYWNr
zettel: parsePositionId: non-digit-start token is a reserved/unknown format: "reply=96.Y2MvY2xpLWZlZWRiYWNr"

$ zettel react r.zettel thread=27.Y2MvY2xpLWZlZWRiYWNr reply=96.Y2MvY2xpLWZlZWRiYWNr 👍
zettel: parsePositionId: non-digit-start token is a reserved/unknown format: "reply=96.Y2MvY2xpLWZlZWRiYWNr"

$ zettel resolve r.zettel reply=96.Y2MvY2xpLWZlZWRiYWNr
zettel: thread handle not found: 96.Y2MvY2xpLWZlZWRiYWNr

$ zettel reply r.zettel reply=96.Y2MvY2xpLWZlZWRiYWNr "via a reply handle"
replied to 27.Y2MvY2xpLWZlZWRiYWNr via reply=96.Y2MvY2xpLWZlZWRiYWNr as cc/cli-feedback

$ zettel answer r.zettel reply=96.Y2MvY2xpLWZlZWRiYWNr "answered via reply handle"
answered reply=96.Y2MvY2xpLWZlZWRiYWNr in 27.Y2MvY2xpLWZlZWRiYWNr as cc/cli-feedback
```

`find` shows the *older* of the two matching replies, as one row, under a handle that names
neither of them. The reply handles it omits are one command away in `--thread`, which is the
hop the report had to discover by grepping transaction JSON.

**One caveat on the guest's own transcript:** the globally installed `zettel` at the time of
the report predated `51a4b57`, so its `reply` did not split beats. Nothing in these two claims
depends on that — `find`, `retract`, `react` and `resolve` are untouched by the multi-beat
change.
