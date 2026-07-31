# ADR 020 — A reply boundary is a `reply` marker, or a change of agent

**Status:** **Implemented 2026-07-31** (Task 10 of the M2 conversation-surface milestone, branch
`claude/m2-conversation`; commits `66372df`, `868bfb0`, `084cf55`). Ruled by Julian: the reader
fix stays in M2 rather than being deferred, because M2 exists to end exactly the disease this
found — two readers of one record disagreeing about what it says.

## Context (one paragraph)

`readThreads`/`readReplies` (`packages/marginalia/src/comments.ts`) groups a thread's body slot
into replies by walking its runs and starting a new `Reply` on a marker typed `REPLY_FIRST`
(`"reply"`); everything else is a continuation of the currently-open reply. The live record holds
four threads (`0.julian`, `133.julian`, `328.julian`, `379.julian`) whose reply blocks were
authored before that marker-type distinction existed and carry `REPLY_CONT` (`"paragraph"`) on
every block, boundary included. Keying the boundary on marker type alone made these twelve
conversational turns invisible to `readThreads` — not merely uncounted, but silently absent, with
no `deleted` flag and no error, in a record whose whole premise is attributed, append-only
authorship. A first fix (opening a reply whenever none was open) recovered the turns but then let
every later marker fold into that one reply regardless of author, crediting a second speaker's
words to the first. Fixing that properly is this decision.

## Decision

> **A reply boundary is a `reply` marker, or a change of agent.**

`opensNewReply(marker, openAuthor)` returns true — and a NEW `Reply` starts — when any of:

1. The marker is typed `REPLY_FIRST` (the shape every current builder mints).
2. No reply is currently open (`openAuthor === null`) — a continuation cannot legally be the
   first thing in a slot.
3. The marker's minting agent differs from the reply already open.

Arm 3 is the new clause. It is safe by construction, not by convention:

**(a) Structural justification.** An `Allocator` (`packages/model/src/ids.ts`) closes over one
`agent` at creation — `createAllocator(agent, start)` returns `alloc: (n) => ... pid(agent,
next++)`, and nothing in its interface can mint under a different agent from the same instance.
`buildReply` and `buildReplyRich` (`comments.ts`) each take exactly one `(agent, alloc)` pair for
the whole call and mint every block of one reply through that one allocator. A cross-agent
continuation is therefore **unconstructible** by any builder in this repo — there is no code path,
loop, or branch in either function that could produce one — which is why arm 3 can never fire
against a reply either builder actually produced: the condition it detects (a within-reply agent
change) has no legitimate cause.

**(b) Corpus sufficiency, stated as a fact about this corpus, not a guarantee.** All four legacy
threads alternate authors turn by turn — no thread has two *consecutive* blocks by the same agent
(verified directly against the txn payloads: `tools/newsprint/web/specimen.test.ts`, "fact about
the corpus" test). That is why arm 3 is **sufficient** to separate every legacy reply in this
specific record, not merely an improvement. It would not be sufficient in general: a legacy
same-agent multi-paragraph reply — if one existed — would be unrecoverable from marker type and
agent alone, because nothing would distinguish its continuation blocks from a second reply
arriving right after from the same author. This record never presents that shape; a different one
might, and would need a different signal (there isn't one available from marker type + agent
alone).

**(c) The consumer list**, so this convention lives in one place instead of being rediscovered
against the fixture's bytes:

- `buildReply`, `buildReplyRich` (`comments.ts`) — writers. Unaffected: each mints one reply
  under one agent, so arm 3 is a no-op for anything either produces (proven by construction,
  `packages/marginalia/src/reply-boundary.test.ts`).
- `readReplies` (`comments.ts`) — the reader `readThreads` exposes. Calls `opensNewReply` to
  decide where one `Reply` ends and the next begins.
- `replyBlockRange` (`comments.ts`) — backs `buildRetractReply`, which backs `zettel retract
  <dir> <thread> [reply]` (`tools/zettel-cli/src/index.ts`). Calls the same `opensNewReply`
  twice: once to confirm a retract target actually opens a reply (refusing a continuation
  block's id, rather than silently truncating a reply out from under its author — a write-side
  instance of the identical disease), and once, as before, to find where that reply ends.
- `commentsText` (`tools/zettel-cli/src/index.ts`) — the CLI's `--comments` printer. Does not
  call `opensNewReply` directly; it walks the `Reply[]` `readThreads` already grouped. Named here
  because it is the second reader the milestone's own thesis is about, and its agreement with
  `readThreads` is now a standing gate (`tools/zettel-cli/test/reader-cli-agreement.test.ts`) —
  see the Gates section below for precisely what that gate does and does not catch, since both
  readers share this same `opensNewReply`/`readReplies` call underneath.
- `zettel summon`'s guest briefing (`tools/zettel-cli/src/summon.ts`) — reads a thread's
  `anchorText` via `readThreads`, not its replies, but is named because it is exactly the kind of
  consumer a silently-empty `replies` array could brief a guest agent wrongly from, without this
  fix.
- `readMarginalia` (`packages/marginalia/src/annotations.ts:107`) — the unified comment+gloss
  reader the homepage rail and panel read through. Maps `readThreads`' output straight into its
  `Annotation` union, replies included, so it changes in the correct direction here too: the same
  twelve turns that were invisible to `readThreads` were invisible through this consumer as well,
  and are now recovered.
- `Client.threads()` (`tools/collab-proto/src/client-core.ts:172`) — `readThreads(this.store.
  getDoc())` verbatim; every caller of the headless collab-proto `Client` (including its own
  tests) sees the recovered turns for the same reason.
- `tools/collab-proto/web/seam-demo.ts` (lines 186, 271, 319) — the ADR 017 mount-transaction-
  seam acceptance page, a SECOND, independent printer from `readThreads` (rail + appendix +
  panel, distinct from `zettel read --comments`). Named as the most on-topic of these three: it
  renders replies with their own bylines, the exact shape the milestone's own thesis (two readers
  of one record disagreeing) is about, and until this fix it silently agreed with `readThreads`
  on the wrong, smaller number rather than disagreeing with it.

## What this deliberately does not do

- **It does not rewrite history.** The four legacy threads' blocks stay typed `REPLY_CONT`
  forever — this is a *reading* accommodation, not a migration that re-mints markers as
  `REPLY_FIRST`. Append-only applies to meanings too (ADR 019's own phrase): the record's bytes
  are untouched; only how they are grouped into `Reply` objects changed.
- **It does not make every possible legacy shape readable.** A same-agent legacy multi-paragraph
  reply — one this corpus does not contain — has no signal to recover under this rule (see (b)).
  If a future record needs that, it needs a different mechanism, not a wider version of this one.
- **It does not add a new op kind, a new island prop, or a new marker type.** The fix is entirely
  in how the two existing marker types (`REPLY_FIRST`, `REPLY_CONT`) and the existing `id.agent`
  field are read; the wire format is unchanged.
- **It does not retroactively distinguish a legacy reply's OWN internal paragraph breaks from
  authorship boundaries.** A same-agent multi-paragraph legacy reply, were one found, would still
  read as one `Reply` with multiple blocks (correct) — arm 3 only ever fires on an agent change,
  never on a same-agent paragraph break, by design.

## Gates

- `packages/marginalia/src/reply-boundary.test.ts` — well-formed multi-agent and multi-paragraph
  threads built through the real builders are unaffected (proven by construction); a hand-built
  legacy two-agent shape reads with correct authors; retract refuses a continuation-block id,
  loudly, instead of silently truncating a reply (proven red first against the pre-fix code both
  times).
- `tools/newsprint/web/specimen.test.ts` — the real record's four legacy threads read with correct
  per-turn authorship, checked two ways: against hand-derived expectations (thread 379, rendered
  through both `readThreads` and the pane's bylines) and against authors decoded straight from the
  raw txn payloads, independent of every reader under test (all four threads, "corpus" test).
- `tools/zettel-cli/test/reader-cli-agreement.test.ts` — the CLI's own `--comments` printer and a
  direct `readThreads` call agree on turn counts and bylines for all four legacy threads. **Stated
  precisely, because this is the sentence the milestone is named for and the one most likely to be
  quoted without its caveat:** `commentsText` calls `readThreads` directly, and this gate's
  "direct" side calls the same `readThreads` from the same workspace source — so the two paths
  share `opensNewReply`/`readReplies` underneath. This gate therefore catches the two readers
  **DIVERGING** — a second printer that stops going through `readThreads`, a stale copied-out
  version of the grouping logic, or (proven red, see the round-2/owner's-conditions report) a
  **materialization difference** (one side seeing a different, e.g. stale, txn set than the
  other). It does **not** and **cannot** catch the two readers **regressing TOGETHER**: a defect
  reintroduced inside `opensNewReply`/`readReplies` itself would make both sides wrong in the same
  way, and they would still agree. That failure class — the one round 1 actually was — is what the
  corpus test in `specimen.test.ts` catches instead, because its ground truth is decoded from raw
  transaction JSON and shares no code with either reader. The two gates are a pair, not
  redundant: one covers divergence, the other covers shared regression, and neither substitutes
  for the other.
