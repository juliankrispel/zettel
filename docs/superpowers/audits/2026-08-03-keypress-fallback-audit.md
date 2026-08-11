# Keypress-downstream derived layers and their fallbacks — audit

- **Date:** 2026-08-03
- **Status:** Read-only survey. Nothing here was fixed while being measured.
- **Serves:** [the keypress fallback observability spec](../specs/2026-08-03-keypress-fallback-observability-design.md),
  workstream 2. Workstream 3 is scoped *by* this table.
- **Governing constraint:** [ADR 022](../../decisions/022-keypress-derived-state-locality.md) —
  *nothing downstream of a keypress may be O(record)*, and any derived layer with a
  recompute-from-scratch path must name the known clients of that path in a header comment.

## Method and boundary

Candidates came from three sweeps: a grep for the model's own change facts
(`lineage` / `prevLineage` / `changedChunks`) across `packages/*/src` and
`tools/newsprint/web`; the three layers the brief named because they memoize on other
keys (`attribution.ts` on `files.length`, `marginalia/comments.ts`'s `readThreads`,
`main.ts`'s `recomputeMentionSeats`); and a call-graph walk outward from the entry
points until every reachable derived reader was accounted for — which is how
`editor.ts`'s `decorationsProvider`, `input-rule-ops.ts`'s `blockSpanAt`, `marginalia.ts`'s
rail-group signature and `attention.ts`'s `buildAttention` entered the list. Every layer
was read in full; nothing below is second-hand from the preliminary survey, and where
this audit disagrees with that survey it says so.

**In boundary:** anything reachable from `dispatch` / `onInput` / `doUndo` through to
paint, including the decoration and marginalia providers. **The external-apply path (SSE
transaction arrival: `main.ts`'s `refresh()` → `client.integrate` → `editor.applyExternal`)
is a first-class entry point** — a remote transaction is a keypress from elsewhere.
**Out of boundary:** bench harnesses (`packages/fuzz/src/bench/**`, `invert-bench.ts`),
test-only code, and the CLI's cold load path.

> ### ⚠️ Worst cost class found: `hasChildBlocks` is O(record²)
>
> `packages/view-dom/src/mount.ts:753-761` walks every run and calls `infoForMarker` — itself a
> full `runs()` scan — per marker. Every other row in this table is at worst O(record); this one
> is quadratic in the record, and it is **ungated**. It is called out here, above the table,
> because a single quadratic row is exactly the kind of finding that disappears into position 5
> of a fourteen-row list. It is not fixed by this work (see the scope split below): `mount.ts`'s
> record-wide helpers have no fast path to fall back FROM, so they are a build-a-fast-path row on
> the roadmap, not an instrumentation row.

**Columns.** *Fast-path coverage* quotes the actual guard. *Fallback cost class* states
how it was determined — **measured**, **read** (from the code, by what it iterates),
or **inferred** — and never guesses silently. *Names its clients* is judged against ADR
022's text, not against a grep for a phrase; the grep the brief supplied produces both
false negatives and false positives, documented under "The ADR 022 compliance signal"
below. *Gate present* asks whether an assertion **counts calls**; a wall-time assertion
does not count, and this repo has none anyway (grep for `performance.now` / `Date.now()`
across every `*.test.ts` in `packages/*/src` and `tools/newsprint/web` returns nothing).

**Ranking:** reachable × fallback cost class × ungated, with prior-incident sites floated
to the top regardless of formula. `threads.ts` is row 1 — it held both of today's defects.

## The table

| # | layer | fast-path coverage (guard quoted) | fallback cost class | names its clients | gate present |
|---|---|---|---|---|---|
| 1 | **`tools/newsprint/web/threads.ts`** — `classify` / `decorationsFor` <br>*(prior incident ×2)* | **Line numbers RESTATED 2026-08-03** against commit `5a65861`; every citation in this row was a PRE-BRANCH number, and the row was never updated when the sink block and the reason split moved them. Memo hit on `d.store.lineage` + `d.markOps` identity (`cacheEntryFor`, :133). Then a whitelist of three shapes. **The guard quoted here before this commit (`if (d.store.prevLineage !== previous.lineage \|\| d.markOps !== previous.markOps) return null;`) no longer exists**: `pureEditFromPrevious` returns `PureEdit \| Declined` and the single `\|\|` became three ordered clauses, each tagging its own reason — `d.store.lineage === previous.lineage` ⇒ `mark-log-changed` (:192), `d.store.prevLineage !== previous.lineage` ⇒ `foreign-lineage` (:195), `d.markOps !== previous.markOps` ⇒ `mark-log-changed` (:197). Past the guard: insertion `liveDelta > 0 && liveDelta === fullDelta` (:202), deletion `liveDelta < 0 && fullDelta === 0` (:223), revive `liveDelta > 0 && fullDelta === 0` (:252). Any thread the arithmetic cannot patch aborts the whole translation: `if (anchorText === null) return null;` (:337), now reported as its own reason (`unpatchable-anchor`) rather than borrowing the guard's. **Not covered:** a delete and an insert in ONE splice (`unlisted-shape`), a doc arriving more than one step at a time — batch, multi-op txn, or Client replay (`foreign-lineage`), and any mark txn (`mark-log-changed`, by design). **Paste and multi-range ARE covered** — measured green on the corpus, per generation; the pre-branch version of this cell listed them as uncovered and that was refuted by Task 9. | **O(record). MEASURED** — `return remember(d, classifyViews(threadReader(d).map(viewOf)))` (:394) → `readThreads`. **8.2 ms** on a 327-txn / 23,951-position record (Task 2 bench; 20.6 ms cold, then 8.2/8.2/8.8/8.3). Was ~700 ms before Task 1 hoisted anchor resolution out of `blockMarks`. | **No, then Yes. FIXED, Task 9 + the whole-branch review (2026-08-03, `1d70042`..`5a65861`).** The pre-branch answer stands as written: no header named who reached the full read, the comment at the site was about policy, and the three shape comments narrated why each shape was ADDED, which is the opposite of naming who still falls through. The file now carries a reason table beside `fallbackSink` — one row per `reason` string the layer emits, each naming its client and what a triager does about it — in the shape `projector.ts` and `sumtree.ts` use. Every row is asserted by a positive control, so a row that stops matching the code goes red. **The table's PROSE columns (client, triage answer) are not pinned by anything; only the reason strings are.** | **Yes, call-counting — and since the whole-branch review, reason-naming.** `thread-cache.test.ts` injects a counting reader: `expect(reads).toBe(0)` for a pure text splice, `toBe(1)` for a mark txn across project+rail paint, `toBe(0)` for an undo. **Since Task 9 (2026-08-03):** a negative gate drives every `packages/fuzz/src/op-corpus.ts` member GENERATION BY GENERATION and asserts zero fallbacks — which closes the pre-branch cell's "paste / multi-range ungated" gap by name (both are corpus members, both green) — plus a named PIN for the external-batch gap this row's sibling row 6 tracks. So of the four shapes the pre-branch cell called ungated, paste and multi-range are gated and the multi-op / external-batch pair is PINNED rather than gated: the pin asserts the fallback still fires, with its obituary in its name. **Since the whole-branch review (`5a65861`):** the gates assert exact reason LISTS, not counts, so a failure names the shape; and there is one positive control per reason. The prior form was proven vacuous — swapping the reason ternary's arms left 462 tests passing and 0 failing, and replacing the reason expression with the constant `"z"` left 389 passing and 0 failing, because the only assertion on it was `.toMatch(/\S/)`. Re-measured after the split: the same `"z"` mutation reddens 5 tests. |
| 2 | **`packages/editor/src/editor.ts`** — `decorationsProvider` / `walkBlocks` / `effectiveBlockTypes` | Per-block text-identity memo, and only over the tokenize call: `if (cached && cached.text === block.text) { ranges = cached.ranges; }` (:313). **There is no guard on the walk.** `for (const block of walkBlocks(d))` (:308) runs unconditionally on every `project()` call, and `mount.ts:325-327` states the provider is *"called fresh at each project() call site below, never memoized here."* | **O(record) every keypress — not a fallback, the base cost. READ.** `walkBlocks` iterates all of `doc.store.runs()` and concatenates each block's text (:184-205). `effectiveBlockTypes` (:158-176) then walks every `blockType` markOp calling `resolveAnchor` twice each. Both run per project, i.e. per keystroke *and* per external apply. | **Partial.** `:157` reads *"live blockType claims once per projection. Known caller: `walkBlocks` below."* — that names a caller (and is a false negative for the brief's grep), but nothing names the clients of the unconditional record-wide walk, because it is not framed as a fallback at all. | **No, for the walk.** `decoration.test.ts` does count calls — `expect(e.retokenized()).toBe(before + 1)` (:40) and `.toBe(before)` on a memo hit (:62) — but `retokenized()` counts tokenizer invocations only. Nothing counts `walkBlocks` calls or sweeps record size. |
| 3 | **`packages/editor/src/input-rule-ops.ts`** — `blockSpanAt` (via `input-rules-wiring.ts`) <br>**✅ MIGRATED 2026-08-05 (Reading API v1, Task 3).** The `walkBlocks` scan below is gone: `inputRuleOps` now reads `readingOf(doc).blockSpanAt(caretOffset)` — O(log n) + O(block length), no record walk. Everything in this row's cells describes the PRE-migration state and is kept as the record of what was measured. Two things a later reader needs: the migration was **reverted once** before it landed (the first attempt read the STRUCTURAL type where the old code was mark-resolved, and minted a second list nested inside the first when `- [ ] ` was typed in an already-converted item — which is why `BlockSpan` carries `structuralType` and `effectiveType` under those names and neither is called `type`); and the suite delta across the reverted attempt was a **true zero**, i.e. this row's migration was certified green by the tests while carrying a real regression. | **None.** `for (const b of walkBlocks(doc)) { if (b.contentStart > offset) break; found = b; }` (:22-25). The `break` bounds the *loop*, not the work: `walkBlocks` has already materialised every block. | **O(record) per Space and per Enter. READ.** `input-rules-wiring.ts:53` calls `blockSpanAt(editor.doc, sel.from)` from a synchronous `keydown` handler, *before* deciding whether any rule applies — so a Space that converts nothing still pays the full walk. | **No.** | **No.** `input-rules-wiring.test.ts` is behavioural; no counter, no size sweep. |
| 4 | **`tools/newsprint/web/attribution.ts`** — `createAttributionIndexCache` / `mastheadAttribution` / `blockCaptions` | Index memo on **ledger length alone**: `if (cached !== null && files.length === seenLength) return cached;` (:83). `mastheadAttribution` and `blockCaptions` have **no fast path whatsoever**. | **O(record) + O(ledger). READ.** Index miss re-parses every txn JSON and expands every counter in every range (`buildAttributionIndex`, :59-75). `mastheadAttribution` walks `doc.store.runs()` (:94); `blockCaptions` walks all runs *and* does a map lookup per character (:138-141). Runs once per repaint via `scheduleAttribution()` (`main.ts:455`), coalesced to one per task by the `pending` flag (:269-273) — deferred off the synchronous input seam, but still once per typing burst. | **Partial, and in the wrong file.** `main.ts:447-452` states the seam invariant and explicitly rules attribution off the synchronous path. `attribution.ts` itself names nobody and states no cost. | **No.** `attribution.test.ts` contains no call-count assertion at all (its only `count` is a lexicographic tie-break test). |
| 5 | **`packages/view-dom/src/mount.ts`** — `blockInfoForMarker`, `isBlockEmpty`, `hasChildBlocks`, `enumerateHostBindings` <br>**✅ MIGRATED IN TWO TURNS: Reading API v1 on 2026-08-05, then the island-reading ratchet on 2026-08-11. FOUR OF FOUR, PLUS `onEmptyLastLine` from erratum (a).** `blockInfoForMarker` takes a `Reading` and composes `blockInfo`; `isBlockEmpty` walks `runsFrom(markerId)` (bounded, starts at its own marker); `hasChildBlocks` is `Reading.hasChildren`, two map lookups and no loop. The final consumer now reads `IslandReading.topLevelIslands`, backed by SumTree's existing `islandCount` summary: zero leaf entries for an island-free record, and one island-bearing leaf at 8 / 64 / 512 surrounding prose blocks. The whole-record allowance for `mount.ts :: store.runs()` ratchets **10 → 9**. **Two qualifiers this row keeps:** the old O(record²) path was reachable only through the **blockquote** arm; and this closes row 5, not the keystroke's every linear term — `projectBase`, Reading's O(markers) fold, and the newly measured `txn-loop.hasNoBlocks` scan remain separately named debts. Everything after this status paragraph describes the pre-migration state. | **PRE-MIGRATION: None** — these were unconditional record walks, not fallbacks. `enumerateHostBindings`'s former full scan is gone. | **PRE-MIGRATION: O(record), with `hasChildBlocks` O(record²).** The final `enumerateHostBindings` term fired on every local commit and paid the whole run list even with zero islands; it is now output-sensitive through `islandCount`. | **PRE-MIGRATION: Partial.** The old table-less "no-op" comment named the empty result while hiding the walk required to discover it. The bounded query's cost class is now stated at `RunStore.liveIslands`, `IslandReading.topLevelIslands`, and the consumer. | **Yes, counted and mutation-proven.** `reading-migration.test.ts` keeps the original block-structure bound. `live-islands.test.ts` asserts 0 / 0 / 0 leaves on island-free 8 / 64 / 512-block SumTrees and 1 / 1 / 1 with one sparse island; removing summary pruning makes those counts 8 / 64 / 512 and 9 / 65 / 513 respectively. `island-reading-migration.test.ts` wraps successor stores and rejects any `store.runs()` stack through `enumerateHostBindings`; restoring the old loop makes that gate fail at the named frame. |
| 6 | **EXTERNAL-APPLY: `tools/newsprint/web/main.ts`** — `refresh()` → `client.integrate` → `setDoc` <br>*(RESTATED 2026-08-04 against the merge of ADR 023's branch; the route this row named no longer exists — see the collapse note)* | Filename dedupe plus an early-out: `const known = new Set(client.files().map((f) => f.name));` (:555), `const fresh = asFiles(body.txns).filter((f) => !known.has(f.name));` (:556), `if (fresh.length === 0) return;` (:557). | **O(ledger) per SSE frame. READ.** The dedupe set (:555) and the frame envelope decode are linear ledger scans per arrival — ruled in-bounds by the file's own note ("once per arriving transaction, never per keystroke"). **Two costs this cell used to state are PAID and struck.** (a) The `O(renders) = N per batch` loop is gone: `for (const f of fresh) editor.applyExternal(...)` was deleted with ADR 023's branch, replaced by one `client.integrate(fresh)` (:571) and a single render at a flush-safe boundary (`live-sync.ts`), so a reconnect with N queued txns now pays ONE reconcile — `mount.ts`'s single-render-per-batch contract is met rather than violated. (b) *"`client.integrate` invalidates the replay memo, making any later `client.doc` read O(history)"* is **false as of `e1a7785`/`7216a44`**: `invalidateFrom` keeps the memo when it is still a valid prefix, so an in-order arrival costs ONE `apply` and an out-of-order one replays from the nearest checkpoint (stride 64), never from base. What REMAINS is the multi-step store advance — an out-of-order arrival or a batch carrying two or more entries still advances the store more than one step, tripping `projector.ts`'s foreign-lineage reset and (measured, `thread-cache.test.ts`) `threads.ts`'s. Priced and gated by ADR 023 at `packages/view-dom/src/setdoc-scaling.test.ts`: **n** blocks reconciled, against **1** for an in-order arrival. | **Yes — the best in the survey.** *(Line cites RESTATED 2026-08-04, second pass: the first pass restated three of this row's five columns and left this one and the next carrying pre-merge numbers.)* `main.ts:456` (the repaint-seam invariant), `:191` (`blockIdContaining`: *"do not call this from a paint"*), `:592-595` (the ledger scan, ruled in-bounds with a reason). `:84-86` no longer holds the maintained envelope index; that region is now ADR 023's peer-render-boundary commentary. **One caveat, and it is a finding for the ADR 023 owner rather than a fix this audit may make:** the repaint-seam invariant at `:456-459` still describes `client.doc` as *"a Store replay (base + every txn, memo invalidated on every edit)"* that *"belongs on cold paths only"*. Both halves were overtaken by that branch — the memo is no longer invalidated on every edit (`invalidateFrom` keeps a valid prefix), and `live-sync.ts` renders `client.doc` at every flush-safe boundary by design. It is the same stale-invariant shape row 13 carries, in the file this column scores best in the survey. | **PARTIAL, restated 2026-08-04 (second pass) — the "No" was argued from a line that no longer exists.** This column used to read *"`mount.applyExternal.test.ts` pins single-reconcile for a bulk **array**, which is not what `:544` passes"*. That sentence is now **affirmatively false**, and it contradicted column 3 of its own row, which correctly strikes `:544` as deleted: `main.ts:571` passes exactly a bulk batch (`client.integrate(fresh)`) and renders once. So the premise of the "No" is gone, and the bulk-array gate is now gating the shape this trace actually has. What is genuinely covered: ADR 023's `packages/view-dom/src/setdoc-scaling.test.ts` counts reconciled blocks across a **two-entry integrate** and an **out-of-order arrival**, pinning both at `n` as disclosed debt — that is a real call-count gate on this trace's dominant cost, one layer down, and it did not exist when the "No" was written. What remains genuinely UNGATED at `main.ts` itself: nothing counts renders across a `refresh()` with N > 1 fresh files *in this file*, and nothing asserts `lastStructureDirty() === false` after a batched or multi-op external apply. `keypress-replay.test.ts` re-implements `recomputeMentionSeats`/`paintPane` (`:50-105`) rather than importing them — `main.ts` is unimportable (`:744`) — so it still gates a copy. **Since Task 9 (2026-08-03):** `tools/newsprint/web/thread-cache.test.ts` carries a named batch pin for this exact gap one layer down, on `threads.ts` rather than `main.ts` — `"PIN: skipping straight to the final generation of contiguous-double-insert still trips the fallback -- the external-apply batch gap (audit row 6)..."`, driven by `packages/fuzz/src/op-corpus.ts`'s `contiguous-double-insert` corpus member (which cites this row by number). It does not gate `main.ts` itself. **Restated 2026-08-04:** this used to conclude *"so this row's own gap stands exactly as described above"* — no longer true without qualification, because "as described above" included the `:544` per-file loop that is now deleted. What stands is the narrower residue: `main.ts`'s own render bookkeeping is ungated in `main.ts`, and the multi-step store advance is real but is pinned one and two layers down (`thread-cache.test.ts`, `projector-fallback.test.ts`, `setdoc-scaling.test.ts`). See `docs/roadmap.zettel`'s "Fast-path batch coverage" line, and the 2026-08-04 append recording that the same debt NARROWED — an in-order arrival now reaches the fast path with zero fallbacks. |
| 7 | **`tools/newsprint/web/marginalia.ts`** — rail resolved/orphaned group cache | `const details = cached?.groupSignature === signature ? cached.groupEl : document.createElement("details");` (:114). | **O(grouped threads × replies × blocks) every paint. READ.** The guard is cheap; computing its key is not. `groupSignature` (:19-34) `JSON.stringify`s every grouped thread's handle, anchor text, and every reply's blocks — unconditionally, on every `renderMarginalia` call, whether or not the group changed. The cache prevents DOM churn; it does not prevent the work. | **No.** The header (:7-11) explains *why* the group is cached (reader-visible churn), not who pays for the signature or what it costs. | **No.** `marginalia-*.test.ts` are behavioural (visibility, active anchor, group persistence); none counts signature computations. |
| 8 | **`packages/marginalia/src/comments.ts`** — `readThreads` / `readReplies` / `blockMarks` | **None — this layer *is* row 1's fallback body.** `blockMarks` now hoists resolution out of the offset loop (`const marks = resolveLiveMarks(body);`, :417) and sweeps `for (let o = start; o < end; o++)` (:422) against pre-resolved ranges. | **O(record). MEASURED end-to-end at 8.2 ms** through row 1 (Task 2). By read: `retiredSet(doc.markOps)` + a full `markByHandle` pass (:314-317), `materialize(doc)` (:318 — the whole document as one string), and a full `doc.store.runs()` walk (:321). Per block, `blockMarks` is O(offsets × live marks) with `resolveLiveMarks` re-run per block. | **No.** The `readThreads` header (:305-309) describes the reading policy, not the callers who reach it from a paint. | **No, for "the fallback is not hit".** `block-marks-equivalence.test.ts:111` does count calls (`vi.spyOn(model, "resolveAnchor")`), but it gates the per-offset → per-op *equivalence and hoist*, which is a different question. |
| 9 | **`tools/newsprint/web/attention.ts`** — `buildAttention` <br>*(external-apply entry only)* | **None.** `for (const [arrival, event] of events.entries())` (:142) over the entire arrival log, every call. | **O(arrivals) per SSE frame and per panel interaction. READ.** `paintAttention` is called on frame arrival (`main.ts:585`, `:608`), at boot (`:669`, `:678`), and on every panel toggle (`:222`, `:227`, `:233`); each call rebuilds the whole coalesced feed from scratch. Not reachable from a keystroke. | **No.** The module header states three pins about ordering and reading-never-writes; none is about recompute cost or clients. | **No.** `attention.test.ts` / `attention-panel.test.ts` are behavioural; the only `toHaveBeenCalledTimes` there counts UI callbacks. |
| 10 | **`packages/projection/src/projector.ts`** | Three valves. Pass 1: same-store `if (lastLineage !== undefined && lineage === lastLineage)` (:709) for mark-only ops; single-step successor `} else if (lastLineage !== undefined && doc.store.prevLineage === lastLineage) {` (:716) → `spliceDirty = new Set(doc.store.changedChunks())`. Pass 3: `const assembled = structureDirty ? runFallback() : runFastPath();` (:971), with `structureDirty` raised at :797 (chunk shape changed), :818 (a chunk id vanished), :820 (cold start). Pass 4: `if (changedOrNewRoots.size === 0 && !removed) {` (:1016), with `fullRecompute` on `removed` (:1029) and on cycle form/break (:1064). Foreign lineage resets everything: `if (lastLineage !== undefined && lineage !== lastLineage && doc.store.prevLineage !== lastLineage) { resetIncrementalState(); }` (:704). | **O(record) on all three valves. READ.** Version diff over all chunks (:730-733); `runFallback` walks every chunk (:853) and every block (:897); `fullRecompute` calls `resolveParentDetailed` per block (:238-249). Note the *fast* path is not O(change) either: unconditional O(chunks) at :682-688 and :817, O(blocks) at :934, :983-985, :1005-1011. | **Partial — no header.** No file or factory header names fallback clients. Each fallback *site* does: :722-728 (cold start / post-reset), :809-816 (chunk-id removal, "near-unreachable today, kept as future-proofing"), :840-842 ("cold start / marker op / leaf split"). Pass 4's `fullRecompute` clients are described in prose at :1029-1036 and :1055-1063 but collected nowhere. **Resolved by Task 10 (2026-08-03, `89b2f6b`):** the file now carries a header table (`projector.ts:49-66`) naming every fallback client, one row per `reason` string the sink emits, and every row's `reason` is asserted by a positive control. **Scope of that claim, corrected 2026-08-03 (whole-branch review):** what cannot drift without a gate going red is the set of reason STRINGS. The table's prose columns — each row's description of its client and its cost — are pinned by nothing, exactly like any other comment. The gain over prose is real but narrower than the earlier wording said. Finding 11 below is resolved by the same commit. | **Yes, call-counting.** `packages/fuzz/src/keypress-scaling.test.ts:45` (line numbers restated 2026-08-03 against commit `ad19b29`, which renamed that test and added its in-file disclosure), swept over `SIZES = [8, 80, 800, 8_000]` × three edit positions: `expect(p.lastStructureDirty()).toBe(false)` (:62), `expect(p.recomputes()).toBe(1)` (:63), `expect(p.blockRecomputes()).toBe(1)` (:64), `expect(p.forestNodeAllocs()).toBe(1)` (:65). Its own header (:6-8) says counters, never wall time. **But** the same file pins a disclosed hole green at :84 — `expect(p.forestVisits()).toBe(n)` (:97) — an O(blocks) forest visit per keystroke on flat prose (`projector.ts:669`). **Since Task 10 (2026-08-03):** `packages/fuzz/src/projector-fallback.test.ts` adds the finer-grained pair ADR 022's amendment requires — a negative gate asserting ZERO fallbacks across `packages/fuzz/src/op-corpus.ts` (on records whose receiving leaf has room), and one positive control per `reason`, so a deleted reporting call cannot pass by silence. It also records a **new measured gap this row did not previously state: the pass-3 fast path is not closed under insertion.** On `buildAgedRecord` — leaf-aligned prose, "the actual shape of thesis.zettel" — a one-character insert splits a leaf and takes the structural fallback (`new-chunk-id`), as do `paste`, `multi-range` and `contiguous-double-insert`; only `backspace` and `undo-revive` stay clean, because neither grows a leaf's full length. Measured: 10.3 ms vs 4.1 ms per keystroke at n=8,000, 0.63 vs 0.44 ms at n=800. Note this also qualifies the `lastStructureDirty() === false` assertion at `keypress-scaling.test.ts:62`, which holds because that sweep uses BACKSPACE — the one shape that cannot split a leaf. **Since the whole-branch review (`ad19b29`):** that test is renamed to say `BACKSPACE` and carries the disclosure in its own file rather than only in a comment here and in `projector-fallback.test.ts` — a CI reader sees the name, not the neighbouring file's header. Pinned by name in `projector-fallback.test.ts`; tracked in `docs/roadmap.zettel`. |
| 11 | **`packages/model/src/sumtree.ts`** <br>*(line numbers RESTATED 2026-08-03 against commit `3525286`; the whole row shifted ~80-90 lines and two quoted lines no longer exist — see the last column)* | Two fast paths tried in order (`applySplice`, :1028-1032): `tryFastSplice` first, then `tryFastRangeDelete`, with the rebuild-first body behind both. Neither returns a bare `null` any more; both return `FastEdit \| Declined`, so **the dispatch quoted here before this commit (`const fast = ... ?? ...; if (fast) return ...`) is gone**, replaced by two `if (!isDeclined(...)) return ...` arms. `tryFastSplice` (:645) takes single-leaf edits; its declines are `resolveTargetLeaf`'s (:555) four — `unresolvable-after` (:566), `unknown-id` (:570), `multi-leaf-span` (:572), `empty-edit` (:574), propagated at :656 — plus `degenerate-empty-leaf` (:661-662). **The old quote `if (!target) return null;` (:579) no longer exists in any form.** `tryFastRangeDelete` (:809) takes contiguous multi-leaf liveness ranges, declining on `no-liveness-range` (:817, formerly quoted as `if (deleteIds.length === 0 && reviveIds.length === 0) return null;`), `unknown-id` (:824), `scattered-revive` (:840-841), and four this row did not previously name: `degenerate-range-leaf` (:853), `degenerate-neighbour-leaf` (:858), `doc-start-outside-range` (:866), `unresolvable-after` (:870) and `after-unattributable` (:875). | **O(record). READ.** Fallback at :1046-1048 flattens the whole tree (`[...iterLeaves(root)].flatMap(...)`), re-splices, and rebuilds — `indexLeavesFresh` (:205-215) writes one HAMT entry **per atom in the document**. Residual on the *fast* path: `indexLeafMaps` rebuilds the full leaf maps every edit, self-declared at :177-183 as O(leaves). | **Yes — the reference case, and since Task 10 (2026-08-03) a COUNTED one.** File header :25-30 already carried the doctrine (*"any rebuild-first shape must name its known clients here or at the fallback site; undo/redo revive is a real client, not 'unrealistic.'"*) and the site, now :1033-1039, named four client classes in prose. That prose is now a table (`sumtree.ts`, "The rebuild-first fallback, and how it announces itself"), one row per `reason` string the sink emits, and every row's `reason` is asserted by a positive control — so the naming is falsifiable rather than merely present. **Same correction as row 10 (2026-08-03, whole-branch review):** falsifiable means the reason STRINGS are; the table's prose columns are not, and inherit the ordinary risk of any comment. The table also corrects and extends the old prose: **eight** distinct client shapes, not four, including two the survey had not named (`after-unattributable`, `doc-start-outside-range`) and one it named wrongly (the degenerate-empty-leaf client is the first insert into an EMPTY document, not an edit beside a tombstoned leaf — a tombstoned run is still a run). Two decline tags are declared as defensive guards with no client, with the reachability argument written out. | **Yes, call-counting — and no longer partial.** Two complementary counters, both kept. (a) `sumtree.test.ts:481`, *"undo-shaped revive over a bounded leaf range does not call buildTree"*: `expect(debugBuildTreeCount()).toBe(0)` (:501) on a 3,000-marker fixture — counts `buildTree` CALLS, so it also sees legitimate cold construction and says nothing about why. (b) **Since Task 10 (2026-08-03):** `packages/fuzz/src/sumtree-fallback.test.ts` counts the DISPATCH DECISION with a reason — a negative gate driving every `op-corpus.ts` member over three `sumTree` fixtures whose leaf arithmetic is asserted (one-leaf-with-headroom; a chunk seam at offset 1; `buildAgedRecord`, leaf-aligned), plus eight positive controls, one per reason. Note 10's two named gaps are closed by name: a 200-keystroke burst across leaf splits, and a range-delete-with-insert at a chunk seam. **No corpus shape reaches this fallback on any fixture** — unlike row 10, this layer's fast path IS closed under insertion (`tryFastSplice` splits the overflowing leaf itself via `splitBalanced`). Load-bearing fixture measured by inversion: declining on overflow instead of splitting reddens the gate on the leaf-aligned fixture only. |
| 12 | **`packages/model/src/array-store.ts`** | **None, by design.** Every read is a linear scan (`liveLength` :131, `offsetOf` :139, `blockAt` :141) and `changedChunks()` always answers `["root"]` (:145) — "everything is dirty" on every edit. *(Line numbers restated 2026-08-03: the file gained an 18-line header, see the last column.)* | **O(slot), not O(record). READ.** Not the top-level backend: the editor seeds `sumTree` (`editor.ts:116`) and `serialize.ts:53` deserializes into `sumTree`. `arrayStore` backs **island slot docs** — `ops.ts:54`, and the `emptyDoc()` of island-comment (:62), island-table (:238), island-figure (:40), island-gloss (:17), plus `comments.ts:533`'s `emptyBody`. So it is reachable from a keypress *inside a table cell or a comment reply*, bounded by that slot. | **N/A, then No — now stated. FIXED, Task 10 (2026-08-03).** It has no fast path to fall back *from*, so ADR 022's naming clause has no fallback site to attach to, and its amended instrumentation clause explicitly exempts unconditionally-O(record) layers. What was missing was the cost class itself: the old header (:102-109, now :120-127) never said what a caller inherits. A new file header (:1-18) states it — O(n) per read, `applySplice` rebuilds unconditionally, BY DESIGN, because this is the oracle backend the differential harness proves `sumTree` against and its simplicity is its correctness argument; production uses `sumTree` — and records that this layer was formally excluded from the fallback sweep, so a future auditor meets the fact rather than re-deriving it. Comment-only; no sink, no gate. | **No, and deliberately so.** The differential conformance harness compares it against `sumTree` for correctness; nothing counts its scans, and per ADR 022's scope clause nothing should — a zero-hits gate on a layer with no fast path could only fail. |
| 13 | **`packages/editor-core/src/store.ts`** — the replay `Store.getDoc()` <br>*(RESTATED 2026-08-04: `main` replaced this layer wholesale via ADR 023 condition 1; every line this row quoted had ceased to exist)* | **The guard quoted here before this restatement (`if (docMemo === null)` at :224, "the memo is invalidated by **every** mutation") is gone.** The memo is now a known PREFIX of the sorted log: `docMemo` is the doc after the first `memoCount` entries (:253, :264-272), and every mutation calls `invalidateFrom(index)` (:336 `commit`, :372 `undoRedo`, :399 `applyExternal`) rather than a blanket invalidate. `invalidateFrom` **keeps** the memo when the disturbance lands at or after it, and otherwise rewinds only to the newest checkpoint at or before it (stride 64). | **O(gap), not O(history). READ, and gated.** **The quote this cell carried (`const ordered = [...log].sort(...); docMemo = ordered.reduce(...)` at :225-226) no longer exists** — the log is kept sorted at insert (`2b935f3`), so there is no per-read sort, and `getDoc` applies only entries `[memoCount, log.length)`. An in-order arrival costs ONE `apply` (`e1a7785`); an out-of-order one costs `(i mod 64) + (log.length - i)`, bounded by the concurrency window plus the stride rather than by record size (`7216a44`). Counted, not claimed: `debugApplyCount` plus `packages/fuzz/src/store-scaling.test.ts` over both arrival patterns. **This row was the audit's own blind spot** — it was stale in the direction nobody was watching, and surfaced only because the merge-order rule made someone own a reconciliation pass. | **Yes, but the invariant this cell used to quote was DELETED ON PURPOSE — corrected 2026-08-04, second pass.** The first restatement of this row bumped the line cite `:219-221`→`:248-251` **without re-reading the quoted text**, and so reported that the invariant "stands". It does not exist: `grep -rn "belongs on cold paths only" packages tools` returns **zero hits**. `store.ts:242-246` now says the OPPOSITE — *"The live editor reads this at every FLUSH-SAFE BOUNDARY — a peer transaction arriving, or this seat's own write door minting — which is the whole point of ADR 023's condition 1."* The removal was **ordered**, not incidental: ADR 023's plan (`plans/2026-08-03-editor-derives-from-store.md:1169`) required that the comment *"must no longer forbid the keypress-path read this design depends on"*, because the old text was written when the mount kept a doc of its own. **So: the cold-paths-only invariant is RETIRED BY ADR 023, not standing.** Reading this row the old way would have an auditor file a false regression against `live-sync.ts`'s `editor.setDoc(client.doc)`, or "restore" the comment and re-install the constraint ADR 023 removed. What the file names now is its clients (peer arrival, own write-door mint), its cost class (**O(gap)**), and the reason the read is sound — the suffix fast path — with `packages/fuzz/src/store-scaling.test.ts` named as the source of truth rather than the comment. That still answers this column YES; it answers it about a different, weaker claim. **Recorded rather than silently fixed: this row is the one the merge-fix report held up as proof the merge-order rule works, and its first restatement reproduced, one column over, the exact defect class it was performed to fix — bumping a citation without re-reading the cited text.** | **Yes, call-counting — and stronger since ADR 023.** `store-scaling.test.ts` now bounds `debugApplyCount` across in-order and out-of-order arrivals, which is a gate on THIS file rather than on a copy of a caller. The pre-existing one stands as scored: `keypress-replay.test.ts:125`, *"the paint seam replays zero history ops when the open thread is unchanged, even with hundreds of txns"*: `vi.spyOn(model, "applyOp")` (:126) and `expect(getReplayOpsDuringPaint()).toBe(0)` (:144, :153) over a 150-txn corpus. Weakened by gating a re-implementation of `main.ts` rather than `main.ts` itself. |
| 14 | **`packages/island-comment/src/index.ts`** | **Not applicable — no incremental/fallback split exists.** `applyComment` (:93) is O(1) LWW register writes; `summarizeReactions` (:156) is O(reactions on one thread); `projectComment` (:203) projects the single `body` slot. | **O(1) / O(reactions-on-this-thread). READ.** Reached from paint through `readThreads` → `summarizeReactions`, at a cost proportional to one thread's own reactions, never to the record. | **N/A.** There is no recompute-from-scratch path for a header comment to name. The preliminary survey listed this as non-compliant; the correct reading is that the rule does not apply. | **N/A.** |

> ### Erratum 2026-08-04 — the function lists are illustrative, not inventories
>
> **Row 5's function list is incomplete.** `mount.ts`'s `onEmptyLastLine` ~~walks
> `doc.store.runs()` on the Enter path~~ **walked `doc.store.runs()` on the Enter path** — a
> keypress-reachable record walk, in a file this audit states it read in full — and it appears in
> no row. Found by the Reading API v1 design's own reading of the file
> (`../specs/2026-08-04-reading-api-v1-design.md`), not by this survey.
>
> **Tense corrected 2026-08-05: it is MIGRATED and the walk no longer exists.** `onEmptyLastLine`
> now reads `readingFor(doc).blockSpanAt(caret)` and answers from that span's `text`/`contentStart`
> (Reading API v1, Task 8, alongside row 5's other three). The erratum's own thesis is why this
> sentence had to be rewritten rather than left: **an erratum that names a gap and is never updated
> when the gap closes is a stale claim in exactly the way the thing it was correcting was.** The
> rule applies to completions as much as to gaps — a reader who trusts this paragraph today would
> file a migration that was already done, and would find no walk to remove.
>
> The correction that matters is not the one function. **Treat every row's function list as
> illustrative and re-walk the file before relying on one.** This table is the query catalog for
> the Reading API milestone and will be read by slices after that one, so a gap corrected only in
> a consuming spec propagates to every other consumer. Don't trust the copy; verify against the
> territory.

> ### Erratum 2026-08-04 (b) — two holes this table did not have rows for
>
> Both surfaced during Reading API v1 and are **pre-existing**: neither layer's source was touched
> by that branch. Filed here rather than in a consuming spec, for the reason above.
>
> **B1. `threads.ts` reports `foreign-lineage` for a SINGLE txn carrying two splice ops.**
> ⚠️ **This is the cheapest-looking, highest-frequency item on the follow-up list, and it costs
> users today.** `threads.ts:195`'s `if (d.store.prevLineage !== previous.lineage)` treats a
> two-splice transaction as a multi-step store advance, because `apply` reduces op-by-op and each
> splice advances the store. **Input rules fire on Space**, and an input rule emits exactly that
> shape — so **every list conversion in shipped newsprint pays a full thread read.** Not a
> hypothetical reachable only from a fixture: it fires on the space bar.
> *Likely shape of the fix, unverified:* the single-step check appears to assume one splice per
> txn; classifying **per-txn rather than per-op** may be small. Reachable without skipping a
> generation, which is what audit note 2 previously assumed was required.
>
> **B2. The projector's pass-3 fast path is not closed under BLOCK-MARKER insertion.**
> Independent of the leaf-split gap row 10 tracks: it fires with 31 free positions in the leaf, so
> occupancy is not the trigger — inserting a *marker* is. Measured per generation on two corpus
> members: `input-rule-list` gen1 `[chunk-shape-changed]`, gen2 `[unverified-successor,
> foreign-lineage]`; `indent-batch` gen1 and gen2 `[chunk-shape-changed]`, gen3 clean.

> ### Erratum 2026-08-04 (c) — `enumerateHostBindings` is on the KEYPRESS path
>
> Row 5 lists it, and the Reading API v1 spec deferred it on the ground that it is *"on the commit
> path, not the keypress path."* **That ground is false, and was settled by construction rather
> than by re-reading call sites.** Instrumented trace, captured stack:
>
> ```
> onInput → runExclusive → syncDom → ctx.onCommitted → refreshCellLayer → ensureCells
>          → enumerateHostBindings
> ```
>
> One call per gesture, inside the `beforeinput` dispatch, for plain `insertText`, for Enter, and
> for typing in a table cell. Measured cost, island-free paragraphs: **1 `runs()` call and 16 / 128
> / 1024 runs visited at 8 / 64 / 512 blocks** — linear at `2 × blocks`, an unconditional full-record
> walk per commit-flush.
>
> **It pays that full cost with ZERO islands in the document.** There is no early-exit gate, so
> "this doc has no table" does not reduce it. That is the opposite of the row's original note,
> which read *"For a plain (table-less) doc the enumeration is empty, so this is a no-op"* — an
> empty *enumeration* is not a skipped *walk*, exactly as row 5's compliance column already warned.
>
> **The deferral still stands, on its other ground:** it needs a summary-guided island walk, a
> genuinely different mechanism from the marker index, and grafting a new mechanism into the last
> task of a run is how clean runs rot at the finish line. But it is now recorded as what it is —
> **an ungated, keypress-reachable O(record) read** — rather than filed under a scheduling excuse.
>
> **Rank, stated honestly:** it fires once per commit-flush, which under the mount is once per
> keystroke, at `2 × blocks`. That is the same frequency class as row 2's `walkBlocks`, with the
> additional insult of being unconditional on document content. It belongs at or above row 2 on the
> follow-up list — *stated as a comparison of the numbers actually in hand*, since row 5's and row
> 2's own cost columns are marked **READ**, not measured, and a strict ordering would need row 2
> instrumented the same way.
>
> **Discharged 2026-08-11 by the island-reading ratchet.** The summary-guided mechanism this
> erratum required now exists as `RunStore.liveIslands` plus the plain-data
> `IslandReading.topLevelIslands` facet. `enumerateHostBindings` consumes it; island-free discovery
> enters zero SumTree leaves, sparse discovery visits only island-bearing leaves, and the whole-
> record fence count for `mount.ts` shrank 10 → 9. The successor-wrapping gate also found a
> separate pre-existing `txn-loop.hasNoBlocks` scan on every commit; it is outside this row and,
> importantly, outside the fence's current directory set.

**Not rows.** `packages/model/src/store.ts` is a pure `interface` declaration (40 lines, no
executable path); it appeared in the preliminary survey's non-compliant list because the
candidate grep matched its `lineage` doc comment. `packages/fuzz/src/invert-bench.ts` and
`packages/fuzz/src/bench/**` are bench harnesses, out of boundary by the spec.
`tools/newsprint/web/selection-presence.ts`'s `remoteSelectionDecorations` is a real
decoration provider on the paint path but is O(remote selections) with no doc walk beyond
one `liveLength()` — nothing to rank.

> ### Enforcement 2026-08-11 — the fence
>
> The rows above are now machine-checked. `scripts/whole-record-fence.test.ts` grandfathers 44 call
> sites across the fenced directories and refuses new ones; the allowlist in
> `scripts/whole-record-allowlist.ts` IS this table's migration backlog, and each migration turns
> the ratchet by a measured amount. Spec:
> `docs/superpowers/specs/2026-08-11-whole-record-door-design.md`.

## The external-apply row, and when it collapses

**Row 6 is a separate row today.** The external-apply path is a genuinely distinct route
to paint: it enters at `main.ts:544` rather than through a binding commit, it accumulates
into `txn-loop`'s `applyExternal` (`mount.ts:2962-2974`) with its own `afterApply` hook, it
fires `notify()` but deliberately never `onCommit` (`mount.ts:2948-2951`), and it carries
fallback opportunities the local path does not have — the per-file loop at `:544`, the
per-frame ledger scans at `:537`/`:570`, and the multi-step store advance that trips
`projector.ts:704`'s foreign-lineage reset. It converges with the local path only at
`reconcileHost` (`mount.ts:2776` / `:1027`), which is downstream of everything listed.

**It was to collapse into row 1's row once ADR 023's derive-from-Store work landed.**
[ADR 023](../../decisions/023-editor-derives-from-store.md) — *The editor derives from the
Store* — makes local commit and external arrival share one derivation, at which point "a
remote transaction is a keypress from elsewhere" stops being an analogy and becomes the
same code path with the same fallback and the same gate. **Citation upgraded to a real link
2026-08-04**; it was deliberately unlinked while that branch was unlanded, because a broken
link in an audit is a broken promise, and the merge-order rule assigned the upgrade to
whichever branch landed second. This one did.

### ADJUDICATED 2026-08-04: the collapse is HALF due, and is NOT performed

It landed, so the collapse was tested against the merged tree rather than assumed. **Half of
this row closed; the half the collapse is predicated on did not.**

**What closed — the per-file loop, and it is worth striking by name.** `main.ts:544`'s
`for (const f of fresh) editor.applyExternal(...)` — the "N full apply→reconcile→repaint
cycles per batch" cost this row's third column is mostly about — **no longer exists**. The
path is now one `client.integrate(fresh)` (`main.ts:571`) into the Store, then a single
render at a flush-safe boundary (`live-sync.ts`'s `render: () => editor.setDoc(client.doc)`).
`main.ts:560-562` even records the deletion in place: *"The `fresh.sort(compareOrder)` that
used to stand here was deleted along with the `applyExternal` loop it was written for."*
One arriving batch is one render. That gap is paid.

**What did NOT close, and is why the rows stay separate.** The collapse's own wording is the
test — *"the same code path with the same fallback and the same gate"* — and that is still
false, on ADR 023's own evidence rather than on this audit's guess. Local keystrokes do not
reach the Store synchronously: ADR 023's amendment *deliberately permits* the mount to fold
them into a doc of its own between flush boundaries, so a local commit and an external
arrival are still two derivations meeting late, not one. ADR 023's "Priced honestly, part
two" states the consequence and measures it: a `setDoc` after a two-entry integrate, an
out-of-order arrival, or any local typing since the last render reconciles **n** blocks
where the local keystroke path reconciles **1**. Those rows are gated at their real value in
`packages/view-dom/src/setdoc-scaling.test.ts`. A path whose gate has to assert a *different
number* from row 1's is not row 1's path.

**The multi-step store advance also survives**, in both directions and confirmed by
measurement one layer below the projector. `tools/newsprint/web/thread-cache.test.ts`'s
straggler control measures the threads layer through the real `Client` after the merge:
an in-order single arrival is a single-step successor and reaches the fast path with zero
fallbacks (the Store's suffix replay, `e1a7785`/`7216a44`, genuinely improved this), while a
straggler or a two-entry integrate still advances the store more than one step and reports
`foreign-lineage`. Two layers, two independently taken measurements, one mechanism:
`prevLineage` records only the immediately preceding step. **So this row's batch pin and its
sibling in `projector-fallback.test.ts` have NOT reached the expiry written into their
names, and were left asserting exactly what they assert.**

**Closing it properly** means keeping the editor's doc on the Store's lineage — local
keystrokes reaching the Store synchronously while only the WIRE stays batched. ADR 023 names
that as an amendment to itself, not a fix, and hands it back with numbers attached. **This
row collapses then, and not before.** Recorded here rather than deleted, because a collapse
note that quietly stops being true is the exact shape this audit exists to catch.

## The ADR 022 compliance signal — it does not hold up

The preliminary survey reported that layers naming their fallback clients (`sumtree.ts`,
`projector.ts`, `mount.ts`) held no defects while layers that do not (`threads.ts`,
`store.ts`, `array-store.ts`, `island-comment/index.ts`) included both defect sites, and
the spec carries that as the rationale for its ADR 022 amendment: *"In its first field test
its absence predicted both defect sites."* Verified independently, **that claim does not
survive.** Four findings, in order of how much they cost the claim:

1. **The markers are scars, not predictions.** `sumtree.ts`'s doctrine line (:24-30) was
   added in commit `473d18c` (2026-08-02) — **the same commit that added ADR 022 itself**,
   and the same commit whose subject is "fast-path revive and cache thread decorations",
   i.e. the fix. `main.ts`'s index doctrine (:84-86) was added in `490fb9c` (2026-08-02),
   whose subject is "fix(newsprint): stop mention refresh from replaying txn history on
   every keypress" — the fix for the `mentionableSeats` incident ADR 022's own Context
   cites. These comments were written *by* the incidents they document. They could not
   have predicted them. What the marker actually correlates with is "this layer has
   already had a perf incident", which is a fossil, not a detector.

2. **The sample is one layer, not four.** Both 2026-08-03 defects were in `threads.ts`.
   "Both defect sites were non-compliant" is one layer counted twice; `store.ts`,
   `array-store.ts` and `island-comment/index.ts` contributed no defects to either side of
   the comparison.

3. **The grep mis-scores in both directions.** False negatives: `editor-core/store.ts:219-221`
   **as it read when this was written** — "belongs on cold paths only (CLI load, send-time
   anchoring …, digest checks)" — named its clients precisely, and `editor.ts:157` says
   "Known caller: `walkBlocks` below" — both
   scored non-compliant for using different words. *(The `store.ts` quote is preserved here as a
   historical citation and is deliberately NOT renumbered: that text was deleted by ADR 023, which
   retired the cold-paths-only invariant on purpose. The point being made — that the grep scored a
   compliant comment non-compliant — is about the survey, and survives the deletion. See row 13.)*
   False positives: `packages/model/src/store.ts`
   is a type declaration and `island-comment/index.ts` has no recompute path, so neither can
   comply or fail to. And on the compliant side, `projector.ts` has **no header comment at
   all** naming fallback clients (only per-branch site notes), while `mount.ts` names them
   for 1 of its 4 record-wide helpers — and `mount.ts:2899-2900` states, in the file scored
   compliant, exactly the invariant ADR 022 rejects.

4. **A compliant layer still ships an O(record) keystroke.** `projector.ts:669` visits every
   root block per keystroke on flat prose, disclosed honestly and pinned green by
   `keypress-scaling.test.ts:59` (`expect(p.forestVisits()).toBe(n)`, :72). Naming your clients
   did not prevent it; it only made it legible.

**What did hold up** is a different marker, and it is the one the spec's amendment already
proposes. Every layer in this table with a **call-count gate** — `sumtree` (11),
`projector` (10), `editor-core/store` (13), and `threads.ts` (1) after today — has a
bounded, tested fast path. Every layer without one — `editor.ts`'s walk (2),
`input-rule-ops` (3), `attribution` (4), `mount.ts`'s helpers (5), the external-apply trace
(6), `marginalia.ts` (7), `attention.ts` (9) — carries unconditional record-wide work that
nobody has ever measured. The gate is the predictive marker; the header comment is the
receipt. So: **keep the amendment, and drop the rationale currently given for it.** The
argument for counting invocations through an observable sink is not that the comment
predicted anything — it is that a comment is unfalsifiable and a counter is not.

## Notes — fixable, deliberately not fixed

Every item below was found during the read and left alone on purpose. Detail is included so
each can be acted on without re-deriving it.

1. **`main.ts:544` pays N renders for an N-transaction batch.**
   `for (const f of fresh) editor.applyExternal(txnOf(txnFromJson(f.json)));` issues one
   `applyExternal` per file. `mount.ts:143-146` states the opposite contract verbatim — a
   client catching up on hundreds of queued txns after reconnect must not pay hundreds of
   renders — and `mount.ts:2984-2986` explains that passing an **array** is what preserves
   it. The one-line change is `editor.applyExternal(fresh.map(f => txnOf(txnFromJson(f.json))))`,
   but see item 2 before making it.

2. **The batch contract and the projector's incremental contract are in tension, and nobody
   has written that down.** `apply` steps the store once **per op** (`transaction.ts:24-25`),
   and `txn-loop.ts:332-341` accumulates a whole batch before one `afterApply`. So any batch
   advancing the store more than one step arrives at `projector.ts:704` with
   `doc.store.prevLineage !== lastLineage` and triggers `resetIncrementalState()` — a full
   O(record) rebuild of every projector cache. This is true for a multi-txn batch **and for
   any single transaction carrying two or more splice ops**. `mount.ts:344-351` asserts
   forward-lineage soundness without qualifying it as *single-step* forward lineage. Fixing
   item 1 as written trades N renders for one render plus a cold-start rebuild; which is
   cheaper is unmeasured. *(Determination: inferred from `transaction.ts:24-25`,
   `store.ts:27` and `txn-loop.ts:332-341` — not executed. This deserves a test before a
   fix.)*

3. **`walkBlocks` runs at least twice per keystroke, unmemoized.** Once from
   `decorationsProvider` (`editor.ts:308`) on every `project()`, and once from `blockSpanAt`
   (`input-rule-ops.ts:22`) on every Space/Enter `keydown`. Both build the full block list
   from `doc.store.runs()`. There is no per-doc memo on `walkBlocks` and `mount.ts:325-327`
   explicitly declines to memoize `currentDecorations`. A `WeakMap<Doc, BlockSpan[]>` would
   collapse the duplicate, and `effectiveBlockTypes`' per-markOp `resolveAnchor` pair
   (`editor.ts:164-165`) is the same hoist Task 1 just performed on `blockMarks`.

4. **`createAttributionIndexCache` memoizes on `files.length`.** `attribution.ts:83`. Two
   distinct ledgers of equal length are a stale hit; more importantly, a single arriving txn
   invalidates the entire index and re-parses every envelope's JSON. The index is
   append-structured (`buildAttributionIndex` never revises an existing key —
   `if (!byId.has(key))`, :69), so it can be extended incrementally by the new files alone.

5. **`marginalia.ts` computes its own cache key unconditionally.** `groupSignature` (:19-34)
   `JSON.stringify`s every grouped thread's replies and blocks on every `renderMarginalia`.
   The cheaper key already exists one layer up: `classify` returns reference-stable
   `ThreadView`s on a memo hit, so identity of the `group` array is a sound signature.

6. **`mount.ts:2937-2940` walks every run per commit to find islands.**
   `refreshCellLayer()` → `ensureCells()` → `enumerateHostBindings` (`:2881`) iterates
   `loop.getDoc().store.runs()` on every local commit, `continue`-ing past every non-island
   run. A doc with no islands pays the full walk to discover it has none. The comment at
   `:2899-2900` treats the empty *result* as the no-op; the *walk* is what costs.

7. **`hasChildBlocks` is O(record²).** `mount.ts:753-761` walks every run and calls
   `infoForMarker` per marker, and `infoForMarker` (`:70-90`) itself materialises all runs.
   Reached from the Enter-in-list path.

8. **`block-info.test.ts` counts the right kind of thing about the wrong function.**
   `expect(reads).toBe(1)` (:14) counts injected `readAttrs` calls, not the
   `[...doc.store.runs()].find(...)` at `mount.ts:77-79`, and the fixture is a single marker
   — so the O(record) scan is invisible at N=1. A size sweep would go red immediately.

9. **`keypress-replay.test.ts` gates a copy of `main.ts`.** `mountLikeMain` (:50-105)
   re-implements `recomputeMentionSeats` and `paintPane` because `main.ts` cannot be imported
   (`fetch`/`EventSource`/`location.search` run at module top level, `main.ts:706-707`).
   A regression that reverted `main.ts:244` to a doc-replay read would leave this gate green.
   Extracting the paint seam into an importable sibling is the structural fix.

10. **~~`sumtree`'s zero-fallback gate covers only the revive shape~~ — FIXED, Task 10
    (2026-08-03).** `sumtree.test.ts:501` was the sole `expect(debugBuildTreeCount()).toBe(0)`,
    with no equivalent for an ordinary typing burst or a range-delete-with-insert at a chunk seam
    (`packages/fuzz/src/invert-bench.ts:150`'s check is a bench script, not a test).
    `packages/fuzz/src/sumtree-fallback.test.ts` closes both by name — a 200-keystroke burst
    across leaf splits, and a range delete whose insert lands in the previous leaf — plus a
    corpus-wide negative gate and eight positive controls. `sumtree.test.ts:501` **stays**: the two
    counters answer different questions (`buildTree` calls, which include legitimate cold
    construction, versus the dispatch decision and its reason), and neither subsumes the other.

    Carried forward from fixing it, for whoever owns the shared corpus: **no `OP_CORPUS` member
    exercises `tryFastRangeDelete` at all.** Its two multi-shape members use two transactions
    each, so every generation is a pure delete or a pure insert, and a delete-and-insert in ONE
    splice — the shape that second fast path exists for — is not in the corpus. Measured, not
    argued: making `tryFastRangeDelete` decline unconditionally leaves the negative gate green on
    all three fixtures. The dedicated seam test covers the shape for this layer; widening the
    corpus is a cross-layer change (its members drive rows 1 and 10's gates too), so it was not
    made here.

11. **~~`projector.ts` has no header naming its fallback clients~~ — FIXED, Task 10
    (2026-08-03, `89b2f6b`).** Its pass-4 `fullRecompute` clients (`removed`; cycle
    form/break) were described only inline at `:1029-1036` and `:1055-1063`. They are now
    collected into a header table at `projector.ts:49-66`, one row per `reason` the sink
    emits — so it is no longer a comment-only change that can rot: every row of that table is
    asserted by a positive control in `packages/fuzz/src/projector-fallback.test.ts`.

12. **Not a finding, recorded so a later reader does not "clean it up":**
    `blockMarksPerOffset` (`comments.ts:368-385`) is a **deliberate frozen oracle**, the
    differential comparison target for `block-marks-equivalence.test.ts`. It is the one place
    in the repo that still calls `attributesAt` per offset, on purpose. It is not dead code.
