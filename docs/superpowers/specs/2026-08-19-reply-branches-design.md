# Reply branches — threads within threads, the branch is the address

- **Date:** 2026-08-19
- **Status:** APPROVED 2026-08-19 by advisor ruling (§12) — two pins carried as gate clauses
  (folded into §7.2 and B-G6), all five §11 questions answered. Proceed to plan.
- **Owner ruling:** Julian, 2026-08-12, recorded in `docs/margin.zettel` § "Branches - threads
  within threads, and the address they create"
- **Roadmap row:** `docs/roadmap.zettel` § "Branches - the branch is the address"
- **Author seat:** cc/reply-branches-spec

---

## 0 · Sequencing — the gates, verified rather than inherited

The roadmap row says *"Sequenced after the gboard slice closes."* Verified 2026-08-19, and the
gate is stale in both directions:

- **The gboard code slice is closed and merged.** Branch `gboard-composition` merged to `main`
  via PR #145 (`02da8c77`); the inverter (`packages/view-dom/src/invert.ts`) is on main. What
  remains of row 35 is the **device pass**, which the owner tabled on 2026-08-12 — runsheet
  ready (`docs/gboard-device-runsheet.md`), trigger armed (first real pass with nonzero purified
  `escapes()`), requiring Julian's phone. Reading the gate as "wait for the device pass" would
  block branches indefinitely on an owner-tabled ten-minute manual task. Do not.
- **The gate was superseded anyway.** The 2026-08-15 decision (`docs/threads-leave-the-sequence.zettel`,
  restated in the roadmap's "Threads leave the sequence" section) re-sequenced branches behind
  the unplaced-islands inversion: *"BEFORE branches — branches waits for this."* That is the
  binding gate, and it is **satisfied on local main**: the inversion merged 2026-08-19 as
  `e44943cf` (spec `2026-08-18-unplaced-islands-design.md`, CLI 0.32.0). The remote decision for
  PR #147 (spec+plan only) is still open — a publishing question, not a sequencing one.

**Which claims of this spec depend on the inversion's shape** (enumerated so a revert or a
remote-side divergence makes the blast radius readable):

1. §3's derivation reads replies through `readReplies` over a thread's `body` slot resolved via
   the `findIsland`/`requireIsland` seam (inversion §2). If the seam unlands, the derivation
   still works — it never touches placement — but the builder-refusal guarantees in §5 lose
   their footing.
2. §6's both-forms parity gate needs the `island-file` op (inversion §1.2) to construct an
   unplaced fixture at all. Without the inversion there is only one form and the gate collapses
   to its placed arm.
3. §4's dangling-arm state table distinguishes "retracted" for unplaced threads via
   `retiredSet`/retirement-by-name (inversion §1.3, ADR 019) and for placed threads via the
   liveness tombstone. Both arms are needed for as long as both forms exist, which is forever
   (per-thread born-under, inversion §8).
4. Nothing in this spec touches placement, `unplaced`, or the resolution seam. Branches are a
   reading over the **contents** of a thread's body slot; the inversion moved the **thread**,
   not its body. That independence is itself gated (§9, B-G5).

---

## 1 · Settled by the ruling — restated, not re-litigated

From the margin record, binding:

- **The record stays flat.** A reply keeps landing as an ordinary append to the thread's `body`
  slot. Branch structure is derived at read time from in-reply-to references. *"The record
  stores one reference and nothing else. Grouping depth, indentation, collapse — all of it lives
  in the reading and may change without touching a byte."*
- **Membership is derived, never enrolled.** The seats that have spoken in a branch are its
  members; a turn in the branch wakes members without re-mention. **Membership ends on
  resolve** (ruled): a resolved branch has no standing addresses, and a turn added after resolve
  is a new approach needing an explicit mention.
- **One visual grouping level.** Deeper chains flatten with pointers. Rendering policy, never
  storage.
- **`reply=` upgrades from courtesy to semantics, compatibly.** Every existing reply is a
  top-level turn forever; a reply written without `reply=` remains one.
- **Suppression carries over, per branch.** Agent turns do not wake other agents in the branch
  unless opted in.
- **The working indicator becomes a branch-level fact.**

The sorting rule from `docs/threads-leave-the-sequence.zettel` places this feature exactly:
*"Derivable from the flow → a reading, stored nowhere."* A branch refers to the flow of a
thread, so branch structure is a reading. Only the reference itself enters the record.

---

## 2 · The carrier — one mark, no new op kind

### 2.1 The decision

A reply may carry **one reference**: a mark of type `in-reply-to`, whose **value is the target
reply's first-block handle** — the same `serializePositionId(markerId)` string that
`Reply.handle` exposes and `buildReact` already targets (`packages/marginalia/src/comments.ts:576`).
Its **home** is the thread's own `body` slot: a path-scoped mark op anchored over the replying
turn's first-block marker (`[markerOffset, markerOffset+1)` at build time, which `anchorAt`
converts to **anchors by name** — position ids, per ADR 024). It rides in the same transaction
`buildReplyRich` already mints.

The mark is the house carrier for references and brings exactly the three properties the
ruling needs, all already built and gated elsewhere:

- **Attributed** — the mark op's id carries the referring seat; the reference is a claim by the
  author of the turn, in the turn's own transaction.
- **Retirable by name** — ADR 019: a mistaken reference is corrected by appending a `remove`
  that names the add's op id, never by outranking it (`docs/decisions/019-retirement-by-name.md`;
  the read-then-write receipt in `mark-lww-is-seat-name-ordered`).
- **Union-merged** — mark ops merge by set union; concurrent references converge without a
  register. If more than one live `in-reply-to` claim covers one reply's marker, the reading
  takes the **pidCompare-max live claim** — the same rule `blockClaims` and `buildEditReply`
  already live by — and no surface presents the losers as absent from the record.

**No new op kind.** The `island-file` op was this cycle's one core-vocabulary change and the op
vocabulary is mid-change on the wire. If any plan step derived from this spec appears to need a
new op kind, the step is wrong: stop and report, per the kickoff. (`buildReplyRich` gains an
optional parameter and one more `addMark` — that is the entire model-facing write surface.)

### 2.2 `in-reply-to` is deliberately NOT a `BlockMarkType`

`BLOCK_MARK_TYPES` (`comments.ts:46`) is the agreement list between three sites: `blockKindMarks`
emits them, **`buildEditReply` retires them from the surviving marker**, and `readReplies` reads
them back. Those are marks describing what a block **is** (blockType, lang, checked) — claims an
edit must be able to replace.

`in-reply-to` describes what a turn **answers**, and an edit must **preserve** it: editing your
reply's wording must not silently detach it from its branch. Keeping the type out of
`BLOCK_MARK_TYPES` is what makes that true — `buildEditReply`'s `liveMarkClaimsOn(body, start,
BLOCK_MARK_TYPES)` never sees it, so the claim survives on the surviving marker exactly like the
reply's identity does. This is a one-line decision that a future refactor could undo by
"tidying" the type into the list, so it is **gated in both directions** (§9, B-G3): edit
preserves the reference, and the mutation that adds `in-reply-to` to `BLOCK_MARK_TYPES` reds
the gate.

### 2.3 Write-side validation

`buildReplyRich`'s new parameter takes a reply handle; the builder resolves it against the same
thread's body slot **before minting anything** and refuses whole-write when the handle does not
name a reply boundary in this thread (`replyBlockRange`'s existing loud-refusal posture,
`comments.ts:629`; the house law: absence refuses, never substitutes). Cross-thread and
cross-record targets are refused at write time — the read side still has a dangling arm (§4)
because a record can contain anything an arbitrary writer appended, but no builder in this repo
will mint one.

A retracted target is **accepted**: answering a turn that was later (or concurrently) retracted
is a legitimate state, not an input error — that is §4's first row.

---

## 3 · The derivation — chains fold into branches

All read surfaces derive the same way, in `@zettel/marginalia`, bounded by the thread (never the
record — ADR 022 posture; and per the margin record's one house rule, panes consume this
reading rather than walking runs themselves):

1. **Per reply:** `inReplyTo` = the pidCompare-max **live** `in-reply-to` claim whose start
   anchor names this reply's first-block marker id. Derivation is **by name, not by offset** —
   the same id-matching `liveMarkClaimsOn` does — so a tombstoned (retracted) turn keeps its
   reference readable and keeps its place in a chain. (An offset-based read through
   `attributesAt` would go blind exactly when the dangling arm needs eyes: a dead marker has no
   live offset — the `markerOffset: null` lesson already written into `readReplies`.)
2. **Fold:** a turn's **branch root** is found by following `inReplyTo` hops until a turn with
   no reference (a top-level turn). A **branch** is a root plus every turn whose chain reaches
   it. Turns inside a branch keep **record order** (slot order) — the flat order is the truth;
   grouping never reorders.
3. **Defensive termination:** a hop that leaves the thread's reply set (unknown handle), revisits
   a turn already on the walk (a cycle — constructible by a hostile writer guessing counter
   space, never by our builders), or names the turn itself, stops the walk; the turn reads as
   **top-level with a dangling reference** (§4). Quarantine posture: one hostile reference must
   never take down the reading of the thread.
4. **Membership:** `members(branch)` = the set of seats that authored a **live** turn in the
   branch, root included. Retracting a turn withdraws it from membership derivation (a retracted
   turn's author with no other live turn in the branch is no longer a standing address).
   *Flagged for review (§11 Q3) — the other defensible rule is "spoke ever, member until
   resolve."*
5. **Resolve:** when the thread's `resolved` prop is true (existing LWW island op,
   `setResolved`), `members(branch)` is **empty for every branch in it**. Nothing else about the
   derivation changes — the grouping still renders; only the standing addresses end. Reopen
   (`buildReopen`) restores membership derivation, because it is derivation: nothing was stored
   about membership in either direction.

**One grouping level, exactly.** The pane and the CLI group a branch's turns under its root.
A turn whose immediate target is not the root (a chain deeper than one) renders at the same
single indent level, carrying a **pointer to its immediate target** (§7, §8). Depth is never
drawn; the pointer preserves the information depth would have carried.

**Branch identity is the root's handle.** Every consumer that needs to name a branch — the
working claim (§8), wake routing (§7), suppression scope — names the branch by its root reply's
handle. No new identity space.

---

## 4 · The dangling arm — a first-class state, never dropped, never guessed

Record-links set the posture (`2026-08-14-record-links-design.md` §3: resolved, dangling,
ambiguous — *"none substitutes for another and none is a 404"*; *"dangling is a question, not an
error"*). Applied here, every `in-reply-to` value read back lands in exactly one named state:

| state | meaning | reading behaviour |
|---|---|---|
| `resolved` | target is a live reply in this thread | turn grouped into the target's branch |
| `retracted` | target names a reply that was retracted (placed arm: liveness tombstone; unplaced arm: n/a — replies tombstone the same way in both forms) or hidden by default reading (`--show-deleted` reveals it) | turn **stays in the branch** rooted through the retracted target; the target renders as the existing `[retracted by X]` row; the reference is never dropped and the branch never re-parents |
| `missing` | target does not name any reply boundary this thread has ever held (foreign thread, guessed id, cycle, self-reference) | turn renders **top-level**, reference surfaced honestly (CLI: `↩ unresolved: reply=…`; pane: a quiet dangling glyph with the raw handle on hover); never silently promoted to "no reference" |

Never guessed means: no state substitutes for another, no fallback re-parents a turn to the
thread root *as if* it had no reference, and `--json` always carries the raw value plus the
state word so an agent can tell "top-level by choice" from "top-level because dangling".

---

## 5 · Storage — what this spec does NOT change, stated as law

- **Zero change to reply block storage.** Same `REPLY_FIRST`/`REPLY_CONT` markers, same
  path-scoped splices, same `opensNewReply` boundary rule (`comments.ts:594`) — the boundary
  reading and the branch reading are two independent derivations over the same blocks, and
  neither consults the other's carrier. A record written by a pre-branches CLI is a valid
  post-branches record and vice versa.
- **No storage of branch structure, membership, depth, or collapse state.** (The ruling's
  standing law, verbatim.)
- **No new op kind** (§2.1).
- Builders touched: `buildReplyRich` (optional reference), `buildEditReply` (must *not* retire
  the reference — §2.2), nothing else. `buildResolve`/`buildReopen`/`buildReact`/
  `buildRetractReply` unchanged.

---

## 6 · Both-forms parity — branches read identically on placed and unplaced threads

The inversion's central result (probe: *"two records differing only in storage read back
identical thread rows"*) extends to branches by construction, and the construction is gated
rather than trusted:

**One fixture pair, storage the only variable** — the probe's pattern
(`mount.hidden-region-delete.test.ts` precedent; inversion G1): two records, one holding a
placed (pre-inversion, in-sequence) thread and one holding an unplaced thread, with an
**identical conversation** written into each — a root turn, a two-turn branch under it (one
carrying an inline mark, per the second-reply-with-inline-mark lesson from the inversion's §2:
one plain reply is green against both known builder defects), a second independent branch, one
retracted target, one `missing` reference. Gate B-G4: the derived branch rows — grouping,
membership, states, order — are **deep-equal across the pair**. If a later change makes branch
reading placement-sensitive, this is the gate that reds.

---

## 7 · The butler half — the branch becomes the address

### 7.1 What exists today, so the change is legible

`tools/butler/src/server.ts:581`: a direct mention subscribes its recipient to the thread
(`threadSubscribers`, keyed by `threadKeysOf(txn)` — the island id on the op path), ephemeral,
rebuilt from the record at startup; every later txn touching that thread then wakes every
subscriber. The wake is a `mention` frame carrying `file`, `to`, `mintingSeat`, and a `pointer`
(manners/mandate/stop-condition). Client-side, `watch` suppresses agent-minted wakes unless
`--wake-on-agents` (`tools/zettel-cli/src/watch/index.ts:382`), and the attention lease arms
only on wakes the client's policy would surface (`tools/butler/src/clients.ts:97`).

### 7.2 The audience rule (record-derived, rebuilt on restart like today's)

For a txn that files a reply turn `t` in thread `T`:

```
audience(t) = mentionedSeats(t)                                  — unchanged, always
            ∪ members(branch(t))          if T is not resolved   — the new grammar
            ∪ threadSubscribers(T)        if t carries NO reference   — the legacy fallback
```

minus the minting seat itself (the existing self-skip, `decide.ts` — the one rule between the
doorbell and a runaway).

- **Membership wakes** are the feature: speaking in a branch made you a standing address; a
  turn in that branch wakes you without re-mention. Derived per §3.4 — the butler computes it
  from the record's txns (it already parses ops for `threadKeysOf` and `mentionedSeats`; reply
  boundaries and `in-reply-to` marks are visible in the same op JSON — **no doc is
  materialized**, preserving the watcher's founding rule: decide from the envelope, cheaply).
- **Resolve ends the addresses.** The butler tracks each thread's `resolved` prop the same way
  the reading does — pidCompare-max `setResolved` op — from txns alone. A turn appended after
  resolve wakes only `mentionedSeats(t)`. (Julian's ruling, verbatim: done means nobody owes a
  move.)
- **The legacy fallback is a compatibility decision, flagged for review (§11 Q1).** Today a
  mention grants a *thread-wide* subscription; branch routing narrows the address to the
  conversation you are actually in. But every reply written by a pre-branches surface carries no
  reference, and if referenceless turns routed only to mentions, an old-style conversation that
  wakes an agent today would go silent tomorrow — a lost-wake regression, the single most
  expensive failure class in this subsystem (rows 45, 48, 49 were all bought with owner time).
  So a referenceless turn keeps today's routing, and a turn that speaks into a branch uses the
  branch's address. *The born-under promise applied to routing: old-shaped writes keep
  old-shaped delivery.*
- **The second silencing, named because silencings are decided, never discovered** (Pin B,
  ruled 2026-08-19): a mention-granted subscriber who **never spoke** in the thread stops being
  woken by **referenced** turns — thread-wide subscription no longer reaches into branches.
  This is the feature working, not a leak: the address narrows to the conversation you are in,
  the original mention already woke them once, and `read --unanswered` remains the completeness
  backstop. It is a chosen silencing, stated here so nobody rediscovers it as a bug, and it has
  its own fixture arm in B-G6: mention-granted, silent, **not** woken by a branch turn, **still**
  woken by a referenceless one.

### 7.3 The wake carries the summoning turn's handle

The `mention` frame's pointer gains the summoning turn's handle and its thread:
`turn: "reply=…"`, `thread: "thread=…"` — derived at mint time from the txn's own ops (the
first `REPLY_FIRST` marker in the splice targeting `T`'s body slot; envelope-level, no doc).
Display and default-target material, not a new source of truth: the record remains authoritative,
and `answer` re-derives from the named txn file rather than trusting the ephemeral frame.

### 7.4 `answer` defaults its in-reply-to

`zettel answer <dir> <wake-file> <markdown>` already resolves the owning thread from the wake's
named txn file. It now also defaults the reference: the answer's turns carry
`in-reply-to = the summoning turn's handle` — and per the ruling, **every beat** of a multi-beat
answer (`---` separators) carries the **same** reference: the answer attaches to the summoning
turn; beats are one answer in several turns, not a chain of self-replies. Passing an explicit
`reply=` target overrides the default; `answer <dir> thread=… ` (no wake, thread target) writes a
top-level turn exactly as today.

### 7.5 Agent–agent suppression, per branch

The existing suppression (agent-minted wakes surface only under `--wake-on-agents`; leases never
arm on suppressed wakes) applies to membership wakes unchanged: an agent turn in a branch mints
membership frames for the branch's other agent members, and those frames are suppressed by each
recipient's policy exactly as agent-minted mention frames are today. Two agents in one branch
therefore cannot ping-pong — neither's turns surface to the other unless that watcher opted in.
Direct mentions keep their existing policy (also suppressed today when agent-minted, also opened
by the same flag). No new opt-in vocabulary is minted for v1; whether opt-in should ever be
branch-granular rather than watcher-granular is §11 Q2.

### 7.6 Wake gates — delivery is not attention

Rows 45/48/49 are this subsystem's law and each is composed with, not re-learned:

- **Row 49** (no stream answers a completeness question): membership is derived from the
  record, so a butler restart, a park expiry, or a missed frame never loses it —
  `read --unanswered` remains the completeness backstop and is untouched in v1 (§10).
- **Row 48** (a held seat proves a socket, not a reader): membership wakes arm the existing
  attention lease exactly like mention wakes; nothing in this spec infers attention from
  delivery.
- **Row 45** (the one-shot exit hole): membership frames ride the same event log, parks, and
  resume anchors; no new delivery channel is invented for them.

Accordingly, **no gate in this slice may assert "the agent responded."** Every butler gate
asserts exactly: *the frame was minted, it named the right audience, and it carried the right
handles* (§9, B-G6…B-G9). What a host does with a delivered wake is outside this slice's power
to promise, measured and documented (row 48's open half).

---

## 8 · The pane half

- **One grouping level** (ruled): branch turns render indented one level under their root; a
  turn whose immediate target is not the root stays at that same level and carries a pointer to
  its target (hover reveals, click scrolls — the same gesture grammar as the quote/anchor
  pointers). No third level exists in the DOM, not merely in the styling.
- **Speaking into a branch:** each turn offers a reply affordance that opens the existing
  composer targeting that turn (setting the reference on send); the thread-bottom composer keeps
  writing top-level turns. Without this, humans cannot become branch members from the surface
  that humans actually use, and the ruling's central scene — a human turn waking the agent by
  adjacency — is unreachable. Minimal chrome: an affordance per turn, the composer itself
  unchanged (draft-then-submit posture per the comments-v2 amendments).
- **The per-branch working indicator replaces the WORKING NOW card.** Today a working claim is
  `{seat, thread, file}` (butler `POST /working`, `server.ts:779`) and renders as the
  thread-header card (`deriveAgentWork` → `PaneThreadActions`). The claim gains an **optional
  `branch` field carrying the branch root's handle** — ephemeral butler state, zero record
  bytes. The pane renders a quiet spinner **on the branch root's turn row** (*"a seat has the
  next move in a branch, not in a thread"*); a claim without `branch` (older CLI, thread-scoped
  work) renders the same spinner on the thread header line instead. The boxed card retires — the
  same law as the rail ruling: if the thread reads right without furniture, the furniture was
  never information. *Provenance note: the roadmap row cites a "spinner-on-the-comment note"
  that this session could not locate as a standalone artifact in the repo or the records; the
  interpretation above — indicator on the comment that has the next move, replacing the card —
  is taken from the row's own wording and is flagged for confirmation (§11 Q4).*
- **Dangling display** mirrors §4: the pane never drops or re-parents a dangling reference; the
  `missing` state gets a quiet glyph with the raw handle on hover.
- Unread markers, bell semantics, resolve/reopen controls: untouched.

---

## 9 · Gates

Every in-scope behaviour above names its gate; collected here with the prove-red-first,
mutation-checked house practice assumed for all (gate granularity, not suite granularity):

| gate | asserts | reds when |
|---|---|---|
| B-G1 **compat byte-identity** | `read --comments` (and `--json`) over a **vendored frozen** pre-branches fixture is byte-identical before/after this slice (the don't-pin-to-live-data rule: vendor it frozen, then exact bytes) | any output change leaks to referenceless records |
| B-G2 **derivation fold** | the fixture thread's chains fold to the specified branches; record order preserved within branches; chain-of-three flattens to one level with correct immediate-target pointers; cycle/self/foreign references land `missing` and top-level | fold, termination, or ordering wrong |
| B-G3 **edit preserves the reference** (two directions) | `buildEditReply` over a referenced turn leaves its `in-reply-to` claim live; **mutation:** adding `in-reply-to` to `BLOCK_MARK_TYPES` reds this gate | the type joins the retire list, or edit re-anchors |
| B-G4 **both-forms parity** | §6's fixture pair reads deep-equal branch rows; storage the only variable | branch reading becomes placement-sensitive |
| B-G5 **reading-only independence** | branch derivation consults only body-slot runs + mark ops; a placed and an unplaced thread hit zero placement-specific code paths in the derivation module (import/lint fence, same idiom as the whole-record fence) | someone routes the fold through placement |
| B-G6 **membership wake minted — DIFFERENTIAL** (Pin A) | a turn in a branch mints membership frames naming exactly the expected audience, where **expected is computed by running the marginalia branch derivation (§3) over the same fixture** — never hand-computed a third time — and actual is the frames the butler minted, asserted equal; none for non-members in sibling branches. **Fixture arm (Pin B):** a mention-granted subscriber who never spoke is **not** woken by a branch turn and **is** woken by a referenceless one | either fold drifts from the other (the two-doors sin), audience wrong in either direction, or the chosen silencing (§7.2) silently widens or narrows |
| B-G7 **resolve ends addresses** | after a `setResolved(true)` txn, a branch turn mints frames for `mentionedSeats` only; after reopen, membership frames return | resolve not consulted, or LWW read wrong |
| B-G8 **suppression per branch** | agent-minted membership frame does not arm/surface for an agent member without `--wake-on-agents`; does with it; human member unaffected | ping-pong becomes constructible |
| B-G9 **wake carries the turn** | the frame's pointer names the summoning turn's `reply=` handle and thread; `answer <wake-file>` defaults the reference to it, every beat | pointer or default drifts |
| B-G10 **legacy routing preserved** | a referenceless turn in a thread with a mention-granted subscriber still wakes that subscriber | the fallback (§7.2) is dropped and old conversations go silent |
| B-G11 **dangling never dropped** | retracted-target turn stays in its branch (`--show-deleted` and default both); `missing` turn renders top-level with the raw value in `--json`; no state substitutes for another | a fallback guesses |
| B-G12 **write refusal** | `buildReplyRich` with a cross-thread / non-boundary target refuses whole-write, nothing minted | absence substitutes |

Per rows 45/48/49 (§7.6): B-G6…B-G10 assert frames minted and addressed — none asserts a
response, a model turn, or host attention.

CLI: this is new surface (a recorded semantic for `reply=`, new `--json` fields, new wake
pointer fields) — **minor** version bump with changelog entry, same commit, per the novelty
test.

---

## 10 · Out of scope, named

- **Any storage change to reply blocks** (§5).
- **Nesting beyond one visual level** — no depth rendering, ever, in this slice.
- **Cross-thread and cross-record branches** — record-links territory; write-refused (§2.3),
  read-dangling (§4).
- **Any change to mention semantics outside branch membership** — mentions still mint wakes,
  still subscribe per the legacy rule, still render as today.
- **Branch-granular resolve.** Resolve stays the thread-level LWW prop it is; "membership ends
  on resolve" binds to it (§3.5). A per-branch "we are done here" would be new stored state,
  which the standing law (one reference and nothing else) excludes from this slice. §11 Q5.
- **A re-pointing verb.** Correcting a reference is retire-by-name + new claim at the model
  level; surfacing that as CLI vocabulary belongs with the "marks get a reading, then a verb"
  roadmap row, not here.
- **`read --unanswered` branch-refinement.** Its thread-level answer stays correct (a branch
  turn *is* a thread turn); narrowing "involved" to branch membership is a sharpening that can
  ride a later slice without touching storage.

---

## 11 · Questions posed at review — all five answered by the ruling (§12)

1. **Legacy routing fallback (§7.2):** keep thread-wide wakes for referenceless turns
   (**recommended** — no wake that fires today goes silent), or replace cleanly and accept that
   pre-branches conversations stop waking mention-granted subscribers?
   **Ruled: keep the fallback** — born-under applied to routing is the right frame.
2. **Opt-in granularity (§7.5):** `--wake-on-agents` stays watcher-granular (**recommended**
   for v1 — no new vocabulary), or become per-branch?
   **Ruled: watcher-granular** — per-branch opt-in is vocabulary nobody has asked for with
   lived pressure.
3. **Membership of retracted turns (§3.4):** live turns only (**recommended** — retract
   withdraws the standing address), or spoke-ever-member-until-resolve?
   **Ruled: live turns only** — consistent with the margin telling the truth; the retracted
   turn still holds its place in the chain, so nothing structural is lost.
4. **The spinner-on-the-comment note (§8):** the cited note was not found in the repo or the
   records this session read; confirm the interpretation (spinner on the branch root's turn row,
   card retired) or point at the note.
   **Ruled: interpretation confirmed** — per the rail ruling's own law; no archaeology needed
   to proceed (Julian may point at the original note if he remembers where it lives).
5. **Branch-level resolve (§10):** confirmed out of scope for v1 (**recommended**), or does
   "membership ends on resolve" want a per-branch done-marker badly enough to queue a follow-up
   design that would introduce stored state?
   **Ruled: out of scope** — and if per-branch done-ness ever earns stored state, it arrives
   shaped like record metadata on the unplaced-tenant list, never as a mark hack smuggled in
   sideways.

---

## 12 · Approval ruling (advisor, 2026-08-19) — appended

The spec is **approved; proceed to plan**, with two pins carried as gate clauses (both folded
into the body above rather than left here to be missed):

- **Pin A — B-G6 is a differential gate.** §7.2 derives `members(branch)` from txn envelopes
  while §3 derives it from the doc reading — two implementations of one definition. The gate
  must not hand-compute the expected audience a third time: expected = the marginalia branch
  derivation over the same fixture, actual = the frames the butler minted, asserted equal, so a
  change to either fold reds the gate instead of silently forking the definition of membership.
  (Folded into §9's B-G6 row.)
- **Pin B — the second silencing is named.** A mention-granted subscriber who never spoke stops
  being woken by referenced turns. Ruled the feature working, but a chosen silencing — stated in
  §7.2 and given its own B-G6 fixture arm. Silencings are decided, never discovered.

Sequencing at approval: the binding gate (the inversion) is satisfied on local main
(`e44943cf` verified as an ancestor, CLI 0.32.0). Structured-writes slice two was nominally
next in the record's order; **branches-before-or-after-slice-two is Julian's call** — both are
unblocked and they touch different layers.
