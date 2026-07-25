# Gloss-as-island — model + publish path (Project A)

- **Status:** Approved for planning (Julian), 2026-07-24. First of a three-project decomposition
  (A → B → C, see *Decomposition* below); this spec covers **Project A only**.
- **Relates to:** `tools/homepage/src/inline.ts` (the inline mark round-trip — gloss lives here as a
  mark today), `tools/homepage/src/record.ts` (`blocksToJson`/`jsonToBlocks` — the homepage Doc
  model), `tools/homepage/src/render.ts` (`renderHomepage` — the projection to HTML),
  `tools/homepage/src/extract.ts` (HTML → record), `tools/homepage/test/golden.test.ts` (the
  byte-identity golden gate), `packages/island-figure/src/index.ts` (the near-exact structural
  template — one editable slot), `packages/island-comment/src/index.ts` (the reference for a
  product island), `@zettel/model` + `@zettel/projection` + `@zettel/view-dom/island-registry` (the
  `defineIsland*` seam), `docs/sneakernet-collab.md` §5 (islands-as-packages), the living record at
  `site/homepage.zettel/` (`base.json` + `txns/`).

## Purpose

A gloss slip's text lives in the gloss **mark's value** — a plain string in `data-g="…"`
(`inline.ts:9,78`). A string has no positions, so the slip content cannot be annotated, attributed,
or edited. This blocks the feature Julian asked for ("comment on the content of a gloss") and,
downstream, editing a slip at all.

The fix is the shape the record already uses for comment threads and figure captions: **the gloss
becomes a model island** whose single `body` slot holds the slip text as real positions; the inline
mark's value becomes a **handle** (an ADR-014 token) pointing at that island. Project A lands the
model + publish half of this: the island type, the extract/render round-trip, and an append-only
migration of the 23 existing slips — all while keeping the publish golden gate byte-identical. No
new UI ships in Project A.

## Current state (what exists today)

- **Gloss = inline mark.** `MarkType` includes `gloss` and `xrefgloss` (`inline.ts:17`); the value is
  the decoded slip string, re-emitted as `<span class="gloss" data-g="SLIP">` / `<span class="xref
  gloss" data-g="SLIP">` (`inline.ts:22-23,78-79`). There are **23 slips** in `site/index.html` (21
  `gloss` + 2 `xref gloss`).
- **The homepage Doc model** (`record.ts`) is a real ADR-015 doc: content blocks are `marker` +
  `text` runs; inline marks (gloss/cite/…) are mark ops over the block's text range. `jsonToBlocks`
  reads marks back but **skips any run of `kind: "island"`** — the walker only handles marker/text
  (`record.ts:88-101`). Islands are not yet part of the homepage round-trip.
- **The golden gate** (`golden.test.ts`) asserts `renderHomepage(extract(index.html)) ===
  index.html` (normalized) — byte-identity. This is the correctness pin for Project A.
- **The record is living.** `base.json` has diverged from `extract(index.html)` and carries Julian's
  edits and comment threads as txns over the `import/html` id space. Re-running the importer would
  renumber ids and orphan those threads, so migration must be **append-only** and must **not touch
  the `import/html` id space**.
- **The island seam is proven.** `@zettel/island-figure` is a one-editable-slot island (a read-only
  `media` slot + an editable `caption` slot); editing "just works" through the unchanged
  `mount`/`enumerateHosts` host discovery (`island-figure/src/index.ts:82-147`). A gloss island is
  figure's editable caption slot, standalone.

## Design

### 1 · The island type — `@zettel/island-gloss`

A new package mirroring `@zettel/island-figure`'s structure. A gloss island has:

- **One slot, `body`** — the slip text, as blocks/text (real positions). Editable (rendered as a
  `data-z-slot` host so `enumerateHosts` binds it — the Project B/C editing path; in Project A the
  slot is only projected/serialized, never yet mounted).
- **One prop, `variant: "gloss" | "xrefgloss"`** — preserves the two CSS classes so render can
  re-emit `class="gloss"` vs `class="xref gloss"`. LWW is unnecessary (variant is set at creation
  and never concurrently rewritten); it is a plain prop with no structural op vocabulary, so the
  model facet's `applyChange` is identity (exactly figure's shape, `island-figure:135`).
- **Three facets** registered via `defineIslandModel` / `defineIslandProjection` /
  `defineIslandView`, mirroring figure:
  - *model*: `applyChange` identity, `fieldTouches: {}`.
  - *projection*: project the `body` slot; `liveSlots` returns `body`; `corrections` empty.
  - *view*: render a card element carrying `data-z-island`, with the `body` slot rendered into a
    `data-z-slot="<islandZid>|body"` editable host + an `enumerateHosts` that strict-parses its own
    2-part key (figure's exact host-discovery pattern, `island-figure:116-127`). **Project A does not
    mount this** — the view facet is written and unit-tested here so Projects B/C have it, but the
    homepage surface in Project A is still the publish/`renderHomepage` path.

`registerGlossIsland()` is the single idempotent wiring call, called wherever the homepage registers
islands (alongside `registerCommentIsland`).

### 2 · Extract / render round-trip (the publish path)

The homepage's bespoke HTML round-trip learns the island representation, replacing the mark path for
gloss/xrefgloss:

- **`extract` / `inline.ts` (HTML → record):** `<span class="gloss" data-g="SLIP">visible</span>`
  becomes (a) a gloss **island** whose `body` slot is a single text block holding `SLIP` (entity-
  decoded), and (b) an inline mark over `visible` whose value is the island's **handle**. The two
  gloss `OPENERS`/`OPEN`/`CLOSE` entries (`inline.ts:22-23,78-79,89`) move from "value = slip string"
  to "value = handle; slip text sourced from the island."
- **`render.ts` / `record.ts` (record → HTML):** `jsonToBlocks` learns to walk `kind: "island"` runs;
  for a gloss island it reads the `body` slot's text and indexes it by handle. When rendering an
  inline gloss mark, render resolves the mark's handle → slip text → re-emits `data-g="SLIP"` using
  the **existing `encodeAttr`** so the attribute bytes are identical to today.
- **Where the island run sits in the store:** appended in a gloss region (analogous to where comment
  threads sit — after a marginalia-style marker), so it never intrudes on the prose block sequence
  the chrome holes fill. The default reading (and thus the published page) renders glosses only via
  the resolved inline mark, never by dumping the island region inline.

### 3 · Migration of the 23 slips (append-only)

A one-shot migration script (run once, under a `cc/` agent id, its output an append-only txn added
to `site/homepage.zettel/txns/`) that, for each existing gloss/xrefgloss mark in the live record:

1. Splices a gloss **island** into the gloss region, its `body` slot seeded with the slip text
   (positions minted in the **`cc/` counter space**, never `import/html`).
2. Rewrites the anchor: a `remove` mark op retiring the old string-valued gloss mark, and an `add`
   mark op of the same type over the same visible range whose value is the new handle. (Mark
   `add`/`remove` both exist — `marks.ts:53,63`.)

All `import/html` ids are preserved, so every existing anchor and comment thread still resolves.
Verification: the projected reading (`zettel read`) and the published render are unchanged
pre/post-migration except that gloss slips now resolve through islands.

## Golden gate & risks

- **Primary pin:** `golden.test.ts` must stay green through the island representation —
  `renderHomepage(extract(index.html)) === index.html` (normalized). extract→render is a pure
  round-trip in the test; ids are irrelevant there, only the HTML output.
- **Top risk — entity round-trip.** Slips carry HTML entities (`repository&#39;s`). Today the mark
  value stores the decoded string and `encodeAttr` re-encodes on render. Once the slip is island
  `body` text, render's island→`data-g` path must re-encode **identically** via the same
  `encodeAttr`. **This is the first test written** (a slip with `&#39;`, `&amp;`, `<`, `"`).
- **Second risk — slip text is plain (no nested inline marks).** `data-g` is a flat attribute today,
  so the `body` slot is a single plain-text block. If a slip ever needs its own emphasis, that is
  out of scope (future). The migration/extract asserts no inline markup inside a slip.
- **Living-record safety.** Migration is append-only and stays out of the `import/html` id space;
  `base.json` is never rewritten. A dry-run that re-projects and diffs the reading guards against
  orphaning threads before the txn is committed.

## Testing

- **`@zettel/island-gloss` facet tests** — mirror figure's: model `applyChange` identity, projection
  `liveSlots`/`corrections`, view render emits one `data-z-island` + one `data-z-slot="…|body"`
  host, `enumerateHosts` strict-parses its own key (and rejects a foreign nested island's key).
- **Round-trip unit tests** (`inline`/`record`/`render`) — gloss & xrefgloss island ↔ HTML, incl. the
  entity round-trip and the `xref gloss` variant class.
- **Golden gate** — unchanged assertion, must pass through the island path.
- **Migration verification** — a test that loads the live record, applies the migration txn, and
  asserts the projected reading is unchanged and every prior comment thread still resolves.

## Decomposition (context; B and C are separate specs)

- **A · Gloss-as-island (this spec)** — model + publish path + migration. No UI. Independent.
- **B · Real editing surface** — replace the newsprint textarea click-to-edit (`web/main.ts:211-258`,
  a plain-text hack that flattens marks) with `@zettel/editor`'s mount (already proven in
  `tools/collab-proto/web/seam-demo.ts`). Gives mark-preserving inline editing and makes island slots
  editable hosts. Parallel to A; prerequisite for C.
- **C · Gloss authoring UX** — create a gloss from a selection, pin + edit the slip card, comment
  inside it. Depends on A + B.

Sequencing approved: **A → B → C.**

## Out of scope (Project A)

- Any editor/UI change (the newsprint surface stays on the publish path in A).
- Editing a slip's text or commenting inside a slip (needs B; delivered in C).
- Inline markup *inside* a slip.
- Compaction/regeneration of `base.json`.
