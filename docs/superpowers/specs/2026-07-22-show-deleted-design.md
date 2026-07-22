# showDeleted — track-changes as a reading

- **Status:** Approved for planning (Julian), 2026-07-22. DX-layer slice (brief §6/§9.4). New branch
  `show-deleted` off `main`.
- **Relates to:** the [DX API brief](../../devx-api-brief.md) §6 ("`project(doc, {showDeleted:true})` — render
  tombstoned positions struck-through in the deleter's colour. Track changes as a *reading*, not a mode someone
  had to enable — the document was incapable of not tracking. Small, gateable: oracle extends, differential
  covers") and §9.4; the [attribution-exposure slice](../../attribution-exposure-verdict.md) (`deleterOf` — the
  deleter off the liveness register — is the colour input); the [paint-decorations slice](../../paint-decorations-verdict.md)
  (`project(doc, decorations?)`, the `<span class>`/author-colour render approach); ADR 006 (the liveness
  register — `livenessId` attributes deletes).

## Purpose

Tombstones are never discarded (ADR 006), so the document was **incapable of not tracking** its own history.
This slice surfaces that as a **reading**: `project(doc, …, {showDeleted:true})` includes deleted text at its
document position, struck-through and coloured by its **deleter**. It is opt-in and **read-only** — the live
editor is untouched (tombstones stay invisible, the offset map and carets unchanged); a showDeleted view is a
separate, read-only track-changes panel. A projection + render slice — no incremental-projector, mount, or
selection change.

## Grounding (measured, not assumed)

`segment.ts:30` is the single skip point (`if (r.deleted) continue`) — the live projection never advances its
offset for a tombstone. `TextNode = {kind:"text", text, attrs}` with `attrs: Record<string, unknown>` freely
admits a `deleted`/`deletedBy` flag. Each run carries `livenessId?: PositionId`; a DELETED run's
`livenessId.agent` is its deleter (`deleterOf`'s exact source). So `showDeleted` = "emit deleted text runs as
`{deleted:true, deletedBy:livenessId.agent}` TextNodes WITHOUT advancing the live offset" — live positions,
`attributesAt`, and the live projection stay byte-identical; deleted text merely interleaves into the inline
stream at its document position.

## Scope

**In (`@zettel/projection`):** `segment(doc, decorations?, opts?: {showDeleted?: boolean})` +
`project(doc, decorations?, opts?)` — a non-breaking third arg (decorations stays positional); the showDeleted
emission of deleted text runs; unit tests + the differential (deleted text at document position, `deletedBy ===
deleterOf`, live byte-identical). **In (`@zettel/view-dom`):** render maps `attrs.deleted` → a `<del>` wrapper
with `attrs.deletedBy` → a deleter-colour class (`del-author-<slug>`) — the struck-through, deleter-coloured
read node; a render unit test. **In (demo + e2e):** a read-only track-changes PANEL beside the live editor
(mounts/renders the showDeleted projection) + a real-Chromium e2e (delete text → it reappears struck-through in
the deleter's colour). No `@zettel/model` change.

**Out (deferred, each with a reason):** **Incremental `projector.project` showDeleted** — this reading uses the
pure `project`; the live incremental view never shows deleted. **Interactive editing IN showDeleted** (carets/
typing over tombstones) → a full-space offset-map change, a much larger slice. **Marks on deleted text** (its
bold/italic) — MVP shows the struck text + deleter, not the LWW mark fold over a non-live offset; deferred.
**Deleted MARKERS / islands / inline-objects** (a deleted block boundary or void) → v1 is deleted text runs; a
deleted block is a later refinement. **A live editor toggle** (showDeleted in the editable surface) → out; the
panel is a separate read-only render.

## Architecture

### A. `segment(doc, decorations?, opts?)` — emit deleted text when `showDeleted`
Replace the blanket `if (r.deleted) continue;` with:
```
if (r.deleted === true) {
  if (opts?.showDeleted === true && r.kind === "text") {
    for (const ch of r.text) {
      items.push({ kind: "inline", node: { kind: "text", text: ch, attrs: { deleted: true, deletedBy: r.livenessId?.agent } } });
    }
  }
  continue; // a tombstone advances NO live offset (offset only counts live positions -> attributesAt stays live-space)
}
```
Deleted text nodes carry ONLY `{deleted, deletedBy}` (no live-space mark fold — a tombstone has no live offset;
its original marks are a named deferral). Deleted markers/islands/inline-objects are still fully skipped (v1 =
text). `deletedBy` is `livenessId?.agent` (a deleted run has a `livenessId` per ADR 006; `undefined` only
defensively → render falls back to an uncoloured `<del>`). Decorations (`buildClassAt`) apply to LIVE offsets
only, unchanged — a deleted node gets no decoration class.

### B. `project(doc, decorations?, opts?)` forwards `opts` to `segment`.
`export const project = (doc, decorations?, opts?): ProjTree => assembleForest(segment(doc, decorations, opts).items);`
Absent `opts` (or `showDeleted !== true`) ⇒ byte-identical to today (the deleted-skip is unchanged). The
incremental `projector.project` is NOT changed (showDeleted is a pure-`project` reading).

### C. render — `attrs.deleted` → `<del class="del-author-<slug>">`
In `captureInline`, when a text node's `attrs.deleted === true`, wrap it in a `<del>` element (instead of / in
addition to the usual wrappers) and add a deleter-colour class derived from `attrs.deletedBy`
(`del-author-<slug>` via the same agent→slug map the per-author-colouring demo uses; no class when `deletedBy`
is absent). The `<del>` is the semantic strike; the class colours it. A showDeleted tree is rendered READ-ONLY
(the panel), so offset-map recording of a deleted node is irrelevant to editing — but keep it consistent
(record the text node as usual so the read render is well-formed).

### D. Demo panel + e2e
A read-only track-changes panel in the playground that renders `project(liveDoc, undefined, {showDeleted:true})`
(re-render on each edit; read-only — `contenteditable=false` or a plain render, no mount/beforeinput). Delete
text in the live editor → the panel shows the deleted text struck-through in the deleter's colour. A CSS rule
for `del.del-author-*`.

### E. Doc-purity / no substrate change
`showDeleted` reads the existing `deleted`/`livenessId` structure; the doc, `attributesAt`, and the live
projection are untouched. Additive optional arg only. No `@zettel/model` change.

## Gates
- **Live byte-identical:** `project(doc)` === `project(doc, undefined, {})` === `project(doc, undefined,
  {showDeleted:false})` (the tombstone skip unchanged); a doc with tombstones projects the SAME live tree with
  or without the option when `showDeleted` is off.
- **showDeleted emits the tombstone at its document position:** `[A "one"][B-deletes "two"][C "three"]` (the
  "two" run deleted by agent B) → `project(…, {showDeleted:true})` inline is `one` then `two`
  (`{deleted:true, deletedBy:"B"}`) then `three`, in that order; the LIVE text ("one"+"three") is byte-identical
  to `project(doc)`'s.
- **`deletedBy === deleterOf` (differential, `@zettel/fuzz`):** over a deletion-heavy multi-agent corpus, for
  every deleted TextNode in the showDeleted projection, its `deletedBy` equals `deleterOf(doc, <that
  position's id>)`; and the showDeleted tree's non-deleted TextNodes' concatenated text equals the live
  projection's text (live content preserved, only deletions added). Generous `numRuns`.
- **Render `<del>` + deleter colour:** a `{deleted:true, deletedBy:"B"}` TextNode renders inside `<del
  class="del-author-b">`; a live node renders no `<del>`; a `{deleted:true}` with no `deletedBy` renders a bare
  `<del>` (no colour class).
- **Read-only panel + Playwright e2e (real Chromium):** the panel renders the live doc's deletions
  struck-through; deleting text in the live editor makes it appear struck-through and coloured by the deleter in
  the panel; the live editor's own DOM has NO `<del>` (deletions stay invisible there); `escapes() === 0`.

## Success criteria / verdict
`project(doc, …, {showDeleted:true})` surfaces track changes as a reading — deleted text at its document
position, struck-through and coloured by its deleter (`deletedBy = livenessId.agent`, cross-checked against
`deleterOf`) — while the live editor and projection stay byte-identical and untouched. Proven in projection/
render units, a `deletedBy⇔deleterOf` differential, and a read-only real-Chromium track-changes panel. The
verdict confirms the reading-not-a-mode framing, the live byte-identity, and names the deferrals (incremental
showDeleted, interactive editing in showDeleted, marks-on-deleted-text, deleted markers/islands).

## Deferrals
Incremental `projector.project` showDeleted → later. Interactive editing in showDeleted (full-space offset map)
→ larger slice. Marks on deleted text → later. Deleted markers/islands/inline-objects → later (v1 = text).
Live-editor toggle → out (panel is read-only). No `@zettel/model` change.
