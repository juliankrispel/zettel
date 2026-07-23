# Sneakernet collaboration prototype — parallel-track report

*Second-track (additive) work for the sneakernet collaboration prototype, built on branch
`collab-proto` off `main`. The operator holds the core serialization slice on `main`; this track
touched no existing `packages/**` code, no existing tests, and no `docs/decisions/**` or
`docs/superpowers/**`.*

## Summary

All four deliverables are complete and green.

| # | Deliverable | Location | Tests | Status |
|---|---|---|---|---|
| 1 | File butler | `tools/butler/` | 12 (`node --test`) | ✅ |
| 2 | Margin-rail layout | `tools/collab-proto/` | 12 (`node --test`) | ✅ |
| 3 | Markdown importer | `tools/md-import/` | 16 (`node --test`) | ✅ |
| 4 | Comment island (stretch) | `packages/island-comment/` | 9 (`vitest`) | ✅ |

Deliverables 1–3 are **standalone** (outside the pnpm workspace), TypeScript, **zero dependencies** —
they run directly under Node ≥ 22.18 via native TypeScript type-stripping (`node --test`, `node src/…`).
Deliverable 4 is a workspace package; the full workspace suite runs **655 passing / 6 skipped, 0
failing**, and `tsc -b` is clean across the whole solution.

## What was built

### 1 · The file butler — `tools/butler/`

A ~200-line node server with no opinions. It serves a doc directory (`base.json` + `txns/**.json`)
and accepts append-only txn writes. Endpoints:

- `GET /doc` → `{ base, txns: [{name, content}, …] }`, txns ordered by name; `404` if `base.json`
  absent.
- `GET /txns?since=<name>` → txn files whose name sorts after `<name>` (omit `since` for all).
- `POST /txn?name=<agent>.<range>.json` → append-only write of the raw body; `201` success,
  **`409` on any overwrite**, `400` for a malformed / path-escaping name.
- `GET /events` → SSE, emitting `event: txn` / `data: <name>` on an `fs` watcher.

**The one design rule (in the README):** it never reads an edit. `GET` responses splice on-disk
file **bytes verbatim** into the envelope (the bytes are valid JSON, so the envelope stays valid
without ever parsing content); `POST` writes the request body verbatim. Swap `fs` for a socket and
the trust model is unchanged.

Tests (integration, against real tmp dirs): `/doc` bundling + ordering, missing base, append,
verbatim-bytes, reject-overwrite (409), filename validation + traversal rejection, `since`-filtering,
SSE emission on a new file, agent-namespaced (`advisor/…`) names.

### 2 · The margin-rail layout — `tools/collab-proto/src/layout.ts`

`layoutRail(cards, gap)` — a pure, DOM-free projection of comment-card anchors into
non-overlapping y-positions (spec §6):

- **Greedy pass:** `y[i] = max(anchorY[i], y[i-1] + height[i-1] + gap)`.
- **Active pin:** the (at most one) `active` card is fixed exactly at its `anchorY`; cards below
  relax downward, cards above relax upward (reverse greedy) — both directions yield.

The tests are the deliverable: overlap push-down, cascade, active pin with both-direction
relaxation, active-at-edges, reflow on height change, single card, empty input, two cards sharing an
anchorY, and input purity (no mutation).

### 3 · The markdown importer — `tools/md-import/`

CLI `md-import <file.md> [--agent <id>] [--out <path>]` → ADR-015 v1 canonical document JSON
(stdout or a file). Builds the JSON **by hand** — no `@zettel/model` runtime. A dependency-free
CommonMark-subset parser (`markdown.ts`) → a layout pass (`import.ts`) that mints every id
`{agent, counter}` from one sequential counter space (mark-op ids share it) and computes anchors
exactly as the model's `addMark` would. Canonicalized by a standalone `canonical-json.ts` kept
byte-compatible with the model's (sorted keys, `markOps` by id, no `undefined`/`NaN`).

Mapping: headings → `marker "heading"` (`attrs.level`); paragraphs → `"paragraph"`; blockquotes →
`"blockquote"`; lists → a `"list"` container (`attrs.ordered`) with `parent`-linked `"list-item"`
markers, nested lists parented under their enclosing item (respects the projection's containment
rules); code fences → `"code"` (`attrs.lang`), verbatim; `**bold**`/`*italic*`/`***both***` →
expanding `bold`/`italic` mark ops; `[t](href)` → non-expanding `link` op with `value`;
`` `code` `` → a `code` op.

Tests: exact tiny-input structure with **hand-verified anchors**, a golden file (`rich.md` →
`rich.json`: link + nested list + code fence), canonical-fixpoint (`canonicalJson(parse(out)) ===
out`), determinism, markOp id ordering, shared-counter-space, the inline parser (incl. intra-word
underscore safety), and a smoke import of a **copy** of `docs/first-principles.md` (112 runs, 39
mark ops, valid v1, canonical). Operational docs were not imported.

### 4 · Comment island (stretch) — `packages/island-comment/`

`@zettel/island-comment` — the third type through the frozen `defineIsland*` seam, mirroring
`packages/island-figure/`:

- **Model facet:** `applyChange` handling `{kind:"setResolved", id, value}` as an **LWW register** on
  `props.resolved`/`props.resolvedBy` — the highest op id wins, so concurrent resolves converge in
  any apply order (like table's fields). Unknown changes are identity (no throw). `fieldTouches:
  { setResolved: ["resolved","resolvedBy"] }`.
- **Projection facet:** `project` the single `body` slot, `liveSlots` → `[body]`, `corrections: () => []`.
- **View facet:** a minimal read-only `<div class="comment-thread">` fallback with **no `binding`** —
  no in-flow editing host, because the margin rail (deliverable 2) owns reply editing.
- Explicit `registerCommentIsland()`; constructor `commentThreadIsland(id, body)`; op builder
  `setResolved(...)`.

Tests (vitest): construction, LWW convergence (both apply orders → identical props), unknown-change
identity, the op builder, `fieldTouches`, projection facet, and a **zero-core gate** — a doc holding
a comment-thread projects through the *unmodified* core `project()` with its `body` slot rendered.

## How to run each tool

```sh
# 1 · butler (zero deps)
cd tools/butler && npm test
node src/index.ts <docDir> [port]           # PORT env overrides [port]

# 2 · layout (zero deps)
cd tools/collab-proto && npm test

# 3 · md-import (zero deps)
cd tools/md-import && npm test
node src/index.ts <file.md> --agent import/md [--out .zettel/base.json]

# 4 · island-comment (workspace)
pnpm --filter @zettel/island-comment test    # or: node_modules/.bin/vitest run packages/island-comment
tsc -b                                        # whole-solution typecheck, clean
```

All of `tools/**` is excluded from the root `vitest` (`include: packages/*/src/**/*.test.ts`) and the
root `tsc -b`, so the standalone tools never enter the operator's gates.

## Deviations from the specs (and why)

1. **`code` block as `markerType`, not a `blockType` mark op.** The projection derives a block's
   effective `blockType` from `attrs.blockType ?? markerType`, and `attrs.blockType` is a *mark*, not
   a marker field — so a marker-attribute "blockType" would be invisible to the projection. Emitting
   `markerType:"code"` surfaces as blockType `"code"` with zero extra ops, consistent with how the
   fixtures represent headings/list-items. The fence language rides `attrs.lang`. (The alternative —
   a `blockType` mark op over the marker, à la `turnInto` — is heavier and needs an extra anchor for
   no semantic gain here.)
2. **Importer mark-op ids are allocated after all position ids**, in document order (deterministic).
   The spec asked only for "the same counter space"; a single forward pass keeps output canonical and
   reproducible.
3. **`pnpm-workspace.yaml` was NOT edited** — its `packages/*` glob already includes
   `island-comment`. Only the root `tsconfig.json` needed the append (a `references` entry), so that
   was the single shared-file change (append-only, as permitted).
4. **Importer subset is deliberately narrow** (the docs' actual vocabulary): tight lists only; no
   tables, images, reference links, setext headings, or hard line breaks; inline HTML passes through
   as literal text; blockquotes flatten to one `"blockquote"` block.

## Environment notes / open questions

- **Lockfile not updated for `island-comment`.** Adding the package needs a `pnpm install` to enter
  `pnpm-lock.yaml`, but this environment's install hits a private CodeArtifact registry that returns
  `401` (expired auth) on any lockfile-updating resolution. All of the package's deps are
  `workspace:*` (already in the pnpm store), so I created its `node_modules/@zettel/*` symlinks
  manually (exactly what pnpm would) for local build/test — `tsc -b` and `vitest` both pass. **A
  normal `pnpm install` on a machine with registry access will regenerate the lockfile and symlinks;
  nothing in the source needs to change.** `pnpm-lock.yaml` itself was left untouched (not in the
  append-only allowlist).
- **No rebase was needed yet.** `origin/main` had not moved from the branch point (`2cb503d`) during
  this work; the operator's serialization slice was still on their branch. When it lands on `main`,
  rebase `collab-proto` onto it.
- **Follow-up unlocked by the serialization slice:** once `@zettel/model`'s `serialize`/`deserialize`
  is on `main`, add a round-trip test to `md-import` asserting `serialize(deserialize(out)) === out`
  against the real model — the strongest possible check that the importer's hand-built JSON is a true
  ADR-015 canonical document. (Anchors and canonical-fixpoint are already verified independently; the
  bytes match what `serialize` would produce by construction.)
- **Butler SSE + namespaced subdirs on Linux.** `fs.watch({recursive:true})` is reliable on macOS
  (where this was tested); on Linux, recursive watching of newly-created agent subdirectories
  (`txns/advisor/…`) is less consistent across kernels. For the prototype's two-agent macOS use this
  is fine; a production relay would watch per-subdir or poll.
- **Layout: leader lines vs proximity.** The layout function is decoupled from the paint/coupling
  decision (spec §6 leaves it to the demo); it emits positions only.
```
