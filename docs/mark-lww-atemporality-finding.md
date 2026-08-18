# Finding — the record is append-only, but the newest append doesn't win

> **RESOLVED 2026-07-28 by [ADR 019 — retirement by name](decisions/019-retirement-by-name.md)**
> (board row 10). Claims now die by name: a `remove` names the op id it retires, and an `add` is
> live iff no remove has named it. **Freeze clause 1 dissolves by RETIREMENT rather than
> permission — the migration will not be run on the live record at all** (the homepage retires as
> a finished artifact at Revision 4; the dry run against a copy was the proof the record needed,
> not the alteration). Clause 2 survives with a narrowed reason; clause 4 was already independent
> and unblocked. The diagnosis below stands unaltered — it is why the fix has the shape it has,
> and its arithmetic is corrected in § Freeze.
>
> **The value of this fix is forward-facing.** It landed before the next lane's first document
> rather than being deferred with it, so every document written from here is born under final mark
> semantics: retract honest by construction, no legacy key-form remove ever emitted by a new
> writer, and the re-anchor failure class pinned in the slice is a fresh-document hazard rather
> than a museum one.
>
> **What the fix did not change:** `pidCompare` LWW is still atemporal, and still decides every
> genuinely concurrent race. ADR 019 does not make the register temporal — it removes
> *supersession* from the register's jurisdiction, because supersession was never a tie.

**Status:** ~~open finding~~ **resolved (see above)**, Julian-gated. Escalates to [first-principles](first-principles.md) docket
**002** and [ADR 012 §(c)](decisions/012-undo-barriers-and-delivery-order.md); **corrects three claims in
[ADR 018](decisions/018-homepage-mark-supersession.md)**, which owns this question and whose "Test
coverage" consequence asked for exactly the differential that found this. Found 2026-07-25 while
building Project C Landing 3 (the mark-resolution differential).

**The one-line version for anyone holding ADR 018's model in their head:** there is no seq-LWW resolver
in the publish path. `record.ts` looks like one and isn't — `serialize()` re-sorts the mark log by
`pidCompare` before the renderer ever iterates it, so "last append wins" *is* "highest agent name wins".
The two resolvers therefore **agree** on same-range ties (both `pidCompare`) — which is why Landing 3's
differential says AGREE — and the migration that was written to exploit append order loses.

**Standing freeze while this is open** (see § Freeze): no compaction and no re-serialization of
`site/homepage.zettel`'s `base.json`, and **do not run the gloss→island migration against the live
record**.

---

## The sentence

> **The record is append-only, but the newest append doesn't win.**

`pidCompare` LWW is **atemporal**. A later agent's override loses to any earlier claim that happens
to carry a bigger pid, because the comparison is *agent-name first, counter second* — and agent names
carry no time. ADR 012 §(c) states this rule precisely and prices it for undo ("a causally-**later**
cross-agent delete does not automatically win over a causally-earlier, lower-agent revive… cross-agent
ordering follows agent-name LWW, which can disagree with causal recency" — 012, lines 189-198). It is
documented, deliberate, and convergent.

This finding is not that discovery. It is the first place the documented semantic **silently breaks a
concrete piece of working machinery**, and the first evidence that the atemporality is load-bearing
beyond undo. Per the headless-Store precedent (Pin 1: *a documented divergence is still a
divergence*), that promotes it from caveat to decision.

## The concrete defect: the gloss→island migration is reverted at render

`tools/homepage/scripts/migrate-gloss-to-island.ts` retires each legacy string-valued gloss mark by
appending, in one transaction, a `remove` **and** a new handle-valued `add` over the original's exact
anchors. Its header comment states the mechanism it relies on (lines 29-36):

> Both the remove and the add are appended AFTER the original op in the txn's op array, and this
> migration's txn always replays LAST … so the new "add" op is always the LAST entry for that (type,
> exact resolved range) in the final `doc.markOps` — the "last append wins" resolution record.ts's
> `jsonToBlocks` now applies … picks it, not the retired original. This is deliberately NOT "the new
> op's id outranks the old one": cross-agent id comparison in this system is agent-NAME ordered (ADR
> 012 §(c)), so a "cc/…"-agent op can never outrank an "import/html" one by id alone — **append/replay
> order is what actually retires the old mark.**

The author saw the atemporality clearly and routed around it — choosing append order *because*
id-order would lose. The routing does not hold:

- `serialize()` **sorts `markOps` by `pidCompare`** — `[...d.markOps].sort((a, b) => pidCompare(a.id, b.id))`,
  labelled "canonical log order" ([serialize.ts:24](../packages/model/src/serialize.ts)).
- **Every** render path serializes first: `renderHomepage(serialize(doc), chrome)`
  ([publish.ts:38](../tools/homepage/src/publish.ts)), and the web client identically.
- `record.ts`'s `marksInRange` dedups per `type|s|e` keeping the **last** op in that array
  ([record.ts:126-145](../tools/homepage/src/record.ts)) — which, post-canonicalization, is the
  **pidCompare-max**, not the last append.

So `record.ts`'s "append-order LWW" **is** `pidCompare` LWW everywhere it actually runs. The append
order the migration depends on exists only in the in-memory doc, and is destroyed by the canonical
form the renderer consumes.

**Measured.** A probe (built, run, deleted — reproduced by the committed test below) migrating a
synthetic gloss whose original is minted by each candidate agent, then reading the winner *after*
`serialize`→`deserialize`:

| original mark's agent | post-canonicalization winner | outcome |
|---|---|---|
| `import/html` | `import/html` | **old string mark wins — migration reverted** |
| `claude-cowork` | `claude-cowork` | **old string mark wins — migration reverted** |
| `advisor/board-refresh` | `cc/gloss-migrate` | migration wins |
| `aardvark` | `cc/gloss-migrate` | migration wins |

The outcome is decided purely by whether the original author's agent name sorts above or below
`cc/gloss-migrate`. In the **live record** (audited in the primary checkout — see § Record state) there
are **25 gloss-family `add` ops: 23 `gloss` + 2 `xrefgloss`, minted by `import/html` (23, in
`base.json`) and `claude-cowork` (2, in txns)**. Both agents sort **above** `cc/gloss-migrate`
(`"cc/…"` < `"claude-cowork"` < `"import/html"`), and all 25 still carry literal slip strings (no handle
tokens, and no `migrate/*` txn exists), so **every one of the 25 is on the losing side** and the
migration has not yet been run. Migrating the live record today would leave the islands present and the
published page still resolving through the old string marks: two readers (`readGlosses` vs
`marksInRange`) disagreeing about live content.

**Why nothing caught it.**
- `gloss-migration.test.ts` renders through `serialize` but the migrated island's body carries the
  *same* slip text, so both winners emit identical `data-g="<slip>"`. Its byte-identity assertion
  holds whichever op wins — it cannot distinguish success from revert.
- Landing 3's differential cannot catch it either. Post-migration the contention is **same-range**,
  where both resolvers reduce to `pidCompare` and therefore **agree** that the original wins. It is
  not a resolver divergence; it is a migration-correctness bug the two resolvers **share**.

## Blast radius — this is not a gloss bug

It is a property of **every `pidCompare`-LWW register in the system**. Anything whose winner is
`pidCompare`-max inherits "the newest append doesn't win":

- **Mark values** — bold/link/gloss/xref and every `INLINE_TYPES` member (`attributesAt`,
  `marksInRange`). Already pinned as characterization: *"mark provenance under a lost LWW tie"*
  ([attribution-exposure-verdict.md:42](attribution-exposure-verdict.md)).
- **Liveness claims** — `{ deleted, livenessId }` per `Run`, resolved by `pidCompare` (ADR 012,
  lines 162-198). A lower-agent revive can outlive a later higher-agent delete. **No longer
  hypothetical: this is the one that bit, on 2026-08-18 — see § "Field corruption 1" below.**
- **Island props / `setResolved`** — comment resolve/unresolve is a `pidCompare` register: one agent
  resolving after another unresolves does not necessarily win.
- **Reactions** — the toggle is the same register shape; a later un-react can lose to an earlier react.
- **Table axes/merges** — ADR 012 line 6 records that they adopted this same higher-op-id-wins LWW.
- **`buildRetractThread`** already documents the identical hazard in-tree
  ([comments.ts](../packages/marginalia/src/comments.ts), above `buildRetractThread`): *"the anchor-mark
  remove is LWW by pidCompare(op.id, addId) — a retractor whose agent sorts below the commenter may not
  win attributesAt. Rendering is correct regardless because the tombstoned island drops the thread…"* —
  i.e. it survives only because a *second*, non-LWW mechanism (the island tombstone) rescues the
  reading. The gloss migration has no such second mechanism, which is why it fails outright.

The pattern: wherever correctness currently holds, it holds because something *other than* the LWW
order is doing the work (a tombstone, a same-agent counter chain, or the absence of contention).

## Field corruption 1 — a revise that lost every delete and said nothing (2026-08-18)

> **Replica identity.** `docs/threads-leave-the-sequence.zettel`, read in the primary checkout at
> `6e74d0c2`: `txns=193 · positions=3630 · digest=sha256:0e246de3992592bd`. **The record is
> untracked** (`?? docs/threads-leave-the-sequence.zettel/`), so the meta-finding below applies to
> it in full: it exists in one working tree and has never travelled. Do not tidy it — the damaged
> block is the specimen.

Until this incident every entry in the blast radius above was a *prediction*. This is the first one
observed damaging a real document, and it was the liveness register — the bullet that had been
carrying ADR 012's "documented v1 semantic, not a bug" label since 2026-07-20.

**What was reported.** Seat `advisor/claude` ran a legacy whole-block `revise` (zettel-cli 0.23.0)
over block `18382.YWR2aXNvci9jbGF1ZGU`, a plain-language pass on the compatibility paragraph. The
CLI printed `revised …` and `replaced:` with the old text, exited 0, and reported nothing else. The
record ended with the old and new text interleaved run by run.

**What the replay shows.** Replaying the 193 txns in canonical order (`loadDoc`'s sort: `seq`, then
agent, then first counter) and dumping the block at each boundary puts the corruption at the revise
transaction **itself** — index 186, `advisor/claude.19917-20382.json`, `seq=187`:

| after | file | block state |
|---|---|---|
| #185 | `julian.460-466.json` | 8 runs, all live, all stamped `julian:452` — the intended paragraph |
| **#186** | **`advisor/claude.19917-20382.json` (the revise)** | **236 runs, `0` dead** — 113 newly inserted (no `livenessId`) woven through 123 old ones still stamped `julian:452` |
| #187–#190 | `julian.467-478`, `479-490`, `491-745`, `746` | the undo/redo/commit/undo bursts — they churn the block further but did not cause this |

Instrumenting the register write directly, against the pre-revise doc: **the revise bid 227 deletes
and lost all 227**, every one of them to `julian:452`. `pidCompare({advisor/claude, 19925}, {julian,
452}) === -1`, so not a single delete's register write was ever applied. Its inserts, which assert no
liveness and so have nothing to lose, all landed.

**Where `julian:452` came from — and why "concurrent" is the wrong word.** It is not from the
undo/redo bursts that followed the revise; those are innocent. It was laid **11 minutes earlier** by
`julian.451.json` + `julian.452.json` (`seq` 182/183): a 2796-position delete, immediately undone.
Net effect on the reading: **none**. The paragraph was byte-identical before and after. What the pair
left behind was a permanent liveness watermark on 2796 positions, `advisor/claude` can never outrank.
Removing that pair in replay does not fix it either — an *earlier* undo, `julian:450`, is underneath
it. Any undo will do.

So this is not a race. A race is a timing problem and can be retried; this is a **permanent bar**.
Because `pidCompare` compares agent name first and counter only as a tiebreak, every counter in
`advisor/claude`'s space — including ones it has not spent — loses to a single `julian` stamp. That
seat cannot delete those positions again, ever, by any means available to it.

**The single-variable proof.** Three worlds over the same txn set:

| world | change | block after the revise |
|---|---|---|
| 0 | none (as it happened) | `"What hapCompens ato existbing lithreads:y nothing,s evper. Old -threads stay stboren-under…"` |
| 1 | drop `julian.451`+`452` (the no-op delete/undo pair) | still corrupt — `julian:450` is underneath |
| 2 | **only** the revise's `livenessId.agent`, `advisor/claude` → `zz/claude` | `"What happens to existing threads: nothing, ever. Old threads stay stored the old way, and every reader understands both forms forever…"` — the intended paragraph |

World 2 changes nothing but the *name* stamped on the register writes — same `deleteIds`, same
anchors, same content ids — and recovers the intended text exactly. The seat name is the cause.

**Verdict: hypothesis (a), with the framing corrected.** Cross-agent liveness LWW, exactly as ADR
012 §(d) documents it. **Not a defect in the legacy revise door** — its ops are well-formed and it
would have worked from any seat sorting above `julian`. Hypothesis (b) is ruled out by world 2.

**Second failure, same mechanism: the block is not tombstoned.** The follow-up `remove`
(`advisor/claude.20994.json`) bid 838 positions and **lost 632 of them** — it killed only the 206 the
revise had freshly inserted, which carry no `livenessId` and so lose to anything. Of the block's 1091
body positions, **631 are still live** (332 stamped `julian:452`, 299 stamped `julian:746`) and **the
marker itself is live**, stamped `julian:452`. `zettel read` still prints the corrupt paragraph today,
at line 9. Two receipts called that block replaced and then removed; it is neither.

The new receipt was run against these two real transactions as a dry replay, and reports
`227 of 227` for the revise and `632 of 838` for the remove — the numbers above are its output, not a
separate derivation. (An earlier draft of this section said "163 of 242" for the remove: that was a
count of *runs*, which merge and split with attrs and liveness stamps, quoted as though it were
positions. Runs are a storage detail; positions are the thing a delete bids for.)

**The third outcome nobody had a name for.** `liveness-register.test.ts` pinned this rule one atom at
a time, where it reads as a curiosity: a single character that refuses to die. At block scale it is
qualitatively different, because a revise is delete-old **+** insert-new and the two halves obey
different rules — the inserts always land. So the failure is not "the edit didn't apply" and not "the
edit applied", but a **weave**: both texts present, interleaved at the diff's own run boundaries,
neither appearing contiguously anywhere. That is why nothing downstream noticed and why no reader
could recognise it as a failed write rather than damaged prose. It is unreachable from a one-atom
fixture — interleaving needs two runs to interleave.

**Reproduced as a fixture:** `packages/model/src/liveness-cross-agent-revise.test.ts` (4 tests: the
clean baseline, the weave, the re-seated control mirroring world 2, and the permanence of the bar),
and `tools/zettel-cli/test/write-survivors.test.ts` end to end through the CLI, where the minimal
record reads back `the replacemeragraph untder texst`.

### The receipt, fixed (shipped, zettel-cli 0.26.0)

Independent of any ruling: a door whose ops can lose an LWW race must not report its intent as its
outcome. `revise` (all three forms) and `remove` now re-read after writing and print to stderr:

```
NOT REMOVED: 227 of 227 positions this revise tried to delete are still live, so the old text is still in the reading.
  Their liveness is held by: julian -- and liveness is decided by agent NAME, not
  by who wrote last, so a seat sorting below the holder cannot delete them at any counter.
```

This is `mark --set`'s `now holds:` line (ADR 019's read-then-write receipt) applied to the liveness
register, for the same reason: an append-only record has no compare-and-swap, so the only honest
receipt is to look again. The check is mechanism-level — *is every position I bid to delete actually
dead?* — rather than comparing rendered text, so it also covers the structural revise path, where the
marker's own delete can lose and leave the old block intact beside a new copy. Silent when the write
took; stdout unchanged in both verbs. **This does not fix the corruption, it makes it audible.**

### RULING (Julian, 2026-08-18): stale-guard, refuse-before-write, receipt as second layer

**Option A, with the refusal moved earlier than proposed.** As shipped in 0.26.0 the receipt was
honest and still wrote the weave: the deletes lost, the inserts landed, and stderr told the truth
over a corrupted block. Better than lying; not an acceptable end state. *An agent revise on a
stamped span must not mint the damage it then reports.*

The guard belongs in the builder, where it is **deterministic rather than a race**: at build time
both halves of the comparison are known — the target runs' current `livenessId`s, and every id the
write can mint — so "these deletes cannot win" is a computable fact, not a prediction. Shipped in
**0.27.0** as a whole-write refusal at `Client.commit`'s build seam, before any id is allocated,
naming the remedy. The receipt stays for the **residual TOCTOU window**: a stamp arriving between
read and write is unfixable in an append-only system with no compare-and-swap, and that narrow
window is exactly what re-read-and-report is for. Two layers, each covering what the other cannot.

**Counter-first is REJECTED outright.** Two reasons, recorded because the escalation was
pre-committed in ADR 012 and this supersedes it:

1. **It does not restore causality — it inverts the bar.** Agents mint counters in the thousands
   while a human's are in the hundreds, so counter-first means *agents eventually beat humans
   everywhere*. Same disease, worse victim.
2. **The bar is a naming accident, and re-ordering only re-rolls the dice.** Under the zettels
   repo's person-first seat grammar, `julian` sorts **below** `julian/claude` — a human losing to
   his own agent — and `nik` outranks `julian/claude` entirely. Any ordering-based fix makes
   correctness a function of what people happen to be called. **That is the strongest argument that
   the ordering is the wrong knob, period.**

**The escalation path, in place of counter-first: supersession by name.** *(This corrects the
paragraph below, which claimed retire-by-name could not port here. It ports.)* The claim rested on
"a register holds a value, not a claim with an id to name" — but the liveness register's winner
**is** an id: `livenessId`. A delete op can therefore *name the stamp it supersedes* — "I delete
these positions, superseding `julian:452`" — and a supersession that names the current winner wins
**unconditionally**, exactly as [ADR 019](decisions/019-retirement-by-name.md) removed supersession
from the mark register's jurisdiction. Two concurrent supersessions of the same incumbent both
retire it and tie-break between themselves; a supersession naming an already-superseded stamp is
stale and loses honestly. This is the finding's own sentence — *supersession was never a tie* —
applied to the one register that never got it. It is a **core op-format change**, so it is
Julian-gated and needs its own design session. Recorded here so that the day the stale-guard's
refusals get annoying, the next step is already named **and it is not the clock**.

**ADR 012's trigger is amended, not argued around.** The reserved escalation was gated on *"a
genuine divergence"*, which this is not — every replica agrees on the corrupt document. That
wording is hereby replaced with:

> **a divergence, or a convergent state no permitted writer can reach the intended state from.**

Reachability loss is what this was. The next incident should not have to relitigate whether it
qualifies.

**What the guard does NOT cover, and why the browser gets an oracle instead.** Every CLI write door
routes through `Client.commit` and is guarded. The **live browser editor does not**: it writes via
`commitLocal`, handing over an already-built transaction, and a throw on that path would abort a
keypress and lose the user's typing — a worse failure than the weave. Carrying the *refusal* there
needs a visible refusal surface (a way to decline a keystroke) first.

But it does not need the refusal in order to stop being a mystery. Shipped in **0.28.0**:
`commitLocal` runs the same predicate *after* integration and **announces** the divergence in the
page chrome — the `#alarm` banner, a new "not removed" label — without blocking anything.
Detect-and-announce is the Gboard move.

**Say what it converts, precisely.** On this surface the failure was never *silent* the way the CLI's
was — `applyExternal` fires the repaint ping and the doc still holds the text, so the writer already
saw a deletion that would not stick, or text back after a reload. It was **unexplained**, which is a
different defect with a different fix: they could not see *why*, that it is permanent, or that they
are not the one who can repair it. An editor that appears to drop keystrokes invites pressing harder.
So: **unexplained weave → explained weave**, not silent → announced. (The CLI's was genuinely silent
— exit 0 under a cheerful `replaced:` — which is why that surface needed the refusal and this one
needs the sentence.)

> ⚠️ **The old justification for leaving this path alone was scoped to one repo's seat grammar, and
> that assessment expires outside it.** "The editor's seat is the human one, which outranks every
> agent seat and so is never blocked" is true *here*, where human seats are bare and agent seats are
> namespaced. It fails in **both** directions elsewhere, and neither case is hypothetical:
>
> - **Person-first grammar** (the zettels repo): `julian` < `julian/claude-advisor`, so a human's own
>   browser deletes can lose to stamps **his own agent** laid. This is general, not incidental —
>   under person-first naming *every* human sorts below their own agents (`nik` < `nik/claude`).
> - **Two humans in one record:** `julian` < `nik`, so one human's browser can be barred by the
>   other's stamps — silently, on the surface that has no refusal.
>
> The second case is live: two-browser editing over a tunnel, on a record an agent seat has already
> stamped. That is what re-priced this from "document the gap" to "land the oracle".

Pinned as a decision by `tools/collab-proto/test/liveness-guard.test.ts` ("the guard's SEAM", plus
the oracle's own tests) so neither the boundary nor its premises drift silently.

**Governance corollary, emergent and undesigned.** Nobody chose this; it fell out of a sort order:
**humans are currently the universal repair path, and agents cannot repair each other.** Every agent
seat here is namespaced and every namespace sorts below the bare human seat, so a human can always
clear any agent's blocked delete, and no agent can ever clear another's. Written into `AGENTS.md`
so an agent reads it before discovering it empirically in a record someone cares about.

### Ruling request (SUPERSEDED by the ruling above — kept for the reasoning it records)

ADR 012 reserved an escalation and named its trigger precisely: *"if a future consumer demonstrates
the cross-agent edge actually biting as a genuine divergence (not just a surprising-but-consistent
outcome)"*. **The trigger's letter is not met and its spirit is.** There is no divergence here — every
replica agrees on this corrupt document, which is exactly what makes it worse than a divergence: it
converged, permanently, on text nobody wrote. The reserved escalation was scoped to a convergence
bug, and this is a *reachability* bug. That gap is what needs a ruling.

> ⚠️ **The next paragraph is WRONG and is kept only because the ruling above corrects it by name.**
> It asserts retire-by-name cannot port to liveness. It can: the liveness register's winner is
> itself an id (`livenessId`), so a delete can name the stamp it supersedes. See the ruling's
> "escalation path" above. The error came from treating "register" and "claim with an identity" as
> exclusive when the register's *value* is an identity.

The retire-by-name treatment that fixed marks (ADR 019) **cannot** be ported here. A mark is a claim
that can be superseded by a later op naming it; liveness is a property of a position, and there is no
"retire this delete" op because the register holds a value, not a claim with an identity to name.
Options, in the order I would defend them:

- **Which repair does the liveness register get?**
  - **A — stale-guard on liveness (recommended).** Extend the `--require-fresh` posture to the
    register: a deleting door refuses when the target's liveness was written since the reading it is
    editing against. Cheap, local to the doors, no model change, and it converts a silent permanent
    corruption into a refusal a human can act on. It does **not** make the write possible — a
    low-sorting seat still cannot delete — so it must refuse with the holder's name, not retry.
  - **B — counter-first compare with Lamport-seeded counters for the liveness-op family**, the
    escalation ADR 012 pre-committed. Restores causal ordering and makes the write actually succeed;
    changes convergence semantics for every existing record, and every liveness stamp already written
    was seeded under the old rule.
  - **C — receipt only** (what shipped). The corruption stays possible; it just stops being silent.
    Defensible only if cross-agent deletes are rare enough that a loud failure is sufficient — which
    the two verbs in this one incident argue against.
  - **D — do nothing further**, and treat "seats must sort favourably" as a naming convention.
    Recorded because it is what the system does today, not because it is defensible.

- **Is `advisor/claude` sorting below `julian` a naming accident worth fixing on its own?** Every
  agent seat in this repo is namespaced (`advisor/…`, `agent/…`, `cc/…`, `import/…`) and every one of
  them sorts below the bare human seat `julian`. So **every agent in this repository is permanently
  unable to delete anything a human undo has touched** — the incident is the general case, not bad
  luck. A convention that agent seats sort above human ones would mask this class without fixing it,
  and would silently invert who wins; noted as a hazard, not proposed.

This question is docket-grade and belongs beside [first-principles](first-principles.md) docket 002
(the same atemporality, on the mark register). It is **not** scheduled work and nothing here has been
executed beyond the receipt.

## Record state — audited against the committed record

> **Replica identity** (docket-012's invariant, first use — quote this with any state claim):
> **`txns=86 · positions=12716 · digest=sha256:f5dd53e526c7bc3b`**
> git: record committed as **`0469f45`**, tree `36eeea5` (`git rev-parse HEAD:site/homepage.zettel`).
> Audited via `loadDoc` with both island types registered. **The stale-replica hazard is closed:** the
> worktree and the primary checkout are now byte-identical (`diff -rq` clean, 86 txns each, nothing
> untracked), so this table and CI now describe the same document.

**An earlier revision of this document reported "zero islands / 58 uncontested `add`s / all in
`base.json`". That was false of the record the freeze protects.** It described a *stale replica*: at the
time, the record's transactions were **untracked working-tree files in the primary checkout**, so a git
worktree (which materializes only committed files) saw **9 txn files instead of 86**. See § The
meta-finding — and note that the fix named there has since been applied (`0469f45`).

| | committed record (86 txns) | the stale snapshot that misled revision 1 |
|---|---|---|
| txn files | **86** | 9 |
| `base.json` | identical in both | identical |
| islands | **23 `comment-thread`, all live** | 0 |
| mark ops | **87 — 85 `add`, 2 `remove`** | 58, all `add` |
| minting agents | **`import/html` 58, `julian` 27, `claude-cowork` 2** | `import/html` 58 |
| gloss-family | **25** (23 `gloss` + 2 `xrefgloss`), all literal slip strings | 23 |
| same-`(type,range)` contention | **2 groups** | 0 |
| tombstoned runs | **8** (intra-block in 2 blocks) | 0 |
| blocks / inline marks | **75 / 59** | 74 / 58 |

**Contention already exists — and is currently benign for an instructive reason.** Both groups are
`comment` anchor marks, and both are **same-agent** (`julian`):

```
comment|1025|1044: 5 ops [julian#461:add, julian#465:remove, julian#467:add, julian#471:remove, julian#473:add]
comment|874|893 : 2 ops [julian#572:add, julian#575:add]
```

Within one agent, `pidCompare` reduces to counter comparison, which *is* monotonic — so the newest
append genuinely wins here. This is ADR 012's "solo exactness". It is the second instance of the
pattern named above: correctness holds because something other than the agent-name order is doing the
work. The moment a *second* agent contends for one of these anchors, the guarantee evaporates. Note
also that these live contentions are invisible to Landing 3's differential, because `comment` is not in
`INLINE_TYPES` — only `attributesAt`-based readers (the editor's mark decorations) resolve them.

**The differential is now record-testing.** With the record committed, the shipped test in CI reports
the real document: **DISAGREE: 2 (blocks=75, inline marks=59)**, both flagged `(offset-space-skew)` on
the two blocks containing intra-block tombstones — **18 (the dateline)** and **19 (the opening
paragraph)**. Before the commit it printed AGREE (74 / 58) from the stale snapshot: same code, two
replicas, two honest answers. No test change was needed, and the test stays pointed at the checkout.

### Disposition of the two flags

The flags mean "these blocks could not be compared index-wise", not "the resolvers disagree" —
`marksInRange`'s block-local offsets count **dead** run widths while `attributesAt`'s are live-only, so
indices are incomparable wherever a tombstone sits inside the block. Disposed by comparing each side's
marks by **the text they cover** instead of by index:

- **Block 18 — the dateline — benign and vacuous.** `deadWidthInBlock = 1`; **both resolvers report
  zero inline marks.** There is nothing for either order to win, so the flag is a coordinate-system
  refusal over an empty set. The dateline carries no inline marks at all, which is worth stating
  plainly: **no mark-resolution decision anywhere in this finding can affect it.** (Read-only
  throughout; nothing here asserts on the dateline.)

- **Block 19 — NOT benign. A real defect in `marksInRange`, unrelated to LWW.** `deadWidthInBlock = 40`,
  and the two readings differ in substance:

  | gloss | `attributesAt` covers | `marksInRange` covers |
  |---|---|---|
  | "Orphaned markers are adopted…" | `interpretation at read time` ✓ | `writing the record. The mod` ✗ |
  | "About the length of several novels…" | `100,000-block document` ✓ | `sation bit-identical t` ✗ |
  | "An oracle is a second implementation…" | `to a naive oracle.` ✓ | **dropped entirely** ✗ |

  **Scope caveat on the projection gate's soundness check** (`projection-marks.test.ts`): that
  check is robust to the marksInRange/attributesAt granularity divergence described above only for
  *valueless* overlapping marks. Two overlapping same-type marks carrying **different values**
  would make `attributesAt`'s per-offset winner disagree with `marksInRange`'s per-op value on the
  overlapped sub-range — which the gate would report as a soundness violation. That would be the
  gate correctly surfacing this document's own conflict-rule gap, not a defect in the projection
  fix. Not reachable on today's record (zero overlaps of any kind, of any type).

  Both shifts are exactly **+40** — the block's dead width. Cause is one line:
  [`record.ts:98`](../tools/homepage/src/record.ts) builds the offset index over **all** runs with no
  `deleted` filter (`offset += r.kind === "text" ? r.text.length : 1`), while the block's `text` is
  live-only. So every mark anchored after an intra-block tombstone lands that far right of its words,
  and any mark pushed past the block's range gate (`s >= from && e <= to`) is silently dropped.

  **Lineage — this is the fourth recorded strike of a named family.**
  [`docs/war-stories.md`](war-stories.md) § *"Revision 43" — full-space is the default, live is a filter
  (2026-07-24)* states the lesson exactly: *"full-space is the default space — live is a filter you must
  apply, every time,"* and already counted three victims (the cross-val writer, the abstract truncated at
  LEAF_TARGET, the dead-run concatenation). The sharp part: that story's fix **was** `jsonToBlocks` — it
  taught the function to skip tombstoned **text** and left the **mark offset index** in the same function
  counting them. Same function, same trap, second axis, one year of edits later. Filed as its own entry
  ("The fourth strike"), with the sharpened lesson that *"fixed" belongs to a read, not to a function* —
  when you fix a full-space/live-space bug, enumerate every axis that function reads and state the space
  for each. (It is also the "known adjacent bug" previously noted against `jsonToBlocks`, the dead-run
  mishandling `region-doc.ts` had already fixed for itself — now measured, with a blast radius.)

  **`attributesAt` is correct here.** That is a measured argument *for* Task 3.2's switch, independent
  of the LWW question — though note the switch alone may not restore the dropped third gloss unless the
  block-range gate is fixed too.

**Operational consequence — republishing is now unsafe (new freeze clause 4).** Verified by a read-only
dry run of the real projection (`renderHomepage(serialize(doc), chrome)`, nothing written): the shipped
`site/index.html` has the **correct** anchoring (21 gloss spans; "Orphaned markers…" on
`interpretation at read time`, "About the length…" on `100,000-block document`), but a republish from
today's record would emit the corrupted placements above and is **not byte-identical** to the shipped
page. The published artifact predates the tombstoning edits, which is why it is still right. Nothing is
currently broken for readers; the next republish would break it.

**Note on causation:** committing the record did not cause any of this. The tombstoning edits were
already in the live record; the commit made them visible to the worktree and to CI, turning a latent
defect that no gate could see into a measured one. That is docket 012 paying for itself immediately.

## The meta-finding — the record's transport was never exercised

Docket-grade, and larger than the LWW question:

> **The live record exists in exactly one working tree.** Its 86 transactions have never been
> committed, so git — the record's intended "dumb relay" transport — has never actually relayed it.
> Every worktree session therefore reads a **stale replica** and every "verified against the record"
> claim in such a session is *copy-relative*, silently. This document's own first revision is the
> worked example: it audited 9 txns, concluded "zero islands, zero contention", and was wrong about
> the artifact it was written to protect.

The failure mode is structural, not procedural — no amount of care makes a worktree see untracked
files, and the sneakernet protocol's whole premise (append-only files, relayed by any dumb transport)
is untested until the files travel. **The fix is not discipline, it is the commit**, which is Julian's
to run and already scripted. Until then, any session reasoning about record *state* (not record *code*)
must audit the primary checkout explicitly and say which replica it read.

Corollary worth keeping: this is the system's own thesis turned on its authors. In a design whose
premise is that state diverges honestly and readers reconcile, **two readers disagreeing about the
record is far more likely to mean two replicas than one wrong reader.**

## Options (Julian's decision — none executed, none defaulted)

**Process note, binding.** This is the model-semantics call Julian gated to himself. It gets a **design
session on this document** — not a drift into an implementation plan, and not a default. Nothing below
is scheduled work. B is written up as the *recommendation* (it makes retirement mean what it says
without touching every register) and that is a recommendation only; A, C and D remain live, and the
right answer may be a combination or none of them.

**A. Model change — put a temporal component in the LWW key.** Make "newest wins" true (Lamport
`seq`/hybrid logical clock participating before, or instead of, agent name). Largest blast radius:
changes ADR 012's accepted semantics for every register, and ADR 012 line 206 notes `pidCompare`
"stays agent-first for every other op family" — this is the rewrite that section contemplates and
declines. Must preserve convergence (the current winner is a commutative/idempotent max over all ops).

**B. Model change — make `remove` unconditional retirement rather than a competing LWW claim.**
Julian's formulation: migrations should use *unconditional remove + add*, not competing adds. Smaller
and more principled than A: a `remove` over an add's exact anchors retires it regardless of pid, so
retirement stops being a popularity contest. Needs its own interrogation (what does a concurrent
`add` after a `remove` mean? does this reintroduce an ordering dependence?), but it is the option that
matches how retirement is *meant* to read.

**C. Record-level repair, no model change — append a dominating re-add.** Append-only, executable
today. **Corrected from the proposal as stated:** appending `remove` ops for the superseded
`import/html` adds does **not** work. Probe-verified, all three variants:

| appended repair | winner after canonicalization | rendered |
|---|---|---|
| `remove` under `cc/repair` | `import/html` add (unchanged) | old slip — **no effect** |
| `remove` under `zz/repair` (dominating) | `zz/repair` remove | **gloss disappears entirely** |
| re-add of the handle under `zz/repair` | `zz/repair` add (handle) | correct, via the island |

Because every competing op shares one `type|s|e` key, exactly **one** op wins — the `pidCompare`-max.
A `cc/*` op can never be that (`"cc/…"` < `"claude-cowork"` < `"import/html"`), so more appends under
`cc/` change nothing; and a *winning* `remove` erases the gloss rather than handing it to the island.
The only append-only repair that works is a **re-add under an agent id that sorts above the original
author** — which is precisely the "synthetic highest-sorting agent id" ADR 012 §(c) **considered and
rejected on attribution grounds** ("the op log is the authorship record… stamping someone else's undo
with a fabricated always-wins identity would misrepresent who made the change"). Whether a
*maintenance/migration* op is a different case from an *undo* op on that principle is a genuine
question — a migration is not claiming authorship of prose — and it is Julian's to answer. Note also
that this repair pattern would have to be applied per-mark forever, and its correctness would depend
on the alphabetical relationship between agent names. Live-record scope for this option: **25 marks
across two authors** (`import/html` 23, `claude-cowork` 2), so a dominating repair agent must outrank
both.

**D. Don't migrate the live record.** Keep legacy string-valued marks as the published form; use
gloss islands only for newly authored glosses (which have no competing original). Avoids creating
this contention class at all. Costs the uniform island model on old content, and leaves two gloss
representations in the record indefinitely.

## Freeze

Prophylactic, in force until this settles:

1. **DISSOLVED BY RETIREMENT, not by permission (2026-07-28).** The defect is fixed
   ([ADR 019](decisions/019-retirement-by-name.md)): the migration now retires the original BY
   NAME, so no ordering — append, replay, or `serialize()`'s canonical `pidCompare` — can revive
   it, and `gloss-migration-lww.test.ts`'s `todo` is a passing gate. **The migration will not be
   run against `site/homepage.zettel` at all.** The homepage retires as a finished artifact once
   Julian publishes Revision 4; there is no reason to alter a retiring museum's originals. So this
   clause does not lift into an ordinary permission and then get exercised — **its subject goes
   away.**

   **The dry run WAS the deliverable.** What the record needed from this slice was proof that the
   mechanism is sound, not the alteration itself. Against a COPY
   (`txnFiles=156 · markOps=147 · digest=sha256:bc7a6a6c06d35809`): the rendered reading is
   **byte-identical before and after** — 75 blocks, 24 gloss marks, all 24 resolving handle→island
   body text, `readGlosses` agreeing 24/24. A pure representation change, visible to no reader of
   the page. Which is also the argument for not running it: a migration whose entire observable
   effect is nil has nothing to offer a document that is about to stop changing.

   **Where the mechanism DOES earn its keep is forward, not backward.** Every document written
   after this lands is born under final mark semantics — retract honest by construction, no legacy
   key-form remove ever emitted by a new writer, and the re-anchor failure class pinned in this
   slice is a *fresh-document* hazard rather than a museum one. That is why the work landed before
   the next lane's first keystroke rather than being deferred with it.

   **Correction to this document's own arithmetic, kept rather than rounded away:** "25 legacy
   gloss-family marks" is **24 migratable + 1 already superseded**. `12428.import/html` at
   `[947,968)` shares its exact range with `733.julian`'s handle-valued add *and* `738.julian`'s
   key-form remove — Julian had already re-made that gloss as an island by hand. It rendered
   nothing before the migration and would render nothing after. Five gloss ranges are contended
   this way. Relatedly, ADR 019's "the live record contains 2 legacy key-form removes" counts
   julian's two; this replica has **three more** from agent `julian-check`.

   **Dry run, against a COPY** (`txnFiles=156 · markOps=147 · digest=sha256:bc7a6a6c06d35809`):
   the rendered reading is **byte-identical before and after** — 75 blocks, 24 gloss marks, all 24
   resolving handle→island body text, `readGlosses` agreeing 24/24. So the migration is a pure
   representation change, visible to no reader of the page.

   **Correction to this document's own arithmetic:** "25 legacy gloss-family marks" is **24
   migratable + 1 already superseded**. `12428.import/html` at `[947,968)` shares its exact range
   with `733.julian`'s handle-valued add *and* `738.julian`'s key-form remove — Julian had already
   re-made that gloss as an island by hand. It rendered nothing before the migration and renders
   nothing after. Five gloss ranges are contended this way. Relatedly, ADR 019's "the live record
   contains 2 legacy key-form removes" counts julian's two; this replica has **three more** from
   agent `julian-check`.

2. **No compaction and no re-serialization of `base.json`.** **Still in force, but the reason has
   narrowed.** The original reason — that a base rewrite would persist `pidCompare` order and
   destroy the arrival-order information the migration leaned on — **no longer applies to the
   migration**, which now leans on nothing but op ids. What survives is the general caution: a
   rewrite still converts a transient render-time ordering into a durable one, and any *future*
   append-order reasoning would be silently pre-empted by it. Since ADR 019's whole lesson is that
   append-order reasoning was never sound, the honest framing is that this clause now guards
   against re-introducing the mistake rather than against losing something valuable. Julian's to
   lift whenever he likes; nothing in the codebase depends on it.

3. ~~**Commit the record before reasoning about its state.**~~ **DONE — `0469f45`** (86 txns, nothing
   untracked). Retired. The surviving practice from it is docket-012's invariant: quote a replica
   identity (txn count + digest) with any claim about record state.
4. **Do not republish `site/index.html` from the record** — **the blocking defect is FIXED; this clause
   now awaits only Julian's word to lift.** A republish *had* silently re-anchored two glosses onto
   mid-word garbage and dropped a third. **The shipped page is correct because it predates the
   tombstoning edits; the freeze protects readers from the next publish, not the current one.** This
   clause was always independent of the LWW decision and needed only the offset-index repair — not the
   four-option design session.

   **Repair landed** (`6aad340` + `d9cef39`): `record.ts` now resolves mark offsets in the block's own
   coordinate space (live when projecting, full under `showDeleted`), clips rather than drops marks that
   straddle a block boundary, and names/guards the full-space helper so it cannot mislead again. Shipped
   with `tools/homepage/test/projection-marks.test.ts` — **the gate the golden one was never designed to
   be**: it renders the real record and asserts soundness (every reported mark's covered text is attested
   by `attributesAt`) plus no-drop completeness. Verified to **fail on the pre-fix code** (3 of 4 subtests
   red, failure output matching the measured bug) and pass after — a gate that passed both ways would
   have been worthless.

   **Post-fix republish dry run** (read-only, nothing written): the three glosses now land correctly —
   `interpretation at read time`, `100,000-block document`, and `to a naive oracle.` (the dropped one is
   back). Gloss spans 21 shipped → 23 in a would-be republish; the difference is legitimate newer content
   the shipped page predates, not corruption. Output is *not* byte-identical to the shipped page, which is
   now the expected and correct outcome — the record genuinely carries newer edits. **Republishing is
   therefore a normal content update again, and it is Julian's to run.**

**Scope of the hazard, stated precisely against the live record** (this replaces an earlier,
snapshot-based claim that "a base rewrite reverts nothing today"):

- **Running the migration is the live trigger.** All 25 gloss-family marks are minted by agents that
  outrank `cc/gloss-migrate`, so the revert would happen at *render*, immediately, with no rewrite
  involved.
- **A base rewrite reverts no gloss today**, because the migration has not run — there is no competing
  handle-valued `add` to lose. That much of the earlier framing survives.
- **But "no contention exists" is false**: two `comment`-anchor groups are already contended (5 ops and
  2 ops). They are safe *only* because both are same-agent (`julian`), where the counter order is
  monotonic. A rewrite does not disturb that — `pidCompare` order and arrival order coincide for a
  single agent — so the honest statement is that the base-rewrite hazard is **latent, not active**: it
  arms the moment a second agent contends for an existing anchor, or the migration runs. Given that
  overlapping comment threads are ordinary imminent usage, "latent" is a schedule, not a reprieve.

This remains a **pre-incident finding** — nothing in the published record is currently wrong — and the
freeze is free insurance that keeps the ordering question from being answered by accident.

## What is gated on this

- **Landing 3 Task 3.2** (switching `record.ts`'s resolver to the model's `attributesAt` semantics)
  is **held**. The switch is byte-identical today and does not change the migration outcome (both
  reduce to `pidCompare` post-`serialize`), but it would ratify the premise this finding falsifies —
  that `record.ts`'s append-order "expresses later-migration-wins". It does not, through the render
  path. Julian's instruction: investigate first, then switch; not-switching is not on the table.
- `record.ts` stays unswitched; Landing 3's differential stays committed as the permanent regression
  guard for the resolver-divergence class it *can* see (overlapping different-range same-type marks).

## Evidence index

- `tools/homepage/test/gloss-migration-lww.test.ts` — the committed round-trip pin
  (serialize → deserialize → assert the migrated handle mark wins). Currently a failing `todo`: it
  encodes the invariant this finding says is broken.
- `tools/homepage/test/mark-resolution-differential.test.ts` — Landing 3's differential (AGREE over
  the live record: 74 blocks, 58 marks) plus a positive control proving it detects real divergence.
- [ADR 012 §(c)](decisions/012-undo-barriers-and-delivery-order.md) lines 113-147, 162-206 — the rule,
  the attribution-grounds rejection of synthetic dominating ids, and the cross-agent asymmetry.
- [ADR 018](decisions/018-homepage-mark-supersession.md) — the seq-LWW-vs-`attributesAt` divergence ADR,
  now carrying a measured correction section: its Context §1 premise, its migration rationale, and its
  prediction about which cases diverge are each wrong about the running system.
- [first-principles](first-principles.md) docket 002 — where the principle question lives.
- `packages/model/src/liveness-cross-agent-revise.test.ts` — the field mechanism at model scale:
  the weave, the re-seated single-variable control, and the permanence of the bar. Proved live by
  removing the register's strict-outrank guard (`ops.ts`), which reddens the two mechanism tests and
  correctly leaves the two controls green.
- `tools/zettel-cli/test/write-survivors.test.ts` — the same failure end to end through the CLI, plus
  the receipt that now reports it and the no-watermark control proving the receipt stays silent on a
  clean write.
- `tools/zettel-cli/src/write-survivors.ts` — the re-read receipt itself, and why it asks about
  positions rather than rendered text.

## Note on Landing 3's brief

The instruction Landing 3 was started with said the differential "will LIKELY disagree (record.ts uses
append-order deliberately, because id-order can't express 'later migration op wins')". That expectation
traces to ADR 018's § "Why the divergence exists" and is the belief this finding corrects: append-order
is not what the publish path does, so there was never a disagreement of that kind to find. The
differential agreeing is the *evidence* for the finding, not a null result.
