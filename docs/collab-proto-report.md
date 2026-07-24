# Sneakernet collaboration prototype — parallel-track report

*Second-track (additive) work for the sneakernet collaboration prototype, built on branch
`collab-proto` off `main`. The operator holds the core serialization slice on `main`; this track
touched no existing `packages/**` code, no existing tests, and no `docs/decisions/**` or
`docs/superpowers/**`.*

## Summary

All four deliverables are complete and green.

| # | Deliverable | Location | Tests | Status |
|---|---|---|---|---|
| 1 | File butler | `tools/butler/` | 12 (`node --test`) | ✅ |
| 2 | Margin-rail layout | `tools/collab-proto/` | 12 (`node --test`) | ✅ |
| 3 | Markdown importer | `tools/md-import/` | 16 (`node --test`) | ✅ |
| 4 | Comment island (stretch) | `packages/island-comment/` | 9 (`vitest`) | ✅ |

Deliverables 1–3 are **standalone** (outside the pnpm workspace), TypeScript, **zero dependencies** —
they run directly under Node ≥ 22.18 via native TypeScript type-stripping (`node --test`, `node src/…`).
Deliverable 4 is a workspace package; the full workspace suite runs **655 passing / 6 skipped, 0
failing**, and `tsc -b` is clean across the whole solution.

## What was built

### 1 · The file butler — `tools/butler/`

A ~200-line node server with no opinions. It serves a doc directory (`base.json` + `txns/**.json`)
and accepts append-only txn writes. Endpoints:

- `GET /doc` → `{ base, txns: [{name, content}, …] }`, txns ordered by name; `404` if `base.json`
  absent.
- `GET /txns?since=<name>` → txn files whose name sorts after `<name>` (omit `since` for all).
- `POST /txn?name=<agent>.<range>.json` → append-only write of the raw body; `201` success,
  **`409` on any overwrite**, `400` for a malformed / path-escaping name.
- `GET /events` → SSE, emitting `event: txn` / `data: <name>` on an `fs` watcher.

**The one design rule (in the README):** it never reads an edit. `GET` responses splice on-disk
file **bytes verbatim** into the envelope (the bytes are valid JSON, so the envelope stays valid
without ever parsing content); `POST` writes the request body verbatim. Swap `fs` for a socket and
the trust model is unchanged.

Tests (integration, against real tmp dirs): `/doc` bundling + ordering, missing base, append,
verbatim-bytes, reject-overwrite (409), filename validation + traversal rejection, `since`-filtering,
SSE emission on a new file, agent-namespaced (`advisor/…`) names.

### 2 · The margin-rail layout — `tools/collab-proto/src/layout.ts`

`layoutRail(cards, gap)` — a pure, DOM-free projection of comment-card anchors into
non-overlapping y-positions (spec §6):

- **Greedy pass:** `y[i] = max(anchorY[i], y[i-1] + height[i-1] + gap)`.
- **Active pin:** the (at most one) `active` card is fixed exactly at its `anchorY`; cards below
  relax downward, cards above relax upward (reverse greedy) — both directions yield.

The tests are the deliverable: overlap push-down, cascade, active pin with both-direction
relaxation, active-at-edges, reflow on height change, single card, empty input, two cards sharing an
anchorY, and input purity (no mutation).

### 3 · The markdown importer — `tools/md-import/`

CLI `md-import <file.md> [--agent <id>] [--out <path>]` → ADR-015 v1 canonical document JSON
(stdout or a file). Builds the JSON **by hand** — no `@zettel/model` runtime. A dependency-free
CommonMark-subset parser (`markdown.ts`) → a layout pass (`import.ts`) that mints every id
`{agent, counter}` from one sequential counter space (mark-op ids share it) and computes anchors
exactly as the model's `addMark` would. Canonicalized by a standalone `canonical-json.ts` kept
byte-compatible with the model's (sorted keys, `markOps` by id, no `undefined`/`NaN`).

Mapping: headings → `marker "heading"` (`attrs.level`); paragraphs → `"paragraph"`; blockquotes →
`"blockquote"`; lists → a `"list"` container (`attrs.ordered`) with `parent`-linked `"list-item"`
markers, nested lists parented under their enclosing item (respects the projection's containment
rules); code fences → `"code"` (`attrs.lang`), verbatim; `**bold**`/`*italic*`/`***both***` →
expanding `bold`/`italic` mark ops; `[t](href)` → non-expanding `link` op with `value`;
`` `code` `` → a `code` op.

Tests: exact tiny-input structure with **hand-verified anchors**, a golden file (`rich.md` →
`rich.json`: link + nested list + code fence), canonical-fixpoint (`canonicalJson(parse(out)) ===
out`), determinism, markOp id ordering, shared-counter-space, the inline parser (incl. intra-word
underscore safety), and a smoke import of a **copy** of `docs/first-principles.md` (112 runs, 39
mark ops, valid v1, canonical). Operational docs were not imported.

### 4 · Comment island (stretch) — `packages/island-comment/`

`@zettel/island-comment` — the third type through the frozen `defineIsland*` seam, mirroring
`packages/island-figure/`:

- **Model facet:** `applyChange` handling `{kind:"setResolved", id, value}` as an **LWW register** on
  `props.resolved`/`props.resolvedBy` — the highest op id wins, so concurrent resolves converge in
  any apply order (like table's fields). Unknown changes are identity (no throw). `fieldTouches:
  { setResolved: ["resolved","resolvedBy"] }`.
- **Projection facet:** `project` the single `body` slot, `liveSlots` → `[body]`, `corrections: () => []`.
- **View facet:** a minimal read-only `<div class="comment-thread">` fallback with **no `binding`** —
  no in-flow editing host, because the margin rail (deliverable 2) owns reply editing.
- Explicit `registerCommentIsland()`; constructor `commentThreadIsland(id, body)`; op builder
  `setResolved(...)`.

Tests (vitest): construction, LWW convergence (both apply orders → identical props), unknown-change
identity, the op builder, `fieldTouches`, projection facet, and a **zero-core gate** — a doc holding
a comment-thread projects through the *unmodified* core `project()` with its `body` slot rendered.

## How to run each tool

```sh
# 1 · butler (zero deps)
cd tools/butler && npm test
node src/index.ts <docDir> [port]           # PORT env overrides [port]

# 2 · layout (zero deps)
cd tools/collab-proto && npm test

# 3 · md-import (zero deps)
cd tools/md-import && npm test
node src/index.ts <file.md> --agent import/md [--out .zettel/base.json]

# 4 · island-comment (workspace)
pnpm --filter @zettel/island-comment test    # or: node_modules/.bin/vitest run packages/island-comment
tsc -b                                        # whole-solution typecheck, clean
```

All of `tools/**` is excluded from the root `vitest` (`include: packages/*/src/**/*.test.ts`) and the
root `tsc -b`, so the standalone tools never enter the operator's gates.

## Deviations from the specs (and why)

1. **`code` block as `markerType`, not a `blockType` mark op.** The projection derives a block's
   effective `blockType` from `attrs.blockType ?? markerType`, and `attrs.blockType` is a *mark*, not
   a marker field — so a marker-attribute "blockType" would be invisible to the projection. Emitting
   `markerType:"code"` surfaces as blockType `"code"` with zero extra ops, consistent with how the
   fixtures represent headings/list-items. The fence language rides `attrs.lang`. (The alternative —
   a `blockType` mark op over the marker, à la `turnInto` — is heavier and needs an extra anchor for
   no semantic gain here.)
2. **Importer mark-op ids are allocated after all position ids**, in document order (deterministic).
   The spec asked only for "the same counter space"; a single forward pass keeps output canonical and
   reproducible.
3. **`pnpm-workspace.yaml` was NOT edited** — its `packages/*` glob already includes
   `island-comment`. Only the root `tsconfig.json` needed the append (a `references` entry), so that
   was the single shared-file change (append-only, as permitted).
4. **Importer subset is deliberately narrow** (the docs' actual vocabulary): tight lists only; no
   tables, images, reference links, setext headings, or hard line breaks; inline HTML passes through
   as literal text; blockquotes flatten to one `"blockquote"` block.

## Environment notes / open questions

- **Lockfile not updated for `island-comment`.** Adding the package needs a `pnpm install` to enter
  `pnpm-lock.yaml`, but this environment's install hits a private CodeArtifact registry that returns
  `401` (expired auth) on any lockfile-updating resolution. All of the package's deps are
  `workspace:*` (already in the pnpm store), so I created its `node_modules/@zettel/*` symlinks
  manually (exactly what pnpm would) for local build/test — `tsc -b` and `vitest` both pass. **A
  normal `pnpm install` on a machine with registry access will regenerate the lockfile and symlinks;
  nothing in the source needs to change.** `pnpm-lock.yaml` itself was left untouched (not in the
  append-only allowlist).
- **No rebase was needed yet.** `origin/main` had not moved from the branch point (`2cb503d`) during
  this work; the operator's serialization slice was still on their branch. When it lands on `main`,
  rebase `collab-proto` onto it.
- **Follow-up unlocked by the serialization slice:** once `@zettel/model`'s `serialize`/`deserialize`
  is on `main`, add a round-trip test to `md-import` asserting `serialize(deserialize(out)) === out`
  against the real model — the strongest possible check that the importer's hand-built JSON is a true
  ADR-015 canonical document. (Anchors and canonical-fixpoint are already verified independently; the
  bytes match what `serialize` would produce by construction.)
- **Butler SSE + namespaced subdirs on Linux.** `fs.watch({recursive:true})` is reliable on macOS
  (where this was tested); on Linux, recursive watching of newly-created agent subdirectories
  (`txns/advisor/…`) is less consistent across kernels. For the prototype's two-agent macOS use this
  is fine; a production relay would watch per-subdir or poll.
- **Layout: leader lines vs proximity.** The layout function is decoupled from the paint/coupling
  decision (spec §6 leaves it to the demo); it emits positions only.

---

# Phase 2 — assembly

*The four Phase-1 pieces are now assembled into a working prototype: two agents (Julian in a
browser, the advisor via CLI) collaborating on a document through the butler, with comments.
Rebased onto the serialization slice (`main` `c2a69da` — `serialize`/`canonical-json`/ADR 015).
Whole-workspace `tsc -b` clean; full workspace suite 689 passing / 6 skipped.*

## What runs

| Piece | Location | Tests |
|---|---|---|
| File butler (+ CORS) | `tools/butler/` | 13 (`node --test`) |
| Margin-rail layout | `tools/collab-proto/src/layout.ts` | 12 (`node --test`) |
| Markdown importer (+ model cross-val gate) | `tools/md-import/` | 16 + 4 |
| Provisional txn I/O `tv:0` | `tools/collab-proto/src/txn-io.ts` | 8 (tsx) |
| Collaboration core (doc-dir / comments / client) | `tools/collab-proto/src/` | 6 (tsx) |
| **Proof gates** (through a real butler) | `tools/collab-proto/test/gates.test.ts` | **3** (tsx) |
| Browser client + margin rail | `tools/collab-proto/web/` | verified live in-browser |
| Advisor CLI | `tools/zettel-cli/` | 4 (tsx) |
| Comment island | `packages/island-comment/` | 9 (vitest) |

## Start the demo (three commands)

```sh
# 1 · butler — serve the seeded corpus (first-principles import) on :4321
cd tools/collab-proto && npm run seed          # writes demo/base.json (once)
node ../butler/src/index.ts demo 4321

# 2 · web — the browser playground on :5173 (Julian)
cd tools/collab-proto && npm run web           # open http://127.0.0.1:5173/?agent=julian

# 3 · CLI — the advisor, writing into the same directory the butler serves
cd tools/zettel-cli && node --import tsx src/index.ts read ../collab-proto/demo --comments
#   … comment / reply / resolve <dir> <handle> <text>  → Julian's rail updates live over SSE
```

Verified end-to-end in a real browser: Julian selects text → **Comment**; the advisor replies
through the butler; Julian's margin rail shows the reply attributed to `advisor/cli`, live via SSE.

## Editor-integration path (the fallback ladder)

**Outcome: rung 2 — a prototype-owned loop over model values.** Grounding first: `@zettel/editor`'s
`Editor` and view-dom's `MountHandle` expose `getDoc()` and `subscribe(listener)` (a bare change
notification) but **no way to (a) apply an external transaction** and **no way to (b) observe the
transaction a local edit produced**. A correct rung-3 (an additive `@zettel/editor` export) is
**impossible without also touching `mount` (view-dom)** — the transaction pipeline (`commit`) lives
there, and view-dom is not in the sanctioned escape hatch. So no `packages/**` code was modified
for this (island-comment aside).

Instead a **headless `Client` (`client-core.ts`) owns the doc and the transaction pipeline directly
over model values**: every local edit *is* a `Transaction` it produces (→ a txn file to POST), and
every remote txn file is integrated by replay. Both (a) and (b) fall out for free because the client
owns transactions. This also made the collaboration **testable without a DOM** — which is what let
the gates run headlessly. The browser page renders the projection itself (no `mount`); prose editing
is deliberately minimal (insertText + backspace — the operator's M3 input work is where real
contenteditable lives), and bold/italic marks aren't painted yet (only comment marks are). The real
contenteditable editor is a later swap-in once mount exposes a transaction seam — flagged because the
operator's barrier-lift slice touches that package next.

## ADR 015 ambiguity the cross-validation found (and how the importer conformed)

The Phase-1 report proposed a `serialize(deserialize(out)) === out` gate against the real model. It
**passed for `rich.md` but failed for `first-principles.md`** — a precise finding:

- **Run fragmentation is not pinned by the format.** ADR-015 v1 emits runs *as-stored*, and the
  store (`sumtree.ts`) splits any text run longer than `LEAF_TARGET` (**64**) positions into
  64-position pieces on load. The importer emitted one text run per block, so the model re-fragmented
  it on the round-trip — **identical atoms and ids, different run boundaries**. `rich.md`'s runs are
  all ≤64 chars (passes); `first-principles`'s long paragraphs are not (failed).
- **Consequence:** a *registry-independent writer cannot produce byte-canonical output without
  knowing `LEAF_TARGET`* — a store constant that is **not part of the frozen format**. This is exactly
  the gap ADR-015 **rule 6 (canonical run coalescing, currently *reserved*)** was written to close:
  with coalescing active, `serialize` would merge adjacent same-agent/consecutive-counter text runs,
  making run boundaries canonical regardless of storage fragmentation.
- **Conformed:** the importer now pre-splits text runs at the 64-position boundary (anchors/atoms
  unchanged), so `serialize(deserialize(out)) === out` holds for both fixtures, and our standalone
  stringifier is byte-identical to the model's. **Recommendation for the ADR:** either activate rule 6,
  or state that a canonical writer must mirror `LEAF_TARGET` (and treat that constant as part of the
  format's compatibility surface). Filed as the cross-validation gate `tools/md-import/test/crossval/`.

## Gate results (all green, through a real butler instance)

- **(a) Two-agent convergence through the transport** — on the first-principles corpus: two agents
  POST/GET through a live butler and converge; integrating the same files in any order yields
  byte-identical documents (the §3 property). ✅
- **(b) Comment-anchor survival** — a comment survives insertion around it *and deletion of the
  commented text itself*; the anchor still resolves (to the collapse point) and `layoutRail` still
  places its card. ✅
- **(c) `first-conversation`** — Julian comments, the advisor replies in the thread, Julian replies
  back, **all through the butler**; a fresh reader loads the conversation and every reply block
  carries the right author. ✅ *This is the prototype's whole point: the first recorded conversation
  held inside a Zettel document.*

## Design decisions & deviations (Phase 2)

- **Delivery-order = a Lamport clock.** Naive `(agent, counter)` replay ordering **violated
  causality** — the advisor's reply (agent sorts first) replayed *before* Julian's comment that
  created its thread, so the reply's path op targeted a not-yet-existent island and dropped. Fixed by
  a Lamport `seq` in the `tv:0` envelope; canonical order is `(seq, agent, from-counter)` — a
  deterministic total order that respects causality. This is the delivery-order reconciliation the
  §3 property needs; the model's `rebase` remains available for finer *concurrent* interleaving (not
  needed for convergence, only for causal sensibility).
- **`tv:0` transaction format is explicitly provisional** — not frozen, superseded by the operator's
  official txn-format slice (bold in `tools/collab-proto/README.md`). It reuses the model's exported
  `canonicalJson`/`serialize`/`deserialize` so island-run `Doc` slots in splice content never drift
  from ADR 015.
- **Butler gained permissive CORS + OPTIONS** so the cross-origin playground can reach it — the only
  change to a Phase-1 tool; the dumb-relay rule is untouched (it still never reads an edit).
- **Convergence via canonical-order *replay*, not operational rebase.** Simpler and sufficient for
  the gate (determinism); concurrent same-anchor inserts get a deterministic-but-not-necessarily-
  causal interleaving. A production merge would use the model's `rebase`.

## Open questions / for the operator

- **Transaction-seam in `@zettel/editor` (the real ask).** To use the *actual* contenteditable
  editor collaboratively, `mount` needs to (1) surface each committed transaction and (2) accept an
  external transaction (apply + rebase pending + reconcile). This is the smallest thing that would let
  the prototype drop its hand-rolled rendering for the real editor — and it lands in the package the
  barrier-lift slice already touches.
- **ADR 015 rule 6** — activate coalescing, or document `LEAF_TARGET` as format-compat surface (above).
- **Txn format** — `tv:0` wants a real ADR: envelope fields (is `seq` the right delivery primitive? a
  vector clock instead?), and whether wall-time-in-meta stays a pure claim.
- **`stat` as a longitudinal dataset** — `runsPer1000Atoms` is the fragmentation signal; worth
  logging across the corpus's life to watch whether convergence heals or worsens fragmentation (the
  trigger condition for rule 6).
- **Environment caveats (unchanged):** `pnpm install` still hits the private CodeArtifact registry
  (401) on any lockfile-updating resolve; the workspace-dep tools (`collab-proto`, `zettel-cli`,
  `md-import` cross-val) use manually-created `node_modules/@zettel/*` symlinks (what pnpm would make)
  for local build/test — a normal `pnpm install` elsewhere regenerates them. `pnpm-lock.yaml`
  untouched. Butler SSE recursive-watch of namespaced subdirs is reliable on macOS (tested), less so
  on some Linux kernels.

---

# Phase 3 — the homepage becomes a Zettel document

*`site/index.html` (~28 revisions of careful register) becomes a record; its design becomes a
bespoke projection; publishing becomes re-rendering. Branch `homepage-record`; new work in
`tools/homepage/` + `site/homepage.zettel/`. `site/index.html` is brought under version control as
the adoption-day golden reference. The **golden gate** —
`renderHomepage(extract(index.html)) ≡ index.html` under a zero-dep normalizer — is the arbiter of
done, and it is green.*

## The content / chrome split, as implemented

| | Where it lives | What |
|---|---|---|
| **Content** | the record (`site/homepage.zettel/base.json`, agent `import/html`) | h1, subtitle, dateline, abstract, **every paragraph** (prose, quiet lines, captions, board copy, footnotes, references), h2 headings (kind word + title), footer lines — each with its **inline marks**: gloss (slip text as the mark value), cite (ref id), xref, emphasis, links, footnote refs |
| **Derived** | computed by the renderer from the record | the **section numbers** (from the h2 blocks in document order) and the **contents block** — so numbering can never fall out of sync (this kills the renumbering-cascade class) |
| **Chrome** | the renderer's template (`tools/homepage/chrome.html`) | all CSS/JS, the section scaffolding, the figure holders + their drawing JS, both tables, the status board, the two code listings, the ornament, the gloss-card machinery |

The record is a real ADR-015 document (built with `@zettel/model`, serialised canonically), so the
existing stack serves it unchanged: **butler on `site/homepage.zettel/`, the web client, the CLI —
they already take a directory** (`node ../butler/src/index.ts ../../site/homepage.zettel`;
`zettel read ../../site/homepage.zettel --comments`). No new transport was needed.

### Extraction stats

`299 runs · 70 content blocks (12 section headings) · 58 mark ops · 23 glosses · 0 islands`.
Marks by type: gloss 21 + xref-gloss 2 (= **23**), cite 7, xref 11, emphasis 9 (2 `em` + 7 `em.kind`),
link 4 + booklink 2, fnref 2. Record 44 KB; chrome template 30 KB.

## The reusable heart

`inline.ts` is an inline HTML ⇄ (plain text + marks) round-trip, and it is proven against **every
paragraph on the page** (byte-exact under the normalizer). Two subtleties it had to get right, both
findings about rich-text serialisation:
- **Two-class spans are one mark, not two.** `class="xref gloss"` is a single `xrefgloss` mark, never
  a nested `xref`⊃`gloss` — otherwise the emitted HTML nests differently than the source.
- **Co-extensive marks need a source open-order tiebreak.** `<a href><span class="xref">…</span></a>`
  (link and xref over the *same* range) only re-emits correctly if the mark that opened first in the
  source opens first on render; captured as an open-sequence index, sorted on, then dropped.

## Every normalization the golden gate needed (each an ADR-worthy observation about the page)

1. **`<pre>` interiors are content, compared byte-for-byte.** Whitespace *and* the keyword/comment
   `<span>`s inside a listing are meaningful; the normalizer protects them verbatim and normalises only
   the surrounding tags. → *Listings are the one place the page's bytes are load-bearing throughout.*
2. **Inter-tag whitespace (`>\s+<`) is accidental** — pure source indentation between block tags —
   and is removed. → *The page's block layout carries no semantic whitespace between tags.*
3. **Remaining ASCII-whitespace runs collapse to a single space; U+00A0 (`&nbsp;`) does not.** The
   source has no double spaces inside text, so this only ever touches formatting. → *`&nbsp;` (e.g.
   "§ 8") is the one deliberately-nonbreaking space and must survive.*
4. **Entities are decoded symmetrically** (`&#39;` ≡ `'`, `&amp;` ≡ `&`), so entity *spelling* is
   accidental, the character essential. → *The page encodes apostrophes as `&#39;` even in body text;
   the record stores the character, render may re-encode freely.*
5. **The footer's whitespace between a tag and the following text IS significant to the collapse.**
   `<footer>\n Zettel…<br>\n Zettel…` normalises to `<footer> Zettel…<br> Zettel…` (single spaces), so
   render must reproduce that leading whitespace — unlike everywhere else, where whitespace after a
   `>` before text is a word space already present in the record. This was the last divergence; the
   extractor now preserves the footer's surrounding whitespace around each content hole. → *A finding:
   the footer is the one block whose source whitespace between markup and text is load-bearing.*

## Gate results (all green)

- **Golden gate:** `renderHomepage(extract(index.html)) ≡ index.html` (normalized). ✅
- **Sub-gates:** 23 gloss marks survive into the record with their slip text; both the derived section
  numbers (0…11) and the derived contents block reproduce the page exactly; the record carries the
  prose as 70 real blocks with 12 headings. ✅
- **showDeleted:** a sentence deleted via a transaction renders struck-through with the deleter's agent
  in `data-deleted-by` under the flag, and is gone without it. ✅
- **`first-homepage-edit`:** julian's editorial edit (`Revision 3` → `Revision 4`) and advisor's
  **gloss-anchored comment**, both through the txn transport; render shows the edit, the comment thread
  lives in the record but **does not leak into the page** (marginalia isn't projected), and the golden
  normalizer confirms **nothing else changed**. ✅ *From adoption day, every edit to the homepage lives
  in the record forever.*

## How to run the loop

```sh
cd tools/homepage
npm run extract           # site/index.html -> site/homepage.zettel/base.json + chrome.html
npm test                  # the golden gate + sub-gates + showDeleted + first-homepage-edit + publish
npm run publish-homepage  # integrate base+txns, render, write site/index.html (golden-gated: refuses on a red gate)
# serve the record through the existing stack:
node ../butler/src/index.ts ../../site/homepage.zettel 4321   # + the web client / the CLI
```

## What resisted the record (findings about the model / the page, not inconveniences)

- **Figure captions and numbers live inside the drawing JS**, not in the HTML — the page generates each
  `<figcap>` at runtime from a `fig('f-seq', …, '1', 'a run of positions…', …)` call. So figures stayed
  chrome for now. The clean move (designed, not built): model each figure as a **figure island**
  (`props.figId` + caption slot), and have the renderer inject the caption + the derived number into the
  `fig()` call from the record. This is the one place the page's *design* and *content* are braided
  together in JS; unbraiding them is the next slice.
- **The two tables have nested-HTML cells** (`<em>`, `<a>` inside `<td>`). Decomposing them into
  `@zettel/island-table` islands with byte-exact cell reconstruction was deferred; they remain chrome
  (their cell *text* is byte-exact in the template). A table island round-trip is the natural companion
  to the figure-island work.
- **The contents cannot be *purely* derived from headings.** §11's contents title ("Status & invitation")
  diverges from its heading ("Watch it being built."), and the section anchors (`#pre, #s1, #s4, …`) are
  non-sequential. So a contents entry is **(derived number) + (stored short-title) + (stored anchor)** —
  the number derivation kills the renumbering cascade; the short-title and anchor are content carried on
  each h2 block. A finding: "derive the contents from headings" is true only for the *numbering*.
- **`showDeleted` is block-level** (a whole tombstoned block is struck). Striking a *sentence within* a
  live paragraph needs the projection to descend below the block — the model supports it (the dead run is
  right there); the block-grained renderer does not yet.

## Open questions for the operator

- **Figure/table islands into the record** (above) — the remaining content/chrome unbraiding.
- **Publishing reformats `index.html`.** `publish-homepage` writes the renderer's output, which is
  *golden-equal* to the hand-crafted original but not byte-identical (indentation, entity spelling). The
  first publish is therefore an adoption-day flip that reformats the file to the projection's output —
  deliberately deferred here (I am the page's custodian): the team flips it when ready, after which the
  record is the source of truth and `index.html` is generated.
- **Live vs. full offset space after deletions.** Mark offsets resolve in full space while a block's live
  text skips tombstones; harmless for the current gates (the edited blocks carry no marks) but a general
  fix is needed before editing *marked* prose through the record at scale.
- **The normalizer is the contract.** Each of its five rules is a claim about which of the page's bytes
  are essential; if the page gains a construct that violates one (say, significant whitespace between two
  inline tags), the gate will catch it and the rule — not the page — is what gets revisited.

---

# Phase 4 — the homepage becomes the interface

*The workshop view served its purpose; now the newsprint projection itself is the collaboration
surface. Branch `newsprint-interface`; all work in `tools/`. The main operator's mount-transaction-seam
slice was in flight on a separate worktree — view-dom/editor untouched. Full suites green; `tsc -b`
clean. Verified live in a real browser: the actual homepage renders as the surface (74 addressable
blocks, 8 figures drawn, 23 glosses, the refreshed board), and a comment on real rendered text paints
its highlight and persists through the butler.*

## What the `addressable` option adds

`renderHomepage(record, chrome, { addressable: true })` wraps each content-hole's content — and each
board card — in `<span data-pos="HANDLE">…</span>`, where `HANDLE` is the block's ADR-014 marker id
(`serializePositionId`). That is the *only* difference from the default: an inline span (visually
identical) carrying the one fact the browser needs — a stable, name-based handle for each block. **The
default (`addressable: false`) is byte-identical to today**, so the publish/node path is untouched; the
golden gate now proves it (addressable:false === default, and no `data-pos` ever leaks into published
bytes). The handle is stable across edits (a marker's id never changes), so a DOM element keeps its
identity even as its text is rewritten.

## The DOM-range ↔ record-range mapping rules

The browser maps in **live offset space** (the space `comment`/`materialize`/`offsetOf` all use):

- **DOM point → record offset.** Find the enclosing `[data-pos]` span; its handle → the block's marker;
  `offsetOf(doc, marker) + 1` is the block's content start (live); walk the span's text nodes to the
  caret to get the within-block offset; sum. (`pointToRecordOffset`.)
- **Record offset → DOM point** (for painting a highlight or placing the rail slip): the inverse — find
  the `[data-pos]` span whose `[contentStart, contentStart+len)` covers the offset, walk its text nodes.
- **Highlights** are painted with the **CSS Custom Highlight API** (`Highlight` + `::highlight(comment)`)
  — ranges, not DOM mutation, so nested gloss/mark spans are never disturbed and the newsprint text is
  never rewritten to show a comment.
- **Live offsets, always.** The mapping counts only live positions (tombstones skipped) because that is
  what the model's offset functions and `comment()` speak. (This was the one bug the newsprint gate
  caught: a test helper that counted tombstones diverged from `materialize` once the board refresh had
  created deletions — the same full-space-vs-live trap as "Revision 43".)

## The resolved-reading policy (P4-1 fix)

**A resolved thread leaves the page** — no highlight, no rail card. Its comment mark op stays in the
record *forever* (this is a reading change, never a record change); un-resolving (`setResolved false`)
brings both back. The paint pass joins each comment mark to its thread **by handle** (the mark's value
is the thread's ADR-014 handle) and filters `!t.resolved`. Chosen over dimming because a settled
conversation should clear the page; the record — and the appendix/CLI `--comments` — still holds it.
Gate: resolve → card + highlight gone, mark still in `doc.markOps`; un-resolve → both back.

## Undo's txn-broadcast shape (P4-2)

**Collaborative undo is a broadcast, not a rewind.** The model's `History` is threaded through
client-core: each local commit pushes an edit unit (txn + its base doc). `undo()` calls the model's
`undo(history, doc, alloc)`, which inverts the top unit against its stored base *and reconciles the
inverse over any live edits after it*, then extracts that composed inverse transaction and posts it as a
**new txn** on the wire — integrated by every replica like any other edit. Redo is symmetric. A
non-invertible unit returns `{barrier: true}` (a status message, **never a throw**); nothing-to-undo
returns `null`. On main the barrier-lift slice has landed (`opInvertible` now includes island ops, and
`island-comment` ships an `invertChange` for its `resolved` register), so our op kinds are all
invertible — but the graceful-barrier path is kept for any future kind that isn't. Gates: edit → undo
reverts + two txns on the wire; undo→redo→undo exactness; **a remote txn landing between edit and undo
corrupts neither replica** (the inverse speaks in names, and both replicas converge on it).

## The surface + interactions

`tools/homepage/web/` **imports** `render.ts` (never forks it) and transplants the real addressable
projection into the page — then re-runs the homepage's own JS (figures + gloss cards) isolated in an
IIFE so its top-level `const`s can re-run on every render without redeclaration. On top:
- **Selection → comment** on real newsprint text (mapping above), highlight + a margin-rail slip in the
  gloss-slip aesthetic (same paper, hairline border), placed by `layoutRail` beside the columns.
- **Click-to-edit** a prose block: it swaps for a textarea in the page's own type (serif, measure, ink);
  save commits a **minimal-diff** `replaceBlockText` (common prefix/suffix preserved) so glosses and
  comments over the untouched text **survive by name** — gated; escape cancels.
- **showDeleted** toggle: a small-caps word in the runhead (register, not a switch) re-rendering with
  `{ showDeleted: true }` — tombstones struck in muted vermilion.
- **Live SSE** re-renders the projection; an open block editor's caret is captured and restored so a
  remote change landing elsewhere doesn't evict the writer.

## Gates (all green)

`first-newsprint-comment` (a comment anchored to a block sub-range reads back exactly the selected text;
the block's handle appears as `data-pos`; the mark resolves to the selection); `block-edit round-trip`
(the edit lands, node-side publish render shows it with **publish parity** — no `data-pos` — and the
glosses survive by name with unmoved ranges); `showDeleted` on/off; the two fix gates (resolved-reading,
undo/redo/undo + remote-between-edit-and-undo); golden byte-parity with `addressable: false`.

## Open questions / edge policies

- **Whitespace-only or empty selections** → no comment (the button no-ops with a status; `a === b`
  after mapping means nothing was selected).
- **Selections spanning two blocks** → **clamped to one block**: if the range's ends resolve to different
  `[data-pos]` spans the comment is refused with a status ("comments span one block only"). A
  cross-block comment would need an anchor pair in two blocks — a real feature, not a prototype patch.
- **Comments on chrome regions** (figures, tables, the contents, section numbers) → **refused politely**:
  those aren't `[data-pos]` blocks, so `spanOf` returns null and the comment button never arms. Making
  them commentable is the Phase-4-successor to figure/table islandization (still designed, not built).
- **The transplant re-runs the page's JS each render.** For the prototype this is fine (figures redraw
  from cleared holders, the gloss card singleton is removed first); a production surface would diff the
  projection incrementally rather than replace `#page` wholesale — exactly the job the real editor's
  reconciler does, which is why the mount-transaction-seam is the right long-term home for this loop.
