# Lineage — what each predecessor taught this project

*Zettel is deliberately built from borrowed, proven ideas; the synthesis is the contribution.
This document acknowledges the systems it learned from — including the ones it disagrees with,
which taught the most. Frameworks marked ✍ are ones Julian shipped real products on; personal
notes there are first-hand.*

---

## Editors & frameworks

### Draft.js ✍
**Got right:** immutable EditorState as a value; content as data, not DOM; entities as identity-carrying atoms.
**Taught:** a flat model with a flat *view* has a feature ceiling — no real nesting, no tables — and the ceiling, not the flatness, is what loses the framework war. React owning the DOM while contenteditable mutates it underneath is a fight nobody wins. Deprecation is what happens when the input grind outlasts the sponsor's patience.
**Zettel inherits:** document-as-value; the conviction that flatness needs a projection layer to be viable.
*(personal notes: — )*

### Slate ✍
**Got right:** schema-as-data ambition, plugins all the way down, React-native ergonomics.
**Taught:** write-time normalization is a failure amplifier — loops, silent content loss, duplication, crashes, all shipped to production. Rules that *mutate the document to enforce validity* convert weird states into destroyed states. The Android/IME rewrite (PR #4988) is required reading in scar tissue.
**Zettel inherits:** corrections-not-normalization as a foundational stance; the war-stories file exists because of Slate.
*(personal notes: — )*

### ProseMirror
**Got right:** nearly everything, given its axioms — transactions as values, positions-with-mapping, collab as first-class concern, schema rigor, a decade of honest engineering. The gold standard of tree-as-truth.
**Taught:** even the best execution of tree-as-truth needs a step zoo, position mapping, GapCursor, fitting/normalization — complexity that is *axiomatic*, not accidental. And via Wordgard (the same author's second system, still tree-as-truth): the tree axiom survives even its author's fresh start, which is exactly why the other axiom deserves a real attempt.
**Zettel inherits:** transactions as invertible values; the discipline of small, well-specified core semantics; the benchmark bar for M3 input quality.

### Lexical
**Got right:** flat node-map storage, headless core, editor state snapshots, decoupling from React internals.
**Taught:** flat storage buys nothing if change is "diff two states" — without an operation algebra, intent dies before it reaches the sync layer, and collaboration becomes a shadow-document binding with local-only node identity. The closest near-miss to this architecture, and the clearest proof that the missing piece is *ops + identity*, not storage shape.
**Zettel inherits:** the resolve to keep changes as first-class operations, never state diffs.

### Quill & Trix
**Got right:** Deltas (Quill) proved a flat, serializable, composable change format could power a production editor; Trix proved a disciplined document-model-first architecture could tame contenteditable in its era.
**Taught:** a flat *editor* is not a flat *framework* — without extensibility and nesting, flat stays niche. Input handling by post-hoc mutation reading (Trix's Level-2 controller) is a mitigation worth stealing outright.
**Zettel inherits:** splice-shaped changes; Trix-lineage input reconciliation tactics for Driver 1.

### CodeMirror 6
**Got right:** facets — typed extension points with declared combination semantics instead of ordered plugin arrays; the most rigorously designed extension system in the field.
**Taught:** extension APIs designed *before* real extensions exist get redesigned; CM6's shipped after years of iteration. Hence Zettel defers its facet API until real content extensions force its shape.
**Zettel inherits:** the facet concept wholesale, with labeled precedence tiers; the patience to design it last.

### Etherpad
**Got right:** flat attributed text with changesets — rich-ish collaborative text on a flat model, in 2008, in production.
**Taught:** line-attribute structure is too weak a vocabulary for real documents; a flat model needs markers-with-hierarchy and objects, or it plateaus at "pad."

## The flat ancestors at scale

### Microsoft Word (piece table) & Google Docs (kix)
**Got right:** the most successful editors in history are flat text streams with paragraph marks and property runs, projected to rich layout. Existence proof at civilization scale that flat-truth / tree-view is not exotic — it is the *incumbent* architecture outside the browser.
**Taught:** both own their entire rendering pipeline. The open question Zettel exists to answer is whether the same architecture can live atop a rendering surface the browser co-owns — which is why M3 is treated as the campaign it is.

### Zettel (2019–20) ✍
**Got right:** flat character sequence, inline block tokens, tree as derived ViewState, splice changes — the whole thesis, first attempt, five years early.
**Taught:** per-character objects are a memory and ergonomics tax (→ runs); paired tokens can unbalance (→ single markers); offsets don't survive (→ anchors); and a solo framework arriving at the input grind with no cashable payoff runs out of road. The payoff — sync-nativeness and agent collaboration — simply did not have a market yet.
**Zettel inherits:** its name, its input-handling lineage, and the humility of a first attempt.
**Where it lives:** branch `legacy` — the pre-rewrite zettel.software project, 222 commits, last
touched 2021-04-23, kept **deliberately** as the archive of the first attempt. It is unmerged and
will never merge; that is the point. Recorded here so no branch-disposition pass has to re-ask.
*(personal notes: — )*

## The model parents

### Peritext (Ink & Switch)
**Got right:** formatting as anchored operations with per-type expansion behavior; the first rigorous treatment of *rich-text* (not plain-text) merge semantics.
**Taught:** marks must be operations resolved at read time, not state painted on characters — and expansion behavior is anchor bias, not machinery.
**Zettel inherits:** mark storage shape verbatim, even in the solo backend, so collaboration never changes semantics.

### Automerge
**Got right:** the rich-text schema — block markers with parent refs inside a flat sequence — the closest existing implementation of Zettel's marker model; opIds as permanent identity.
**Taught:** the model layer can be right and still not be an editor; the gap between "CRDT with rich-text support" and "editor framework" is where this project lives.
**Zettel inherits:** markers-with-parents; the candidate future backend.

### Yjs
**Got right:** (clientID, clock) identity, run-length-encoded items, tombstones, relative positions — the engineering playbook for fast sequence CRDTs, battle-tested at enormous scale.
**Taught:** two lessons, one from its internals (tombstones make deleted-position reference exact — a lesson Zettel just re-learned empirically via fuzz counterexample) and one from its ecosystem (bindings to tree editors are where documents get corrupted; the Moment.dev post-mortem is the canonical account). The library is excellent; the *seam* is the pathology.
**Zettel inherits:** RLE-with-identity storage; tombstones; the resolve to never need a binding.

### Loro / diamond-types / Fugue
**Got right:** modern sequence-CRDT engineering — B+tree storage, batched ops, and (Fugue) the formal treatment of interleaving anomalies as *maximal non-interleaving*.
**Taught:** convergence alone is too weak an oracle — both orders can converge to interleaved garbage; quality properties must be tested, not assumed.
**Zettel inherits:** the sum-tree storage direction; the planned nonInterleaving fuzz property.

## Storage lineage

### VS Code piece tree & Zed SumTree
**Got right:** summary-annotated balanced trees turning every locate-question into a logarithmic descent, with immutable path-copy edits.
**Zettel inherits:** the M1 store design, with dual live/dead summaries for the tombstone era.

---

*The pattern across all of it: every predecessor contributed either a component (taken with attribution)
or a scar (taken as a constraint). Nothing here was invented from nothing; the bet is that the synthesis —
sequence as truth, trees as projections, identity as substrate, interpretation instead of enforcement —
is what none of them could reach from their starting axioms.*
