# Android/Gboard composition — the DOM-text → splice inverter

- **Status:** Design agreed 2026-08-11. Implements task board **row 35**.
- **Slice branch:** `gboard-composition`.
- **Basis:** [`docs/m3-scout-findings.md`](../../m3-scout-findings.md) (verdict *YES — with reconciliation*),
  the archived acceptance battery at [`prototypes/m3-scout/`](../../../prototypes/m3-scout/README.md),
  and [`docs/m3-scope.md`](../../m3-scope.md) § Exit criteria (struck 2026-08-04).

## 0. What the gap actually is — a correction to row 35

Row 35's headline claim is that `packages/view-dom/src/input.ts` **never checks `cancelable`**. That is
literally true and materially misleading. `input.ts` is a pure `inputType → Intent` table with no event
in it; the **call site** has checked `cancelable` since `e350e1a` (2026-07-20), roughly four months
before the row was written:

```
mount.ts:2807   if (isComposition(e.inputType) || !e.cancelable) { bailed++; return; }
```

So the gap is not an unchecked signal. **The gap is that nothing repairs the model after the bail.**
During composition the browser mutates the DOM freely and the `MutationObserver` merely *counts* the
divergence (`escapes += muts.length`, `mount.ts:470`). There is no read-back.

The corruptible line is `onCompositionEnd` (`mount.ts:3268`), which commits the composition by
trusting `e.data` and assuming the composition was a **pure insertion at the caret**:

```js
const composed = (e as CompositionEvent).data ?? "";
const lo = r.lo - composed.length;      // <- assumes nothing was replaced
commitInsertAt({ lo, hi: lo }, composed);
```

That holds for desktop IME. It breaks on Gboard whenever the composition **spans text the model
already holds** — recomposing an existing word, an autocorrect whole-word swap, a mid-composition
backspace. `e.data` is the whole word; the model still holds the old part; we insert alongside it.
That is the scout battery's §2b negative control, and it is live on `main`.

**This slice's move:** diff the *net effect* at `compositionend`. Replacement, autocorrect and
mid-composition backspace all collapse into "whatever the block's text became", so one read-back point
kills the entire §2b class. Per-mutation tracking during the composing window is explicitly rejected:
it buys keystroke fidelity nobody asked for, at the price of re-entrancy against the composition gate
and of every intermediate becoming model history, which pollutes both attribution and the
one-txn-one-undo-unit contract. The scout's 7-step splice trace was diagnosis, not requirement.

## 1. `@zettel/text-diff` — the extraction

A new, deliberately tiny package holding `textDiffHunks` and `TextHunk` and **nothing else**, moved
verbatim from `tools/collab-proto/src/client-core.ts:465`.

The algorithm is **not** a prefix/suffix trim to a single splice, as row 35's ancestry suggested. It
trims the common edges and then runs a character-level **LCS on the middle, emitting multiple hunks** —
pinned today by `tools/zettel-cli/test/revise.test.ts:171` ("separate hunks so unchanged middle spans
keep authorship"). That is the stronger kinship and the reason to unify rather than merely cite:
`helo → hello` must leave the untouched characters' ink alone, which is the same attribution-fidelity
argument in both consumers. Unification therefore inherits a live gate on day one.

**Why its own package, not `@zettel/model`.** The model's export surface is a governed vocabulary —
the Reading API's receipted methods, the whole-record fence policing which of model's doors may be
called from where. A pure string algorithm in that namespace is mechanically harmless and
conceptually a leak in the boundary this repo defends hardest: the model is about positions and
tombstones, not string algorithms. Direct precedent: M2.5 Task 1 moved the markdown parser out of
`tools/md-import` into `@zettel/markdown` for exactly this reason, twenty tests in and twenty out.
Three consumers across three layers is what a package boundary is for.

**Banner requirement.** The package's own banner names the temptation it must refuse: *not a home for
string utilities in general*. Tiny packages become junk drawers precisely when nobody wrote down what
does not belong in them.

**Consumers repointed, all in the move commit:**

| Consumer | Today | After |
|---|---|---|
| `tools/collab-proto/src/client-core.ts` | defines it | imports `@zettel/text-diff` |
| `tools/zettel-cli/src/structured-writes.ts:7` | relative cross-package import `../../collab-proto/src/client-core.ts` | imports `@zettel/text-diff` |
| `packages/view-dom` | — | imports `@zettel/text-diff` (the reason for the move) |

The middle row is a **hygiene debt nobody had filed**: `packages/` never imports from `tools/` anywhere
in this repo, and `structured-writes.ts` reaching sideways into another tool's `src/` by relative path
is the same boundary violation pointed the other way. The extraction retires it as a side effect.
**The move commit message names that retirement so it is counted rather than silently absorbed.**

**Move commit discipline** (same shape as the markdown precedent):

1. The commit is **only** the move — no behavior change, test counts identical on both sides.
2. `revise`'s hunk-authorship tests run against the repointed import **before anything else is built**.
   They are the regression gate for the relocation regardless of destination: they are the tests that
   prove the algorithm's behavior survived it.
3. Wiring lands in the **same commit** — three `package.json` dependencies plus the **root `tsconfig`
   reference**. `tsc -b` skips any package the root tsconfig does not reference, and has shipped a
   genuinely red package as green in this repo before; a half-connected package must not exist even
   for one commit.

## 2. `packages/view-dom/src/invert.ts` — the inverter

Pure, DOM-free, event-free — the discipline `composition.ts` already holds, so it is testable without a
jsdom fixture.

```
invertBlockText(doc, contentStart, modelText, domText, hint?) → Op[] | null
```

It calls `textDiffHunks(modelText, domText)`, maps each hunk into model live offsets as
`contentStart + hunk.oldStart`, and emits one `spliceAt` per hunk. **Multi-hunk is the point, not an
accident** — it is what keeps an unchanged middle's authorship intact across an autocorrect swap.

**Reading DOM text.** Through `OffsetMapEntry.inlines` (`packages/view-dom/src/render.ts:8`), never
`el.textContent`. The latter sweeps in nested block children, so a composition in an `<li>` that has a
nested `<ul>` under it would diff against text that is not the block's.

**The `hint?: { rangeStart, rangeEnd }` seam — instrument-7 treatment from birth.** This is an optional
field designed for a consumer that does not exist yet, which is exactly how `kind` got dropped. So:

- **Absence has stated semantics, not implied ones: absent means diff the whole block text.**
- A gate proves that a **present** hint narrows the diff.
- The banner states plainly that **no producer exists today**. The hint path's first real exercise is
  Driver-2's (EditContext `textupdate`), not this slice's. Nothing pretends it is exercised in anger.

Designing this seam now is what makes Driver-2 a swap rather than a rewrite — the right relationship
between a slice and its successor, and why `m3-scope.md` keeps Driver-2 out on its own authority.

## 3. `onCompositionEnd` — what changes

The blind `lo = caret − composed.length` insert is deleted. `e.data` **stops being an input to the
edit entirely**; it is the payload the scout's doctrine says not to trust. Replacement:

1. Locate the composing block: caret's DOM node → block element → `OffsetMap` entry → `markerId`.
2. Read its DOM text and its model text.
3. `invertBlockText` → hunks → apply as **one transaction**.

**Caret.** Once the model text equals the DOM text, the DOM caret's offset within the block *is* a
model offset, so `caretAfter = contentStart + domCaretOffsetInBlock`, read before the commit — no hunk
arithmetic needed.

**The caret offset is computed against the same `inlines` mapping, by the same reader the diff text
uses, so the two reads cannot disagree about what "offset in this block" means.** This is not a
stylistic preference. A second, naive DOM walk carries the identical hazard §2 rejects `textContent`
for: a caret inside an `<li>` whose nested `<ul>` sits earlier in `textContent` order gets a wrong
offset, and then **the text lands correctly while the caret teleports** — the half-safe outcome, harder
to diagnose than either wholly-right or wholly-wrong.

**Pin 2, asserted at the record, all three:** one txn, one undo unit, correct authorship. The
composition contract (learn immediately, render at boundary) was built for exactly this arrival shape;
the gate proves the new path honors it.

## 4. Three counters and an oracle

A counter's meaning is relative to the question it answers, so distinct questions get distinct
instruments — never one counter serving two. Three questions here, therefore three counters, plus an
oracle that measures the thing the counters only proxy.

**`escapes()` — purified.** DOM mutations that slipped a `preventDefault` we intended to hold,
*outside* composition. Unchanged meaning for every existing caller.

**A composition-window counter.** Mutations observed inside a composing window. Expected nonzero on
Android — the window is deliberately un-intercepted — so it is **informational and never a failure
gate**.

The split is what makes the ordering fix necessary, and the ordering fix is what makes the split
correct. At `compositionend`, `observer.takeRecords()` runs **synchronously first, before the commit**,
and its length lands in the composition-window counter. Without that, the commit's own reconcile —
`reconcileHost()` calls `observer.takeRecords()` unconditionally at `mount.ts:1282`, draining and
discarding *everything* queued, not only its own records — eats the window's mutations silently. **So
the split repairs the under-fire half without any surgery on the drain**, which is why drain surgery
was rejected: that seam is what every existing counter test is written against.

**`crossBlockDeclines()`.** When the composition dirtied more than one block, the inverter declines
(§6) — and the decline is **counted, not logged**. A named counter is what lets the device runsheet say
"read these three numbers" and makes a nonzero reading a discovered fact with a name, rather than a log
line someone greps for later. It is also the admission evidence for whenever cross-block composition
earns its own slice.

**The divergence oracle.** After the commit reconciles: block DOM text vs block model text. Zero means
the inverter recovered the edit. Nonzero **names the block id and both strings**. This is a direct
correctness oracle rather than a proxy, and it doubles as the archived battery's acceptance assertion.

### The dispositioning condition

Every existing test asserting an `escapes` value gets **individually dispositioned** — moved to the
composition-window counter, or re-justified against the newly-purified meaning. Never blanket-updated
until green: an assertion whose expected number changes without a stated reason is how a purified
counter acquires a polluted test suite.

The scope is narrow, but by an intersection rather than by either count alone. There are **103
`escapes()` references across 24 files** (excluding `tools/newsprint/web/dist/` build artifacts). **Four
files drive a composition** — `composition.test.ts`, `mount.composition.test.ts`, `m1-ime.e2e.ts`, and
`tools/newsprint/e2e/conversation.e2e.ts`. The new counter only diverts mutations inside a composing
window, so the set that can change meaning is the **intersection**: files that both compose *and* read
`escapes`. **Of those four, only `packages/view-dom/e2e/m1-ime.e2e.ts` references `escapes` at all**
(the other three: zero references). So:

- **One file** gets a genuine re-disposition.
- **Every other `escapes` expectation must be verified unchanged, not updated.** They form a mass gate
  on the split's containment: **if any of them moves, that is a signal the split leaked, not a number
  to edit.**

**No per-assertion count is stated here, deliberately.** A one-line grep for `escapes()` co-occurring
with `expect` reports 48 — and is blind to a read on one line followed by an assertion on the next,
which is exactly the shape `m1-ime.e2e.ts:54-55` uses, i.e. the one file that matters. An instrument
that cannot see the case in question is the failure class this slice exists to fix; the count is
therefore an **output of the dispositioning pass**, established per file by reading, not an input
asserted upfront.

Task 0 closes the circle: its measurement of `m1-ime.e2e.ts:55` *is* that one file's re-disposition
input. The reading gets measured and the disposition falls out of the same run.

## 5. Verification

**Task 0, before anything is built — a reading gets measured.** `m1-ime.e2e.ts:55` asserts
`expect(escapes).toBe(0)` across a composition. By reading, that is a **same-task artifact**, not
evidence that nothing escaped: the test drives the whole composition inside one `page.evaluate`, so no
microtask checkpoint runs mid-sequence, and the `compositionend` drain wipes the `textContent` mutation
made at line 42. Confirm or refute this by measurement before any design decision rests on it.

**The archived battery, ported as real tests.** ~20 assertions from `prototypes/m3-scout/run.ts`, with
**§2b kept as a live negative control**: the naive intent-trusting path still corrupting, side by side
with the inverter that does not. Keeping the defect reproducible beside its fix is the strongest form
of keeping a defect's memory.

**A scripted-composition e2e** as a CI-runnable regression harness for the inverter — carrying a banner
in its own file stating plainly that **a synthetic composition's green proves the inverter did not
break, not that Gboard behaves. It cannot discharge the activation criterion.** The failure mode this
whole arrangement exists to avoid is a criterion quietly discharged by an instrument that cannot see
it — the vacuous-gate class wearing a phone emulator.

## 6. Out of scope — degradation, not silence

- **Cross-block composition.** The inverter handles within-block only. If the composition dirtied more
  than one block it **declines and increments `crossBlockDeclines`** rather than diffing the wrong
  region. (Scout risk 2; the mitigation — reconcile the observer's dirty *set*, then one
  whole-affected-region diff — is recorded there for whenever the counter earns the slice.)
- **Duplicate-character attribution ambiguity.** `"aa" → "a"` leaves *which* position died a guess.
  **Text is always correct**; only tombstone/anchor attribution is leftmost-by-default, which matters
  solely for collab anchor convergence and remote-cursor stability. The `hint` seam (§2) is where this
  gets fixed, by Driver-2.
- **Driver-2 / EditContext backend**, on `m3-scope.md`'s own authority. The seam this slice designs is
  what makes it cheap later.

## 7. Close: the activation criterion and the runsheet

The slice's floor is fully shipped and gated: inverter, three counters, divergence oracle, ported
battery, scripted e2e. The **activation criterion for the escape-repair task is recorded as
unevaluated**, with its admission trigger named: **the first real Gboard pass yielding a nonzero
*purified* escapes reading.** If such a reading lands before the slice closes, the escape-repair
activates in-slice — the inverter is warm, the MutationObserver report is the wiring, and re-entrancy
outside composition is the simple case. If after, it fires as the trigger's first firing.

The divergence oracle alone cannot evaluate that criterion, and this is why the counter split is not
optional: the oracle runs after the `compositionend` reconcile, while **the non-composition
non-cancelable bail never reconciles** — so the one path the activation was gated on is precisely the
path the oracle never visits.

**A real-device pass is not this task's to declare held** (row 26's law: a task may rehearse a scene the
owner holds and hand over a runsheet, never declare it held). The slice therefore closes by handing
over a **device-pass runsheet** requiring no diagnosis at the phone:

- the demo page URL served from this machine, and the `chrome://inspect` steps;
- the exact compositions to type — a plain word, an autocorrect whole-word swap, a mid-word backspace
  (the battery's greatest hits);
- the **three counters and the oracle** to read off `window.__zettel`, **with what each reading means
  written next to it**.

Ten minutes of owner time, fully rehearsed. The criterion is evaluated the day Julian holds the scene.
Either way nothing is guessed and nothing waits on anyone remembering.
