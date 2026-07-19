# M3 Scout — Findings: DOM-mutation → splice inversion

*Throwaway feasibility spike. Timeboxed. Output = this findings doc, not merged product code. Prototype lives in `prototypes/m3-scout/` (throwaway).*

## The one question

> Given a DOM mutation on an ID-keyed contenteditable surface, can you reliably recover the intended `splice` op against the model without corrupting it — specifically through an Android Gboard composition sequence?

## Verdict

**YES — with reconciliation.** The inversion is tractable, and the mechanism that makes it tractable is already baked into the model: **tombstone-based exact-id anchoring** (`ops.ts` retains deleted positions; `anchor.ts`/`doc.ts` note that any id ever in the doc is still resolvable). Because deleted positions never truly disappear, an insert's `after` id is always found, and re-anchoring after an IME mutation is an exact-id match, not a fuzzy survivor-count.

The load-bearing move is **not** trusting `beforeinput`/composition event payloads during IME. It is: **ID-keyed render → let the DOM mutate → diff the affected block's new text against the model → emit the minimal splice.** The block-id survives every IME mutation, so we always know *which* model region to diff.

The Android Gboard acid test **passes**. A naive intent-trusting handler on the same sequence **corrupts** the model — reproduced side-by-side.

## What was built (`prototypes/m3-scout/`)

- `dom.ts` — ID-keyed surface. `layoutOf(doc)` walks the model's live runs, mirroring `project()`'s block segmentation, and emits per-block `{blockId, markerOffset, textStart, text}`. Each block carries its model marker id (the `data-block-id`); `$implicit:0` names the leading block before the first marker. This is the "each atom carries its position/marker id" requirement, expressed as the mapping the inversion actually consumes.
- `inversion.ts` — the two recovery mechanisms:
  - **`invertIntent`** (path A, trusted `beforeinput`): maps DOM selection → model live offset via the block-id anchor → `spliceAt`. Used *outside* composition.
  - **`reconcileBlock`** (path B, IME-safe): longest-common-prefix/suffix diff of the block's new DOM text vs. the model's block text → minimal `spliceAt(deleteCount, insert)`. Used *during/after* composition.
- `run.ts` — 20 assertions: clean-intent battery, the Gboard acid test (reconcile PASS vs naive FAIL), autocorrect whole-word swap, mid-text composition insert, and one genuinely-ambiguous case.

Run: `node_modules/.bin/tsx prototypes/m3-scout/run.ts` → `20 passed, 0 failed`.
(One-time setup this spike did: `pnpm install`, then symlink the workspace packages to the worktree root — `node_modules/@zettel/{model,projection}` — so bare specifiers resolve. Consumes `@zettel/model` + `@zettel/projection` read-only; product code untouched.)

## Which cases invert how

| beforeinput / IME case | Path | Result |
|---|---|---|
| `insertText` (no composition) | A intent | clean — selection→offset→splice |
| `deleteContentBackward/Forward` mid-text | A intent | clean |
| `deleteContentBackward` at block start | A intent | clean — deletes the marker (block merge) |
| `insertParagraph` | A intent | clean — inserts a marker (block split) |
| `insertCompositionText` updates (Gboard word) | **B reconcile** | clean — diff each mutation |
| Mid-word backspace during composition | **B reconcile** | **clean** — the classic corruptor, handled |
| Autocorrect whole-word replacement (one mutation) | **B reconcile** | clean — one splice |
| Composition insert *between* existing words (no caret hint) | **B reconcile** | clean — prefix/suffix diff locates it |
| Delete of a duplicated char (`"aa"`→`"a"`) | B reconcile | text correct; *which* position died is a guess (see risks) |

Rule of thumb: **outside composition, trust the intent; inside composition, trust the DOM and re-derive.** This is exactly the Slate #4988 lesson.

## The Android Gboard acid test

**Scenario:** caret after `"Say "`, user composes `"hello"`, mid-word **backspaces** to `"hell"` (the documented corruptor), recomposes to `"help"`, commits. Intended final: `"Say help"`.

**Exact surface (DOM) mutation sequence fed to `reconcileBlock`:**

```
"Say h" → "Say he" → "Say hel" → "Say hell" → "Say hello"
        → "Say hell"   (mid-composition BACKSPACE, deletes 'o')
        → "Say help"   (recompose 'l'→'p')  → compositionend commits
```

**Reconcile path (per-mutation splices derived by diff):**

```
DOM="Say h"     -> -0@4 +"h"    model="Say h"
DOM="Say he"    -> -0@5 +"e"    model="Say he"
DOM="Say hel"   -> -0@6 +"l"    model="Say hel"
DOM="Say hell"  -> -0@7 +"l"    model="Say hell"
DOM="Say hello" -> -0@8 +"o"    model="Say hello"
DOM="Say hell"  -> -1@8 +""     model="Say hell"    <- backspace inverted cleanly
DOM="Say help"  -> -1@7 +"p"    model="Say help"    <- recompose inverted cleanly
```

**Before:** `materialize(doc) == "Say "`
**After:** `materialize(doc) == "Say help"` ✅ (matches intended; surface==model asserted at every step; 2 tombstone runs retained, projection clean: `$implicit:0:"Say help"`).

**Naive handler, same sequence** (treats each `insertCompositionText` `data` as a delta to append at the caret — a common first-cut Android bug): `materialize → "Say hhehelhellhellohellhelp"`. **Corrupted.** This is the concrete failure the reconcile path avoids.

## ID-keyed rendering gives enough anchoring?

**Yes.** Keying blocks by marker id is sufficient to recover positions after IME mutation, for two reasons:

1. The block-id is on the *element*, which IME mutations to the text node never touch — so after any composition rewrite we still know which model block to diff.
2. Inside a block, the model's tombstone discipline means the block's live text maps to a contiguous, exactly-resolvable live-offset range (`textStart + charOffset`). We did **not** need per-character `data-*` ids — block-level keying + a prefix/suffix diff was enough for every prose case. Per-atom ids remain the right choice for islands/inline-objects (atoms already carry their own id), and would tighten duplicate-char attribution if collab needs it.

## Recommendation for M3 scope

**Solid bet (commit to this):**
- **Two-track Driver-1**: (A) intent-mapping for ordinary `beforeinput` outside composition; (B) DOM-diff reconciliation for everything from `compositionstart` to `compositionend`. Reconcile per-block, scoped by a MutationObserver + the composition target range. Do not build the intent from composition event payloads.
- **Block-id keyed render** as the anchoring substrate. The tombstone model does the heavy lifting for exact re-anchoring — no new model machinery required.
- The whole inversion for prose is ~40 lines (`reconcileBlock` + `layoutOf`). The risk here is *lower* than the M3 "scar-tissue" framing assumed, because the model's tombstones already solve the position-recovery half.

**Residual risk + mitigations:**
1. **Duplicate-character / homogeneous-run ambiguity.** `"aa"→"a"` (or deleting inside a run of identical chars) leaves *which* position was removed a guess. Text is always correct; only tombstone/anchor attribution is ambiguous — matters solely for collab anchor convergence and remote-cursor stability, not solo correctness. *Mitigation:* when a caret/composition-range hint IS available, prefer it over the leftmost-diff default to place the delete; steal EditContext's `updateSelection`/`textupdate` range (Driver-2) which gives an authoritative range and dissolves this entirely.
2. **Cross-block IME mutations** (composition that spans a block boundary, or a merge/split mid-composition). The single-block diff here handles within-block only. *Mitigation:* reconcile the *set* of blocks the MutationObserver reports dirty, then run a whole-affected-region diff (still exact-id anchored). Trix's Level-2 mutation-summary controller is the reference for grouping DOM mutations into one logical change.
3. **Selection/anchor mapping after reconcile.** This spike asserted *text/model* correctness, not caret restoration. Mapping browser selection → anchors and back after a reconcile is real work (though `anchorAt`/`resolveAnchor` already exist and are tombstone-exact). *Mitigation:* keep the selection as anchors across the reconcile and re-project; the model side is ready.

**What to steal, concretely:**
- **Slate PR #4988 lineage** — the core doctrine (don't trust Android composition events; reconcile from DOM after mutation). This spike is a direct confirmation of that approach against the zettel model.
- **Trix Level-2 mutation controller** — MutationObserver → mutation summary → one logical edit; the grouping layer this prototype stubbed as "one block, one new text".
- **EditContext (Driver-2)** — `textupdate`/`textformatupdate` deliver an authoritative updated-range + text, which would let path B skip the diff and kill the duplicate-char ambiguity. Design path B's function signature to accept an optional `(rangeStart, rangeEnd)` now so Driver-2 is a swap, not a rewrite (per HANDOVER §3.12).

## Honest bottom line

The scary part of M3 was "can we recover intent from Android IME chaos without corrupting the model." Answer: **yes**, and cheaply, because (a) reconcile-from-DOM sidesteps the unreliable events entirely and (b) the model's tombstones make position recovery exact rather than heuristic. The genuine remaining M3 work is *selection/anchor round-tripping* and *cross-block mutation grouping* — engineering, not open research. Recommend committing to M3 with the two-track driver above.

## Key files referenced

- Model (read-only): `packages/model/src/ops.ts` (tombstone splice + `spliceAt`), `packages/model/src/doc.ts` (`positionIdAt`/`offsetOf`/`materialize`), `packages/model/src/anchor.ts` (exact re-anchoring), `packages/model/src/transaction.ts` (`apply`/`tx`).
- Projection (read-only): `packages/projection/src/project.ts` (block segmentation this prototype mirrors).
- Prototype (throwaway): `prototypes/m3-scout/{dom.ts,inversion.ts,run.ts}`.
