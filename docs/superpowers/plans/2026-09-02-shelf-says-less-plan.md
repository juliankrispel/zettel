# The shelf says less — plan

Spec: `docs/superpowers/specs/2026-09-02-shelf-says-less-design.md`. Newsprint-only delivery
(`tools/newsprint/` plus the CLI version/changelog), branch `cc/shelf-says-less`.

Every task is red-first: amend or write the gate, watch it fail for the right reason, then change
the code. Run with `npx vitest run <files>` from the worktree root — never a `pnpm` verb.

## Task 1 — fixtures predicate and the pane's visible set (`documents.ts`, `documents-pane.tsx`)

- Add `isFixture(doc)`: true when `doc.path.split("/")` contains a segment `fixtures`. Name is
  never consulted.
- In `Pane`: `browsable = state.docs.filter(d => !isFixture(d))`. Every browse view, the band,
  `navigable`, the Unfiled set and the footnote's document count use `browsable`. **Quick Find
  (`filtered`) ranks `state.docs`**, the whole shelf.
- Footnote: `N documents on this server` + (`, M fixtures kept out of the way` when M > 0). The
  "in K folders" clause goes.
- Gates: fixtures excluded from Arrangement/Activity/Folder rows; found by typing; counted in the
  foot; a NAME containing "fixtures" with a clean path is not hidden.

## Task 2 — a row is a name (`Row`, CSS)

- `Row` gains `showAge: boolean` (true only from the Activity render) and `owed: boolean`.
  Drop `stateLine`. Render: `<span class="documents-row-lane">{owed ? "●" : ""}</span>` (fixed
  width), the name, and the age only when `showAge`. Current row: no "reading" span; class
  `is-current` styles bold + accent underline (replace the passage-tint background + inset
  shadow).
- `title` = `doc.path` + (` — ${sentence}` when `stateSentence` is non-null).
- CSS: add `.documents-row-lane`; remove `.documents-row-state` rules; retire the
  `.documents-row-age[data-reading]` rule; `is-current` restyled.
- Gates: Arrangement row text is the name alone; Activity row text is name + age; no
  `.documents-row-state` anywhere; the `title` carries the sentence; the dot set equals the
  band set (amend the "row says why it is where it is" test into this).

## Task 3 — the band is one line (`Pane`, CSS)

- `const [bandOpen, setBandOpen] = useState(false)`. Render when `waiting.length > 0`:
  `<section class="documents-band">` containing a `<button aria-expanded aria-controls>` with
  text `${n} waiting on you` and a chevron, and when open a `<div id=…>` of band rows
  (`rowFor(doc, false, false)` with `trailing = counterpart`). `Row` gains an optional
  `trailing: string` drawn in the age lane when `showAge` is false.
- Keep: sibling of listbox, `listed=false`, no id, no pointing, `aria-busy` while re-reading.
- Gates: collapsed by default with the count; a click expands to N rows with counterparts;
  existing band gates (`band-does-not-point`, F1 gates) amended to click the disclosure first.

## Task 4 — notes gone, groups flush, Unfiled folds (`ArrangedView`, CSS)

- Remove the `<p class="documents-arranged-note">` render and its CSS.
- Remove the two `[data-level]` padding rules; the attribute and heading tags stay.
- Unfiled: `useState(false)` inside `ArrangedView`; heading becomes a `<button aria-expanded>`
  reading `${unfiled.length} unfiled` with a chevron; the `byActivity` rows render only when
  open. Section keeps `.documents-unfiled`.
- Gates: no note element; stylesheet has no `.documents-arranged[data-level` rule; Unfiled
  collapsed shows the count and zero rows, expanded shows `byActivity` order (amend the
  partition gate to expand first).

## Task 5 — the switcher's voice (CSS only)

- `.documents-view-option`: `font-family: var(--font-address); font-size: 0.58rem;
  letter-spacing: 0.13em; text-transform: uppercase;` matching `.documents-arranged-title`.
- Gate: `three-panes`'s "the shelf speaks the talk too" still passes (the pane root's face is
  unchanged; the option is an address-face label like the group titles). Add one assertion that
  the option and the arranged title share the face variable.

## Task 6 — one paint per open (`main.ts`, tests)

- Extract `readShelf(read: number): Promise<void>` that starts all three fetches in one tick,
  `await Promise.all`, checks `read === documentsRead`, assigns the six slots together, sets
  `shelfLoading = false`, and calls `paintDocuments()` once.
- `openDocuments`: clear the sentences, set `shelfLoading = true`, paint once, focus, call
  `readShelf(++documentsRead)`.
- Boot: after `fetchShelfEntries`, call `void readShelf(++documentsRead)` so the first open is
  warm (its paint is a no-op while the pane is closed — `paintDocuments` already returns when
  closed and unhosted).
- Replace `shelfArrangementLoading`/`shelfStateLoading` with the single `shelfLoading`; the
  pane's `arrangementLoading`/`stateLoading` props collapse to `loading`, and the root class to
  `is-rereading` (dims `#documents-results` and the band while a re-read is out).
- `shelf-open-does-not-blank.test.ts`: keep the "not emptied" and "sentences cleared" gates;
  replace the dimming gate with `is-rereading`; add the source gate that the three fetches are
  awaited together (`Promise.all([` containing all three names) and that `paintDocuments()`
  appears exactly once after the await inside `readShelf`.
- `shelf-state-wiring.test.ts`: amend "opening the shelf fetches its state" to look inside
  `readShelf` (openDocuments calls it); replace "independent, not chained" with "all three
  start before any is awaited" (the three calls precede the `await Promise.all`).
- Add a behavioural gate with a fake `renderDocumentsPane` counter is not possible (main.ts is
  not importable) — the source gates above are the instrument, as for every other main.ts gate.

## Task 7 — version, changelog, spec notes

- `tools/zettel-cli/package.json` → 0.67.0; CHANGELOG entry under `## 0.67.0`.
- Append "superseded by 2026-09-02" notes to §3/§4 of the shelf-state spec and §5 of the
  shelf-as-a-record spec.
- Run the whole newsprint vitest suite and `npx tsc --noEmit -p tools/newsprint/tsconfig.json`.
- Render the live server's shelf with the worktree bundle? Not possible without restarting the
  shared server — verify visually with the headless Playwright script against a `zettel serve`
  started from the worktree on a pinned port, if time allows; otherwise the DOM gates stand.
