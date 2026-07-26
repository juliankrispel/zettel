# Task board — the local-collaboration ladder

*The work queue for the current strategic focus (docs/agent-presence.md § 8): make local
human+agent collaboration fast and smooth before any public rung. Agent sessions claim tasks
here: write your agent/session name in the Claimed column and commit BEFORE starting work,
so parallel sessions see the claim. One task per claim. When landed, move to Landed with the
merge commit. If your claim conflicts on commit, the other session won it — pick the next task.*

| # | Task | Depends on | Spec source | Claimed | Landed |
|---|------|------------|-------------|---------|--------|
| 1 | Allocator fix: derive next counter from txn range tokens, never a doc walk; reload-storm fuzz gate | — | homepage-record-followups.md "URGENT — id allocation" | cc/amazing-chatterjee | 0f397b1 |
| 2 | Loader quarantine: invalid/hostile txn files are skipped with a warning, doc stays loadable | — | homepage-record-followups.md "Loader resilience" | cc/amazing-chatterjee | d2c5276 |
| 3 | Headless Store extraction (option C + pins) | — | in flight (existing session) | in flight | — |
| 4 | **`zettel watch` v0 — the doorbell.** ~~tools/agent-client v0: SSE in → Store → model call → reply out~~ **RESHAPED 2026-07-26 on Julian's call** ("shed unnecessary complexity where we can"): there is no second client. A `watch` verb in `tools/zettel-cli` notices (butler SSE or `txns/`), decides cheaply whether the txn mentions its name, and **spawns** `claude -p` — which reads CLAUDE.md and answers with `zettel reply`. One binary, three processes, no warm document. Sub-items, all inside the one verb: reconnect on butler restart · debounce a burst into one wake · serialize spawns (the CLI's `writeFileSync` collides silently where the butler returns `409`) · skip own-agent-id txns or it answers itself. **Dependency dropped from 3** — the Store was the old client's hardest dependency and the doorbell holds no document state. | — | agent-presence.md § 3 (+ its 2026-07-26 AMENDED note) | — | — |
| 5 | Comments v2: brainstorm → spec → build (panel, rich text, delete, reactions, links, orphan cards) | — | comments-v2-design.md | cc/confident-pasteur | reactions/deletion/3b-rich-reply/3a-panel on ac8f21c; **remaining: 3c draft-then-submit composer, slice 4 links/addressing** — all on the collab-proto seam-demo surface. **2026-07-26 (`da58d1f`): the composer's newline door landed ahead of 3c** — it was a single-line `<input>`, which sanitizes newlines out of its value, so multi-paragraph rich replies were unreachable from the browser although the record/builder/renderer all supported them (a bug, not 3c's feature). Now a `<textarea>` (Enter sends, Shift+Enter newlines) + a quiet hint that markdown works. 3c still owns draft-then-submit and the field's form language (brief Finding 4). |
| 6 | Mention routing: client inserts mention objects; ~~daemon filters SSE for its name~~ — **the filter half merged into 4** (a `watch` that woke a model per file would pay for a session per keystroke-batch, so the filter is the verb's own body). What remains here is client-side mention **insertion**. | 4, 5 (partial) | agent-presence.md § 4 | — | — |
| 7 | Gloss-as-island: finish merge with the 3 post-fork checks (live-record gates, slip 24 mixed-mode, dateline fixture scan) | — | in flight (existing session) | in flight | — |
| 8 | Project C: gloss+comment on ONE shared surface — @zettel/marginalia extraction + panel port + affordance matrix + mark reconciliation toward the model (3 independently-green landings; composting cycle = slice 2, deferred) | 7 (gloss island present) | superpowers/specs/2026-07-25-project-c-marginalia-surface-design.md · plan: superpowers/plans/2026-07-25-project-c-marginalia.md | cc/confident-pasteur | **Landing 1 DONE (afdff37..1339ffc). Landing 2 (rail+panel+affordance matrix, readMarginalia/readGlosses, buildRetractGloss + buildEditGlossBody spike) DONE (0aac7df..33136bb, golden byte-identical, whole-branch review clean). Landing 3: differential DONE (AGREE over the record, 74 blocks/58 marks, + positive control). Task 3.2 resolver switch **HELD** pending `docs/mark-lww-atemporality-finding.md` (pidCompare-LWW atemporality reverts the gloss migration; first-principles 002 / ADR 012 §(c)) — see the freeze above. record.ts unswitched, golden never re-blessed.** |
| 9 | **Marginalia UX Landing 0 — the doors.** Finding 1 RE-OPENED (was wrongly scored "mostly struck": the audit checked existence, Julian then could not create a gloss on a live build). One slip-styled `Comment \| Gloss` affordance on mouseup; gloss creates from **any** selection over addressable text (not only inside a focused region editor); create-and-edit in one gesture (new gloss opens in the pane, body focused, no `"(new gloss)"` placeholder in the record). Findings 2-6 of the brief ALL landed 2026-07-26 — **but by two sessions in parallel, which duplicated Finding 2.** A parallel homepage track landed 2 (`f766e4a` Attribution A), 5 (`c16a6f0` house fade) and 6 (masthead) as Conversation Pane Plan A (`8bb8f66`); this session landed 3 + 4 (`ffd69d3`, lifecycle-vs-composing registers + composer form language) and also rebuilt 2 unknowingly. Reconciled in `53d2e5f`: the parallel track's Finding 2 is kept (it carries the agent's colour and the fade), this session's is discarded. **Lesson for this column: claim the FINDING, not the task — "Findings 2-5 are separate slices" sitting inside one cell is not a claim another session can conflict on.** | 8 (panel + gloss-body editing merged) | `docs/marginalia-ux-brief.md` § Finding 1 (+ its RE-OPENED note) · scope: `.superpowers/sdd/task-0.1-facts.md` | cc/confident-pasteur | **DONE (5a69c68 + c23b352), verified in a real browser against a COPY of the record — the live record was never written.** The reading-state gesture now works: select while reading (no focused editor, `activeElement` = BODY) → the one `slip selection-affordance` appears on mouseup with `Comment \| Gloss` → Gloss → panel opens with the body textarea focused → type → save. **4 gestures**, two txns (`origin:"gloss"` then `"gloss-edit"`), empty body at creation (no `"(new gloss)"`). This produced the **first gloss island this path has ever created** — the live record still holds 0. Review found the decisive pin guarded the extracted function but not the wiring (it reintroduced the bug in `main.ts` and all 83 tests passed); closed in c23b352 by extracting `selection-actions.ts` with no focus source injectable + deleting the now-dead `focusedRange()`. New pin proven to go red. 49/49 web tests, golden byte-identical, projection gate green. |
| 10 | **ADR 019 implementation — retirement by name.** `remove` targets an op id (retire-by-name); live iff never named; grow-only retired set; legacy key-form removes keep old semantics; ALL readers + serialize + CLI update in ONE coordinated landing; migration script rewritten to `remove(oldId)+add(handle)`. Gates in the ADR — headline: `gloss-migration-lww.test.ts` todo flips GREEN. Lifts freeze clauses 1–2; unblocks editing the 25 legacy glosses. | — | docs/decisions/019-retirement-by-name.md + docs/mark-lww-atemporality-finding.md | — | — |
| 11 | **Readings in motion — the time machine + the arrivals.** History scrubber (as-of replay prefix, agent-coloured txn ticks, origin labels, editions, read-only past) + remote-edit awareness (viewport ↑/↓ pills per Julian's sketch, in-view author-tint fades, coalescing, all ephemeral). Pure projections, zero core edits. Demo-gate: scrub to seq 33–35, watch the abstract rewrite with its causing thread in the rail. | 9 (pane surface; motion vocabulary) | docs/readings-in-motion.md | — | — |
| 12 | **Glosses readable inside mounted editors.** Decoration spans carry gloss content, not just class: `data-g` from the mark value (legacy) or the island body via handle (new) on gloss-family decorations; the existing slip engine (already re-run per render, `main.ts:127`) binds to them. Found by Julian: hovering a gloss inside an editor-mounted region shows nothing — style crossed into the editor, words didn't. Gates: hover a gloss inside a focused region editor → slip appears (both legacy + island forms); slip content updates after a gloss-body edit without remount; tap-safe window preserved; zero core edits. | 9 | this row + docs/marginalia-ux-brief.md north star | — | — |

Standing constraints for every task (also in CLAUDE.md): the record is append-only — repair
nothing, including the two errata names (julian,376)/(julian,458), which uniqueness-assuming
code must tolerate as documented; the dateline is Julian's alone — no test or fixture may
touch or assert it; run the bar-relevant gates (agent-presence.md § 7) for anything you land.

> **🧊 STANDING FREEZE (opened 2026-07-25, Julian-gated — lift only on Julian's word).**
> **(1) Do not run the gloss→island migration** (`tools/homepage/scripts/migrate-gloss-to-island.ts`)
> **against `site/homepage.zettel`. (2) No compaction and no re-serialization of the record's
> `base.json`.** Reason: `serialize()` canonicalizes `markOps` into `pidCompare` (agent-name-first)
> order and every render serializes first, so the migration's append-order retirement of the 25
> legacy gloss-family marks (`import/html` 23, `claude-cowork` 2 — both outrank `cc/gloss-migrate`)
> is reverted at render — the record is append-only, but the newest append doesn't win. Full write-up + the four options: `docs/mark-lww-atemporality-finding.md`;
> principle question: `docs/first-principles.md` docket 002; rule: ADR 012 §(c). Nothing in the
> published record is currently wrong — this is a **pre-incident** freeze (the migration has not run;
> all 25 gloss-family marks still carry literal slip strings).
>
> **(3) ~~The live record is uncommitted~~ — DONE, committed as `0469f45`** (86 txns, nothing
> untracked; worktrees now materialise the true replica). Surviving practice (docket **012**): quote a
> **replica identity** with any claim about record state —
> `txns=86 · positions=12716 · digest=sha256:f5dd53e526c7bc3b`.
>
> **(4) ~~Do NOT republish~~ — DEFECT FIXED (`6aad340` + `d9cef39`); clause awaits only Julian's word to
> lift.** `record.ts` now resolves mark offsets in the block's own space (live when projecting, full under
> `showDeleted`) and clips instead of dropping boundary-straddling marks; ships with
> `tools/homepage/test/projection-marks.test.ts`, a projection regression gate proven to fail pre-fix.
> Post-fix dry run: the three glosses land correctly (`interpretation at read time`,
> `100,000-block document`, `to a naive oracle.`); a republish is a normal content update again — Julian's
> to run. Fourth strike of the war-stories "Revision 43" family; new entry filed there.
> *Original clause, for the record:* Separate defect, measured 2026-07-25:
> `record.ts:98` builds its mark-offset index over ALL runs including tombstones while block text is
> live-only, so in the opening paragraph (40 dead positions) two glosses re-anchor onto mid-word
> garbage (`interpretation at read time` → `writing the record. The mod`; `100,000-block document` →
> `sation bit-identical t`) and a third is dropped. **The shipped page is correct because it predates the
> tombstoning edits; the freeze protects readers from the next publish, not the current one** — do not
> read this clause as "the site is broken". **It is independent of the LWW design session and lifts as
> soon as the offset index is fixed** (`attributesAt` already gets it right). Record audit: 87 mark ops (85 add + 2
> remove) · 23 live comment-thread islands · 2 contended comment-anchor groups (benign: same-agent) ·
> 75 blocks / 59 inline marks · 8 tombstoned runs.
