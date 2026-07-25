# Zettel — Developer-Experience API Brief

- **Status:** Design brief, advisor-authored, 2026-07-22. Nothing in this document is shipped API.
  It consolidates the DX design discussion (API shapes, worked examples, taxonomy, trust boundary)
  into the target the DX probe slice should aim at. It proposes no changes to `@zettel/model`,
  `@zettel/projection`, or `@zettel/view-dom` internals — the facade composes what exists.
- **Relates to:** ADR 004 (island op registry — `defineIsland` is its userland face), ADR 006
  (tombstones — anchors and attribution below), ADR 012 (undo/LWW semantics), ADR 013
  (`{position, exact}` anchor contract), the M3.2b toolbar verdict (MountHandle
  `toggleMark`/`activeMarks`/`subscribe` — the embryo of the store shape), HANDOVER M3+.
- **Non-goal:** interrupting the M3 campaign. The probe slice slots between milestones; every
  feature here that needs model/view work is named as a future slice, not smuggled in.

## 1. The problem

Every public-facing surface so far was shaped by what the gates needed, not what a developer
would reach for. Standing up an editor today requires: choosing a store backend (choosing wrong
silently loses O(dirty)), constructing `{store, markOps}` by hand, threading an immutable
`History` through every edit, managing agent identity, and respecting the undo allocator's
`counterStart` invariant. All correct internally; none of it acceptable as a front door.
The model is the moat; DX is the market. They are different organs and only one exists.

## 2. API shapes considered

Five shapes, each with a known precedent and known failure mode:

1. **Command editor** (TipTap/Lexical: `editor.bold()`) — unbeatable floor, hides the model,
   and Zettel's model is the product. Rejected as the *only* API; kept as sugar (see layering).
2. **Value pipeline** (`apply(doc, intent) → doc`) — what exists internally. Maximum honesty,
   hostile front door: the caller owns the loop. Kept exported forever (`@zettel/model` is the
   test/server/agent surface); never the front door.
3. **Store** (Zustand-idiom: owns the loop, exposes values at every tick) — **the chosen front
   door.** `createEditor()` owns doc/history/agent/allocators; `editor.doc` is a real immutable
   value at any moment (capturable, comparable, projectable in tests). Floor and ceiling are the
   same object. MountHandle + `subscribe` is this shape's embryo.
4. **Live document object** (Automerge-idiom: `change(d => d.blocks[2].text = …)`) — a tree API
   over a sequence model; reintroduces position/identity ambiguity at the API boundary. Deferred;
   ships late as a *fenced* `change()` helper for programmatic bulk work, documented as
   diff-and-splice with coarse identity. Never the interactive path.
5. **Extension surface** — decides year-two DX. Rule: **extensions are data + pure functions,
   never classes, never override chains** (the Slate plugin-wrapping failure is the anti-pattern).
   `defineIsland`/`defineInline` objects, keymaps as maps to intents, correction policies (future)
   as values.

**Layering:** Shape 3 is `@zettel/editor`. Shape 1 rides on it as one-line command sugar
(`editor.bold()` ≡ `editor.apply(toggleMark("bold"))` — the command list cannot diverge from the
model because every command is one line). Shape 2 remains underneath. Shape 4 late and fenced.
Shape 5 from day one.

**Differentiators to design in from the start** (API only Zettel can offer):
`editor.at(version)` (history is retained values — time travel is a getter);
`editor.doc.authorOf(pos)` / `editor.withdraw(agent)` (attribution is per-position);
`editor.anchor(pos)` / `editor.resolve(anchor) → {position, exact}` (ADR 013 — anchors that
survive everything).

## 3. Core / binding split

Draft.js and Slate coupled to React and bought nothing with it. Lexical/TipTap split core from
bindings. Zettel follows the split, with an unusually clean seam:

- **`@zettel/editor` (core, framework-free):** `defineInline`/`defineIsland` render contracts are
  plain DOM — `{ mount(el, data), update(el, data), destroy(el) }`. The view guarantees `el` is
  reference-stable across reconciles.
- **`@zettel/react` (binding):** sugars the same contract to components via `createPortal` into
  the stable mount point. `useEditor`, `useBlocks` hooks. A Vue/Svelte binding is an afternoon
  because the core contract is DOM-in, DOM-out.
- **Constraint (hard):** nothing in `@zettel/model` or `@zettel/editor` may import from a UI
  framework, ever.
- Editor chrome (toolbars, popups, panels) is app code in the app's framework talking to the
  headless handle — no binding needed. Bindings exist only for content rendered *inside* the
  document.

## 4. The ownership treaty

The editable surface (text flow, blocks, carets) is owned by `view-dom` in every framework —
React never reconciles a node a user can type into (the Draft.js three-writers war is the
counterexample; Lexical's retreat from it is the confirmation). The view's reconciler diffs by
`BlockNode` pointer identity — better than any vdom for this job — and typing never waits for a
framework render.

One fence, at the object's edge:

- **Inside the text flow:** view-dom only. Text-bearing blocks render from data-driven config
  (tag/class/attrs), not arbitrary components. The honest trade-off, stated plainly in docs:
  *you can't repaint the text flow; you can embed anything in it.*
- **Inside an object boundary** (island, inline object): the binding is sole writer.
  `contenteditable=false` shell, browser never mutates inside, view never looks inside.
- **Outside the editor:** ordinary app code.

**Object taxonomy** (one line per primitive): **inline object** — a void atom (mention, chip,
emoji): one position, data payload, atomic in model + DOM + offset map, all agreeing by
construction. Void ≠ frozen: `editor.update(pos, data)` is a replaceRun-family transaction —
undoable, attributed, convergent. **Island** — a door to another document: one position outside,
complete docs in its slots (the figure-with-editable-caption problem is just an island with two
slots). **Block** — text the view owns. Inline islands (editable interior mid-line) are named
out of scope; the interim pattern is a void chip opening a popover editor over the slot doc.

## 5. Render-time elements (not in the record)

Three mechanisms, three costs — Slate's one word "decorations" covers all three and hides that:

- **Chrome floats beside the document.** Per-block UI (gutter buttons, drag handles, hover
  toolbars): overlay layer keyed by block id via `useBlocks(editor)` → `[{id, type, rect}]`.
  Blocks are `data-z`-stamped and reference-stable, so rect tracking is cheap and hover state
  keys cleanly. Zero interaction with the editing loop.
- **Paint colors the document.** Two sub-tiers: (a) CSS Custom Highlight API for color-only
  ranges (search results, comment ranges) — zero DOM mutation; note `::highlight()` cannot do
  font-style/weight. (b) **Computed marks** for everything else — render-time ranges + attrs
  feeding the *existing mark-segment pipeline* (`editor.decorate(type, text => ranges)`).
  No offset-map changes, no caret work. Naturally incremental: tokenize only dirty blocks
  (`retokenized ≤ dirty` counter). Syntax highlighting is the headline consumer; per-author
  coloring is the second (see §6). This is a small early slice.
- **Widgets stand in the reading without standing in the record.** Phantom content occupying
  inline layout (ghost text). Adjudicated: **in-model ephemeral nodes (Lexical-style) are
  rejected** — Zettel has no serialization boundary to strip them at (the doc *is* the sync
  structure), and ADR 006 would tombstone every rejected suggestion forever. The right shape is
  projection-input widgets (`project(doc, decorations)`), zero-offset entries, skip records in
  the offset map — a real, gateable slice (caret affinity, selection fence, IME e2e), **deferred
  until ghost text is actually demanded.** v0 ghost text is an overlay card at the caret rect —
  zero machinery. On accept, the insert transaction can be **authored by the AI agent's id** —
  suggestion provenance via ordinary attribution.

## 6. Attribution in userland

The address is the byline: `authorOf(pos)` is `pos.id.agent` — a field read, not a lookup, and
it cannot drift because renaming is forbidden. RLE run boundaries *are* authorship boundaries,
so `authorship(range) → [{from, to, agent}]` is a run walk. Marks carry their own authored op
ids (who bolded ≠ who wrote); since the liveness register, deletes are attributed too.

- **Exposure, not construction** (thin readers over existing structure): `authorOf`,
  `authorship()`, mark provenance, counter-window queries ("what did agent X add since
  watermark") and identity-diff between retained versions ("added/removed this week").
- **Paint-decoration consumer:** per-author coloring + margin badges (Dropbox-Paper surface)
  via `useBlocks` + `decorate.authorship()`.
- **The one real slice:** `project(doc, {showDeleted: true})` — render tombstoned positions
  struck-through in the deleter's color. Track changes as a *reading*, not a mode someone had
  to enable: the document was incapable of not tracking. Small, gateable (oracle extends,
  differential covers).
- **Caveats for docs:** attribution is insertion authorship, not intellectual credit (retyping
  Sarah's sentence makes it yours — though the tombstones beneath still carry her name, which
  hover can honestly surface); agent-id → human mapping is the app's trust boundary; paste mints
  new ids authored by the paster (op-meta provenance is the opt-in).

## 7. Trust boundary & E2EE readiness

Three clauses for the docs: *the record attributes perfectly and verifies nothing; verification
belongs to whoever runs the door; if the door fails, withdrawal is a query.*

- Authorship in the record is a claim. Enforcement lives at ingress: trusted-server deployments
  bind issued agent ids to authenticated sessions; local-first/federated deployments sign
  transactions with **self-certifying agent ids** (agent id = pubkey fingerprint — permanent ids
  make the proof permanently checkable).
- **The verify hook lives client-side at `integrate()`, always** — under E2EE there is no server
  door; a trusted server merely runs an early copy of the same checks. Id-uniqueness rejection
  at integration is both a correctness gate and the anti-forgery integrity check.
- Compromise recovery is the § 6 story: attributable vandalism, unriwritable history,
  `withdraw(agent)` + key revocation. Surgical, convergent.
- E2EE compatibility is structural (no server-side transform anywhere; server = encrypted
  mailbox). Complexity that dissolves vs. a Yjs+ProseMirror+E2EE stack: the binding layer (no
  second model of truth), merge-produced-invalid-docs (validity is interpretation — repairs are
  read-time and identical on every replica, no referee needed), the GC-vs-history dilemma, undo
  scoping. What remains: all actual cryptography (group keys, rotation, metadata/timing leakage)
  — protocol layer, explicitly not Zettel.
- **Reservations to make now (cheap, ADR-013 pattern):** agent ids are opaque strings with no
  assumed structure (pin as contract); the future wire ADR mandates self-contained opaque
  transaction payloads (dumb-relay principle — no sync feature may require server-readable
  structure) and reserves a signature-envelope slot; the epochs ADR gains one sentence — *an
  epoch boundary is a potential crypto-shredding boundary* (identity forever, content revocable:
  the coherent form of forgetting).

## 8. Worked examples (future README-tests)

Each of these is written first as a failing integration test; the API it wants is the API to
build. RED-first applied to ergonomics.

- **Probe 1 — the thirty lines:** `createEditor()`, mount, type, bold, undo, `save(editor.doc)`,
  reload, everything intact. If any line needs a comment, the shape is wrong. Serialization gets
  specified by this test, by need.
- **Probe 2 — mentions in ~40 lines:** `defineInline` (data + render, no classes), `trigger`
  (matched against model text on the intent stream — headlessly testable; popup is app code),
  `replace(range, Mention.of(...))` (one splice ⇒ one undo unit), then the dividends:
  `anchor`/`resolve` surviving weeks of edits (`{position, exact}`), `authorOf`, revive-on-undo
  keeping backend references valid. New verbs needed: `defineInline`, `trigger`, `replace`,
  `anchor/resolve`, caret rect (folded into trigger). All thin over existing machinery.
- **Probe 3 — block links in ~20 lines:** handles are marker PositionIds (pinned URL-safe
  serialization — small ADR, wire-adjacent). The edit matrix ships as tests: text edit / turnInto
  → id stable; split → link follows first half; merge → resolves into merged block via collapse
  point; delete → `{exact: false}` with neighborhood; paste → copy gets new ids, link stays on
  original; any amount of concurrent editing → untouched. Plus: range links (anchor pairs) =
  comments machinery; scanning link marks = a backlinks index that cannot rot — the zettelkasten
  mechanic as substrate property, and the docs' opening example.
- **Gutter chrome:** the block-link button beside every block — ~20 lines of app React over
  `useBlocks`, keyed by the same permanent ids the links use. Never touches Zettel rendering.
- **Syntax highlighting:** `editor.decorate("code", tokenize)` through computed marks. v1 code
  block = one block with newlines (no cross-block tokenizer state). Escape hatch documented:
  code block as island hosting CodeMirror for IDE-grade needs.

## 9. Sequencing

1. **DX probe slice** (after the current M3.1c/M3.2 window, before or alongside further nested
   work): Probe 1 as a failing test → `@zettel/editor` facade makes it green. Encapsulates the
   sumTree default, History threading, allocator seeding, agent identity. Probe 2 and 3 follow
   as the second wave with `@zettel/react`.
2. **Paint decorations** — small early slice; syntax highlighting + authorship coloring as its
   two consumers; gates: differential with decorations, offset map asserted identical with/
   without, retokenize counter, mark×token seam test.
3. **Attribution exposure** — thin readers (`authorOf`, `authorship`, provenance, windows).
4. **`showDeleted` projection mode** — the track-changes reading; small model/projection slice.
5. **Widget decorations** — deferred until ghost text demands the inline illusion; v0 is the
   overlay card.
6. Fenced `change()` helper; wire/sync ADRs (with external review — see below) when transport
   work begins.

## 10. Open questions for the probe

Package naming (`@zettel/editor` vs `@zettel/core`); command-sugar surface size (start ≤ 10);
PositionId URL serialization format; dead-link target UX (tombstone neighborhood vs notice);
whether `useBlocks` ships rect-tracking or leaves measurement to userland; agent-id privacy in
shared URLs (opaque encoding). When wire/sync ADRs are drafted, invite external review from
someone with E2EE-editor scars (Nik Graf is the named candidate — Serenity Notes/Secsync).

---

*The recurring finding of the DX discussion, recorded so the docs keep its tone: mentions were
already an inline object; block links were already ids; gutter chrome was already stable
identity; syntax highlighting was already the mark pipeline; attribution was already the id
format; track changes was already the tombstones. The features nobody planned for cost less
than the ones competitors planned for — that is the tell that the two old decisions (every
position has a permanent name; every tree is a disposable reading) are load-bearing. The DX
layer's job is to hold those two decisions up to the light, not to wrap them.*

---

*Addendum (2026-07-23, advisor): islands declare how they speak — a `describe(island)` ears-facet
joins the facet family when the accessibility reading ships: descriptions computed from model
semantics (axes, merges, liveness, thread state), never scraped from markup. The a11y experience
is a first-class reading, delivered as semantic DOM + ARIA.*
