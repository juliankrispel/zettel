# Structured writes, slice two — the remaining verbs onto the canonical builder

- **Date:** 2026-08-19
- **Status:** APPROVED 2026-08-19 by advisor ruling (§10) — all four §9 recommendations
  accepted; three pins, folded into §4, §6.4, and the task board (row 76). Proceed to plan.
- **Parent:** `docs/superpowers/specs/2026-08-15-structured-writes-v2-design.md` (slice one,
  merged `4b1464ab`, CLI 0.16.0) and its instrument,
  `docs/superpowers/audits/2026-08-15-builder-refusal-table.md` (the per-verb mutation table)
- **Sequencing:** ruled by Julian 2026-08-19 — this slice executes next; reply-branches is
  parked behind it (`docs/superpowers/plans/2026-08-19-reply-branches.md`, park stamp
  `e15b3f36`)
- **Author seat:** cc/structured-writes-slice-two-spec

---

## 0 · The law, stated first because everything else is its consequence

**Zero behaviour change.** Same verbs, same flags, same refusal conditions, same refusal texts,
same receipts (stdout, stderr, and exit codes), same `meta.door` stamps, same transaction
shapes and file sets. This slice's whole acceptance is the parent spec's own sentence: *"nothing
visible changed, and every row's gate now reds on the builder mutation."*

**Any behaviour delta discovered during migration is a stop-and-report, never a drive-by fix —
even when the old path's behaviour looks wrong.** A defect found during migration gets its own
board row and lands separately, or the differential gates cannot tell fixes from regressions.
This spec itself found five such deltas-in-waiting during its survey (§6); they are pre-filed as
board-row candidates precisely so no implementer "helpfully" fixes one mid-migration.

Second law, inherited verbatim from the parent's §Consolidation, as corrected by the audit:
**"the canonical builder" means the choke point for that door's input shape** — one named,
mutation-gated function that owns vocabulary policy, containment checks, and refusal text for
every door that parses that shape. Not necessarily one function system-wide, and not necessarily
in `packages/*` — `quotedTarget` (a `zettel-cli` module) is already one of slice one's three.
The property policed is not "is there exactly one function" but **"does any row's refusal come
from a branch the choke point does not own"** — a private door.

---

## 1 · Scope — the enumeration, re-derived (the audit's own method)

The audit's blank-gate rows are the to-do list, but its line numbers and its count have both
decayed, as it predicted of itself. Re-derived from the current tree for this spec (all sites
cited below re-verified; the plan re-derives again at execution time, per house rule):

- `writeTxn(dir` is now **19 call sites**, not 18: `cmdRule` (`index.ts:1637` area) is a
  **twelfth unmigrated CLI write path** the audit predates — the `rule` verb landed with
  question-cards, writes through `buildQuestionRuling` (`packages/marginalia/src/comments.ts`,
  via `Client.rule`, `client-core.ts:1110-1116`), and has no gate row anywhere.
- The audit's other eleven blank rows stand: `image`, `init`, `comment`, `revise/legacy`,
  `remove`, `reply`, `answer`, `resolve`, `react`, `retract`, `mark`.

**In scope: twelve CLI write paths** — the audit's eleven plus `rule`. Recording the count
correction rather than quietly matching the kickoff's "eleven" is the same move the audit made
against its own brief's "13" (§3 note), and for the same reason: the enumeration is measured,
not remembered. (`rule`'s inclusion is flagged as review question Q1, with inclusion
recommended: a blank row left blank on purpose is a decision; a row missing from the table is a
hole.)

**Out of scope, named (§7):** the ten browser rows, the two other `Client` surfaces
(`tools/collab-proto/web/main.ts`, `tools/homepage/web/main.ts` — frozen artifacts per the
audit's own scoping note), and the non-verb write paths `undo`/`redo`/`commitLocal`
(`client-core.ts:703-718, :849-876` — they bypass `commit` but stamp doors via `writeFile`;
they are editor machinery, not CLI verbs, and no verb reaches them).

---

## 2 · What the survey found the twelve actually look like

The full census (per-verb refusal inventory, receipt templates, door threading, transaction
shapes) was taken for this spec from the current tree; its load-bearing facts are folded into
§3's table and §5/§6 below. Three structural classes emerged, and they define what "migrate"
means per row — because for most rows **the op construction is already canonical and the work
is naming, de-duplicating, and gating, not moving code**:

- **Class A — already on a `packages/marginalia` builder** (7 of 12): `comment`
  (`buildComment` + `buildReplyRich`), `reply`/`answer` (`buildReplyRich` via `buildBeats`),
  `resolve` (`buildResolve`), `react` (`buildReact`), `retract` (`buildRetractReply`/
  `buildRetractThread`), `rule` (`buildQuestionRuling`). Migration here = affirm the builder as
  the row's choke point, verify no CLI-side branch duplicates its policy, and write the gates.
- **Class B — ops inline in a `Client` method, no named builder** (4 of 12): `image` and
  `revise/legacy` (both reach `buildAppendOps`, `client-core.ts:277`, plus
  `replaceBlockInlineMarkdown`'s inline ops for the single-block fork), `remove`
  (`Client.deleteRange`, `client-core.ts:1093-1098`, inline `spliceAt`), `mark`
  (`Client.replaceMarkerMark` / `unsetMarkerMark`, `client-core.ts:1061-1091`, inline
  `retireMark`+`addMark` — the ADR 019 retire-then-add shape). Migration here = **bless the
  `Client` method as the named choke point** and gate it in place. Extracting these into
  `packages/*` is structure, not behaviour, and is explicitly not this slice (§7) — movement
  without a behaviour need is risk without payoff under a zero-change law.
- **Class C — ops hand-rolled in the CLI file itself** (1 of 12): `init`
  (`init.ts:47-51` builds `tx(..., spliceAt(doc, 0, 0, [marker(id, "paragraph")]))` from
  `@zettel/model` primitives inline — the only path in the system with no builder anywhere).
  Migration here is the one place code moves: the birth construction becomes a named function
  on the shared seam (recommended: `Client.birth(door, time)` beside `Client.edit`, since
  `init.ts` already holds a `Client`), byte-for-byte the same op, same `origin: "init"`, same
  `door: "init"`, same claimed `time: 0`. (Q3 offers the leave-in-place-with-a-gate
  alternative.)

**Post-inversion forms ride along by construction.** The builders being affirmed are already
the post-inversion ones: `buildComment` files the thread unplaced via `island-file`
(no marginalia region minted, inversion §4/G3); `buildRetractThread` retires by name through
`requireIsland` + `retireIsland`; `buildRetractReply`'s splice-delete stays inside the body
slot. The migration carries these forms exactly because it touches none of them — and S2-G4
(§5) holds the proof: the inversion's frozen fixtures re-run untouched.

---

## 3 · The per-verb table

One row per path. **`choke point(s)`** names the function(s) whose silencing must red this
row's gate (S2-G5). **`stays at the door`** is addressing/syntax that remains in the cmd body —
`requireHandle` grain checks, arity guards, flag-scope guards — per the parent spec's split:
doors do syntax conversion; the choke point owns policy. **`txns`** is the file-set shape the
differential must compare (S2-G1). Sites are current-tree and decay; the plan re-derives.

| path | door(s) | choke point(s) | stays at the door | txns | frozen oddities the gates must capture, not fix |
|---|---|---|---|---|---|
| `image` | `image` | `refuseTables` + `validateForAppend` + `buildAppendOps` (`client-core.ts:48-93,277`) — shared with `append/markdown`, already mutation-gated by slice one | file-exists + format checks (`image.ts:8-18`); placement via `appendPlacement` (`structured-writes.ts:358-396`, already canonical for placement) | 1 (+ asset copy, ordered not atomic) | builder refusals say `zettel append:`, never `zettel image:`; alt text bypasses `imageMarkdown`'s sanitizer (§6.1 — bug-for-bug) |
| `init` | `init` | none today → the named birth builder (Class C move) | seat resolution/prompt, record-name refusals (`shelf.ts:88-130`), dir-not-empty (`init.ts:35-39`) | 1 txn + `base.json` write | no `requireAgent`, so no ` as <seat>` suffix — identity is inlined at dispatch (`index.ts:1910-1919`); `time: 0` claimed deliberately |
| `comment` | `comment` ×2 | `buildComment` (no refusal by design — unconditional mint) + `validateReplyBlocks` (`comments.ts:399-450`) for the opening reply | `requireBodyBlock`; the empty-block refusal `"zettel: cannot comment an empty block"` (`index.ts:518`) — **policy at the door, candidate to move iff provably invisible (§6.3)** | 2 when text given, 1 when not; **mint both, then write both** (`index.ts:519-536` — reply refusals must not orphan a thread on disk) | opening reply skips `buildBeats` — `---` is not a separator here |
| `revise/legacy` | `revise/legacy` | `refuseTables` + `validateForAppend` + containment (`client-core.ts:950-1001`) — slice one's choke points reached through `replaceBlockMarkdown`'s two forks | `requireBodyBlock`; the `￼` object-placeholder refusal (`index.ts:561-573`); `oldText === newText` **silent success exit, zero txns** (`index.ts:574-577`) | 1 or 0 | receipt tail `replaced:\n<oldText>` uses `console.log` — trailing newline appended, unlike `remove`'s payload-owns-EOF; `warnSurvivors` on stderr |
| `remove` | `remove` ×N | liveness stale-guard in `commit` (`client-core.ts:677`, text `liveness-guard.ts:148-159`) — `deleteRange` itself validates nothing (Class B: bless `deleteRange` as the named point; guard included) | duplicate-handle refusal (`index.ts:851-855`); per-handle `requireBodyBlock`; descending-offset write order over one pre-read (`index.ts:866-869`) | **N — one per handle, written in-loop; NOT whole-write across handles** (guard can refuse handle k with 1..k-1 durable) | payload owns EOF (`process.stdout.write`); output in document order, reverse of write order; `NOT REMOVED:` stderr via `warnSurvivors` |
| `reply` | `reply` ×N beats | `validateReplyBlocks` + `blockKindMarks` (`comments.ts:399-450,532`) | `requireHandle` accept thread/reply; `buildBeats`' zero-beat refusal (`index.ts:460-464`); `splitBeats` fence law (`beats.ts`) | N beats: **all built (and refusable) before any write** (`index.ts:915-916`) | builder texts say `reply:` whatever the door; `printInteractionReceipt` two-line tail; roster-absence stderr degradation |
| `answer` | `answer` ×N beats | same as `reply` | the named wake-file exemption (`index.ts:930-956`) — `resolveHandle` (never throws) then `wakeContextFromFile`, refusal only when both miss; best-effort lease ack (stderr on failure, never a refusal) | N beats, build-then-write | receipt echoes `targetArg`, which may be a FILENAME; texts say `reply:` here too |
| `resolve` | `resolve` | none — `buildResolve` is an unconditional one-op mint (`comments.ts:562`); choke point for addressing is `requireHandle` | reply→thread grain widening (a courtesy, announced in the receipt: `` `resolved ${thread} via reply=…` ``) | 1 | resolving a nonexistent/retracted/already-resolved thread succeeds silently — frozen |
| `react` | `react` (2 arms) | none in `buildReact` (unconditional, `comments.ts:576`); addressing choke = `requireHandle` ×2 + the cross-thread refusal (`index.ts:1178-1187`) | arity split; misplaced-emoji refusal (`index.ts:1148-1159`); emoji never validated (documented as deliberate) | 1 | receipt template duplicated verbatim at both arms (`index.ts:1162,:1189`) — §6.4 |
| `retract` | `retract` (3 arms) | `replyBlockRange`'s loud not-found (`comments.ts:629,:645`) and `requireIsland`/`retireIsland` (`comments.ts:803-826`); liveness guard in `commit` | grain-governs rule (reply never widens); cross-thread refusal (`index.ts:1207-1212`); the `SIBLING` cell for blocks (`handles.ts:57` → "Try 'zettel remove …'") | 1 | **no `warnSurvivors` despite splice-deletes** — frozen; two of three receipt sites byte-identical |
| `mark --set` | `mark` | none in `replaceMarkerMark` (Class B bless; ADR 019 retire-then-add inline, `client-core.ts:1061-1079`); policy chokes at the door today: structural-mark denylist (`index.ts:1653-1660`) | XOR guard; `requireBodyBlock`; `parseMarkValue` never refuses (deliberate pass-through) | 1 (+ a full post-write re-read for the `now holds:` receipt, incl. a second `requireAgent`) | `--set`/`--unset` have NO verb-scope guard in `main()` (silently ignored on other verbs) — frozen |
| `mark --unset` | `mark` | none in `unsetMarkerMark` (bless); door owns the four unset refusals (`index.ts:1685-1707`, incl. ambiguity refusal + read-before-write) | as above | 1 | |
| `rule` | (plan re-derives) | `buildQuestionRuling` (`comments.ts`, the one-txn three-act tap) via `Client.rule` (`client-core.ts:1110-1116`) | (plan re-derives — the census that fed this table predates deep survey of `rule`) | 1 | Q1: in scope by recommendation; its row's details are the plan's first re-derivation task |

**The structural-mark denylist is the one named policy-at-the-door this table does not move.**
It refuses `blockType`/`parent` through `mark --set` because "structure answers to the
containment policy that append and revise consult" — but moving it into `replaceMarkerMark`
would change *browser* behaviour (no browser path calls `replaceMarkerMark` today, so the move
is currently invisible — yet the denylist's text names CLI verbs as remedies, which a
non-CLI caller should never receive). It stays at the door, recorded here as a decision rather
than an oversight. Same ruling for `comment`'s empty-block refusal unless §6.3's invisibility
proof lands.

---

## 4 · The characterization harness — how zero-change becomes a gate

The differential the kickoff asks for ("old path vs builder") needs the old path alive to
compare against. It is alive in exactly one place: **the merge base**. So the gate is
characterization, extending `doors-converge.test.ts`'s precedent rather than inventing a second
differential shape:

1. **One scripted scenario corpus per verb** — success cases covering every receipt branch the
   table names (e.g. `remove` single and multi; `reply` one beat and three; `comment` with and
   without text; `mark --set` with and without a prior claim; `revise/legacy` the unchanged
   early-exit) **and refusal cases covering every door-level and choke-point refusal** in the
   row. Scenarios run the CLI as a subprocess against temp records (the
   `builder-is-the-only-refuser.test.ts` harness idiom), with **no `--server`** (so
   `mintableSeats` degrades deterministically to `seatsInDoc`) and a fixed `ZETTEL_AGENT`.
2. **Golden captures, recorded at the merge base and committed frozen** (`fixtures:` commit):
   per scenario — stdout, stderr, exit code, and the full `txns/` listing with each file's
   bytes after normalization.
3. **Normalizations, named and closed — and ACCOUNTED (Pin 1, ruled 2026-08-19).**
   *(Amended 2026-08-20, post-merge: "exactly two" became exactly THREE. The first
   cross-checkout replay — main's, after the merge — redded 7 reply/answer scenarios whose txn
   bytes were byte-identical to the goldens: the settle recipe in those receipts embeds
   `cliInvocation()`'s absolute loader/entry paths, location-dependent output BY DESIGN. The
   harness now tokenizes its own two invocation strings (`«TSX_LOADER»`, `«CLI_ENTRY»`),
   anchored to the exact resolved constants, counted as `normalized.selfPaths` and asserted
   like the other strips. Any other absolute path in a capture still fails. The goldens were
   regenerated once for this — the reviewed diff shows only tokenization and the new count
   field, zero txn-byte changes.)*
   - `meta.time` stripped (wall-clock per process spawn — `doors-converge`'s own reasoning;
     note `init` needs no strip: its time is a claimed literal `0`, so `init` compares
     byte-exact including time);
   - the pre-dispatch `stalenessWarning()` stderr lines stripped (they compare the binary's
     commit to the checkout's and would differ between the merge-base capture and the migrated
     tree for reasons that are not the verb's behaviour), with the match **anchored tight** to
     the warning's exact leading token, never a loose contains-match.
   **Each strip counts and reports what it removed, per scenario, and the count is asserted**:
   a scenario's golden records how many `meta.time` keys and how many staleness lines its
   capture normalized away, and the comparison run must normalize away exactly that many. A
   normalizer that silently eats an unexpected third line is a gate that passed for the wrong
   reason — the setup-evidence failure in harness form.
   Everything else — refusal texts, receipt templates, `actingSuffix`, `meta.door`,
   `meta.message`, op bytes, file names, file COUNT and ORDER of writes — compares
   **byte-identical**.
4. **Byte-identity is the comparison class for all twelve rows.** The kickoff allows
   ops-normalized-by-id where allocation makes bytes differ; the survey says it never has to:
   every row's allocation is a pure function of (record state, input, seat), and a zero-change
   migration by definition does not reorder minting. So the id-substitution normalizer
   (`doors-converge`'s order-of-first-appearance map over `{"agent","counter"}` objects) exists
   in this harness **only as the documented downgrade path**: a row may use it only with a
   written justification in the row's gate file explaining which allocation moved and why that
   is not a behaviour change — and a row that *needs* it unexpectedly is itself a
   stop-and-report, because the migration changed minting.
5. **Refusal cases assert the txn-listing too** — the parent's gate-3 pattern (same directory
   listing, same names, not merely same count). The listing asserted is the **captured** one,
   not an assumed-empty one: `remove`'s mid-loop refusal legitimately leaves handles 1..k-1
   durable, and the capture freezes exactly that.

This harness IS S2-G1 and S2-G2 below; they are named separately because they can red
separately (a record-effect drift with an identical receipt, and vice versa).

---

## 5 · Gates

House practice assumed throughout: prove each gate red first, at gate granularity, mutations
restored from pristine copies; gates named by test name in the plan, never by line.

- **S2-G1 — record-effect characterization, per verb.** For every corpus scenario: the migrated
  tree's txn file set (names, order, normalized bytes) equals the frozen merge-base capture.
  Red-proof per row: silence that row's choke point (S2-G5's mutation) or perturb its op
  construction — the row's scenarios red, neighbours stay green.
- **S2-G2 — receipt identity, per verb.** stdout, stderr, and exit code equal the frozen
  capture, success and refusal cases alike. This freezes the whole census surface: `NOT
  REMOVED:` stderr, payload-owns-EOF, `now holds:`, `interaction not settled:`, roster-absence
  degradation, the `zettel append:`-worded texts reached via `image`, the `reply:`-worded texts
  reached via `answer`, and every ` as <seat>` suffix (including `init`'s absence of one).
- **S2-G3 — door census.** Per scenario, each written txn's `meta.door` equals the baseline
  (the audit's `stamps its door` column: `image`, `init`, `comment`, `revise/legacy`, `remove`,
  `reply`, `answer`, `resolve`, `react`, `retract`, `mark`, plus `rule`'s re-derived value).
  Includes the audit §7 trap arm: an `image` scenario asserting `meta.door === "image"`, never
  `append/markdown`, since `image` writes *through* `cmdAppend`. Also one composed arm:
  a `-m` write through a migrated verb carries both `meta.door` and `meta.message` (the
  parent's gate-8 spread-order pin, re-run on this slice's paths).
- **S2-G4 — the inversion's frozen fixtures re-run untouched.** `pre-ship-reading.test.ts`
  (over `packages/marginalia/test-fixtures/pre-ship.doc.json`/`.rows.json`) and the
  reply-branches-era B-G1 fixture if merged by then — green with **zero edits under
  `test-fixtures/` and `fixtures/`**, asserted by `git diff --stat` empty over those paths at
  the end of the branch. The migration may not move a byte of any reading.
- **S2-G5 — the mutation table completes.** Every migrated row joins the `MIGRATED` list in
  `builder-is-the-only-refuser.test.ts` (or a sibling gate file per runner constraints), each
  row exercising a refusal its choke point owns; the audit document gains the twelve rows'
  gate names and a recorded mutation round: each choke point silenced in turn, **every row
  that names it reds, and no other row moves**. Rows whose choke point is shared
  (`image`+`revise/legacy` lean on slice one's three; `reply`+`answer`+`comment` share
  `validateReplyBlocks`) are expected to co-red under one mutation — the gate asserts the
  exact expected red-set per mutation, so a private door shows up as a row that *stays green*
  when its named choke point is silenced.
- **S2-G6 — gate-liveness sweep** (house): at branch end, re-run every mutation named above
  from a pristine tree and confirm each reds exactly its predicted set; plus the existing
  suites at their counted baselines and `node scripts/typecheck-all.mjs` with debt unchanged.

---

## 6 · Findings pre-filed as board rows — deltas this slice must NOT fix

Each of these was found by this spec's survey. Each is a real or arguable defect. **All are
frozen bug-for-bug by S2-G1/G2, and each gets its own board row filed with the plan's first
task** — that is the stop-and-report law working ahead of time instead of mid-migration.

1. **`image` alt-text bypasses the sanitizer.** `image.ts:24` hand-rolls
   `` `![${alt || basename(source)}](${relative})` `` instead of calling `imageMarkdown`
   (`client-core.ts:496-499`), whose asset-path refusal and `]`/newline alt sanitizer therefore
   never run from the CLI; `Client.appendImage`/`insertImage` are dead from the CLI. An alt
   containing `]` or a newline reaches the record unescaped today. The migration keeps the
   hand-rolled string exactly; the row proposes the sanitizer fix separately.
2. **`remove` is not whole-write across multiple handles.** The liveness guard refuses inside
   the per-handle loop, so handle k's refusal leaves 1..k-1 durable. Frozen; the row asks
   whether multi-remove should build-then-write like `reply`'s beats.
3. **`"zettel append: empty markdown"` exists twice** (`append.ts:90`, `client-core.ts:744`)
   for two different conditions under one string — the exact private-door shape this slice
   exists to end, EXCEPT that collapsing them changes which code path emits a byte-identical
   refusal, which is invisible… until the conditions diverge. The row decides the collapse;
   this slice freezes both. Same row covers the near-dup `"zettel revise: empty markdown"`.
4. **Duplicated receipt templates** (`react`'s two arms, `retract`'s two of three,
   `printInteractionReceipt` vs `cmdSettle`'s near-pair) — extraction into one template
   function per pair is invisible IF byte-identical, so it is *permitted within this slice
   only where S2-G2 stays green with zero normalization changes*; anything needing a wording
   nudge goes to the row instead. **Bisectability (Pin 2, ruled 2026-08-19): every such
   de-duplication lands as its own commit, never folded into a row's migration commit** — a
   characterization red must always bisect to exactly one kind of change.
5. **Builder refusal texts name the wrong verb through some doors** (`zettel append:` via
   `image`; `reply:` via `answer` and `comment`). Frozen; the row notes `commit`'s
   `door.split("/")[0]` precedent (`client-core.ts:678`) as the shape a fix would take.

(6., recorded but needing no row: `mark`'s `--set`/`--unset` lack `main()` verb-scope guards
and are silently ignored on other verbs — same class as item 5's "looks wrong, stays": frozen,
and noted in the audit table's row so it is a decision, not a discovery.)

---

## 7 · Out of scope, named

- **Images-in-replies.** Unlocks *after* this slice by reopening R-1 with its own
  scope-not-principle receipt, per the structured-writes record. Nothing here builds toward it
  except the consolidation itself.
- **Any new verb, any flag change, any refusal-condition change.** No new surface, no new
  vocabulary.
- **Branches' `in-reply-to` parameter.** Lands in the parked reply-branches slice, on top of
  the migrated builder; this slice keeps `buildReplyRich`'s and `Client.replyMarkdown`/
  `replyBlocks`' signatures stable so that plan's rebase-check (its park stamp) finds only
  moved line numbers, not moved shapes.
- **The ten browser write paths and the two frozen `Client` surfaces** (collab-proto/homepage
  mains). The browser rows share the same `Client` methods this slice blesses and gates, so
  they inherit the choke points' coverage indirectly, but their own gate rows stay blank and
  honest, per the audit's scoping note.
- **`undo`/`redo`/`commitLocal`** — editor machinery, not verbs (§1).
- **Relocating Class B choke points into `packages/*`.** Blessing-in-place is the migration;
  extraction is structure for a later slice to want on its own evidence.
- **Retiring any thin verb.** The parent's door counting exists so that decision is made on a
  count; this slice only makes the verbs thinner.

## 8 · Version and changelog

**Patch.** A reader of the help text has nothing new to learn and nothing to unlearn — that is
this slice's acceptance criterion, so a minor bump would be self-refuting. The entry documents
the consolidation and names the gate that proves invisibility ("twelve write paths
characterized at the merge base and held byte-identical; builder mutation table complete").
When in doubt, patch — and this slice is built to leave no doubt.

## 9 · Questions for review (recommendations marked)

1. **`rule` in scope?** The re-derived enumeration has twelve rows, not the audit-era eleven.
   **Recommended: in scope** — a measured enumeration is the scope list, and `rule` is
   Class A (its builder already owns the one-txn three-act shape), so its cost is one corpus
   + one table row. Alternative: defer with a named blank row, kickoff-literal.
2. **The invisible de-duplications (§6.4).** Extraction of byte-identical receipt templates
   within this slice where S2-G2 proves invisibility — **recommended: permitted** — or frozen
   entirely with everything else, maximally conservative.
3. **`init`'s Class C move.** **Recommended: extract to a named `Client.birth`** (the one
   genuine code move, byte-identical op, gated by `init`'s S2-G1 byte-exact-including-time
   row). Alternative: leave hand-rolled and gate it in place, accepting that the only
   builder-less write path in the system stays builder-less through the slice named
   "everything onto the canonical builder".
4. **Golden capture provenance.** **Recommended: captures recorded once at the merge base and
   committed frozen** (vendor-it-frozen; re-generation is a new decision with a diff to
   review). Alternative: regenerate-on-demand from a pinned commit, which trades a reviewable
   fixture for a moving one and is not recommended.

---

## 10 · Approval ruling (advisor, 2026-08-19) — appended

**Approved; proceed to plan.** All four §9 recommendations accepted as recommended: `rule` in
scope (the audit's own 13→11 correction is the precedent for correcting the kickoff's
"eleven"); invisible de-duplication permitted under §6.4's stated guard; `init` extracts to
`Client.birth` ("a builder-less path surviving the slice named 'everything onto the builder'
would be the spec disagreeing with its title"); captures vendored frozen. Two of this spec's
overrides of the kickoff were adopted as improvements: byte-identity default with
ops-normalization demoted to a tripwire, and §8's patch-not-minor argument.

Three pins, all folded into the body rather than left here:
- **Pin 1 — normalization accounting** (→ §4.3): the two strips count and assert what they
  removed per scenario; the staleness pattern is anchored tight.
- **Pin 2 — bisectability** (→ §6.4): Q2 de-duplications land as their own commits, never
  inside a row's migration commit.
- **Pin 3 — sequencing against the retirement wave** (→ `docs/task-board.md` row 76, landed on
  local main as `069f4580`): row 76's kernel graduation rehomes the very `client-core.ts` this
  slice blesses Class B choke points into; this slice lands first, and the row now says so.

Plan requirements from the ruling: twelve rows; the characterization harness as tasks-first
infrastructure — captures recorded at the merge base **before any migration commit exists, by
construction**; the five §6 board rows filed in the plan's first task.
