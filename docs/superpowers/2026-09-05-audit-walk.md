# Quiet chrome parity walk — 2026-09-05

Walked against the running default Colophon shell, not against implementation or tests. The shell under audit is the default introduced by `0da5fba3`; the repository checkout used only to read the parity spec was at `12610e7e`.

The live walk used the Colophon app at `127.0.0.1:9388` and opened Margin, Assets, Question cards, Record links, The fold, Structured writes, Testing Colophon, Weird Machines, and Staff. It covered light and dark themes; a 768 px narrow window; F6, Escape, Return, arrow-key, and ⌘P paths; records with no threads and no changes; the configured one-staff state; legacy question cards; removed passages; unseen changes; and a real degraded-connection refusal. No record was written, no suggestion was accepted, no thread was sent or resolved, and no staff permission was changed.

Counts: **24 WORKS · 3 RETIRED · 17 GAP · 5 UNRULED** (49 rulings: rows 1–41 plus W1–W8).

| row | ruling | verdict | evidence |
|---|---|---|---|
| 1 — Documents door | CORE | WORKS | The masthead Documents control opened the shelf from every record tried. |
| 2 — Record name | CORE | WORKS | A record name remained visible in the masthead on document, margin, Changes, and narrow layouts; title truth is judged separately in W6. |
| 3 — Record path | QUIET; reveal on title tap | WORKS | Tapping Margin, Assets, and Record-links in the masthead revealed the exact filesystem path and otherwise left it out of the chrome. |
| 4 — Presence avatars / working markers | QUIET; one dot, avatars on hover | UNRULED | Staff reported `0 running now` and no second live seat was present, so neither the dot nor avatar expansion had a live state to exercise. |
| 5 — Invite agent | RETIRE under W3 | RETIRED | No invite-agent or watcher-brief control appeared in the masthead, shelf, margin, or Staff route. |
| 6 — Record connection | CORE minimal glyph; words on tap | GAP | A stable record showed no connection glyph, while loading and degraded states exposed `Connecting` or `Degraded` words without a tap. |
| 7 — Changes entry | QUIET; dot stays, control in overflow | GAP | With 16 unseen changes, Testing Colophon put a full `16 unseen changes from other hands` button in the masthead instead of a dot plus the quiet Settings control. |
| 8 — Comments entry | CORE and absent when none | WORKS | Assets had no thread cards or Comments button; only the deliberate document-level compose door remained. |
| 9 — Bell / obligation count | CORE; under W5 opens shelf WAITING | GAP | The shelf reported `9 waiting on you`, but no masthead bell or obligation count appeared on any record. |
| 10 — Back | CORE | WORKS | Back returned Assets from Question cards and returned prior records after shelf navigation. |
| 11 — New document | CORE; shelf placement under W2 | GAP | The shelf form opened and focused Headline, but Escape closed the shelf while preserving the form, and Cancel returned focus to the page rather than New document. |
| 12 — Theme | QUIET in Settings | WORKS | Settings alone exposed the theme cycle; document, shelf, margin, Changes, and legacy question cards all rendered coherently in dark mode. |
| 13 — Region skip | CORE; keyboard-only | WORKS | F6 moved focus through the document minimap, Conversations, and editor while the region control stayed invisible until keyboard focus. |
| 14 — Seat | CORE | WORKS | The masthead consistently exposed `Seat: julian` and its visible `J` mark. |
| 15 — Refusal / alarm | CORE and loud | WORKS | A real duplicate-seat connection failure produced a red `Live updates interrupted` banner with cause and recovery text, not a silent disabled editor. |
| 16 — Quick Find | CORE | WORKS | ⌘P opened the shelf with search focused; filtering worked, first Escape cleared the query, and the next closed the shelf. |
| 17 — WAITING band | CORE | WORKS | `9 waiting on you` expanded to the owed records with counts and responsible seats. |
| 18 — Shelf row state | Band CORE; second line QUIET | WORKS | Default rows showed titles only; path, quiet-since/thread state, and waiting attribution were carried by help/hover or the opened band. |
| 19 — Shelf arrangements | Groups render; editing/views behind one quiet control | WORKS | The `•••` disclosure revealed Arrangement, Activity, Staff, and Folder; Activity and Folder both switched the live shelf reading. |
| 20 — Unfiled | CORE | WORKS | The arranged shelf retained an `UNFILED · 21` disclosure. |
| 21 — Editor / typography | CORE | WORKS | The editable newsprint document remained readable and usable in light, dark, desktop, and 768 px layouts. |
| 22 — TOC / collapse / earlier-later | QUIET; collapsed by default, one key opens | GAP | F6 reached the collapsed minimap, but Return and Right did not open it or expose earlier/later navigation, and its focus outline crossed into the document. |
| 23 — Selection toolbar | CORE on selection; keep every current feature | WORKS | Selecting live text opened one toolbar containing block transforms, bold, italic, underline, strikethrough, code, link, and Comment on selection. |
| 24 — Block menu | CORE; keep Table and Details; W8 removes Question | GAP | No block `+` menu surfaced in the editor's accessible controls; Table and Details were unavailable, although Question was correctly absent. |
| 25 — Record links | CORE, including completion and create-offer | GAP | In Record links, existing `[[name]]`, `[[finding-fun-framework]]`, and `[[probe-template]]` readings remained plain text with no navigation or dangling create-offer. |
| 26 — Backlinks foot | QUIET | UNRULED | No record with a confirmed inbound link was reachable in the live corpus, so an absent `Referenced by` foot could not distinguish correct quietness from missing behavior. |
| 27 — Passage links / preview | QUIET | GAP | Opening text and removed-passage threads changed only the pane; it exposed no passage URL, copy affordance, or anchor preview and left the record URL unfragmented. |
| 28 — Removed passage | CORE honesty chrome | WORKS | Margin exposed `13 resolved · 8 whose passage is gone`; opening one showed `the passage is gone` and kept the full attributed conversation readable. |
| 29 — Images | CORE upload, zoom, captions | GAP | Margin rendered a broken image glyph plus alt text and caption; its image-anchored thread opened, but no working image, zoom, or upload affordance was available. |
| 30 — Other selections | QUIET | UNRULED | With no second live seat, the running shell supplied no remote caret or selection state to inspect in either theme or viewport. |
| 31 — Reactions | QUIET | GAP | An opened thread exposed Reply, Resolve, and hidden-turn expansion, but no reaction control was present in the accessible surface. |
| 32 — Thread cards | CORE when opened; quiet indicators when closed | WORKS | Margin began as bare count marks; activating one expanded attributed turns with Reply and Resolve while other threads stayed collapsed. |
| 33 — Reply branches | QUIET; flat until opened | WORKS | The image thread initially said `Show 2 hidden turns`; opening it revealed the intervening turns in one flat conversation. |
| 34 — Question cards | W8: no new/edit tools; legacy cards read-only | WORKS | Assets showed legacy question, options, author, and recommendation in dark mode with no answer or editing actions. |
| 35 — Mention menu / brief | CORE; W7 addressable promises only | WORKS | Typing `@` in the unsent Margin composer offered only `archivist/claude — answers in minutes` and `julian-krispel — sees it next time they read`. |
| 36 — Attention pane | RETIRE under W5 | RETIRED | No Attention or notifications pane remained; presence lived elsewhere and obligations lived in the shelf. |
| 37 — Changes / fresh ink | QUIET; obey W4 | GAP | The pane correctly grouped `14 revisions in Findings and 2 replies`, omitted `your own 21 acts`, and offered one `show the ink`, but Escape closed it with focus on the page rather than the Changes trigger. |
| 38 — Pane resize / stack | CORE plumbing | GAP | At 768 px the margin stacked below the document and remained readable, but the desktop divider exposed no resize control and dragging it selected pane text instead of resizing. |
| 39 — Correspondence compose | CORE when shipped | GAP | `Write to this document` opened the composer, but Escape did not dismiss it and Cancel returned focus to the page instead of the compose trigger. |
| 40 — Suggested edits | CORE when open | UNRULED | No open suggested edit or producer-generated proposal existed anywhere reachable in the running shelf, so accept/reject could not be judged as a live surface. |
| 41 — Staff / run card | Own page, never reading chrome | GAP | Staff correctly opened as its own narrow page with one staff card, last-run summary, and history, but it rendered light while the shell was dark; this one-staff host also offered no no-staff empty state. |
| W1 — TOC overlap | Defect must be gone | GAP | With the minimap keyboard-focused, its large outline and collapsed strokes painted across the document boundary and over live prose. |
| W2 — New document placement | Primary action in shelf, absent from masthead | WORKS | New document appeared at the top of the shelf and nowhere in the record masthead. |
| W3 — Watcher brief | RETIRE | RETIRED | The default shell contained neither the bot button nor the resident-watcher/session-seat brief. |
| W4 — Changes laws | Other hands only; collapse consecutive acts; one show-ink | WORKS | Testing Colophon collapsed 16 unseen acts to one seat entry, summarized revisions and replies, excluded 21 own acts, and showed one ink disclosure. |
| W5 — No notification pane | Pane retired; count survives and opens WAITING | GAP | The grab-bag pane was correctly absent, but the surviving obligation count was also absent even while the shelf showed nine waiting records. |
| W6 — Shelf language | Titles, quiet groups/views, title masthead | GAP | Shelf rows used document titles, but group headings still shouted in uppercase and mastheads showed slugs such as `Testing-colophon` and `Weird-machines-thesis`. |
| W7 — Addressability | Only deliverable seats, with promise copy | WORKS | The live mention menu excluded historical session ghosts and offered one managed runner and one human, each with the ruled delivery promise. |
| W8 — Inheritance | Details inherit; legacy questions read-only forward | UNRULED | The legacy-question half worked exactly as ruled, but the running corpus exposed no Details block or creation menu with which to inspect inherited collapse/minimap behavior. |

## GAPs ranked by user-felt cost

1. **Rows 9 / W5 — obligations disappear.** The product says nine records need the reader, but the record surface gives no count or route to them.
2. **Rows 25 and 27 — navigation grammar is absent.** Record links read as punctuation, and passages cannot be copied or previewed.
3. **Row 29 — images fail at the point of reading.** A real record displays a broken asset and offers neither zoom nor a visible recovery/upload path.
4. **Rows 11, 37, 39 — Escape and focus return are inconsistent.** New-document, Changes, and correspondence flows strand focus or retain dismissed state.
5. **Row 22 / W1 — the quiet navigation rail is not keyboard-openable and still overlaps prose when focused.**
6. **Row 7 — unseen Changes becomes loud masthead text instead of the ruled dot plus overflow.**
7. **Row 38 — narrow stacking works, but readers cannot resize panes.**
8. **W6 — uppercase groups and slug mastheads keep the shell reading like plumbing.**
9. **Row 41 — Staff breaks dark mode.**
10. **Rows 6, 24, 31 — connection, block insertion, and reactions lack the ruled quiet keyboard surfaces.**

## UNRULED questions for the advisor

- **Row 4:** Must parity be demonstrated with a controlled second live seat, or is the single-seat idle rendering sufficient for the default-shell walk?
- **Row 26:** Which live record should be the seeded inbound-link specimen for judging the quiet backlinks foot?
- **Row 30:** What live two-seat fixture should make remote caret and selection behavior auditable without writing a record during the walk?
- **Row 40:** Should suggested edits remain a parity row before the default shell has a reachable live proposal, or should the row wait for a producer-backed specimen?
- **W8:** The legacy-question half passes; should Details inheritance require a seeded live Details specimen before parity can close?

## Explicit empty and refusal states

- **No threads:** Assets showed no thread cards or Comments control, only the document compose door.
- **No changes:** Assets and Margin showed `Nothing new from other hands` and explicitly excluded the reader's own acts.
- **No staff:** not reachable on this running default host, which has one configured staff member; recorded as part of row 41's GAP rather than inferred from code.
- **Refusal:** the real degraded connection state was loud, red, textual, and recoverable; Staff also named `not granted` record permissions without those permissions being changed.
