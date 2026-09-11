# The reading page's sidebar — navigation that stays

**Status:** designed with Julian, 2026-09-07, after Z1 shipped (`0d9f5f37`). Julian ruled the
sidebar persistent and its contents Documents + Outline + settings.

**Amends** `2026-09-07-zoom-shell.md` §2 and §3. That document, ruled this morning, says a level
shows its children and nothing else and that Level 0 has "No margin column. No minimap. No changes
panel. No persistent toolbar." This adds persistent navigation chrome to Level 0. §5 of this
document states the amendment precisely, because a spec that is quietly contradicted by its
implementation is worse than one that is openly amended.

**Does not amend** the dress law, the token registry, W9, the owed derivation, the level model
above Level 0, or anything about writes.

---

## 1. Why

The reading page shipped with no way to reach another record except the crumb's "Library" link,
and no way to change the theme at all — the control was mounted into a `display: none` block,
which is a defect this design also fixes. The measured cost of that: the page was opened, found to
be in dark mode, and there was nothing on it to say so.

The deeper reason is that **"zoom to exclude" is a claim about the reading column, not about the
window.** Excluding conversation from the text is what makes the page legible; excluding the way
out of the record does not. Notion's sidebar is the reference because it is the least
attention-taking form of persistent navigation anyone has shipped: one quiet column, collapsible,
that stops being visible the moment you are reading rather than navigating.

## 2. What it is

A persistent, collapsible column at the left of Level 0.

- **260px wide** — the legacy pane measures 262px and has been lived with; the round number is the
  same decision without pretending to a precision nobody established.
- **`--paper-chrome` on `--paper`, split by `--hairline`**, per dress law 2 (a chrome band is
  never white and never a shadow).
- **The reading column keeps `--measure-doc` and centres in the space right of it.** Dress law 3
  centres the column in the space left of the margin; this is that rule with the furniture on the
  other side. The text does not narrow when the sidebar opens — it moves.
- **Collapsed means gone, not narrowed.** A hover-reveal rail is a second state to design, style
  and test for very little; the toggle stays in the top bar, which is enough.

### The toggle

One `☰` at the **top-left of the top bar**, before the crumb. It is navigation, not settings —
Julian's ruling was explicitly that the theme control does not belong in the top bar, and this is
not that. It carries `aria-expanded` and the accessible name "Navigation".

### State

Per device, in `localStorage`, beside `newsprint:theme`:

- `newsprint:sidebar` — `"open" | "closed"`, default `"open"`
- `newsprint:sidebar-tab` — `"documents" | "outline"`, default `"documents"`

Documents is the default. The sidebar exists because there was no way out of the record, and
while reading the reader does not want it at all — collapsed means gone. The moment it is opened
they are navigating, and navigation is between records more often than within one. Both keys are
read in the same `try/catch` shape the theme preflight uses —
a private window, cleared site data or a browser that throws on access must render the page, not
break it.

## 3. What it carries

Two tabs, `Documents | Outline`, and a settings foot pinned to the bottom.

### Documents

The record list. Each row: the record's display title, and **one `--obligation` dot when that
record owes this seat something, nothing otherwise.** The current record is marked (weight, not
colour — one hue).

**No state sentences.** `2026-09-07-zoom-shell.md` §9 retires "the shelf state sentences and
groups", and this does not revive them. `shelf-state.ts` is reused for its *counts*; its
`stateSentence` is not called.

### Outline

The current record's headings, from `contentsEntries(editorHost)`: heading text at its nesting.
That is all of it.

**The current section is not marked in this slice.** `sectionOf(editorHost, handle)` locates the
section a *thread's anchor* falls inside (main.ts's own pane header already reuses it that way)
and returns `{ordinal?, title}`, not the entry `key` `renderOutline`'s `current` parameter
compares against — and at Level 0 there is no open thread handle to feed it in the first place;
the zoom shell hides the editor entirely at every level above it. Wiring an actual "where am I"
mark would mean a real scrollspy (a listener plus a live "which heading is on screen" derivation),
not a one-line reuse of `sectionOf`, so it is left for a slice that designs it rather than forced
in here. `renderOutline` still takes and gates a `current` parameter (currently always `null`) so
that slice is a wiring change, not a new one.

**No owed dots per heading, and this is a ruling, not an omission.** A dot per section is the
minimap's owed tick returning under the Outline's name — debt located by position. Debt already
has two homes on this page: the marks in the text, and the state dot, which takes you to the
first one. A third, per heading, is exactly the duplication §5 exists to forbid.

**Not the two-colour legend either.** The legacy pane prints `● 7` / `● 3` under a "waiting on
you / open, not yours" key. Both the second hue and the counts are out.

The Outline is structure. Documents keeps its one dot per record, because a record is the tray's
and the shelf's unit, and it is how you find debt in a record you are *not* reading.

### The settings foot

- The **theme control** — `installThemeControl` reused verbatim, which is the `◐` the classic
  masthead already carries. This is the defect fix: the control exists on the reading page today
  and cannot be seen.
- The **seat**, as the same 22px `--paper-soft` disc with a hairline that the top bar already
  uses for "you", plus the seat name.
- **Staff**, linking to `../staff.html` — this page is served at `/<record>/zoom/`, so the link
  must climb one level to land on `/<record>/staff.html` rather than `/<record>/zoom/staff.html`.
  Verified against the live server at the URL this page actually resolves the link to: `200` at
  `/<record>/staff.html`, `404` at `/<record>/zoom/staff.html` (the classic page's own base URL is
  a different door and was not what this sentence originally measured).

**New document is deliberately absent.** The creation endpoint exists
(`POST /.well-known/zettel/records`, which `links.ts` already uses to birth a record from a
dangling `[[link]]`), but the new shell *rules the control out*: `static-shell.test.ts:25-26`
asserts both that `#new-document` is null and that the page text does not match
`/new document/i`. That is a fenced audit decision, not a gap, so adding the door here would
reintroduce what the audit removed — and by §5 that needs a board row and a retirement first.

## 4. Escape, and why this section exists

**The sidebar is furniture. Escape does not close it.**

This is the part most likely to go wrong, and it has already gone wrong once on this page. Z1
ships a two-party Escape handshake: the selection float listens in the **capture** phase and calls
`preventDefault()`, and the level router listens in the bubble phase and bails on
`defaultPrevented`. That ordering is load-bearing — the router is registered at module load and
the float when the editor mounts, so in the bubble phase the router would run first and climb a
level before the float could consume the key. The bug was invisible at Level 0, because `up()`
returns false there, and would have surfaced in Z2.

A third participant in that sequence would break it the same silent way. So:

- the sidebar binds **no** Escape handler and uses **no** `bindDismissible`;
- its collapse is a toggle, reached by click or by the toggle's own keyboard activation;
- a test asserts that Escape with the sidebar open still changes level and leaves the sidebar
  exactly as it was.

W9 is not violated by this, because W9 governs **transients** — "every transient surface in
Colophon obeys one contract". Persistent furniture is not a dismissible layer, and giving it
Escape would make Escape mean two unrelated things on one page.

## 5. The amendment, stated plainly

`2026-09-07-zoom-shell.md` §2 reads: *"A level shows its children and nothing else; you zoom to
exclude."* §3 reads: *"No margin column. No minimap. No changes panel. No persistent toolbar."*

Amended to: **the level model governs the reading column, not the window.** Level 0's reading
column shows the text, its marks, and nothing else; the sidebar is navigation between records and
within one, and is not a child of the document node. The four named absences stand exactly as
written — margin, minimap, changes panel and persistent toolbar remain retired, and none of them
may return through the sidebar.

The distinction that keeps this honest: **the sidebar never shows conversation.** No thread rows,
no reply counts, no cards, no previews. Its dots say *something here owes you*; reaching it is
still a zoom, through a mark or the state dot.

Stated so it cannot drift: **the sidebar is navigation furniture — records and headings, one
obligation dot per record, and nothing that counts, previews, sentences, or shows presence.**
Anything else added to it needs a board row and a retirement, exactly as the page does.

**The sidebar IS the Library**, and Level −1 changes accordingly. Two lists of the same records in
different dress is precisely the drift the quiet-chrome audit fights, so there is one list.

Level −1 stops being a separate page and becomes **the front door when no record is open**: the
same Documents view, in a page host instead of the sidebar host, plus the doors that belong to a
library rather than to a record. One component, two hosts, one derivation.

The zoom-shell spec's level table is amended to match — its Level −1 row becomes *"the Documents
list, as a page when no record is open, as the sidebar otherwise"*. Building that page host is
Z4; this slice builds the component and the sidebar host.

## 6. Reuse — what is taken, and what is not

The valuable, expensive, already-correct part is the derivation. The part that must change is the
dress, because these views predate the token registry.

| Taken as-is | | |
|---|---|---|
| `documents.ts` | 413 | `fetchDocuments`, `currentDocumentName` — view-free. Its `ShelfDocument` has **no `title`** (`.shell/shelf.ts` declares a different one that does), though the wire sends it; consumers take the structural shape instead |
| `shelf-state.ts` | 164 | per-record owed counts — view-free; `stateSentence` NOT used |
| `table-of-contents.ts` | 178 | `contentsEntries` (`sectionOf` is not reused -- see §3) |
| `theme.ts` | 119 | `installThemeControl`, verbatim |

| Not taken | | |
|---|---|---|
| `documents-pane.tsx` | 884 | dressed for `newsprint.css`; carries the retired groups and sentences |
| `table-of-contents-view.tsx` | — | the two-colour legend §3 rules out |
| `left-pane-shell.ts` | 231 | resize and metrics this design does not have (fixed width, no drag) |

Porting the views would import the retired design into the page built to replace it, and would
fail `css-contract`'s token gate on day one — it forbids a literal hue, radius or face outside
`tokens.css`, and those files are full of them. New view code is roughly 250 lines against ~870
reused.

## 7. Files

```
tools/newsprint/web/.shell/zoom/sidebar.ts        the shell: toggle, tabs, state, foot
tools/newsprint/web/.shell/zoom/documents-view.ts the record list
tools/newsprint/web/.shell/zoom/outline-view.ts   the headings
```

CSS goes into the existing `.shell/zoom.css`, which is already inside `css-contract`'s `ruledCss`
— a new stylesheet would be unguarded until someone remembered to add it, and that is the failure
this slice already met once.

Touched: `.shell/zoom/main.ts` and `mount.ts` to mount it, `.shell/zoom/index.html` for the host
and the toggle, and `#theme-control-host` moves **out** of the hidden `#zoom-boot-hosts` block
into the settings foot.

## 8. Gates

Unit:

- collapse state and tab selection survive a reload, and a throwing `localStorage` renders the
  page open on the default tab rather than failing;
- **Escape with the sidebar open changes level and leaves the sidebar open** — the merge gate;
- outline entries derive from the live editor and update when the document does;
- the current record is marked in the list;
- a record with nothing owed gets no dot; one with something owed gets exactly one;
- no state sentence appears in the rendered sidebar (the retired wording, asserted absent).

Browser: the sidebar renders at 1440 and at 900; the theme control changes the theme from the
foot; collapsing shifts the reading column without changing its measure; Escape still routes
levels. **Below 1100px the sidebar defaults closed on a first visit, and a stored state still
wins** — the 900px scene asserts both halves, because a default that overrode a reader's own
choice would be a worse bug than the one it prevents.

Every gate proven red before green, as in Z1.

## 9. Not in this slice

Resize by drag, a hover-reveal rail when collapsed, folders or arrangement groups, search, New
document (§3 — the control is fenced out of the new shell), the Library **page host** (Z4; this
slice builds the component it will use), and any conversation content in the sidebar.

## Amendment — owner Julian, 2026-09-10

These rulings supersede the tab, state and breadcrumb details above; the original design remains
as the record of the earlier decision.

- Keep the sidebar. Opening and closing slide it while the reading frame shifts with it, using
  `--travel` and `--ease-travel`. Reduced motion reaches the same end state instantly. Collapse
  remains persistent; the closed sidebar is hidden from assistive technology and the tab order.
- Replace `Documents | Outline` with one Documents list. Expand the record being read in place,
  with its H1–H3 headings beneath it in document order and indented by level. Other records stay
  collapsed. Heading navigation and live updates remain; obligation dots belong only to records.
  Retire `newsprint:sidebar-tab`; a stale stored value has no effect. Keep the settings foot.
- Remove the top bar's Library crumb. Start at the record name and preserve the existing
  per-segment enter/leave motion for deeper levels. The sidebar supplies record navigation.

The gates in §8 now cover collapse persistence, simultaneous sidebar/frame travel and its reduced
motion end state, absence of tabs, the nested live outline moving with record selection, and the
record-first breadcrumb. The former tab-selection persistence gate is replaced by a stale-key
compatibility gate; Escape, measure, theme, record dots and heading navigation remain guarded.
