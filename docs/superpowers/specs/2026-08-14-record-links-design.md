# Record links — `[[name]]` resolves, and backlinks are a reading

**Date:** 2026-08-14 · **Status:** design, approved in brainstorm · **Surfaces:**
`tools/zettel-cli`, `tools/newsprint`, `packages/projection` (consumer only)

Source record: `docs/record-links.zettel`. The decisions below are inherited from it, not
reopened. This spec's job is to say where each one lands in the code that exists today.

## The problem, and why it is already half-solved

The syntax is in the wild. `weird-machines-thesis.zettel` — a real record at
`~/projects/games/Terradon/docs/zettel/`, 45 transactions — carries seven `[[name]]` occurrences
over four distinct names, written by hand as literal brackets:

```
3 × [[terradon-game-thesis]]
2 × [[probe-template]]
1 × [[probe-09-embodied-arm]]
1 × [[finding-fun-framework]]
```

Nothing reads them. They are prose that looks like a link and behaves like a typo. The corpus is
already linked; what is missing is a reading that notices.

That fact sets the first property, and it is a hard one: **every link already written must light
up with zero record bytes changed.** No migration, no rewrite, no repair pass. If a design step
would touch a byte of an existing transaction directory, it is the wrong step.

## Decisions

1. **A link is text.** No new op kind, no island, no link object. `[[name]]` is the characters
   `[[name]]` sitting in ordinary text positions. Nothing at parse time, commit time, or
   serialize time converts them into a different stored form.
2. **One resolver.** Link resolution calls `resolve()` in `tools/zettel-cli/src/shelf.ts:112` —
   the same function the butler routes with. Never a copy, never a link-local variant.
3. **Three outcomes, all first-class.** Resolved, dangling, and ambiguous each render distinctly.
   None substitutes for another and none is a 404.
4. **Backlinks are derived, cached in memory, and stored nowhere.** Reading never writes.
5. **One CLI verb, both directions:** `zettel links <dir> [--json]`.
6. **Newsprint surfaces backlinks as a foot, not a pane.** The three-pane law
   (`2026-08-13-three-pane-chrome-design.md`) stands.

### Why "a link is text" is load-bearing rather than minimal

Everything the design gets for free comes from this one decision, and each freebie is a thing
that would otherwise need building and gating:

- Links merge, diff, attribute, and undo exactly as prose, because they *are* prose. The changes
  pane shows a link appearing the way it shows a word appearing — no new case.
- Markdown export carries `[[name]]` through as literal text without the serializer learning
  anything. `packages/markdown/src/serialize.ts` has no `[[` handling today and gains none.
- The feature is retroactive by construction. There is no "records written before this landed"
  cohort, because the reading is the only new thing.

The moment any writer converts typed characters into a stored link form, all four die at once and
the corpus needs a migration. **If a plan step mints an op for a link, the plan is wrong.**

## The resolver — a finding, and the shape of the gate

**Routes and shelf-name resolution are already one function.** This spec expected to have to
report a fork and does not.

- `resolve(shelf, query)` — `tools/zettel-cli/src/shelf.ts:112` — returns a discriminated
  `Resolution` (`:97`): `{kind: "one" | "ambiguous" | "unknown"}`.
- The butler imports it directly: `import { … resolve as resolveName … } from
  "../../zettel-cli/src/shelf.ts"` — `tools/butler/src/serve.ts:7`, called at `:147` and `:150`.
- Names are computed from the roots by `shelve()` (`shelf.ts:68`) over `candidatesFor()`
  (`:44`) — the shortest candidate no other document answers to.

Link resolution calls `resolve()`. That is the whole mechanism.

**Two wrappers exist around it, and neither is a second resolver — but the gate must not aim at
either of them.**

- `split()` (`serve.ts:160`) scans a URL pathname longest-prefix-first to separate the
  document name from the route remainder. That is a *routing* concern: a name may itself contain
  a `/` once two documents collide (`docs/margin`), so the router cannot assume one segment. A
  link carries a whole name and no remainder, so it calls `resolve()` directly and never
  `split()`.
- `createButler()` (`tools/butler/src/server.ts:970`) names a single-record server via
  `candidatesFor(dir)[0]` and prefix-matches, bypassing `shelve()` entirely. That is legitimate —
  one document per process, so nothing can collide — but it is *not* shelf naming, and a
  differential gate pointed at it would be measuring the wrong thing.

**Gate 1 targets `resolve()`.** For every record on a fixture shelf: the name that routes is the
name that links, including the shortest-unique lengthening case when a colliding root joins.
Build the fixture as two shelves — one where `margin` is unique, one where a second root
introduces a colliding `margin` and both names lengthen — and assert route and link agree on
both. Mutation: fork `resolve()` into a link-local copy with one divergent case; **gate 1 goes
red and nothing else does.**

### What the resolver is handed

A link's query is the raw text between the brackets, trimmed of surrounding whitespace, passed to
`resolve()` unmodified. `resolve()` already normalizes a trailing `/` and a trailing `.zettel`
(`shelf.ts:113-114`), so `[[margin]]`, `[[margin.zettel]]` and `[[docs/margin]]` all work without
the link layer knowing why.

## The syntax, stated precisely

A link is `[[`, then a name, then `]]`, within a single text run's displayed text.

- The name is the characters between the brackets, whitespace-trimmed.
- **A name may not contain `[` or `]`.** This makes the scan unambiguous without lookahead and
  costs nothing — no shelf name can contain a bracket, because names are path segments.
- **A name may contain `/`**, because collided names lengthen into `docs/margin`.
- An empty or whitespace-only name (`[[]]`, `[[  ]]`) is **not a link**. It renders as the plain
  text it is. Absence refuses; it never substitutes.
- Unclosed `[[` is not a link. Nested `[[a[[b]]` yields one link, `b`, by the no-bracket rule.

The scan runs over the **displayed text of each block**, which is what `bodyReadings()`
(`tools/zettel-cli/src/reading.ts:188`) and the projection already produce. A link that spans a
block boundary is not a link; a link interrupted by an island is not a link, because the island
occupies a position and breaks the character run.

**Marks do not break a link.** `[[na**me**]]` — where bold covers part of the name — is still the
link `name`, because the scan reads the block's text, not its runs. The decoration then spans the
marked region, which the renderer already handles: `render-decoration.test.ts` pins that a
bold-plus-decorated run comes out `<span class="…"><strong>…</strong></span>`, span outside the
marks.

### The existing `link` mark is a different thing, and they do not interact

`packages/editor` already has a URL link: a `link` **mark** carrying an href, set by Cmd+K
(`packages/editor/src/link-door.test.ts`). Record links are not that and must never become that.

The rule, stated so nobody unifies them later: **the `[[name]]` scan ignores `link` marks
entirely, and setting a `link` mark never inspects text for `[[`.** If a `[[name]]` happens to
carry a URL `link` mark, both readings apply — the anchor from the mark, the record-link class
from the decoration — and the record-link click affordance yields to the anchor, because a mark
is something a person deliberately set and a decoration is something a reading inferred.
This is a corner, not a feature; it needs one test, not a subsystem.

## Rendering — the decoration seam

The mechanism that makes "zero record bytes changed" true is already built.

`Decoration` (`packages/projection/src/segment.ts:46`) is `{from, to, className}` in absolute
form or `{block, from, to, className}` in block-relative form. It is a **pure reading input**:
`project(doc, decorations)` (`packages/projection/src/project.ts:5`) consumes it and the document
never sees it. `mount()` takes a `decorations: (doc: Doc) => readonly Decoration[]` provider
(`packages/view-dom/src/mount.ts:419`), re-read against the current doc on every projection
(`:474`), and `createEditor()` passes it through and concatenates it with the per-blockType
tokenizer decorations (`packages/editor/src/editor.ts:323`, `:409-411`).

Newsprint already composes providers at exactly the right place —
`decorations: (doc) => [...decorationsFor(doc), ...(opts.extraDecorations?.(doc) ?? [])]`,
`tools/newsprint/web/boot.ts:154`, where `decorationsFor` paints comment-thread anchors
(`tools/newsprint/web/threads.ts:412`). Record links join that list. **The seam needs no new
API.**

### The class is the only channel, and that is a constraint worth stating

A `Decoration` carries a `className` and nothing else. There is no attribute channel, so hover
text and click behaviour cannot ride on the decoration. That is fine, and it is what keeps the
reading out of the record:

- The provider emits one decoration per link occurrence with a class naming the **outcome**:
  `record-link`, `record-link-dangling`, `record-link-ambiguous`.
- Hover and click are an **imperative DOM adapter** keyed off those classes — the same category
  as the other editor-owned decoration adapters that `tools/newsprint/ARCHITECTURE.md` already
  places outside Preact's ownership. The adapter reads the name from the span's own text and
  re-resolves it to produce the title (record title on hover, "no record by this name",
  or the candidate list).
- **Nothing in this path touches the record.** Re-resolution is a pure `resolve()` call against
  the in-memory shelf. This is the answer to the standing question about whether the dangling
  hover forces the reading to write: it does not, and it structurally cannot, because the only
  thing the reading is allowed to produce is a class name.

### The three renderings

| Outcome | Class | Hover | Click |
| --- | --- | --- | --- |
| Resolved | `record-link` | the target record's title | navigate to the record |
| Dangling | `record-link-dangling` | *"no record by this name"* | **offer** to create — never creates |
| Ambiguous | `record-link-ambiguous` | the candidate names, each with its path | nothing; the hover is the answer |

Display text is the name **as typed**, in every case. The brackets stay visible: they are record
bytes and the reading does not hide them. Decoration cannot delete characters — it can only wrap
them — so this is not a preference but a property of the seam, and it is the right one. A reader
who sees `[[margin]]` styled as a link learns the syntax by reading.

**Dangling is a question, not an error.** In a zettelkasten the unwritten note is the point. The
click affordance is an offer — a prefilled `zettel init` the reader confirms — because **birth is
a deliberate act**, and a click that silently mints a record turns a typo into a permanent
directory. Gate 2's negative arm is what holds this: a resolving link never shows the dangling
treatment, and (the arm worth adding) the dangling affordance never produces a record without a
confirmation step.

**Ambiguous picks nothing.** `resolve()` already refuses ambiguity rather than choosing
(`shelf.ts:107-110` states why: a name that resolves differently depending on where you stand is
the instability the whole naming scheme exists to avoid). The rendering inherits that refusal.
`refusalFor()` (`shelf.ts:125`) already formats the candidate list for the CLI and the server;
the hover uses the same text so all three surfaces say the same thing.

## The trade, restated because it will be questioned

Links are by name; a name derives from the path; records can move. **A rename or move breaks
every `[[name]]` that pointed at the old name.**

The alternative — linking by birth transaction identity — is stable and unreadable, and could not
be typed by hand. That forfeits the retroactive property, which is the entire reason this design
is cheap.

Taken deliberately: links are names, renames break them, and **the dangling rendering is what
makes the breakage visible instead of silent.** `zettel links` lists every dangling link in a
record, so a rename's blast radius is one command to see and one session to mend. If this hurts
in practice the escalation is a redirect note — out of scope here — and never a change to link
semantics.

## Backlinks

### What they are

"What links here" is a question about the corpus, answered at read time by sweeping the shelf's
records for `[[name]]` occurrences that resolve to this record. Derived on demand. **Never
written into any record.**

### The sweep

Per record, an outbound-link list. The traversal already has a template in `findReadings()`
(`tools/zettel-cli/src/find.ts:41`), which is the same shape:

- **Body blocks** — `bodyReadings(doc)` (`reading.ts:188`) gives `{handle, blockType, text}` per
  block. Scan `text`.
- **Replies** — `readThreads(doc)` (`packages/marginalia/src/comments.ts:608`) gives threads with
  `replies`, each carrying a handle and text. Scan each reply's text; the occurrence is reported
  under `reply=<handle>`, exactly as `find` does (`find.ts:64-68`).

**Replies and comments are link sources.** A citation in the margin is a citation. This is gate 7,
and the reply arm of `find` is the proof that the traversal reaches them.

For the surrounding sentence, reuse `snippetAround()` (`find.ts:31`) — it already folds whitespace
and centres a window on the match, and a second snippet algorithm would drift from the first.

### The cache

Keyed by the source record's **transaction count** — `readDir(dir).txns.length`
(`tools/zettel-cli/src/doc-io.ts:13`). Records are append-only, so a count that has not changed
means content that has not changed. In memory, for the life of the process; nothing on disk, so
there is no cache file to invalidate, corrupt, or gitignore.

**Gate 6 is counted, not remembered.** Instrument the sweep with a call counter and assert:
a record that gains a transaction is re-swept; a record that has not is not swept a second time.
The trap this avoids is a test that asserts the *answer* is the same — which is true whether or
not the cache works. Mutation: make the cache key a constant; the "re-swept after a new txn"
assertion goes red.

Cost is honest: a backlinks answer needs every record's outbound list, so the first call on a cold
process sweeps the shelf. Lazy per-record computation plus the count key means steady state pays
only for what changed. This is the fold-primitive shape and can graduate to it if the shelf grows
past what lazy sweeping affords.

### Where they surface

**CLI** — `zettel links <dir> [--json]`, one reading verb, both directions:

- *Outbound*: every `[[name]]` in this record, each labelled `resolved` · `dangling` ·
  `ambiguous`, with its block or reply handle.
- *Inbound*: every record whose text links here, with the block or reply handle and the sentence
  around the link.

`--json` is the agent surface, and it is the point of the verb: an agent asked to revise a thesis
reads its backlinks first and discovers who cites the claim it is about to change. Follow `find`'s
precedent — a discriminated result type with a `kind` field, dispatched at
`tools/zettel-cli/src/index.ts:1362` beside `find`.

**Newsprint** — a quiet "Referenced by" foot beneath the document. Reading furniture, in the
document pane, rendered by a `*-view.tsx` module from a snapshot per the ownership seam
(`tools/newsprint/ARCHITECTURE.md`). **Not a fourth pane root.** The three-pane law stands; if the
implementation reaches for a pane, it has misread this line.

## Version and changelog

A new verb and a new rendering. Under the AGENTS.md novelty test a reader of the help text has
something new to learn, so this is a **minor** bump on `tools/zettel-cli` — `0.15.0` → `0.16.0` —
with a `CHANGELOG.md` entry in the same commit.

## Out of scope — stated so omission reads as decision

- **`[[` completion in the editor.** An affordance, not a semantics change. It can land any time
  after the rendering does, and nothing in v1 should be shaped to accommodate it.
- **A graph view.** The data is the links reading's JSON; the picture is a later reading.
- **Redirect notes for renames.** Only if renames turn out to hurt in practice.
- **Transclusion.** Out entirely — it turns a reference into an inclusion and drags in ownership
  and attribution questions this design does not need.

## Gates

Red-first, at gate granularity, each with its mutation named. Measure redness per gate, not per
suite: a neighbour absorbing the failure is how a decorative gate ships.

1. **One resolver.** For every record on a fixture shelf, the name that routes is the name that
   links — including the shortest-unique lengthening case when a colliding root joins.
   *Mutation:* fork `resolve()` into a link-local copy with one divergent case → this gate red,
   nothing else.
2. **Dangling renders as dangling.** Visibly distinct; never a bare 404, never plain text.
   *Negative arm:* a resolving link never shows the dangling treatment. *Second negative arm:* the
   dangling click affordance produces no record without confirmation.
   *Mutation:* render dangling as plain text → red.
3. **Ambiguous names the candidates and picks nothing.**
   *Mutation:* resolve-to-first → red.
4. **Round trip, on a real record.** Markdown export carries `[[name]]` byte-literally and import
   does not mangle it. Asserted against a **copy** of `weird-machines-thesis.zettel`: it renders
   linked after this lands with **zero record bytes changed** — diff the copied transaction
   directory before and after a full render.
   *Mutation:* have any writer normalize `[[` → red.
5. **Reading never writes.** A full render-plus-backlinks sweep leaves every transaction directory
   byte-identical. Assert over the whole fixture shelf, not one record.
6. **The cache is honest.** A record that gains a transaction is re-swept; one that has not is
   not. Counted via an instrumented sweep, not inferred from the answer.
   *Mutation:* constant cache key → red.
7. **Replies count.** A `[[name]]` in a margin reply appears in the target's backlinks with its
   thread handle.
   *Mutation:* scan body blocks only → red.

### The fixture, and one thing it reveals

Gate 4's specimen is better than a synthetic shelf, because its neighbourhood is real. In
`~/projects/games/Terradon/docs/zettel/`, three of the sixteen entries are records
(`weird-machines-thesis.zettel`, `terradon-game-thesis.zettel`, `tutorial-design.zettel`) and the
rest are plain `.md` files. So the specimen exercises two outcomes out of the box:

- `[[terradon-game-thesis]]` **resolves** — it is a record on the shelf.
- `[[probe-template]]`, `[[finding-fun-framework]]`, `[[probe-09-embodied-arm]]` are
  **dangling** — `probe-template.md` and friends exist beside the record, but `scan()`
  (`shelf.ts:341`) only finds `*.zettel` directories holding a `base.json`, so the shelf has never
  heard of them.

That second bullet is a real question the implementation will meet and this spec does not answer:
**a link to a name that exists as a file but not as a record reads as dangling**, and the
offer-to-create would mint `probe-template.zettel` beside an existing `probe-template.md`. Under
the decisions above this is correct — the shelf knows records, and the dangling reading is honest
about what it cannot see. It is flagged here rather than resolved because it is a judgement about
what a person means when they link to a markdown file, and that judgement is Julian's. Nothing in
v1 depends on the answer; if the answer later is "notice the file and say so", it is a fourth
hover string, not a change to resolution.

Ambiguity has no specimen in the wild and needs a constructed fixture — two roots holding
same-named records, which is also what gate 1's lengthening arm needs. One fixture, both gates.
