# DX Probe 1 — `@zettel/editor` façade: the thirty lines

- **Status:** Approved for planning (Julian), 2026-07-22. First DX-layer slice (a strategic pivot from the
  M3.1c list-gesture window). New package `@zettel/editor`. New branch `dx-probe-editor-facade` off `main`.
- **Relates to:** the [adopted DX API brief](../../devx-api-brief.md) §2.3 (Store shape — the chosen front
  door), §8 Probe 1 (the thirty lines), §9.1 (sequencing: this slice = Probe 1; Probes 2/3 + `@zettel/react`
  later). Wraps `@zettel/view-dom`'s `mount`/`MountHandle` (Julian's architecture choice: "Wrap mount (MVP)").
  Reuses `mount`'s `doMark` pattern for the one new edit primitive. No `@zettel/model` / `@zettel/projection`
  internal change.

## Purpose

Standing up an editor today requires choosing a store backend, hand-building `{store, markOps}`, threading an
immutable `History`, seeding an allocator, and managing agent identity — all correct, none acceptable as a
front door (brief §1). This slice ships the **front door**: `createEditor()` encapsulates that ceremony, and a
**round-trippable serialization** (`serialize`/`deserialize`) makes save/reload a one-liner. Proven by
**Probe 1** written RED-first: `createEditor()` → mount → type → bold → undo → `serialize(editor.doc)` →
reload → everything intact. If any line needs a comment, the shape is wrong.

## Grounding (measured, not assumed)

Pure round-trip probes against the real model established the two load-bearing facts:
- **Serialization is a JSON round-trip of the full run list.** `doc.store.runs()` is **full-space** (includes
  tombstones with `deleted`/`livenessId`); a `Doc` is `{store, markOps}` where every run is plain JSON data
  (`PositionId` = `{agent, counter}`, strings, attrs). `JSON.stringify({runs: [...doc.store.runs()], markOps})`
  → `{store: sumTree(runs), markOps}` reloads with **materialize, project, and run-count all matching** — even
  after an edit + undo (tombstones preserved). Island runs nest `Doc`s in `slots` whose `store` is a backend
  object (not JSON-able directly); the probe has none, so this slice **throws** on island runs (named deferral).
- **A programmatic `insertText` mirrors `doMark`.** `mount`'s `doMark` is the template: `planEdit(doc, alloc,
  intent, group)` → `apply` → `commit` → `syncDom` → `writeSelection` → push one undo unit. An insert is
  `intent = {kind:"replace", lo, hi, text}` (`input.ts`). No selection → fall back to the doc's live end
  (`positionCount(doc)`).

## Scope

**In:** a new `packages/editor` package (`@zettel/editor`); `createEditor(opts?)` returning an `Editor`
(sumTree default, empty-paragraph seed, auto agent, command sugar, `mount`/`doc`/`destroy`); a `serialize`/
`deserialize` pair (full-space JSON, island-throw); ONE new `MountHandle.insertText(text)` method in
`@zettel/view-dom` (the model-authoritative insert primitive `editor.type` delegates to); the Probe-1
integration test (RED-first); gates; a verdict.

**Out (deferred, each with a reason):** the **headless "store owns the loop" refactor** (`editor.doc` live
before any mount; `mount` a pure view over an external store — brief §2.3 ideal) → its own slice, a large
`mount.ts` change. **Island serialization** (recursive slot-`Doc` capture) → when islands are used (Probe-2+).
**A compact/versioned wire format** → the wire ADR, later (brief §9.6). **Probes 2 & 3** (mentions, block
links) and **`@zettel/react`** → the second DX wave. **History serialization** (undo stack surviving reload) →
out; reload starts a fresh session over the loaded doc (the doc's content/marks/tombstones are intact; the undo
horizon resets — standard for a load). No `@zettel/model` / `@zettel/projection` internal change.

## Architecture

### A. `packages/editor` package
Mirror `packages/view-dom`'s scaffolding: `package.json` (`name: "@zettel/editor"`, `type: module`,
`main`/`types` → `./src/index.ts`, deps `@zettel/model` + `@zettel/view-dom` at `workspace:*`); `tsconfig.json`
(extends the base, `references` model + view-dom, lib includes `DOM`); `src/index.ts` barrel exporting
`createEditor`, the `Editor` type, `serialize`, `deserialize`.

### B. `createEditor(opts?)` → `Editor`
`opts?: { agent?: string; doc?: Doc }`.
- **agent:** `opts.agent ?? <auto opaque id>` (a generated id — e.g. `crypto.randomUUID()` with a fallback —
  so two editors, and a reloaded editor over a saved doc, never collide ids; brief §7 "agent ids are opaque
  strings"). Overridable for deterministic tests.
- **initial doc:** `opts.doc ?? { store: sumTree([ marker({agent, counter:0}, "paragraph") ]), markOps: [] }`
  — a single empty paragraph on a **sumTree** store (the brief's default). The base marker is at counter 0;
  `mount`'s session allocator starts at counter 1 (`createAllocator(agent, 1)`), so no id collision.
- Holds `agent` + the current `doc` + a nullable `MountHandle`.
- **`editor.mount(el)`** → `mount(el, doc, { agent })`; store the handle; return `editor` (chainable).
- **`editor.doc`** (getter) → `handle ? handle.getDoc() : seedDoc`.
- **Command sugar** (each one line over the handle; ≤ ~9): `type(text)` → `handle.insertText(text)`;
  `bold()` → `handle.toggleMark("bold")`; `italic()` → `handle.toggleMark("italic")`; `link(url)` →
  `handle.link(url)`; `toggleList()` → `handle.toggleList()`; `undo()` / `redo()`; `selectAll()` (sets the DOM
  selection to span the mounted content, so a subsequent `bold()` applies to a range — the probe needs this to
  bold typed text, since `insertText` does not consume a pending toggle); `subscribe(fn)` →
  `handle.subscribe(fn)`. `selectAll()` builds a `Range` over the mounted root's contents and sets
  `window.getSelection()` — no new handle method needed (`toggleMark`/`resolveRange` read the live selection).
  Commands before `mount` **throw a clear error** ("call editor.mount(el) before editing") so misuse is loud,
  not silent (the headless path is the deferred refactor).
- **`editor.destroy()`** → `handle?.destroy()`.

### C. `MountHandle.insertText(text)` (new, in `@zettel/view-dom`)
A programmatic model-authoritative insert, mirroring `doMark` exactly:
- `const r = resolveRange() ?? { lo: positionCount(doc), hi: positionCount(doc) }` (fall back to the live doc
  end when nothing is selected — so `type()` works immediately after mount, before any user caret).
- `const intent = { kind: "replace", lo: r.lo, hi: r.hi, text }`; `const group = \`group-${groupSeq++}\``;
  `const plan = planEdit(doc, alloc, intent, group)`; if `!plan` return; `apply` → `commit` → `syncDom()` →
  `writeSelection(plan.selAfter ?? {lo: plan.caretAfter, hi: plan.caretAfter})`; push `{group, selBefore:
  {lo:r.lo, hi:r.hi}, selAfter}` onto `undoStack` (trim to `maxDepth`); `redoStack = []`; `resetBurst()`.
- Wire it onto the returned handle (`insertText: (text) => insertText(text)`) and add `insertText(text: string):
  void` to the `MountHandle` interface. It is a real editing-API method (not a debug accessor). Existing
  `MountHandle` consumers/tests are unaffected (additive).

### D. `serialize(doc)` / `deserialize(str)` (in `@zettel/editor`)
- **`serialize(doc: Doc): string`** = `JSON.stringify({ v: 1, runs: mapRuns([...doc.store.runs()]), markOps:
  doc.markOps })`. `mapRuns` passes text/marker/inline-object runs through as-is (all JSON data); an **island
  run throws** `Error("@zettel/editor: island serialization is not yet supported")` (named deferral — no silent
  corruption). The `v: 1` version tag reserves the format (brief §7 reservation pattern).
- **`deserialize(str: string): Doc`** = parse; assert `v === 1` (else throw a clear version error);
  `{ store: sumTree(o.runs), markOps: o.markOps }`.
- Round-trip guarantee (grounded): `materialize`, `project`, and run count are identical across
  serialize→deserialize, including tombstones after an edit+undo.

### E. Doc-purity / no substrate change
`@zettel/editor` composes existing `mount` + `sumTree` + `serialize`. The only `@zettel/view-dom` change is the
additive `insertText` method (which reuses `planEdit`/`apply`/`commit`, the existing model-authoritative path).
No `@zettel/model` / `@zettel/projection` change. Convergence/undo semantics unchanged.

## Gates
- **Probe 1 — the thirty lines (RED-first, the headline gate):**
  ```
  const e = createEditor(); e.mount(el);
  e.type("hello");            // "hello"
  e.selectAll(); e.bold();    // "hello" is bold
  e.undo();                   // undo the bold -> "hello" plain  (proves undo)
  e.selectAll(); e.bold();    // bold again -> "hello" bold
  const saved = serialize(e.doc);
  const e2 = createEditor({ doc: deserialize(saved) }); e2.mount(el2);
  // assert e2: materialize is "hello" AND it is bold (marks survived the round-trip,
  // including the tombstone left by the undo)
  ```
  Written FIRST as a failing test; the façade makes it green. No line needs a comment. Asserts, on `e2`: the
  rendered text is "hello", a `<strong>` wraps it, and `e2.doc`'s `attributesAt` reports bold — proving the
  full type→bold→undo→bold→serialize→reload path preserves content AND marks.
- **`insertText` primitive:** on a mounted empty editor, `handle.insertText("abc")` → doc materializes "abc",
  caret after it, one undo unit (`undo()` removes "abc"); a second `insertText("de")` at the caret extends it;
  inserting with no prior selection lands at the doc's live end.
- **Serialization round-trip (unit, model-level):** a doc with an edit + undo (tombstones present) →
  `deserialize(serialize(doc))` has identical `materialize`, `project`, and run count; the `v` tag and a
  bad-version string both behave (accept v1, throw on unknown).
- **Island-throw:** `serialize` on a doc containing an island run throws the named error (not silent
  corruption).
- **createEditor defaults:** no opts → a sumTree store, one empty paragraph, an auto agent; two `createEditor()`
  instances have DIFFERENT agents (no id collision); `opts.agent` overrides deterministically.
- **Edit-before-mount throws:** `createEditor().type("x")` (no mount) throws the clear "mount first" error.
- **Reload continues cleanly:** after reload (`createEditor({doc})` + mount), further edits (`type`, `bold`,
  `undo`) work and don't collide ids with the loaded doc (fresh agent).

## Success criteria / verdict
`createEditor()` stands up a working editor with zero ceremony (sumTree default, empty-paragraph seed, auto
agent, one-line commands over a wrapped `MountHandle`), and `serialize`/`deserialize` round-trips the full doc
(tombstones included) so save/reload is a one-liner — proven by the RED-first Probe-1 integration test plus
unit gates (insertText primitive, serialization round-trip, island-throw, defaults, edit-before-mount, reload).
The verdict confirms the wrap-mount architecture and the single additive `MountHandle.insertText`, states the
serialization format (`v:1` full-space JSON, island-throw), and names the deferrals (headless store refactor,
island serialization, wire format, Probes 2/3, `@zettel/react`, History serialization).

## Deferrals
Headless "store owns the loop" refactor → own slice. Island serialization → when islands ship. Compact/versioned
wire format → wire ADR. Probes 2 (mentions) & 3 (block links), `@zettel/react` → second DX wave. History
(undo-stack) serialization → out; reload starts a fresh session over the loaded doc.
