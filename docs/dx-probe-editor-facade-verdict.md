# DX Probe 1 verdict — `@zettel/editor` front door + serialization

- **Status:** Written for human sign-off (Julian) — the DX-probe exit deliverable (Task 4).
- **Date:** 2026-07-22.
- **Scope:** a new `@zettel/editor` package (`createEditor` + `serialize`/`deserialize`) wrapping
  `@zettel/view-dom`'s `mount`/`MountHandle`, plus ONE additive `MountHandle.insertText`. Measured: **453
  non-fuzz unit tests passed** (the `packages/editor` suite is 8/8); `tsc -b` clean. (The `packages/fuzz`
  package has pre-existing 5s-timeout flakiness — excluded for a clean signal; this slice touches no
  fuzz/model/projection code.)
- **Basis:** the first DX-layer slice — a strategic pivot from the M3.1c list-gesture window, executing Probe 1
  of the [adopted DX API brief](devx-api-brief.md) §8/§9.1. Architecture: **wrap `mount`** (Julian's choice);
  no `@zettel/model` / `@zettel/projection` internal change.

## The problem this closes

Standing up an editor required choosing a store backend, hand-building `{store, markOps}`, threading an
immutable `History`, seeding an allocator, and managing agent identity — all correct internally, none acceptable
as a front door (brief §1). This slice ships the front door and makes save/reload a one-liner.

## What shipped

- **`createEditor(opts?)` → `Editor`** — zero-ceremony: a **sumTree** store by default, an **empty paragraph**
  seed, an **auto opaque agent** (`crypto.randomUUID`, different per instance so ids never collide;
  overridable via `opts.agent`), and one-line command sugar over a wrapped `MountHandle`: `type`, `bold`,
  `italic`, `link`, `toggleList`, `undo`, `redo`, `selectAll`, `subscribe`. `editor.mount(el)` binds;
  `editor.doc` is the live doc (seed before mount, `handle.getDoc()` after). Editing before mount **throws** a
  clear "call editor.mount(el) before editing" — misuse is loud, not silent.
- **`MountHandle.insertText(text)`** (the one additive view-dom change) — a programmatic model-authoritative
  insert mirroring `doMark` exactly (plan → apply → commit → syncDom → writeSelection → one undo unit); inserts
  at the current selection, falling back to the doc's live end when nothing is selected. `editor.type`
  delegates to it. Pinned to insert at a real mid-document selection (`he|llo` → `heXYllo`, not appended) and to
  replace a non-collapsed selection — so it genuinely honors the selection, not just the fallback.
- **`serialize(doc)` / `deserialize(str)`** — a `v:1` **full-space JSON** round-trip:
  `{v:1, runs:[...doc.store.runs()], markOps}` ↔ `{store: sumTree(runs), markOps}`. Grounded and verified to
  preserve **materialize, project, AND run count**, including **tombstones** (deleted runs + `livenessId`)
  after an edit + undo. Island runs (nested `Doc`s in slots, not faithfully JSON-able) **throw** a clear "not
  yet supported" — a named deferral, no silent corruption; the version guard rejects an unknown (or missing)
  `v`.

## The headline gate — Probe 1, RED-first

```
const e = createEditor(); e.mount(el);
e.type("hello"); e.selectAll(); e.bold(); e.undo(); e.selectAll(); e.bold();
const saved = serialize(e.doc);
const e2 = createEditor({ doc: deserialize(saved) }); e2.mount(el2);
// e2: text "hello", a <strong> wraps it, e2.doc's attributesAt reports bold
```

Written first as a failing test; the façade makes it green — no line needs a comment. The final review confirmed
it is **non-vacuous**: the assertions read the RELOADED editor `e2`, and dropping the bold mark in
serialization would fail **two orthogonal ways** — no `<strong>` would render (the projection is mark-aware) AND
`attributesAt` would return empty. The `type→bold→undo→bold→serialize→reload` path preserves content AND marks,
including the tombstone the undo left behind.

## Findings named

1. **No Critical or Important findings.** Reviews: Task 1 (sonnet) Spec ✅ — flagged a **test-coverage gap**
   (all four `insertText` tests hit the live-end fallback; none pinned the real-selection branch), **fixed** by
   adding a mid-document-caret insert and a non-collapsed-replace test. Task 2 (sonnet) Spec ✅ / Approved —
   verified the round-trip preserves tombstones (traced `sumTree`/`buildTree`), the island-throw is genuine,
   and the version guard rejects unknown/missing `v`. Task 3 (opus) Spec ✅ / Approved, no findings — verified
   Probe-1 non-vacuity end-to-end, id-collision safety, and command delegation.
2. **`selectAll` — jsdom container-resolution (found & fixed in Task 3).** `range.selectNodeContents(rootEl)`
   yields a container-addressed selection `(DIV,0)..(DIV,1)` that jsdom did not resolve through mount's
   `domPointToOffset` → `resolveRange` saw `hi<=lo` → `toggleMark` silently no-op'd → the subsequent `undo()`
   deleted "hello" instead of un-bolding it. Diagnosed to root cause and fixed in the brief-pre-authorized
   direction — a **text-node-precise** range (first text node start → last text node end) that makes the real
   bold path fire — rather than weakening the load-bearing bold assertion. Correct for the probe's
   single-paragraph content and semantically general (TreeWalker spans all text nodes in order).
3. **`@zettel/projection` dependency (Task 2, adjudicated correct).** The serialize test imports `project` for
   the round-trip check; pnpm's strict linking requires a direct workspace-dependency declaration, and this
   monorepo has no `devDependencies` split (every dep, test-only or not, lives in `dependencies`, following
   `@zettel/view-dom`'s own precedent). Declaring it is the repo-consistent choice, not a miscategorization.
4. **Final whole-branch review (opus): MERGE-READY, no Critical/Important.** It re-verified serialization
   completeness (walked every `Run`/`MarkOp` field across the JSON boundary — all JSON-able; island is the only
   non-serializable shape, correctly thrown), Probe-1 non-vacuity, and zero substrate change. Five Minors; two
   were closed with doc-contract notes (commit `d534fd6`): (a) `serialize` only guards islands, not a non-JSON
   `attrs`/`props` value (Date/Map/function) — not reachable today (the model emits only JSON-safe attrs), now
   documented as the format's contract; (b) an explicit-agent-reuse footgun — `createEditor({agent:"x", doc:
   <authored by x>})` collides with the loaded doc's counters — now documented (the default fresh-agent reload
   path is always safe). The other three need no action: the projection test-dep (finding #3), a cosmetic
   spec/impl `mapRuns` drift, and `insertText` ignoring pending-format state (spec-intended for the programmatic
   façade).

## Deferrals (each with a cause)

- **The headless "store owns the loop" refactor** (`editor.doc` live before any mount; `mount` a pure view over
  an external store — brief §2.3 ideal) → its own slice, a large `mount.ts` change.
- **Island serialization** (recursive slot-`Doc` capture) → when islands are used (Probe-2+); currently throws.
- **A compact/versioned wire format** → the wire ADR (brief §9.6); the `v:1` tag reserves the slot.
- **Probes 2 & 3** (mentions, block links) and **`@zettel/react`** → the second DX wave.
- **History (undo-stack) serialization** → out; reload starts a fresh session over the loaded doc (content,
  marks, tombstones intact; the undo horizon resets — standard for a load).

## Bottom line

`@zettel/editor` is the front door: `createEditor()` stands up a working editor with zero ceremony (sumTree
default, empty-paragraph seed, auto agent, one-line commands over a wrapped `MountHandle`), and
`serialize`/`deserialize` round-trips the full doc — tombstones included — so save/reload is a one-liner. The
RED-first Probe-1 test (the "thirty lines", no comments) is green and non-vacuous across 453 non-fuzz tests and
a clean typecheck, composing the existing engine with a single additive `insertText` and no model/projection
change. The DX layer's job — hold the two load-bearing decisions (every position has a permanent name; every
tree is a disposable reading) up to the light — starts here.
