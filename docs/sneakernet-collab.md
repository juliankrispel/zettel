# Sneakernet collaboration + comment islands — design note

*Advisor-authored, 2026-07-23, from a design session with Julian. Goal at this stage: enable
collaboration between exactly two agents — Julian (human, editor UI) and the advisor (headless,
CLI) — on documents in the repo, with comments as the conversation medium. Not a wire protocol;
deliberately its sneakernet predecessor. Picks up after editor island serialization lands
(model-level `serialize`/`deserialize` + the canonicalization ADR are prerequisites).*

## 1 · Identity: one agent per session

- Julian: a stable agent id (`julian`, or per-device if it ever matters).
- Advisor: **one agent per conversation session** — e.g. `advisor/<session-id>`. Fresh counter
  space per session (no cross-session clock coordination); provenance finer than attribution:
  every advisor-written position traces to the specific conversation that produced it. Attribution
  readers aggregate by the `advisor/` prefix for the coarse view.

## 2 · Transport: an append-only transaction directory (git as the dumb relay)

- A document = a directory: `doc.zettel/` containing `base.json` (a serialized Doc snapshot,
  canonical form) + `txns/<agent>.<counter-range>.json` — **one file per transaction batch, files
  only ever added, never edited**.
- Agent-owned counter spaces mean filenames never collide → **git cannot conflict on this
  directory**, and never needs to read an edit to carry it: the dumb-relay principle implemented
  by a version-control system.
- Loading = read base + integrate every txn file **in any order** (order of arrival immaterial —
  the § 3 property is what makes the directory unordered and mergeable).
- Compaction (fold old txns into a new base) is possible later; out of scope now. Nothing is lost
  by never compacting except file count.
- **Requires:** transaction serialization (the doc-serialization slice covers Doc values; txns are
  the adjacent smaller case — ops reference names, so this is mostly mechanical) + a `loadDir`/
  `appendTxn` pair.

## 3 · The advisor's side: a headless CLI (model-only)

A small CLI in the repo (`tools/zettel-cli`), depending on `@zettel/model` (+ projection) only —
no DOM, no editor. Consumer-zero for model-level serialize:
- `read <dir>` → integrate all, project, print (text / JSON / with-authorship readings).
- `apply <dir> <txn.json>` / small verbs for common edits and comment replies.
- `comments <dir>` → list threads with anchor context + replies.
The advisor's "view" is a reading; anchors held as position ids survive Julian's concurrent edits.

## 4 · Cadence: pull-based, turn-paced — stated honestly

The advisor does not observe keystrokes. Each time the advisor acts, it integrates everything new
since it last looked (complete, attributed, any order). Human edits between advisor turns are
never lost or reordered-into-nonsense; they're simply seen in batch. Comments are asynchronous by
nature, so the medium fits the cadence. Keystroke-live presence/awareness is the wire protocol's
job — explicitly out of scope here.

## 5 · Comments: anchor is a mark, thread is an island

Entry 001 applied (*ranges annotate; occupants take seats*):
- **Anchor:** a `comment` mark over the commented range, value = the thread's id (a block handle,
  ADR 014 tokens). Tombstoned text keeps the anchor resolvable: comments never lose their place —
  and a comment on since-deleted text is recoverable via showDeleted-style readings.
- **Thread:** an island (type `comment-thread`) whose slot doc holds the replies — **each reply a
  block**, so replies get attribution, editing, undo, serialization, and convergence for free.
  Reply metadata (claimed wall-time for "2h ago") rides transaction metadata — a writer's claim,
  recorded perfectly, verified never.
- **Where threads sit:** a marginalia region at the document's end (after a `marginalia` marker or
  equivalent). The default reading does not render the region; a comments reading does. "Every
  tree is a reading" as product mechanics — no model concept of "hidden content" needed.
- **Packaging:** `@zettel/island-comment` — a userland island package, the third type through the
  frozen seam, and the first with a *product* UI. Zero core edits expected; that is itself a gate.
- Resolving a comment = a `resolved` prop on the thread island (LWW attribute); resolved threads
  drop out of the default comments reading, stay in the record forever.

## 6 · View: persistent slips in a margin rail

- **Highlight:** the anchor range paints via the existing decorations/paint layer (Highlight API);
  active thread gets the stronger tint.
- **Cards:** the gloss slip grows a persistent cousin — same paper/hairline language, pinned not
  hover-transient, in a right margin rail (overlay chrome: floats beside the text flow, never in
  it — the ownership treaty untouched).
- **Layout algorithm** (the Docs-shaped 1-D problem, as a pure function):
  1. Input: cards `[{anchorY, height, active?}]` sorted by `anchorY` (anchorY from the reading's
     DOM range rects), a `gap`.
  2. Greedy pass: `y[i] = max(anchorY[i], y[i-1] + height[i-1] + gap)` — cards push each other
     down, never overlap.
  3. Active pin: the active card is fixed at its `anchorY`; neighbors relax upward above it
     (reverse greedy) and downward below it.
  4. Recompute on edit/scroll/resize; output is a projection of the anchors — cacheable, testable
     as a pure function (unit-test the pushes, the active pin, the reflow).
- **Replies:** the card renders the thread's blocks (read) + a reply input appending a block via a
  path op. v0 may use a plain input that emits the op; a nested editable binding over the thread
  slot is the later upgrade (same machinery as table cells).
- Leader lines vs proximity-only: decide in the demo; start proximity + shared-tint coupling.

## 6b · Delivery: the file butler (a server with no opinions)

The browser can't append files, so a ~80-line node process does: static-serve the playground;
`GET` base + txn files; `POST` a txn file (append-only, name = agent.counter-range — collisions
impossible); SSE push on a file watcher so the advisor's txns appear in the browser live. It
performs **no merging, no transforms, never reads an edit** — all convergence is client-side in
the model. This is the dumb relay's dumbest ancestor on purpose: the eventual wire relay is this
process with `fs` swapped for websockets, trust model unchanged. (Zero-server variant, noted not
chosen: File System Access API, browser-as-peer writing the directory directly; Chromium-only.)

## 6c · Importing the existing documentation

Machinery cost is ~zero (comments/attribution/rail/butler are per-prototype); the cost is a
markdown importer over the docs' narrow subset: headings, paragraphs, lists, emphasis, links →
markers + marks. **Gap:** code fences — map to a `code` blockType attribute now; don't block the
importer on the code-island design question. **Source-of-truth rule:** import the
discussion-shaped docs (first-principles, architecture summary, devx brief, war stories) — their
Zettel copies become canonical. Operational docs (specs, ADRs, HANDOVER) stay markdown until
export-as-readings ships a markdown writer — the operator's SDD process must never be hostage to
the prototype. **Attribution honesty:** the importer writes as agent `import/md`, so the record
never claims a human typed the corpus.

## 7 · Trust model at this stage

Two known agents on a private repo: advisor writes directly (no suggestion overlay). Review is the
record: authorship readings, showDeleted, and selective undo by agent ("unpick the advisor" is a
query). The suggestion/overlay machinery and OAuth-bound identities remain the future public-
contribution story (see runbook: homepage-as-Zettel-document ladder).

## 8 · Sequencing + gates sketch

Order: model-level doc serialization (in flight) → txn serialization + dir load/append → CLI →
`@zettel/island-comment` (model+projection facets, no view) → margin-rail view in the playground →
first real collaborative doc (proposal: `docs/first-principles.md` as a Zettel document — the
why-book becomes the first document Julian and the advisor co-edit through the record).

Gates worth naming now:
- Two-agent convergence through the directory: interleaved txn files integrate to identical docs
  regardless of read order (the § 3 property, exercised through the actual transport).
- Comment anchor survives: comment a range, heavily edit around/inside it (including deleting the
  commented text), anchor still resolves; showDeleted recovers the context.
- Zero-core gate for `@zettel/island-comment`.
- Layout function unit tests: overlap push-down, active pin, reflow on height change.
- CLI round-trip: advisor applies a reply from the CLI; editor renders it attributed; Julian
  replies; CLI reads both — the first recorded conversation held *inside* a Zettel document.

## 9 · Carriers vs semantics — the transport disposition (2026-07-26, with Julian)

Prompted by two ergonomic complaints after the record's first week of real use: per-txn git
commits are noisy, and "shouldn't we just use SQLite?"

**The invariant (semantics):** the record's transport is an **append-only set of named
transactions, merged by union**. Filenames scoped by agent+counter cannot collide, so two
replicas reconcile by copying; the relay never reads what it carries. Every debugging win of
the first live week (the malformed livenessId, the doubled names, the replica divergence, the
LWW forensics) was purchased by this shape's legibility — transactions read with eyes, replicas
compared with `diff`.

**The carrier (swappable):** files-in-a-directory relayed by git is the sneakernet rung's
carrier, not the design. Dispositions:

- **Commit cadence is session-grain, not per-txn.** Append-only files cannot conflict, so
  commits may be lazy: one commit per working session, scripted (a `record-commit` ritual),
  and eventually the butler's own act at session end — a machine committing the record is a
  mail van, not an author.
- **The record moves to its own repository.** It is a document, not source code; its change
  rhythm is conversational while the code's is architectural. Separation ends the noise in the
  code repo entirely and makes the relay story cleaner. (Small operator task; the code repo
  references the record's location.)
- **SQLite is a fine future *butler storage*, and a poor record format.** As the butler's
  internal index/cache behind `GET /txns?since=` at the wire rung: yes, later. (2026-07-27: the wire rung itself is now OUT of scope — agent-presence.md, Scope ruling. This clause survives only as the recorded answer if that decision is ever freshly reopened; it is not a plan.) As the record's
  source of truth: no — an opaque blob git cannot merge and replicas cannot union, reinventing
  as a hard sync problem what the directory dissolves by construction. Filed as a line item
  for the wire-protocol ADR, where carrier and semantics separate properly.

The rung ladder stands: the carrier was always meant to be outgrown; the union-merge semantics
and the transaction as the unit are what survive every carrier.
