# Zettel — Prototyping Handover

*For Claude Code sessions starting implementation. Read this first; read `sequence-first-editor-framework.md` (the design doc, "Draft 0.1") for full rationale. This file is the operational distillation — if the two conflict, the design doc wins on intent, this doc wins on build order.*

---

## 1. What this project is

**Zettel** (working name) is a new headless rich text editor framework whose native document model is the sync-native flat model: a continuous sequence of run-length-encoded rich text, block structure as single markers, formatting as anchored marks, object content as recursive islands, and every tree — including the DOM — a pure projection. All edits reduce to a splice algebra, making the model CRDT-native rather than CRDT-bound.

One-line positioning: **the editor framework where the document is already the sync structure.**

It occupies a verified gap: ProseMirror/Lexical/Slate/Wordgard are all tree-as-truth frameworks; Quill/Trix are flat but finished editors, not frameworks; Automerge/Loro have the flat model but no editor. Nobody has framework × sequence-as-truth.

Origin: this design descends from Julian's earlier project **Zettel** (github.com/juliankrispel/zettel, 2019–20) — flat character sequence, inline block tokens, tree as derived ViewState, splice changes — updated with what the field learned since: runs instead of per-char objects, single markers instead of paired tokens, anchors for stable identity, islands for object content, sum-tree storage, Peritext-style marks.

## 2. Glossary (committed terminology — use these words in code)

| Term | Meaning |
|---|---|
| **sequence** | The document: a continuous, addressable series of positions containing text, markers, and islands |
| **run** | A span of identically-attributed text; the storage unit. Consumers never see per-character objects |
| **marker** | Single unpaired token `{id, type, attrs, parent?}` expressing block structure (paragraph, heading, list item). No close tokens — nothing to unbalance |
| **island** | An atom `{id, type, props, slots}` for object content (table, figure, embed). Recursive: each **slot** is itself a full sequence |
| **inline object** | Zero-width atom with props, no slots (mention, math) |
| **mark** | Formatting stored as anchored operations (`addMark`/`removeMark` over ranges) with per-type expansion behavior; *read* as resolved attributes via `attributesAt(pos)` |
| **offset** | Ephemeral integer address, valid for one document version, never stored |
| **anchor** | Durable address `(runId, offsetInRun, bias)`, valid across edits and peers. Selections, comments, overlays, cursors are anchors |
| **transaction** | Ordered list of ops (`splice` / `mark` / `island`) + metadata (origin, agent identity, undo-group boundary) + selection update. Invertible, composable, rebasable |
| **projection** | Pure incremental function `(doc, overlays) → tree`. Render tree, semantic tree, Markdown/HTML, a11y outline are all projections |
| **correction** | Deterministic projection-time rule that renders "weird" marker configurations sensibly instead of rejecting them. Optionally emits ordinary undoable repair transactions — never silent mutation |
| **overlay** | Anchored ranges + payloads contributed by extensions (squiggles, search hits, remote cursors, AI edits), merged into projections. Replaces decorations |
| **facet** | Typed extension point that declares its own combination semantics; extensions contribute values to facets. No ordered plugin arrays |
| **driver** | Input backend: Driver 1 = contenteditable + beforeinput (today); Driver 2 = EditContext (progressive) |
| **store** | The physical backend behind the sequence interface: sum-tree of run chunks with summaries |

## 3. Settled decisions (do not relitigate in code sessions)

1. **Sequence is truth; trees are projections.** Never introduce a mutable tree as a source of truth anywhere, including "just for rendering state."
2. **Continuous text, not per-block fragments.** One address space spans the whole prose document. Islands are the only seams, and they coincide with user-perceived object boundaries.
3. **Markers are single tokens with parent refs.** Hierarchy is reconstructed at projection time. Any interleaving of edits yields a well-formed sequence.
4. **Validity is interpretation.** No failing edits, no schema rejection, no normalization loops. Corrections at projection time.
5. **Three-op change algebra** (`splice`, `mark`, `island`), transactions as first-class invertible values. No Lexical-style "diff two states" and no PM-style semantic step zoo.
6. **Two address currencies.** Offsets ephemeral, anchors durable. Anything that outlives a transaction is an anchor.
7. **Logically flat, physically sum-tree.** O(log n) splices, summary-guided queries, residency via lazy leaf hydration. The sequence is an interface (`length`, `read`, `splice`, `resolveAnchor`), not a data structure.
8. **Dual backends, one conformance suite.** Pure-TS reference backend first; WASM/CRDT backend later behind the same interface. Every model test runs against both; CI fails on divergence.
9. **Marks are Peritext-shaped in storage** (anchored ops, expansion behavior) even in the solo backend, so collab doesn't change semantics.
10. **Headless core, thin adapters.** Core never imports a UI framework. Agnosticism proven with ≥2 adapters eventually, one not-React.
11. **Facet-style extensibility** (CodeMirror 6 lineage): labeled precedence tiers (fallback/default/extend/override), per-facet combination semantics. *API shape still open — see §5.*
12. **Input via intent.** beforeinput/composition → intent events → transactions. Driver interface designed against EditContext's shape so Driver 2 is a swap, not a rewrite.
13. **Single contenteditable surface** for the prose stream (preserves native selection painting); islands are embedded components whose slots are nested surfaces coordinated by the framework.
14. **Agents are peers**: an agent is an identity issuing transactions against anchors; attribution, scoped undo, and permission filters are model-level features.

## 4. Build order (follows the risk ranking in design doc §7)

### M0 — Model + fuzz harness ← START HERE
The riskiest assumption is that *marker-hierarchy + corrections stays coherent under concurrency*. Kill or confirm it before writing any UI.

- Implement the model in pure TS: sequence interface over a naive array-of-runs store first (correctness before the sum-tree), runs/markers/islands/inline objects, anchors, the three op families, transactions with inversion and composition.
- Implement splice-over-splice rebasing (both directions, with bias rules).
- Implement the projection engine (non-incremental is fine at M0) with a small correction rule set: orphaned parents, invalid nesting, empty-document, marker-inside-island-slot rules.
- **Fuzz harness**: generate random documents; generate random concurrent transaction pairs/triples; apply in both orders (rebase path) and, later, via merge (CRDT path); assert (a) convergence, (b) projection totality (never throws), (c) invariant checks (island slot integrity, anchor resolution), (d) dump minimized counterexamples. Property-testing style (fast-check is a good fit).
- Nasty cases as named regression tests: concurrent indent + turn-into + split at same boundary; concurrent add-row + delete-column on a table island; mark expansion at run boundaries; splice deleting a marker whose children's parent refs dangle.

**Exit criteria:** 100k fuzz iterations clean; a written verdict on whether corrections produce *reasonable* (human-sampled) results, not just renderable ones.

### M1 — Real store
Sum-tree of run chunks with summaries (char count, marker count, island count, ID index). Same interface, same test suite. Benchmarks: splice at 1M chars, anchor resolution, block-at-offset. Lazy leaf hydration can be stubbed (design for it, don't build it yet).

### M2 — Projection incrementality + overlays
Memoize per chunk-version; dirty-region recomputation; overlay merge. Benchmark: keystroke-to-projection latency at large doc sizes.

### M3 — Driver 1 input + DOM view (the scar-tissue milestone)
Single-contenteditable renderer keyed by IDs; beforeinput/composition intent capture; reconciliation; browser-native selection mapped to anchors. Then the device matrix: Android Gboard/Samsung keyboard CI early (Playwright + real-device farm), measured against ProseMirror on identical hardware. Steal known mitigations (Slate PR #4988 lineage, Trix Level-2 controller) deliberately.

### M4 — Islands end-to-end
Table island: rendering, slot editing, selection envelopment law, focus traversal, the concurrent add-row/delete-column acid test in UI.

### M5 — The differentiating demo
Human + streaming AI agent editing concurrently: agent transactions against anchors, per-agent attribution overlays, scoped undo. This is the capability tree-editors-with-bindings cannot replicate; it's also the demand test (design doc §7.4).

Extensions/facet API (see §5), framework adapters, interchange projections, WASM backend: after M5, informed by everything learned.

## 5. Open questions (safe to explore, decide in session, log the decision)

- **Facet API shape** — least-iterated area of the design (doc §5.10). Direction committed (facets, labeled precedence), surface syntax not. Prototype against a real content extension ("callout block" end-to-end) before freezing anything.
- **Anchor representation details** — bias semantics at run boundaries and marker adjacency; interaction with mark expansion. Expect fuzz-harness findings to shape this.
- **Correction rule authoring model** — plain functions vs. declarative patterns; how extensions' corrections compose and tie-break.
- **Undo grouping heuristics** — boundary metadata is in the transaction model; the grouping policy (typing coalescing, per-agent scoping) is open.
- **Grapheme/UTF-16 policy** — store UTF-16 (JS-native) with grapheme-aware public APIs is the leaning (Zettel handled UCS-2/UTF-16 explicitly); confirm against anchor arithmetic.
- **Naming** — resolved: the project is named **Zettel** (renamed from the placeholder "Weft"; see `docs/decisions/001-name-zettel.md`).

## 6. Repo & engineering conventions

- **Monorepo** (pnpm workspaces): `@zettel/model` (sequence, ops, transactions, anchors — zero deps, no DOM), `@zettel/store-reference`, `@zettel/projection`, `@zettel/fuzz` (harness + corpus), later `@zettel/view-dom`, `@zettel/input`, `@zettel/react`. Keep `model` importable in any JS runtime — server/agent use is first-class.
- **TypeScript strict**; no classes where plain data + functions do (documents and transactions are values; follow PM/Zettel's immutability discipline).
- **Vitest + fast-check**; the conformance suite lives in `@zettel/model` and is *the spec* — backends import and run it.
- **Every fuzz counterexample becomes a committed regression test** with a name and a comment.
- **Decision log**: `docs/decisions/NNN-*.md`, one per resolved open question, terse ADR format. The design doc is frozen as-of Draft 0.1; don't edit it retroactively — supersede via ADRs.
- **No premature perf work** before M1 benchmarks exist; no UI before M0 exits.

## 7. Things a fresh session might get wrong (guardrails)

- Don't add paired open/close markers "for convenience" — unbalance-ability is the whole point of single markers.
- Don't store offsets in anything that survives a transaction (comments, overlays, selection persistence) — anchors only.
- Don't make projections stateful or let them mutate the document directly — repairs are emitted transactions.
- Don't let the store's tree leak into model semantics — it's an index, not a document tree.
- Don't reach for per-character objects in tests/fixtures — build fixture helpers over runs from day one.
- Don't add a schema-validation layer that rejects documents — corrections only. If a product needs hard validity, that's their import/submit boundary, not ours.
- Don't couple `@zettel/model` to the DOM, React, or any browser API.

## 8. Key references

- **Design doc**: `sequence-first-editor-framework.md` (Draft 0.1, July 2026) — full rationale, landscape survey, gap analysis, risk register.
- **Model parents**: Automerge rich-text schema (automerge.org/docs/reference/under-the-hood/rich-text-schema/) — closest existing implementation of markers-with-parents; Peritext (inkandswitch.com/peritext/) — mark semantics; Zettel (github.com/juliankrispel/zettel) — the flat-model ancestor, worth reading for input handling lineage.
- **Storage lineage**: VS Code piece tree (code.visualstudio.com/blogs/2018/03/23/text-buffer-reimplementation); Zed SumTree; Loro's B+tree style ranges (loro.dev/blog/loro-richtext).
- **Cautionary tales**: Moment on Yjs bindings (moment.dev/blog/lies-i-was-told-pt-2); Wordgard 0.1 announcement (marijnhaverbeke.nl/blog/wordgard-0.1.html) — the PM author's own revisions, and our closest philosophical neighbor that still chose tree-as-truth.
- **Input**: EditContext explainer (w3c.github.io/editing/docs/EditContext/explainer.html); Slate Android rewrite (github.com/ianstormtaylor/slate/pull/4988).

---

*Handover prepared July 18, 2026, from the design conversation between Julian Krispel and Claude. Status: design Draft 0.1 complete and fact-checked; zero code written; M0 is the next action.*
