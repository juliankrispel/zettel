# The real editing surface — WYSIWYG in-place editing on the homepage (Project B)

- **Status:** Approved for planning (Julian), 2026-07-25. Second of the A → B → C decomposition
  (gloss-as-island → **real editing surface** → gloss authoring UX). Mechanism chosen by prototype
  spike (verdict below), not speculation.
- **Relates to:** `tools/homepage/web/main.ts` (the newsprint surface being evolved — the textarea
  click-to-edit hack it retires lives at `:211-258`), `packages/editor/src/editor.ts`
  (`createEditor` — mount transaction seam, ADR 017), `packages/view-dom/src/mount.ts` (mount +
  per-host bindings + `decorations`), `tools/collab-proto/web/seam-demo.ts` (the proven
  `createEditor`/`onCommit`/`applyExternal` reference), `tools/homepage/src/render.ts`
  (`renderHomepage` — the chrome projection, kept), `tools/homepage/src/inline.ts` (the mark →
  class vocabulary reused for decorations), `tools/collab-proto/src/comments.ts` (`buildComment` —
  the island+mark-over-selection shape reused for gloss creation), `@zettel/island-gloss` (Project A).

## Purpose

The newsprint surface lets Julian edit *on* the styled homepage today, but the editing is a
**textarea swap** (`main.ts:226-258`): clicking a block hides it and substitutes a `<textarea>`
bound to `span.textContent`, saved by a whole-block plain-text replace. It **flattens every inline
mark** — a block with a gloss/cite/link edited this way loses those marks. Project B replaces that
with a **real, mark-preserving editing surface, in place on the styled page**, and adds
**gloss creation + editing** as first-class — the foundation Project C's authoring UX builds on.

## Prototype verdict (why Mechanism 2)

Two throwaway spikes settled the mechanism (notes were kept in `tools/homepage/web/SPIKE-NOTES.md`,
now folded here and deleted):

- **Spike 1 — "mount owns the styled page" (Mechanism 1) is too expensive.** A real editor mounted
  over the whole record *edits* it (typing commits; islands render; base serif/paper styling
  carries), but emits **flat generic blocks** — losing the entire chrome (section numbering,
  contents, board, figures, reading measure) *and* rendering the homepage's custom inline marks
  (gloss/cite/xref) **unstyled**. Reproducing all that inside the editor is essentially porting
  `renderHomepage` into view-dom.
- **Spike 2 — per-region editors (Mechanism 2) work, positively proven.** Transplanting the full
  `renderHomepage` chrome, then mounting `createEditor(subDoc, { decorations })` into ONE content
  region's `data-pos` span — where `subDoc` **reuses the record's own runs + ids** for that block —
  gives: full chrome preserved, the region editable in place, inline marks **styled via
  decorations**, and edits that are **record-native**. The committed txn was
  `splice insert " ACTUALLY " after {import/html:1285}, new text {spike2:1}` — it references the
  record's own position, so the block-slice ↔ record mapping worry **dissolves**: because the
  sub-doc reuses record ids, edits are directly appendable transactions.

## Scope

**In (v1):**
- Real, mark-preserving **within-block editing** on the styled page: typing, bold/italic/link,
  IME, undo/redo — through `@zettel/editor`'s mount, one editor per content region.
- **Editable block types (v1):** prose regions — `abstract`, `para`, `quiet`, `listingcap`,
  `tablecap`, `footnote`, `ref`, `footer`, `board-card` (and `board-h3`/`board-p`), plus the title
  `h1`/`subtitle`. **Excluded in v1:** the **`dateline`** (reserved for Julian's hand — CLAUDE.md,
  Pin 7) and **`h2` heading regions** (Finding 2 — the contents/nav lists each section's curated
  `shortTitle` attr, which is a *separate*, often-shortened string from the heading text; editing a
  heading in place would desync heading ↔ `shortTitle` ↔ contents with no v1 reconciliation path).
  Non-editable blocks render read-only (as today's non-hole chrome).
- **Inline-mark decorations:** the homepage mark vocabulary (`gloss`, `xrefgloss`, `xref`, `cite`,
  `booklink`, `link`, `emkind`, `em`, `fnref`) rendered styled inside the editor via a `decorations`
  builder driven by the **folded** mark state (Finding 4 — `attributesAt` semantics / ADR 012,
  never raw `add` ops, so a later-removed mark is not painted), reusing `inline.ts`'s mark → class map.
- **Record-native persistence:** each region editor's `onCommit` broadcasts/persists the txn via the
  existing butler `/txn` transport; remote SSE txns integrate via `applyExternal` into the affected
  region.
- **Gloss (and comment) creation is a RECORD-LEVEL transaction, not a region dispatch** (Finding 1):
  the island lives in the marginalia/gloss region, which no single block's sub-doc contains, so an
  op creating it cannot be committed through a region editor (whose doc is `[marker, blockTextRuns]`
  only). Creation follows the rail's existing full-record path (`main.ts`'s `client.comment` shape):
  one atomic transaction — **island first, then the handle-valued mark** over the selected range —
  built against the full doc, posted via the transport, integrated into the full doc, and pushed
  into the touched region editor via `applyExternal` so the new mark appears styled. It is therefore
  **outside the region's undo History** (see Undo contract). Selection maps to record space via the
  region's record-start offset (the sub-doc reuses record ids, so the selection's anchors *are*
  record positions).
- **Gloss slip editing** via the gloss island's editable `body` slot host (the figure-caption
  pattern; Project A shipped the view facet) — this *is* a region-editor concern once the island
  exists.
- The existing **comment rail, highlights, showDeleted toggle, undo/redo controls** carried over,
  re-wired onto the editor seam (as `seam-demo` already does for comment creation).

**Out (deferred, with cause):**
- **Cross-block structural editing** — Enter-splits a paragraph, merge-on-Backspace, add/remove a
  block. These cross the per-region boundary and would either need a whole-page single editor
  (reopening the Mechanism-1 chrome problem) or bespoke boundary handling that re-runs
  `renderHomepage`. Deferred to a later slice; v1 is block-scoped, matching today's editing surface
  but making it real. Adding/removing whole blocks stays a record-level operation (as today).
- Any change to `renderHomepage`/the publish path or the golden gate (the chrome projection is kept
  verbatim; B only changes how the transplanted regions are made editable).
- The gloss authoring *UX* polish (pinning, rail placement of in-gloss comments) — that is Project C.

## Design

### Units

1. **`decorations` builder** (`web/mark-decorations.ts`) — `(doc: Doc) => Decoration[]`: derive the
   **folded** (currently-live) inline marks — `attributesAt`/ADR-012 resolution, never raw `add` ops
   (Finding 4) — and emit `{ from, to, className }` per homepage mark type using `inline.ts`'s class
   map. One clear responsibility; unit-testable without the DOM (incl. an add-then-remove case).
2. **Sub-doc extraction** (`web/region-doc.ts`) — given the full record + a block's marker id,
   return a `Doc` of `[marker, ...blockTextRuns]` (reusing the record's runs/ids verbatim) plus the
   `add` mark ops whose resolved range falls in the block. Record-id-preserving, so edits are
   record-native. Pure; unit-testable.
3. **Region-editor manager** (`web/region-editors.ts`) — for each `data-pos` region in the
   transplanted chrome (content holes + board cards): extract its sub-doc, `createEditor(subDoc,
   { agent, decorations })`, `mount(regionEl)`, wire `onCommit → post(txn)`, hold a handle for
   `applyExternal(remoteTxn)`. Owns the map of region-id → editor; tears down/rebuilds on re-render.
4. **`web/main.ts` rewired** — keep load + `renderHomepage` transplant + styles + `runHomepageScript`
   (figures) + the comment rail + SSE + runhead controls; **delete** the textarea path
   (`bindBlocks`/`startEdit`/`saveEdit`/`cancelEdit`, `:211-258`) and drive the region-editor manager
   instead. Remote txns route to the right region editor by matching the txn's touched positions to a
   region's block range (fallback: full re-render).
5. **Gloss-create command** (`web/gloss-command.ts`) — `buildGloss(fullDoc, agent, alloc, from, to,
   slip): { txn, handle }`, a **record-level** builder modeled directly on `comments.ts`'s
   `buildComment` (Finding 1): one atomic transaction — the gloss island (`glossIsland`, body =
   slip text) spliced into the marginalia/gloss region **first**, then a `gloss` mark over the record
   range `[from,to)` valued with the island handle. It operates on the FULL doc (not a region
   sub-doc), is posted via the transport and integrated (full doc → `applyExternal` into the touched
   region), and lives **outside** any region's History. `[from,to)` is the record-space range mapped
   from the focused region editor's `selectionOffsets()` + its record-start. This is the seam
   Project C's authoring UX will call.

### Data flow

`load` → `renderHomepage(serialize(doc), chrome, {addressable})` → transplant → for each `data-pos`
region, region-editor manager mounts a `createEditor` over its record-id sub-doc with decorations.
A keystroke → editor `dispatch`/beforeinput → record-native txn → `onCommit` → `post` to butler +
integrate locally (into both the region editor and the full doc — Pin 5). **Gloss/comment creation**
→ map the focused region's selection to a record range → `buildGloss`/`buildComment` (record-level,
island-first) → `post` + integrate into the full doc → `applyExternal` into the touched region so the
new mark renders styled (outside region History — Finding 3). A remote `txn` (SSE) → route to the
owning region → `applyExternal` (deferred if that region is mid-composition — Pin 6). A structural
change (block add/remove, or a deferred split) → re-run `renderHomepage` + rebuild region editors,
preserving the caret (region id + offset).

### Re-render & caret survival

A content edit stays inside one region and never re-runs `renderHomepage`: the chrome is unchanged,
and with `h2` headings excluded from editing (Finding 2), no editable region's *text* feeds the
derived numbering (h2 *position*), contents (h2 `shortTitle` *attr*), or board (board *structure*).
Only a structural change (block add/remove; a later-slice split/merge) re-renders. Caret survives a
re-render by re-resolving `(regionId, offset)` after the region editors are rebuilt — the shape
`main.ts` uses today (`captureCaret`/`restoreCaret`).

**IME vs re-render (Pin 6):** a full re-render (or region rebuild) triggered while a region hosts an
**active composition** would destroy the composition. The manager must **never rebuild a composing
region**; it defers the rebuild for that region until `compositionend`. (Same mid-composition bug
family as the caret-survival care above.)

### Undo contract (Finding 3)

Undo spans two systems and the seam is stated so "undo did nothing" cannot happen silently:
- **Per-region History** (typing, inline marks within a block): `Cmd-Z`/`Cmd-Shift-Z` and the
  global undo/redo runhead buttons act on the **focused region editor's** History.
- **Doc-level inverse-txn path** (rail/record-level ops: comment resolve, comment create, and — per
  Finding 1 — **gloss/comment creation**): these never enter a region History; they undo through the
  **rail's own control**, exactly as today. Creating a gloss and pressing `Cmd-Z` does *not* remove
  it (it was never in the focused region's History) — the rail is where it is undone.

### Invariants (Pin 5) — dual representation

The **full doc** (owner of the chrome render + remote-txn routing) and the **N region sub-docs**
(the editors) are two projections of one record; **every local commit and every `applyExternal`
must update both**. The gate: **after any commit or external application, re-extracting a region's
sub-doc from the full doc equals that region editor's live doc** (structure + folded marks). One
integration assertion enforces this and catches a whole family of desync bugs (a commit that reached
the editor but not the full doc, or vice-versa; a mis-routed remote txn).

## Risks

- **Many editors, one page.** One `createEditor` per content region (~30–75). Each owns an
  independent sub-doc/history; cross-block selection is impossible (blocks are separate) and undo is
  per-region — acceptable and matching today's block-scoped model. Watch mount/teardown cost on
  re-render; measure, and rebuild only changed regions if needed.
- **Mark decorations vs. true marks.** Decorations *paint* a className span over a range; they are a
  view layer, not the record's marks (the folded marks drive them — Finding 4). A gloss created from
  a selection is a real mark + island applied via a record-level txn then `applyExternal`d into the
  region, and the decoration re-derives from the folded state — proven in spike 2 (gloss stayed
  styled after an edit).
- **Region routing of remote txns.** A remote txn must reach the region whose block it touches; a
  mis-route just means a stale region until the next full re-render. v1 may fall back to a full
  re-render on any remote txn it can't cheaply route, and optimize later.
- **Islands inside a region.** A region's sub-doc includes its islands (gloss, comment anchors);
  the editor renders them via the registered facets. Comment-thread islands sit in the marginalia
  region (its own data-pos region or the rail), unchanged.

## Testing

- **`mark-decorations`** — unit: each homepage mark type → the right `{from,to,className}`; overlaps
  and the `xref gloss` two-class case; non-homepage marks (comment anchors) ignored; and an
  **add-then-remove** case proving a later-removed mark is NOT painted (Finding 4 — folded state).
- **`region-doc`** — unit: extraction reuses record ids; the sub-doc's marks resolve to the same
  text; a round-trip edit produces a txn referencing record positions (the spike-2 property, pinned
  as a test).
- **`gloss-command`** — unit: `buildGloss` builds ONE record-level txn — island **first**, then a
  handle-valued gloss mark over the range (mirrors the `buildComment` tests); asserts it targets the
  full doc's marginalia region, not a sub-doc.
- **Dual-representation invariant (Pin 5)** — integration: after a local commit and after an
  `applyExternal`, re-extracting the touched region's sub-doc from the full doc equals the region
  editor's live doc (structure + folded marks).
- **Integration (jsdom / Playwright as the surface allows)** — mount a region editor over a real
  extracted block, type, assert the mark stays styled and the emitted txn references record
  positions; create a gloss from a selection and assert island + mark land in the full doc and the
  region re-renders styled; a remote `applyExternal` updates the region without clobbering the caret;
  a re-render is deferred while a region is mid-composition (Pin 6). **Fixtures must never select the
  `dateline` block as the "real extracted block" (Pin 7 — reserved for Julian's hand).**
- The publish golden gate is untouched (B changes no `render.ts`/record code) and must still pass.

## Decomposition (context; C is a separate spec)

- **B (this spec)** — the real in-place editing surface + gloss create/edit seam. Within-block v1.
- **C — gloss authoring UX** — pin/place the gloss card, comment *inside* a slip, the rail
  placement of in-gloss comments. Rides B's editor seam + Project A's gloss island editable slot.

## Out of scope (Project B)

- Cross-block structural editing (Enter-split, merge, add/remove block) — later slice.
- `renderHomepage`/publish/golden-gate changes.
- The live-record gloss migration (Project A's pending manual step) — independent.
