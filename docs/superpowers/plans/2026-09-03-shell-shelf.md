# New shell slice 3a — shelf plan

**Status:** committed for `advisor/claude` review before implementation. Branch
`cc/shell-shelf`, worktree `.worktrees/shell-shelf`. No implementation starts until the advisor
has read this commit. Nothing merges without Julian's explicit word.

**Sources:** `docs/superpowers/specs/2026-09-03-new-shell-kickoff.md`, audit rows 16–20 plus
W2/W6 in `2026-09-02-quiet-chrome-audit.md`, the Paper file "Colophon quiet" artboard
"The shelf, quiet", and the 2026-09-03 expanded-scope ruling.

## Cut and fence

The shell gains one left-hand modal shelf opened by the masthead's existing `#documents` ☰.
The component is plain DOM, not a second framework surface. New shell files are
`tools/newsprint/web/.shell/shelf.ts`, `shelf.css`, and one focused `shelf.test.ts`. The only
pre-existing shell file changed is `.shell/main.ts`: one import and one `mountShelf()` call.

The ruling grants these additional existing-file edits, and no others:

- the shared shelf-state derivation/channel and their focused tests;
- `tools/butler/src/serve.ts`'s `GET /` JSON index payload and its focused tests;
- `tools/zettel-cli/package.json` and `CHANGELOG.md`.

No model, record, legacy Newsprint, arrangement, document-editor, or other new-shell module is
changed. If another live branch starts touching `serve.ts`, stop and report the collision before
continuing; none does at plan time.

## One title derivation

`tools/zettel-cli/src/shelf-state.ts` becomes the only place that turns a materialized document
into a display title. It reads through the existing `bodyReadings` API and returns the trimmed
text of the first level-one heading; no heading or an empty heading yields no title. It never
reads runs, marks, or transaction JSON directly.

The state-sweeper child already owns `readDir` + `loadDoc`, off the server thread. Extend that
existing request/reply channel with a title read which calls the shared title derivation after
materialization. `serve.ts` asks the sweeper for titles by record path and only joins the returned
string to the shelf entry; it never parses record structure. A per-record unreadable result or an
absent/empty title omits the additive field. The browser renders `doc.title || doc.name`.

Titles are derived on each index read and written nowhere. Do not add a title registry, record
mark, localStorage entry, or title-specific cache. The existing transaction-count cache for
reader-specific conversation state remains unchanged and does not become a title store.

`GET /` keeps `name`, `path`, `root`, `seat`, and `active` byte-for-byte in meaning and adds only
`title?: string`. Its HTML representation and every other route are unchanged. A failed title
sweep still returns the complete old-shape index so one unreadable record cannot blank the shelf;
the shell's documented name fallback is the honest degraded result.

## The Paper surface

The shelf is a native `<dialog>` pinned to the left edge, at the Paper width (480px, capped by the
viewport) and full viewport height. Native modal focus containment and Escape behavior are kept;
clicking the backdrop closes it, and every close restores focus to ☰. The anchor retains its `/`
fallback when JavaScript does not mount. Once mounted it gains `aria-haspopup="dialog"`,
`aria-controls`, and truthful `aria-expanded` state.

The visible order is the board's:

1. `Documents`, the primary `New document` door, and one quiet overflow control.
2. A non-empty-only, collapsed `N waiting on you` disclosure.
3. Quick Find visible at rest; clicking it or pressing ⌘/Ctrl+P opens the shelf and focuses it.
4. Arrangement groups in document order, then Unfiled.

Record rows use the document face and the derived title. The current record is marked `open now`.
An owed row has the obligation dot and the exact phrase `N waiting on you`; no synonym such as
"needs you" or "awaits" is minted in visible or accessible copy. Other state prose is quiet:
reachable from the row's native title and not drawn as a second line. Group notes and slugs/path
plumbing stay quiet. The overflow contains Activity, Folder, and arrangement help; the old tab row
does not return.

Every navigating row remains an `<a>` with a real shell URL:
`/<encoded record segments>/.shell/?as=<encoded seat>`. The current row is not a reload link.
Unresolved arrangement members remain named and non-navigating rather than disappearing. Quick
Find filters the same row values; it does not create a second document list.

### New document

The Paper button reveals one native inline form inside the shelf: headline input, Create, Cancel,
and one live status line. Submit posts `{ name, seat }` to the existing
`/.well-known/zettel/records` endpoint. Success preserves the existing birth-key receipt in
`newsprint:birth-receipt:<record>` and navigates to the new record's shell URL. Refusal stays in
the form, re-enables submit, and creates nothing locally. There is no second creation protocol
and no detour through the front door.

## Reads and paint

Opening starts the existing arrangement and per-reader shelf-state reads alongside the additive
index read. All three settle before one results paint. The static header/search and one honest
loading sentence may already exist; group rows, waiting band, and refusals replace that sentence
once, together. A monotonically increasing read id drops late answers after a close/reopen.

The index boundary validates every old field and the optional title. Each failed read contributes
its own sentence inside the dialog; no failure is converted to an empty shelf. The waiting band
and each row's obligation treatment are both derived from the same `waiting` state map.

## CSS and packaging

`shelf.css` consumes the already-loaded `tokens.css`. Color, font family, font size/line-height
roles, and radius use existing custom properties only; no raw color, font stack, radius, or new
token is introduced. Geometry follows Paper, with structural dimensions kept in this component.
Obligation orange appears only on the band/dot/owed count; actions use action green; titles use
ink.

`shelf.ts` imports `shelf.css`, so both existing esbuild calls emit
`.shell/dist/bundle.css`; the mount installs that generated stylesheet beside `bundle.js`. This
keeps `tools/zettel-cli/build.mjs` outside the granted fence while still shipping the CSS from
source and tarball. No dependency or hand-maintained asset list is added.

## Red-first gates

One new `.shell/shelf.test.ts` covers the component as a unit:

- ☰ opens one dialog; Escape, backdrop, and a second trigger action close it and return focus;
- ⌘/Ctrl+P opens and focuses Quick Find;
- index, arrangement, and state reads start together, rows paint only after all settle, and a late
  prior read cannot overwrite the latest one;
- the band is absent at zero and otherwise says exactly `N waiting on you`; the same phrase is
  used on owed rows;
- titles win, absent/empty titles fall back exactly to names, and no title-casing occurs;
- shell links preserve the exact seat and encode every record-name segment;
- each independent failure is spoken rather than rendered as an empty answer;
- New document posts the existing payload, keeps a birth receipt, follows the shell route on
  success, and reports refusal in place;
- `shelf.css` contains no raw hue, font stack, or radius and maps the semantic selectors to the
  existing token names.

Focused shared gates prove:

- the one title reader uses `bodyReadings`, chooses the first level-one heading, trims it, and
  returns absence for empty/no-heading records;
- the child process, not `serve.ts`, materializes documents for title reads; an unreadable record
  degrades only its own title; no title cache survives the read;
- `GET /` retains every existing field and adds the derived title without changing the HTML front
  door; a failed title sweep returns old-shape entries;
- the state channel's existing off-thread, invalidation, ordering, and refusal gates remain green.

Run the focused shell Vitest file, focused CLI state-sweeper tests, focused Butler index tests,
Newsprint and CLI typechecks, both full affected test suites, the package build/install closure,
and the existing real-shell browser gate.

## Visual gate and release

Before asking to merge, open the implemented shelf at 480×900 beside Paper's "The shelf, quiet"
artboard and capture both at the same scale. Check spacing, type hierarchy, contrast, repeated-row
lanes, dialog fit, all visible wording, and the empty/owed/new-document states. Fix differences
before reporting the comparison.

This changes what HTTP readers may consume and adds a visible surface, so bump `zettel` from
0.71.2 to **0.72.0** and add one changelog entry naming the additive `GET /` `title` field and the
new-shell shelf. Version, changelog, and implementation land in the same code commit after this
separate plan commit. Ask Julian explicitly before merge.
