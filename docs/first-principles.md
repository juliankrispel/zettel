# First principles — the why-book

*Every representational choice in Zettel, interrogated from scratch. Each entry takes a decision
that could pass as convention, runs the counterfactuals honestly, and returns one of two verdicts:*

- ***Bedrock*** *— a semantic or mathematical fact forces this form; the alternatives fail by
  construction, not by taste.*
- ***Choice*** *— a genuine open decision wearing convention's clothes; the entry records what was
  traded and what would reopen it.*

*The design constitution (HANDOVER.md, ADRs 001–…) records what was decided. This document records
why it could not have been otherwise — or admits that it could. Started 2026-07-23 from a question
Julian asked: "why is bold a range and a paragraph a marker? Let's interrogate all questions like
this."*

---

## 001 · Points occupy, ranges annotate — why paragraphs are markers and bold is a mark op

**Verdict: bedrock.**

**The question.** Structure lives *in* the sequence as markers holding seats; formatting lives
*beside* it as range ops over named positions. Both are "the convention" in editor design. Is there
a principled reason, or habit inherited from word processors?

**The asymmetry.** Ask what each thing is, semantically. Paragraph structure is a **partition**:
every character belongs to exactly one block; blocks are contiguous, exhaustive, non-overlapping.
Bold is a **subset**: sparse or empty, overlapping freely with italic and links, each character in
any number of marks. These have different mathematics:

> A partition of a line is fully determined by its cut points. One point per boundary, no partner
> needed — the next cut implicitly ends what the previous began. **Any set of cut points induces a
> valid partition.** A subset has no point representation: it needs its extent stated — a start and
> an end.

**Why it matters under concurrency.** Because any set of cut points is a valid partition, merges
*cannot produce invalid paragraph structure*. Two agents splitting and joining blocks concurrently
yield some partition — possibly surprising, never malformed. Invalid states are not corrected; they
are **unrepresentable** — the strongest move in the design vocabulary, and the marker form gets it
for free. The hottest structural edits (Enter, Backspace-join) are single-point insert/tombstone:
atomic, no concurrency window.

**The counterfactuals, run honestly.**

- *Paragraph as range* — ranges must tile. Tiling is a relational invariant, so every concurrent
  merge needs gap-and-overlap corrections in the hottest path in the editor. Enter becomes two
  coordinated range edits (shrink one, create another) with a concurrency window between them.
  Split/join — the most frequent structural operations in existence — stop being atomic. Fails.
- *Bold as point (toggle tokens)* — formatting state becomes a parity scan from the left. Deleting
  one toggle flips everything downstream (the runaway-tag failure). Concurrent toggles merge into
  parity nonsense. Tombstoned toggles entangle liveness with formatting semantics: if dead toggles
  still count, formatting can never be removed by deletion; if they don't, deletion bleeds format
  to the end of the document. Fails both ways.
- *Bold as paired open/close tokens in the sequence* — improper nesting under concurrent merges
  (open-A open-B close-A close-B) demands pairing/nesting corrections inside the shared text flow;
  overlapping marks (bold 1–10, italic 5–15) cannot pair without splitting, which is the DOM's
  `<b>…<i>…</i></b><i>…</i>` disease — the tree re-entering through the back door. Fails. (This
  graveyard is why Peritext exists; reference [2] in the lineage.)

**The principle, stated better than the convention was.**

> **Properties that partition the text ride the cut points. Properties that subset the text ride
> range claims. Things that occupy take seats.**

The rule *predicts* the rest of the system instead of describing it: headings are the same marker
inflected (block-kind partitions); alignment and language belong on markers (they tile); links,
comments, suggestions are ranges (they subset); islands are occupants (they take one seat).

**Where the principle strains — named honestly.** Containers. A blockquote holding three paragraphs
is neither partition (it nests) nor subset (it is structural). This is exactly the one region where
Zettel pays real correction machinery: markers with parent references, orphan adoption, cycle
breaking. The corrections layer exists in proportion to distance from the clean forms — text pays
nothing, partitions pay nothing, marks pay only LWW, **nesting pays corrections**. The cost lands
precisely where the mathematics says the representation is weakest; that alignment is evidence the
rest of the map is drawn right.

**Corollary for unification-minded readers.** Marks are not outside the system. They speak entirely
in the sequence's language — anchors are permanent position names, tombstones keep those anchors
resolvable, mark ops append to the same convergent record, ties resolve by the same deterministic
order. The record is one log: named seats, plus statements about named seats. What differs is only
occupancy.

---

## The docket — questions awaiting interrogation

Each of these currently answers "that's the design." Each should answer "here is the fact that
forces it" — or be honestly reclassified as a choice.

- **002 · Why LWW for mark conflicts, rather than keeping both values (multi-value register)?**
  Stakes: whether concurrent bold+unbold has a principled winner or surfaces both intents to the UI.
  Suspected: choice, with strong pragmatic grounds (ADR 012's determinism-over-causal-intuition
  trade already prices it).
  **Sharpened 2026-07-25 — the prior question is not *whether* LWW but *which order*.** Zettel's LWW
  is `pidCompare`: agent-name first, counter second. Agent names carry no time, so the register is
  **atemporal** — *the record is append-only, but the newest append doesn't win.* A later agent's
  override loses to any earlier claim with a bigger pid. ADR 012 §(c) states this and prices it for
  undo; [the marginalia finding](mark-lww-atemporality-finding.md) shows the first case where it
  silently breaks working machinery (the gloss→island migration routed around id-order via append
  order, and `serialize()`'s `pidCompare` canonicalization takes that route away), and shows the
  blast radius is every `pidCompare` register — mark values, liveness claims, `setResolved`,
  reactions, table axes. Where correctness holds today it holds because something *other than* the
  LWW order does the work (a tombstone, a same-agent counter chain, or no contention at all). So the
  entry must run three counterfactuals, not one: multi-value register; **temporal LWW** (Lamport/HLC
  ahead of agent name — does convergence survive?); and **unconditional retirement** (a `remove` over
  an add's exact anchors retires it regardless of pid, so retirement stops being a popularity
  contest). Note the constraint that makes this hard: the current winner is a commutative, idempotent
  max over every op that ever touched the atom, which is *why* all delivery orders agree — any
  temporal key must keep that property. Verdict likely **choice**, and one with a live cost.
  **Cost measured 2026-08-18 — the docket now has a corpse.** The liveness register (not the mark
  register) corrupted a real document: a whole-block `revise` from `advisor/claude` lost **all 227**
  of its deletes to a `julian` stamp laid 11 minutes earlier by an undo that changed no text, while
  every one of its inserts landed, producing old and new text woven together character by character.
  Three things the docket did not anticipate: (1) it is **not a race but a permanent bar** — no
  counter `advisor/claude` can ever mint outranks a `julian` stamp, so the seat is barred from those
  positions for the life of the record; (2) **every agent seat in this repo is namespaced and so
  sorts below the bare human seat `julian`**, making this the general case rather than bad luck;
  (3) it **converged** — every replica agrees on the corrupt text, which is why ADR 012's reserved
  escalation (scoped to "a genuine divergence") does not trigger on its letter though it does on its
  spirit. A reachability bug, not a convergence bug. Ruling request and the three-world replay proof:
  [mark-lww-atemporality-finding.md](mark-lww-atemporality-finding.md) § "Field corruption 1".

  **CLOSED 2026-07-28 — the question was malformed, and its real shape is the answer.**
  [ADR 019](decisions/019-retirement-by-name.md) (implemented, board row 10). LWW by pid is the
  tiebreak **for the genuinely concurrent**, and for that it is fine: two agents who never saw each
  other's claim have no "last", so any deterministic winner is as defensible as any other.
  **Supersession is not a tie and never was.** *I saw your claim and I am replacing it* is a
  causal statement, and encoding it as a race meant the outcome turned on alphabetical order.
  The mistake was **using one mechanism for two meanings** — and the record already contained the
  correct precedent all along: **positions die by name** (`livenessId`, the text tombstone). ADR 019
  is that same clause extended to claims, and it needed no clock: the retired set is a grow-only set
  of op ids, so the commutative-idempotent property the entry worried about is preserved for free
  rather than defended. Of the three counterfactuals the entry asked for, **unconditional retirement
  won, sharpened into retirement-by-NAME** (naming the id rather than matching anchors, so a later
  add with a new name is untouched by an earlier remove). Multi-value register: not needed —
  MVR answers the tie, and the tie was never the problem. Temporal LWW: **declined for now, not
  refuted**; it remains available *on top of* this if causal recency is ever genuinely wanted, and
  loses nothing by going second.

  **Verdict: choice — but the interesting finding is that the question hid a category error.**
  The residue for the docket is a new question worth its own entry: every other `pidCompare`
  register (liveness, `setResolved`, reactions, table axes) inherits the *pattern* but not the fix.
  Each currently holds because something other than the LWW order does the work. They should be
  retired-by-name one at a time, when their atemporality actually bites — not pre-emptively.
- **003 · Why tombstones forever, rather than garbage collection?** Stakes: the memory trade
  (homepage § 10) and every anchor guarantee. Suspected: bedrock *given* the anchor promise;
  the real question is whether archival epochs are a boundary of the promise or a breach of it.
- **004 · Why do islands nest by value rather than by reference?** Stakes: transclusion — the same
  table appearing in two documents; Zettelkasten-grade block reuse. Suspected: **genuine choice**,
  possibly the largest one in the model. By-value kills cycles structurally (001's cousin) and
  keeps documents self-contained; by-reference is what a linking/transclusion product wants.
  This one deserves its interrogation before the wire protocol lands.
- **005 · Why is hierarchy parent-references-plus-corrections rather than nesting markers
  (open/close container tokens)?** Stakes: the entire corrections layer for containers. Note 001
  already proves container *pairs* fail like bold pairs fail; the live alternative is depth
  attributes vs parent refs.
- **006 · Why text as individually-named atoms (RLE-compressed) rather than string values in an
  op log?** Stakes: memory model, interleaving guarantees, id-per-character addressability (block
  links, attribution grain).
- **007 · Why does selection live outside the model?** Stakes: whether cursors/presence are
  document content (Lexical-style) or ephemeral readings. Connects to the ghost-text decision
  (in-model rejected — ADR 006 would tombstone rejected suggestions forever).
- **008 · Why mechanical insertion-authorship rather than inferred intellectual credit?**
  Already priced in § 10 (nuance for exactness); the entry should record the counterfactual
  (heuristic blame) and why the record refuses to speculate.
- **009 · Why is correction policy frozen format semantics rather than versioned per document?**
  From the fourth-trade discussion: changing read-time corrections re-reads every old document.
  Interrogate: could correction-policy versions travel *in* the record (an epoch-like stamp)?
- **010 · Why one continuous sequence per document, rather than a set of sequences (one per
  block, Draft.js-style)?** The founding question, deserving its own entry with the seat-number
  war stories as evidence.

---

*Method note: an entry is done when both counterfactuals have been run to failure or to parity —
"fails by construction" earns bedrock; "survives with different trades" earns choice, and the
trades get written down. Entries may cite fuzz counterexamples and war stories as evidence; the
best interrogations end with a sentence that predicts a future design decision.*

- **012 · Why is the record's transport "any dumb relay", and what does the claim cost when the relay
  is never run?** Raised 2026-07-25 by a worked failure, not a thought experiment. The sneakernet
  premise (ADR-adjacent, `docs/sneakernet-collab.md`) is that append-only per-transaction files need no
  smart server — git, a USB stick, or email will do. For the record's whole life until 2026-07-25,
  `site/homepage.zettel`'s 86 transactions had **never been committed**: they existed as untracked files
  in **one** working tree, so the transport had never actually transported and the property was
  unverified precisely where it was load-bearing. **The relay has now been run once (`0469f45`)**, which
  is the entry's first datum rather than its closure: it immediately paid out by making a latent
  misprojection visible to CI (see the block-19 defect in the finding). The
  live cost is not theoretical — a git *worktree* materializes only committed files, so every worktree
  session silently reads a **stale replica** (9 txns, not 86; 0 islands, not 23; 0 contended mark
  groups, not 2), and every "verified against the record" claim from such a session is copy-relative
  without saying so. [The marginalia finding](mark-lww-atemporality-finding.md) is the worked example:
  its own first revision audited the stale copy and mis-stated the state of the artifact it was written
  to protect. Stakes: whether "dumb relay" is bedrock (the file-per-txn shape genuinely needs nothing
  else) or a **choice** that quietly assumes a replication step nobody has had to perform yet — and
  what the model owes a reader who cannot tell which replica they hold. Note the irony as evidence, not
  decoration: in a system whose thesis is that state diverges honestly and readers reconcile, the
  authors' own tooling diverged and the readers did not reconcile. Suspected: bedrock for the *shape*,
  choice for the *guarantee*. **The cheap invariant is now house practice: quote a replica identity —
  txn count + digest — with any claim about record state** (e.g.
  `txns=86 · positions=12716 · digest=sha256:f5dd53e526c7bc3b`).

  **Sub-question closed (2026-07-25): should that identity be *stored* in the record — a manifest the
  loader checks — rather than computed? No, and the transport's own theorem is the reason.** A committed
  manifest is a **single file that every transaction append must rewrite**. Two agents appending
  concurrently would then conflict *on the manifest* — surrendering precisely the no-conflict property
  the append-only directory exists to provide. (One file per transaction, named by agent and counter
  range, is chosen so that concurrent appends touch **disjoint** paths; a shared mutable index
  reintroduces the write contention the shape was built to avoid, and would do it on the hottest path in
  the protocol.) So the payload stays self-describing the only way that composes: **identity is computed
  from the files — digest plus count — never stored beside them.** The failure mode of the alternative is
  the decisive argument: a stored manifest that disagreed with the files would not even function as an
  alarm, because there is no ground truth to arbitrate between them — it would simply be **a second
  replica, free to diverge**, and the whole problem this entry exists to name is replicas diverging
  unnoticed. Verification therefore stays **convention plus computation**: the convention is quoting the
  identity, the computation is deriving it from the bytes you actually hold. What remains open for the
  entry proper is the original bedrock-vs-choice verdict on "dumb relay" itself.

- **011 · The anchored marginal island — one mechanism, many registers.** Gloss and comment
  converged (deliberately) on one shape: anchor mark valued with a handle → island with a
  body slot, resident in marginalia. What distinguishes them is not structure but **audience,
  encoded as the type name**: comments address collaborators and never publish; glosses
  address readers and always publish. The type is the interpretation's first word — folding
  them into one type with an "audience" flag would hang the publish boundary (workshop
  chatter vs the work) on a per-annotation prop, one typo away from shipping private
  discussion to readers. Suspected bedrock *given* the publish boundary. The entry should
  also name the family's future members (footnotes, suggestions) and the conversion
  workflow between registers (promote-to-gloss), which the shared shape makes cheap.
