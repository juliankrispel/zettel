# Newsprint attribution L0/L1 Implementation Plan

> **For agentic workers:** implement task-by-task. Red-first means the named gate must fail before
> the implementation that makes it pass. Mutation-proof the four pinned gates where called out.

**Goal:** Add quiet attribution to the generic newsprint editor: L0 masthead byline and L1
per-block hover/caret captions, while preserving the record doctrine that causal order is truth and
`meta.time` is only testimony.

**Architecture:** Keep attribution as a read-time projection. Add a small pure newsprint attribution
module that consumes the current `Doc` plus parsed txn envelopes, produces masthead and block caption
view models, and never writes to the record. Wire that projection into newsprint's existing single
paint path. Separately, update the existing newsprint typing write path to stamp `meta.time` on new
generic editor commits.

**Tech Stack:** TypeScript ESM, vitest/jsdom for pure + DOM gates, Playwright only if hover/caret
timing needs a real browser. Browser bundle remains `tools/newsprint/web/build.mjs`.

**Spec:** [`docs/superpowers/specs/2026-08-01-newsprint-attribution-l0-l1-design.md`](../specs/2026-08-01-newsprint-attribution-l0-l1-design.md).
**Branch:** `codex/newsprint-attribution`.

## Global Constraints

- Attribution rendering writes nothing. It may read `client.files()`, parsed envelopes, `editor.doc`,
  and the editor DOM; it must never POST, append, edit txns, or mutate model state.
- Seat list derives from live positions only.
- Masthead `revised` derives from newest `meta.time` across all txns, including delete-only txns.
- L1 remains live-only in this slice. Captions answer "whose words are these?", not "who edited here
  last?"
- `meta.time` never participates in replay, projection, sorting, reconciliation, or editor document
  content.
- Undated is visible text forever.
- Agent-shaped means seat contains `/`; no registry.
- Empty blocks get no caption.
- Do not touch `tools/homepage/**`.

## File Structure

**Create:**

- `tools/newsprint/web/attribution.ts` — pure envelope index, masthead model, block caption model,
  time formatting, DOM render helpers.
- `tools/newsprint/web/attribution.test.ts` — pure gates G-1 through G-4 plus writer-seam helpers
  where possible.
- `tools/newsprint/web/attribution-dom.test.ts` — masthead/caption DOM rendering and empty-block
  behavior, if this gets too DOM-heavy for the pure test.

**Modify:**

- `tools/newsprint/web/main.ts` — pass `Date.now()` to `client.commitLocal`, render masthead via the
  attribution module, refresh attribution after remote txns, attach caret caption state.
- `tools/newsprint/web/boot.ts` — optionally accept an `onSelectionChange`/caret hook only if main
  cannot do it cleanly from DOM selection.
- `tools/newsprint/web/newsprint.css` — masthead byline styling, italic agent seats, quiet left-margin
  captions with hover/caret fade.
- `tools/newsprint/web/commit-scheduler.test.ts` or `main`-seam test — prove generic typing stamps
  `meta.time`.

---

## Task 1: Pure attribution reader

**Files:**

- Create: `tools/newsprint/web/attribution.ts`
- Create: `tools/newsprint/web/attribution.test.ts`

**Interfaces:**

```ts
export interface TxnClaim { readonly agent: string; readonly range: string; readonly time?: number }
export interface AttributionIndex {
  readonly byId: ReadonlyMap<string, { readonly seat: string; readonly time?: number }>;
  readonly newestRecordTime?: number;
}
export interface MastheadAttribution {
  readonly seats: readonly { seat: string; liveCount: number; agentShaped: boolean }[];
  readonly revisedTime?: number;
}
export interface BlockCaption {
  readonly blockId: string;
  readonly seat: string;
  readonly others: number;
  readonly time?: number;
}
```

The exact exported names may change, but keep the responsibilities separate: index envelopes,
summarize masthead, summarize blocks, format time.

- [ ] **Step 1: Red G-4 first — agent grammar**

Write a pure test with seats `julian`, `advisor/claude`, `cc/confident-pasteur-d734d6`.
Assert only seats containing `/` report `agentShaped: true`.

- [ ] **Step 2: Red G-1 first — honesty and deterministic tie**

Build a doc with one block containing equal live text counts from `alice` and `bob`. Assert the
caption is `alice +1` by lexicographic tie break and that computing it twice from the same record
returns byte-identical JSON. Add an unequal mixed block and assert the dominant seat still renders
`+1`, never bare.

- [ ] **Step 3: Red G-2 first — undated visible data**

Build an envelope index from txns with no `meta.time`. Assert the masthead and caption view models
preserve `time: undefined` and the formatter returns visible wording such as `time unclaimed`, not
`""`.

- [ ] **Step 4: Red masthead delete-only clock**

Build a history where yesterday inserts live text and today deletes a paragraph with a txn that mints
no remaining live positions. Assert the byline seat list excludes the deleter when they have no live
positions, but masthead `revisedTime` is today's txn claim.

- [ ] **Step 5: Implement the reader**

Use existing primitives:

- `authorship(doc, from, to)` for live ownership.
- `doc.store.runs()` to compute live seat counts and block ranges.
- `txnFromJson`/range expansion logic matching `rangeStart`/`rangeEnd` for envelope claims.
- `zid(id)` or an equivalent local key format for DOM block lookup.

Do not inspect tombstones for L1. Do not filter masthead `revised` by live ids.

- [ ] **Step 6: Verify**

Run:

```bash
pnpm vitest run tools/newsprint/web/attribution.test.ts
```

Mutation checks:

- Change the 100% honesty threshold to majority and confirm G-1 fails.
- Remove the lexicographic tie break and confirm G-1 fails.
- Change `agent.includes("/")` to a fixed list and confirm G-4 fails.

---

## Task 2: Masthead DOM rendering

**Files:**

- Modify: `tools/newsprint/web/main.ts`
- Modify: `tools/newsprint/web/newsprint.css`
- Test: `tools/newsprint/web/attribution-dom.test.ts`

**Interfaces:**

- Consumes Task 1's `MastheadAttribution`.
- Produces a rendered `#masthead` containing byline seats and revised wording.

- [ ] **Step 1: Red DOM tests**

In jsdom, render a masthead model with `julian`, `advisor/claude`, and a revised time. Assert:

- Seat text appears in deterministic order.
- Agent-shaped seats are inside an italic element or carry the dedicated italic class.
- Undated revised text is visible when `revisedTime` is absent.

- [ ] **Step 2: Replace `$("masthead").textContent = AGENT`**

Render the document-level byline instead of the local seat. Use text nodes for seat names; do not
write raw HTML from seat strings.

- [ ] **Step 3: Wire refresh**

Every existing paint/refresh path that can change `client.files()` or `editor.doc` must update the
masthead:

- initial load,
- local commit after scheduler flush,
- remote txn refresh,
- undo/redo if those paths reach newsprint later.

- [ ] **Step 4: Verify**

Run:

```bash
pnpm vitest run tools/newsprint/web/attribution*.test.ts
pnpm --dir tools/newsprint test
```

Use the package's actual script if `pnpm --dir tools/newsprint test` differs; do not add unreachable
tests.

---

## Task 3: L1 block captions

**Files:**

- Modify: `tools/newsprint/web/main.ts`
- Modify: `tools/newsprint/web/newsprint.css`
- Test: `tools/newsprint/web/attribution-dom.test.ts`

**Interfaces:**

- Consumes Task 1's block caption summaries keyed by block id.
- Produces per-block DOM attributes/classes:
  - `data-attribution-caption`
  - `title` or equivalent absolute-time tooltip
  - no caption attributes on empty blocks

- [ ] **Step 1: Red DOM tests**

Render a small editor DOM with three blocks:

- 100% single-seat live text -> bare seat in caption.
- mixed live text -> `seat +N`.
- empty block -> no caption attribute/class.

Add the named limit test: delete a second seat's text from a mixed block, leaving only the first
seat's live text. Assert the caption becomes bare first seat and keeps the remaining text's time;
this documents the live-only limit.

- [ ] **Step 2: Implement caption placement**

After the editor paints, query block elements by `data-z`. Apply caption attributes from the block
view model. Keep this outside the model and outside projection. Missing DOM block is a no-op.

- [ ] **Step 3: Implement hover/caret reveal**

CSS handles hover:

```css
#editor [data-attribution-caption]::before { opacity: 0; transition-delay: 120ms; }
#editor [data-attribution-caption]:hover::before,
#editor [data-attribution-caption].zattrib-caret::before { opacity: 1; }
```

Track caret with a `selectionchange` listener in `main.ts`: find the closest block element with
`data-z`, move one `zattrib-caret` class, and never write to the record.

- [ ] **Step 4: Verify**

Run:

```bash
pnpm vitest run tools/newsprint/web/attribution*.test.ts
pnpm exec playwright test tools/newsprint/e2e/surface.e2e.ts --project=newsprint
```

Only add a new e2e if jsdom cannot prove the caret class behavior.

---

## Task 4: Generic newsprint typing stamps `meta.time`

**Files:**

- Modify: `tools/newsprint/web/main.ts`
- Test: `tools/newsprint/web/commit-scheduler.test.ts` or a new focused writer-seam test

**Interfaces:**

- Existing scheduler still receives `commitLocal(txn)`.
- Main's adapter calls `client.commitLocal(txn, Date.now())`.

- [ ] **Step 1: Red test**

Create a focused seam test with a fake `commitLocal` that records the second argument. Trigger the
same adapter shape newsprint uses and assert the timestamp is passed. Use an injected/faked clock if
needed; do not make the test sleep or compare against wall-clock ranges.

- [ ] **Step 2: Implement**

Change:

```ts
commitLocal: (txn) => client!.commitLocal(txn)
```

to:

```ts
commitLocal: (txn) => client!.commitLocal(txn, Date.now())
```

- [ ] **Step 3: Verify with real serialization**

Where practical, assert the produced txn JSON contains `meta.time`. This can be a unit test against
`Client.commitLocal` through the adapter, not a browser test.

---

## Task 5: G-3 no-reorder regression

**Files:**

- Test: `tools/newsprint/web/attribution.test.ts` or `tools/collab-proto/test/txn-io.test.ts`

**Interfaces:**

- Consumes `loadDoc`/`project` or the same replay path newsprint uses.

- [ ] **Step 1: Red test**

Build two histories with identical ops and causal keys, differing only in `meta.time` values or
absence. Assert:

- `serialize(loadDoc(base, timed)) === serialize(loadDoc(base, untimed))`
- `JSON.stringify(project(loadDoc(...)))` is identical for both histories

This should already pass before attribution is wired. Keep it as a guard.

- [ ] **Step 2: Keep attribution out of replay**

If the test fails after later tasks, the bug is architectural: `meta.time` leaked into replay or
projection. Fix the leak, not the test.

---

## Task 6: Final verification and handoff

- [ ] **Step 1: Run focused tests**

```bash
pnpm vitest run tools/newsprint/web/attribution*.test.ts tools/newsprint/web/commit-scheduler.test.ts
```

- [ ] **Step 2: Run newsprint test surface**

```bash
pnpm vitest run tools/newsprint/web
pnpm exec playwright test --project=newsprint
```

- [ ] **Step 3: Typecheck/build the browser bundle**

```bash
pnpm --dir tools/newsprint build
```

Use the actual package script name if it differs.

- [ ] **Step 4: Report**

Summarize:

- `meta.time` kept and stamped on new generic typing txns.
- L0 revised includes delete-only txns.
- L1 live-only deletion limit remains named.
- Gates G-1 through G-4 pass, including mutation checks.
