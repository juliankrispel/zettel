# Project C — Marginalia: gloss + comment on one shared surface

*Advisor-authored, 2026-07-25, from a design session with Julian. Successor to Project A
(gloss-as-island) and Project B (the homepage editing surface), and the first realization of
`docs/first-principles.md` entry 011 (the anchored marginal island — one mechanism, many
registers). Slice 1 of Project C — the gloss/comment composting cycle
(`docs/homepage-record-followups.md`, "For the Project C spec"); the cycle itself rides on top
as slice 2, named in § 7. Decisions already taken with Julian, not open for the brainstorm:
**two types, one shared surface** (not a `kind` prop — § 1); **the affordance matrix** (§ 2);
**mark resolution reconciles toward the model** (§ 5); **three independently-green landings**
(§ 6). Everything else is recommendation + named pins.*

## 0 · Where this sits

Project A made gloss a real model island; Project B put real in-place editing on the styled
homepage and made gloss/comment creation record-level (`buildGloss` is `buildComment`'s shape).
Comments v2 (merged: reactions, deletion, rich replies, the panel) built the *reading and
writing at length* surface — but only on the collab-proto **seam-demo** page, a prototype
consumer. The homepage — the actual product editing flow — has a v1 comment rail
(`paintComments`/`renderRail`) and gloss creation, but none of Comments v2's depth.

This slice closes that gap **and** unifies the two annotation types onto one surface, so the
homepage editor flow gains comments-at-length and glosses side by side, each in its own
register. It does **not** build the composting cycle (promote-to-gloss); that is slice 2.

## 1 · The principle: two types, one shape, the type name *is* the publish boundary

Gloss and comment converged (deliberately, entry 011) on one shape: an anchor mark valued with
a handle → an island with a body slot, resident in marginalia. What distinguishes them is not
structure but **audience, encoded as the type name**: **comments address collaborators and
never publish; glosses address readers and always publish.**

Folding them into one type with an `audience`/`kind` prop is **rejected as a matter of
principle, not preference**: it would hang the publish boundary — workshop chatter vs the work —
on a per-annotation flag, one typo away from shipping private discussion to readers. The type is
the interpretation's first word. Two island types (`@zettel/island-comment`,
`@zettel/island-gloss`) stay distinct in the model; they *share the surface*.

The family has future members named but not built here (footnotes, suggestions) — the shared
shape is what makes them cheap.

## 2 · The affordance matrix — the publish boundary rendered as UI truth

The two types stay distinct on the shared surface through what each *affords*. This table is
the specification of that distinction:

| | reply | react | resolve | retract | edit body |
|---|:--:|:--:|:--:|:--:|:--:|
| **comment** | ✓ | ✓ | ✓ | ✓ | — |
| **gloss** | — | — | — | ✓ | ✓ |

- **A gloss has no reply affordance, ever.** Whatever lives in a gloss body **is** the gloss —
  the default reading renders it (it publishes). Discussion *about* a gloss is a **comment
  anchored to a range inside the gloss body** (positions exist there since Project A); it lives
  in the rail, invisible to readers. Inserting a reply into a gloss body would publish workshop
  chatter — forbidden by construction, enforced by the absence of the affordance.
- **No reactions on glosses in v1** (a reaction is a claim about a seat addressed to
  collaborators; glosses address readers). Deferred, not forbidden.
- **A gloss's body is directly editable** (Project B's region-editor mechanism over the body
  slot); a comment's body is a thread of replies, not edited in place.
- **Both retract** (tombstone; recoverable under showDeleted — Comments v2's deletion slice).

Creation forks at the moment of writing: the two existing affordances (`commentBtn`,
`glossBtn`) stay — the register differs *when you write*, so the fork belongs there, never
buried in a post-hoc toggle.

## 3 · The shared home: `@zettel/marginalia`

The homepage importing collab-proto's `layoutRail` was incubation, not architecture. The shared
surface is a **library**, and the repo taxonomy is firm — `packages/` are libraries,
`tools/` are runnable apps. The consumer list proves it is not a two-app affair: the homepage,
the seam-demo, the CLI's comment/thread verbs, and (board task 4) `tools/agent-client`, which
will need `readThreads`/`summarizeReactions` **headlessly** to answer comments at all. A surface
agents consume without a DOM must not live under either app, nor under `tools/`.

**`@zettel/marginalia`** (new package) holds the **DOM-free** shared helpers:
- `readThreads` + the `Thread`/`Reply`/`ReplyBlock`/`ReplyMarkSpan` read model (today
  `tools/collab-proto/src/comments.ts`).
- the plain `build*` ops (`buildComment`, `buildReply`, `buildResolve`, `buildReact`,
  `buildRetractThread`, `buildRetractReply`) and the `COMMENT_MARK` constant.
- `layoutRail` + `Card`/`Placed` (today `tools/collab-proto/src/layout.ts`).
- `blockToHtml` + the escaping (today `tools/collab-proto/src/reply-render.ts`).
- an **affordance-matrix helper** (`affordances(type) → { reply, react, resolve, retract, editBody }`)
  so both surfaces render the matrix from one source of truth rather than re-deciding it.

**This is a pure move, zero behaviour change.** Tests move with their code. The proof it stayed
green: the publish golden gate and Comments v2's §6 panel gates, both unchanged.

**Known import-graph seam (the reason "start with one package" was the right fallback):**
`buildReplyRich` depends on `md-import`'s `parseInline`, a `tools/` module a `packages/` library
cannot import. The plan resolves this at the extraction seam — inject the parser, or keep the
markdown-aware wrapper at the callsite (CLI/composer) while the plain builders move — rather than
drag `md-import` into the package. The **named follow-up** (not this slice): package the
markdown subset, then relocate each island's domain logic to its own island package
(`readThreads`/`buildComment` → `@zettel/island-comment`, `buildGloss` → `@zettel/island-gloss`;
`summarizeReactions` already lives in `@zettel/island-comment`). `@zettel/marginalia` would then
hold only the genuinely cross-island pieces (`layoutRail`, `blockToHtml`, the affordance matrix)
— honest as "the shared surface", not a misc drawer. Starting with one package is correct; the
finer split waits on the parser package.

**Not moved this slice:** `collab-proto/src` keeps `Client`/`txn-io`/`doc-dir` — that is the
headless-Store slice's territory (board task 3). This slice does not pre-empt it by relocating
the collaboration core.

## 4 · The surface: one rail, one panel, styled by type

The homepage gains Comments v2's depth, reading through `@zettel/marginalia`:

- **One rail, styled by type.** `renderRail` already lays out annotation cards via `layoutRail`;
  it now renders both `comment-thread` and `gloss` islands, with type-distinct styling (comment
  vs gloss visual language). The rail queries `readThreads` (comments) and the gloss reader
  together; a small unifying read (`readMarginalia(doc) → Annotation[]` where `Annotation`
  carries `type`, handle, anchor, and the type's affordances) is the natural shared reader —
  proposed, to be pinned in the plan.
- **The panel** (Comments v2's drawer) comes to the homepage: an adjustable-width, independently
  scrollable overlay opened by clicking a card, rendering the full annotation — for a **comment**:
  anchor excerpt (orphan-card styled when the anchored text is gone), replies with attribution +
  claimed time + rich `blocks` via `blockToHtml`, the reaction chips + picker, resolve/retract;
  for a **gloss**: the anchor excerpt, the gloss body (edit-in-place), retract — **no reply row,
  no reaction picker** (§ 2). All panel state (open handle, width, scroll) is module-`let` UI
  state, never a record op (docket 007).
- **Highlighting stays the homepage's existing Custom Highlight API paint** (`paintComments`),
  not the seam-demo's decorations pass-through — the homepage's own mechanism, extended to paint
  gloss anchors too.
- The reaction picker is quiet and paper-toned, consistent with the gloss slips' visual
  language (Julian's amendment, `comments-v2-composer-amendments`).

The reply composer on the homepage is the plain input for this slice (the draft-then-submit
rich composer is Comments v2 slice 3c, tracked separately). Gloss-body editing rides Project B's
region editors over the gloss body slot.

## 5 · Mark reconciliation toward the model — the conditional gate

The homepage's `tools/homepage/src/record.ts` (`marksInRange`) resolves competing inline mark
ops by **seq-LWW** (last-in-`doc.markOps`); the model's `attributesAt` resolves by **id-order**
(`pidCompare`, ADR 012). Two readers disagreeing on which mark wins is **a convergence bug
wearing UI clothes.** The model's id-order semantics are canonical; the homepage's seq-LWW is a
local deviation. This slice migrates `record.ts` to the model's resolution.

The gate is a **differential test over the real record** (`site/homepage.zettel`): run both
resolvers over every mark range and compare. It has **two outcomes, both stated:**

1. **They agree everywhere.** Switch to the model's resolution; the published golden output is
   **byte-identical**; done — the migration was latent-bug-free (the seq-LWW deviation never
   actually changed a rendering on the real record).
2. **They disagree anywhere.** Then the homepage has been rendering some mark *wrong* by the
   canonical semantics, and fixing it **necessarily changes rendered bytes** — the golden gate
   **cannot** stay byte-identical through the switch. In this case: the disagreements are
   **surfaced to Julian as findings** — which marks, which text, both readings shown — and the
   golden is **re-blessed as a deliberate republish**, by hand, with the diff reviewed. The
   golden is **never silently regenerated to make the gate pass**: a golden gate you re-bless
   quietly is no gate at all.

The **dateline is untouched** by any republish machinery — Julian's hand alone (Pin 7, standing).

This landing is **last and isolated** (§ 6) precisely because its outcome is not known until the
differential runs against the real record — so it must not hold the rest of the surface hostage.

## 6 · Three independently-green landings

One spec, but the plan lands in three stages, each green on main on its own:

1. **`@zettel/marginalia` extraction** — the pure move (§ 3). Gates: the moved unit tests, the
   publish golden gate, and the §6 panel gates all green, proving zero behaviour change. This
   landing alone **unblocks the CLI and `agent-client` consumers early** — they get a real
   library instead of reaching into a prototype.
2. **The panel port + affordance matrix on the homepage** (§ 2, § 4). Gates: the homepage
   renders both types on one rail + panel with the correct affordances; the golden gate stays
   green (overlay chrome only); jsdom tests for the rail/panel; the affordance matrix enforced.
3. **The mark migration** (§ 5) — last, isolated, behind its differential. If it surfaces
   findings and stalls on Julian's review, **the unified surface is already shipped** rather than
   hostage to a convergence question.

## 7 · Out of scope — slice 2 (Project C part 2), named

The **composting cycle** (`homepage-record-followups.md` items 1–3), built once the surface is
unified:
- **Promote-to-gloss**: a command birthing a new gloss island whose body starts from a comment
  thread's content (edited into the editorial register); the source thread stays in the record,
  resolved; the gloss carries the thread's handle as a provenance prop. Precedent: slip 24, by
  hand.
- **Gloss-body comments**: the reader-invisible discussion *about* a gloss — a comment anchored
  to a range inside the gloss body (§ 2). The surface already supports it once comments render on
  the homepage; slice 2 makes the anchoring-inside-a-body flow first-class.
- **The cycle, named**: comment on text → discussion → promote to gloss → comment on the gloss →
  discussion → gloss revised. Conversation is always comment-typed and never publishes; content
  is always gloss-typed and always publishes.

Also out of scope: reactions on glosses (deferred, not forbidden — § 2); the rich draft-then-
submit composer (Comments v2 slice 3c); footnotes/suggestions (future family members, entry
011); packaging the markdown subset + the island-ward relocation of domain logic (§ 3
follow-up); relocating the collaboration core out of `collab-proto/src` (board task 3).

## 8 · Gates (the whole slice)

- **Extraction (landing 1):** moved unit tests green in `@zettel/marginalia`; publish golden gate
  (28 tests) byte-identical; §6 panel gates green; a grep/import gate that no consumer reaches
  into `collab-proto/src` for a moved helper.
- **Surface (landing 2):** the homepage rail + panel render both `comment-thread` and `gloss`
  islands with type-correct affordances (a gloss card/panel exposes edit-body + retract, and
  **no reply row, no reaction picker** — asserted); panel state never enters a transaction; the
  golden gate stays green (overlay chrome).
- **Mark migration (landing 3):** the differential test over `site/homepage.zettel` runs both
  resolvers and reports agreement or the exact disagreements; on agreement the golden is
  byte-identical; on disagreement the findings are surfaced and the golden is re-blessed by hand
  as a reviewed republish (never silently); the dateline is untouched throughout.
- **Cross-cutting:** append-only record (git diff shows only added txn files for any creation);
  everything consumable headlessly (no DOM in `@zettel/marginalia`).
