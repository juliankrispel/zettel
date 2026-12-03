# The schema: core knows no names

Date: 2026-11-26. Status: approved by Julian, 2026-11-26. Phase 1 is being planned.

## Intent

Zettel is to be released as a low-level framework that others build editors on. Today its core
packages hard-code one editor's vocabulary: which blocks exist, what nests in what, which marks
exist, how each renders, what Enter and Backspace do in each. A developer who wants a block that
is not on the list has to edit core.

After this work, core holds mechanism only. Everything it knows about blocks, marks and islands
is handed to it. The standard blocks become a package written against the same public API an
outside developer uses.

Julian's bar (2026-11-26): an outside developer adds a `callout` block and a `highlight` mark from
their own package, with rendering, toggling, Enter and Backspace, without editing core.

## Terms

- **Schema**: what a document is. Which blocks, marks and islands exist; what may nest in what;
  which attributes a block may carry. Plain data. Peers editing one document must agree on it.
- **Views**: how each block, mark and island is drawn. Local to one app.
- **Keys**: which commands run on which keys. Local to one app.
- **Command**: a function from a read-only editor state to an edit, or nothing.
- **Kit**: a package of ready-made schema, views and keys for the ordinary blocks and marks.

## Decisions Julian made

1. Extension is by objects passed in. No global registries.
2. Packages export small definitions; the app composes them.
3. The schema is data only. Behaviour is not part of it.
4. Behaviour is code: core offers commands, key bindings and a few structural operations. There
   is no list of named behaviours (such as "exit when empty") in core. Those are ordinary
   functions in the kit or in the developer's package.
5. A command works on an explicit block taken from the selection (`selection.block`), not on
   implicit "current" state.
6. Agreeing on a schema is the app's responsibility for now. The schema carries a name and a
   version so that a document can name its schema in a later step (the sync client).
7. A block the schema does not know keeps its children where they were written.
8. How concurrent edits are resolved is the same for everything, stays in core, and is not
   configurable.
9. Three tiers: core, standard kit, kitchen-sink demo. Old documents need not load.

## Goals

- No block, mark, island or inline-object type name appears in the non-test source of `model`,
  `projection`, `editor-core`, `view-dom` or `editor`, except as documentation examples.
- `callout` and `highlight` are written in a package that imports only public API, and pass a
  test covering rendering, toggling, Enter and Backspace.
- The standard blocks and marks live in a kit package written against that same public API.
- Reading a document (projection) needs the schema and nothing else: no views, no keys, no DOM.
- At every merged step the existing suite stays green.

## Non-goals

- A document naming its schema, or peers checking each other's. Sync step.
- Typing shortcuts (`> ` for a quote) and per-block markdown export. Both fit the same pattern
  later as further parts a package can export. The existing input-rule code has no caller in this
  repository and is left as it is.
- Configurable merge rules, for marks or for islands.
- Any change to the stored document format beyond what "unknown blocks keep their children"
  requires (it requires none: it is a change to reading, not to storage).
- Rewriting `mount.ts` wholesale. Behaviour is lifted out of it piece by piece.

## Anti-goals

- A schema that carries functions. The moment it does, two peers cannot compare schemas.
- A kit that needs a private door into core. If the kit cannot be written on the public API, the
  API is unfinished.
- A second vocabulary of behaviour strings in core, replacing the first.
- Two readings of one document inside one process because the schema arrived by a global. The
  schema is always an explicit argument or bound at construction.

## What exists today (survey, 2026-11-26)

The facts the design rests on. Line numbers will drift; find by content.

**Nesting.** `projection/src/corrections.ts` holds `CONTAINMENT` (parent type to allowed child
types, with a `root` row), `canContain`, and `DEFAULT_CONTAINER` (`list-item` to `list`).
`resolveParentDetailed` sends a block to root when its parent is orphaned, in a cycle, or may not
contain it. `encloseRootInvalid` then wraps root-level strays in a synthesized "shadow" container.
A block of unknown type at root is left alone. A block whose parent is of unknown type is moved
out to root, because an unknown type's row is empty.

**Block type, parent and attributes are marks.** A block's type and parent are last-writer-wins
marks named `blockType` and `parent` on the block marker's own position, falling back to fields
on the marker. `checked` (list items), `start` (ordered lists) and `lang` (code) are marks on the
marker too. Only `checked` reaches the projected `BlockNode`; `start` and `lang` are read straight
from the document by the renderer and the markdown exporter. `lang` has no entry in `markConfig`,
so it wrongly uses the expanding default.

**Mark edge behaviour is fixed at write time.** `markConfig` in `model/src/marks.ts` gives each
mark a start and end bias. `addMark` and `removeMark` consult it once, when writing, and bake the
result into the stored anchors. Readers are type-agnostic. So whether a mark expands is not a
reading rule and peers need not agree on it. `blockType`, `parent`, `checked`, `start` must be
non-expanding or their anchors drift off the marker; the marker index relies on that.

**Two readings.** The projection applies containment corrections. The model's own `Reading`
(effective type and parent per marker) does not, and `view-dom` uses it for `blockInfo`. Only the
projection depends on the schema.

**Islands carry code that all peers run.** An island type has three facets in three module-level
registries. The model facet (`applyChange`, `invertChange`, `reMint`, id bookkeeping) runs inside
`apply`, on every peer. The projection facet (`project`, `liveSlots`, `corrections`) runs inside
every reading. The view facet renders. `apply(doc, txn, onSkip)` and `applyOp` take positional
arguments and reach the model facet through the global `getIslandModel`; an unregistered type is
skipped and reported.

**Rendering.** `view-dom/src/render.ts` holds `TAGS` (block type to HTML tag, fallback `p`) and
`MARK_TAGS` (five marks to tags). `link`, suggestion marks, deleted/inserted attribution, the
`mention` inline object, the list-item checkbox, ordered-list `start` and the details toggle are
each special-cased in `render.ts` and `reconcile.ts`.

**Keys.** There is no command or key-binding abstraction. `mount.ts` (about 4,800 lines) handles
keys in inline `if` chains inside one closure, `createBinding`. Each behaviour reads closure state
(`ctx.getDoc()`, `resolveRange()`, `blockInfo`, `alloc`, `loop.nextClock()`) and commits by hand
(`ctx.commit`, `syncDom`, write the caret, push undo). Mark shortcuts (Cmd+B/I/U, Cmd+Shift+X,
Cmd+K) are inline. The behaviour inventory:

- Enter: newline inside `code`, and exit from `code` on an empty last line; empty list item
  outdents; non-empty list item makes a sibling item that adopts the current item's children and
  starts unchecked; inside a quote, empty exits and non-empty makes a sibling; a quote holding
  its own text is first normalised into quote-with-paragraphs; inside `details`, a sibling
  paragraph; everything else splits and inserts a parentless `paragraph`.
- Backspace at the start of a block: refused in the first block of the document; an empty block
  after an island is removed and the island selected; a block after `details` merges into it; a
  list item with no previous sibling outdents; a list item with children merges and hands its
  children to the previous item; otherwise the marker is deleted, which merges with the previous
  block.
- Delete at the end of a list item: merges the next block forward if it is a list item, a
  paragraph or a `heading` (not `heading-2`/`heading-3`, apparently an oversight).
- Tab and Shift+Tab: act on list items only (nest under the previous sibling; lift to the
  grandparent or out to a root paragraph), carrying trailing siblings along and removing a list
  left empty.
- ArrowLeft at the start of a list item; click on a details summary; click on a task checkbox.
- Commands reachable only through the mount handle: `toggleList`, `setBlockType`, `todoList`,
  `details`, `toggleMark`, `link`.

Reusable pieces that already exist as functions: `turnInto` and `indent` (change type, change
parent), `addMark`/`removeMark`/`retireMark`, `spliceAt`, `planEdit` (its `split`, `delete` and
`mark` intents), `mergeListIntoOps`. Everything else is a closure in `mount.ts`. No general
"wrap these blocks in a container" exists.

**Hard-coded `paragraph`.** The plain split, the repair of a document left with no block
(`editor-core/src/txn-loop.ts`), the implicit leading block in the projection, and several paste
paths all name `paragraph`.

**Caches.** `projection/src/diff-reading.ts` caches a projected tree per document store at module
level. It would return a tree made under one schema to a caller using another.

**Entry points.** `createEditor`, `mount`, `createTxnLoop`, `createStore` and `project` each take
an options object. `projector()` takes nothing. `apply` and `applyOp` take positional arguments.

**Package dependencies.** `model` depends on nothing. `projection` on `model`. `editor-core` on
`model`. `view-dom` on `model`, `projection`, `editor-core`, `markdown`, `text-diff`. `editor` on
those plus `island-table` and `island-figure`.

## Design

### The schema (in `@zettel/model`)

```ts
const callout = defineBlock("callout", {
  group: "container",
  text: false,                             // does the block hold its own text? default true
  contains: ["text-block", "list"],        // groups or block names it may hold; default none
  attrs: { tone: ["info", "warning"] },    // attribute name to allowed values or a primitive type
});
const highlight = defineMark("highlight", { expands: true });
const link      = defineMark("link",      { expands: false, value: "string" });
const mention   = defineInlineObject("mention", { props: { user: "string" } });

const schema = createSchema({
  name: "acme-notes", version: 3,
  textBlock: "paragraph",                  // the block a plain split or a repair produces
  use: [kit.schema, callout, highlight],
});
```

- **Lists nest.** `use`, and the editor's `views`, `keys` and `paste`, each accept definitions
  and arrays of definitions to any depth and flatten them in order (Julian, 2026-11-26). An app
  writes `views: [kit.views, callout.views]` with no spreading, and a package may export one
  definition or many without the app caring which.

- `define*` return plain frozen data. `createSchema` composes them, resolves groups, and returns
  a frozen `Schema` whose data part (`schema.data`) is JSON-serializable.
- `createSchema` throws, naming both definitions, on a duplicate name, on `contains` naming a
  group or block nothing provides, and on a `textBlock` that is not a text-holding block.
- **Root** is a built-in container. `createSchema` takes `root: [...]` (groups or names allowed
  at the top level). When `root` is not given it is every block that declares no
  `defaultContainer` (see the amendment below; this replaced "every group").
  `createSchema` refuses a schema whose root does not allow its `textBlock`.
- **Block attributes** are declared per block. They are stored as they are today, as
  non-expanding marks on the block marker. The schema is what makes them non-expanding (fixing
  `lang`) and what puts all of a block's declared attributes on `BlockNode.attrs`, replacing the
  lone `checked` field and the renderer's direct reads of `start`.
- **Structural marks** `blockType` and `parent` stay core mechanism with reserved names. A mark
  or attribute definition may not use them.
- **Default container.** A block may declare `defaultContainer: "list"`: where a stray of this
  type is wrapped when found outside any valid parent. This replaces `DEFAULT_CONTAINER`.
- **Unknown blocks.** A block whose type the schema lacks is kept where it is, keeps its declared
  children, is exempt from nesting correction in both directions, and is flagged `unknown: true`
  on its node. Orphan and cycle corrections still apply, since they need no schema.
- `expands` is a rule for writing, not for reading. It is applied once when a mark is written and
  stored with it, so peers with different values never see different documents. It sits in the
  mark's definition, not on each write call, so that every command writes a given mark the same
  way (Julian, 2026-11-26). The API documentation says plainly that a mismatch between peers is
  harmless. Core itself forces block attributes and the structural marks to be non-expanding.
- **Text and children are independent.** `text` and `contains` are separate: a list item, a
  quote and a details block hold their own text and child blocks, as they do today. The reading
  does nothing to text found in a block declared `text: false`; it is kept and drawn.
  `textBlock` must name a block with `text: true`.
- **Inline objects** (the mention chip is one today) are declared with `defineInlineObject`,
  naming their props. An undeclared inline object is kept and flagged unknown, like a block.
- **One namespace for marks and attributes.** Attributes are stored as marks on the block
  marker, so `createSchema` refuses an attribute whose name is also a mark's, and refuses two
  blocks declaring one attribute name with different types. A block's `attrs` on its node hold
  only the names that block's type declares, so an inline mark that happens to span a marker
  does not leak in. A declared attribute whose stored value is outside the allowed set is passed
  through as stored; views must tolerate it.
- **Reserved names.** `blockType`, `parent`, `island-retire` and the decoration overlay `class`
  are core mechanism. No definition may use them, and no schema needs to declare them.
- **Undeclared marks.** Reading is permissive: a mark the schema lacks still appears on the text
  it covers, and simply has no view. Writing is strict: the structural operations return nothing
  for a mark, attribute or block the schema does not declare, and the low-level `addMark` takes
  the mark's definition as an argument, so there is no silent fallback to an expanding default.

### Islands

An island definition has a schema part and code parts:

```ts
const figure = defineIsland("figure", {
  props: { src: "string", alt: "string" },
  slots: { caption: { contains: ["text-block"] } },
  model: figureModelFacet,            // today's IslandModelFacet, unchanged
});
```

The model facet is code that every peer runs inside `apply`, so it cannot be data, and peers must
run the same one. This is the one place the schema is not pure data. `schema.data` records the
island's name, group, props and slots, and the island package's own declared `version`; the
facet itself sits beside the data on the `Schema` object. The projection facet moves to the same
definition (`projection: …`), supplied through a `@zettel/projection` helper so that `model` does
not import projection types (see "Layering").

An island is inline content today: it sits in the text of a block (a figure is a paragraph whose
only content is a figure island), and nesting correction never looks at it. That stays. An island
therefore has no `group` and takes no part in block nesting. Its slots do: each slot is a small
document of its own, and the slot's `contains` is that document's root rule. Inside a slot the
editor state carries the same `Schema` with the slot's root rule in place of the document's, and
the structural operations check against it.

The three registries and the `define/getIsland*` functions are removed. `registerTableIsland`
and its siblings become exported definitions.

### Threading the schema

No function finds the schema through a global.

| Function | Today | After |
|---|---|---|
| `apply`, `applyOp` | `(doc, txn, onSkip?)` | `(doc, txn, { schema, onSkip? })` |
| `addMark`, `removeMark` | consult global `markConfig` | take the mark's definition, or the schema, as an argument |
| `project` | `(doc, decorations?, opts?)` | `opts.schema`, required |
| `projector()` | no arguments | `projector(schema)` |
| `diffReading` and its cache | keyed on the store | takes the schema; cache keyed on store and schema |
| `createTxnLoop`, `createStore` | options object | `schema` in the options, required |
| `mount`, `createEditor` | options object | `schema`, `views`, `keys` in the options |

A `Schema` is compared by identity for caching. An editor is created with one schema and cannot
change it.

### Views (in `@zettel/view-dom`)

```ts
blockView("callout", (block) => {
  const el = document.createElement("aside");
  el.className = `callout callout-${block.attrs.tone ?? "info"}`;
  return el;
});
markView("highlight", () => document.createElement("mark"));
markView("mention", (value) => { /* build and return an element */ });
islandView("figure", figureViewFacet);      // today's IslandViewFacet
inlineObjectView("mention", (props) => …);  // replaces the hard-coded mention chip
```

- A view is a function, and that is the only form core accepts (Julian, 2026-11-26). There is no
  `{ tag, class }` shorthand in core. The kit may export a helper that builds a view from a tag
  name; it is an ordinary function on the public API.
- A block view returns the block's element. Core owns what goes inside it (the block's text or
  child blocks) and decides when to call the view again: when the block is first drawn and when
  its type or attributes change. An unchanged block keeps its element.
- A block view may add extra elements inside what it returns (the task checkbox, the details
  toggle). It marks them with the attribute core exports for view-owned controls, so reconcile
  and input leave them alone; that is today's `CARD_PART_ATTR` mechanism, renamed.
- A block with no view renders as a `div` carrying `data-block-type`. A mark with no view renders
  its text unwrapped. Neither is an error.
- Mark nesting order in the DOM is the order of the `views` list.
- Core ships no CSS.

### Commands and keys (in `@zettel/editor`)

```ts
type Command = (state: EditorState) => Edit | null;

interface EditorState {
  readonly doc: Doc;
  readonly schema: Schema;
  readonly selection: Selection;
  readonly nextMarks?: ReadonlySet<string>;  // set only after a mark is toggled at a cursor
}

interface Point { readonly block: Block; readonly offset: number }

type Selection =
  | { kind: "cursor"; block: Block; offset: number }
  | { kind: "range";
      anchor: Point; focus: Point;     // where it began, and the end the user is moving
      start: Point; end: Point }       // the same two points in document order
  | { kind: "island"; island: Island };

interface Block {
  readonly id; type; attrs; parent?: Block; children: readonly Block[];
  text; length;                        // length counts positions, not characters
  isEmpty; unknown: boolean;
}

// Derived. Exported by core as functions, never stored on the state.
marksAt(state): ReadonlySet<string>      // the marks on here; honours nextMarks at a cursor
blocksIn(range): readonly Block[]        // blocks whose own text the range touches, in order
atBlockStart(cursor): boolean
atBlockEnd(cursor): boolean
```

The selection is a tagged union: a command narrows on `kind` before it can ask about a cursor.

**The rule for what is a property (Julian, 2026-11-26):** the state and the selection hold stored
facts and cheap orderings; anything that reads the document is a function. So a cursor is a block
and an offset; `start`/`end` stay as properties because they are trivial and nearly every range
command reads them; and "which marks are on here", "which blocks does this range touch" and "is
the cursor at the start of its block" are functions. This keeps the selection from growing a
flag per question, and lets the kit or an app add such questions without touching core.

- `marksAt(state)`: for a range, the marks covering all of the selected text; for a cursor, the
  marks the stored anchors give the text at that position, replaced by `state.nextMarks` when it
  is set. This is what a toolbar reads.
- `blocksIn(range)`: every block whose own text the range touches, in document order. A container
  with no text of its own is not included (reach it through `parent`); a block with both text
  and children is included when the range touches its own text. The first and last may be partly
  selected; `start` and `end` say where. An island inside the range is not a block and is not
  listed.
- `atBlockStart`/`atBlockEnd` compare the offset with 0 and with `block.length`. `length` counts
  positions (an inline object or island takes one), which is why a named function exists: the
  obvious `text.length` is wrong in a block holding one.
- A `Block` is a view into one state: the same objects are reachable from the selection and
  through `parent`/`children`, and none is kept across an edit. `block.id` is the stable identity.

A range carries both views of its two ends: `start`/`end` in document order, which is what most
commands want, and `anchor`/`focus`, which a command passes back when it returns a new selection
so that the direction survives the edit and Shift+Arrow keeps extending the right end. Several
separate ranges at once, and a rectangular selection of table cells, are not modelled; a further
`kind` can carry either later.

An `Edit` is `{ ops?, selection?, nextMarks? }`: operations to apply; where the selection goes
afterwards (a cursor, a range, or a selected island); and the marks the next typed character
should get. The editor keeps `nextMarks` until the user types (the inserted text is made to match
it, as one undoable edit) or the selection moves (it is dropped). Each part is
optional, so "move the caret" and "arm bold at a collapsed caret" are edits with no operations,
as those behaviours are today. A command never commits. The editor applies an `Edit` through one path that does what every behaviour does by
hand today: allocate the clock, commit, sync the DOM, place the caret, push undo.

Structural operations, each returning an `Edit` or `null` when the schema forbids the result:

- `split(state)`: split at the cursor; the new block is of `schema.textBlock` unless told
  otherwise (`split(state, { type, parent, adoptChildren })`).
- `joinWithPrevious(block)`, `joinWithNext(block)`.
- `lift(block)`: move a block out of its container, to the container's parent.
- `moveInto(block, newParent)`: reparent.
- `wrap(blocks, type, attrs?)`: put blocks inside a new container. New.
- `setType(block, type, attrs?)`.
- `setAttr(block, name, value)`.
- `toggleMark(selection, name, value?)`.
- `insertText(state, text)`, `deleteRange(selection)`.
- `chain(...edits)`: combine several into one undoable edit.

```ts
keymap({ Enter: [exitCalloutWhenEmpty], "Mod-Shift-H": [(s) => toggleMark(s.selection, "highlight")] });
```

- For a key, commands are tried in the order of the `keys` list, then within each keymap in
  array order. The first to return an `Edit` wins.
- **No priorities (Julian, 2026-11-26).** A priority is chosen by a package author who cannot
  know what else is installed; list order is chosen by the app author, in one visible place.
  Commands are expected to be narrow (they answer only in their own block or situation), so order
  decides nothing unless two commands claim the same key in the same state.
- **Conflict warning.** Because commands are pure, a development build asks every command bound
  to a pressed key, not only the first. When more than one returns an edit it logs which
  commands, from which keymaps, and which one won. A production build stops at the first. The
  warning can be silenced per key for an overlap the app intends.
- Core's last resort, when nothing claims a key: Enter splits, Backspace and Delete remove a
  character or join blocks, typing inserts text. An editor with no keymaps still edits.
- `editor.run(command)` applies one; `editor.can(command)` reports whether it would return an
  edit; `editor.keys.describe(key)` lists the commands that would be tried and where each came
  from.
- **Without an editor.** The structural operations need only a document and a schema. A
  `stateOf(doc, schema, selection?)` function gives the same `EditorState` and `Block` handles a
  command sees, so a server import, a migration or a test fixture can call `lift(block)` and get
  the same schema checks. Applying the resulting operations there is the caller's job (`apply`).
- **The raw door stays.** `editor.dispatch(transaction)` remains, as today, for the rare change
  no structural operation expresses. Edits from other peers arrive through `applyExternal`, also
  as today; they are never commands.
- **Clicks.** Keymaps cover keys. A control a view adds (the task checkbox, the details toggle)
  handles its own click: the view receives a `run(command)` function alongside the block and
  calls it from its listener. There is no separate pointer-binding table.
- **Paste.** Core exposes one more list beside `keys`: `paste`, handlers of the form
  `(clipboard, state) => Edit | null`, tried in order, with plain-text insertion as core's last
  resort. Today's HTML and markdown importers (`clipboard-html.ts`, the paste half of
  `input.ts`) move to the kit as its paste handler, unchanged in behaviour; `view-dom` then no
  longer depends on `@zettel/markdown`. A per-definition paste part is not designed here.
- A command that throws is contained: the key falls through to the next command and the error
  goes to the existing skip sink.

### Layering

`defineBlock`, `defineMark`, `defineIsland`, `createSchema` live in `@zettel/model`.
`@zettel/projection` adds the projection facet type. `@zettel/view-dom` adds the view helpers.
`@zettel/editor` adds commands, keymaps and the structural operations, and re-exports the rest so
an app can import from one place. A server that only reads documents imports `model` and
`projection`.

`editor` stops depending on `island-table` and `island-figure`; `registerBuiltinIslands` goes.

### The kit

`@zettel/kit` (name agreed) exports `schema`, `views`, `keys` and `paste` for paragraph, the three headings, bullet,
ordered and task lists, quote, code block, details, and bold, italic, underline, strikethrough,
code and link. It also exports the commands it is built from that are useful to others (for
example a generic "leave the container when the line is empty"). `island-table`, `island-figure`
and `island-comment` stay separate packages and export definitions in the new shape.

The kit reproduces today's behaviour inventory above, behaviour for behaviour. Where today's
behaviour looks like an oversight (Delete not merging `heading-2`), the kit keeps it and a test
pins it, so that moving code and changing behaviour are separate commits.

## Phases

Each phase is planned and merged on its own, with the suite green at every merge.

1. **Schema as data; reading takes it.** `define*`, `createSchema`, a built-in default schema
   that reproduces today's tables exactly. `project`, the projector, `diffReading`, `apply`,
   `addMark` take the schema explicitly; the default is passed at every existing call site.
   Unknown blocks keep their children. `BlockNode.attrs`. Island model and projection facets come
   from the schema; the two registries go.
2. **Views passed in.** `blockView`, `markView`, `islandView`, `inlineObjectView`; `TAGS`,
   `MARK_TAGS` and the special cases in `render.ts`/`reconcile.ts` become the default views. The
   view registry goes.
3. **Commands and keys.** `EditorState`, `Edit`, the single apply path, the structural
   operations, `keymap`. Then each behaviour in the inventory is lifted out of `mount.ts` into a
   command in the default keymaps, one behaviour per commit, each pinned by its existing tests.
4. **The kit.** The default schema, views, keymaps and paste handler move out of core into
   `@zettel/kit`. A gate checks that core's non-test source names no types, with a short
   allow-list for the features phase 6 moves (`suggest-insert`, `suggest-delete`, `in-reply-to`,
   the mention chip, attribution rendering). The goal holds without exceptions after phase 6.
   Tests that need a vocabulary import the kit.
5. **The outsider test.** A `callout`/`highlight` package inside the repository whose imports are
   checked by a gate to be public API only, with tests for rendering, toggling, Enter, Backspace.
6. **Hand-wired features out.** Suggested edits, attribution colouring and show-deleted, the
   `in-reply-to` mark, mention chips, details. Each becomes definitions in a kitchen-sink
   package. Designed separately once phases 1–5 show what the API can carry.

Phase 3 is the largest and the riskiest. Phases 1 and 2 are mostly mechanical threading.

### Amendment: how phase 1 is being built (2026-11-26, awaiting Julian's confirmation)

The plan for phase 1 (`docs/superpowers/plans/2026-11-26-schema-phase-1.md`) differs from the
text above in three ways. Each is temporary and ends by phase 4.

1. **Phase 1 is split.** 1a covers blocks and marks (nesting, attributes, edge rules). 1b covers
   islands (facets on the schema, `apply` taking the schema, the two registries removed). The
   registries are reached from fifty test files and from inside `apply`; doing both at once would
   make a failing test impossible to attribute.
2. **The schema parameter is optional, defaulting to the built-in default schema.** About 1,450
   test call sites use `apply`, `project` and `addMark`, and phase 4 rewrites them anyway when
   tests start importing the kit. Until then every non-test call site passes a schema, and a gate
   enforces it. The parameter becomes required when the default leaves core in phase 4.
3. **Writing an undeclared mark is still allowed**, with the expanding rule. Tests write marks
   with arbitrary names. Refusal arrives with the structural operations in phase 3.

Decisions made while building 1a (2026-11-27, Claude's calls unless marked; awaiting Julian's
confirmation):

4. **Root's default.** When `root` is not given, root is every block that declares no
   `defaultContainer`. "Every group" left a schema with no groups an empty root, and "every
   block" made `defaultContainer` do nothing, because a block allowed at root is never wrapped.
5. **Root must allow the text block.** `createSchema` refuses a schema whose root cannot hold its
   `textBlock`. An empty document, a repaired document, the block that leads text before any
   marker, and a plain split all place a text block at root. A schema that keeps all text inside
   containers cannot be built until the placement of that default block is designed.
6. **`agent` is renamed `peer`** (Julian: "peer or user sound ok"; `peer` chosen because the
   value must be unique per writing copy, not per person). Done as its own change after 1a
   and merged to `main` on 2026-11-27 (`90ccce6`).
7. **Markdown is kit territory.** Export has no caller in the library and import is reached from
   `view-dom`. In phase 4 `view-dom` drops the dependency, import becomes a kit paste handler and
   export a kit function. How an outside block gets a markdown form is not designed.

8. **The reading is a tree** (Julian, 2026-11-27: "it is probably reasonable to assume that the
   reading is a tree"). `Block.parent` and `Block.children` in the command API may rely on it.
   Things that cut across blocks (comments, suggestions, selections) stay ranges over the flat
   sequence, not tree nodes.
9. **Phase 1b is replaced** (Julian, 2026-11-28) by
   `docs/superpowers/specs/2026-11-28-islands-as-data-design.md`. Islands get no facets at all:
   the "Islands" section's `model:` and `projection:` parts, item 1's description of 1b, and
   the risk "islands make the schema not purely data" no longer apply. Island views passed to
   `mount` move from phase 2 into that work; block and mark views stay in phase 2.

Known gaps 1a leaves, each owned by a later phase:

- An unknown block renders as a `<p>` with its children inside it (views, phase 2).
- Enter, Backspace, rich paste and block insertion still write the default vocabulary's type
  names, and some gestures read `checked` from the document rather than the node (commands,
  phase 3).
- Some `createSchema` error messages are rough: a duplicate name does not say which two
  definitions clash; `contains` given as a string is not refused (before outsiders, phase 2).
- Provisional parts of the public shape with no consumer yet: `BlockDef.text` beyond the
  text-block check, `MarkDef.value`, `Schema.isAttr`, `Schema.mark`, `data.inlineObjects`,
  `Schema.block()` returning resolved `contains`, `markBias` exposing the model's `Bias`.

### Phase 2, slice 1, as built (2026-12-01): one list; marks and inline objects

Julian approved the phase-2 proposal on 2026-12-01 ("I like it"). Slice 1 is on branch
`views-slice-1`. It replaces the four `…View` constructors of item 2 above with one list.

```ts
mount(el, doc, { schema, views: [...defaultViews, table, highlight] });
const highlight: Mark = { definition: defineMark("highlight", { expands: true }), view: () => document.createElement("mark") };
```

- **One list, `views`,** on `mount`, `render`, `renderInert`, `reconcile` and `createEditor`. An
  entry is `{ definition, view }`; `definition.kind` tells an island, a mark and an inline object
  apart. The `islands` option and `builtinIslands` are gone (`builtinViews` replaces the latter).
- **Every view is a function.** An island's `view` was `{ render }` and is now the function.
  A mark's view takes the mark's value and returns an EMPTY element; core puts the text inside,
  and throws `mark view "<name>" must return an empty element` otherwise. An inline object's view
  takes its props and returns an element, or `null` for the one-character placeholder.
- **`defaultViews`** (exported from `@zettel/view-dom`, with `safeHref`): bold, italic, underline,
  strikethrough, link, code, mention, drawing exactly what the renderer drew before. `render.ts`
  and `reconcile.ts` name no mark and no inline-object type.
- **Omitted or passed.** Omitted: `mount` uses the default views its schema declares; `render`,
  `renderInert` and `reconcile` use all of them. Passed: exactly that list, so a list without
  `defaultViews` draws no bold, link or mention though they can still be written.
- **`mount`'s check of a passed list:** each entry must be declared by the schema, the same in
  what drawing depends on (a mark's `value`, an inline object's `props`, an island's `attrs`; a
  mark's `expands` is not compared), and listed once per kind and name.
- **Nesting (Claude's call; the proposal said "list order").** Marks that declare a value wrap
  outside, one element shared by neighbouring runs with the same value. Inside them are core's
  own wrappers, unchanged: the decoration span, `ins`/`del` of a reading, the suggestion marks.
  Innermost are marks that declare no value, one element per run. List order decides within each
  group. This is what the renderer did before, stated as a rule.
- **When a mark is drawn.** One that declares no value: where its value is `true`. One that
  declares a value: where the value fits the type and is not the empty string.
- **An inline object's element is opaque to core.** Fixed here, and wrong before for the mention
  chip: reconcile reused the chip's inner text node as block text, so typing after a mention
  replaced the text node the caret was in, and the divergence check never ran on a block holding
  a mention.
- **No view is not an error:** an unlisted mark's text is unwrapped; an unlisted inline object or
  island is the placeholder.

Limits and things not established:

- Blocks are untouched: `TAGS`, the task checkbox, the details toggle and the ordered-list start
  are still in core (slices 2 and 3). An entry must have a view; a definition that is never drawn
  on its own (a table's merge block, say) cannot be listed yet.
- The suggestion marks, attribution `ins`/`del` and the decoration span stay in core (phase 6).
  `suggest-insert` and `suggest-delete` carry strings but declare no value.
- An inline object's element is rebuilt on every redraw of its block, as the chip was. A view
  holding state (a loaded image) would lose it.
- That nothing a user sees changed with no `views` passed rests on the existing mark, link and
  mention tests passing with their expectations untouched, and on a reviewer's reading. The
  mention chip's attribute order changed; nothing pins it.
- The mention bug was shown by switching the fix off, not by running the old commit.
- A click inside an inline object's element maps to the end of the block (so it did before, and
  for islands).
- `createEditor` with `views` and no schema: a listed definition named like a default must equal
  it (so a host may redraw `bold` with its own view), else it throws
  `createEditor: mark "bold" is declared differently from the default: pass a schema`.
- Nothing was run in a browser. Demos were edited by reading.
- The fix commit (`076d7ac`) and the `createEditor` refusal after it were read by Claude only,
  not by a second reviewer.

### Phase 2, slice 2, as built (2026-12-01): typed views; plain blocks

Julian approved the slice-2 proposal on 2026-12-01 and added: "We'll generally want to leverage
types as much as possible". Branch `views-slice-2`.

```ts
const callout = view(
  defineBlock("callout", { attrs: { tone: ["info", "warn"], collapsed: "boolean" } }),
  (attrs) => Object.assign(document.createElement("aside"), { className: `callout ${attrs.tone ?? "info"}` }),
);  // attrs.tone: "info" | "warn" | undefined
mount(el, doc, { schema, views: [...defaultViews, callout] });
```

- **A definition remembers what it declares.** `defineBlock`, `defineMark`, `defineInlineObject`
  and `defineIsland` are generic; `AttrValues<A>` is the type of the values a declaration allows,
  every name optional. A mark that declares no value is a `MarkDef<undefined>`.
- **A view is typed by its definition.** A block view takes its attributes, a mark view its
  value (exactly `true` for a plain mark), an inline-object view its props, an island view a node
  with typed attributes and a `ctx.setAttr` checked by name and type. `view(definition, draw)`
  infers the callback; entries of any kind sit in one `readonly View[]` with no cast.
- **A view is handed only values that fit its own entry's declaration,** filtered where core
  calls it, so this holds under bare `render` too. The projection is unchanged: a block node's
  `attrs` still carries a stored value that does not fit.
- **The default definitions are exported typed** from `@zettel/model`: `defaultBlocks`,
  `defaultMarks`, `defaultInlineObjects`.
- **Block views.** A block's view returns the block's EMPTY element; core puts the text and the
  child blocks inside (`block view "<name>" must return an empty element` otherwise).
  `defaultViews` gains the ten block types; `TAGS` and `blockTag` are gone. An entry may leave
  `view` out.
- **No view:** `<div data-block-type="…">`. It was `<p>`. With `views: [table]` every block is
  that `div`.
- **Redraw (Claude's call; the proposal said "called again when type or attributes change").**
  Each time core revisits a block it calls the view, and replaces the element only when the block
  type or the returned element's tag and attributes differ from what the existing element was
  built from. So the view must be a pure function of its attributes. On replacement the text
  nodes, island shells and child blocks move across and controls stay behind; the caret's text
  node survives a change of type, which it did not before.
- **When a listed view fits a schema (replaces slice 1's rule).** The schema declares the name,
  the same mark value, and no attribute or prop with a different type than the entry declares. A
  name only one side declares is fine, with one exception: the schema must declare every
  attribute of a listed island, because an island's view can write them (`ctx.setAttr`). With
  `views` omitted, `mount` uses the default views that fit.

Limits and things not established:

- Core still names `list-item`, `ordered-list` and `details` for the task checkbox, the list's
  start number and the details summary and toggle, and assumes the default tags in three places
  (`LI` in mount, `DETAILS`/`SUMMARY` in selection, the tag table in paste). Slice 3 and phase 3.
- Copy is the browser's serialization of the live DOM: a surface without the default block views
  copies `div`s, and its own copy pastes back as paragraphs.
- A difference a view makes that its element's tag and attributes do not show (a listener, a
  property) never replaces the element. A view that is not deterministic is replaced every visit.
- An inline object's element is still rebuilt on every redraw of its block.
- 55 existing tests changed: 52 passed islands only and gained `...defaultViews` (a reviewer
  sampled 6 of the 13 files, not all); 3 pin the `div` fallback under a passed list. About a
  dozen tests still pass a list without the default views and so run on `div`s; their subjects
  are the list itself or island drawing.
- Each redraw of a block costs one view call and one element; shadow containers pay on every
  pass. Not measured.
- Commit `99200eb` does not typecheck on its own.

### Phase 2, slice 3, as built (2026-12-01): blocks with a control

Julian approved the slice-3 proposal on 2026-12-01 ("Yes"). Branch `views-slice-3`. Where this
section and the slice-2 section disagree (the redraw rule, the empty-element rule for blocks),
this one is what the code does.

```ts
const listItem = view(defaultBlocks["list-item"], ({ checked }, ctx) => {
  const li = document.createElement("li");
  if (checked === undefined) return li;
  const box = Object.assign(document.createElement("input"), { type: "checkbox", checked });
  box.addEventListener("click", (e) => { e.preventDefault(); ctx.setAttr("checked", !checked); });
  li.append(box);
  return li;
});
```

- **A block view gets `ctx`.** `ctx.setAttr(name, value)` changes one declared attribute of the
  block as one undoable change, typed by the definition, with an island's contract (throws for an
  undeclared name, a wrong type, or a call while drawing; nothing without a mount). `ctx.text(el)`
  names the element inside the view's output that holds the block's own text; child blocks always
  go in the returned element.
- **What the view puts inside its element is the view's,** other than the text host and its
  ancestors. Core never reads it as document text, moves it or removes it, ignores input aimed at
  it, and leaves it behind when the element is replaced. Core's own content sits after it. The
  rule that a block view returns an empty element is gone.
- **Redraw (replaces slice 2's rule).** An element is kept while its block type and the
  attributes its view was handed are unchanged, and the view is not called. When they change, the
  view is called and its element replaces the old one; text, islands and child blocks move
  across. So checking a task replaces its `<li>`. A view may not return an element it returned
  before (`block view "<type>" returned an element it returned before`).
- **A view's write goes through the editing surface that owns its element** (a table cell's own
  binding when the block or island is inside one), so the caret stays where it was.
- **A write to an attribute the schema does not declare throws**
  (`setAttr: the schema declares no attribute "<name>" on block "<type>"`).
- **The task checkbox, the details summary and toggle, and the ordered list's start number are
  default views** emitting the DOM core emitted before. `render.ts` and `reconcile.ts` name no
  block type except in one line (below). The caret rules that named `LI`, `DETAILS` and `SUMMARY`
  are now stated over a view's own nodes and its text host.

Limits and things not established:

- **Dropped guarantee:** core no longer puts a checkbox back to the document's state when a
  script changed its `checked` property without changing the document. A click is cancelled and
  written, and the box is redrawn from the document.
- **Focus after a check.** The `<li>` and its `<input>` are replaced, and in jsdom
  `document.activeElement` is then `<body>`: a keyboard user's next key goes nowhere until they
  click back in. Not fixed; what a real browser does is not established. Keys aimed at a
  view-owned node are ignored by the mount, EXCEPT a checkbox input, so undo by key aimed at the
  box still works. That exception names a kind of control in core and is a stopgap.
  **In a browser (2026-12-01, Chromium and WebKit, `e2e/task-checkbox.e2e.ts`):** focus stays on
  the editor after a check by click and after a check from the keyboard (focus on the box,
  Space); typing and the undo key work straight after. Those four tests pass with and without
  the checkbox exception, so the exception only serves a key pressed while focus rests on a box.
- With the caret elsewhere in the same surface, a click on a box leaves the caret where it was,
  through undo and redo. With the caret in the root and the box in a table cell, the caret moves
  into the cell, as it did before this slice (reasoned from the old code, not run).
- A write the schema refuses throws at the view's call; typing afterwards still works.
- A peer's change to `checked` during a composition in that item waits for the composition to
  end; then the item is replaced and the composing text node moves with its text and caret
  (pinned in jsdom; shown red against the deferral).
- Checking a task moves any island in that item into the new element (a detach and reinsert).
- Core content always follows a view's own nodes: a view cannot place a trailing control.
- Paste strips `input`, `button` and `[data-z-card-part]` only; a host control of another tag
  would copy and paste as text.
- The details view cancels summary clicks under bare `render` too.
- Still named by core: `list-item` and `details` in one line of `captureInline` (which blocks
  with children get a caret filler); the editing commands in `mount.ts`; `clipboard-html.ts` and
  `input.ts`. Phase 3.
- The model function that writes a block's attribute is still called `setIslandAttr`.
- Write routing inside nested slots covers one level (a cell); deeper paths go through the root
  as before.
- The attribute order on a task `<li>` and an `<ol>` changed; nothing reads it.
- An island's `ctx.setAttr` from inside a cell: its caret test was green before the routing fix
  too, so the fix is shown for blocks only.
- The two fix commits (`40869ad`, `79832eb`) were read by Claude only.
- The browser suites were first run in this repository on 2026-12-01, after this slice merged:
  Chromium 97 of 97, WebKit 38 of 38. The demo bundles were built with `npx esbuild` directly
  and the server started by hand, because the config's own start command uses `pnpm`.
- Source outside tests shrank: 204 lines added, 251 removed.

- The selection after a replacement is asserted, but it also held before; only the text node's
  identity tells the new behaviour from the old.
- Nothing was run in a browser. The fix commit (`c593897`) and the island exception after it
  were read by Claude only.
- Source outside tests grew: 296 lines added, 209 removed.

### Phase 3, slice 1, as built (2026-12-01): the command seam; mark shortcuts

Julian approved the phase-3 proposal on 2026-12-01 ("Yes go ahead"). Branch `keys-slice-1`,
which sits on `browser-suites`. Where this section and "Commands and keys" above disagree, this
one is what the code does.

```ts
import { mount, defaultViews, defaultKeys, keymap, toggleMark } from "@zettel/view-dom";

mount(el, doc, {
  schema,
  views: [...defaultViews, highlight],
  keys: [keymap({ "Mod-Shift-h": [toggleMark(highlight.definition)] }), ...defaultKeys],
});
```

- **Where it lives.** `packages/view-dom/src/commands.ts` and `default-keys.ts`, re-exported by
  `@zettel/editor`: `mount` is what handles keys, and `editor` depends on `view-dom`.
- **`Command = (state: EditorState) => Edit | null`.** `null`: not mine, the next command is
  asked. `{}`: mine, nothing changes (the key is still prevented).
- **`EditorState`** is `{ doc, schema, selection, nextMarks?, id() }`. `id()` hands out a fresh id
  for an op; one left unused leaves a gap, which is harmless. The selection type is
  `EditorSelection` (the DOM already has a global `Selection`), the tagged union designed above.
  The block handle is `BlockHandle` (`Block` is the view entry) and has no `parent`/`children`
  yet. `offsetAt(doc, point)` gives a point's offset for building ops.
- **`Edit`** is `{ ops?, selection?, nextMarks? }`. Ops are one undo step and the selection is
  written after them (omitted: it stays, clamped into the document). A selection alone moves the
  selection. `nextMarks` alone arms marks for the next typed text; names that are not plain
  marks of the schema are dropped. It is the WHOLE set of plain marks that text carries: a plain
  mark it does not name comes off it. `toggleMark` builds it from what typed text would carry, so
  it changes only its one mark.
- **Two command factories:** `toggleMark(mark: MarkDef<undefined>)` and
  `setMark(mark: MarkDef<V>, value | null)`. A valued mark passed to `toggleMark`, or a value of
  the wrong type, is a type error. Rule: what a host binds is a command or a function returning
  one.
- **Keys.** `"Mod-b"`, `"Mod-Shift-x"` (modifiers in the order Mod, Alt, Shift; `Mod` is meta or
  ctrl, as before), and `"input:formatBold"` for a `format…` beforeinput type. Commands are tried
  in list order, then array order. `defaultKeys` binds the four mark shortcuts and their four
  input types.
- **One gesture, one run.** A key press fires a keydown and a beforeinput. The first claims and
  applies; the second is prevented without asking any command.
- **`applyEdit` replaced `doMark`** with the same undo behaviour (own undo step, selection
  restored on undo and redo, direction included). `handle.run(command)` and `editor.run(command)`
  apply one command to the live selection.
- **At a caret, `toggleMark` starts from the marks a typed character would get there**, found by
  typing one into a throwaway copy of the document. So a neighbouring proposal's or reply's mark
  is not armed. Typed text is then given only the armed marks it lacks: inside a proposal it
  inherits the proposal's mark and none is written in the typist's name.
- **Refusals.** A bound key that this slice cannot dispatch throws at mount
  (`mount: the key "Tab" cannot be bound yet`): Tab, Backspace, Delete and undo/redo with their
  Shift and Alt forms, and any `input:` type that is not `format…`. A command that throws is
  skipped and reported through the skip sink. Bound keys do not fire during a composition.

Changes a host that passes no `keys` can see:

- Cmd+B with an island selected does nothing and the browser's own bold is refused (before: the
  island's position was marked).
- The editor's `toggleMark(name)` and `link(url)` do nothing when the schema does not declare
  that mark (before: they wrote it).
- A toggle over a backward selection keeps it backward.
- The `fallbacks()` counter no longer counts a mark keydown.
- With the caret just before a `code` run, toggling another mark no longer arms `code` for what
  is typed (before, the character to the right decided). Reasoned from the code, not tested.
- Typing after a toggle no longer re-writes a mark the typed text already inherits (bold inside
  bold): fewer operations, same document.

Limits and things not established:

- A mark toggled OFF at a caret inside marked text does not un-mark what is typed next. That was
  already so; a test now pins it.
- Cmd+K stays in core, because it asks the host for a URL and a command cannot ask yet. A host
  command bound to `Mod-k` runs first.
- `activeMarks()` was removed in favour of `markAt`, which reads a host's mark too.
- `editor.can`, `editor.keys.describe` and the conflict warning are not built.
- `run` called from inside an `onCommit` listener runs after that change and returns `false`.
- An `Edit.selection` naming a block the document does not hold throws after the commit.
- A caret in a surface with no block at all (an old empty caption) gives a command no
  selection, so a bound key does nothing there.
- `Edit.selection` takes block handles, but a command has no handle for a block its own ops
  create. Slice 2 (split) has to settle that.
- The fix round and the last fix (typed text given only the marks it lacks) were read by Claude
  only, not re-reviewed.
- On macOS a letter typed with Option arrives as the character it produces, so `Alt-x` is not
  what the keyboard sends; the same for shifted digits.
- The second-signal rule uses one shared flag: a bound key arriving in the same microtask as any
  other handled gesture is prevented without a command being asked. Not seen in a browser.
- `markIntentOf`, the `"mark"` kind of `Intent` and its `planEdit` branch are deleted.
- Source outside tests: 369 lines added, 322 removed.
- Browser suites on rebuilt bundles: Chromium 97 of 97, WebKit 38 of 38. No browser test
  exercises a host keymap; the existing ones exercise the default keys.

### Phase 3, slice 2a, as built (2026-12-01): Backspace and Delete at a block's edge

Backspace at a block's start and Delete at a block's end are commands in `defaultKeys`, built
from one operation, `join`, that a host can use for its own blocks.

```ts
export interface EditorState {
  // …slice 1's fields, plus:
  block(id: PositionId): BlockHandle | undefined;   // only a block the surface draws
}
export interface BlockHandle {
  // …slice 1's fields, plus:
  readonly parent: BlockHandle | undefined;          // where it is drawn; undefined at the top level
  readonly children: readonly BlockHandle[];         // the blocks drawn inside it, in order
}
export const blockBefore: (state: EditorState, block: BlockHandle) => BlockHandle | undefined;
export const blockAfter: (state: EditorState, block: BlockHandle) => BlockHandle | undefined;
export const atBlockStart: (s: EditorSelection) => boolean;
export const atBlockEnd: (s: EditorSelection) => boolean;
export const join: (state: EditorState, block: BlockHandle) => Edit | null;

export interface EditPoint { readonly block: PositionId; readonly offset: number }
export interface Edit {
  readonly ops?: readonly Op[];
  readonly selection?: { readonly anchor: EditPoint; readonly focus?: EditPoint };
  readonly nextMarks?: ReadonlySet<string>;
}

// default-keys.ts
export const joinListItem: Command;      // Backspace, Shift-Backspace
export const joinAfterDetails: Command;  // Backspace, Shift-Backspace
export const pullIntoListItem: Command;  // Delete, Shift-Delete
```

- `join(state, block)` joins `block` onto the block before it: its text follows that block's
  text, its children become that block's children, the caret lands at the join. It returns null
  when no drawn block is before it, when the block before holds no text of its own (the schema
  declares `text: false`), or when the schema does not let that block hold the children.
- `blockBefore` / `blockAfter` are the neighbours in document order, containers included, read
  from the store (no walk). They are undefined when the neighbour is not drawn.
- `parent` and `children` are where the surface draws the block, read from the tree the binding
  last drew, indexed once per state the first time either is read. A container the reading made
  up to repair the document has no id and is skipped, so a block drawn in one has no parent.
- A command sees only drawn blocks, so a block hidden by `showBlock` is never joined onto. This
  is a deliberate change with the default keys: between two ordinary list items the old code
  merged the visible item into the hidden block. Now `joinListItem` claims the key and nothing
  changes; `joinAfterDetails`, `pullIntoListItem` and a host's own `join` decline, and the key
  goes on to whatever handles it next.
- Delete at the end of a list item just before a hidden block changes nothing (the generic
  delete refuses it). Pinned for a hidden paragraph and a hidden blockquote.
- A list item drawn in a made-up list has no parent, so it counts as "not first" and joins onto
  the block before it where the old code tried to outdent it (which refused at the top level).
- An edit's selection is given by block id (slice 1 took an `EditorSelection`). An offset past
  the block's end lands at its end. A block the document no longer holds leaves the caret where
  it was, clamped, and the undo step is still pushed. `toggleMark` and `setMark` return no
  selection; the selection stays as it was, direction included.
- A command that claims a key with `{}` counts in the `bailed` debug counter, for any key.
- `Backspace`, `Shift-Backspace`, `Delete` and `Shift-Delete` can be bound. A host keymap listed
  first runs before the defaults.

What stays in core, in this order, for Backspace:

1. Before the keymaps: an empty block with no children, not a list item, just after an island
   selects the island. A host keymap cannot take Backspace there. Core names `list-item` here
   too.
2. The keymaps (not during composition).
3. An empty first block with no children is kept (the WebKit refusal).
4. Until Tab is lifted in slice 3: the first item of a list outdents (not during composition).
   Core names `list-item` here, in Tab and in ArrowLeft.

Limits and things kept on purpose:

- Delete at the end of a list item pulls up a list item, paragraph or level-1 heading, and does
  nothing before a level-2 or level-3 heading. That is the old behaviour, kept and pinned
  (Claude's call, not individually answered by Julian).
- With `keys: []`, Backspace at the start of a later list item with children leaves its sub-list
  drawn at the top level, and Delete before a nested list removes the nested list's marker so
  its item is drawn in a top-level list. No text is lost in either. Both are pinned.
- A mid-text Backspace or Delete builds one handle for the caret's block (reading that block's
  text) and no index. Established by reading; no test gates it.
- The first-item test is written twice (the command and core's temporary fallback).
- Deleted: `mergeIntoPrevious`, `mergeWithChildren`, `mergeForward`, `mergeHost`,
  `hasPrecedingSibling`, and the two structural branches of `onKeyDown`.
- Source outside tests: 202 lines added, 251 removed.
- Browser suites on rebuilt bundles, after the fix round: four full runs, three passed 135 of
  135. The first failed `format toggle: select a word, Ctrl+B bolds it, …` at the undo step in
  Chromium; that test then passed 48 times in a row (5 alone, 3 in full runs, 40 under load).
  The cause is not known, and it was not compared against main.
- The fix rounds were not independently re-reviewed.

### Phase 3, slice 2b, as built (2026-12-02): Enter

What Enter does in a list item, a quote and a details is commands in `defaultKeys`, built from
one operation, `split`.

```ts
export const split: <A extends AttrTypes = {}>(state: EditorState, as?: {
  readonly block: BlockDef<A>;
  readonly attrs?: Partial<AttrValues<A>> | undefined;
  readonly parent?: BlockHandle | undefined;
  readonly takeChildren?: boolean | undefined;
}) => Edit | null;

// the island selection now names the block that holds the island
| { readonly kind: "island"; readonly island: { id; type }; readonly block: BlockHandle }

// default-keys.ts, bound to Enter in this order
export const splitListItem: Command;
export const leaveQuote: Command;
export const splitInQuote: Command;
export const splitQuote: Command;
export const splitInDetails: Command;
```

- `split` deletes a range (or a selected island) first, then moves what follows the caret in
  its block into a new block and puts the caret at that block's start. With no `as` the new
  block is the schema's text block at the top level. `takeChildren` moves the split block's
  children under the new block. It returns null when the schema does not let the parent hold
  the new block, or the new block hold those children.
- Leaving a quote needs no operation: `leaveQuote` uses the model's `turnInto` and `indent`.
- `Enter` is bound like a key but is asked only on the input that would split a block, never on
  keydown. In a code block that is only Enter on the empty last line, and the command sees a
  range over that line's newline. An Enter command can be asked while an IME composition is
  ending, as the built-in rules always were. (Changed in slice 3c: not while one is open.)
- A claimed Enter is applied by `applyEdit`: one undo step, undo restores the real selection.

What stays in core for Enter: the empty list item at a cursor outdents, before any keymap (until
Tab is lifted in slice 3); Enter inside a code block; a range that covers a region the surface
hides (`showBlock`) is split by core, which carves around it, without asking a keymap; the plain
split as the last resort.

Deliberate changes with the default keys:

- Enter is always its own undo step. Before, typing straight after Enter joined the split, so
  one undo removed both; on the path without browser target ranges a Backspace straight after
  Enter joined it too.
- Enter over a range that covers a hidden region makes a top-level text block. Before, it kept
  the list item or quoted sibling.
- A list item drawn in a made-up list gets a top-level text block. Before, it got a sibling
  under the missing list.

Removed from the public surface:

- The mount capability `inheritQuoteContextOnSplit`. A host that wants Enter to leave quotes
  flat passes a keymap without `splitInQuote` and `splitQuote` (`leaveQuote` stays). Not an
  exact replacement: a leaf quote directly inside a details is then split by `splitInDetails`,
  where the capability gave the plain split. Building such a keymap today means spreading
  `defaultKeys[0].bindings` by hand.
- `Intent`'s split fields `sibling`, `adopt`, `emptyExit`, `container`; `planEdit`'s split case
  keeps only the plain split.

Limits:

- `splitQuote` at the very start of a quote's own text inserts its two paragraph markers with
  two splices at one spot; their order comes from the model's tie-break for same-spot inserts.
  Pinned for one peer; not examined under concurrent edits. The code it replaces used one
  ordered splice.
- With `keys: []`, Enter in a list item, a quoted paragraph or a details child makes a
  top-level paragraph, which the reader sees AFTER the whole list, quote or details, not where
  the caret was (pinned). A host's own container block gets the same result with the default
  keys until the host binds Enter for it.
- Undo then redo of `splitQuote` at a quote's start keeps the two paragraphs in order (pinned).
- A host keymap never sees Enter in an empty list item at a cursor.
- Source outside tests: 155 lines added, 227 removed.
- Browser suites on rebuilt bundles after the fix round: ten full runs (1350 test runs), 1346
  passed. The four failures were undo or redo key presses that had no effect, in three Chromium
  tests (`undo seam (pin 4)` twice, `format toggle …`, `the undo gesture …`). The first of
  these fails the same way on f6e94cb, the commit before any keys work (2 of 20 runs), so the
  failure is older than phase 3. The other two were not seen in those 20 runs. Suspected, not
  proven: the undo/redo de-duplication flag (`urHandled`, unchanged since the first commit) is
  cleared by a zero-delay timer, and under load the next undo key can arrive first and be
  consumed as the previous key's second signal.
- The fix round was not independently re-reviewed.

### The undo guard, fixed (2026-12-02)

The suspicion above was proven with a unit test (two undo presses in one task undid one step) and
fixed on its own branch, merged at 3223afc. The guard now holds every unpaired event: the same
event reaching a second binding (a table cell's keydown bubbles to the root) or one event of the
other kind is the pair; a distinct event of the same kind is a new press. Twenty full browser runs
(2700 test runs) passed. The table case is covered by the browser suite only.

### Phase 3, slice 3a, as built (2026-12-02): Tab, Shift-Tab and every outdent

Slice 3 was approved as three merges: 3a (this), 3b (the handle's named methods and Cmd+K), 3c
(markdown typing rules).

**Surface added (`commands.ts`).**

```ts
interface EditorState { after(ops: readonly Op[]): EditorState }
selectedBlocks(state): readonly BlockHandle[]
const stay: Command            // claims a key, changes nothing
```

`after` is the state once `ops` are applied, with the same selection by block id and offset. It
applies them as the editor's trial document always did (the commit's clock, hints recorded) and
draws the result once, with the surface's own filter. It throws when a block of the selection is
no longer drawn. It is called on the latest state of a chain.

**Default keys (`default-keys.ts`).** `indentListItem`, `outdentListItem`, `outdentFirstListItem`,
`leaveEmptyListItem`, and `defaultBindings`, the plain record `defaultKeys` is built from:

```ts
Tab:         [indentListItem, stay],
"Shift-Tab": [outdentListItem, stay],
Backspace:   [joinListItem, outdentFirstListItem, joinAfterDetails],
Enter:       [leaveEmptyListItem, splitListItem, leaveQuote, splitInQuote, splitQuote, splitInDetails],
```

A host drops a default key with `keymap({ ...defaultBindings, Tab: [], "Shift-Tab": [] })`.

The commands read the drawn tree (`parent`, `children`); the three whole-record walks the old code
made per item are gone (`store.runs()` in `mount.ts`: 7 to 4). A move of k items projects the
document k − 1 times through `after`; one item, never (gated by a counted test).

**Removed public surface.** `MountCapabilities.indent`. A surface with no nesting passes a keymap
without Tab; the browser then moves focus.

**Left core.** The Tab branch, `indentItem`, `outdentItem`, `indentOne`, `outdentOne`,
`selectedRootItems`, `previousSiblingItem`, `subListChildOf`, the Backspace fallback and the
empty-item Enter rule. Core's key handling no longer outdents anything.

**Deliberate changes, with default keys.**

- The selection after Tab or Shift-Tab is the one the person had, by block id. Over several items
  it used to grow to the first item's start and the last item's end.
- Tab during composition is not handled and not prevented (it used to indent).
- A list item drawn in no list becomes a top-level paragraph on outdent. Shift-Tab there used to
  commit and then throw. A following item of the same made-up list stays where it is (it used to
  move into a new list).
- A range across a list the surface hides moves only the drawn items.
- On a surface that hides a block, Enter at a caret asks the keymaps. At cbd82bf it did not, so
  Enter in a list item there was a plain split. Slice 2b introduced that (commit 3e26424 deleted
  the fold that ran before the carve check); its "every list, quote and details case gives the
  same document" was wrong for this case.
- Two presses of a claimed key in one task are both asked: the claim flag remembers the kind of
  event that set it, and only a signal of the other kind is swallowed as its pair.

**A change in core.** A delete of exactly one block's marker is refused when the schema says
either block holds no text: the block before it (which would take the text) or the block deleted
(which would orphan what it holds). In the default schema those are `list` and `ordered-list`.
Without it, a keymap lacking `outdentFirstListItem` let Backspace put a first item's text into its
list, and Delete at the end of a block before a list, with default keys too, removed the list's
marker and left its items in a made-up list. The refusal counts in `bailed` and reports nothing
else. Known dead ends: Backspace in a paragraph right after an empty list; Alt- and Mod-Backspace
at a list's first item (plain Backspace outdents).

**Limits.**

- A list inside a blockquote or details: outdenting an item takes it out of the quote to the root,
  drawn in a made-up list. The old code did the same. Pinned as it is.
- A claimed key pressed inside a table cell is applied once (pinned), but the pin stayed green
  with each root guard disabled in turn, so what prevents a second application is not identified.
- ArrowLeft at the start of a list item is still a core rule naming `list-item`.
- `toggleList`, `todoList`, `setBlockType`, `details` are still in `mount.ts` (slice 3b).
- A claimed Tab swallows a `beforeinput` dispatched in the same task, as every claimed key does.
  Eight older tests gained one microtask wait after Tab for this.
- Source outside tests: 231 lines added, 428 removed.
- Browser suites after the last fix round: ten full runs (1350 test runs), all passed.
- Fix round 1 was independently re-reviewed (Ready). Fix round 2 (the second half of the refusal,
  one condition) was not.

### Phase 3, slice 3b, as built (2026-12-02): the handle's named methods and Cmd+K

`MountHandle` lost `toggleList`, `todoList`, `details`, `setBlockType`, `toggleMark` and `link`;
`mount` and `createEditor` lost `promptFor`; core lost `tryLink` and its Cmd+K rule. Each is a
command in `default-keys.ts`, run with `handle.run(command)` or bound to a key:

```ts
export const toggleList: Command        // the block at the selection's start: a list item leaves every list; any other becomes a bullet item
export const toggleTodoList: Command    // the selected blocks become todo items, unchecked
export const wrapInDetails: Command     // the selected blocks, under their common parent, go inside a new details
export const setBlockType: <A extends AttrTypes>(block: BlockDef<A>) => Command
export const promptLink: (ask?: (current: string | undefined) => string | null) => Command
// defaultBindings gains "Mod-k": [promptLink()]
// EditorState.id(count?) — with `count`, the first of that many consecutive ids, as inserted text needs
```

A host with its own prompt passes `keymap({ "Mod-k": [promptLink(ask)] })` ahead of `defaultKeys`.
`createEditor` keeps `bold()`, `link(url)`, `toggleList()`, `todoList()`, `details()`,
`setBlockType(name)` and the rest as calls to `run`; a name its schema lacks does nothing.

The documents are the old methods', op for op and id for id (reviewed branch by branch), one undo
step each. `mount.ts`: 23 lines added, 438 removed (comments included); `default-keys.ts`: 154
added, 28 removed; whole-record walks in `mount.ts` 4 → 2.

**Deliberate changes.**

- The selection after a command is the one the person had, by block id and offset. The old
  methods grew it to whole blocks. `wrapInDetails` still selects the new summary.
- With no selection a command counts nothing in `bailed` (three methods used to count one). A
  cancelled Cmd+K over a range counts one. Cmd+K on a selected island does not prompt.
- `setBlockType` for a block the schema lacks does nothing; the old method wrote the name.
- Only `Mod-k` is bound: Shift- or Alt-Cmd+K no longer link. Like every bound key, Cmd+K is not
  claimed or prevented during a composition or when the editor holds no selection.
- `wrapInDetails` commits as `"edit"`, not `"dispatch"`.
- A selected block the surface hides is left alone; the old methods retyped or wrapped it.
- A pending mark armed at a caret is dropped by these commands, as by any command.

**Limits.**

- `toggleTodoList` and `setBlockType(list-item)` project the record once per later selected block
  through `after`; `setBlockType` otherwise only per later list item leaving a list (gated by a
  count).
- Changing blocks to a type the surface hides (`showBlock`) commits, then the caret write throws
  out of `run`, before an undo entry is made. The old `setBlockType` had the same order (commit,
  draw, write the selection, then the undo entry), by reading it at 3c0972b; it was not run there.
  Pinned as carried over. Over two or more list items the command is skipped and reported instead.
- A host passing its own `keys` without `Mod-k` (or `keys: []`) no longer gets Cmd+K; before this
  slice core answered it whatever the keys. A change for such a host.
- Not pinned by a test: a hidden block inside the selection being left alone; a pending mark being
  dropped.
- The test call sites were moved with exact-string replacement per file; a reviewer spot-checked 18
  files. The new pins were proven red by the implementer, not by the reviewers.
- The ArrowLeft rule and the paste fold still name types in core. `activeMarks` and `ToggleMark`
  were removed in favour of `markAt`.
- Source outside tests: 217 lines added, 511 removed (demos included).
- Browser suites: ten full runs (1350 test runs) after the fix round, all passed. The first run of
  the branch failed four tests ten times each: the playground page no longer had `todoList`, which
  a browser test calls; the demo now wraps `run(toggleTodoList)`.

### Phase 3, slice 3c, as built (2026-12-02): markdown typing rules

New behaviour, not a move: the rules existed as two files nothing called. A `createEditor` surface
that passes no `keys` now converts typed markdown.

```ts
// @zettel/view-dom: a key form
keymap({ "text: ": [command] })   // asked when " " is about to be typed; claimed, it is not typed

// @zettel/editor
export const markdownTyping: Keymap   // { "text: ": [fence, inlineCode, blockTrigger], Enter: [fence] }
// createEditor with no `keys`: [markdownTyping, ...defaultKeys]. With `keys`: exactly those.

// @zettel/view-dom, exported for it (was default-keys' private listOps)
intoList(state, block, family, as?: { parent?: BlockHandle; attrs? }): Op[]
```

`# `, `## `, `### `, `> ` turn the block; `- `, `* `, `+ `, `N. `, `[ ] `, `[x] ` make it a list
item, joining the list of its kind before it and folding in those after, inside the block's
parent, an ordered list starting at N; `[ ] ` on a list item sets only `checked`; a fence with its
language then a space or Enter makes a code block; `` `x` `` then a space marks `x` as code. A
block rule fires only when the text before a cursor is the whole trigger; none fires in a code
block, over a range, on an island, on a block with children, or where the schema does not let the
parent hold the result. One undo step; undo gives back the trigger as typed, without the space.

`markdown-typing.ts` is 93 lines. Deleted: `matchInputRule`, `inputRuleOps`, `InputRule`, 266
lines of source. `mount.ts` gained 14 lines net: where `text:` is asked, and a debug counter.

**Changes in core.**

- `text:<data>` is asked on a cancelable `insertText` with data. `handle.insertText` does not ask.
- Enter and `text:` are not asked while a composition is open (the page is then ahead of the
  record, so a command would read stale text), nor over a range covering a block the surface
  hides. Before, Enter commands were asked during an open composition: `splitListItem` threw and
  was skipped; with these rules a fence converted and the composed text was lost.
- A keystroke with no binding builds no editor state (`handle.states()`, a debug counter, gates it).

**Deliberate differences from the old rule functions.** A paragraph whose stored parent is missing
converts (it is drawn at the top level). Children are the drawn ones. `start` and `checked` are
written in a different order; the documents are the same.

**Limits.**

- `capabilities.markdownHeadings`, `markdownImages` and `nestedMarkdown` govern a paste only;
  typing `# ` still makes a heading. Typing rules are closed by passing `keys` without
  `markdownTyping`. Open for Julian.
- Enter arriving as `insertParagraph` in the middle of a block while a composition is open: core's
  own split runs at a stale offset and the composed text is lost, with any keys. Older than this
  slice (by reading), pinned. Whether an engine sends that sequence is not established.
- The rules also fire in table cells (pinned, intended) and figure captions (pinned as a limit).
- `[ ] ` on a list item that has a child: the next typed character lands in the child, as in any
  empty task item with a child.
- A host passing its own `keys` gets no rules unless it lists `markdownTyping`.
- Browser tests: three, typed on a real keyboard in Chromium and WebKit, on a new demo page. No
  mobile keyboard, no real IME: every composition case is simulated events.
- Different from the proposal: it showed seven separate rules and two helpers (`textBefore`,
  `convert`) for a host's own rule. As built there are three commands, none exported, and no
  helpers; a host's rule reads `state.selection` itself and can call `intoList`. A host cannot
  drop one rule, only a whole key (`keymap({ ...markdownTyping.bindings, Enter: [] })`).
- `intoList`'s `attrs` is typed as any attribute values, not the list's declared ones.
- Fix round 2 (two tests, comments, three name literals) was not re-reviewed. Not proven red:
  the pending-mark, redo, containment-shape and figure-caption tests.

### Paste slice 4a, as built (2026-12-02): views read their own HTML

The per-definition paste part this spec left undesigned ("Paste", above). The `paste` handler
list is slice 4b; where pasted blocks land is slice 4c, not designed.

```ts
view(callout, draw, { fromHtml: (el) => el.matches("aside.callout") ? { tone: el.dataset["tone"] } : null });
view(highlight, () => document.createElement("mark"), { fromHtml: (el) => el.tagName === "MARK" });
```

- `Block.fromHtml` answers the block's attributes, named by the declaration's keys and typed
  loosely as values (they come from untrusted HTML); core writes each that fits the declared
  type and drops the rest. `Mark.fromHtml` answers `boolean` for a mark with no value, else the
  value or null. Null, and from an untyped host `undefined` or `false`, passes.
- For a pasted element at block level the reader asks islands, then block views, in list order;
  the first answer wins. `mount` refuses two views of one definition, so the order is between
  definitions; a host replaces a default view by leaving it out. For an inline element every mark
  view is asked and each that answers contributes.
- A claimed block's content follows its definition. With `text` and an empty `contains`, every
  child is read inline, except a child an island or block view claims, which is a block after
  it. With `text` and a `contains`, its direct inline nodes are its text and its block-level
  children are its children. Without `text`, every child node is read as a child.
- An `li` is a block boundary only inside `ul`/`ol`, a `summary` only inside `details`; an
  element at a block boundary that no view claims reads as its blocks, else one text block.
- The default vocabulary's rules (`h1`, `strong`, a bold `font-weight`, `li` with its box, `ol
  start`, `pre` with its language, and the rest) live in `default-views.ts`. `clipboard-html.ts`
  names no mark. A surface whose `views` leave out a default view no longer reads it: its
  elements read as text blocks, one per HTML block boundary.
- The default `pre` view writes `data-lang`, and reads it back, else an inner `code.language-…`.
- After either reader, `planEdit` writes a block type the schema does not know as
  `schema.textBlock` and drops a mark or attribute it does not declare.
- A throw from a view's `fromHtml` or an island's builder is contained: one `hook-threw` skip,
  and the paste lands as its plain text.
- `planEdit`'s last parameter is `views` (default `defaultViews`), not islands; `intentOf` and
  `htmlPasteOf` take `views` too.

Measured in Chromium (`e2e/paste-views.e2e.ts`): a block round-trips only when the selection
crosses its edge (a selection inside it, even of all its text, copies no block element); text
copied from wholly inside a mark arrives as a styled `span` with no mark element, so a host mark
survives that only if its `fromHtml` also reads the style.

Different from the proposal:
- "In place of its built-in tag table" holds for type names and attributes only. How structure
  is read stays in the reader, keyed by tag: `pre` verbatim, `details` taking its text from
  `summary`, the `ul`/`ol`/`li` nesting, a `p` holding only an image, and the fallbacks for an
  unclaimed `figure`, `img`, `table` and `hr`.
- "A host lists its own views first to override a default" was wrong (see above).

Differences from before, for the default vocabulary:
- An image an island claims, between text inside a paragraph, becomes a figure after the
  paragraph (was dropped). An unclaimed one is still dropped.
- `<details>` with no `<summary>` no longer writes its text twice; `<ol start="abc">` writes no
  start (was `NaN`). `<details><summary>s</summary>t</details>` pasted into a list item gives
  "s" and an item "t" (was "st").
- A sole-image `<p>` is offered to islands as its `<img>` only; a `<ul>` directly under a `<ul>`
  is now offered to islands.

Limits:
- The reader still names `list-item` and `checked` for items it makes itself and in the list
  landing code; `markdownContent` names the whole default vocabulary. Markdown paste is not
  opened to views.
- A host block pasted where the schema cannot hold it (in a quote, in a pasted list item) is
  written there and reads after the container. Before, an unread `<aside>` in a quote stayed in
  it as a paragraph. Landing is slice 4c.
- A markdown list pasted under a schema without lists lands as an empty text block with its
  items parented to it.
- A core error thrown inside an island's builder (from `ctx.slot`) is reported as the view's.
- An HTML-only clipboard whose view throws reports two skips.
- `capabilities.markdownHeadings`, `markdownImages` and `nestedMarkdown` are unchanged and now
  have paste tests: each, when false, turns a paste that holds the construct into plain text,
  HTML and markdown alike.

### Paste slice 4b, as built (2026-12-02): the `paste` list; capabilities and markdown leave core

Decided by Julian on 2026-12-02 ("the capabilities sound like more product code, markdown should
not be in core right?"). This supersedes the two `capabilities` lines above (3c and 4a limits).

```ts
// @zettel/view-dom
export interface Clipboard { readonly text: string; readonly html: string }
export type PasteHandler = (clipboard: Clipboard, state: EditorState) => Edit | null;
mount(host, { paste?: readonly PasteHandler[] })       // omitted: [defaultPaste()]
// @zettel/editor
createEditor({ paste?: readonly PasteHandler[] })      // omitted: [markdownPaste, defaultPaste()]
```

- Handlers are asked in order on a paste, as key commands are on a key: null passes, an `Edit` is
  one undo step, `{}` claims and changes nothing, a throw is one `hook-threw` skip and the next
  handler is asked. `state.views` is the surface's views.
- Core's last resort, when no handler claims, names no type: the plain text, each further line a
  block of `schema.textBlock` under the caret block's parent when that parent can contain one,
  else a block of the caret block's own type there.
- `defaultPaste()` (`default-paste.ts`) reads HTML through the views and claims plain text only
  where a name decides it: lines in a quote are its text blocks, lines in a todo item get a box,
  a line's leading indentation in a list item is dropped.
- `markdownPaste` (`@zettel/editor`) reads recognised markdown from the text and passes when the
  HTML is rich (`richHtml(clipboard, state)`). It is listed FIRST by default: `defaultPaste()`
  claims multi-line text in a quote or todo item, so listed second markdown would never be asked
  there. The preference is unchanged: rich HTML, then markdown, then plain.
- Both land through one exported function, which a host's own reader can call:
  `landPaste(state, block, build: (alloc, at, parent, landing) => { content, marks } | null): Edit | null`.
- `capabilities` and `MountCapabilities` are deleted, not moved. What a surface may hold is what
  its schema declares; a host that wants other paste behaviour lists a handler.
- `@zettel/view-dom` no longer depends on `@zettel/markdown`; a bare `mount` pastes markdown as
  its literal text. `mount.ts` and `input.ts` name no block type on a paste path, and
  `mount.ts` walks no whole record (the `store.runs()` allowlist row went from 2 to 0).
- `planEdit`'s paste intent is the plain form only, and it lost its `clock` and `views`
  parameters; `intentOf` lost `html` and `views`.

Different from the details shown before building:
- The default order is `[markdownPaste, defaultPaste()]`, not the reverse.
- The four capabilities were to become options of `defaultPaste`; they were deleted instead.

Differences from before:
- Every paste is its own undo step; typing after it starts a new one (it joined the paste's).
- Any throw inside a handler is contained, core's own refusal of a wrongly built island
  included (it escaped before).
- A rich paste over a range covering a hidden block lands as plain text (it landed rich, with a
  stray empty block). Handlers are not asked there.
- No text and HTML that builds nothing: a skip and a bail (before: silent, or with a selection,
  the selection was deleted).
- A caret block whose parent is not the root, cannot hold the text block, and is not a list
  item: pasted lines are blocks of its own type there (before: text blocks at the root).
- The empty-block replacement looks at drawn children, not stored ones.

Limits:
- A view or island whose reader throws while the caret is in a quote or a todo item: core's
  last resort lands the lines, so they leave the quote or get no box. Before, they stayed. The
  same for a plain multi-line paste over a hidden-block range that starts there. Pinned.
- A throwing view reports two skips through `createEditor` (asked by `richHtml`, then by
  `defaultPaste`).
- `default-paste.ts` names `blockquote`, `list-item` and `checked`: where blocks land is still
  the default vocabulary's rule, not the schema's (slice 4c).
- `insertFromPasteAsQuotation` is an ordinary paste; a handler cannot tell them apart.
- `pnpm-lock.yaml` was edited by hand for the moved dependency; `pnpm install` has not been run.

### Paste slice 4c, as built (2026-12-02): where pasted blocks land, from the schema

Approved by Julian on 2026-12-02: the full rule, and "a block the place cannot hold becomes the
block that place holds". This supersedes 4b's `landPaste` signature and its limit about
`blockquote` / `list-item`.

```ts
landPaste(state, block, build: (alloc, at, parent) => { content: Run[]; marks: PasteMark[] } | null): Edit | null
```

`ListLanding` is gone. A reader builds plain blocks under `parent`; `landPaste` fits them.

B is the block the paste starts in, P its parent, T `schema.textBlock`.

- **siblings**: P holds B's type but not T (a list item; a host `step`). Pasted blocks are
  blocks of B's type under P; the first joins B.
- **inside**: B holds text and holds T (a quote or `details` holding its own text; a host
  callout). Pasted blocks go under B, after its own text, which stays its own text.
- **beside**: otherwise. Pasted blocks go under P when P holds T, else at the top level.

Fitting each pasted block to that home: one the home can hold is kept. One it cannot hold, with
children and no text of its own, is unwrapped, its children fitted in its place. Any other is
retyped (B's type among siblings, else T), keeps the attributes and children its new type
allows, and the rest follow it in order. A block that kept its newlines (code) and is retyped is
one block per line. An island's host block is retyped but never joins B.

The text after a range is a T under the range's last block when that block is an "inside" one,
else a block of the last block's type beside it.

Plain lines: `defaultPaste` claims them inside an "inside" block (they are its T children),
among siblings with indentation to trim, and in a todo item.

Differences from 4b:
- `details` and a host container holding their own text take pasted blocks inside (they were
  split in two, the blocks between the halves at the top level). Plain lines stay inside too.
- A quote holding its own text keeps that text as its own (it was moved into a new paragraph).
- A block the home cannot hold loses its type where it used to be written under a parent that
  cannot hold it and drawn out of order: a code block or host callout pasted into a quote is a
  paragraph there; a heading or list pasted into a container of paragraphs is paragraphs.
- In a list item: a pasted island is its own item (was a paragraph after the list); an image's
  alt text with no figure view joins the item; a pasted `details` is an item with its body
  under it.
- Padded HTML (`<p>\n  one\n</p>`) reads as "one" everywhere; at the top level it used to keep
  the padding and make empty blocks.
- Every item a paste makes in a todo's list starts unchecked, the tail item included.

Limits:
- `default-paste.ts` still names `checked`: the schema has no fact for a new sibling's box.
- A pasted `<hr>` in a list item is an item reading "---", as at the top level (was dropped).
- A leading `<br>` in a pasted paragraph is dropped by the trim (was an empty block before it).
- Typing `> ` makes a quote holding its own text, so a block paste into a fresh quote leaves
  that text as the quote's own with the blocks under it. Enter and Backspace were run on that
  shape; nothing is lost.
- A caret block of an unknown type under a list: pasted blocks land at the top level, but the
  text after the caret stays in the list and so draws before them.
- A range from outside a quote into its own text deletes the quote's marker, as before; what
  remains draws at the top level.
- The markdown reader names the default vocabulary.

## Risks

- **The behaviour inventory is tangled.** List behaviour in particular shares helpers across Tab,
  Enter, Backspace and the list commands, and moves trailing siblings and prunes empty lists as
  side effects. Lifting it one behaviour per commit, under its existing tests, is the mitigation.
  Tests that reach into `mount` internals may need to move with the behaviour.
- **Threading the schema through `apply`** touches every caller of `apply`, including the fuzz
  suite. Mechanical, wide.
- **Islands make the schema not purely data.** Accepted; recorded so the sync step knows an
  island's version must be part of what a document names.
- **Composition order** decides who handles a key. `describe` makes it visible; a wrong order is
  still a silent behaviour difference.
- **Browser coverage.** The Playwright suites have not been run in this repository; phase 3
  changes exactly what they cover. They must run before phase 3 merges.

## Approaches considered

1. **One schema object the app writes in one place.** Smallest API; but a package cannot export
   a complete feature, reading rules and presentation sit mixed, and islands, which carry code,
   do not fit.
2. **Small definitions that packages export, composed by the app (chosen).** The unit of
   extension is what a package exports. Costs more API surface and composition rules.
3. **Definitions as code** (each type supplies functions for nesting, rendering, keys). Maximum
   freedom; but nesting rules written as functions cannot be compared between peers.

Within the chosen approach, behaviour was first drafted as named strings in the schema
(`enter: "exit-when-empty"`). Julian rejected that: it commits core to enumerating every
behaviour. Behaviour is commands, outside the schema.

## Left to the builder

- Exact type names and signatures, so long as the shapes above hold.
- Whether `EditorState.Block` is computed eagerly or lazily.
- How mount's existing tests are regrouped as behaviours move.
- The mechanics of the public-API-only import gate in phase 5.
- The names of the kit's exported commands.

## Open for Julian

- Whether `Block.parent` and `Block.children` are the stored structure or the corrected one the
  user sees. Today's key handling reads the stored structure. The design intends the displayed
  one; phase 3 settles it with tests on documents that need correcting.
- Whether the app passes three lists (`schema`, `views`, `keys`), or may also pass bundles. The
  design ships the three lists and adds bundles only if they prove tedious.
