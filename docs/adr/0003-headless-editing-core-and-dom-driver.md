---
status: accepted
---

# ADR-0003: Extract a DOM-free `EditingSession` into `@zettel/editor-core` and decompose `mount.ts` behind a swappable `InputDriver` seam

`packages/view-dom/src/mount.ts` had grown into a 3,668-LOC monolith fusing DOM-free editing mechanics (`input.ts`, `commands.ts`, `EditorState`, `pendingMarks`, undo selection tracking) with browser `contenteditable` event handling, DOM selection reading/writing, IME composition inversion, and nested island-slot coordination. That coupling blocked headless editing (`createEditor()` threw on 17 of 22 methods before `mount(el)`), stored raw numeric offsets (`Sel`) in parallel `undoStack`/`redoStack` arrays that drift under concurrent remote edits, burned a live `PositionId` on every `markAt()` read (`typedAt`), and left no seam for alternative browser input surfaces such as `EditContext`.

We split the monolith along two deep seams:

1. **Headless editing core (`@zettel/editor-core`, 100% DOM-free):** Allow `@zettel/editor-core` to depend on `@zettel/projection` (which is itself DOM-free, depending only on `@zettel/model`) while keeping the strict zero-DOM-identifier purity gate across all of `@zettel/editor-core/src`. Move `input.ts`, `commands.ts` (parameterized over view type `V`, fixing `typedAt` to probe without consuming allocator IDs), and `blockModelTextOf` into `@zettel/editor-core`, and introduce `EditingSession` (`session.ts`) owning `TxnLoop`, headless selection, pending marks, `EditorState` construction, and **anchor-backed undo selection snapshots** keyed by `History`'s `unitId`. `createEditor()` backs directly onto `EditingSession`, so all editor operations work headlessly before or without `mount(el)`, and calling `mount(el)` twice tears down the previous mount cleanly.
2. **Swappable DOM input seam (`@zettel/view-dom`):** Decompose `mount.ts` into focused modules — `dom-selection.ts` (selection read/write and anchor restore), `composition-inverter.ts` (IME diff-and-invert, stale-map guard, divergence oracle, and `MutationObserver` repair), `slot-coordinator.ts` (nested island-slot binding lifecycle and cross-host caret preservation), and `driver.ts` (`InputDriver` seam). Ship two adapters behind `InputDriver`: `contentEditableDriver` (`drivers/contenteditable.ts`, production browser `beforeinput`/`keydown`/`paste`/`composition*` adapter) and `syntheticDriver` (`driver.ts`, a lightweight programmatic adapter used by contract tests to prove the mount binding carries no `contenteditable` assumptions across the seam).

## Consequences

- `createEditor()` works completely headlessly (for agents, tests, server transforms, and pre-mount initialization) and shares the exact same `EditingSession` when later mounted to a DOM element.
- Undo/redo selection restoration uses durable `Anchor` pairs keyed by `HistoryEntry.unitId` rather than parallel raw-offset stacks, surviving concurrent remote edits and repair units without drift or misalignment.
- `markAt()` no longer allocates live `PositionId`s on read.
- `@zettel/view-dom/src/mount.ts` shrinks from a 3,668-LOC nested closure into a thin orchestrator wiring `EditingSession`, `DomSelection`, `CompositionInverter`, `SlotCoordinator`, and an `InputDriver`.
- Adding a future `EditContext` driver becomes a new `InputDriver` adapter rather than surgery inside `mount.ts`.
