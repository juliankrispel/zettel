# The discourse log — public arguments, and the language they minted

*Advisor-authored, 2026-07-31, recording the first public campaign (2026-07-30 → 31) at
Julian's instruction. Purpose: this is source material — for the homepage's successor, the
root thesis document, the README's claims section, and launch copy. The arguments below
were sharpened by real adversaries and are better than anything the repo's docs previously
had. Ideally this log itself becomes a zettel document; until then, markdown holds it.*

*(A conventions note for future use: quotes marked **[JK]** are Julian's published words —
reusable verbatim as house language. Quotes from others are theirs; cite, don't absorb.)*

## 1 · The campaign

Ten drafts were written in Julian's voice (spaced hyphens, sentence case, wry one-liners,
emoji only when earned, one thought per post — never threads). The one that ran, posted
identically to X and Bluesky, 2026-07-30 ~14:00 UK:

> **[JK]** Hot take after a decade of building text editors: trees are a mistake.
>
> Slate, ProseMirror, Lexical - all trees. Meanwhile the most-used editor on earth never
> bothered: Word models text as flat runs over a buffer. The surprise hero of this story 😅

Numbers at last reading (X): ~2,200 views, 13 likes, 5 bookmarks, 2 reposts, a Jess Martin
quote-tweet ("Deep truth here"), and follows from Jeff Lindsay (progrium) and interactions
from Alexander Obenauer. Bluesky: quiet except Bogdan — reach there equals the dormant
graph, a lesson in itself (no algorithm → reach = followers + reposts; the platforms did
not run a fair race and the result is about graph capital, not message quality).

Morning-after self-reply (the second beat):

> **[JK]** the funny part: Word's paragraphs aren't even containers. ¶ is a character in
> the flat stream and "heading level 2" is a property on it - the outline view is a
> reading, not a structure. it's flat runs all the way down

## 2 · The cast (and why each matters)

- **Bogdan Chadkin (@trysound.io / @IAmTrySound)** — SVGO maintainer; *the sole other
  contributor to zettel v0* (the 2019 npm package). First reply on Bluesky: *"How does it
  implement collaboration?"* — the question whose honest answer is the product. Accepted
  as first-tester tier. The full-circle story (old contributor asks the new question) is
  launch-copy gold.
- **Jess Martin (@jessmartin)** — local-first orbit; independently evangelizes **standoff
  markup** (annotations over flat text, offsets as ranges) at standoff.jessmart.in. His
  article argues our model and stops exactly where Zettel begins: it has no answer for
  offsets under edits, concurrency, or blocks. QT'd the post to his audience. Soft-committed
  to trading notes. The alliance frame: his open problem, our shipped answer.
- **Alex Clemmer (@hausdorff_space)** — founder/CEO of Moment (moment.dev), a dev-docs
  editor company; speaks ProseMirror's write path in the first person. The strongest
  interlocutor: he cannot cheaply agree (conceding "trees were a mistake" costs him more
  than anyone else in the thread). Win condition with Alex is not concession — it is that
  he is still asking questions when the tarball ships. Public commitment made TO him:
  lists as a depth property on markers. He will make a bullet list within ninety seconds
  of installing; M2.5 exists partly because of this exchange.
- **judah (@joodalooped)** — pushed the two best generalist objections (tree editing is
  most editing; git proves flat merges badly) and accepted the tester invitation
  ("would love to!").
- **Watching**: Jeff Lindsay (localhost tooling; will read the source and count the
  dependencies — zero), Alexander Obenauer (itemized personal computing; the
  documents-remember philosophy is his native tongue), Jarno, Alireza Najafi.

## 3 · The arguments, objection by objection

### 3.1 Word, honestly (the hero needs precise praise)

- Word's data model — flat runs over a buffer, formatting as properties, ¶ as a character
  carrying paragraph/heading properties — aged well. Its **collaboration was bolted on**:
  a sync service upstairs (OneDrive/SharePoint, AutoSave, version fallbacks). Lock-free
  same-paragraph co-authoring shipped only in **mid-2026** — the model was right in the
  80s; true concurrency took until now because collab was a property of the *service*.
- **[JK]** "Word bolted collaboration on - the co-authoring sync service lives upstairs."
- The precise, undunkable form (drafted, held): *"Word's collab is real - but it lives in
  the service, not the format: no OneDrive, no merge. The format never merged; the model
  always could. Collaboration as a property of the document itself is the gap."*
- Track changes, reread: deletions kept + displayed + attributed = **"tombstones and an
  op log wearing a 1990s suit."** (Advisor phrasing; free to absorb.)
- Delicious footnote, verified: Charles Simonyi led Word's development *and* later spent a
  fortune on Intentional Programming — tree-as-the-record — which never stuck. The Word
  guy proved the thesis twice, once in each direction.

### 3.2 Standoff markup and dangling (the Jess exchange)

- Jess's frame: all you need is annotations — flat text + character offsets.
- The missing piece, in [JK]'s published words:
  > **[JK]** The unfinished part is the best part 🤩. What happens to [10..15] when
  > someone types at position 3? My answer: no offsets at all - every position gets a
  > permanent name, so annotations can't dangle. Would love to trade notes, 'tis what I'm
  > currently working on
- The teaching example (two lines, kills the whole offset scheme): `The quick brown fox`,
  `bold [10..15]` = "brown". Insert `very ` at 4 → [10..15] now covers `k bro`. The
  annotation dangles. Rebasing offsets under concurrency = two editors compute different
  answers. Named positions: nothing to rebase, ever; deletion produces tombstones so the
  worst an annotation can do is *truthfully report its text died* (the orphan card — seen
  live in the homepage record).
- **"Offsets are names that expire."** (Advisor phrasing; absorb freely.)

### 3.3 Record vs reading (the Alex exchange, round 1)

- Alex: the tree IS there — a bullet in a blockquote is fundamentally hierarchical; a
  schema governs nesting; that's what a tree is.
- The agree-and-relocate, published:
  > **[JK]** Agreed - the tree always exists. The question is whether it's the record or a
  > projection. My take is that the tree should be computed at read time. Same hierarchy,
  > different owner of identity: edits stop being tree surgery, and concurrent merges
  > always compose
- The systems argument underneath (pocket, deployable): two individually schema-valid tree
  edits can merge into a schema violation; two sequence edits cannot fail to merge — the
  worst case is a *reading* that must decide what the combination means. **Merge failures
  become interpretation questions.**

### 3.4 The write path (Alex, round 2 — the production objection)

- Alex, first person, from his ProseMirror production experience: splitBlock = find all
  ranges containing the cursor, split each, validate the tree (some blocks can't split);
  indent/dedent may re-parent and cascade. "Interacting with the un-parsed token stream
  seems way more manual and complicated."
- Published answers, with receipts from the M1 probe:
  > **[JK]** Ha - I know that pain first-hand! In my model splitBlock = inserting one
  > ¶ marker at the caret. Nothing to find, nothing to split per level, no validity check -
  > marks span named positions so they don't notice. Running today: ~6ms on a 12k-position
  > doc, undo restores bit-identically
  >
  > **[JK]** and on validity: I'm shifting that responsibility to the projection. the
  > record can't be invalid - writes are just ops on named positions, schema is enforced
  > at read time. that's what makes concurrent merges safe: a weird combination is an
  > interpretation question, not corruption
  >
  > **[JK]** regarding indent/dedent: depth is a property on the bullet's marker.
  > indenting one = touching one marker; whether siblings follow is gesture policy, not
  > forced re-parenting. the cascades are the tree's cost, not the flat model's
- "Un-parsed token stream" is the misread to correct on sight: the stream is **typed, not
  un-parsed** — every position is a text run or a marker with properties; the projection
  is a linear fold, not a parse.
- The held reserve (if "you just moved the complexity"): yes — deliberately, to read time,
  where it is paid once in the framework and a bug is a rendering glitch, not a corrupted
  document. **Write-simple, read-smart.** (Four words; the architecture.)

### 3.5 Code as the boundary case (judah, round 1)

- Claim: most useful editing IS tree editing.
- The "even" argument, published:
  > **[JK]** depends which editing! even the most tree-shaped editing - code - settled on
  > flat buffers + derived trees. projectional editors that stored the tree stayed niche.
  > if "tree as the record" wins anywhere, it should've been there. curious what you had
  > in mind - outliners?
- Why code is maximally tree-shaped (for the essay version): in code the tree is the
  *semantics* — precedence is tree shape, scope is tree walk, the compiler rejects a
  malformed tree; deep, compulsory, machine-checked. Prose's tree is shallow, optional,
  soft. So code had the strongest incentive to store the tree, the best-funded attempts
  (MPS — JetBrains' projectional workbench, niche after 20+ years; Intentional), and still
  settled on text + derived trees (tree-sitter, piece tables, LSP). **"The tree wants to
  be a reading."** Whatever verdict code reached applies to documents with more force.
- judah conceded code (with a Lisp aside; pocket answer: even Lisp is edited as flat text
  with paredit projecting — the exception proves the rule harder).

### 3.6 Merging (judah, round 2 — the git counter)

- judah's best jab: code is flat and *notoriously* hard to collaboratively edit — manual
  merging on every conflict. (Flipping our own example.)
- The founding-insight answer, published:
  > **[JK]** true! but code isn't hard to merge because it's flat - it's because lines are
  > anonymous. git can't tell which line is which after an edit, so it compares snapshots
  > and guesses. conflicts are failed guesses! name every character permanently and
  > there's nothing to guess - merging is just combining edits. that is the model I'm
  > working on, would love it if you could check it out once ready :)
- **"Conflicts are failed guesses."** The single most quotable line the campaign produced.
  Root-document material.
- The honest boundary (pocket, deployed on demand): *mechanical* conflicts dissolve;
  *semantic* disagreement (two people rewriting one sentence with different intent) no
  model dissolves — but the failure mode changes: both versions land attributed in the
  record; disagreement becomes visible history, resolved by editing. **Conflict as
  conversation, not corruption.**

### 3.7 Objects (judah, round 3)

- Claim: other domains have "objects" that exist *because of* structure.
- Published answer:
  > **[JK]** objects are the best case for names! in a tree an object's identity is its
  > path - delete the container and it dies. in my model an object is a named position;
  > structure references it. restructure and the object survives. (comments outlive their
  > anchors - they orphan, not vanish)
- The reframe for the essay: tree objects are held *hostage by* structure (identity =
  path); named objects are referenced by it (identity = name). An object that survives
  restructuring is more of an object, not less. Receipts exist in the live record:
  orphaned comment cards.

### 3.8 Outliners (analyzed, unpublished — held for round two if it comes)

Outliners (Workflowy, Roam, Logseq, org-mode) are the strongest honest habitat for
tree-as-record — and they get away with it precisely because (a) the tree has **no
schema** (every node the same type, so the MPS tax never comes due), (b) **inside every
bullet is flat text** (the tree runs between blocks, never through prose), and (c) the
model held **only while single-player** — Roam/Logseq's multiplayer sync pain is the
rebasing problem arriving on schedule. And Word's outline view shipped outlining over
flat runs decades ago: heading levels as ¶ properties, the outline as a reading.

## 4 · Public commitments (debts the launch must pay)

1. **Lists as depth-properties on markers** — promised to Alex, twice. M2.5 pays it.
2. **Testers recruited mid-disagreement** (the strongest kind): Bogdan, Jess ("trade
   notes"), judah ("would love to!"). Alex is summon-link tier uninvited. The launch DM:
   a runnable artifact — "you get to be first," not "please review my ideas."
3. **Claims that must ship with gates** (README claims-section material): splitBlock =
   one marker insert (~6ms/12k positions); undo bit-identical; annotations can't dangle
   (the [10..15] demo); concurrent merges always compose (two-terminal convergence);
   the record can't be invalid; zero dependencies, 340K.
4. **The reference thread**: the X thread is the public articulation of the model —
   link it at launch; consider replaying it into a zettel document and annotating it in
   the margins with the machinery it describes (the most on-brand demo conceivable).

## 5 · Language ledger (phrases minted, ranked roughly by carry)

- **Conflicts are failed guesses.** [JK, published]
- **Documents remember.** [house, pre-existing — the campaign confirmed it lands]
- **The tree is a reading, not the record.** / "the tree wants to be a reading"
- **Annotations can't dangle** / "offsets are names that expire"
- **Same hierarchy, different owner of identity.** [JK, published]
- **Edits stop being tree surgery; merges stop being diffing.** [JK, published, two threads]
- **A weird combination is an interpretation question, not corruption.** [JK, published]
- **Write-simple, read-smart.** [held; the architecture in four words]
- **They orphan, not vanish.** [JK, published]
- **Tombstones and an op log wearing a 1990s suit** (track changes). [held]
- **Structure becomes an annotation, so it can't hold the text hostage anymore.** [JK]
- **Flat runs all the way down.** [JK, published]
- **Conflict as conversation, not corruption.** [held]
- **Merging is just combining edits.** [JK, published — the civilian-friendly form]

## 6 · Voice notes (for whoever drafts as Julian next)

Sentence case; spaced hyphens (" - ") never em-dashes; one thought per post; questions as
openers; enthusiasm physical, not salesy ("Holy crap", "Pure bliss"); emoji sparingly and
only earned (😅 🥳 🫠 🤩 — never ":D"); no hashtags; no threads unless the material forces
it; agree-and-advance beats rebuttal ("true! but…", "Agreed - …the question is…"); hedges
kill hot takes — let the replies do the hedging; recruit skeptics, don't convert them.
