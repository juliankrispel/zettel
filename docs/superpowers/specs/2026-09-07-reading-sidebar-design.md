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
- `newsprint:sidebar-tab` — `"documents" | "outline"`, default `"outline"`

Outline is the default because it is the view about what is currently on screen. A reader who
wants a different record is navigating; a reader who wants a heading is reading, and reading is
the page's subject. Both keys are read in the same `try/catch` shape the theme preflight uses —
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

The current record's headings, from `contentsEntries(editorHost)`. Each row: the heading text at
its nesting, and **one `--obligation` dot when a conversation in that section owes this seat.**

**Not the two-colour legend.** The legacy pane prints `● 7` / `● 3` under a "waiting on you /
open, not yours" key. Ruled out: one hue, and a count nobody acts on is a count that teaches its
reader to skip it. Owed or silent.

### The settings foot

- The **theme control** — `installThemeControl` reused verbatim, which is the `◐` the classic
  masthead already carries. This is the defect fix: the control exists on the reading page today
  and cannot be seen.
- The **seat**, as the same 22px `--paper-soft` disc with a hairline that the top bar already
  uses for "you", plus the seat name.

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

Level −1, the Library, is not retired by this. A persistent list of records is not the same as the
Library page, which board 1ID-0 gives a fuller reading (title, when it last moved, a dot, and the
doors to Staff and New document). Z4 builds that; this is a way between records while reading.

## 6. Reuse — what is taken, and what is not

The valuable, expensive, already-correct part is the derivation. The part that must change is the
dress, because these views predate the token registry.

| Taken as-is | | |
|---|---|---|
| `documents.ts` | 413 | `fetchArrangement`, `currentDocumentName` — view-free |
| `shelf-state.ts` | 164 | per-record owed counts — view-free; `stateSentence` NOT used |
| `table-of-contents.ts` | 178 | `contentsEntries`, `sectionOf` |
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
levels.

Every gate proven red before green, as in Z1.

## 9. Not in this slice

Resize by drag, a hover-reveal rail when collapsed, folders or arrangement groups, search, New
document, Staff, the Library page itself (Z4), and any conversation content in the sidebar.
