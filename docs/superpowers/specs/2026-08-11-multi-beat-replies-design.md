# Multi-beat replies

**Date:** 2026-08-11
**Status:** accepted
**Scope:** `tools/zettel-cli` only. No `packages/**` or `tools/collab-proto` changes.

## Problem

Agent replies with depth arrive as a wall of text: one `reply=` block holding
four points. It is slow to read and — the sharper cost — impossible to answer at
its address. You cannot respond to the third point without addressing all four.

This is not a brevity problem. The depth is wanted. The *unit* is wrong.

## Why the door, not the prose

The record already permits several replies to one thread; an agent can call
`zettel reply` four times today. It does not, because four beats cost four
process invocations and the signature — `reply <dir> <thread> <markdown>` —
implies a reply is one blob. Agents write the shape the interface implies.

Prose asking for shorter replies is a guard, and it degrades exactly when walls
of text happen: long context, agent in a hurry. Changing what the door accepts
makes the house grain the path of least resistance instead of a discipline.

The grain itself was decided by the model long before this question: the margin
is a conversation surface, a conversation is turns, a turn is one point, and
every sentence in the record carries its own name so it can be answered at its
address. A slab in one reply is the CLI-shaped anomaly in a product whose thesis
is separately-addressable units.

## Design

**Door.** `reply` and `answer` split their `<markdown>` argument on separator
lines, writing one reply per beat from a single invocation.

- A **separator** is a source line matching `/^---[ \t]*$/` — exactly three
  hyphens, optional trailing whitespace, no leading whitespace.
- **No separator ⇒ one reply**, byte-identical to today. This is the default and
  it is not deprecated. The opinion ships as an affordance, not a mandate.
- Empty beats — a separator adjacent to another, or leading/trailing — are
  dropped, never written as blank replies.
- All beats are written, or none are: beats are parsed and validated before the
  first `writeTxn`.

**Guard.** The splitter does not split inside a fenced code block. A code block
is one beat by nature. Fence state is tracked with the parser's *own* fence
test, borrowed from `BLOCK_START_CONSTRUCTS` (`@zettel/markdown`) rather than
re-spelled — two spellings of one fact is the defect class this codebase already
refuses, and a splitter that disagreed with the parser about where a fence ends
would cut a code block in half.

If the `fence` construct is ever absent from that list, the splitter throws at
load. It must not degrade to "never in a fence", which would corrupt code
blocks silently. Absence refuses; it never substitutes.

**No blockquote guard is needed.** `QUOTE_RE` is `/^>\s?(.*)$/`, so every line
inside a blockquote carries its `>` prefix and can never equal `---`. The guard
falls out of the separator's shape:

```
"> a\n> ---\n> b"              => [blockquote "a --- b"]   separator never matches
"```js\ncode\n---\nmore\n```"  => [code "code\n---\nmore"] bare line, needs the guard
```

**Prose.** Two places where prose already lives — the `bootstrap.ts` AGENTS.md
block and `reply`/`answer` `--help`: a reply is a turn; deep answers arrive as
several turns; each can be answered separately. The weakest lever alone, correct
as narration of the door's new shape.

**Stored:** nothing.

## Mechanic

`Client.reply()` routes through `commit()`, which owns seq and counter
allocation. N beats is a loop over one `Client` instance: N transactions, N txn
files, N SSE frames. A peer watching the live pane sees the answer land beat by
beat.

Pacing is therefore not built. It falls out of the grain.

## Deliberate exclusions

**`comment` does not split.** Its markdown opens a thread, and a thread-opener
is the question being asked — one point by construction. An agent wanting beats
opens the thread, then replies.

**The per-seat pacing facet is deferred**, because steering already persists
where this product puts things: `AGENTS.md` is the repo-wide grain, a record's
standing-law block is per-record (`docs/margin.zettel` runs this mechanism
today), and a thread reply is per-conversation — all read by the next session,
because reading the record is what a session does first. Steering re-litigates
today only because it is said in chat, which evaporates.

*Admission trigger:* the first real case of two collaborators in one record
whose pacing needs genuinely conflict beyond what those three can hold. A
per-seat facet is a new kind of thing in a frozen append-only store; until that
case exists, the storage design was never owed.

## Accepted behaviour change

`a\n---\nb`, with no blank lines, currently lazy-joins into a single paragraph
`a --- b`. Splitting happens on source before parsing, so it becomes two beats.
Accepted: inline em-dash prose is written `a — b`, not parked alone on a line,
and the joined paragraph is not a thing anyone wants.

## Acceptance walk

1. A deep answer through the new door writes N replies from one invocation.
2. `zettel read <dir> --comments` shows N `reply=` handles where today it shows
   one slab.
3. Each beat carries its own handle: `zettel reply <dir> <beat-3-handle>`
   answers beat 3 alone.
4. A fenced code block containing a `---` line round-trips as one beat.
5. Markdown with no separator is written exactly as today.
