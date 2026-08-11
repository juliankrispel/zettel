# The time machine — history as a reading — design

**Status:** design agreed 2026-08-11. Branch `worktree-keen-brewing-iverson`, based at `e08f336`
and merged up to local `main` `047206e` (all line receipts below re-verified at that merge).
**Board row:** 11 ("Readings in motion"), claimed `cc/readings-in-motion`.
**Origin:** [`docs/readings-in-motion.md`](../../readings-in-motion.md) (advisor-authored 2026-07-26,
from a design session with Julian). That document is the *origin*, not the specification: it
predates newsprint, ADR 023, and the attention panel, and this slice takes its §1 only. Where the
two disagree, this file wins on fact and that one wins on intent.

---

## 1 · What the world looks like now

The origin document is fifteen days old and three of its load-bearing assumptions moved. This
section is the re-grounding, each item verified in the tree at `e08f336` rather than recalled.

1. **The surface is newsprint, not the homepage.** The origin's §3 places both features "in the
   homepage web surface". ADR 023 made the Store the sole materializer and newsprint was migrated
   to derive from it; the homepage deliberately was not, because it retires at Revision 4
   (CLAUDE.md). Gate: `tools/newsprint/web/store-is-the-materializer.test.ts`.
2. **As-of loading is free at the model layer.** `loadDoc(baseJson, txns, ...)`
   (`tools/collab-proto/src/doc-dir.ts:75`) takes an arbitrary txn list, so any prefix is a
   complete document — the origin's central claim, and it holds. The module is pure and
   browser-safe (no `node:fs`), and the butler already serves both halves (`GET /doc`,
   `GET /txns?since=`, `tools/butler/src/server.ts:616-617`).
3. **The data is already client-side.** `main.ts:878` fetches `/txns`, and the Client retains the
   ordered set in `files()` (`tools/collab-proto/src/client-core.ts:566`). No new network plumbing.
4. **Tick metadata is already written.** `tools/newsprint/web/activity.ts` classifies each
   transaction as `comment` / `reply` / `resolve` / `revision` and carries its thread and anchor.
   The origin's hover slip is nearly free.
5. **One identity, one colour exists.** `packages/marginalia/src/agent-color.ts`.
6. **The origin's §2 ("the arrivals") is substantially built already.** `attention.ts` carries the
   arrival model — arrival-order indexing (never claimed time), burst coalescing, reader-local
   acknowledgement in IndexedDB, and the never-writes-the-record fence. What it lacks is Julian's
   viewport-pill *presentation*. See § 8.

### 1.1 · The engine was already running — a correction ledger entry

This design's first architecture was wrong, and the record of how is worth more than the
conclusion.

The initial proposal put a fresh `replayTo(base, txns, through)` in
`packages/model/src/whole-record.ts`, with `loadDoc` becoming its caller — one replay where there
had been two. It was approved. It was then found that
**`packages/editor-core/src/store.ts` already replays a prefix, and already checkpoints it**:

```
const CHECKPOINT_STRIDE = 64;                              // store.ts:279
const checkpoints: { count: number; doc: Doc }[] = [];     // store.ts:280
```

The Store sorts its log under the same canonical key `loadDoc` uses (`OrderKey {seq, agent,
counter}`, `store.ts:68`), and `invalidateFrom` (`:345`) already performs the scrubber's exact
operation: *resume from the newest checkpoint at or before index X*. Docs share structure, so a
checkpoint is a root pointer, not a copy, and `packages/fuzz/src/store-scaling.test.ts` already
bounds the apply-counts.

So the proposal would have added a **third** replay while claiming to unify two. The time
machine's engine has been running in production since the checkpoint stride landed; this slice is
a reading over competence that already exists.

**Three consequences, each an inversion of something previously stated:**

| was | is | why |
|---|---|---|
| `replayTo` in `packages/model` | `store.docAt(count)` in `packages/editor-core` | The Store owns the ordered log and the checkpoints. Anywhere else is a second engine. |
| `loadDoc` unification is this slice's rent | spun out as a named follow-up (§ 8) | It became a CLI-side refactor across two layers with different constraints. Forcing one engine could be over-unification wearing DRY's clothes. |
| replay joins the whole-record door's denylist as a fifth name | no door obligation at all | `docAt` is bounded (≤ `CHECKPOINT_STRIDE` applies), so it is not an O(record) read; and `@zettel/editor-core` is already imported throughout fenced newsprint code, so this is a new method on a sanctioned import, not a new import. See § 7. |

---

## 2 · Scope

**In:** the time machine (the origin's §1) — an as-of reading of the record, driven by a timeline
strip, read-only by construction.

**Out, and named rather than dropped:** the arrival pills (the origin's §2). They are a *follow-up
micro-slice*, not absorbed and not cut — the attention panel answers "what did I miss" only when
opened, peripheral awareness is a real capability it does not provide, and Julian drew the pills,
which is owner intent on record. See § 8.

The two are separated because bundling a new engine-consumer with a new presentation over an
existing model is two kinds of work in one slice.

---

## 3 · Architecture

### 3.1 · The three homes

| piece | home | why there |
|---|---|---|
| `docAt(count): Doc` | `packages/editor-core/src/store.ts` | The Store owns the canonically ordered log and the checkpoint ladder. |
| as-of reading state (scrub position, tick metadata) | `packages/marginalia/src/` | DOM-free, unit-testable, per the origin's §3. |
| the strip, the scrub chrome | `tools/newsprint/web/` | Inside the read-side fence, by design. |

### 3.2 · `docAt` is a pure read

`docAt(k)` finds the newest checkpoint with `count ≤ k` and applies log entries from there into a
**local** variable. It writes nothing:

- not `docMemo` / `memoCount` — the live editor reads `getDoc()` at every flush-safe boundary, and
  rewinding the memo would regress the live path;
- not `hints` — the reading hint chain is rooted in docs a reader actually read (`store.ts:307`,
  invalidated at `:355`), and a scrub-derived doc is not one;
- not `checkpoints` — **v1 writes no checkpoints even when it derives past a stride edge.**
  Populating them from the read path is a plausible v2, but "should be safe to write shared state
  from the read path" is a sentence with a body count in this repo. It waits for a consumer that
  actually scrubs cold records (§ 8).

### 3.3 · Cost class, stated

`docAt(k)` costs at most `k mod CHECKPOINT_STRIDE` applies **given a populated checkpoint ladder**,
which holds on the live surface because the editor's boundary reads call `getDoc()`, whose own loop
is what pushes checkpoints (`store.ts:322`).

**On a consumer that has never derived — a headless reader, a fresh Store — `docAt(k)` is O(k)
applies from base.** This is written down rather than assumed so that the day someone builds such a
consumer, the surprise is a spec read and not a debugging session.

### 3.4 · Data flow

```
store.docAt(k)  ─→  project(doc)  ─→  renderChild(...) into a plain <div>
                                            │
                                            └─ no contenteditable is ever written
```

No `applyExternal`, no second materializer: ADR 023 is untouched and
`store-is-the-materializer.test.ts` stays green without amendment.

---

## 4 · Read-only by construction

Scrub mode does not mount an editor with writes disabled. It is a **different rendering path**.

| | live mode | scrub mode |
|---|---|---|
| doc | `store.getDoc()` | `store.docAt(k)` |
| DOM | `mount()` → `render()` | `project()` → `renderChild()` |
| editable | `contenteditable="true"` | attribute never written |

**The seam is exact.** `render()` hardcodes `contenteditable="true"` on its root
(`packages/view-dom/src/render.ts:335`), so scrub mode *cannot* call it. `renderBlock` (`:303`) and
`renderChild` (`:330`) are exported and set no such attribute. The past therefore renders through
the **same block renderers as the present** — identical typography and structure, which is what
makes a cross-fade between them trustworthy — without the editable root.

This is `index.html`'s own doctrine at line level: *"An editable surface is a PROMISE THE JAVASCRIPT
MAKES, and it can only make it once it can keep it."* In scrub mode the promise is not made. A
keystroke has nowhere to land because there is no editable node — unconstructible, not refused.

### 4.1 · Entering scrub: three boundaries

Teardown is the honest form (a hidden editable root is still an editable root to everything but the
eye), and it has hazards that hiding does not:

1. **Flush first.** Entering scrub flushes the commit scheduler. A teardown that drops an
   uncommitted keystroke is data loss wearing a feature.
2. **Defer to the composition boundary.** Tearing down mid-IME is the exact disturbance the
   composing-authority gate exists to prevent; the scrubber reads the same boundary everything else
   on this surface reads, rather than inventing a second answer.
3. **Presence pauses, stated.** `selectionFrame(doc, from, to)`
   (`tools/newsprint/web/selection-presence.ts:69`) resolves anchors *against a doc*, so
   broadcasting from a past doc hands peers at head anchors that resolve to the wrong text. On
   entry: stop broadcasting and `POST /selection/clear`, so no stale frame lingers on a peer's
   screen. Per ADR 021 the absence is announced in the scrub chrome, not left to be discovered.
   The seat's stream obligation is unaffected — scrubbing is a reading, not a disconnection.

### 4.2 · Leaving scrub

Re-mount at head. **Decided for v1: the selection is not preserved, and the chrome says so** — an
acceptable v1 per ADR 021's stated-absence rule. Anchor-based restoration was ruled permissible if
cheap; it is deliberately *not* taken in v1, so that the plan has one behaviour to build and one to
gate rather than a conditional. What this may never be is undefined.

---

## 5 · The surface

- **The strip** — one tick per log entry, coloured by `agentColor(agent)`. The log is already
  canonically ordered, so tick order *is* replay order, re-derived from nothing.
- **The slip** — agent, claimed time, and the transaction's kind from `activity.ts`'s existing
  classifier. The time is rendered as a **claimed** time, per `attention.ts`'s pin (1): `meta.time`
  is an unverified writer assertion and may label but never sort. **It has two entry paths, and both
  are real:** hover, and *focus* — ←/→ scrubbing surfaces the current tick's slip without a pointer.
  The scrubber is keyboard-driven by design, and a hover-only slip makes the keyboard user scrub
  blind. Each path carries its own gate, and both assert **the visible slip on the rendered
  surface** — never that a formatting helper returns the right string, which is the layer-local
  green that lets a tested-but-unreachable helper exist.
- **Drag, ←/→ one transaction.** Scrub position is UI state and never record content.
- **Cross-fade at the house 160 ms** — on the blocks that CHANGED, not on the surface.

### 5.0 · The changed blocks are a lookup, not a diff

Scrubbing one tick is *applying one transaction*, and that transaction's ops already name the
positions it minted, tombstoned and marked. So "which blocks changed" is the transaction's own
**footprint**, resolved to block ids through `blockSpanAt` — the same trick the attribution mockups
describe for the memoir: *the ids are still in the text; hovering a row is a lookup, not a diff.*
The scrubber is the memoir animated and inherits it.

- **Single step:** resolve the tick's op footprint to block ids; fade those nodes.
- **Multi-step jump:** union the footprints across the range. Bounded by **the ops in the range**,
  never by the record.
- **Threshold degradation, deliberate:** when the union covers most of the visible blocks, fall back
  to fading the whole surface. At that scale "everything changed" is the accurate message, not a
  shortcut.
- **Reduced motion:** no fade at all. That branch is the accessibility path, never the design.

**Why this is not polish.** A whole-surface fade on every position change says "something changed
somewhere" — which the tick you just moved already said. Dragging across forty ticks becomes forty
full-page pulses that hide the very information scrubbing exists to show. The scrubber's whole value
over a slideshow is that **the change points at itself**.
- **"Viewing the past — return to now"** — an unambiguous, always-visible exit.

### 5.1 · The rail during scrub

The rail's cards anchor to rendered rectangles of the *present* document. Left live during scrub it
points at wrong geometry; left blank it is a quiet absence. **Decided for v1: the rail is dimmed
and labelled "threads shown at now."** Hiding it with the scrub chrome carrying the same sentence
was ruled equally acceptable; dimming is chosen because it keeps the page's geometry stable across
the mode change, so entering scrub does not reflow the reading. Either way the absence is stated,
not discovered.

### 5.2 · Cut from the origin, with come-back triggers

- **Editions / heavy publish-point ticks.** Revision 3 and 4 are homepage-record concepts and the
  homepage retires. Re-earnable when a record has editions.
- **"The rail shows threads as they stood then."** The rail reads threads via `readThreads`, one of
  the fenced unbounded reads. Re-deriving it per scrub frame is the fenced class arriving
  *per frame* — and a layer added later and made compliant later is a layer that was never
  compliant (`agent/margin-brainstorm` counter 1172). **Come-back trigger: row 1's fallback
  migration**, which is the change that makes the read bounded — tied to a fact, not to anyone's
  memory.

---

## 6 · Gates

Each is written so that green means what it claims.

1. **Equivalence — write this one first.** `docAt(k)` ≡ `loadDoc(base, txns ≤ k)`, compared by
   `docDigest`, over the live `docs/margin.zettel` record. If the two engines ever disagree the
   whole feature is a lie, and this is red-first provable.
   **Bounded by sampling, and the banner says so:** every checkpoint edge (`k ≡ 0 mod
   CHECKPOINT_STRIDE`, and ±1 around each), both endpoints, and a deterministically seeded handful
   of interior `k`. Stride edges are where a resume-from-checkpoint bug lives; "every k" is a cost
   that grows with the record forever. Reading a live record in a test is sound — the covenant bars
   *writes* — and a real aged record is the aged-fixture doctrine at its best.
2. **Purity.** Memo state, `memoCount`, and hint-chain identity are unchanged across a `docAt`
   call, and a keystroke after a scrub session still takes the fast path — asserted on the existing
   apply-counters, never wall time.
3. **Unconstructibility.** No node in the scrub subtree carries `contenteditable`, and no dispatch
   path is reachable — proved by injecting a write attempt and showing it finds nothing, not by
   asserting a flag.
4. **The three boundaries.** Type-then-immediately-scrub lands the transaction (flush); scrub entry
   defers while composing; entering scrub emits exactly one `selection/clear` and zero selection
   frames thereafter. The record's txn count is unchanged by any amount of scrubbing.
5. **The footprint fade.** A tick whose transaction touched one block fades exactly that block's
   node and **no sibling**; a two-block transaction fades two; a jump past the threshold fades the
   surface. Red-first: the single-block case must fail when the implementation fades everything.
6. **The slip, on both entry paths.** Hovering a tick shows a slip carrying agent, kind, and the
   time labelled as claimed; ←/→ scrubbing shows the current tick's slip with no pointer involved.
   Both assert the rendered surface.
7. **Real Chromium.** The strip and the fade are geometry, and jsdom has been wrong about geometry
   five slices running (board row 17).

---

## 7 · Coordination with `agent/whole-record-door`

**Net obligation: none.** Both obligations this design once owed that branch dissolved:

- The **fifth-name receipt** evaporated because `docAt` is bounded, not O(record).
- The **scoped-import exemption** lost its concrete first instance, because `@zettel/editor-core`
  is already imported throughout fenced newsprint code — the Store is the editor's spine and was
  always going to be in any C-flip bounded-import set. `docAt` is a new method on an
  already-sanctioned import. The exemption question reverts to the `comments.ts`-at-flip note that
  branch already records.

What travels is an **FYI**: the scrubber is a fenced consumer of a bounded Store read, and it needs
nothing from the door.

---

## 8 · Named follow-ups

1. **The arrival pills.** Julian's viewport-edge slip with a directional arrow, click →
   smooth-scroll → arrival tint, in-view tint without a slip, coalescing one slip per direction,
   reduced-motion path. Rides `attention.ts`'s existing model; no new model work.
2. **"Decide, with receipts, whether one replay pays rent."** Framed as a question, not a mandate:
   the Store's incremental checkpointed replay has no meaning in a one-shot CLI load, so unifying
   `loadDoc` with it may be over-unification. If the answer is yes, the signature analysis rides
   along — `replayTo` must take the skip and quarantine sinks from birth, or `loadDoc` cannot
   delegate without abandoning its ADR 021 contract, and the result is two replays wearing one
   name.
3. **Cold-scrub checkpoint population.** Admission trigger: a consumer that actually scrubs cold
   records.
4. **A pasted image during scrub still uploads a blob to the butler's asset store.** The one
   surviving hole in § 4's "read-only by construction", named here rather than left to be
   discovered, and deliberately NOT fixed in this slice.

   `installImageIngest` binds `drop`/`paste` listeners to `$("editor")` once during `load()`
   (`main.ts`), and nothing tears them down for a scrub session — scrub reuses `#editor` as its
   render target, so those listeners are still live over the rendering of the past. `image-ingest.ts`
   then `await`s `uploadImage(...)` **before** calling `onInsert`, and `onInsert` is what reaches
   `writer.image` → `ensureFlushed` → the `editorReady` refusal. So the order is: **the blob lands
   in the butler's asset store, and only then does the mint refuse.**

   What is and is not true, precisely:

   * **The RECORD is safe.** No transaction is minted, nothing is posted, no txn file is written,
     and the local allocator learns nothing. The refusal is still atomic with respect to the thing
     `editorReady` was added to protect — `scrubber.e2e.ts`'s "scrubbing writes nothing to the
     record" gate holds, and it holds for the right reason.
   * **"Read-only by construction" is not true at the MEDIA STORE.** Scrubbing can leave an orphaned
     asset behind: a blob with no block referencing it, uploaded by a reader who was only looking.
     That is a storage smell and a (small) unauthenticated-write surface, not a correctness break.

   The honest fix is not another refusal inside `writes.ts` — by then the upload has already
   happened. It is to make the ingest **unconstructible for the duration of a scrub session**, the
   same doctrine § 4 applies to the editable node: destroy the ingest handle in `destroyEditor`
   (`installImageIngest` already returns a `destroy()` that removes every listener) and re-install
   it in `mountEditor`, so a scrub session has no paste target at all rather than one that uploads
   and then declines. Admission trigger: the next slice that touches either the ingest wiring or the
   scrub entry/exit pair — they should be made to share one lifetime.
