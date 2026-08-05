# M3 Scout prototype — ARCHIVED ACCEPTANCE MATERIAL (does NOT run against this codebase)

> **Recovered to `main` 2026-08-04 from branch `worktree-agent-abf7d5c6d8c3fe019`, which was then
> deleted. This is not a runnable test and never will be as written.**
>
> **It drives a mechanism `main` does not implement.** The battery exercises a DOM-text → splice
> *inverter* (`reconcileBlock`): the browser mutates a text node, and the driver diffs the DOM
> against the model to recover the edit. The shipped editor does the opposite — it `preventDefault`s
> `beforeinput` and replays the declared intent as a model transaction (`input.ts`'s
> `intentOf(inputType, data, lo, hi, blockType)`), with a MutationObserver as the escape detector.
> There are zero `textContent` reads in non-test `packages/view-dom` source. `reconcile.ts` runs
> model → DOM, the other direction entirely.
>
> **So what is it for?** It is the **requirements document and acceptance material for the
> Android/Gboard composition slice** (task board row 35). Its ~20 assertions are the bar that slice
> must clear, and §2b is a *negative control demonstrating a bug in the intent-trusting approach —
> which is the approach we shipped*. That is precisely why it is archived rather than discarded.
>
> Findings this produced, which DID land: [`docs/m3-scout-findings.md`](../../docs/m3-scout-findings.md).
> Why its exit criterion in [`docs/m3-scope.md`](../../docs/m3-scope.md) is struck: see there.

# M3 Scout prototype (THROWAWAY)

Feasibility spike for the DOM-mutation → `splice` inversion. Not product code.
Findings: `../../docs/m3-scout-findings.md`.

## Run

```sh
pnpm install
# workspace packages aren't linked at the worktree root by default:
mkdir -p node_modules/@zettel
ln -sf ../../packages/model      node_modules/@zettel/model
ln -sf ../../packages/projection node_modules/@zettel/projection
node_modules/.bin/tsx prototypes/m3-scout/run.ts   # -> 20 passed, 0 failed
```

## Files

- `dom.ts` — ID-keyed surface + `layoutOf(doc)` (block-id → live-offset mapping).
- `inversion.ts` — `invertIntent` (trusted beforeinput) + `reconcileBlock` (IME-safe DOM diff).
- `run.ts` — assertion battery incl. the Android Gboard composition acid test.

Consumes `@zettel/model` + `@zettel/projection` read-only.
