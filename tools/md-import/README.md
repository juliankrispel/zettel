# md-import

Import a markdown file into an **ADR-015 v1 canonical Zettel document** (`base.json`). Builds the document JSON by hand — no `@zettel/model` runtime, no dependencies.

```sh
node src/index.ts <file.md> [--agent <id>] [--out <path>]

node src/index.ts docs/first-principles.md                 # -> stdout
node src/index.ts docs/first-principles.md --out .zettel/base.json
```

Default agent is **`import/md`** — attribution honesty: the record never claims a human typed the corpus (docs/sneakernet-collab.md §6c).

## What it maps

| Markdown | Zettel |
|---|---|
| `#`…`######` heading | `marker` run, `markerType:"heading"`, `attrs:{level}` |
| paragraph | `marker` `"paragraph"` + a text run |
| `> quote` | `marker` `"blockquote"` + text |
| `- / * / +`, `1.` lists (nested by indent) | a `"list"` container marker (`attrs:{ordered}`) with `"list-item"` markers `parent`-linked to it; nested lists parent under their enclosing list-item (respects the projection's containment rules) |
| ```` ``` ```` fenced code | `marker` `"code"`, `attrs:{lang}`, verbatim text (no inline parsing) |
| `**bold**` / `*italic*` / `***both***` | mark ops `type:"bold"`/`"italic"` (expanding), value omitted (resolves to `true`) |
| `[text](href)` | a `"link"` mark op (non-expanding), `value:href` |
| `` `code` `` | a `"code"` mark op |

Every id is minted `{agent, counter}` from **one sequential counter space**; mark-op ids share it (allocated after the position ids, in document order). Inline marks are anchored exactly as `@zettel/model`'s `addMark` would (`bold`/`italic`/`underline`/`strikethrough`/`code` expand, `link` does not), computed against the laid-out position ids.

## Canonical output (ADR 015)

Object keys sorted in UTF-16 order; `runs` positional; `markOps` sorted by id; numbers via ECMAScript `Number→String`; **no `undefined`/`NaN`** (rejected, never emitted). The output is a canonical fixpoint — `serialize(deserialize(out)) === out` holds for the **real** `@zettel/model` (see the cross-validation gate below).

**Store fragmentation:** ADR-015 v1 emits runs *as-stored*, and the model's sumTree splits text runs longer than `LEAF_TARGET` (64) positions. So the importer pre-splits text runs at 64-position boundaries to be byte-canonical. This couples a registry-independent writer to a store constant — the ADR-015 ambiguity flagged in the report; ADR-015 rule 6 (run coalescing, currently reserved) would remove the coupling.

## Scope & deviations

- **`code` as `markerType`**, not a `blockType` mark op: the projection derives a block's `blockType` from `attrs.blockType ?? markerType`, so `markerType:"code"` surfaces as blockType `"code"` with no extra op — consistent with how headings/list-items are represented. A code fence's language rides `attrs.lang`.
- A deliberately **narrow CommonMark subset** (docs' actual vocabulary): tight lists only; no tables, images, reference links, setext headings, or hard line breaks; inline HTML passes through as literal text.
- Blockquotes are flattened to a single `"blockquote"` block (paragraph-grained quoting is out of scope here).

## Test

```sh
npm test            # zero-dep suite (node --test) + the model cross-validation gate
npm run test:zero-dep   # just the standalone suite (Node ≥ 22.18, no deps)
npm run test:model      # just the cross-validation gate (tsx loader + workspace model)
```

- **Zero-dep suite:** golden-file (`rich.md` → `rich.json`, link + nested list + code fence), exact tiny-input structure with hand-verified anchors, shared-counter-space, canonical-fixpoint, determinism, markOp id ordering, the inline parser, and a smoke import of a copy of `docs/first-principles.md`.
- **Cross-validation gate** (`test/crossval/`): imports the **real** `@zettel/model` (by relative path, run under `tsx`) and asserts `serialize(deserialize(out)) === out` and that our standalone stringifier is byte-identical to the model's, for both fixtures. Needs the rebased workspace present; no node_modules symlink required.
