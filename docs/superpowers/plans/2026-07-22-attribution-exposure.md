# Attribution exposure Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Five thin, drift-proof attribution readers over the existing structure (`authorOf`/`authorship`/`markAuthorOf`/`addedSince`/`deleterOf`), the four pinned behaviors as gates, and a per-author-coloring demo on the paint layer.

**Architecture:** Pure `@zettel/model` readers — field reads and run/mark walks, no new machinery. The demo composes `authorship` → per-agent `class` decorations → the paint layer.

**Tech Stack:** TypeScript (strict, `.js` suffixes), `@zettel/model` + `@zettel/fuzz` + `@zettel/view-dom`, Vitest, fast-check, Playwright.

## Global Constraints

- No JS `class` keyword; `.js` suffixes; `@zettel/*`; TS strict, no `any` leak.
- No `@zettel/model` BEHAVIOR change — only additive pure readers.
- `authorOf`/`addedSince`/`deleterOf` work in FULL space (tombstones answer); `authorship` walks LIVE space.

---

### Task 1: the five readers + unit gates (Pins 1, 3, 4)

**Files:**
- Create: `packages/model/src/attribution.ts`
- Modify: `packages/model/src/index.ts` (`export * from "./attribution.js";`)
- Test: `packages/model/src/attribution.test.ts`

**Interfaces:**
- `authorOf(id: PositionId): AgentId`; `authorship(doc, from, to): readonly {from,to,agent}[]`; `markAuthorOf(doc, offset, markType): AgentId | undefined`; `addedSince(doc, agent, watermark): readonly PositionId[]`; `deleterOf(doc, id): AgentId | undefined`.

- [ ] **Step 1: Write the failing tests** — `packages/model/src/attribution.test.ts` covering the basics + Pins 1/3/4:
  - **basics:** `authorOf(pid("x",7)) === "x"`; single-author doc → `authorship` one segment; `markAuthorOf` on an unmarked offset → `undefined`; `addedSince` with watermark above all counters → `[]`; `deleterOf` of a live position → `undefined`.
  - **PIN 1 (tombstone author + deleter):** build `doc(marker(pid("A",0),"paragraph"), text(pid("A",1),"hi"))`; delete the "hi" text via a splice whose `livenessId` is `pid("B",<n>)` (agent B deletes). Then `authorOf(pid("A",1)) === "A"` (the dead still answer their AUTHOR), `isDeleted(doc, pid("A",1)) === true`, and `deleterOf(doc, pid("A",1)) === "B"`.
  - **PIN 3 (lost-LWW mark provenance):** two `add` marks of type "bold" over overlapping ranges with different `MarkOpId`s. (a) different agents: op1 id `pid("A",5)`, op2 id `pid("B",5)` — `pidCompare` → "B" wins (agent breaks the tie); `markAuthorOf` at a covered offset === "B". (b) same agent, different counter: `pid("A",3)` vs `pid("A",9)` — "A"@9 wins (counter breaks it); author === "A" and it's the higher-counter op that survives (assert by making the two ops have different `value`s or by checking `attributesAt` agrees the "A"@9 op's value won). Assert the LOSER's author is NOT reported.
  - **PIN 4 (jumping counters):** build a doc where agent "X"'s position counters JUMP — e.g. insert "ab" as X (counters 0,1), then interleave another agent's op, then insert "cd" as X at counters 50,51 (construct the runs directly with those ids). `addedSince(doc, "X", 1)` returns exactly the ids `{X,1},{X,50},{X,51}` (excludes `{X,0}` below watermark; includes the post-jump 50,51); `addedSince(doc, "X", 50)` returns `{X,50},{X,51}` only. Proves the filter is on ACTUAL ids, not an assumed-dense `[1,51]` range.

- [ ] **Step 2: Run to verify fail** — `npx vitest run packages/model/src/attribution.test.ts` → FAIL (readers missing).

- [ ] **Step 3: Implement `attribution.ts`**:

```ts
import { resolveAnchor } from "./anchor.js";
import { type Doc } from "./doc.js";
import { pidCompare, type AgentId, type PositionId } from "./ids.js";
import { type MarkOp } from "./marks.js";

// The address IS the byline: a PositionId's agent is its author, a field read
// that cannot drift (renaming is forbidden). Works on a tombstoned id — the id
// carries its author regardless of liveness. For a live offset, compose
// authorOf(positionIdAt(doc, offset)).
export const authorOf = (id: PositionId): AgentId => id.agent;

// The authorship map of a live-space range [from, to): one segment per MAXIMAL
// contiguous same-agent span. RLE run boundaries ARE authorship boundaries (a
// text run's chars share one startId.agent), so this is exact and O(runs).
export const authorship = (doc: Doc, from: number, to: number): readonly { from: number; to: number; agent: AgentId }[] => {
  const out: { from: number; to: number; agent: AgentId }[] = [];
  let off = 0;
  for (const r of doc.store.runs()) {
    if (r.deleted === true) continue; // live space
    const len = r.kind === "text" ? r.text.length : 1;
    const agent = r.kind === "text" ? r.startId.agent : r.id.agent;
    const runFrom = off;
    off += len;
    const segFrom = Math.max(runFrom, from);
    const segTo = Math.min(off, to);
    if (segFrom >= segTo) continue;
    const last = out[out.length - 1];
    if (last !== undefined && last.agent === agent && last.to === segFrom) last.to = segTo; // coalesce adjacent same-agent
    else out.push({ from: segFrom, to: segTo, agent });
  }
  return out;
};

// Who applied the winning mark of `markType` at `offset` (who bolded != who
// wrote). The IDENTICAL LWW fold as attributesAt (half-open [s,e), winner by
// pidCompare(op.id) — agent then counter), returning the surviving op's author
// iff it's an active `add` (ADR 012: under a lost tie the pidCompare-max wins).
export const markAuthorOf = (doc: Doc, offset: number, markType: string): AgentId | undefined => {
  let winner: MarkOp | undefined;
  for (const op of doc.markOps) {
    if (op.type !== markType) continue;
    const s = resolveAnchor(doc, op.start);
    const e = resolveAnchor(doc, op.end);
    if (offset < s || offset >= e) continue;
    if (winner === undefined || pidCompare(op.id, winner.id) > 0) winner = op;
  }
  return winner !== undefined && winner.action === "add" ? winner.id.agent : undefined;
};

// Every position `agent` ADDED (inserted) with counter >= watermark, in doc
// order, FULL space (a tombstoned position was still added). Counters are the
// unified Lamport clock — sparse per agent — so filter by the ACTUAL ids, never
// an assumed-dense [watermark, max] range.
export const addedSince = (doc: Doc, agent: AgentId, watermark: number): readonly PositionId[] => {
  const out: PositionId[] = [];
  for (const r of doc.store.runs()) {
    if (r.kind === "text") {
      for (let i = 0; i < r.text.length; i++) {
        const counter = r.startId.counter + i;
        if (r.startId.agent === agent && counter >= watermark) out.push({ agent, counter });
      }
    } else if (r.id.agent === agent && r.id.counter >= watermark) {
      out.push({ agent: r.id.agent, counter: r.id.counter });
    }
  }
  return out;
};

// Who tombstoned `id`, off the liveness register (ADR 006): the run owning `id`,
// if deleted, reports its livenessId.agent (the op that flipped its liveness).
// undefined for a live position, a never-deleted atom (no livenessId), or a
// foreign id.
export const deleterOf = (doc: Doc, id: PositionId): AgentId | undefined => {
  for (const r of doc.store.runs()) {
    const owns = r.kind === "text"
      ? r.startId.agent === id.agent && id.counter >= r.startId.counter && id.counter < r.startId.counter + r.text.length
      : r.id.agent === id.agent && r.id.counter === id.counter;
    if (!owns) continue;
    return r.deleted === true && r.livenessId !== undefined ? r.livenessId.agent : undefined;
  }
  return undefined; // foreign id
};
```

Export via `export * from "./attribution.js";` in `packages/model/src/index.ts`. (If `resolveAnchor`'s import path or `MarkOp`'s export differs, match the existing imports in `marks.ts`.)

- [ ] **Step 4: Run to verify pass + typecheck** — tests green; `npx vitest run packages/model` all green; `npx tsc -b` clean.

- [ ] **Step 5: Commit**

```bash
git add packages/model/src/attribution.ts packages/model/src/index.ts packages/model/src/attribution.test.ts
git commit -m "feat(model): attribution readers — authorOf/authorship/markAuthorOf/addedSince/deleterOf (tombstone author, lost-LWW provenance, jumping-counter window)"
```

---

### Task 2: PIN 2 — the `authorship`⇔`authorOf` differential (fast-check, `@zettel/fuzz`)

**Files:**
- Test: `packages/fuzz/src/authorship-differential.test.ts` (new)

- [ ] **Step 1: Write the property test.** Use `arbMultiAgentBase` (and/or apply a sequence of concurrent edits from ≥2 agents via `arbConcurrentPair`/`arbCrossPair` + `apply`/`rebase`) to build docs where runs from different authors interleave. For each generated doc `d`:
  - Compute `segs = authorship(d, 0, positionCount(d))`.
  - **Differential:** for EVERY live offset `off` in `[0, positionCount(d))`, the segment covering `off` (the one with `seg.from <= off < seg.to`) has `agent === authorOf(positionIdAt(d, off))`. (Exactly reconstructs per-position authorship — especially across run boundaries.)
  - **Structure:** segments are contiguous and non-overlapping, cover `[0, positionCount(d))` exactly (first.from===0, last.to===count, each seg.to===next.from), and NO two ADJACENT segments share an agent (maximality).
  - Give the property a generous `numRuns` (e.g. 2000) and set a per-file `vi.setConfig({ testTimeout: 30_000 })` (the fuzz-timeout convention this repo now uses).

- [ ] **Step 2: Run** — `npx vitest run packages/fuzz/src/authorship-differential.test.ts` → GREEN (2000 runs). If a counterexample surfaces (a boundary offset where the range walk disagrees with per-position `authorOf`, or a coverage/maximality violation), STOP and REPORT (that's a real `authorship` bug) — do NOT weaken. Then `npx vitest run packages/fuzz` (no regression), `npx tsc -b` clean.

- [ ] **Step 3: Commit**

```bash
git add packages/fuzz/src/authorship-differential.test.ts
git commit -m "test(fuzz): authorship(range) reconstructs per-position authorOf over the multi-agent corpus (differential, 2000 runs; contiguity/coverage/maximality)"
```

---

### Task 3: per-author-coloring demo + Playwright e2e

**Files:**
- Modify: `packages/view-dom/demo/playground.ts` + `playground.html` (a per-author decorator), `packages/view-dom/e2e/*.ts` (new e2e).

- [ ] **Step 1: Implement.** Add a per-author decorator to the playground: compute `authorship(doc, 0, positionCount(doc))` → map each segment to a `class` decoration `author-<hash-of-agent>` (a small deterministic agent→class map; e.g. `author-a`/`author-b` for the demo agents), wired via the existing `opts.decorations` provider (Task 4 of paint-decorations). Add CSS coloring `.author-*` classes distinctly in `playground.html`. (The playground can seed a doc with text from two agents, or type as the local agent to color new text.)

- [ ] **Step 2: e2e (real Chromium)** — text authored by different agents renders in different-colored `<span>`s (assert two distinct `author-*` classes present, each wrapping the right text); typing as the local agent colors the new text in that agent's `author-*` class; `escapes() === 0`. Build the two-author state via a seeded doc or by applying a remote agent's insert. Kill port 5599 first, `pnpm test:e2e`, all green. If per-author coloring mis-attributes a span (wrong agent's class on a run), REPORT (BLOCKED) — do NOT weaken.

- [ ] **Step 3: Commit**

```bash
git add packages/view-dom/demo/playground.ts packages/view-dom/demo/playground.html packages/view-dom/e2e
git commit -m "test(view-dom): e2e — per-author coloring via authorship() -> class decorations on the paint layer, 0 escapes"
```

---

### Task 4: Verdict

- [ ] **Step 1: Write** `docs/attribution-exposure-verdict.md` — the address-is-the-byline invariant (no lookup, no drift), the five readers, the four pinned behaviors (tombstone author + deleter, the authorship⇔authorOf differential, lost-LWW provenance per ADR 012, the jumping-counter window), the per-author-coloring demo on the paint layer, real test numbers, that `showDeleted` next consumes `authorOf`/`deleterOf`, and the deferrals (`@zettel/editor` wrapper, paste/op-meta provenance, attribution UI). Confirm no model behavior change.
- [ ] **Step 2: Commit** `docs(attribution-exposure): verdict`.

---

## Self-Review

- **Spec coverage:** the five readers (Task 1), Pin 1/3/4 unit gates (Task 1), Pin 2 differential (Task 2), per-author demo + e2e (Task 3), verdict (Task 4). All mapped.
- **Placeholder scan:** none — all five reader bodies are verbatim; the tests specify exact ids/counters/assertions for the pins; the fuzz differential and demo give precise invariants + "report don't weaken" instructions.
- **Type consistency:** `authorOf(id: PositionId): AgentId`; `authorship(doc, from: number, to: number): readonly {from,to,agent}[]`; `markAuthorOf(doc, offset: number, markType: string): AgentId | undefined`; `addedSince(doc, agent: AgentId, watermark: number): readonly PositionId[]`; `deleterOf(doc, id: PositionId): AgentId | undefined`. `resolveAnchor`/`pidCompare`/`MarkOp`/`positionCount`/`positionIdAt` used as they exist.
