# CLI Agent Ergonomics Implementation Plan

> **For implementers:** execute in order. Each task is red-first: add the named gate, run it and
> observe the intended failure, implement the smallest coherent change, then run the focused gate
> green. If this plan, the design spec, or the user brief disagree, stop before code and report the
> contradiction.

**Goal:** Let agents find and read record content by stable name, consume handles as JSON, and
remove one named block through an attributed tombstone transaction.

**Architecture:** Extract the CLI's existing projection/block/thread reading machinery from
`index.ts` into one pure `reading.ts` kernel. `read`, `find`, scoped reads, `--since`, and `remove`
compose that kernel. `remove` uses `Client.deleteRange`; no transaction is forged. The later
Reading API replaces this CLI kernel only after it lands on `main`.

**Tech stack:** TypeScript ESM, Node 22 native APIs, `node:test`, existing `@zettel/model`,
`@zettel/projection`, `@zettel/marginalia`, and `tools/collab-proto` Client/loader.

**Spec:** [`docs/superpowers/specs/2026-08-04-cli-agent-ergonomics-design.md`](../specs/2026-08-04-cli-agent-ergonomics-design.md)

**Branch:** `agent/cli-agent-ergonomics`, based only on local `main` at `8fd4985`.

## Global constraints

- Never write a live `.zettel` record. Every manual/automated scene uses `mkdtemp` plus `zettel
  init`, or an in-memory fixture.
- Do not import, cherry-pick, or copy code from unmerged worktrees, including the Reading API
  branch. Current `main` is the only implementation substrate.
- One reading kernel: block spans, body rows, thread lookup, and renderers are defined once and
  shared. A convenience wrapper may select/filter those readings; it may not re-walk the Doc.
- No new text or JSON output exposes line numbers, offsets, ranges, or positional coordinates.
- Every write goes through `requireAgent` and `writeTxn`; every remove is one `Client` commit.
- Dead handles refuse. Wrong-namespace handles say what they actually name.
- Help examples are executable product gates. No copyable command is added without running it.
- Discoveries are reported as follow-ups, not silently absorbed into this slice.
- Never push. Do not touch `tools/homepage/` or tracked/untracked roadmap records.

## Baseline

Measured before the first code change:

```text
pnpm --dir tools/zettel-cli test
277 tests, 277 pass, 0 fail
```

## Task 1 — Extract the one reading kernel

**Files**

- Create: `tools/zettel-cli/src/reading.ts`
- Create: `tools/zettel-cli/test/reading.test.ts`
- Modify: `tools/zettel-cli/src/index.ts`

**Interfaces**

```ts
export interface BlockReading {
  readonly handle: string;
  readonly blockType: string;
  readonly text: string;
  readonly rendered: string;
  readonly author: string;
  readonly markerOffset: number; // internal only; never serialized
  readonly from: number;         // internal only; never serialized
  readonly to: number;           // internal only; never serialized
}

export const bodyReadings: (doc: Doc) => readonly BlockReading[];
export const blockReading: (doc: Doc, handle: string) => BlockReading | null;
export const renderBody: (rows: readonly BlockReading[], opts?: { handles?: boolean; authors?: boolean }) => string;
export const resolveThread: (doc: Doc, handle: string) => { thread: Thread; source: "thread" | "reply" } | null;
export const renderThread: (thread: Thread, opts?: { showDeleted?: boolean }) => string;
export const renderThreads: (threads: readonly Thread[], opts?: { showDeleted?: boolean }) => string;
```

- [ ] Add red gates proving one multiline code block is one `BlockReading`, its following
      paragraph retains its own handle, and full ordinary reading stays byte-identical.
- [ ] Run `node --import tsx --test tools/zettel-cli/test/reading.test.ts`; observe missing-module
      failure.
- [ ] Move—not copy—`PREFIX`, inline rendering, block spans, annotated rendering, thread lookup,
      and comment rendering into `reading.ts`. Keep `isBodyBlock`/`readThreads` imported from
      marginalia.
- [ ] Wire `cmdRead`, `comment`, `revise`, and existing namespace diagnostics to the exported
      kernel.
- [ ] Run the focused gate and existing `read-handles`, `reader-cli-agreement`, `cli`, `revise`
      tests green.
- [ ] Mutation check: deliberately consume one handle per physical code line; the multiline gate
      must fail on the following paragraph's handle. Restore.

## Task 2 — Add `find` text and JSONL

**Files**

- Create: `tools/zettel-cli/src/find.ts`
- Create: `tools/zettel-cli/test/find.test.ts`
- Modify: `tools/zettel-cli/src/index.ts`
- Modify: `tools/zettel-cli/src/help.ts`

**Interfaces**

```ts
export type FindResult =
  | { readonly handle: string; readonly kind: "block"; readonly snippet: string; readonly blockType: string }
  | { readonly handle: string; readonly kind: "thread"; readonly snippet: string };

export const findReadings: (doc: Doc, query: string) => readonly FindResult[];
export const renderFindText: (rows: readonly FindResult[]) => string;
export const renderFindJson: (rows: readonly FindResult[]) => string;
```

- [ ] Add G-1/G-2 red gates: mixed-case body match, comment match, one row per matching thread,
      retracted content absent, whitespace-only query refusal, JSON key denylist, no line prefix.
- [ ] Run the focused file and see dispatch/help fail because `find` does not exist.
- [ ] Implement search strictly over `bodyReadings(doc)` and `readThreads(doc)`—no doc walk in
      `find.ts`. Fold whitespace and centre/cap snippets without emitting the match coordinate.
- [ ] Add `find` dispatch and help in conversational register. Query is one positional; `--json`
      is the existing boolean option.
- [ ] Run focused gates green.
- [ ] Mutation check: add `offset: 0` to JSON; the coordinate denylist gate must fail. Restore.

## Task 3 — Add block/thread scopes and handle JSON

**Files**

- Create: `tools/zettel-cli/test/scoped-read.test.ts`
- Modify: `tools/zettel-cli/src/args.ts`
- Modify: `tools/zettel-cli/src/index.ts`
- Modify: `tools/zettel-cli/src/reading.ts`
- Modify: `tools/zettel-cli/src/help.ts`

- [ ] Add G-4/G-5/G-6 red gates for `--block`, block-count context around multiline code,
      `--thread` through thread/reply labeled/bare handles, wrong namespace, dead thread,
      `--handles --json`, and incompatible JSON mixtures.
- [ ] Run focused gates and observe unknown-option failures for `--block`, `--thread`, and
      `--context`.
- [ ] Add `block`, `thread`, `context` as value options. Parse context once as a non-negative
      integer; refuse `--context` without block and mutually exclusive scopes.
- [ ] Render block scopes by slicing `bodyReadings`, with handles always enabled. Resolve thread
      scopes through the one resolver and render one existing thread reading.
- [ ] Emit handle JSONL from `BlockReading` with only `handle`, `kind`, `blockType`, `text`, and
      `author`. Refuse `read --json` without handles and mixed-format combinations.
- [ ] Run focused plus option-boundary gates green.
- [ ] Mutation check: make context count physical lines; G-4 must include the wrong neighbour and
      fail. Restore.

## Task 4 — Add causal `read --since`

**Files**

- Create: `tools/zettel-cli/src/since.ts`
- Create: `tools/zettel-cli/test/read-since.test.ts`
- Modify: `tools/zettel-cli/src/args.ts`
- Modify: `tools/zettel-cli/src/index.ts`
- Modify: `tools/zettel-cli/src/help.ts`

**Interfaces**

```ts
export interface SinceReading {
  readonly since: number;
  readonly through: number;
  readonly changedBlocks: readonly BlockReading[];
  readonly removedBlocks: readonly BlockReading[];
  readonly changedThreads: readonly Thread[];
  readonly removedThreads: readonly Thread[];
}

export const readSince: (baseJson: string, txns: readonly TxnFile[], since: number) => SinceReading;
export const renderSince: (reading: SinceReading) => string;
```

- [ ] Add G-7 red gate using real CLI writes: capture a boundary sequence, revise one block,
      remove another (temporarily use Client directly until Task 5), reply, and assert the exact
      diff plus unchanged exclusion.
- [ ] Add invalid/negative/refused-combination gates. Prove a transaction at the boundary is not
      included.
- [ ] Run focused gates; observe unknown `--since`.
- [ ] Parse valid txn envelopes, compute `through`, load the `seq <= N` snapshot and full snapshot
      with the existing loader, then compare `bodyReadings` and `readThreads` by stable handle and
      rendered value. Quarantined files retain loader warnings.
- [ ] Add `since` value option, dispatch, and honest causal-cutoff help wording. Do not call it a
      butler event cursor.
- [ ] Run focused gates green.
- [ ] Mutation check: change old-snapshot filter to `< N`; the boundary assertion must fail.
      Restore.

## Task 5 — Add attributed `remove`

**Files**

- Create: `tools/zettel-cli/test/remove.test.ts`
- Modify: `tools/zettel-cli/src/index.ts`
- Modify: `tools/zettel-cli/src/help.ts`

- [ ] Add G-8/G-9 red gates: exact payload bytes, one txn, dead marker/text, surrounding handles,
      empty block, missing identity, wrong namespace, malformed/dead handle, and no writes on every
      refusal.
- [ ] Run focused gates; observe usage failure because `remove` is absent.
- [ ] Resolve one live body `BlockReading`, save `materialize(doc).slice(from,to)`, call
      `Client.deleteRange(markerOffset, to-markerOffset)`, and publish through `writeTxn`.
- [ ] Print the status/header, then write the payload exactly once through
      `process.stdout.write`. Put nothing after it.
- [ ] Wire through `requireAgent` and existing namespace diagnosis. Register `remove` in help.
- [ ] Run focused gates green.
- [ ] Mutation check: replace payload write with `console.log`; exact EOF bytes must fail. Restore.

## Task 6 — Execute every new help example and the full round trip

**Files**

- Modify: `tools/zettel-cli/src/help.ts`
- Modify: `tools/zettel-cli/test/help-examples.test.ts`
- Create: `tools/zettel-cli/test/agent-ergonomics-roundtrip.test.ts`

- [ ] Extend `VerbHelp` with optional `additionalExamples` and make the existing example runner
      execute primary plus additional examples through the same placeholder substitution seam.
- [ ] Add examples for find text/JSON, block context, scoped thread, since, handles JSON, and
      remove. Give remove a separately-discovered disposable block handle.
- [ ] Add G-3's literal real-record chain:

```text
zettel find <record> <query>
zettel read <record> --block <first-field>
zettel comment <record> <first-field> <text>
zettel find <record> <comment-query>
zettel read <record> --thread <first-field>
zettel reply <record> <first-field> <text>
```

      Parse only the first tab field; never derive a handle from the Doc inside this gate.
- [ ] Add the stale-chain matrix after block remove and thread retract. Assert zero new txn files
      across all refusals.
- [ ] Run help and round-trip gates green.
- [ ] Mutation check: make one help example a described-but-invalid spelling; the example gate
      must fail. Restore.

## Task 7 — Verification and handoff

- [ ] Run focused new gates:

```bash
node --import tsx --test \
  tools/zettel-cli/test/reading.test.ts \
  tools/zettel-cli/test/find.test.ts \
  tools/zettel-cli/test/scoped-read.test.ts \
  tools/zettel-cli/test/read-since.test.ts \
  tools/zettel-cli/test/remove.test.ts \
  tools/zettel-cli/test/agent-ergonomics-roundtrip.test.ts
```

- [ ] Run existing regression gates:

```bash
node --import tsx --test \
  tools/zettel-cli/test/read-handles.test.ts \
  tools/zettel-cli/test/reader-cli-agreement.test.ts \
  tools/zettel-cli/test/option-boundary.test.ts \
  tools/zettel-cli/test/help.test.ts \
  tools/zettel-cli/test/help-examples.test.ts \
  tools/zettel-cli/test/cli.test.ts \
  tools/zettel-cli/test/revise.test.ts
```

- [ ] Run `pnpm --dir tools/zettel-cli typecheck`.
- [ ] Run `pnpm --dir tools/zettel-cli test`; record total and delta from 277.
- [ ] Run `pnpm --dir tools/zettel-cli build`; execute representative find/read/remove commands
      through the built bundle against a scratch record.
- [ ] Run `git diff --check` and confirm `git diff --stat -- tools/homepage` is empty.
- [ ] Review every new help output for conversational register and every JSON schema for forbidden
      positional fields.
- [ ] Report branch, commits, verification, named follow-ups, and any deviations. Do not merge or
      push.

## Spec coverage ledger

| Spec | Plan task |
|---|---|
| One reading kernel / one-summarizer rule | 1 |
| Find text + JSON, body + comments | 2 |
| Scoped block/thread reads | 3 |
| `read --handles --json` | 3 |
| Causal `read --since` | 4 |
| Attributed tombstone remove + exact echo | 5 |
| Executed help examples / literal round trip | 6 |
| Stale handle refusal matrix | 5–6 |
| Full suite/typecheck/bundle/no live-record writes | 7 |
