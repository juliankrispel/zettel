# The time machine (scrubber) — implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the record's memory watchable — a timeline strip that renders the document as of any
transaction, read-only by construction.

**Architecture:** The Store already replays a canonically-ordered log and already keeps prefix
checkpoints (one `Doc` per 64 entries). This slice adds a bounded, *pure* prefix read
(`store.docAt`), a DOM-free tick model, and an inert render path that never constructs a
`contenteditable` node. No new replay engine, no `applyExternal`, no model change.

**Tech Stack:** TypeScript (ESM, `.js` import specifiers), vitest, Playwright, preact (newsprint
chrome only).

**Spec:** [`docs/superpowers/specs/2026-08-11-time-machine-scrubber-design.md`](../specs/2026-08-11-time-machine-scrubber-design.md)

## Global Constraints

- **Zero core edits beyond the Store's new read members.** No new ops, no model change, no
  interaction with the LWW freeze or ADR 019.
- **Never call `applyExternal` from `tools/newsprint/web`.** ADR 023's central prohibition, gated by
  `tools/newsprint/web/store-is-the-materializer.test.ts`.
- **`docAt` writes nothing.** Not `docMemo`, not `memoCount`, not `hints`, not `checkpoints`, not
  `applyCount`. A scrub that mutates live derivation state regresses the editor's boundary reads.
- **Scrub mode never writes `contenteditable`.** `packages/view-dom/src/render.ts:335` is the only
  function that writes it and is therefore uncallable from the scrub path.
- **Scrub position is UI state, never record content.** No transaction is minted by any amount of
  scrubbing.
- **Timestamps are claimed, never verified.** `meta.time` may label; it may never sort.
- **Tests run under root `pnpm vitest run`.** The include glob is
  `["packages/*/src/**/*.test.ts", "tools/newsprint/web/**/*.test.ts", "scripts/**/*.test.ts"]`.
  `tools/collab-proto/test/` and `tools/zettel-cli/test/` run under their own package scripts and
  are **not** in the default suite — never place a gate there expecting it to run.
- **A package may not import from `tools/`.** (`packages/marginalia/src/agent-color.ts:6-8`.)
- **`pnpm` scripts in a worktree need `--config.verifyDepsBeforeRun=false`**, otherwise pnpm
  attempts an install, which is forbidden from a worktree.
- **Records are append-only.** Reading `docs/margin.zettel` in a test is sound; writing to it is not.

---

## File Structure

| file | responsibility |
|---|---|
| `packages/editor-core/src/store.ts` (modify) | `docAt`, `logKeys`, `logTxnAt`, `debugScrubApplyCount` |
| `tools/collab-proto/src/client-core.ts` (modify) | three passthroughs, because `Client.store` is `private` |
| `packages/editor-core/src/store.docat.test.ts` (create) | `docAt` behaviour, purity, and the stride bound |
| `scripts/docat-equivalence.test.ts` (create) | Gate 1 — `docAt` ≡ `loadDoc` over the live record, sampled |
| `packages/marginalia/src/scrub.ts` (create) | DOM-free tick + scrub-position model |
| `packages/marginalia/src/scrub.test.ts` (create) | the model's behaviour |
| `packages/marginalia/src/footprint.ts` (create) | which blocks a transaction touched — by lookup, not diff |
| `packages/marginalia/src/footprint.test.ts` (create) | one-block / two-block / union / threshold |
| `tools/newsprint/web/scrub-render.ts` (create) | the inert render path (`project` → `renderChild`) |
| `tools/newsprint/web/scrub-render.test.ts` (create) | unconstructibility — no `contenteditable`, no dispatch |
| `tools/newsprint/web/scrub-mode.ts` (create) | entry/exit: boundary, flush, presence pause, teardown |
| `tools/newsprint/web/scrub-mode.test.ts` (create) | the three entry boundaries and the exit |
| `tools/newsprint/web/scrub-strip.ts` (create) | the strip, hover slip, keyboard |
| `tools/newsprint/web/scrub-strip.test.ts` (create) | strip rendering and interaction |
| `tools/newsprint/web/newsprint.css` (modify) | strip styling, cross-fade, dimmed rail, reduced motion |
| `tools/newsprint/e2e/scrubber.e2e.ts` (create) | Gate 5 — real Chromium geometry |

---

## Task 1: `store.docAt(count)` — the bounded prefix read

**Files:**
- Modify: `packages/editor-core/src/store.ts` (add to the `Store` interface near `getDoc` at `:100`;
  implement beside `getDoc` at `:309`; add to the returned object at `:481`)
- Test: `packages/editor-core/src/store.docat.test.ts` (create)

**Interfaces:**
- Consumes: the existing `log: LogEntry[]` (`:236`), `checkpoints` (`:280`), `base`, `apply`.
- Produces: `docAt(count: number): Doc` and `debugScrubApplyCount(): number` on `Store`.

**Read first:** `packages/editor-core/src/store.ts:255-330` (the memo, the checkpoint ladder, and
`getDoc`'s derive loop) and `packages/editor-core/src/store.suffix-replay.test.ts` for this file's
test idiom.

- [ ] **Step 1: Write the failing test**

Create `packages/editor-core/src/store.docat.test.ts`:

**Use this file's existing idiom** — copied from `packages/editor-core/src/store.test.ts:1-23`, which
is the sibling suite. `emptyDoc`/`splice` do NOT exist in `@zettel/model`; the constructors are
`doc`, `marker`, `text`, `pid`, `tx`, `spliceAt`.

```ts
import { test, expect } from "vitest";
import {
  doc, marker, text, pid, tx, spliceAt, materialize,
  type Doc,
} from "@zettel/model";
import { createStore, type ExternalEntry, type OrderKey } from "./store.js";

const seed = (): Doc => doc(marker(pid("seed", 0), "paragraph"), text(pid("seed", 1), "A"));

// One peer insert of a single character at offset 0, built against `base` -- the same shape
// store.test.ts's own `ext` helper uses. Each entry adds exactly one character, so the document
// after k entries is 1 + k characters long, whatever order the concurrent inserts interleave in.
const ext = (base: Doc, agent: string, key: OrderKey): ExternalEntry => ({
  txn: tx({ origin: "insert", agent }, spliceAt(base, 0, 0, [text(pid(agent, key.counter), "x")])),
  order: key,
  consumed: key.counter,
});

const storeOf = (n: number) => {
  const base = seed();
  const store = createStore(base, { agent: "local" });
  store.applyExternal(Array.from({ length: n }, (_, i) => ext(base, "peer", { seq: i + 1, agent: "peer", counter: i + 1 })));
  return store;
};

const len = (d: Doc): number => materialize(d).length;

test("docAt(0) is the base document", () => {
  expect(len(storeOf(5).docAt(0))).toBe(1);        // just the seed's "A"
});

test("docAt(log length) equals the live doc", () => {
  const store = storeOf(5);
  expect(materialize(store.docAt(5))).toBe(materialize(store.getDoc()));
});

test("docAt(k) is the doc after exactly k entries", () => {
  expect(len(storeOf(5).docAt(3))).toBe(4);        // seed + 3
});

test("docAt clamps out-of-range counts instead of throwing", () => {
  const store = storeOf(5);
  expect(materialize(store.docAt(-1))).toBe(materialize(store.docAt(0)));
  expect(materialize(store.docAt(99))).toBe(materialize(store.docAt(5)));
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm --config.verifyDepsBeforeRun=false exec vitest run packages/editor-core/src/store.docat.test.ts`
Expected: FAIL — `store.docAt is not a function`.

- [ ] **Step 3: Implement `docAt`**

Add to the `Store` interface immediately after `getDoc(): Doc;` (`store.ts:100`):

```ts
  // THE TIME MACHINE'S DOOR: the doc after the first `count` entries of the canonical log.
  //
  // BOUNDED, not a whole-record read: it resumes from the newest checkpoint at or before `count`,
  // so it costs at most `count mod CHECKPOINT_STRIDE` applies GIVEN a populated ladder -- which
  // holds on any surface whose editor has derived (`getDoc`'s own loop is what pushes
  // checkpoints). On a Store that has NEVER derived, the ladder is empty and this is O(count)
  // applies from base. That cost class is stated rather than hidden; see the scrubber spec § 3.3.
  //
  // PURE. It writes NOTHING -- not `docMemo`, not `memoCount`, not `hints`, not `checkpoints`.
  // The live editor reads `getDoc()` at every flush-safe boundary and the hint chain is rooted in
  // docs a reader actually read; rewinding either for a reading of the past would regress the
  // live path to pay for a UI. Deriving into a local is what makes that structural.
  docAt(count: number): Doc;
```

Implement immediately after `getDoc`'s closing brace (`store.ts:325`):

```ts
  // Scrub applies are counted SEPARATELY from `applyCount`. `applyCount` is the ADR 022 keypress
  // budget instrument that `packages/fuzz/src/store-scaling.test.ts` bounds; folding scrub traffic
  // into it would make that gate report a budget nobody spent on a keypress -- quietly wrong in
  // the permissive direction, in the counter whose whole job is to be believed.
  let scrubApplyCount = 0;

  const docAt = (count: number): Doc => {
    const n = Math.max(0, Math.min(count, log.length));
    let doc = base;
    let i = 0;
    // Newest checkpoint at or before `n` -- the same resume rule `invalidateFrom` uses (:345).
    for (let c = checkpoints.length - 1; c >= 0; c--) {
      const cp = checkpoints[c]!;
      if (cp.count <= n) { doc = cp.doc; i = cp.count; break; }
    }
    // Skips are deliberately NOT forwarded. Every transaction here already derived once on the
    // live path and reported its skips there; re-reporting them on every scrub frame is the
    // "a thousand identical lines is a way of being silent" failure `loadDoc`'s own `warnSkips`
    // exists to avoid. The information is not lost -- it is not duplicated.
    for (; i < n; i++) { scrubApplyCount++; doc = apply(doc, log[i]!.txn); }
    return doc;
  };
```

Add both to the returned object (`store.ts:481`), keeping the existing members in place:

```ts
  return { agent, getDoc, docAt, commit, undo, redo, applyExternal, onCommit, subscribe, takeHints, debugApplyCount: () => applyCount, debugScrubApplyCount: () => scrubApplyCount };
```

And declare the debug member on the interface beside `debugApplyCount`:

```ts
  debugScrubApplyCount(): number;
```

- [ ] **Step 4: Run to verify it passes**

Run: `pnpm --config.verifyDepsBeforeRun=false exec vitest run packages/editor-core/src/store.docat.test.ts`
Expected: PASS, 4 tests.

- [ ] **Step 5: Write the purity and bound tests**

Append to `packages/editor-core/src/store.docat.test.ts`:

```ts
test("docAt does not disturb the live memo: getDoc costs nothing extra afterwards", () => {
  const store = storeOf(5);
  store.getDoc();                       // derive, so the memo is warm
  const before = store.debugApplyCount();
  store.docAt(2);
  store.getDoc();                       // must still be memoized
  expect(store.debugApplyCount()).toBe(before);
});

test("docAt does not spend the keypress apply budget", () => {
  const store = storeOf(5);
  store.getDoc();
  const before = store.debugApplyCount();
  store.docAt(0); store.docAt(3); store.docAt(5);
  expect(store.debugApplyCount()).toBe(before);
  expect(store.debugScrubApplyCount()).toBeGreaterThan(0);
});

test("docAt resumes from a checkpoint rather than from base", () => {
  // 200 entries => checkpoints at 64, 128, 192 (CHECKPOINT_STRIDE = 64).
  const store = storeOf(200);
  store.getDoc();                       // populate the ladder
  const before = store.debugScrubApplyCount();
  store.docAt(200);
  // From the checkpoint at 192, not from base: 8 applies, not 200.
  expect(store.debugScrubApplyCount() - before).toBe(8);
});

test("a scrub reports no skips, because the live derivation already did", () => {
  const seen: unknown[] = [];
  const base = seed();
  const store = createStore(base, { agent: "local", onSkip: (s) => seen.push(s) });
  store.applyExternal(Array.from({ length: 3 }, (_, i) => ext(base, "peer", { seq: i + 1, agent: "peer", counter: i + 1 })));
  store.getDoc();
  const after = seen.length;
  store.docAt(1); store.docAt(2);
  expect(seen.length).toBe(after);
});
```

- [ ] **Step 6: Run to verify they pass**

Run: `pnpm --config.verifyDepsBeforeRun=false exec vitest run packages/editor-core/src/store.docat.test.ts`
Expected: PASS, 8 tests.

- [ ] **Step 7: Prove the bound test can fail (mutation)**

Temporarily replace the checkpoint-resume loop body with `doc = base; i = 0;` (i.e. always start from
base). Re-run. Expected: the "resumes from a checkpoint" test goes RED with `200` instead of `8`.
Restore the loop and confirm green again. This proves the gate observes the failure mode it guards,
rather than passing because the number happened to match.

- [ ] **Step 8: Run the full editor-core suite and typecheck**

Run: `pnpm --config.verifyDepsBeforeRun=false exec vitest run packages/editor-core`
Expected: PASS, no regressions.
Run: `pnpm --config.verifyDepsBeforeRun=false exec tsc -b`
Expected: clean.

- [ ] **Step 9: Commit**

```bash
git add packages/editor-core/src/store.ts packages/editor-core/src/store.docat.test.ts
git commit -m "feat(editor-core): docAt -- a bounded, pure prefix read of the canonical log"
```

---

## Task 2: Gate 1 — `docAt` ≡ `loadDoc` over the live record

The spec names this the gate to write first: if the two engines ever disagree, the whole feature is
a lie.

**Files:**
- Create: `scripts/docat-equivalence.test.ts`

**Why `scripts/`:** it is in the root vitest include glob, it may import from both `packages/` and
`tools/` (a *package* may not import `tools/`), and it already hosts repo-level cross-layer gates
(`scripts/publish-fences.test.ts`, `scripts/test-files-are-reachable.test.ts`).
`tools/collab-proto/test/` would NOT run under `pnpm test`.

**Interfaces:**
- Consumes: `docAt` (Task 1), `loadDoc` + `docDigest` (`tools/collab-proto/src/doc-dir.ts`).
- Produces: nothing consumed by later tasks.

- [ ] **Step 1: Write the gate**

```ts
// GATE 1 -- the two replay engines must agree, or the time machine is a lie.
//
// The Store replays a canonically-ordered log with checkpoints; `loadDoc` replays a txn file set
// from base. They are independent implementations of one claim ("any prefix is a complete
// document"), so equivalence is the only thing that makes `docAt` trustworthy as a reading.
//
// SAMPLED, DELIBERATELY, AND THIS BANNER SAYS SO. `docs/margin.zettel` grows; asserting every k
// is a cost that scales with the record forever. The sample is chosen where the bug lives:
// every checkpoint edge (k = 64m, and +/-1 around each), both endpoints, and a deterministically
// seeded handful of interior k. Stride edges are where a resume-from-checkpoint bug hides.
//
// Reading a live record in a test is sound: the covenant bars WRITES. A real aged record is the
// aged-fixture doctrine at its best -- it has shapes no hand-built fixture would think of.
import { test, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createStore, type ExternalEntry } from "@zettel/editor-core";
import { deserialize } from "@zettel/model";
import { loadDoc, docDigest, type TxnFile } from "../tools/collab-proto/src/doc-dir.ts";
import { txnFromJson, txnOf } from "../tools/collab-proto/src/txn-io.ts";

const RECORD = join(import.meta.dirname, "..", "docs", "margin.zettel");
const STRIDE = 64;

const txnFiles = (): TxnFile[] => {
  const out: TxnFile[] = [];
  const walk = (dir: string, prefix: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) walk(join(dir, e.name), `${prefix}${e.name}/`);
      else if (e.name.endsWith(".json")) out.push({ name: `${prefix}${e.name}`, json: readFileSync(join(dir, e.name), "utf8") });
    }
  };
  walk(join(RECORD, "txns"), "");
  return out;
};

// The Store's canonical order, built from the same envelope fields `loadDoc` sorts on.
const entriesOf = (files: readonly TxnFile[]): ExternalEntry[] =>
  files.map((f) => {
    const env = txnFromJson(f.json);
    return {
      txn: txnOf(env),
      order: { seq: env.seq, agent: env.agent, counter: Number(env.range.split("-")[0]) },
      consumed: Number(env.range.split("-").at(-1)),
    };
  });

// `loadDoc` sorts internally, so feeding it a prefix requires the SAME canonical order the Store
// uses -- otherwise this compares two different transaction sets and calls the difference a bug.
const canonicalOrder = (files: readonly TxnFile[]): TxnFile[] => {
  const keyed = files.map((f) => ({ f, env: txnFromJson(f.json) }));
  keyed.sort((a, b) =>
    a.env.seq !== b.env.seq ? a.env.seq - b.env.seq
      : a.env.agent < b.env.agent ? -1 : a.env.agent > b.env.agent ? 1
        : Number(a.env.range.split("-")[0]) - Number(b.env.range.split("-")[0]));
  return keyed.map((k) => k.f);
};

const sampleKs = (n: number): number[] => {
  const ks = new Set<number>([0, n]);
  for (let m = STRIDE; m <= n; m += STRIDE) { ks.add(m - 1); ks.add(m); ks.add(m + 1); }
  // Deterministic interior sample -- a fixed multiplier, never Math.random, so a failure reproduces.
  for (let i = 1; i <= 8; i++) ks.add((i * 2654435761) % (n + 1));
  return [...ks].filter((k) => k >= 0 && k <= n).sort((a, b) => a - b);
};

test("docAt(k) is byte-identical to a fresh loadDoc truncated at k, at sampled k", () => {
  const files = canonicalOrder(txnFiles());
  const baseJson = readFileSync(join(RECORD, "base.json"), "utf8");
  const store = createStore(deserialize(baseJson), { agent: "gate" });
  store.applyExternal(entriesOf(files));
  store.getDoc(); // populate the checkpoint ladder, as any live surface would

  const ks = sampleKs(files.length);
  expect(ks.length).toBeGreaterThan(2); // the sample must not be vacuous
  for (const k of ks) {
    const viaStore = docDigest(store.docAt(k));
    const viaLoad = docDigest(loadDoc(baseJson, files.slice(0, k), () => {}, () => {}));
    expect(viaStore, `prefix k=${k} of ${files.length}`).toBe(viaLoad);
  }
});
```

- [ ] **Step 2: Run it**

Run: `pnpm --config.verifyDepsBeforeRun=false exec vitest run scripts/docat-equivalence.test.ts`
Expected: PASS. If it FAILS, stop — `docAt` is wrong, and no UI work should proceed until it is green.

- [ ] **Step 3: Prove the gate can fail**

Temporarily change `store.docAt(k)` to `store.docAt(k + 1)` in the assertion. Re-run.
Expected: RED at the first sampled `k`, naming the prefix in the failure message. Restore.

- [ ] **Step 4: Prove the sample is non-vacuous**

Print `ks.length` and the record's `files.length` once (`console.log`), confirm the record is large
enough to produce at least one checkpoint edge, and record both numbers in the commit message. If
the record has fewer than `STRIDE` transactions, say so in the commit message — the stride-edge half
of the sample is then inert, and a reader must know that rather than infer coverage that isn't there.

- [ ] **Step 5: Commit**

```bash
git add scripts/docat-equivalence.test.ts
git commit -m "test: gate 1 -- docAt equals loadDoc over the live record, at sampled prefixes"
```

---

## Task 3: The strip's data — `logKeys` and `logTxnAt`

**Files:**
- Modify: `packages/editor-core/src/store.ts` (interface + returned object)
- Test: `packages/editor-core/src/store.docat.test.ts` (append)

**Interfaces:**
- Consumes: `log` (`:236`), `OrderKey` (`:68`).
- Produces: `logKeys(): readonly OrderKey[]`, `logTxnAt(index: number): Transaction | null`.

- [ ] **Step 1: Write the failing test**

Append to `packages/editor-core/src/store.docat.test.ts`:

```ts
test("logKeys returns one key per log entry, in canonical order", () => {
  const store = storeOf(3);
  const keys = store.logKeys();
  expect(keys.length).toBe(3);
  expect(keys.map((k) => k.seq)).toEqual([1, 2, 3]);
});

test("logTxnAt returns the transaction at an index, and null outside the log", () => {
  const store = storeOf(3);
  expect(store.logTxnAt(0)).not.toBeNull();
  expect(store.logTxnAt(3)).toBeNull();
  expect(store.logTxnAt(-1)).toBeNull();
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm --config.verifyDepsBeforeRun=false exec vitest run packages/editor-core/src/store.docat.test.ts`
Expected: FAIL — `store.logKeys is not a function`.

- [ ] **Step 3: Implement**

Add to the `Store` interface beside `docAt`:

```ts
  // The canonical order of the log, as keys only -- what the scrubber's strip draws one tick per.
  // O(log length), which is intrinsic: a strip that draws N ticks reads N entries. Keys only, so a
  // caller cannot accidentally hold the whole transaction set alive to colour some pixels.
  logKeys(): readonly OrderKey[];
  // One transaction, by log index -- the hover slip's detail (its kind, its claimed time). Indexed
  // rather than bulk so hovering one tick costs one entry, never the log.
  logTxnAt(index: number): Transaction | null;
```

Implement beside `docAt`:

```ts
  const logKeys = (): readonly OrderKey[] => log.map((e) => e.order);
  const logTxnAt = (index: number): Transaction | null =>
    index >= 0 && index < log.length ? log[index]!.txn : null;
```

Add both to the returned object at `:481`.

- [ ] **Step 4: Run to verify it passes**

Run: `pnpm --config.verifyDepsBeforeRun=false exec vitest run packages/editor-core/src/store.docat.test.ts`
Expected: PASS, 10 tests.

- [ ] **Step 5: Expose the three reads on `Client`**

`Client.store` is **`private`** (`tools/collab-proto/src/client-core.ts:539`), so newsprint cannot
reach `docAt` through it. Add three passthroughs rather than making the Store public: newsprint gets
exactly the reads the scrubber needs, and the Store stays encapsulated — in particular
`applyExternal` remains unreachable from the surface, which is ADR 023's prohibition holding by
construction rather than only by the grep gate.

In `client-core.ts`, beside the existing `files()` accessor (`:566`):

```ts
  /** The doc as of the first `count` canonical-order transactions -- the scrubber's reading. */
  docAt(count: number): Doc { return this.store.docAt(count); }
  /** One key per logged transaction, canonical order -- the scrub strip's ticks. */
  logKeys(): readonly OrderKey[] { return this.store.logKeys(); }
  /** One transaction by log index -- the hover slip's detail. */
  logTxnAt(index: number): Transaction | null { return this.store.logTxnAt(index); }
```

Add `OrderKey` and `Transaction` to the file's existing imports if they are not already present
(`OrderKey` comes from `@zettel/editor-core`, `Transaction` from `@zettel/model`).

- [ ] **Step 6: Verify collab-proto still typechecks and its own suite passes**

Run: `pnpm --config.verifyDepsBeforeRun=false exec tsc -b`
Expected: clean.
Run: `pnpm --config.verifyDepsBeforeRun=false -C tools/collab-proto test`
Expected: PASS. **Note this suite is NOT in the root vitest glob** — it must be run explicitly, and
a green `pnpm vitest run` says nothing about it.

- [ ] **Step 7: Commit**

```bash
git add packages/editor-core/src/store.ts packages/editor-core/src/store.docat.test.ts tools/collab-proto/src/client-core.ts
git commit -m "feat(editor-core): logKeys and logTxnAt -- the strip's bounded view of the log"
```

---

## Task 4: The DOM-free scrub model

**Files:**
- Create: `packages/marginalia/src/scrub.ts`
- Create: `packages/marginalia/src/scrub.test.ts`
- Modify: `packages/marginalia/src/index.ts` (export)

**Interfaces:**
- Consumes: `agentColor` from `./agent-color.js`. Deliberately takes a **structural** key
  (`{ seq, agent, counter }`) rather than importing `OrderKey` from `@zettel/editor-core`, so
  marginalia gains no new dependency for a colour and a number.
- Produces: `Tick`, `ticksFrom(keys)`, `clampPosition(pos, count)`, `stepPosition(pos, delta, count)`.

- [ ] **Step 1: Write the failing test**

Create `packages/marginalia/src/scrub.test.ts`:

```ts
import { test, expect } from "vitest";
import { ticksFrom, clampPosition, stepPosition } from "./scrub.js";

const keys = [
  { seq: 1, agent: "julian", counter: 1 },
  { seq: 2, agent: "cc/one", counter: 2 },
  { seq: 3, agent: "julian", counter: 3 },
];

test("one tick per key, carrying its index and its agent's colour", () => {
  const ticks = ticksFrom(keys);
  expect(ticks.length).toBe(3);
  expect(ticks[0]!.index).toBe(0);
  expect(ticks[0]!.agent).toBe("julian");
  expect(ticks[0]!.color).toMatch(/^#[0-9a-f]{6}$/);
});

test("one identity, one colour -- the same agent gets the same colour across ticks", () => {
  const ticks = ticksFrom(keys);
  expect(ticks[0]!.color).toBe(ticks[2]!.color);
  expect(ticks[0]!.color).not.toBe(ticks[1]!.color);
});

test("clampPosition keeps a position inside [0, count]", () => {
  expect(clampPosition(-5, 3)).toBe(0);
  expect(clampPosition(99, 3)).toBe(3);
  expect(clampPosition(2, 3)).toBe(2);
});

test("stepPosition moves by delta and clamps at both ends", () => {
  expect(stepPosition(0, -1, 3)).toBe(0);
  expect(stepPosition(3, +1, 3)).toBe(3);
  expect(stepPosition(1, +1, 3)).toBe(2);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm --config.verifyDepsBeforeRun=false exec vitest run packages/marginalia/src/scrub.test.ts`
Expected: FAIL — cannot resolve `./scrub.js`.

- [ ] **Step 3: Implement**

Create `packages/marginalia/src/scrub.ts`:

```ts
// The scrubber's DOM-free model: what the strip draws, and where the handle sits.
//
// This file builds no DOM and reads no Doc. It exists so the parts of the time machine that are
// pure arithmetic can be tested without a browser, and so the surface layer is left with only the
// things that genuinely need one.
//
// The key type is STRUCTURAL rather than `OrderKey` from `@zettel/editor-core`: the whole need here
// is an agent name and an ordinal, and a package should not take a dependency to colour a tick.
import { agentColor } from "./agent-color.js";

export interface OrderedKey {
  readonly seq: number;
  readonly agent: string;
  readonly counter: number;
}

export interface Tick {
  /** The log index this tick scrubs to. `docAt(index + 1)` is the doc just after it. */
  readonly index: number;
  readonly agent: string;
  /** The agent's colour -- the same assignment the panel, roster and chips use. One rule, five duties. */
  readonly color: string;
  readonly seq: number;
}

export const ticksFrom = (keys: readonly OrderedKey[]): readonly Tick[] =>
  keys.map((k, index) => ({ index, agent: k.agent, color: agentColor(k.agent), seq: k.seq }));

/** A scrub position is a COUNT of applied transactions in [0, count]: 0 is base, `count` is now. */
export const clampPosition = (pos: number, count: number): number =>
  Math.max(0, Math.min(Math.trunc(pos), count));

export const stepPosition = (pos: number, delta: number, count: number): number =>
  clampPosition(pos + delta, count);
```

Export from `packages/marginalia/src/index.ts`, matching the file's existing style:

```ts
export { ticksFrom, clampPosition, stepPosition, type Tick, type OrderedKey } from "./scrub.js";
```

- [ ] **Step 4: Run to verify it passes**

Run: `pnpm --config.verifyDepsBeforeRun=false exec vitest run packages/marginalia/src/scrub.test.ts`
Expected: PASS, 4 tests.

- [ ] **Step 5: Commit**

```bash
git add packages/marginalia/src/scrub.ts packages/marginalia/src/scrub.test.ts packages/marginalia/src/index.ts
git commit -m "feat(marginalia): the scrubber's DOM-free tick and position model"
```

---

## Task 5: The inert render path

**Files:**
- Create: `tools/newsprint/web/scrub-render.ts`
- Create: `tools/newsprint/web/scrub-render.test.ts`

**Interfaces:**
- Consumes: `project` (`@zettel/projection`), `renderChild` + `OffsetMap` (`@zettel/view-dom`),
  `docAt` (Task 1).
- Produces: `renderScrub(doc: Doc, into: HTMLElement): void`.

**The load-bearing fact:** `render()` (`packages/view-dom/src/render.ts:333`) hardcodes
`contenteditable="true"` on its root at `:335`, so this path must NOT call it. `renderBlock` (`:303`)
and `renderChild` (`:330`) set no such attribute, so the past renders through the *same* block
renderers as the present — identical typography — without an editable root.

- [ ] **Step 1: Write the failing test**

Create `tools/newsprint/web/scrub-render.test.ts`:

```ts
// UNCONSTRUCTIBILITY (spec gate 3). The claim is not "writes are refused" but "there is nothing to
// write into": no node in this subtree is editable, so a keystroke has nowhere to land. Asserted by
// walking the produced DOM, never by trusting a flag.
import { test, expect } from "vitest";
import { renderScrub } from "./scrub-render.ts";
import { emptyDoc, apply, splice, type Doc } from "@zettel/model";

const docWithText = (text: string): Doc =>
  apply(emptyDoc(), { ops: [splice({ agent: "a", counter: 1 }, 0, 0, text)], meta: { origin: "test" } });

test("the scrub subtree contains no contenteditable node, at any depth", () => {
  const into = document.createElement("div");
  renderScrub(docWithText("hello"), into);
  expect(into.querySelectorAll("[contenteditable]").length).toBe(0);
  expect(into.getAttribute("contenteditable")).toBeNull();
});

test("the scrub subtree renders the document's text", () => {
  const into = document.createElement("div");
  renderScrub(docWithText("hello"), into);
  expect(into.textContent).toContain("hello");
});

test("rendering twice replaces rather than appends", () => {
  const into = document.createElement("div");
  renderScrub(docWithText("one"), into);
  renderScrub(docWithText("two"), into);
  expect(into.textContent).toContain("two");
  expect(into.textContent).not.toContain("one");
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm --config.verifyDepsBeforeRun=false exec vitest run tools/newsprint/web/scrub-render.test.ts`
Expected: FAIL — cannot resolve `./scrub-render.ts`.

- [ ] **Step 3: Implement**

Create `tools/newsprint/web/scrub-render.ts`:

```ts
// THE INERT RENDER PATH -- how the past is drawn.
//
// Scrub mode is not "the editor with writes disabled". It is a different rendering path that never
// constructs an editable node. `index.html` states the doctrine this implements: an editable
// surface is a PROMISE THE JAVASCRIPT MAKES, and it can only make it once it can keep it. In scrub
// mode the promise is not made at all.
//
// It reuses `renderChild` -- the SAME block renderers the live editor uses -- so the past and the
// present are typographically identical, which is what makes a cross-fade between them honest. It
// must never call `render()`: that function hardcodes `contenteditable="true"` on its root
// (packages/view-dom/src/render.ts:335), and calling it here would make the promise by accident.
import type { Doc } from "@zettel/model";
import { project } from "@zettel/projection";
import { renderChild, type OffsetMap } from "@zettel/view-dom";

export const renderScrub = (doc: Doc, into: HTMLElement): void => {
  const tree = project(doc);
  // A throwaway map: `renderChild` requires one, and nothing reads it here. The scrub surface has
  // no selection to resolve and no reconcile pass -- it is rebuilt wholesale per position.
  const map: OffsetMap = { blocks: new Map() };
  const next = document.createDocumentFragment();
  tree.children.forEach((child, i) => next.appendChild(renderChild(child, map, i, doc)));
  into.replaceChildren(next);
};
```

- [ ] **Step 4: Run to verify it passes**

Run: `pnpm --config.verifyDepsBeforeRun=false exec vitest run tools/newsprint/web/scrub-render.test.ts`
Expected: PASS, 3 tests.

- [ ] **Step 5: Prove gate 3 observes what it guards**

Temporarily change `renderScrub` to call `render(doc, tree)` from `@zettel/view-dom` and append its
root. Re-run. Expected: the contenteditable test goes RED. Restore.
This is the mutation that matters: it proves the gate catches the one mistake that would silently
re-make the promise.

- [ ] **Step 6: Commit**

```bash
git add tools/newsprint/web/scrub-render.ts tools/newsprint/web/scrub-render.test.ts
git commit -m "feat(newsprint): the inert scrub render path -- no editable node is constructed"
```

---

## Task 6: Scrub mode entry and exit

**Files:**
- Create: `tools/newsprint/web/scrub-mode.ts`
- Create: `tools/newsprint/web/scrub-mode.test.ts`

**Interfaces:**
- Consumes: `CommitScheduler.flush`/`pendingCount` (`commit-scheduler.ts:43-56`), a `composing()`
  predicate of the shape `boundary-render.ts:12` already takes, `MountHandle.destroy`
  (`packages/view-dom/src/mount.ts:205`), `renderScrub` (Task 5).
- Produces: `createScrubMode(opts): ScrubMode` with `enter()`, `exit()`, `active()`, `positionTo(n)`.

**Read first:** `tools/newsprint/web/boundary-render.ts:10-60`. Its `drain()` already folds pending
keystrokes in before rendering — *"what makes data loss unconstructible rather than merely
unlikely"* — and its comment at `:26-30` records why `pendingCount() > 0` alone is an insufficient
composition gate. Scrub entry obeys the SAME rule; it does not invent a second one.

- [ ] **Step 1: Write the failing test**

Create `tools/newsprint/web/scrub-mode.test.ts`:

```ts
import { test, expect, vi } from "vitest";
import { createScrubMode } from "./scrub-mode.ts";

const harness = (over: Partial<Parameters<typeof createScrubMode>[0]> = {}) => {
  const calls = { flush: 0, destroy: 0, remount: 0, clearSelection: 0, render: [] as number[] };
  const mode = createScrubMode({
    composing: () => false,
    pendingLocalEdits: () => 0,
    flush: () => { calls.flush++; },
    destroyEditor: () => { calls.destroy++; },
    remountEditor: () => { calls.remount++; },
    clearPresence: () => { calls.clearSelection++; },
    renderAt: (n: number) => { calls.render.push(n); },
    logLength: () => 10,
    ...over,
  });
  return { mode, calls };
};

test("entering scrub flushes pending work BEFORE tearing the editor down", () => {
  const order: string[] = [];
  const { mode } = harness({
    pendingLocalEdits: () => 1,
    flush: () => order.push("flush"),
    destroyEditor: () => order.push("destroy"),
  });
  mode.enter();
  expect(order).toEqual(["flush", "destroy"]);
});

test("entering scrub while composing is refused, and nothing is torn down", () => {
  const { mode, calls } = harness({ composing: () => true });
  expect(mode.enter()).toBe(false);
  expect(mode.active()).toBe(false);
  expect(calls.destroy).toBe(0);
  expect(calls.flush).toBe(0);
});

test("entering scrub clears this seat's presence frame", () => {
  const { mode, calls } = harness();
  mode.enter();
  expect(calls.clearSelection).toBe(1);
});

test("entering scrub renders at head first", () => {
  const { mode, calls } = harness();
  mode.enter();
  expect(calls.render).toEqual([10]);
});

test("positionTo renders the requested prefix and clamps to the log", () => {
  const { mode, calls } = harness();
  mode.enter();
  mode.positionTo(3);
  mode.positionTo(999);
  mode.positionTo(-1);
  expect(calls.render).toEqual([10, 3, 10, 0]);
});

test("exiting re-mounts the editor at head", () => {
  const { mode, calls } = harness();
  mode.enter();
  mode.exit();
  expect(calls.remount).toBe(1);
  expect(mode.active()).toBe(false);
});

test("positionTo does nothing when scrub is not active", () => {
  const { mode, calls } = harness();
  mode.positionTo(3);
  expect(calls.render).toEqual([]);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm --config.verifyDepsBeforeRun=false exec vitest run tools/newsprint/web/scrub-mode.test.ts`
Expected: FAIL — cannot resolve `./scrub-mode.ts`.

- [ ] **Step 3: Implement**

Create `tools/newsprint/web/scrub-mode.ts`:

```ts
// ENTERING AND LEAVING THE PAST.
//
// Three boundaries, and each is a hazard the surface has already paid for once:
//
// (1) FLUSH FIRST. Teardown with buffered keystrokes is data loss wearing a feature.
//     `CommitScheduler.flush`'s own docstring names teardown as a caller.
// (2) NEVER MID-COMPOSITION. `flush()` is a deliberate no-op while composing
//     (commit-scheduler.ts:49), so a "flush then teardown" that ignored composition would tear the
//     editor down with the composed run still buffered -- and would reconcile the DOM out from
//     under a live IME session, the hazard class that minted a duplicate PositionId
//     (war-stories.md, 2026-08-04). `pendingCount() > 0` is NOT a sufficient test: IME commits
//     nothing until compositionend, so a composition can be open with the scheduler clean.
//     boundary-render.ts:26-30 records exactly this. Refusal is the honest answer -- the caller
//     re-offers at compositionend.
// (3) PRESENCE PAUSES, AND SAYS SO. `selectionFrame(doc, from, to)`
//     (selection-presence.ts:69) resolves anchors AGAINST A DOC, so broadcasting from a past doc
//     hands peers at head anchors that resolve to the wrong text. We stop broadcasting and clear
//     the frame we already published. Per ADR 021 the absence is announced by the chrome, not left
//     to be discovered.
//
// Teardown, not hiding: a hidden editable root is still an editable root to everything but the eye.

export interface ScrubModeOptions {
  readonly composing: () => boolean;
  readonly pendingLocalEdits: () => number;
  readonly flush: () => void;
  readonly destroyEditor: () => void;
  readonly remountEditor: () => void;
  readonly clearPresence: () => void;
  /** Render the document as of `count` applied transactions. */
  readonly renderAt: (count: number) => void;
  readonly logLength: () => number;
}

export interface ScrubMode {
  /** Returns false when entry was refused (a composition is open). */
  enter(): boolean;
  exit(): void;
  active(): boolean;
  positionTo(count: number): void;
  /** The current position, or null when not scrubbing. */
  position(): number | null;
}

export const createScrubMode = (opts: ScrubModeOptions): ScrubMode => {
  let on = false;
  let pos = 0;

  const enter = (): boolean => {
    if (on) return true;
    if (opts.composing()) return false;           // (2) -- refuse, do not defer silently
    if (opts.pendingLocalEdits() > 0) opts.flush(); // (1) -- before any teardown
    opts.destroyEditor();
    opts.clearPresence();                          // (3)
    on = true;
    pos = opts.logLength();                        // enter AT HEAD, so the first frame is "now"
    opts.renderAt(pos);
    return true;
  };

  const exit = (): void => {
    if (!on) return;
    on = false;
    // Selection is deliberately NOT preserved across the mode change (spec § 4.2): one behaviour to
    // build and one to gate, rather than a conditional. The chrome says so.
    opts.remountEditor();
  };

  const positionTo = (count: number): void => {
    if (!on) return;
    pos = Math.max(0, Math.min(Math.trunc(count), opts.logLength()));
    opts.renderAt(pos);
  };

  return { enter, exit, active: () => on, positionTo, position: () => (on ? pos : null) };
};
```

- [ ] **Step 4: Run to verify it passes**

Run: `pnpm --config.verifyDepsBeforeRun=false exec vitest run tools/newsprint/web/scrub-mode.test.ts`
Expected: PASS, 7 tests.

- [ ] **Step 5: Prove the composition refusal can fail**

Delete the `if (opts.composing()) return false;` line. Re-run. Expected: the composing test goes RED
on `calls.destroy` being 1. Restore, confirm green.
Then delete `if (opts.pendingLocalEdits() > 0) opts.flush();`. Expected: the ordering test goes RED.
Restore. Each guard must be shown to fail for its own reason, not merely to exist.

- [ ] **Step 6: Commit**

```bash
git add tools/newsprint/web/scrub-mode.ts tools/newsprint/web/scrub-mode.test.ts
git commit -m "feat(newsprint): scrub entry obeys the flush, composition and presence boundaries"
```

---

## Task 7: The arrival footprint — which blocks fade

**Files:**
- Create: `packages/marginalia/src/footprint.ts`
- Create: `packages/marginalia/src/footprint.test.ts`
- Modify: `packages/marginalia/src/index.ts` (export)

**Interfaces:**
- Consumes: `logTxnAt` (Task 3), and a `Doc`'s `Reading` — `blockSpanAt(offset)` and `offsetOf(id)`.
- Produces: `footprintOf(doc, txns): readonly string[]` — the `agent:counter` block-marker keys the
  given transactions touched, and `FADE_THRESHOLD`.

**The mechanism is a LOOKUP, not a diff.** Scrubbing one tick applies one transaction, and that
transaction's ops already name the positions it minted, tombstoned and marked. The changed blocks
are the transaction's own footprint, resolved through `blockSpanAt`. Cost is bounded by **the ops in
the range**, never by the record — which is what makes per-block fading cheap enough to be the
default rather than an optimisation.

**⚠️ `offsetOf` hazard — read before implementing.** `offsetOf(id) === null` means *never seen*, NOT
*deleted*; a tombstoned id returns a live collapse point. For a footprint that collapse point is
exactly what you want (a deletion's footprint is where the text used to be), so **do not** filter on
`isDeleted` here — but do not mistake `null` for "this id was removed" either. Treat `null` as "not
in this document version" and skip it.

- [ ] **Step 1: Write the failing test**

Create `packages/marginalia/src/footprint.test.ts`:

```ts
import { test, expect } from "vitest";
import { footprintOf, FADE_THRESHOLD } from "./footprint.js";
import { doc, marker, text, pid, tx, spliceAt, type Doc } from "@zettel/model";

// Two paragraphs, so a one-block change is distinguishable from a two-block one.
const twoBlocks = (): Doc => doc(
  marker(pid("seed", 0), "paragraph"), text(pid("seed", 1), "first"),
  marker(pid("seed", 10), "paragraph"), text(pid("seed", 11), "second"),
);

test("a transaction touching one block yields exactly that block's key", () => {
  const d = twoBlocks();
  const t = tx({ origin: "insert", agent: "peer" }, spliceAt(d, 2, 0, [text(pid("peer", 1), "X")]));
  expect(footprintOf(d, [t])).toEqual(["seed:0"]);
});

test("a transaction touching two blocks yields both keys, without duplicates", () => {
  const d = twoBlocks();
  const t = tx({ origin: "insert", agent: "peer" },
    ...spliceAt(d, 2, 0, [text(pid("peer", 1), "X")]),
    ...spliceAt(d, 9, 0, [text(pid("peer", 2), "Y")]));
  const keys = footprintOf(d, [t]);
  expect(new Set(keys).size).toBe(keys.length);
  expect(keys.length).toBe(2);
});

test("the union across several transactions is deduplicated", () => {
  const d = twoBlocks();
  const t1 = tx({ origin: "insert", agent: "peer" }, spliceAt(d, 2, 0, [text(pid("peer", 1), "X")]));
  const t2 = tx({ origin: "insert", agent: "peer" }, spliceAt(d, 3, 0, [text(pid("peer", 2), "Y")]));
  expect(footprintOf(d, [t1, t2])).toEqual(["seed:0"]);
});

test("an empty transaction list has an empty footprint", () => {
  expect(footprintOf(twoBlocks(), [])).toEqual([]);
});

test("FADE_THRESHOLD is a fraction of the visible blocks, not a magic count", () => {
  expect(FADE_THRESHOLD).toBeGreaterThan(0);
  expect(FADE_THRESHOLD).toBeLessThanOrEqual(1);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm --config.verifyDepsBeforeRun=false exec vitest run packages/marginalia/src/footprint.test.ts`
Expected: FAIL — cannot resolve `./footprint.js`.

- [ ] **Step 3: Implement**

Create `packages/marginalia/src/footprint.ts`:

```ts
// WHICH BLOCKS CHANGED -- answered by lookup, never by diffing two projections.
//
// Scrubbing one tick APPLIES ONE TRANSACTION, and that transaction's ops already name the positions
// it minted, tombstoned and marked. So the changed blocks are the transaction's own FOOTPRINT,
// resolved to block markers through `blockSpanAt`. This is the same move the memoir makes -- the ids
// are still in the text, so it is a lookup -- and it is what makes per-block fading cheap enough to
// be the default. Cost is bounded by the OPS IN THE RANGE, never by the record.
//
// `offsetOf` returns null for an id this document version has NEVER SEEN -- it is not a liveness
// test, and a tombstoned id returns a live collapse point instead. That collapse point is precisely
// what a footprint wants (a deletion's footprint is where the text used to be), so a deleted id is
// KEPT. A null is skipped, because it names nothing in this version.
import { blockLinkKey, offsetOf, readingOf, type Doc, type PositionId, type Transaction } from "@zettel/model";

/**
 * When the footprint covers at least this FRACTION of the document's blocks, the caller should fade
 * the whole surface instead: at that scale "everything changed" is the accurate message, not a
 * shortcut. A fraction rather than a count, so it means the same thing in a short note and a long
 * spec.
 */
export const FADE_THRESHOLD = 0.6;

// Every PositionId an op names, whatever the op's shape. Read STRUCTURALLY rather than through the
// Op union: a transaction arriving off the wire is untrusted input, and an unrecognized shape must
// contribute nothing to a fade rather than throw. A fade that crashes the reading is worse than a
// fade that misses a block.
const idsOf = (op: unknown): PositionId[] => {
  const out: PositionId[] = [];
  const visit = (v: unknown): void => {
    if (Array.isArray(v)) { for (const x of v) visit(x); return; }
    if (typeof v !== "object" || v === null) return;
    const rec = v as Record<string, unknown>;
    if (typeof rec["agent"] === "string" && typeof rec["counter"] === "number") {
      out.push({ agent: rec["agent"], counter: rec["counter"] });
      return;
    }
    for (const x of Object.values(rec)) visit(x);
  };
  visit(op);
  return out;
};

export const footprintOf = (doc: Doc, txns: readonly Transaction[]): readonly string[] => {
  const reading = readingOf(doc);
  const keys: string[] = [];
  const seen = new Set<string>();
  for (const txn of txns) {
    for (const op of txn.ops) {
      for (const id of idsOf(op)) {
        const offset = offsetOf(doc, id);
        if (offset === null) continue;                 // never seen in this version
        const span = reading.blockSpanAt(offset);
        if (span === null) continue;
        const key = blockLinkKey(span.markerId);
        if (seen.has(key)) continue;
        seen.add(key);
        keys.push(key);
      }
    }
  }
  return keys;
};
```

**Before writing this, verify three names against the tree** and adapt if they differ — do not guess:
`readingOf` (the constructor for a `Reading` over a `Doc`), `offsetOf`'s exact argument order, and
`blockLinkKey` (the `agent:counter` serializer — `serializePositionId` may be the actual name, and
`packages/view-dom/src/render.ts:17`'s `zid` is the same format). Report in your task report which
names you used and why.

- [ ] **Step 4: Run to verify it passes**

Run: `pnpm --config.verifyDepsBeforeRun=false exec vitest run packages/marginalia/src/footprint.test.ts`
Expected: PASS, 5 tests.

- [ ] **Step 5: Prove the one-block gate can fail**

Temporarily make `footprintOf` return every block marker in the document. Re-run.
Expected: the "exactly that block's key" test goes RED (2 keys, not 1). Restore.
This is the gate that matters: it is what distinguishes per-block fading from the whole-surface fade
the spec rejected, and it must be able to observe that difference.

- [ ] **Step 6: Export and commit**

Add to `packages/marginalia/src/index.ts`:

```ts
export { footprintOf, FADE_THRESHOLD } from "./footprint.js";
```

```bash
git add packages/marginalia/src/footprint.ts packages/marginalia/src/footprint.test.ts packages/marginalia/src/index.ts
git commit -m "feat(marginalia): the arrival footprint -- changed blocks by lookup, not by diff"
```

---

## Task 8: The strip, the slip, the keyboard, and the chrome

**Files:**
- Create: `tools/newsprint/web/scrub-strip.ts`
- Create: `tools/newsprint/web/scrub-strip.test.ts`
- Modify: `tools/newsprint/web/newsprint.css`

**Interfaces:**
- Consumes: `ticksFrom`, `stepPosition` (Task 4); `logKeys`, `logTxnAt` (Task 3);
  `classifyTxnActivity(ops: readonly unknown[]): TxnActivity` from `./activity.ts:141` (its `.kind`
  is `comment` / `reply` / `resolve` / `revision`); `formatClaimedTime(time): { text; exact }` from
  `./attribution.ts:151` — **it returns an object, not a string**.
- Produces: `renderStrip(into, ticks, position, handlers)` and `slipTextFor(kind, agent, claimedTime)`.

- [ ] **Step 1: Write the failing test**

Create `tools/newsprint/web/scrub-strip.test.ts`:

```ts
import { test, expect, vi } from "vitest";
import { renderStrip, slipTextFor } from "./scrub-strip.ts";

const ticks = [
  { index: 0, agent: "julian", color: "#7a5a2e", seq: 1 },
  { index: 1, agent: "cc/one", color: "#4a6a5a", seq: 2 },
];

// Default handlers; each test overrides only what it asserts on. `slipFor` is REQUIRED by
// StripHandlers, so every call site supplies one.
const H = (over: Partial<Parameters<typeof renderStrip>[3]> = {}) => ({
  onScrubTo: () => {},
  onExit: () => {},
  slipFor: (index: number) => ({ agent: ticks[index]!.agent, kind: "comment", claimedTime: undefined }),
  ...over,
});

test("one tick element per transaction, carrying its agent's colour", () => {
  const into = document.createElement("div");
  renderStrip(into, ticks, 2, H());
  const els = into.querySelectorAll("[data-tick]");
  expect(els.length).toBe(2);
  expect((els[0] as HTMLElement).style.getPropertyValue("--tick-color")).toBe("#7a5a2e");
});

test("clicking a tick scrubs to the position just after it", () => {
  const into = document.createElement("div");
  const onScrubTo = vi.fn();
  renderStrip(into, ticks, 2, H({ onScrubTo }));
  (into.querySelector('[data-tick="0"]') as HTMLElement).click();
  expect(onScrubTo).toHaveBeenCalledWith(1);
});

test("the strip carries an unambiguous exit", () => {
  const into = document.createElement("div");
  const onExit = vi.fn();
  renderStrip(into, ticks, 1, H({ onExit }));
  const exit = into.querySelector("[data-scrub-exit]") as HTMLElement;
  expect(exit.textContent).toMatch(/return to now/i);
  exit.click();
  expect(onExit).toHaveBeenCalled();
});

test("the strip states that presence is paused and the rail is showing now", () => {
  const into = document.createElement("div");
  renderStrip(into, ticks, 1, H());
  expect(into.textContent).toMatch(/presence paused/i);
  expect(into.textContent).toMatch(/threads shown at now/i);
});

// THE SLIP IS GATED AT THE RENDERED SURFACE, ON BOTH ENTRY PATHS.
//
// Asserting only that `slipTextFor` returns the right string is the layer-local green that lets a
// tested-but-unreachable helper exist -- a suite certifying a function the product never runs. Both
// gates below hover/focus a real tick and read the slip out of the DOM.

test("hovering a tick shows a slip carrying agent, kind, and the time labelled as claimed", () => {
  const into = document.createElement("div");
  renderStrip(into, ticks, 2, {
    onScrubTo: () => {}, onExit: () => {},
    slipFor: (index) => ({ agent: ticks[index]!.agent, kind: "comment", claimedTime: 1754900000000 }),
  });
  const tick = into.querySelector('[data-tick="0"]') as HTMLElement;
  tick.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
  const slip = into.querySelector("[data-scrub-slip]") as HTMLElement;
  expect(slip.textContent).toContain("julian");
  expect(slip.textContent).toContain("comment");
  expect(slip.textContent).toMatch(/claimed/i);
});

test("focusing a tick shows the same slip, so keyboard scrubbing is not blind", () => {
  const into = document.createElement("div");
  renderStrip(into, ticks, 2, {
    onScrubTo: () => {}, onExit: () => {},
    slipFor: (index) => ({ agent: ticks[index]!.agent, kind: "reply", claimedTime: undefined }),
  });
  const tick = into.querySelector('[data-tick="1"]') as HTMLElement;
  tick.dispatchEvent(new FocusEvent("focus", { bubbles: true }));
  const slip = into.querySelector("[data-scrub-slip]") as HTMLElement;
  expect(slip.textContent).toContain("cc/one");
  expect(slip.textContent).toContain("reply");
});

test("the slip labels the time as claimed, never as fact", () => {
  expect(slipTextFor("comment", "julian", 1754900000000)).toMatch(/claimed/i);
  expect(slipTextFor("comment", "julian", undefined)).not.toMatch(/claimed/i);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm --config.verifyDepsBeforeRun=false exec vitest run tools/newsprint/web/scrub-strip.test.ts`
Expected: FAIL — cannot resolve `./scrub-strip.ts`.

- [ ] **Step 3: Implement the strip**

Create `tools/newsprint/web/scrub-strip.ts`:

```ts
// THE STRIP -- one tick per transaction, along the bottom of the reading.
//
// Colour is the agent, everywhere (agent-color.ts): the week reads as a braid. The strip states
// two absences rather than leaving them to be discovered (ADR 021): presence is paused while
// scrubbing, and the rail is showing threads at now rather than as they stood then.
import type { Tick } from "@zettel/marginalia";
import { formatClaimedTime } from "./attribution.ts";

export interface SlipDetail {
  readonly agent: string;
  readonly kind: string;
  readonly claimedTime: number | undefined;
}

export interface StripHandlers {
  readonly onScrubTo: (count: number) => void;
  readonly onExit: () => void;
  /** The slip's content for a tick, by log index. Wired to `logTxnAt` + `classifyTxnActivity`. */
  readonly slipFor: (index: number) => SlipDetail;
}

/**
 * The hover slip's text. The claimed time is LABELLED as claimed: `meta.time` is an unverified
 * assertion by whoever wrote the transaction (sneakernet-collab.md; attention.ts pin 1), so it may
 * describe and may never be presented as established fact.
 */
export const slipTextFor = (kind: string, agent: string, claimedTime: number | undefined): string =>
  claimedTime === undefined
    ? `${agent} — ${kind}`
    // `formatClaimedTime` returns `{ text, exact }` (attribution.ts:151), NOT a string.
    : `${agent} — ${kind} — claimed ${formatClaimedTime(claimedTime).text}`;

export const renderStrip = (
  into: HTMLElement,
  ticks: readonly Tick[],
  position: number,
  handlers: StripHandlers,
): void => {
  const strip = document.createElement("div");
  strip.className = "scrub-strip";

  // The slip has TWO entry paths and both are real. Hover serves the pointer; FOCUS serves the
  // keyboard, because ←/→ scrubbing is the design's primary gesture and a hover-only slip makes the
  // keyboard user scrub blind.
  const slip = document.createElement("div");
  slip.className = "scrub-strip__slip";
  slip.setAttribute("data-scrub-slip", "");
  slip.hidden = true;
  const showSlip = (index: number): void => {
    const d = handlers.slipFor(index);
    slip.textContent = slipTextFor(d.kind, d.agent, d.claimedTime);
    slip.hidden = false;
  };

  const rail = document.createElement("div");
  rail.className = "scrub-strip__ticks";
  for (const t of ticks) {
    const el = document.createElement("button");
    el.type = "button";
    el.className = "scrub-strip__tick";
    el.setAttribute("data-tick", String(t.index));
    el.style.setProperty("--tick-color", t.color);
    // Scrubbing "to" a tick means seeing the document WITH that transaction applied.
    el.addEventListener("click", () => handlers.onScrubTo(t.index + 1));
    el.addEventListener("mouseenter", () => showSlip(t.index));
    el.addEventListener("focus", () => showSlip(t.index));
    if (t.index + 1 === position) el.setAttribute("data-current", "");
    rail.appendChild(el);
  }

  const notice = document.createElement("p");
  notice.className = "scrub-strip__notice";
  notice.textContent = "Viewing the past — presence paused, threads shown at now.";

  const exit = document.createElement("button");
  exit.type = "button";
  exit.setAttribute("data-scrub-exit", "");
  exit.className = "scrub-strip__exit";
  exit.textContent = "Return to now";
  exit.addEventListener("click", () => handlers.onExit());

  strip.append(rail, slip, notice, exit);
  into.replaceChildren(strip);
};
```

- [ ] **Step 4: Run to verify it passes**

Run: `pnpm --config.verifyDepsBeforeRun=false exec vitest run tools/newsprint/web/scrub-strip.test.ts`
Expected: PASS, 5 tests.

- [ ] **Step 5: Add the keyboard test and implementation**

Append to `tools/newsprint/web/scrub-strip.test.ts`:

```ts
import { scrubKeyIntent } from "./scrub-strip.ts";

test("arrow keys step one transaction; Escape exits; other keys are inert", () => {
  expect(scrubKeyIntent("ArrowLeft")).toEqual({ kind: "step", delta: -1 });
  expect(scrubKeyIntent("ArrowRight")).toEqual({ kind: "step", delta: +1 });
  expect(scrubKeyIntent("Escape")).toEqual({ kind: "exit" });
  expect(scrubKeyIntent("a")).toBeNull();
});
```

Add to `scrub-strip.ts`:

```ts
export type ScrubKeyIntent = { kind: "step"; delta: number } | { kind: "exit" };

/**
 * The keyboard, as a pure table -- the matrix IS the supported set, so an unlisted key is inert by
 * construction rather than by a forgotten branch.
 */
export const scrubKeyIntent = (key: string): ScrubKeyIntent | null => {
  switch (key) {
    case "ArrowLeft": return { kind: "step", delta: -1 };
    case "ArrowRight": return { kind: "step", delta: +1 };
    case "Escape": return { kind: "exit" };
    default: return null;
  }
};
```

- [ ] **Step 6: Run to verify it passes**

Run: `pnpm --config.verifyDepsBeforeRun=false exec vitest run tools/newsprint/web/scrub-strip.test.ts`
Expected: PASS, 6 tests.

- [ ] **Step 7: Add the styles**

Append to `tools/newsprint/web/newsprint.css`:

```css
/* THE SCRUBBER. The house fade (160ms) is the only entrance; nothing bounces, nothing pulses. */
.scrub-strip { position: sticky; bottom: 0; display: flex; align-items: center; gap: 0.75rem;
  padding: 0.5rem 1rem; border-top: 1px solid var(--rule); background: var(--paper); }
.scrub-strip__ticks { display: flex; gap: 1px; flex: 1; }
.scrub-strip__tick { width: 3px; height: 18px; border: 0; padding: 0; cursor: pointer;
  background: var(--tick-color); opacity: 0.55; }
.scrub-strip__tick[data-current] { opacity: 1; height: 24px; }
.scrub-strip__notice { font-variant-caps: small-caps; opacity: 0.75; margin: 0; }

/* THE CHANGED BLOCKS fade -- not the surface. A whole-page pulse on every tick says "something
   changed somewhere", which the tick you just moved already said; forty ticks of that hides the
   very information scrubbing exists to show. The block that changed points at itself. */
.scrub-surface [data-changed] { animation: scrub-fade 160ms ease-out; }
/* The deliberate degradation: past the threshold, "everything changed" IS the accurate message. */
.scrub-surface[data-changed-all] { animation: scrub-fade 160ms ease-out; }
@keyframes scrub-fade { from { opacity: 0; } to { opacity: 1; } }

.scrub-strip__slip { font-variant-caps: small-caps; opacity: 0.85; margin: 0; }

/* The rail keeps its geometry and states what it is showing, rather than lying or vanishing. */
.rail[data-scrubbing] { opacity: 0.4; pointer-events: none; }

/* Reduced motion is the ACCESSIBILITY PATH, never the design: no fade at all, either scope. */
@media (prefers-reduced-motion: reduce) {
  .scrub-surface [data-changed],
  .scrub-surface[data-changed-all] { animation: none; }
}
```

- [ ] **Step 8: Run the whole newsprint suite**

Run: `pnpm --config.verifyDepsBeforeRun=false exec vitest run tools/newsprint`
Expected: PASS, no regressions.

- [ ] **Step 9: Commit**

```bash
git add tools/newsprint/web/scrub-strip.ts tools/newsprint/web/scrub-strip.test.ts tools/newsprint/web/newsprint.css
git commit -m "feat(newsprint): the scrub strip, its slip, its keyboard and its stated absences"
```

---

## Task 9: Wire it into the surface, and gate it in a real browser

**Files:**
- Modify: `tools/newsprint/web/main.ts` (construct the scrub mode; mount the strip; route keys)
- Create: `tools/newsprint/e2e/scrubber.e2e.ts`

**Interfaces:**
- Consumes: everything above. `main.ts:1327` already exposes `composing: () => current.isComposing()`
  — reuse that exact predicate rather than introducing a second source of composition truth.

**Read first:** `tools/newsprint/e2e/vocabulary.e2e.ts` and `tools/newsprint/e2e/harness.ts` for how
these tests start a butler + surface over a temp record.

- [ ] **Step 1: Wire the surface**

In `main.ts`, after the scheduler and boundary are constructed, build the scrub mode with the
existing predicates — do not introduce new ones:

```ts
const scrub = createScrubMode({
  composing: () => current.isComposing(),      // the SAME predicate boundary-render.ts consumes
  pendingLocalEdits: () => scheduler.pendingCount(),
  flush: () => { scheduler.flush(); },
  destroyEditor: () => { editor?.destroy(); },
  remountEditor: () => { mountEditor(); },     // the existing boot-time mount path, extracted
  clearPresence: () => { void fetch(`${BUTLER}/selection/clear`, { method: "POST" }); },
  renderAt: (count: number) => {
    renderScrub(client.docAt(count), $("scrub-surface"));
    $("rail").setAttribute("data-scrubbing", "");
  },
  logLength: () => client.logKeys().length,
});
```

Route keys through the pure table, and only while scrubbing:

```ts
document.addEventListener("keydown", (e) => {
  if (!scrub.active()) return;
  const intent = scrubKeyIntent(e.key);
  if (intent === null) return;
  e.preventDefault();
  if (intent.kind === "exit") { scrub.exit(); $("rail").removeAttribute("data-scrubbing"); return; }
  scrub.positionTo(stepPosition(scrub.position() ?? 0, intent.delta, client.logKeys().length));
});
```

- [ ] **Step 2: Run the newsprint suite and typecheck**

Run: `pnpm --config.verifyDepsBeforeRun=false exec vitest run tools/newsprint`
Expected: PASS.
Run: `pnpm --config.verifyDepsBeforeRun=false exec tsc -b`
Expected: clean.

- [ ] **Step 3: Confirm ADR 023's gate still holds**

Run: `pnpm --config.verifyDepsBeforeRun=false exec vitest run tools/newsprint/web/store-is-the-materializer.test.ts`
Expected: PASS. This slice adds no `applyExternal` call; if this goes red, a second materializer was
introduced and the change must be reverted rather than exempted.

- [ ] **Step 4: Write the real-Chromium gate**

Create `tools/newsprint/e2e/scrubber.e2e.ts`. Follow `vocabulary.e2e.ts`'s harness setup verbatim,
then assert what jsdom cannot see — geometry and real input:

```ts
test("the strip renders one tick per transaction and scrubbing changes the reading", async ({ page }) => {
  // ... harness: butler + surface over a temp record with several transactions ...
  await page.click("[data-scrub-open]");
  const ticks = page.locator("[data-tick]");
  await expect(ticks).toHaveCount(await txnCount());        // cardinality, not "at least one"
  const atHead = await page.locator("#scrub-surface").textContent();
  await ticks.first().click();
  await expect(page.locator("#scrub-surface")).not.toHaveText(atHead ?? "");
});

test("the past is not editable in a real browser", async ({ page }) => {
  await page.click("[data-scrub-open]");
  await expect(page.locator("#scrub-surface [contenteditable]")).toHaveCount(0);
  await page.locator("#scrub-surface").click();
  await page.keyboard.type("this must go nowhere");
  await expect(page.locator("#scrub-surface")).not.toContainText("this must go nowhere");
});

test("scrubbing writes nothing to the record", async ({ page }) => {
  const before = await txnCount();
  await page.click("[data-scrub-open]");
  for (const _ of [0, 1, 2]) await page.keyboard.press("ArrowLeft");
  await page.click("[data-scrub-exit]");
  expect(await txnCount()).toBe(before);   // the record never learns what you looked at
});
```

- [ ] **Step 5: Run the browser gate**

Run: `pnpm --config.verifyDepsBeforeRun=false exec playwright test --project=newsprint --grep scrubber`
Expected: PASS. Use `./node_modules/.bin/playwright` if the pnpm form resolves the primary's binary.

- [ ] **Step 6: Full suite and commit**

Run: `pnpm --config.verifyDepsBeforeRun=false exec vitest run`
Expected: PASS. Compare the total against the pre-slice baseline (**246 files / 1886 tests** at
`e08f336`, re-measure before starting since `main` moves) — the delta must equal the tests this plan
added, with no silent losses.

```bash
git add tools/newsprint/web/main.ts tools/newsprint/e2e/scrubber.e2e.ts
git commit -m "feat(newsprint): wire the time machine into the surface, gated in real Chromium"
```

---

## Self-review

**Spec coverage:**

| spec section | task |
|---|---|
| § 3.1 three homes | 1, 4, 5 |
| § 3.2 `docAt` is a pure read | 1 (steps 5, 7) |
| § 3.3 cost class stated | 1 (interface docstring), 2 (step 4) |
| § 4 read-only by construction | 5 |
| § 4.1 flush / composition / presence | 6 |
| § 4.2 exit, selection not preserved | 6 |
| § 5 strip, slip, keyboard | 8 |
| § 5.0 footprint fade + threshold + reduced motion | 7 (model), 8 (CSS), 9 (wiring) |
| § 5.1 rail dimmed and labelled | 8 (CSS + notice), 9 (wiring) |
| § 6 gate 1 equivalence | 2 |
| § 6 gate 2 purity | 1 (step 5) |
| § 6 gate 3 unconstructibility | 5 (step 5), 9 (step 4) |
| § 6 gate 4 boundaries + txn count | 6, 9 (step 4) |
| § 6 gate 5 footprint fade | 7 (step 5), 8 |
| § 6 gate 6 slip on both entry paths | 8 |
| § 6 gate 7 real Chromium | 9 |

**Rulings taken before execution (Julian, 2026-08-11):**

- **Per-block fading governs, and it is a LOOKUP.** The earlier draft accepted a whole-surface fade
  because per-block looked like projection diffing. It is not: scrubbing one tick applies one
  transaction, whose ops already name what it touched, so the changed blocks are its **footprint**
  resolved through `blockSpanAt` — bounded by the ops in the range, never by the record. Task 7 now
  builds this, and the spec's § 5.0 records the cheaper mechanism. A jump whose footprint covers
  most of the visible blocks degrades to the whole-surface fade **deliberately** (at that scale
  "everything changed" is accurate); reduced motion remains no fade at all — the accessibility path,
  never the design.
- **The slip is wired, and gated at the rendered surface on BOTH entry paths.** A tested-but-
  unreachable helper is the worst green there is. Hover serves the pointer; **focus** serves the
  keyboard, because ←/→ is the primary gesture and a hover-only slip makes the keyboard user scrub
  blind. Neither gate may settle for asserting `slipTextFor`'s return value.

**Known gaps, named rather than hidden:**

- **`data-scrub-open`** (the control that *enters* scrub) is referenced in Task 9's e2e. **Ruling:
  it belongs in Task 8**, rendered beside the masthead as a button carrying that attribute, since
  Task 8 already owns the strip's chrome. Task 8's implementer builds it.
- **Three `@zettel/model` names in Task 7 are unverified** — `readingOf`, `offsetOf`'s argument
  order, and the `agent:counter` serializer (`blockLinkKey` vs `serializePositionId`; `render.ts:17`'s
  `zid` is the same format). Task 7 instructs the implementer to verify them against the tree and
  report which were used, rather than guess.

**Type consistency:** `Tick` is defined once (Task 4) and consumed by name in Task 7. `docAt`,
`logKeys`, `logTxnAt`, `debugScrubApplyCount` are declared in Tasks 1 and 3 and used with the same
signatures in Tasks 6-8. `ScrubMode.position()` returns `number | null` and Task 8's caller handles
the null with `?? 0`.
