# M2 — "The Conversation" — design

*Board row 26. Lane: `docs/editor-lane.md` § M2 (rescoped 2026-07-31 from "The Margins";
glosses CUT, see that doc's appendix). Written 2026-07-31 by `cc/m2-conversation` after the
day-one risk probe below. Julian's five pins (row 26) and his rail ruling (option (b), with
two pins of its own) are constraints here, not proposals.*

## 1. The user story fragment this closes

Walk 2's lesson, verbatim from the lane doc:

> **A summoned agent can answer a thread the human cannot see.**

Row 24 opened the CLI door (`zettel read --handles`). The editor door is still shut:
`tools/newsprint/web/marginalia-invisible.test.ts` is the current state of the art — a gate
that *hides* threads, correctly, because M1's newsprint registers no island types and a
`comment-thread` island would otherwise paint a raw `[OBJ]` box under the writer's prose.

M2 makes the conversation visible and answerable **in the editor**, and nothing else.

## 2. Scope — six items, nothing else

1. **See threads** — indicators on anchored ranges in the reading column; open a thread from
   them. The end-of-rail group (resolved + orphaned) EXPANDS to a list, and every entry opens
   in the pane like any other thread — see § 4.5.
2. **Open a thread from a selection** — the selection affordance, comment only.
3. **The pane, ONE mode** — Study. Drawer and Conversation wait;
   `docs/marginalia-mockups-v3.html` remains the eventual authority.
4. **The draft-then-submit composer** — comments-v2 slice 3c's final home, built as row 15
   shape **(b)**: the composer subtree is never rebuilt.
5. **Resolve** — thread lifecycle, open/resolved (retract rides along only if free).
6. **Orphan cards** — anchors die, threads don't.

**Cut** (do not build, do not "while I'm here"): glosses, reactions, thread links/addressing,
Drawer/Conversation modes, composting, promote-to-gloss, mentions in the editor (M3), the
`@` menu, presence/roster, publish.

**P5 governs discoveries:** anything found en route is BOARDED as a row, never absorbed. The
M1.5 fix rounds earned that rule. This spec already boards three (§ 11).

## 3. Day-one risk probe (P1) — ANSWERED, before any rail design

The question, as Julian set it: *given an island's anchor positions, can the surface resolve a
viewport rect under the one continuous mount?*

**Answer: yes, through an EXISTING seam, with zero core edits.** The route is
`createEditor({ decorations })` — a pass-through to view-dom's own `decorations` option, whose
doc comment already names this exact case ("comment-thread highlights keyed off live mark
state, which isn't expressible as a per-blockType plain-text tokenizer"). Anchors paint spans;
the rail measures a **span**, never a collapsed Range — row 16's discipline, inherited free.

Method: real Chromium (Playwright), a bare page mounting `createEditor({ showBlock:
isBodyBlock, decorations })` over each record, with a **negative control** — the same page,
same records, `decorations` omitted — in the same run.

| | homepage COPY | thesis COPY |
|---|---|---|
| replica | `txns=177 · atoms=12925 · markOps=158` | `txns=53 · atoms=248 · markOps=3` |
| live threads | 26 | 3 (filed by `zettel comment`) |
| anchors → measurable box at mount | **25/26** | **3/3** |
| control arm (no `decorations`) | **0/26** | **0/3** |
| after real typing / real mouse range-delete | 25/26 · 25/26 | 3/3 · 3/3 |
| mount | 80ms (58ms without decorations) | 4ms |
| measuring every anchor | **0.3ms** | 0.1ms |

**Replica honesty:** both are COPIES; the live record was never written. The homepage copy's
`txns=177` INCLUDES the ~18 txn files uncommitted in Julian's worktree, so it is not the
committed replica and no digest is quoted for it — it was used as the largest available real
record, not as a claim about record state.

Four findings, now constraints (Julian: "no debate"):

- **F1 — multi-span is the norm.** 19 of 26 anchors paint as *several adjacent* spans (max
  **11**), because other marks split the run. **Indicator geometry and hit-area are the UNION
  of a thread's spans.** Anything assuming one element is wrong on 73% of the real record.
  (Row 12 saw this for gloss hover; measured here for anchors, at scale.)
- **F2 — orphans are zero-width, not null.** `readThreads` resolves a dead anchor to its
  **collapse point**, never `null`: the record's specimen is thread `379.anVsaWFu`, anchor
  `{from:1125, to:1125}`, `anchorText:""`. **The orphan predicate is `to === from`.** A
  zero-width decoration paints nothing, which is why that thread is the 1 in 25/26 rather
  than a failure.
- **F3 — measurement rides the commit turn.** An immediate re-measure after a commit equals
  the post-frame re-measure; mount re-renders synchronously. **No rAF dance.**
- **F4 — identity must ride in the class name.** There is still no attribute channel from a
  `Decoration` through view-dom (`Decoration = {from, to, className}`, row 12's finding,
  unchanged). Keying paint by array index is unsafe: `readThreads` order is **not stable**
  across an edit (proven the hard way in the probe's first run).

**Verdict: M2 is mostly porting.** The geometry the quarry rule warned about (`data-pos`,
region editors) is genuinely gone, but nothing needs to replace it — the decoration seam
sidesteps position→DOM mapping entirely.

### 3.1 Known non-issues (probe artifacts — do NOT rediscover these as bugs)

Both were produced by the probe harness, not by the product. Named here because each looks
exactly like a defect from a test file:

- **Synthetic `beforeinput` inverts an anchor.** A dispatched `InputEvent` reports no
  `getTargetRanges()`, so mount takes its **±1 synthesis arm** (the same arm
  `marginalia-invisible.test.ts` documents). Through it, a thread's anchor resolved to
  `{from:174, to:125}` — inverted. **Real keystrokes never reproduced it.** A test that drives
  editing by dispatching `beforeinput` is testing the degraded path; drive real input for any
  gate that claims something about anchor tracking.
- **Headless Chromium scrambles click→End→type.** Characters land reversed. This is the known
  Home/End quirk under `navigator.webdriver`, not an editor defect. Typing *inside* an anchor
  decoration was hand-checked separately in both records and is clean — that one would have
  been a shipping defect, so it was isolated rather than assumed.

## 4. Architecture

### 4.1 What already exists (the quarry, and the parts that are not quarry at all)

Ready to use as-is, no port:

- `@zettel/marginalia`: `readThreads(doc)` → `Thread[]` (`handle`, `resolved`, `deleted`,
  `replies`, `anchor`, `anchorText`); `buildComment` / `buildReply(Rich)` / `buildResolve` /
  `buildRetractThread`; `isBodyBlock`; **`layoutRail(cards, gap)`** — the greedy packing pass,
  already a package, already pure, already tested; `blockToHtml` for reply bodies.
- `Client` (`tools/collab-proto/src/client-core.ts`): `comment()`, `reply()`, `resolve()`,
  `retract*()` — each mints through the Store's own counting allocator and returns a txn file
  to POST. **The whole write side exists.**
- `@zettel/editor`: `selectionOffsets()` (live Selection → `[from,to)` model offsets — the
  production path item 2 needs), `decorations` pass-through, `applyExternal`, `onCommit`.
- newsprint itself: the butler transport, the undelivered/drain queue with its visible failure
  banner, the commit scheduler, the seat allocator.

Genuine quarry (port with judgement, expect to rewrite): `tools/homepage/web/panel.ts`
(thread rendering), `rail.ts` (`buildSlip`; its `anchorTop` is **superseded** by F1's union
rule), `selection-actions.ts` + `selection-affordance.ts` (the mouseup affordance, whose
`[data-pos]` lookups do not exist here).

### 4.2 New modules (small, one purpose each)

| module | purpose | pure? |
|---|---|---|
| `tools/newsprint/web/threads.ts` | `readThreads` → the three states (open / resolved / orphaned via F2) + the `Decoration[]` for open, anchored threads | pure |
| `tools/newsprint/web/thread-class.ts` | the class-name identity channel (§ 4.3): `classFor(handle)`, `selectorFor(handle)`, `handleFromClass(token)` | pure |
| `tools/newsprint/web/rail.ts` | union-rect measurement per thread + `layoutRail` call + indicator elements | DOM, thin |
| `tools/newsprint/web/pane.ts` | Study pane: header, excerpt, replies list, lifecycle actions | DOM |
| `tools/newsprint/web/composer.ts` | draft-then-submit, shape (b): built ONCE, never rebuilt | DOM |
| `tools/newsprint/web/selection-comment.ts` | mouseup affordance → `selectionOffsets()` → `client.comment` | DOM, thin |

Everything that can be decided without the DOM is decided in a pure function, because the
untestable-call-site trap (row 9) is how a fix passes 83 tests while reintroducing its bug.

### 4.3 The identity channel (Julian's pin 2) — and why it is boring

`Decoration` carries only `className`, so a thread's identity travels **in the class token**.
The encoding must be reversible, collision-free, and boring.

**The grammar makes it boring.** A thread handle is an ADR-014 position id:
`` `${counter}.${toBase64Url(agent)}` `` (`packages/model/src/ids.ts:97`). So a handle is
`[0-9]+` `.` `[A-Za-z0-9_-]+` — **base64url**, which is why a seat's slash (`cc/m2-probe`)
never survives into the handle at all, and why the **dot is the only hostile character**.
Whitespace — the one character that would break the selector below — is unrepresentable in a
handle by construction.

Therefore:

- **Paint:** `className = "zthread zthread-<handle>"` — the handle **verbatim**, dot and all.
  The generic `zthread` class carries every style rule; the per-thread token is identity only.
- **Select:** `[class~="zthread-<handle>"]` — attribute *word* matching, which needs no CSS
  escaping and never meets the `.379\.anVsaWFu` problem. **A `.`-form selector is banned in
  this surface**, and the ban is gated, not merely written down.
- **Reverse:** strip the `zthread-` prefix; `parsePositionId` validates. Collision-free
  because handles are unique position ids.

**Gate (Julian's pin 2, as specified):** a thread whose **handle contains a dot** and whose
**seat contains a slash** is painted, clicked, and resolved *through the class-name channel* —
one test, end to end, so the encoding is proven by use rather than by inspection. Mutation:
replacing `selectorFor` with naive `"." + handle` interpolation must fail it, and only it.

### 4.4 Data flow

**Read / paint (every render):**

```
client.doc ──readThreads──▶ threads.ts ──▶ Decoration[]  (open + anchored only, to > from)
                                    └────▶ ThreadState[] (open | resolved | orphaned)
createEditor({ decorations }) ──▶ project() ──▶ <span class="zthread zthread-<handle>">
```

**Measure / place (after each render, in the commit turn — F3):**

```
for each open thread: querySelectorAll(selectorFor(handle))
      ──▶ union of client rects (F1) ──▶ {anchorY: unionTop, height}
      ──▶ layoutRail(cards, gap) ──▶ indicator y  (active card pins to its exact anchorY)
```

**Write (all three verbs, one path):**

```
client.comment(from,to) | client.reply(handle, text) | client.resolve(handle)
      ──▶ TxnFile ──▶ post()            (the existing undelivered/drain queue + banner)
                └───▶ editor.applyExternal(txnOf(...))   ← keeps the mount's doc in step
```

**The allocator hazard, and why `applyExternal` is load-bearing here.** Under M1 only the
editor minted ids for the seat; under M2 the **Client mints too** (thread islands, reply
blocks, mark ids). Two allocators, one seat, is exactly the collision class M1's
`seatAllocator` exists to prevent. `applyExternal` advances the session allocator's clock via
`alloc.observe` (`packages/view-dom/src/mount.ts:114`), which closes it — **provided every
client-minted txn is routed through `applyExternal`**. That is a property, so it gets a gate
(G6), not a comment.

### 4.5 The rail, the pane, and the three states

Julian's ruling is **(b)**: open threads in the rail; resolved and orphaned in a quiet
end-of-rail group, one collapsed line reading **`3 resolved · 1 orphaned`**.

**Pin 1 — the word is "orphaned", not "detached".** Julian published *"they orphan, not
vanish"* (`docs/discourse.md:220`, `[JK, published]`; the campaign thread is quoted at
`:180`). The surface speaks the discourse's words. `detached`, `dead`, `lost` and `broken` do
not appear in user-visible text; a gate asserts the rendered string.

Why (b) and not the others, recorded so a later session does not re-open it: **(a)** (open
only) re-commits the `marginalia-invisible` sin as a UX choice — resolution becomes a
disappearing act, and deleting a sentence silently vanishes the conversation about it at the
moment it is most worth seeing. **(c)** (orphan pinned near its old collapse point) lies more
subtly — an orphan **has no location**, so pinning invents geometry the record does not hold.
F2 seals it structurally: a collapsed anchor paints nothing, so the end-of-rail group is not
merely the honest home for orphans, it is the **only** one the decoration seam offers.

**The group EXPANDS (Julian's ruling, 2026-07-31), and this is item 6's floor, not its next
inch.** Item 6 was boarded as orphan *cards*, not an orphan *count*: a line reading
`1 orphaned` that cannot open is the `marginalia-invisible` sin at one remove — the surface
admits the record holds something and still will not show it, and **a locked door with an
honest label is still a locked door**. For orphans the public claim is *they orphan, not
vanish*; a count-only rail is a vanishing with a headstone.

Bounded so it stays cheap: a **flat list** under the group line, house fade, dimming as the
only per-state treatment, **no pagination, no reordering cleverness**. Each entry opens in the
pane exactly as any thread does. Resolved entries open with **Reopen** available — expansion
is what makes D2 coherent, and it is "a surface must not show a state it cannot leave"
completing itself.

State derivation, all from `readThreads`:

| state | predicate | rail |
|---|---|---|
| open | `!resolved && anchor.to > anchor.from` | indicator at the union top |
| orphaned | `anchor.to === anchor.from` (F2) | group, expandable |
| resolved | `resolved` | group, expandable |
| retracted | `deleted` | absent (default `readThreads` already hides it) |

**The counts are PROPERTY counts, not a partition — and the record forces the distinction.**
A thread can be both: the specimen this milestone is gated on, `379.anVsaWFu`, is **resolved
AND orphaned** (`zettel read --comments` prints it as `● [resolved] "(deleted)"`, and it is
the copy's *only* orphan). Under a partition with resolved winning, that record's line would
read `… · 0 orphaned` while an orphan sat in the list — the exact lie of omission the ruling
exists to prevent. So: **a thread that is both is listed ONCE and counted in BOTH numbers.**
Gate G11 pins it; the mutation is making the classification a partition, which drops the
orphan count to zero and goes red.

**The orphan's pane view (Julian's pin) — and the fact that decides it.** An orphaned thread
must show something *true* about what its anchor pointed at: the island's stored excerpt if
the record holds one, otherwise an honest sentence — **never a fabricated location, never
silence**. The record holds none: `CommentProps` is `{resolved, resolvedBy, reactions}`
(`packages/island-comment/src/index.ts:42`) and `buildComment` files the island with
`emptyBody()` and no excerpt. So in M2 the sentence is not a fallback, it is **the** path —
*"the text this thread pointed at was deleted"* — and it is consistent with what the CLI
already says in the same situation (`(deleted)`), so the two readers of one record do not
contradict each other. Storing an excerpt at creation time would change this; it is **boarded,
not absorbed** (§ 11).

### 4.6 The composer (P3 — load-bearing, not a preference)

Shape **(b)**, per row 15: the composer subtree is **built once and never rebuilt**. Renders
reconcile the replies list *around* it. The failure this prevents was observed in the wild on
the homepage (2026-07-26): a render landed mid-compose and the node holding a half-typed
draft was replaced — the draft was simply gone. Shape (a) (refocus after rebuild) would not
have saved the text.

Two properties, both gated (G5): **a remote txn arriving mid-compose does not touch the
draft**, and **after Send the caret is still in the composer** and the next keystroke lands as
text. Draft text lives in the DOM node, not in re-derived state; "only Send enters the record"
(the v3 mockup's own words) is the whole contract — no keystroke of a draft is ever written.

## 5. Decisions taken (flagged for Julian's review)

- **D1 — the pane occupies the gutter; the rail hides while it is open.** The reading measure
  does not reflow when a thread opens (reflowing the text under the reader to show a comment
  about that text is its own small betrayal), and the open thread's anchor stays highlighted
  in the column so the connection survives the rail's disappearance. The v3 mockup's
  side-by-side `.page` + `.pane` frame is the eventual authority and this is compatible with
  it; what is deliberately NOT adopted from the mockup in M2 is the modebar (one mode only),
  reactions chips, and presence.
- **D2 — reopen rides along with resolve if it is free.** `buildResolve` hardcodes
  `setResolved(..., true)` (`comments.ts:136`), so reopening needs a sibling builder and
  nothing else. Item 5 says "open/resolved", a lifecycle rather than a one-way door, and a
  surface must not show a state it cannot leave. If it costs more than that sibling + its
  gate, it boards instead.
- **D3 — retract is NOT in M2.** Item 5 says it "rides along only if free"; it is not free —
  `buildRetractThread` retires the anchor mark by name (ADR 019) and the re-anchoring failure
  class it lives in wants its own gates. Boarded (§ 11).

## 6. Error handling

The surface already has the right shape for failure and M2 must not weaken it:

- **A refused or undeliverable write is kept, shown, and retried** — the existing
  `undelivered`/`drain` queue and its banner. Thread writes join that queue; they are not a
  second, quieter path. A comment that did not reach the record must never look filed.
- **A read failure is not an alarm** (unchanged): the banner means exactly one thing — "the
  record does not have what you typed".
- **A thread whose anchor cannot be measured** (zero-width, or a block scrolled out of the
  rendered DOM) does not throw and does not get a guessed position: it is orphaned-or-hidden
  by the same predicate table, never by a `catch`.
- **A handle that fails `parsePositionId`** (a foreign or malformed token arriving from the
  record) is skipped with a warning, matching the loader's quarantine posture — one bad
  thread must not cost the reader the other 25.

## 7. Gates

House rules apply to every one: **red-first, then mutation** (delete the line the gate claims
to guard), **prove the fixture before the property**, and **characterization baselines come
from the pre-change implementation**.

| # | gate | env | notes |
|---|---|---|---|
| G1 | **the inversion of `marginalia-invisible`** — a commented record renders a visible, clickable indicator per open thread | jsdom | **Must be proven RED against current newsprint first** (P2). The existing hiding tests stay green, unchanged: the region is still not body text. |
| G2 | class-name identity: dot-handle + slash-seat painted → selected → resolved | jsdom | Pin 2. Mutation: naive `"."+handle` selector fails this and only this. |
| G3 | union geometry: a multi-span anchor's indicator top = min top of its spans | **Chromium** | F1. jsdom is structurally blind here (rows 12/16/17) — a jsdom pin would pass for both the broken and fixed forms. |
| G4 | orphan honesty: `to === from` ⇒ no decoration, thread in the group, line reads `N resolved · N orphaned` | jsdom | F2 + Pin 1 (the *word* is asserted). Fixture proven first: assert the record really holds a collapsed anchor. |
| G5 | composer: (i) remote txn mid-compose leaves the draft intact; (ii) caret stays in the composer after Send | jsdom + **Chromium** | P3. (ii) needs a real browser to mean anything. |
| G6 | allocator: mint a thread, then type ⇒ no duplicate position ids under the seat; a reload re-derives the same doc | node | § 4.4. Mutation: drop the `applyExternal` call ⇒ red. |
| G7 | selection → comment: `anchorText` equals exactly the selected string | Chromium | Item 2. Guards off-by-one at both anchor ends. |
| G8 | resolve: a resolved thread leaves the open rail, appears in the group, and the record shows `resolved:true` | jsdom | Item 5. |
| G10 | **the specimen, end to end**: expand the group on the real record, open `379.anVsaWFu`, read its whole conversation, and see the honest deleted-anchor sentence — no invented location, no silence | jsdom over a record COPY | Julian's pin. Fixture proven first: assert the copy really holds a collapsed anchor for that handle. Note it is a **resolved** orphan — a gate written to find it under "orphaned only" would fail for the wrong reason. |
| G11 | a thread that is both resolved and orphaned is listed ONCE and counted in BOTH numbers | jsdom | § 4.5. Mutation: classify as a partition ⇒ the orphan count drops to 0 ⇒ red. |
| G9 | the record is never edited by the surface: no txn file is written except through `Client` | node | The livenessId rule, held. |

**Suites that must stay green, unchanged:** homepage golden (byte-identical),
`tools/homepage/**` untouched (`git diff --stat` empty), packages, zettel-cli, butler,
collab-proto, and every existing newsprint test — including all eight of
`marginalia-invisible.test.ts`'s, which keep their meaning: the comment REGION is still not
body text, and hiding the region is not the same claim as hiding the conversation.

**Every gate runs in a script that CI invokes** — `scripts/test-files-are-reachable.test.ts`
(M1.5) is the class gate that makes "a test file nobody runs" fail loudly; a Chromium gate
added outside `playwright.config.ts`'s projects would be exactly that failure.

## 8. Acceptance (P4) — one lived scene

Two terminals and a browser, against a **copy** of a real record (the live homepage record is
retired; `thesis.zettel` is the document):

1. Julian opens a thread on a sentence in the editor (selection → Comment).
2. He summons an agent into it with `zettel summon`, pasting the printed line.
3. The agent replies **via the CLI** (`zettel reply`).
4. The reply lands in the pane over SSE **while Julian has a half-typed draft in the
   composer** — and the draft survives.
5. He resolves the thread; it leaves the rail for the group line.

That single scene exercises all six items, and is exactly what walk 2 could not do.

**Correction carried from row 26, so acceptance is not written against a fiction:** the summon
pointer does **not** yet carry row 20's liveness manners. `buildPointer` emits four manners
and no liveness clause (`tools/zettel-cli/src/summon.ts:99`); the lane doc's M3 section records
Julian's ruling, the code does not implement it. **Acceptance quotes the pointer as it ships**,
and the liveness manner stays row 20's work (§ 11).

## 9. What "done" looks like

The editor door is open: a human can see, open, answer, and resolve a thread without leaving
the page, and a thread whose sentence died still says so. Nothing in M2 touches the model, the
CLI's verbs, or the homepage.

## 10. Sequencing sketch (the plan will refine this)

Row 25 (the two pre-existing `tsc` errors) is the round's **warm-up and lands first**. Then:
threads.ts + thread-class.ts (pure, G2/G4) → decorations wired into newsprint's mount (G1, red
first) → rail measurement + `layoutRail` (G3) → pane (Study) → composer (G5) → selection →
comment (G7) → resolve + the group line (G8) → the allocator gate (G6) → acceptance.

## 11. Boarded, not absorbed (P5)

- **Row 20 — the pointer's liveness manner.** Unimplemented; named in § 8.
- **Retract in the editor (D3).** Not free; wants the re-anchoring gates ADR 019 established.
- **Reopen (D2), if it turns out not to be free.**
- **Storing an anchor excerpt on the thread island at creation time.** It would let an orphan
  show the words it was about rather than a sentence about their absence. It is a record-shape
  change (`CommentProps`), so it is a slice, not a ride-along.

## 12. Review — settled

1. **D1** — accepted (pane over the gutter, no reflow).
2. **D2** — accepted (reopen rides along if free; expansion is what makes it reachable).
3. **D3** — accepted; retract boarded, with the re-anchoring gates left to ADR 019's territory.
4. **The group line is clickable, in M2** — Julian's ruling, § 4.5: the expansion is item 6's
   floor, not scope beyond it.

Nothing is open. The plan follows.
