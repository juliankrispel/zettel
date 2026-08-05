# M3 scope — the editable surface (committed, eyes open)

- **Status:** Committed scope. Supersedes the "scar-tissue" framing in HANDOVER §3.11–3.12 with the
  scout's evidence. Does NOT schedule M3 — M2 (incremental projection) and the undo slice come
  first; this doc fixes M3's boundaries so they are decided, not floating in scout notes.
- **Date:** 2026-07-19
- **Basis:** [docs/m3-scout-findings.md](m3-scout-findings.md) (throwaway spike, verdict **YES — with
  reconciliation**, Gboard acid test PASS, naive intent-trusting handler FAIL side-by-side). The
  spike proved the one novel kill-risk — DOM-mutation→splice inversion surviving an Android
  composition session without model corruption — is tractable, and that the model's tombstone-based
  exact-id anchoring already does the position-recovery half.

## The bet (in scope — commit to this)

1. **Block-id-keyed render** as the anchoring substrate. Each block projects to a DOM node keyed by
   its marker `PositionId`. This is what lets reconciliation map a mutated DOM subtree back to an
   exact model region. No new model machinery — tombstones (ADR 006) make every id ever present
   re-resolvable, so an insert's `after` id and a re-anchor after an IME mutation are exact-id
   matches, not fuzzy survivor-count guesses.

2. **Two-track input driver (Driver-1):**
   - **Track A — intent mapping** for ordinary `beforeinput` *outside* composition: map the
     `inputType` + target range straight to a `splice`/`mark` op.
   - **Track B — DOM-diff reconciliation** for everything from `compositionstart` to
     `compositionend`. A MutationObserver scoped to the composition target collects the dirty
     block(s); reconcile each by diffing projected text vs model text and inverting to a splice,
     exact-id anchored. **Never build intent from composition event payloads** — Android/Gboard lie
     there; that is the failure the acid test reproduces.
   - `reconcileBlock` + `layoutOf` are ~40 lines for prose (per the spike).

3. **Driver-2 seam, designed-in but not built.** Track B's function signature accepts an **optional
   `(rangeStart, rangeEnd)`** now, so EditContext's `textupdate` (authoritative updated range + text)
   is a later *swap*, not a rewrite (HANDOVER §3.12). Building the EditContext backend is out of M3.

## Explicitly out of scope for M3

- **EditContext / Driver-2 backend** (seam only, above).
- **Device/browser matrix + polish.** The spike was single-target proof; M3 ships the driver and a
  reference DOM projection, not a hardened cross-browser IME matrix. That hardening is its own later
  milestone.
- **Collaborative cursor/remote-presence UI.** The duplicate-char anchor ambiguity (below) only
  affects collab anchor convergence, which no M3 consumer exercises.

## Residual risks (all mitigated, none blocking) — from the scout

1. **Duplicate-character / homogeneous-run ambiguity.** `"aa"→"a"` leaves *which* position was
   removed a guess. **Text is always correct**; only tombstone/anchor attribution is ambiguous —
   matters solely for collab anchor convergence and remote-cursor stability, not solo correctness.
   *Mitigation:* when a caret/composition-range hint is available prefer it over the leftmost-diff
   default; Driver-2's EditContext range dissolves it entirely.
2. **Cross-block IME mutations** (composition spanning a block boundary, or a merge/split
   mid-composition). Single-block diff handles within-block only. *Mitigation:* reconcile the *set*
   of blocks the MutationObserver reports dirty, then a whole-affected-region diff (still exact-id
   anchored). Trix's Level-2 mutation-summary controller is the reference for grouping.
3. **Selection/anchor mapping after reconcile.** The spike asserted text/model correctness, not
   caret restoration. Mapping browser selection ↔ anchors across a reconcile is real work.
   *Mitigation:* carry selection as anchors across the reconcile and re-project; `anchorAt` /
   `resolveAnchor` are already tombstone-exact.

## Exit criteria (falsifiable)

> ### ⚠️ SUPERSEDED AS WRITTEN, 2026-08-04 — these assume an architecture that was never built
>
> Every criterion below is phrased against a **DOM-reconciliation driver**: the browser mutates a
> text node, and the editor diffs the DOM against the model to recover the edit (`reconcileBlock`,
> "survives a reconcile", "reconcile-PASS-vs-naive-FAIL"). **That driver does not exist.**
>
> Established by construction, not by reading: the shipped design is **intent-trusting** — it
> `preventDefault`s `beforeinput` and replays the declared intent as a model transaction
> (`packages/view-dom/src/input.ts`'s `intentOf(inputType, data, lo, hi, blockType)`, a pure
> inputType → Intent table), with a **MutationObserver as the escape detector** for changes that slip
> past `preventDefault`. `composition.ts` is a *buffering gate* that never reads DOM text, and
> `reconcile.ts` runs model → DOM, the opposite direction. There are **zero `textContent` reads** in
> non-test `packages/view-dom` source.
>
> So the criteria are neither *met* nor *cheap to port*. Porting them would mean building the
> inverter first — a slice, not a test file. They are **struck as written**, and what they were
> pointing at is now a named, live gap: **task board row 35 (Android/Gboard composition)**. The
> spike's battery is archived on `main` as that slice's acceptance material —
> [`prototypes/m3-scout/`](../prototypes/m3-scout/README.md), recovered before its branch was deleted.
>
> **The Android gap is OPEN, not closed by this strike.** `input.ts` never checks `cancelable`, which
> is the signal the entire Gboard scenario turns on.

- ~~The Gboard acid-test battery from the spike (`prototypes/m3-scout/run.ts`, 20 assertions) is
  ported to a real test in the UI package and stays green against the shipped driver — including the
  reconcile-PASS-vs-naive-FAIL pair.~~
- ~~A composition session (multi-keystroke IME insert, autocorrect whole-word swap, mid-text
  composition insert) leaves the model bit-identical to the equivalent explicit-splice sequence.~~
- ~~Cross-block dirty-set reconciliation handles at least one merge and one split mid-composition
  without model corruption.~~
- ~~Selection survives a reconcile as anchors (caret lands on the right id after an IME edit).~~

## What to steal (concretely)

- **Slate PR #4988 lineage** — the doctrine: don't trust Android composition events; reconcile from
  DOM after mutation. The spike is a direct confirmation of this against the Zettel model.
- **Trix Level-2 mutation controller** — MutationObserver → mutation summary → one logical edit; the
  grouping layer the spike stubbed as "one block, one new text".
- **EditContext** — `textupdate`/`textformatupdate` for Driver-2 (authoritative range kills risk 1).

## Dependencies

- **M2 first.** M3 re-projects per keystroke; without incremental projection (O(changed chunks),
  block-id-keyed) the render cost dominates and the driver's latency budget is meaningless. M2's
  block-id-keyed chunk identity IS the render substrate this doc assumes.
- **Undo slice** lands between M2 and M3 so the editable surface ships with working undo from day one.
