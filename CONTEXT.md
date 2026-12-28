# Zettel

Zettel is a sequence-first rich-text editor framework whose document is already the CRDT sync structure, with every tree — including the DOM — derived as a pure projection.

## Language

### Document & Storage

**Sequence**:
The document's continuous, addressable series of positions containing text runs, markers, inline objects, and islands.
_Avoid_: document tree, AST, node tree

**Run**:
A run-length-encoded storage entry in a **Sequence** — a text span, a **Marker**, an **Inline Object**, or an **Island** — that stays in place as a tombstone when deleted.

**RunStore**:
The immutable, persistent backend holding a **Sequence**'s runs and summaries (`sumTree` in production, `arrayStore` as the reference oracle).

**MarkStore**:
The immutable, persistent backend on a **Doc** holding all **Mark** operations, point-anchored structural claims (`blockType`, `parent`, attributes, marker liveness, live child counts), and a splice-invariant range-mark interval index (`markStore` in production, `arrayMarkStore` as the reference oracle).
_Avoid_: mark log, mark cache, reading index

**MarkSlice**:
A resolved, immutable window over the live **Marks** overlapping a live offset range `[lo, hi)`, exposing folded attributes, winning claims, edge stepping, and uniform-attribute slices without further store lookups.

**Marker**:
A single unpaired run `{ id, markerType, parent? }` expressing block structure; hierarchy is reconstructed at projection time rather than stored as paired open/close tags.

**Island**:
A single-position atom `{ id, islandType, props, slots }` whose **Slots** are recursive **Docs** addressed by path.

**Inline Object**:
A single-position atom with birth `props` and no **Slots** (such as a mention).

**Mark**:
An anchored operation (`add` or `remove`, optionally retiring a prior claim by `target` ID) with per-type expansion behavior, resolved by LWW `stampCompare` (Lamport clock, then peer, then counter).

**Anchor**:
A durable position address `{ ref, bias }` (`PositionId | "doc-start" | "doc-end"`, `"before" | "after"`) that stays valid across edits and peers.

**Offset**:
An ephemeral integer index into live positions, valid only for one **Doc** version and never stored across transactions.

### Editing, Reading & Vocabulary

**Transaction**:
An ordered list of `splice` and `mark` operations with `TxMeta` (`origin`, `peer`, `clock`, optional `undoGroup`), invertible for undo/redo and convergent across peers.

**Reading**:
A narrow, stateless plain-data facade over `(doc.store, doc.marks)` that gives keypress-reachable layers bounded `O(1)` / `O(block)` queries while structurally omitting whole-record doors (`store.runs()`, `store.chunks()`, `marks.ops()`).

**Projection**:
A pure function `(doc, schema) -> ProjTree` that builds the block hierarchy and applies deterministic read-time **Corrections** (wrapping strays in id-less shadow containers, breaking cycles, preserving unknown block types) without mutating the **Doc**.

**Schema**:
Frozen plain data declaring block, mark, inline-object, and island definitions, containment rules, and attribute types; core holds mechanism only and names no built-in types.

**Vocabulary**:
The host-supplied set of `textBlock`, `views`, and headless `definitions` from which an editor's **Schema** is derived.

**Extension**:
A plain-data composable bundle extending **Vocabulary** with `keys`, `paste`, `decorations` (`DecorationSource`), and an optional `setup(editor)` lifecycle hook (whose returned teardown runs on `editor.destroy()`). Later extensions in `extensions` override earlier ones for views, `textBlock`, key priority, and paste priority.

**Kit**:
The standard vocabulary package (`@zettel/kit`), built strictly against `@zettel/editor`'s public interface like any outside host package.

**Presence**:
Ephemeral peer awareness (`@zettel/sync`) broadcasting durable **Anchor** selections and peer metadata without touching the durable transaction log, painting remote selection ranges via `BlockDecoration`s (`O(decorated + depth)`) and positioning remote carets via `editor.rectAt`.

**EditingSession**:
The DOM-free headless editing engine in `@zettel/editor-core` owning `TxnLoop`, `Schema`, pending marks, `EditorState` construction, headless selection, and **Anchor**-backed undo/redo selection snapshots keyed by `History` `unitId`. Drives both headless `Editor` calls and mounted DOM views.

**InputDriver**:
The swappable input **Seam** in `@zettel/view-dom` translating platform editing gestures (keystrokes, beforeinput intents, paste, IME composition) into `DriverHost` operations (`contentEditableDriver` in production, `syntheticDriver` as the programmatic contract adapter, with `EditContext` as a future adapter).

## Relationships

- A **Doc** owns exactly one **RunStore** (`store`) and one **MarkStore** (`marks`).
- A **RunStore** holds zero or more **Runs**; an **Island** run holds zero or more **Slots**, each of which is itself a **Doc**.
- A **Transaction** advances a **Doc** through `applyOp`, updating **RunStore** and **MarkStore** together (with pure text splices reusing **MarkStore** by reference in `O(1)`).
- A **Reading** wraps a **Doc** without retaining caches or hint chains.
- A **Projection** reads a **Doc** against a **Schema** using **MarkSlice** windows.
- An **EditingSession** advances a **Doc** headlessly through `TxnLoop` and tracks undo selection with durable **Anchors**; a DOM mount attaches a view and an **InputDriver** to an **EditingSession**.

## Example dialogue

> **Dev:** "Does `Reading` still need `HintLink` chains from `TxnLoop` to stay fast on keystrokes?"
> **Architect:** "No — `Doc` now carries a persistent **MarkStore** advanced directly inside `applyOp`, so `Reading` is a stateless wrapper over `doc.store` and `doc.marks`."
>
> **Dev:** "What happens to range marks in **MarkStore** when the user types plain text?"
> **Architect:** "Nothing — the range interval tree orders anchors in full-space document order via `RunStore.fullOffsetOf`, which is splice-invariant, so `doc.marks` is reused by reference in `O(1)`."

## Flagged ambiguities

- **"mark log" vs `MarkStore`**: Previously `doc.markOps` was a flat array copied on every mark write while four subsystems built separate caches on top. Resolved: `doc.marks` (**MarkStore**) is the single authoritative persistent backend; full op enumeration is only through the fenced `doc.marks.ops()` door.
- **"type" on a block**: A **Marker**'s birth `structuralType` (`markerType`) permanently diverges from its mark-resolved `effectiveType` after `turnInto`. Always name which one you mean.
