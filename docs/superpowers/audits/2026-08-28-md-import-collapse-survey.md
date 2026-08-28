# Row 77 survey — collapsing tools/md-import (measured 2026-08-28, execution parked at session close)

The consumer/byte-contract discovery row 77 is conditional on, done and verdicted. Row 77 was
claimed (`cc/collapse-md-import`) and this survey completed, but execution had not started when
the session closed — the next session starts HERE, not with a fresh recon.

## Verdict on the row's condition: HOLDS

No external consumer, no intentionally distinct byte contract outside the tool's own suite.

## Consumers (exhaustive, two)

- `tools/butler/test/branch-routing.test.ts:32` — dynamic `importMarkdown("Hello world paragraph here.\n", "import/md")` after a runtime tsx register. Byte-identical frozen twin exists: `packages/collaboration/src/fixtures/hello-paragraph.base.json`.
- `tools/newsprint/web/reply-doc.test.ts:6` — `importMarkdown("Hello world.\n", "import/md")`. Twin: `hello-world.base.json`.

Swap both to fixture reads (butler by relative path — its `dependencies === undefined` gate forbids bare specifiers) and the importer has zero callers. All 7 vendored collaboration fixtures + md-import's own `rich.json` golden verified **byte-identical** against a fresh `importMarkdown` run on 2026-08-28.

## The two doors (row's claim confirmed)

- `tools/md-import/src/canonical-json.ts` is a line-for-line twin of `packages/model/src/canonical-json.ts` (identical error strings).
- `src/import.ts:43` duplicates the model's **private** `LEAF_TARGET = 64` (`packages/model/src/sumtree.ts:40`, unexported) — the only second executable copy in the repo.

## The trap the plan must respect

The importer's greedy 64-slice fragmentation is NOT the store's balanced split (measured on 200
chars: importer `[64,64,64,8]` vs client/sumTree `[49,51,51,49]`), and `birth + append` diverges
from `importMarkdown` on four independent axes (extra birth marker, `"deleted":false` presence,
base-vs-txns shape, fragmentation). **"Just use the client" changes bytes.** The corpus survives
as frozen data, never regenerated through a different door.

## What dies vs what moves

- Corpus + gates to preserve: `test/fixtures/{first-principles.md, rich.md, rich.json}` (the
  first-principles fixture is a frozen COPY — the live docs/first-principles.md has diverged;
  preserve the fixture, never re-point), 12 zero-dep tests (`test/import.test.ts`) + 4 cross-
  validation tests (`test/crossval/cross-validate.test.ts`: serialize∘deserialize fixpoint +
  two-stringifiers-agree, against the real model). They must land where a runner actually
  reaches them — `scripts/test-files-are-reachable.test.ts` has no allowlist.
- Everything else dies: the CLI shell (`src/index.ts`, `bin`, `start` — zero invokers), the
  Builder, the duplicate canonical-json, the duplicate LEAF_TARGET. Nothing in the maintained
  path needs the importer's extra grammar (h4–h6, unbounded nesting, the superseded
  `list{ordered:true}` attribute layout — all deliberately out of M2.5 scope).
- Note: since the tests' subject (the importer) dies, the 12+4 tests need per-test disposition
  in the plan — which characterize the frozen corpus (port onto fixture reads) vs which
  characterize the dead importer (die with it). The cross-validation pair's serialize-fixpoint
  halves port naturally (they assert about the FIXTURE bytes and the model); the
  two-stringifiers-agree halves die with the second stringifier.

## Frozen findings (moot on deletion, recorded anyway)

- `importMarkdown` silently DROPS image blocks (no `image` case, no `default` in `emitBlock`)
  and silently drops GFM `checked` — two silent-data-loss bugs no fixture exercises.
- `pnpm-lock.yaml:253` holds the workspace entry — Julian's owed interactive `pnpm install`
  (also owed from row 76's `@zettel/collaboration` relink) refreshes it.
