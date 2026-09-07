# Z1 receipts — the reading page, post-merge

Merged as `ff3f851c`; the branch tip that built these is `0d9f5f37` (which adds the page-prefix
routing fix found by opening a real record). Every number below was read from a running server or
a built tarball, not from a test's own claim about itself.

## Running-shell screenshots

Not committed (they are large PNGs, excluded from git); on this machine at:

```
.worktrees/zoom-page/.receipts/1-zoom-at-rest.png    Level 0 at rest
.worktrees/zoom-page/.receipts/2-zoom-float.png      the selection float open
.worktrees/zoom-page/.receipts/3-classic-shell.png   the classic shell, same record, unchanged
```

Taken at 1280×760, deviceScaleFactor 2, against `zettel serve` on a seeded record with two
conversations, one of which mentions the viewer.

## The numbers, measured on the running page, against the boards

| | board | measured |
|---|---|---|
| bar padding / rule | 1JE-0 | `14px 24px`, `1px` ink 12% |
| crumb gap / right gap | 1JE-0 | `12px` / `10px` |
| "Library" / title | 1JE-0 | Inter 13/16 `--ink-muted` / `--ink` |
| state dot | 1JE-0 | 8×8, `#9E4A0F` (`--obligation`), `aria-label` "1 waiting on you", `textContent` empty |
| your disc | 1JL-0/1JN-0 | 22×22, `--paper-soft`, `1px` hairline, Inter 10/12 600, `--ink` |
| mark at rest | 1JP-0 | `1px dotted`, ink 40% |
| mark owed | shipped rule | `1px dotted`, `#9E4A0F` at 70% — `markOwed: [false, true]` |
| foot | 1JP-0 | `1px` ink 12%, `padding-top 16px`, Inter 11/14 `--ink-muted` |
| float | 1KJ-0 | `--paper-raised`, hairline, radius 3, shadow ink 8%, `6px 10px`, gap 14; B Inter 700 / I Literata italic / link underlined / Ask `#7A4A1F` |
| editor width | dress law 3 | `660px` = `--measure-doc` |

**Every inert boot host measured 0×0** — all 22 of them, so the `bootShell` coupling paints
nothing. `margin`, `minimap`, `masthead`, `pane` are absent from the DOM entirely.

## On a real record

`docs/margin.zettel`, 308 txns, 57 blocks: **booted in 1.9s**, no page errors. 6 marks, 1 owed,
state dot "2 waiting on you", foot "8 conversations whose passage is gone ›".

## The fence, measured in the built bundles

Zero occurrences in the zoom bundle, all present in the classic one:
`openMarginThreads`, `positionMarginAnchors`, `mountMinimap`, `mountChanges`,
`attachFloatingToolbar`, `mountMargin`, `paintSuggestionDoors`, `createChangesLedger`,
`mountShelf`. **559 KB against 782 KB.** (`mountShelf` tree-shakes out entirely — the plan
predicted it would not.)

## The packed-artifact scene

`node --import tsx --test tools/zettel-cli/test/pack-install.test.ts` → **1 pass, 0 fail.** It
packs a real tarball, installs it into a bare directory, serves it, and fetches every relative
reference parsed out of each shipped page.

```
pages shipped (the gate asserts exactly 4):
  .shell/index.html
  .shell/staff.html
  .shell/zoom/index.html
  index.html
zoom assets in the tarball:
  zoom/index.html          6578 bytes
  zoom/dist/bundle.js    559814 bytes
  zoom.css                 6938 bytes
```

Proven red first: pointing the zoom entry's `outfile` at a different filename fails it with
`".shell/zoom/index.html asks for './dist/bundle.js'; the tarball ships no matching asset"` —
so the gate checks the new page by the same mechanism as the other three, not by a count.

## Suites

| | |
|---|---|
| full vitest | 3467 pass, **1 fail** — `block-menu.test.ts:280`, main's, pinned, unmoved |
| `.shell` | 160 pass, same 1 |
| butler | 232 pass |
| zoom e2e | 4 pass |
| pack-install | 1 pass |
| typecheck `.shell/zoom/**` | 8 files, 0 errors — **out of band** (see below) |

## Two things the receipts should not hide

**`.shell/**` is typechecked by nothing.** TypeScript's `**` skips dot-directories, so all 33
files under `web/.shell/` compile nowhere. Z1 found this; it did not make it and did not close it.
Closing it wholesale is 39 pre-existing errors; scoping to `zoom` alone still surfaces 6, all
transitive through `links.ts`/`shelf.ts`, which Z1's fence barred it from touching. So the zoom
code is verified but **ungated** — nothing in CI will catch the next type error there.

**One board leftover.** 1JP-0's owed *dot* was corrected to `#9E4A0F`, but its owed **mark
underline** is still `#7A4A1FB3` (`--identity` 70%). Nothing depends on it — the shipped
`document.css` rule is already `--obligation` 70% and `zoom.css` writes no mark colour, which the
running page confirms — but the board and the spec still disagree on that one value.
