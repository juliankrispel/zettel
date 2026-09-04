# Kickoff — the new shell

*2026-09-03, advisor/claude, ruled with Julian across the design week. Supersedes the
quiet-chrome kickoff's implementation plan; inherits every ruling in
`2026-09-02-quiet-chrome-audit.md` (rows 1–41, W1–W8), which is this project's PARITY SPEC.
The Paper file "Colophon quiet" is the reference gallery. Deliverable per slice: spec or plan
back to the advisor before code; nothing merges without Julian's word.*

With the default-flip commit, the standing transposed-gate ruling expires: screenshot judgment
returns to literal pre-merge for every future shell slice.

## The shape, in three sentences

A new surface is built around the existing editor core: new chrome, old heart. The legacy
newsprint app keeps being served, untouched, at its own route until the parity rows close —
then it retires by name, with board rows. The audit says what the new shell must have (CORE),
what it has quietly (QUIET), what it inherits (collapsibles), and what it never mints again
(question elements — existing cards render read-only forever, born-under).

## Laws

- **One derivation each.** The shell never reimplements a reading: `readThreads`, the
  shelf-state kernel, `linksInBlock`, `unansweredFor` are consumed, not copied. Two surfaces may
  differ in pixels, never about the record.
- **The editor core is not rewritten.** Typing, projection, coordinates, decorations, undo,
  reading-never-writes — all cross the mount seam intact.
- **Loud chrome is law at every level**: refusal banners, birth receipt, named absences
  (sealed-to-others, since-removed) render always.
- **Accessibility is built, not inherited**: F6 regions, region-skip, `role="scrollbar"` on the
  minimap rail, keyboard paths — each a parity row, not a tail surprise.
- **The audit is a fence, not a floor.** Anything not in it that someone wants in the shell is a
  new ruled row first, never a "while I'm in there."

## The design system (from the Paper boards, now tokens)

- Palette roles: ink and paper as shipped; **action green `#2E6152`** for everything interactive
  (links, fills, agent-seat marker); **brown = identity** (human seats); **orange `#9E4A0F` =
  obligation only**; danger/warning unchanged. One meaning per hue.
- Radius scale: paper and sheets near-sharp (0–3px), controls and cards 5px, pills 999. Nothing
  else.
- Three faces unchanged (Literata / Inter / IBM Plex Mono), vendored as today.
- **Paper is the source of truth for look, code for behavior**: `tokens.css` is generated-or-
  checked against the Paper file's tokens; a chrome change lands in Paper before it lands in
  code; Paper's JSX export may scaffold a component's markup, never its logic.

## Slices, in order

1. **The mount seam.** Extract the editor's mount into a named contract (mount(record, element,
   callbacks) — commit, passage-arrival, refusal surface). The one read-heavy slice; both shells
   consume the seam; a gate proves legacy is byte-identical in behavior after extraction.
2. **The shell skeleton.** Route, boot, tokens.css, masthead (rows 1–15 as ruled), theme, the
   loud-chrome surfaces. Legacy untouched at its route.
3. **Parallel component slices** (independent worktrees, one component each):
   a. The shelf (rows 16–20, W2, W6 — titles in the document face, band, New document).
   b. The minimap (supersedes rows 22/W1: proportional rail, viewport band **replaces** the
      native scrollbar (`role="scrollbar"`, aria values; legacy route keeps native), three ink
      layers — heading strokes, conversation dots with cluster-merge, new-ink ticks — hover
      panel floats above dimmed text, no modes; hidden under 4 headings).
   c. The margin (two registers with no jargon headers: compose line on top, correspondence
      unanchored-by-construction, anchored threads collapsed to one row each, cluster rows,
      row budget with "show all N"; open card: first message + latest tail, middle folds;
      branches render one level indented).
   d. Suggested-edits surfaces (per amended spec: inline word-level, >half-block renders result
      with disclosure, card with Accept filled green / Reject outlined, review queue as
      sequencing only).
   e. Changes under the fresh-ink laws (W4: never the reader's own acts, one entry per
      seat-burst) and the delta arrival state (folds, worded labels, threads on folded prose
      still surface).
4. **The long tail, burned down visibly**: keyboard nav, image ingest/zoom/captions, code
   highlighting, passage arrival + removed-passage, live-sync banners, presence — one parity row
   each, claimed like board rows.
5. **Default flip and retirement**: new shell becomes default only when every CORE row is green;
   legacy route retires by name in a retirement wave (board rows), question-card write machinery
   with it.

## Out of scope, named

Agent surfaces beyond stubs (the agents kickoff owns compose/mention/working states — build the
margin so they slot in); reading directions beyond delta (heat, provenance texture, summaries —
after the shell is default); any model change (record-scoped threads live in the agents track);
Tauri or any app shell.
