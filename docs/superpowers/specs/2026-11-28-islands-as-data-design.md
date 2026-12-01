# Islands as data (schema phase 1b)

Status: approved 2026-11-28 (see "Decided by Julian" at the end). Nothing here is built yet.

## Intent

An island is a thing in a document with its own editable regions: a table's cells, a figure's
caption. Today each island type ships code that runs inside `apply`, inside undo and inside the
reading (a "model facet" and a "projection facet"), found through two global registries. An
outside developer who wants a new island type has to write a small merge engine.

After this work an island type is described, not programmed. Core applies, inverts and reads
every island with the two operations it already has, `splice` and `mark`. The island package
keeps only what is truly its own: how it is drawn, and its commands, which are ordinary splices
and marks.

Why now: phase 1 of the schema design ends with "island model and projection facets come from
the schema; the two registries go". This replaces that sentence with a stronger one: there are
no facets. It also removes the schema design's one admitted flaw, that island code made the
schema "not purely data" and forced peers to agree on a code version.

Julian chose this direction on 2026-11-28 ("B seems like the best direction right?", then "lets
go"), with comment threads leaving the repository first.

## Terms

- **Carrier**: the island's one position in the text of a block. Unchanged from today
  (`IslandRun`).
- **Slot**: a small document of its own that hangs off the carrier under a string key.
  Unchanged from today. Edits inside it are addressed by a path.
- **Attribute**: a value on the carrier that can change after birth, for example a figure's
  width.
- **Birth data**: values set when the carrier is inserted and never changed, for example a
  figure's asset. Today's `props`.

## Goals

1. `apply`, `invert`, `project` and the incremental projector call no per-type code for any
   island. The model and projection island registries, `op: "island"` and `IslandChange` are
   removed.
2. Tables, figures and file cards work as before for the user: typing in a cell, adding and
   removing rows and columns, resizing a figure, undo and redo of each, and two peers doing
   these concurrently.
3. Two peers adding a row after the same row get the same order, and a new row lands next to
   its anchor. (Today's table code puts a lower-sorting id at the end of the table; run and
   confirmed on 2026-11-27.)
4. An outside developer adds an island type with editable regions by writing a definition and
   a view. No reducer, no inverse, no id walker, no projection function.
5. Less code in core and in the island packages than today, measured.

## Non-goals

- Changing what an island is in the document. The carrier stays one position inside a block's
  text, and slots stay separate documents addressed by path. Making an island a block of its
  own was investigated and is not done: it needs a caret position before and after a block
  that has no text, which this code has no precedent for.
- Putting cells into the main sequence as nested blocks ("approach C"). Investigated on
  2026-11-27: not smaller, needs new reader rules, and about 45 editing sites lose the
  isolation they get today from a slot being a whole document.
- Block views and mark views passed in. That is schema phase 2.
- Comment threads. They leave the repository in step 0 and come back later, outside core, as
  a test of the finished API.
- The known gaps around islands that exist today and are not caused by facets: no arrow-key
  entry or exit of a region, every cell reconciled on every commit, nested islands not bound
  for editing, the Playwright suites never run.

## Anti-goals

- A new operation kind. If something cannot be said with `splice` and `mark`, it is not in
  this design.
- New rules in core that only a table needs.
- A change in what the user sees when typing in a cell or a caption.
- Silent loss: an edit addressed to a slot or attribute core does not know is still stored and
  still converges, as unknown blocks and marks are today.

## Constraints

- Old records need not load (Julian, 2026-11-26).
- `@zettel/model` imports no other `@zettel/*` package.
- A local commit throws when `apply` refuses or trims its splice (merged 2026-11-28). Every
  command below must build transactions that pass: ids from the loop's allocator, anchors and
  delete targets present in the doc they address.
- The investigations this design rests on were read-only and made at commit `90ccce6`, before
  the insert-order merge. Figures from them are estimates. The plan's first task re-measures.

## Approaches

Three were on the table (page: https://claude.ai/artifact/GpqEGTuh1esSv1QRtB4KRj).

- **A. Facets on the schema.** Today's per-type code, found through the schema object instead
  of a global. Smallest change. The outside developer still writes a merge engine, which
  Julian named as the thing a framework should spare them.
- **B. Today's islands with the per-type code removed (chosen).** Carrier and slots as today;
  everything that changes is a splice or a mark.
- **C. One tree.** Cells become nested blocks in the main sequence. Removes paths and slots,
  but see Non-goals.

B was held up by one thing: concurrent inserts did not converge in plain `apply`, so two peers
adding a row could disagree. That is fixed in core as of `c180017`, and the rule runs inside
slots (`insert-order.test.ts`, "two inserts at the same anchor inside a slot converge").

Two shapes of B were investigated. This design is the **atom-carrier** one. The view
investigation mostly costed a block-carrier variant; only its atom-variant figures apply here.

## How it works

### What stays exactly as it is

The carrier run, slots as documents, path-addressed splices and marks, lazy creation of a slot
on first write, inversion along a path, and how a region is edited once it is bound (one
binding per region, about 200 lines in the mount). A text edit inside a cell is applied and
inverted by core today with no facet; that does not change.

What does change in the view is when an island's element is rebuilt and how a view reaches its
slots. See "Views".

### The one new rule in core: attributes on a carrier are marks

A value that changes after birth is written as a `mark` over the carrier's one position, and
read as "last writer wins" by the existing mark fold (clock first, then peer name).

- Core surfaces these on the island's node as `attrs`, next to the birth data.
- The reading is: the winning mark if there is one, else the birth value of the same name.
  Block type and parent already work this way (a value on the run that a mark overrides).
- An attribute mark uses the fixed edge rule, so it stays on the carrier and never spreads to
  the text typed next to it. Block attributes already do this; an island's declared attribute
  names join the same list.
- Clearing an attribute is removing the mark, never writing `null` (a `null` mark value reads
  as `true` today).
- An attribute survives the carrier being deleted and revived.

An island type is declared so core knows its attribute names:

```ts
const figure = defineIsland("figure", { attrs: { width: "number" } });
```

That is the whole definition. It is data. It is a fourth kind of schema definition, beside
block, mark and inline object, with the same checks block attributes get (a name cannot also
be a mark; one name has one type).

The rule is one sentence but touches five places: the definition kind; the edge rule for the
declared names; an `attrs` field on the island's node; and both readers, which fold the marks
at the carrier's position and keep only the declared names (a bold or a link that spans the
carrier covers its position too, and is not an attribute).

Island definitions are exported by the island packages. `@zettel/model`'s built-in default
schema names no island, as the schema design requires, so a host composes them in;
`createEditor` does this where it registers the built-in islands today. A mark's anchors are
fixed when it is written, by the writer's schema. So a peer whose schema lacks the definition
still stores and forwards a width mark correctly; it only does not show it. The writer always
has the definition, because the command that writes the mark ships in the same package.

### What core does with slots: nothing new

Core projects every stored slot under its key, as its fallback for an unregistered island type
already does. No slot is declared. A slot is read under the document's root rule, as today.

The schema design promised a per-slot root rule (`slots: { caption: { contains: [...] } }`).
This design does not build it, because nothing shipped needs it. It can be added later without
changing anything here.

### Table

| Today (per-type code) | After (core) |
|---|---|
| Row and column order: id lists in `props`, merged by `insertOrdered` | Two slots, `rows` and `columns`. A row is one block in the `rows` slot. Adding a row is a splice into that slot, ordered by core's rule. |
| Row and column removal: three hand-written last-writer-wins registers | Deleting or reviving that block. The register is core's own. |
| Undo of each: `invertChange` | Core's splice inverse, carried along the path. |
| Cell text | Unchanged: slot keyed `row|column`, created on first write. |
| Grid for the view: built by the projection facet | The table's view asks for the live blocks of `rows` and `columns` (`ctx.blocks`, see "Views") and places a cell for each pair. An unwritten cell is an empty region, seeded on first focus as today. |

A new table is inserted with its `rows` and `columns` slots already filled, inside the carrier
run, as the first cell is today. Later rows are path splices into the slot.

The `rows` and `columns` slots are ordinary documents. Nobody types in them, because the view
never makes them editable. A peer that writes text into one, or nests one row under another,
changes nothing: `ctx.blocks` reads the stored block markers that are live, in order, and
nothing else. It does not read the projection, which shows an empty slot as one implicit
block. This is why no "a slot may forbid text" rule is needed, and schema amendment item 5
("root must allow the text block") can stay as written.

Cells of a removed row stay stored and are still projected. The view does not show them. That
is wasted work in proportion to removed rows; a rule to skip them would be a table-shaped rule
in core, so it is left out.

### Figure and file card

- Figure: `width` is an attribute. `asset` and `alt` are birth data. `caption` and `media`
  are slots, as today. Resize becomes one `addMark`; undo is core's mark inverse. A drag
  already commits once, on release. Resizing with the arrow keys writes one mark per key
  press, and marks are a log that only grows; whether to batch that is left to the builder.
- File card: birth data only, no slots, no attributes. Its model facet is already the identity.

### Merged cells

Dropped for now (Julian, 2026-11-28). Today they are 91 lines in the table package (71 of
them a resolver that runs at read time) plus a third liveness register. All of it goes in
step 2, with its tests and the `spans` demo. Paste changes with it: a pasted HTML table with
`rowspan` or `colspan` comes in as a plain grid, because the paste code in `view-dom` builds
merges today.

If merges return, they are a third slot, `merges`, one block per merge with its four fields
as attribute marks, and the resolver comes back unchanged in the package.

### Views

Today a view author writes two halves that must agree by hand: `render` creates each editable
region and invents a `data-z-slot` value; `enumerateHosts` finds those elements again and
parses the value back into a path. Then the type is registered in a third global registry.

After: views are passed to `mount`, and the render context places a region in one call.

```ts
const calloutView = {
  render: (node, ctx) => {
    const el = document.createElement("aside");
    ctx.slot("title", el.appendChild(document.createElement("header")));
    ctx.slot("body", el.appendChild(document.createElement("div")));
    return el;
  },
};
mount(el, { schema, views: { callout: calloutView } });
```

`ctx.slot` makes the element editable, paints the slot, and hands the element and its path to
the mount. The view registry and both `enumerateHosts` functions go.

A view reaches a slot in one of two ways:

- `ctx.slot(key, element)`: the slot is an editable region.
- `ctx.blocks(key)`: the slot is a list. It returns the ids of the slot's live blocks, in
  order. The table calls it for `rows` and `columns`.

**When an island's element is rebuilt.** Today core reuses the element while `props` is
unchanged, and every structural change (a new row, a new width) changes `props`. After this
design neither does: a new row changes a slot, a new width adds a mark. So the rule becomes:
the element is rebuilt when the island's birth data or attributes change, or when a slot the
view read with `ctx.blocks` changes. A slot bound with `ctx.slot` never causes a rebuild, so
typing in a cell does not redraw the table, as today. The rule names no type.

The render context is a module-level constant today and gives a view no way to reach a slot's
contents. It becomes a value per mount.

### What an outside developer writes

For an island with two editable regions (code lines; "today" was taken from the figure package
before step 1, the rest estimated; the "about 35" could not be reproduced afterwards, see
below the table):

| | Model and projection code | View code | Total |
|---|---|---|---|
| Today | about 30: reducer, inverse, projection facet, registration | about 35: render, host discovery, registration | 60 to 70 |
| After step 1 (views) | about 30 | about 12 | about 45 |
| After step 2 (no facets) | 1: the definition | about 12 | about 15 |

After step 1 was built: the one-region test view `asideView` in
`packages/view-dom/src/ctx-slot.test.ts` is 12 lines, and a second region adds about 4. A
view written from a package outside the repo has not been built yet (step 3's test). On the
figure package (counted by the step 1 reviewer, by reading) the lines
that exist only to connect its view to core went from 21 to 5 (two registry imports, one
`data-z-island`, two caption attributes, twelve of host discovery and four of registration
became one type import, one `ctx.slot` call and a three-line `figureView`); its drawing code,
about 110 lines, did not change. So the saving on the figure is 16 lines, not the 23 the table
implies.

The phase-5 bar (a `callout` block and a `highlight` mark from outside) does not need islands
at all: that callout is a container block. This work is for the next thing an outsider tries,
a type with separate editable regions.

### Smaller fixes that ride along

- **Slot keys are looked up on plain objects.** A slot named `__proto__` or `constructor` is
  found on the prototype, and the path walk would then read a store off it. Read, not run.
  Keys become own-property lookups. First a failing test.
- **The host-gone guard in the mount** (`hostDocOr`) catches a region whose island vanished.
  The only way to reach it today is a facet's `applyChange` dropping a slot. With facets gone
  no operation removes a slot or an island (a deleted carrier is a tombstone and still
  resolves; checked by reading), so the guard and its two tests are deleted in the step that
  removes `op: "island"`. The `island-absent` skip for a path naming an island that has not
  arrived stays.
- **Undo of "insert an island and mark inside it" throws.** The mark inverse looks the slot up
  in the document before the transaction, where the island does not exist yet
  (`diffMarks` in `mark-invert.ts`; confirmed by reading). History runs that inverse on every
  commit, after the document has already advanced, so today such a transaction leaves the
  loop half-committed. Fix: an island absent before the transaction means there is nothing to
  restore. First a failing test.

## Steps

Each is planned, reviewed and merged on its own with the suite green.

**Step 0. Comment threads out.** Delete `@zettel/island-comment` and what only it uses in
core: islands with no position (`doc.unplaced`, `op: "island-file"`), re-minting on undo
(`reMint`), island retirement (`retireIsland`, the reserved `island-retire` mark, and the
re-mint arm of `invert`), and the undo barriers that exist for them. A search found no other
real user of any of these; the rest is plumbing in serialize, the clock walk, the txn loop
and every place a document is constructed. Only `@zettel/test-islands` imports the package, but five
tests and one fuzz generator use the comment island through it as "a second island type";
they move to a small test-only island (inventory of 2026-11-28).

Calls made for step 0, each beyond the list above and each removable only because step 0
leaves it with one value or no caller:

- A record with format version 2 (the version that carried islands with no position) is
  refused on load, instead of loading with those islands silently dropped.
- `IslandHit.placement` goes: it would have one value.
- `opInvertible` goes: it would be true for every operation.
- `"island-retire"` leaves the reserved mark names.
- `retirerMap` and `retirerOf` go: no caller outside one deleted test.
- An id-form remove that names an island now inverts to nothing. Nothing in the repository
  writes one.
- Kept: the id-range shape `propsIds` scans for in island props (`high-clock.ts`). Its only
  producer was the comment proposal, but it is a documented shape for any facet and step 2
  removes the facet scan anyway. Retirement of a mark by name is a separate mechanism
and is not touched here (see "Decided by Julian", 3).

Step 0 as built (2026-11-30, branch `islands-step-0`): core library source +49 / −306
lines in 24 files, plus the 371-line package; the suite went from 258 files and 1,962
passing tests to 249 and 1,899, every removed test named in the task reports. Two calls
made during the build: a body that carries an `unplaced` key is refused at any depth
(the old writer chose the version from the top level only, so a version-1 record could
hold the key inside a slot), and fuzz regression 002 was deleted (without its island it
was a mark and a concurrent splice, the subject of the mark convergence property). Left for step 2, all older than step 0:
`mintedIdsInChange` has no caller; the reading scopes `thread:<id>`, `marks:<type>`,
`marks:retirement`, `liveness:<id>` and `islands` are written and never subscribed;
`IslandHit` is a one-field wrapper.

**Step 1. Island views passed to `mount`.** `views` option, `ctx.slot`, the render context
per mount, the view registry and both `enumerateHosts` removed. The model and projection
facets are untouched in this step, so it is a pure view change and every existing island test
keeps its meaning. Estimated 35 to 90 lines new in the mount, about 70 out.

Step 1 corrected against the code (inventory of 2026-11-30, at `2f36e4d`). Where this list
and the "Views" section above disagree, this list is what step 1 builds.

- The stated reason for doing views first was wrong: a view can already reach a slot's
  contents (the projected tree is on its node and it paints it with `ctx.renderBlock`). What
  it cannot do is declare a region editable. Step 1 still stands on its own: it removes the
  global registry and the two-halves-must-agree contract.
- **`ctx.slot(key, element)` does not paint in step 1.** It makes the element editable,
  stamps `data-z-slot` and records the region. The view still paints with `ctx.renderBlock`,
  because a table's node carries a grid, not slots by key, until step 2 removes the
  projection facets. Painting moves into `ctx.slot` in step 2. `ctx.renderBlock` stays for
  read-only regions (a figure's `media`).
- The view is looked up in the renderer, not the mount, and `render`, `renderInert` and
  `reconcile` are public and draw islands with no mount. So `views` is an option of all
  four entry points and is threaded through the renderer.
- The render context does not need to be a value per mount. It is bound per render call to
  the island being drawn, so `ctx.slot` knows whose slot it is. Regions are recorded per
  island element, because a reused element is not rendered again.
- Core stamps `data-z-island` on the element a view returns. Core reads that attribute in
  six places and today every view has to remember to write it.
- `data-z-slot` keeps today's value (island id, then the slot key), so nothing that selects
  by it changes.
- Regions of an island nested in another island's slot stay unbound, as today (a listed
  non-goal). Only top-level islands' recorded regions are read.
- There are three `enumerateHosts`, not two (the file card has an empty one). All go, with
  the `binding` member of the view type.
- **The host-gone guard (`hostDocOr`) and its two tests go in step 1, not step 2.** With the
  guard made to throw, the whole suite fails in exactly those two tests, and both reach it
  through a hand-written `enumerateHosts` returning a path no `ctx.slot` call can produce.
- `register*Island` keeps registering the model and projection facets (step 2 removes
  them). The view is a separate export. `createEditor` gains a `views` option and passes the
  built-in views unless `registerBuiltinIslands` is false.
- The estimate of "35 to 90 lines new in the mount, about 70 out" did not count the
  threading through the renderer, the package exports, `createEditor`, or about 20 test
  files and three demos that switch from registering to passing `views`.
- A consequence to state plainly: registering an island and then calling `mount` or `render`
  without `views` draws that island as the one-character placeholder, silently. Before step
  1 five tests draw the placeholder (run on 2026-11-30 with the fallback made to throw):
  four on purpose, and `mount.hidden-region-delete.test.ts` "with no view filter installed
  nothing is hidden, so nothing is carved". The plan repeats that run after the registry is
  gone; any new name is a test that lost its subject.

**Step 2. No per-type code in the model or the reading.** The attribute rule; `ctx.blocks`
and the rebuild rule; table, figure and file card rewritten onto them; `op: "island"`,
`IslandChange`, both registries and the facet call sites removed; undo no longer has a
"cannot invert" case, so History's probe for it goes. Estimated 60 to 115 lines added in
core. Table package 256 lines to about 55 to 80 without merges; figure 199 to about 130.

Views come before the model change because the table's new view needs to read a slot as a
list, and the render context cannot reach a slot today.

Step 1 as built (2026-11-30, branch `islands-step-1`). Source under `packages/` outside tests
and demos, comments included: +278 / −324 lines in 14 files. Beyond the list above:

- Core marks the element a view returns `contenteditable="false"`, next to `data-z-island`. A
  view no longer writes either. A view cannot have an editable outer element; its editable
  parts are the regions it declares.
- `ctx.slot` is only honoured during `render`. A later call does nothing. A second call with
  the same key replaces the first and clears the two attributes from the first element.
- `registerBuiltinIslands: false` on `createEditor` now also means the built-in views are not
  passed. A host that sets it and wants a table passes `tableView` in `views`.
- The mount no longer reports `island-absent` through `onSkip` when a cell binding reads a
  slot whose island is gone. That read cannot refuse: only top-level regions are bound, and a
  deleted island stays in the store and still resolves (pinned in `resolve-island.test.ts`,
  "a DELETED island still resolves").
- `IslandView`, `IslandRenderCtx` and `IslandViews` are exported as types from
  `@zettel/view-dom` and `@zettel/editor` as well as the subpath.
- Left as it was: `render`, `renderInert` and `reconcile` still take a `doc` argument nothing
  reads. A view still paints its regions itself with `ctx.newOffsetMap` and `ctx.renderBlock`
  until step 2.
- Not run: the three demos (edited by reading; they are not typechecked) and the Playwright
  suites.

Model and projection after steps 0 and 2: an estimated 170 to 210 code lines out and 60 to
115 in, so 55 to 145 fewer, plus the thread package (371 source lines with comments). Tests: about 26 files are
rewritten because a per-type operation or a registry is their subject; in step 0, nine are
deleted outright (the thread package's four and five whose subject is a removed mechanism),
two are split and five move to the test-only island. Tables are also built from today's `props` shape
outside the table package: block insertion in `@zettel/editor`, HTML paste in `view-dom`,
the fuzz generators and one benchmark. Each changes in step 2.

Step 2 corrected against the code (inventory of 2026-11-30, at `90c4abc`). Where this list
disagrees with the sections above, this list wins. Items marked OPEN wait on Julian.

- `ctx.blocks` has nothing to read today. The renderer is handed a projected tree and never a
  document, and a nested island is drawn with no path. Correction: the island's node carries
  its stored slot documents as they are (a reference, no new reading work), and
  `ctx.blocks(key)` reads the live block markers of that one document when a view asks. So
  "what core does with slots: nothing new" is wrong by one field on the node. The renderer
  still needs no document, so the unread `doc` argument can go.
- The rebuild decision is taken before the view runs. Correction: core remembers, per island
  element, the keys the view asked `ctx.blocks` for and what it got; on the next pass it asks
  again and compares by value, with birth data and attributes.
- Core's fallback projects only slots that are stored. The table and figure facets invent an
  empty document for an unwritten cell or caption today. Correction: `ctx.slot` on an
  unwritten slot leaves the region empty when drawn without a mount; under a mount the
  region's binding paints the one empty text block, as now. Two figure tests and one render
  test that expect a block inside an unwritten caption without a mount change.
- The schema cannot take a fourth kind today (`createSchema` rejects it), a built schema cannot
  be extended, and `createEditor` takes a built schema. Correction: `defineIsland` is a
  definition like any other and goes in `use`. `createEditor` with no schema builds one from
  the default definitions plus the built-in islands. A host that passes its own schema lists
  the islands it wants, the same way it lists its blocks. `registerBuiltinIslands` goes; the
  host that wants no built-in island leaves it out of its schema and its `views`.
- Several places fall back to the default schema, and undo history passes none. Each would
  write or undo a width with the wrong edge rule. They are fixed in the slice that adds
  `defineIsland`.
- Neither reader folds marks at an island's position today. `attrs` is new code in both, as
  the design said; it is small.
- A figure is never born with a width, so removing the width mark always means automatic
  sizing. Nothing in the repo creates a figure with a width today.
- `op: "island"` can only be removed last: the file card, the test island, the fuzz
  generators and figure resize all use it until they are moved.
- Removing the undo barrier changes the type `invert` returns, and moves an existing defect
  (insert an island and mark inside it in one transaction) from commit time to undo time.
  That defect is fixed first.
- Row and column operations have no caller outside tests, fuzz and demos; the repo has no
  row or column UI. They stay as four small functions in the table package that build path
  splices (add and remove, row and column), because the tests that pin convergence need them.
- A row or column is a block of the schema's text block type. Nothing reads its type.
- An anchor that is not found refuses the insert, where the table's own code appended
  instead. A removed row's cells are still stored, projected and repaired.
- A slot keyed `__proto__` is lost on load at one more site than listed (`serialize.ts`).
- The figure is 252 lines (181 without comments and blanks) and the table 546 (327), about
  175 of the table's for merged cells. The "256" and "199" above do not reproduce.
- `scripts/island-gates.sh` runs nowhere and its first gate fails today. It is deleted in the
  last slice; what it meant to guard is guarded by the registries not existing.
- Decided (Julian, 2026-11-30). HTML paste, image paste and block insertion build the table
  and figure shapes inside `view-dom` and `@zettel/editor`, and `view-dom` cannot import the
  island packages. That code is updated in place in step 2; after step 2 core still names two
  island types there. "Paste and insertion supplied by the island package" is its own step
  after step 2, with its own design.
- Decided (Julian, 2026-11-30). A record written before step 2 that holds a table has no
  `rows` slot and would draw as an empty table. The record format version is raised in the
  slice that changes the table's shape, so every older record is refused.
- Decided (Julian, 2026-11-30). The corrected shape stands: a host with its own schema lists
  the island definitions it wants in `use`; `registerBuiltinIslands` and the `register*Island`
  functions go away in the last slice.
- My call, put to Julian on 2026-11-30 and proceeded on after his "Go on" (he did not rule on
  it explicitly): only an island with attributes needs a definition. A table
  or a file card declares none, so a host lists the figure's definition and passes the table
  as a view only. The example he approved lists `tableIsland` in `use`; that line is wrong
  under this call. One model function, `setIslandAttr(islandId, name, value, id, path?)`,
  writes any island attribute from the island's id alone, so an island package exports no
  command for its attributes.
- Step 2 is seven slices, each leaving the suite green with tables and figures working:
  (1) small fixes and code nothing calls; (2) merged cells out; (3) `defineIsland` and
  attributes; (4) figure onto a width mark; (5) `ctx.slot` paints, `ctx.blocks`, the rebuild
  rule; (6) table as slots, with paste, insertion, fuzz and the benchmark; (7) removal of
  `op: "island"`, both registries, the barrier, the unread `doc` argument.

Step 2a as built (2026-11-30, branch `islands-step-2`, slices 1 and 2). Source under
`packages/` outside tests, demos and e2e, comments included: +87 / −541 lines in 23 files. The
table package's `index.ts` went from 546 lines to 310 (`wc -l`).

- A slot keyed `__proto__`, `constructor` or the like is an ordinary slot: in path lookups, in
  the record a path splice writes back, in serialization both ways, and in both readers.
- Undo of one transaction that inserts an island and marks inside it no longer throws: an
  island absent before the transaction has no marks to restore.
- Merged cells are gone from the table package, paste, tests, fuzz, the `spans` demo and its
  e2e. The "91 lines" under "Merged cells" was low: about 175 lines of the table package went.
  A pasted `rowspan` or `colspan` cell lands at its top-left position; the positions it covered
  are left unwritten and draw as empty cells.
- A `mergeCells` change from an older peer is applied as a no-op. Its inverse is "cannot
  invert", so if one sat in LOCAL history undo would stop there. Nothing in the repo produces
  one. `invertTableChange` therefore returns `TableChange | null`.
- Removed from the public surface. `@zettel/model`: the facet members `fieldTouches`,
  `idsInChange`, `mintedIdsInChange`, `idsInProps`; `scopedFoldCounts`; from `ReadingScope` the
  members `record`, `islands`, `liveness`, `thread:*`, `liveness:*`, `marks:*` (nothing
  subscribed to them). `observeIds` on the loop, the mount handle and the editor: the
  `resolveAgainst` option. `@zettel/island-table`: `mergeCells`, `unmergeCells`, `reviveMerge`,
  `Merge`, `EffectiveMerge`, `ResolveNote`, `resolveMerges`, `isMergeDead`,
  `idsInTableChange`, `mintedIdsInTableChange`, `idsInTableProps`, and the three merge fields
  of `TableProps`.
- Not established. The paste code bounds a `rowspan` by the table's row count; the cost of an
  enormous `rowspan` × `colspan` was reasoned from the code, never observed, and the test for
  it passes without the bound. A `colspan` is not bounded and makes that many columns. That the
  mount rebinds cells after a structural change was shown to fail when the rebind code is
  removed, by the implementer only. `playwright.config.ts`, the root `package.json` and the
  demos were edited by reading; Playwright is never run.
- Parked, unverified: the figure's read-only `media` slot is painted once and is neither bound
  nor part of the rebuild rule, so a change to it would not repaint a reused figure. Inferred
  from reading; no test, and nothing in the repo edits a media slot after birth.

Step 2b as built (2026-11-30, branch `islands-step-2b`, slices 3 and 4). Source under
`packages/` outside tests, demos and `test-islands` went +113 / −70 lines in 11 files,
comments included: this slice adds code. The figure package's `index.ts` went from 248 lines
to 230. Suite: 251 files, 1949 passed, 6 skipped, 0 failed (controller run on `009698c`).

- `defineIsland(name, { attrs })` is a fourth definition kind. `schema.data.islands` holds the
  declared attribute types; `isAttr` and `markBias` treat an island attribute name like a
  block attribute name. There is no `islandAttrNamesOf`: the reader takes the types from
  `schema.data.islands`. An island NAME is not checked against the reserved names (an island
  named `root` is accepted), as for inline objects.
- `setIslandAttr(islandId, name, value, id, path?)` in `@zettel/model` builds the mark from
  the island's id alone: both anchors name the island, so it reads no document and no schema,
  cannot land on a neighbour and cannot spread to typed text. `value === undefined` builds the
  remove. An island package exports no command for its attributes.
- Both readers put `attrs` on the island's node: for each declared name, the winning mark if
  there is one, else the birth value in `props`. A value that does not match its declared
  type (for `"number"`: not a finite number) is absent, and a mistyped winning mark does not
  fall back to the birth value. A projection facet returns the node without `attrs`; core
  adds it.
- The figure's width is that attribute. The figure's model reducer, its inverse and the
  `widthId` stamp are deleted; `registerFigureIsland` registers the projection facet only. An
  `op: "island"` addressed to a figure, including an older peer's `setWidth`, is skipped as
  `unregistered-island-type`.
- `createEditor` with no schema uses `editorSchema` (the default definitions plus
  `figureDefinition`) and always hands its schema to the mount.
- The renderer's reuse decision compares props and attrs.

Consequences to know:

- Under a schema that lacks `figureDefinition` (a host's own schema, or a bare `mount` with
  the default schema) a figure draws at automatic width: a width mark is stored but not
  shown, a birth `props.width` is not drawn, the resize handle still draws and each use of it
  writes a mark nobody sees, and undo rebuilds that mark with the expanding edge rule.
- Each arrow-key press on the resize handle adds one permanent mark, where `props` held one
  value. Batching was left to the builder and is not done.
- A peer can blank a figure's birth width with a mistyped mark (`"240"`).
- Undo of the first resize of a figure born with a width returns to the birth width. Pinned
  at the reader, not through history.

Not established:

- The Infinity throw in the renderer's reuse key was reasoned by the reviewer; the test for it
  was shown red with the type check disabled, by the implementer only. The same throw is
  still possible for a non-finite value inside `props`.
- Unpinned through the real editor path: two editors resizing concurrently, a resize of a
  figure a peer has deleted. Both are pinned at model level only.
- Drag resize has no test, before or after. Demos were edited by reading; Playwright is never
  run.

Step 2c as built (2026-11-30, branch `islands-step-2c`, slice 5). Source under `packages/`
outside tests, demos and `test-islands` went +155 / −183 lines in 12 files, comments
included. The figure package's `index.ts` went from 230 lines to 178, the table's from 310 to
303. Suite: 255 files, 1980 passed, 6 skipped, 0 failed (controller run on `26a6eab`).

- A view's context is `zid`, `slot` and `blocks`. `renderBlock` and `newOffsetMap` are gone.
- `ctx.slot(key, el)` paints the slot into `el`, replacing its children, and declares the
  region. `{ editable: false }` only paints. Core paints at draw time only: under a mount the
  region's binding keeps it current; without one a reused island's regions are not repainted.
- `ctx.blocks(key)` returns the ids of the slot's live block markers, in order. It reads the
  stored slot document, which is NOT a field of the node (this corrects the list above): both
  readers record `node → run.slots` in a WeakMap in `@zettel/projection`, read through
  `islandSlotDocs(node)`. A projected tree stays plain data that two converged peers agree on;
  a document's mark log does not. A hand-built node answers `[]`.
- The rebuild rule: an island's element is rebuilt when its props, its attrs, or an answer
  `ctx.blocks` gave on the last draw changes. A slot is re-read only when its document object
  changed. A call to `ctx.slot` or `ctx.blocks` after `render` returned is ignored.
- `IslandNode.grid` is gone. The table's facet returns its live cells under `slots`.
- The figure registers nothing: `registerFigureIsland` and its projection facet are deleted
  (earlier than the last slice, where the list above put it), and core's fallback reads it.
  A figure's stored slot under any key is now projected and listed for repair, where the
  facet named only `media` and `caption`.
- `liveBlockIds(doc)` is new in `@zettel/model`, in `whole-record.ts`: a whole-slot read by
  intent, called by the renderer only when that slot's document changed.

Consequences to know:

- A figure with no stored caption, drawn WITHOUT a mount, has an empty `figcaption`; before it
  held one empty paragraph. Under a mount nothing changes. No existing test changed its
  assertion for this (the list above predicted three).
- `ctx.blocks` has no production caller until the table uses it in the next slice.
- `{ editable: false }` has one caller, the figure's media slot when the figure has no asset.
  Everything in the repo that produces a figure gives it an asset, so that branch runs only
  for tests, the demo and hand-built records.
- `ctx.blocks` answers ids only, so an attribute on a row block would not rebuild the island.
- An island nested in a slot has its regions recorded but not bound, as before.

Not established:

- The cost of the rebuild check on a large table was reasoned, not measured.
- No transform between the readers and the renderer copies an island node (which would lose
  its slot documents): reasoned by the reviewer from reading, not pinned by a test.
- Keyboard-only entry into an unwritten caption is unchanged code with no test.
- Red-proofs for the new tests were run by the implementers only.

## Step 2d as built (2026-11-30)

Slice 6, branch `islands-step-2d`. What the code does; where it differs from anything above,
this wins.

- A table island has `props: {}`. Its slots are `rows` and `columns` (one `"paragraph"` block
  marker per row or column, in order) and one slot per written cell keyed `row|column`. The
  marker type is a literal, not the schema's text block type as written above: nothing reads
  the type and the four functions below take no schema. (My call.)
- `@zettel/island-table` exports seven names: `tableIsland`, `cellKey`, `addRow`, `addColumn`,
  `removeRow`, `removeColumn`, `tableView`. The four changes are path splices built from ids
  alone. The reducer, the inverse, the liveness registers, the reader helpers, `reviveRow` /
  `reviveColumn`, the projection facet and `registerTableIsland` are deleted; the package
  registers nothing and is 69 lines (303 before).
- Order of concurrent adds, remove against revive, and undo are core's splice rules. Rows two
  people add after the same row now order by core's rule (counter first, then name), which is
  not the order the table's own reducer gave.
- An add whose anchor is not in the slot is refused (the old reducer appended).
- The record format version is 3 and every older record is refused. Number 2 had been used by
  an earlier format, so the line under "Steps" about version 2 now describes a record refused
  by its version, and the separate check for `unplaced` islands is deleted.
- Core change found on the way: a path splice that is refused, or whose delete/revive targets
  are all absent with nothing to insert, now returns the document it was given. Before, it
  rebuilt the island run and stored an empty document for a slot that was not stored.
- HTML paste and "insert table" build the new shape in place, as decided.

- A table's projected node now carries `rows`, `columns` and the cells of removed rows and
  columns under `slots`; before it carried live cells only. Nothing in the packages turns a
  projected island's slots into text (markdown and text-diff do not read them), so no removed
  row's text reappears anywhere; a host that walks `slots` itself must filter by the live
  rows and columns.
- `data-z-table-cell` is gone from the table's cells; `data-z-slot` identifies them.

Found, NOT fixed here. Observed on this branch; on `main` by reasoning only (this branch
changes one comment in `mount.ts` and nothing in `selection.ts`, and the seed lives in the
mount, so a figure's never-written caption is probably reached the same way):

- Focusing a cell that was never written seeds it as its own undo unit. The next undo removes
  the seed and then throws while restoring the caret (`block marker $implicit:0 not in doc`);
  typing into that cell is dropped until it is focused again. Reached by: insert a table,
  click any cell but the first, undo; add a row or column, click a new cell, undo; paste a
  table with spans. Observed by the reviewer with a temporary test.
  FIXED on branch `seed-is-not-an-undo-unit`: the seed is committed with origin `"seed"`,
  which the transaction loop applies and hands to `onCommit` but keeps out of History, and the
  mount pushes no undo entry for it. Left open: the loop's empty-document repair
  (`"repair-empty-doc"`) does enter History with no entry on the mount's stack, so an undo
  right after a repair leaves the two one step apart (read, not reproduced); and a
  `handle.dispatch` made while a code-placed selection sits in a never-focused empty slot is
  still an undo step with a `{0,0}` selection.
- `handle.dispatch` sends an op to the region holding the caret, so a table change dispatched
  with the caret in a cell is addressed inside the cell and skipped, silently. Table changes
  go through `dispatchRoot`; the doc comment now says so. Whether a skipped local op should
  be a refusal is open.

Not established:

- Typing into a cell of a newly added row or column is not tested (the undo bug above lives
  there).
- The ported concurrency properties were shown red by breaking the test harness, not core.
- The last fix commit (version 3, the absent-target rule, shared test helpers) was read by me
  in its three source hunks and by no reviewer; its version tests were not shown red.
- Demos were edited by reading. Playwright is never run. No benchmark was run.

## Step 2e as built (2026-12-01)

Slice 7, branch `islands-step-2e`, the last of step 2. What the code does; where it differs
from anything above, this wins.

- Core has two kinds of change, `splice` and `mark`. `op: "island"`, `IslandChange`, the model
  and projection island registries, their facet types, every `register…Island` function,
  `registerBuiltinIslandsForTest`, `createEditor`'s `registerBuiltinIslands` option and
  `scripts/island-gates.sh` are deleted.
- The undo barrier is gone: `invert` returns a `Transaction`, a history entry has no
  `invertible` flag, and no unit is uncrossable. `topUnit` is deleted.
- Every island is read one way, by one function (`islandNode`): each stored slot projected
  under its key, attributes from the marks on its position. A file card's stored slots, if a
  record ever had any, are now projected and repaired like any island's.
- `render(tree, opts?)`, `renderInert(tree, opts?)`, `reconcile(root, tree, prev?, opts?)`:
  the document argument nothing read is gone.
- The test probe island's `flag` is a declared boolean attribute; `setFlag` builds
  `setIslandAttr`. Undo of an island's first attribute value leaves it absent.
- The walk for clocks inside an island's birth data is deleted (nothing writes one);
  `propsIds` still finds ids there so the allocator never re-issues them.

Calls made here, beyond removal:

- An op of a kind this version does not know, arriving from a peer, is skipped and reported
  as `unknown-op`; ids it carries are still observed by the allocator. Before, such an op was
  an `op: "island"` for an unregistered type or a crash.
- A LOCAL commit that core skips for any reason now throws `commit refused` and changes
  nothing; the `REFUSALS` set is deleted. This closes two notes from step 2d: `handle.dispatch`
  of a table change with the caret in a cell throws instead of silently doing nothing, and a
  commit that changed nothing can no longer become an undo step. A peer's skipped ops still go
  to the host's `onSkip`.
- NOT settled here although an earlier note said this slice would: one export carrying an
  island's definition and its view. It is an API design, to be shown before it is built.

Consequences to know:

- A host can no longer get an editor without the built-in island views; it can replace one by
  name but not remove one.
- Undo or redo of an island attribute under a schema that does NOT declare that attribute
  rebuilds the mark as an expanding one, so text typed next to the island picks the attribute
  up (repro: "a" + probe, `setFlag(false)`, insert at end, undo twice, redo twice, under the
  default schema). Right under a schema that declares it. Predates this slice (the figure's
  width has it); it is the "view without definition" question again.
- `packages/test-islands/package.json` still lists `@zettel/projection`, which it no longer
  imports; removing it means a hand edit to the lockfile.

Not established:

- The last fix commit (the refused local commit, `islandNode`) was read by me in its core
  hunks and by no reviewer. That no input handler can commit an op core skips rests on: the
  only newly fatal code is `island-absent`, which needs a path; the mount builds a path in one
  place; the only shipped caller that passes its own path (`resizeImage`) uses `dispatchRoot`;
  and two mounted tests in `mount.host-gone.test.ts` (typing, and undo then typing, after a
  peer deleted the table) do not throw. Not all fifteen commit sites were read.
- The randomized undo walk mixes attribute changes with text edits only across single-op
  transactions in one undo group; a multi-op transaction is covered by one example test.
- Demos were edited by reading. Playwright is never run. No benchmark was run.

## One export per island, as built (2026-12-01)

Branch `one-export-per-island`. Approved by Julian as shown in the design artifact. Where this
differs from anything above (the `views` option, `tableView`, `figureView`, `fileView`,
`figureDefinition`, `IslandViews`, "replace a built-in view by name but not remove one"), this
wins: none of those exist.

- `Island = { definition, view }` is a type in view-dom, re-exported by `@zettel/editor`.
  The island packages export `table`, `figure` and `file`.
- `mount`, `render`, `renderInert` and `reconcile` take `islands`, a list. `mount` throws
  before it draws anything when a listed island is not declared by its schema, is declared
  there with different attributes, or is listed twice. A schema island with no listed view is
  a placeholder, not an error. `render`, `renderInert` and `reconcile` have no schema and
  check nothing.
- `createEditor`: with neither `schema` nor `islands` it uses the shared `editorSchema` and
  `builtinIslands` (exported; `[...builtinIslands, mine]` adds one). With `islands` and no
  schema it builds a schema from the default definitions plus those islands' definitions.
  With a `schema` and no `islands` it lists NO islands (my call: a host that supplies the
  vocabulary lists its islands; no filtering by what the schema happens to declare).
- `editor.schema` is the schema the editor runs on.

Not established:

- The fix commit (the attribute comparison, the defaults, `editor.schema`, `builtinIslands`)
  was read by me in its source hunks (not its test hunks) and by no reviewer.
- With the figure left out of `islands`, `createEditor` still listens for
  `zettel-image-resize` and would write a `width` the schema does not declare. Only the
  figure's view sends that event. Read, not run.
- The test `mount's check treats an island named like an Object.prototype member as
  undeclared` was red only on the old message text; the guard already held.
- The comparison is of declared attributes only, which is all a definition holds today.
- Demos build their own schema now and were edited by reading. Playwright is never run.
- `tableIsland` builds an island RUN, not an `Island`; the name is now misleading and was
  left.

## Islands claim paste, as built (2026-12-01)

Branch `islands-claim-paste`. Julian approved `fromHtml` only (no `create` member) and the
deletion of `packages/editor/src/block-insertion.ts`, which had no caller in this repository.

- `Island.fromHtml?: (el) => ((ctx: PasteCtx) => IslandRun) | null`. The island decides from
  the element alone and returns null to pass, or a builder. Core then places any loose text
  before it, mints an empty host paragraph, and calls the builder; inserted ids must ascend,
  so only the builder may allocate. (The approved signature was `(el, ctx) => IslandRun |
  null`; it needed a wrapping allocator with a side effect on first use. My call.)
- Asked: every element at block level in pasted HTML, in list order, first answer wins; the
  image in a `<p>` holding only an image; a pasted markdown image, as an inert `<img>`.
  `ctx.slot` reads nested HTML with the same islands, so a figure in a pasted cell is a
  figure.
- A builder that returns another island type than its own definition's throws
  `paste: island "<name>" built a "<type>"`; the paste is cancelled and the document is
  untouched. The paste event is now cancelled before planning.
- Unclaimed: `<figure>` → its caption as blocks, else the alt text; `<img>` → its alt text;
  `<table>` → each cell's content as blocks (my call; with no table island a table used to
  be a placeholder character).
- `packages/view-dom` names no island type. The table's cell-key layout is written once.
- Deleted with the insertion module: `insertionSiteAt`, `blockInsertionOps`, and "insert
  details".

Limits, known and left:

- An element is asked only where paste treats it as a block. A custom tag pasted on its own
  with only inline content, a `<p>` or `<div>` inside an `<li>`, and a nested `<ul>` are not
  asked.
- In a list, a claimed island's host paragraph lands after the list, as a figure's did
  before.
- Still naming a type outside the island packages: `packages/editor/src/editor.ts` (the
  figure's resize event) and `packages/markdown/src/from-doc.ts` (a figure as an image).

Not established:

- The decide-then-build commit and the cancel-before-planning commit were read by me in
  their source hunks and by no reviewer.
- That creating the markdown `<img>` in the live document started a network request is
  reasoned, not observed; jsdom cannot show it.
- No browser run; Playwright is never run.

## A view sets its own attributes, as built (2026-12-01)

Branch `view-sets-attr`. Approved by Julian as shown in the design artifact. Earlier sections
that mention `resizeImage` or the `zettel-image-resize` event describe what this removed.

- `IslandRenderCtx.setAttr(name, value)`. Called after drawing, from the view's handlers.
  It throws for a name the definition does not declare, for a value that does not fit the
  declared type (the readers' own test, exported from projection as `attrFits`), and when
  called while the view is still drawing.
- Under a mount it is one root commit of `setIslandAttr` through the route of
  `handle.dispatchRoot`: one undo step, `onCommit` once. The island's path is read at call
  time from where its element sits (painted slot elements are remembered against their
  island and key), so it reaches an island nested in a cell with the caret anywhere. An
  element no longer under the mount's root changes nothing.
- With no mount (`render`, `renderInert`, bare `reconcile`) a valid call does nothing.
- A call made during another change lands as its own change with its own undo step. That
  it WAITS for the outer change is pinned for a call from an `onCommit` listener only.
- Undo and redo of a nested island's attribute are pinned (the figure-in-a-cell test).
- The figure's resize handle calls `ctx.setAttr("width", …)`. The editor's listener, its
  `figure` check and the `input` event it fired on the root after a resize are gone;
  nothing in this repository listened for that event.
- `setAttr` is a required member of `IslandRenderCtx`.

Size: non-test source +77 / −49 in 8 files. The plan asked for a net removal and did not
get one.

Not established:

- The fix commit was read by me in full (non-test source) and by no reviewer.
- A caret inside the island's own editable slot when `setAttr` redraws the island (a callout
  with a body and a tone button): not tested.
- The plan's note that no test drove the resize handle at base was wrong; two editor tests
  did.
- "Only top-level islands' slots are bound for editing" (so a nested figure's caption is not
  editable) is read from a comment in `enumerateHostBindings`, not run.
- No refusal of the commit is reachable through `setAttr` once name and type are checked, so
  "a refused change throws to the caller" has no test.
- `setAttr` from a custom element's `connectedCallback` during the first draw is untested.
- A drag in progress when a peer's change rebuilds the figure is dropped (reasoned).
- `packages/markdown/src/from-doc.ts` is now the one place outside the island packages
  that names `figure`.
- No browser run; Playwright is never run.

## Evidence, and what is not established

Established by reading the code at `90ccce6` (two written investigations, not re-run since):
every table, figure and file operation maps onto `splice` or `mark`; path edits and their
inverses are core today; the page builds `op: "island"` in one place (`resizeImage`).

Established by running: the ordering rule converges inside a slot (`c180017`); today's
`insertOrdered` misplaces a lower-sorting row.

Not run. Each becomes the first failing test of the plan task that depends on it:

- An attribute read from a mark over a carrier's position, with the fixed edge rule, surviving
  delete and revive of the carrier, and not appearing on text typed next to the carrier.
- Clearing an attribute by removing the mark.
- Two peers making the first write to the same missing slot end with one slot.
- A slot keyed `__proto__`.
- `invert` of a transaction that inserts a carrier and also marks inside one of its slots.
- `ctx.blocks` on an empty slot, on a slot whose every block is deleted, and on a slot a peer
  wrote text into: zero, zero, and only the blocks.
- Adding a row redraws the table; typing in a cell does not.
- Anything in a browser. The Playwright suites have never run in this repository.

A reviewer checked this design against the code on 2026-11-28 by reading. Its findings are
folded in above: the rebuild rule, `ctx.blocks`, the step order, the paste effect of dropping
merges, and the undo throw all come from it.

## What this changes in the schema design

`docs/superpowers/specs/2026-11-26-schema-design.md` gets one amendment pointing here: the
"Islands" section's `model:` and `projection:` facets, amendment item 1's description of 1b,
and the risk "islands make the schema not purely data" are replaced by this document. Julian's
statement of 2026-11-27 that the reading is a tree, recorded only on the unmerged branch
`schema-phase-1b`, is carried into the same amendment, and that branch can then be deleted.

## Left to the builder

- Names: `defineIsland`, `attrs`, `ctx.slot`, the two slot keys.
- Which block type a row is (the schema's text block, or a type the table package declares).
- Whether the attribute fold lives in the shared reading code or in both readers.
- How tests that build islands are regrouped.
- The order of work inside step 1, so long as the suite is green at each commit.

## Decisions taken on Julian's go-ahead

Each can be reversed before step 1 starts.

1. Atom carrier, not block carrier.
2. Birth data stays on the run; only what changes is a mark. The alternative, every value a
   mark, lets a peer overwrite one field of a tuple (a file's asset without its name) and
   needs a mark per value in every insert.
3. No per-slot root rule and no declared slots.
4. Cells of removed rows are still projected.
5. The host-gone guard is deleted.
6. Island views passed to `mount` are part of this work, and come first. The schema design
   put all views in phase 2; block and mark views stay there.
7. A view reads a list-like slot through `ctx.blocks`, and that read is what makes the
   element rebuild. The alternative, a key function each view supplies, is more code per type.
8. A peer whose schema lacks an island's definition stores and forwards its attribute marks
   but does not show them.

## Decided by Julian (2026-11-28)

1. **Merged cells are dropped for now.**
2. **The `schema-phase-1b` branch is deleted**; its one sentence is carried into the schema
   design.
3. **Retirement of a mark by name: "drop it then if there isn't an obvious use case."** There
   is one, so it stays, and only island retirement goes in step 0. The case: several marks of
   one type over overlapping text that must be removable one at a time, which is what
   comments, suggestions and any other annotation need. An ordinary remove covers a range and
   hides every mark of that type under it; retirement removes exactly the one it names. It
   has no writer in the repository once threads leave, so this is a call about the framework's
   users, and Julian can still overrule it.

## Status

Approved by Julian's answers above on 2026-11-28. Each step gets its own plan.
