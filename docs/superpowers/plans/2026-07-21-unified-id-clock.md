# Unified id clock — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix the mark-undo id-race by feeding edits AND undo/redo corrections from one monotonic `Allocator` per agent, so LWW-by-id reflects real-time write order.

**Architecture:** `undo`/`redo` in `@zettel/model` stop minting correction ids from an internal `nextCounter` (seeded `1_000_000`) and instead accept the caller's shared `Allocator`. The view already owns that allocator; every direct caller threads one. `attributesAt`'s existing "higher id wins" then means "latest gesture wins." No model/projection algorithm changes beyond id sourcing.

**Tech Stack:** TypeScript (strict, ESM `.js` suffixes, `@zettel/*` workspace specifiers), vitest, fast-check, pnpm workspaces, Playwright (view-dom e2e).

## Global Constraints

- No classes; `.js` import suffixes on relative imports; `@zettel/*` package specifiers; TypeScript strict.
- LWW stays agent-first, counter-second (`pidCompare`); this slice changes only the LOCAL agent's id sourcing. Remote/cross-agent convergence is untouched.
- Undo/redo corrections MUST be minted with the SAME agent as the ops they invert (`alloc.agent === h.agent`).
- The behavioral change is confined to `history.ts` id sourcing; every other edit is threading one `Allocator` argument.
- No persistence/migration (greenfield; nothing stores `nextCounter`).
- Retire the `1_000_000` id-seed as a PRODUCT mechanism (`History.nextCounter`, `emptyHistory`'s `counterStart`). Tests may seed a high stand-in allocator to preserve existing behavior where they don't re-apply ops after undo — that models "the app has already allocated up to here," not a product counter.

---

### Task 1: One monotonic allocator through `undo`/`redo` (core fix + full call-site sweep + RED→GREEN acceptance)

This is one atomic task: the signature change is cross-package, so the core edit, every call site, and the acceptance tests land together (the branch does not compile partially).

**Files:**
- Modify: `packages/model/src/history.ts` (undo/redo signatures + internal id sourcing; drop `nextCounter`/`counterStart`)
- Create: `packages/model/src/history.idclock.test.ts` (the RED→GREEN acceptance + agent guard)
- Modify (call sites): `packages/model/src/history.test.ts`, `packages/fuzz/src/undo-differential.test.ts`, `packages/fuzz/src/undo-walk.test.ts`, `packages/fuzz/src/undo-regressions.test.ts`, `packages/fuzz/src/delivery-order.test.ts`, `packages/fuzz/src/arbitraries.ts`, `packages/projection/src/projection-incremental.test.ts`, `packages/view-dom/src/mount.ts`

**Interfaces:**
- Consumes: `createAllocator(agent, start): Allocator` and `Allocator = { readonly agent: AgentId; alloc(n: number): PositionId[] }` from `@zettel/model` (`ids.ts`); `attributesAt(doc, offset)`, `addMark`/`removeMark`, `emptyHistory`, `commit`, `apply`, `tx`, `spliceAt`, `text`, `marker`, `doc`, `pid` (all existing).
- Produces: `undo(h: History, doc: Doc, alloc: Allocator): { doc; history }` and `redo(h: History, doc: Doc, alloc: Allocator): { doc; history }`; `emptyHistory(agent, opts?: { maxDepth?: number })`; `History` interface with NO `nextCounter` field.

- [ ] **Step 1: Write the failing acceptance tests** in `packages/model/src/history.idclock.test.ts`. These call the NEW signature (`undo(h, d, alloc)`); they will not compile until Step 3 — that is the RED. Two deterministic repros + one property + the agent guard:

```ts
import { test, expect } from "vitest";
import fc from "fast-check";
import {
  doc, marker, text, pid, apply, attributesAt, tx, addMark, removeMark, createAllocator,
  emptyHistory, commit, undo, redo, positionCount, type Doc, type History,
} from "./index.js";

const D = () => doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "hello"));

// One shared allocator for edits AND undo/redo — the whole point.
test("re-apply after undo: bold -> undo -> bold again takes effect", () => {
  const alloc = createAllocator("user", 1);
  let d: Doc = D(); let h: History = emptyHistory("user");
  const a1 = alloc.alloc(1)[0]!;
  const b1 = d; const t1 = tx({ origin: "user", agent: "user" }, addMark(d, 1, 6, "bold", a1, true));
  d = apply(d, t1); h = commit(h, t1, b1);
  ({ doc: d, history: h } = undo(h, d, alloc));
  expect(attributesAt(d, 1).bold).toBeUndefined();
  const a2 = alloc.alloc(1)[0]!;
  const b2 = d; const t2 = tx({ origin: "user", agent: "user" }, addMark(d, 1, 6, "bold", a2, true));
  d = apply(d, t2); h = commit(h, t2, b2);
  expect(attributesAt(d, 1).bold, "re-bold after undo must win").toBe(true);
});

test("toggle after redo: bold -> undo -> redo -> un-bold takes effect", () => {
  const alloc = createAllocator("user", 1);
  let d: Doc = D(); let h: History = emptyHistory("user");
  const a1 = alloc.alloc(1)[0]!;
  const b1 = d; const t1 = tx({ origin: "user", agent: "user" }, addMark(d, 1, 6, "bold", a1, true));
  d = apply(d, t1); h = commit(h, t1, b1);
  ({ doc: d, history: h } = undo(h, d, alloc));
  ({ doc: d, history: h } = redo(h, d, alloc));
  expect(attributesAt(d, 1).bold).toBe(true);
  const a2 = alloc.alloc(1)[0]!;
  const b2 = d; const t2 = tx({ origin: "user", agent: "user" }, removeMark(d, 1, 6, "bold", a2));
  d = apply(d, t2); h = commit(h, t2, b2);
  expect(attributesAt(d, 1).bold, "un-bold after redo must win").toBeUndefined();
});

test("agent guard: undo/redo with a foreign-agent allocator throws", () => {
  let d: Doc = D(); let h: History = emptyHistory("user");
  const a1 = pid("user", 5);
  const b1 = d; const t1 = tx({ origin: "user", agent: "user" }, addMark(d, 1, 6, "bold", a1, true));
  d = apply(d, t1); h = commit(h, t1, b1);
  expect(() => undo(h, d, createAllocator("other", 1))).toThrow();
});

// PROPERTY: a mark toggle always reflects the latest gesture, regardless of undo/redo history.
test("property: mark toggle survives arbitrary undo/redo interleaving", () => {
  fc.assert(fc.property(
    fc.array(fc.constantFrom<"toggle" | "undo" | "redo">("toggle", "toggle", "undo", "redo"), { minLength: 1, maxLength: 20 }),
    fc.array(fc.record({ lo: fc.nat({ max: 5 }), hi: fc.nat({ max: 6 }) }), { minLength: 20, maxLength: 20 }),
    (steps, ranges) => {
      const alloc = createAllocator("user", 1);
      let d: Doc = D(); let h: History = emptyHistory("user");
      let ri = 0;
      for (const step of steps) {
        if (step === "undo") ({ doc: d, history: h } = undo(h, d, alloc));
        else if (step === "redo") ({ doc: d, history: h } = redo(h, d, alloc));
        else {
          const r = ranges[ri++ % ranges.length]!;
          const lo = Math.min(r.lo, r.hi), hi = Math.max(r.lo, r.hi);
          if (hi <= lo) continue;
          // toggle by current state, like the view
          let full = true;
          for (let o = lo; o < hi; o++) if (attributesAt(d, o).bold !== true) { full = false; break; }
          const id = alloc.alloc(1)[0]!;
          const change = full ? removeMark(d, lo, hi, "bold", id) : addMark(d, lo, hi, "bold", id, true);
          const before = d; const t = tx({ origin: "user", agent: "user" }, change);
          d = apply(d, t); h = commit(h, t, before);
          // the gesture must have taken effect: every offset reflects the intended post-toggle state
          for (let o = lo; o < hi; o++) {
            expect(attributesAt(d, o).bold, `offset ${o} after ${full ? "remove" : "add"}`).toBe(full ? undefined : true);
          }
        }
      }
      return true;
    }),
    { numRuns: 3000, endOnFailure: true },
  );
});
```

- [ ] **Step 2: Run — confirm RED.** `pnpm -s test packages/model/src/history.idclock.test.ts` — expect a COMPILE error (new signature absent) or, if you stub the signature first, the two repros + property FAIL (stuck-mark). Record the failure.

- [ ] **Step 3: Core change in `history.ts`.** In `undo` (currently ~line 105): change signature to `(h: History, doc: Doc, alloc: Allocator)`. Add at the top: `if (alloc.agent !== h.agent) throw new Error("undo: allocator agent must match history agent");`. DELETE `const alloc = createAllocator(h.agent, h.nextCounter);` (line ~113) — the parameter now provides it. DELETE the `usedIds` computation (line ~123) and change the returned history to NOT advance `nextCounter` (drop `nextCounter: h.nextCounter + usedIds` from the returned object at line ~136). Apply the identical change to `redo` (line ~140: add the param + guard; delete the local `createAllocator` at line ~146; drop `usedIds` at ~150 and the `nextCounter` bump at ~159). Remove `nextCounter` from the `History` interface (line ~24) and from `emptyHistory`'s returned object + its `counterStart` option (line ~28-29). Keep `createAllocator` imported only if still used elsewhere in the file (it is not, after this — remove the import if unused; keep the `Allocator` type import). Add `import type { Allocator } from "./ids.js";`.

- [ ] **Step 4: Sweep call sites.** For EACH file below, create ONE allocator per History (same agent as `emptyHistory`, reused across all undo/redo in that scope) and pass it. Existing tests that never re-apply an op after undo may seed the allocator high (`1_000_000`) to preserve today's behavior verbatim; the shared-allocator correctness is proven by Step 1's tests.
  - `packages/model/src/history.test.ts`: after each `let h = emptyHistory("a");` add `const alloc = createAllocator("a", 1_000_000);` (import `createAllocator`); change every `undo(h, d)`→`undo(h, d, alloc)` and `redo(h, d)`→`redo(h, d, alloc)`. If any test asserts on `nextCounter`, delete that assertion (field is gone).
  - `packages/fuzz/src/undo-differential.test.ts`: inside the property, after `h = emptyHistory("me")` add `const alloc = createAllocator("me", 1_000_000);`; thread it into the four `undo`/`redo` calls (lines 54,55,57,58).
  - `packages/fuzz/src/undo-walk.test.ts`: each property has its own `emptyHistory("me")` (lines 52,142,187,233) — add a matching `const alloc = createAllocator("me", 1_000_000);` in each and thread into every `undo`/`redo` (incl. the `rh`/`rd` redo section, which shares agent "me"). The `maxDepth` test keeps `emptyHistory("me", { maxDepth })`.
  - `packages/fuzz/src/undo-regressions.test.ts`: two `emptyHistory("me")` (lines 56,101) → add `const alloc = createAllocator("me", 1_000_000);` each; thread into the `undo` calls (79,125).
  - `packages/fuzz/src/delivery-order.test.ts`: lines 100-101 and 131-132 use `commit(emptyHistory("a"/"z"), …)` then `undo(h, …)` — bind `const alloc = createAllocator("a", 1_000_000);` (matching each agent) and pass to `undo`.
  - `packages/fuzz/src/arbitraries.ts`: lines 230-231, 260-261, 285-286 (`emptyHistory(agent)` then `undo(h, …)`) — add `const alloc = createAllocator(agent, 1_000_000);` (use the same agent literal/var each spot) and pass to `undo`.
  - `packages/projection/src/projection-incremental.test.ts`: line 601 `emptyHistory("a")` → add `const alloc = createAllocator("a", 1_000_000);` (import it); line 621 `undo(h, d)`→`undo(h, d, alloc)`.
  - `packages/view-dom/src/mount.ts`: it already holds `const alloc = createAllocator(...)` (line 49) and calls `undo(history, doc)` / `redo(history, doc)` inside `doUndo`/`doRedo`. Change those to `undo(history, doc, alloc)` / `redo(history, doc, alloc)`. The `MountHandle.undo()/redo()` external wrappers are unchanged.

- [ ] **Step 5: Green.** `pnpm -s test` (ALL packages) + `pnpm -s typecheck` + `pnpm -s test:e2e` — all pass. Step 1's repros + property are GREEN; the whole existing undo suite + M3.2a mark gates + e2e unchanged-green.

- [ ] **Step 6: Commit.**
```bash
git add packages/model/src/history.ts packages/model/src/history.idclock.test.ts packages/model/src/history.test.ts packages/fuzz/src/undo-differential.test.ts packages/fuzz/src/undo-walk.test.ts packages/fuzz/src/undo-regressions.test.ts packages/fuzz/src/delivery-order.test.ts packages/fuzz/src/arbitraries.ts packages/projection/src/projection-incremental.test.ts packages/view-dom/src/mount.ts
git commit -m "fix(model): undo/redo mint correction ids from the caller's shared Allocator, not a 1e6 nextCounter — unifies the agent's id clock so LWW reflects write order (fixes mark-undo id-race)"
```

---

### Task 2: Retire `undoAllocator`

**Files:**
- Modify: `packages/model/src/mark-invert.ts` (remove `undoAllocator` if unused)
- Possibly modify: any file that imported it

- [ ] **Step 1: Find callers.** `grep -rn "undoAllocator" packages --include="*.ts" | grep -v node_modules`. It exists to seed a dominating id in a NARROWER case that the unified allocator now covers via `history.ts`.
- [ ] **Step 2: Decide + act.** If `history.ts` was the only (former) consumer and nothing else imports it, DELETE the `undoAllocator` export from `mark-invert.ts`. If another live caller exists, leave it and add a one-line comment noting it is superseded for the History path. Do NOT change `invertMarkOp` itself.
- [ ] **Step 3: Green.** `pnpm -s test packages/model` + `pnpm -s typecheck`.
- [ ] **Step 4: Commit.**
```bash
git add packages/model/src/mark-invert.ts
git commit -m "refactor(model): retire undoAllocator — the unified id clock (Task 1) subsumes its dominance guarantee"
```

---

### Task 3: Property coverage — mark units in the walk + splice-liveness analog

**Files:**
- Modify: `packages/fuzz/src/undo-walk.test.ts` (extend the walk corpus to include mark units)
- Create: `packages/fuzz/src/splice-liveness-idclock.test.ts` (the delete/undo/redo/re-delete analog)

- [ ] **Step 1: Extend the walk.** In `undo-walk.test.ts`, the `arbUnitSpec` currently inserts chars only (splice). Add mark units to the unit corpus: a unit may be an `addMark`/`removeMark` (bold/italic) over a range of the current doc, using the SAME shared allocator the walk uses for its splices and undo/redo (create `const alloc = createAllocator("me", 1)` and thread it through the applied units AND `undo`/`redo`, replacing the high seed for THIS property so a re-toggle after undo is exercised). Keep the existing walk assertions (`undo^k ≡ composed inverse` via the snapshot; `redo^j lands at k−j`); the `snapshot` used for equality MUST include per-offset `attributesAt` (not just text) so a stuck mark is caught. Run — GREEN (was the coverage gap).
- [ ] **Step 2: Splice-liveness analog.** New file: a property (or 3 deterministic cases) — delete an atom → undo → redo → delete the SAME atom again with a fresh allocator id, all sharing one `createAllocator(agent, 1)`; assert the atom is live/dead as the LATEST op dictates, and full-undo returns to base. This locks in the §3 hazard fix for splices. Run — GREEN.
- [ ] **Step 3: Green + commit.**
```bash
git add packages/fuzz/src/undo-walk.test.ts packages/fuzz/src/splice-liveness-idclock.test.ts
git commit -m "test(fuzz): undo walk includes mark units (attributesAt in the snapshot) + splice-liveness re-delete-after-undo/redo converges under the unified id clock"
```

---

### Task 4: Verdict + resolve the documented hazards

**Files:**
- Create: `docs/unified-id-clock-verdict.md`
- Modify: `docs/undo-slice-verdict.md` (§3 — mark hazard resolved), `docs/m3.2a-boolean-marks-verdict.md` (note the id-race found + fixed), the relevant ADR if one covers undo/LWW id sourcing (`docs/decisions/012-*` if present — check).

- [ ] **Step 1: Write the verdict** (`docs/unified-id-clock-verdict.md`): honest-miss framing — the root cause (two disjoint id sources under LWW-by-id), the two symptoms, why it shipped green (the walk was splice-only; no test re-toggled after undo), the fix (one monotonic allocator), the property family that now guards it (RED→GREEN evidence, real run counts), what retired (`nextCounter`/`counterStart`/`1_000_000` gap/`undoAllocator`), and any residual. Real numbers from the actual runs.
- [ ] **Step 2: Resolve §3** in `docs/undo-slice-verdict.md`: mark the "app-level `counterStart` invariant" caveat RESOLVED, pointing at this slice.
- [ ] **Step 3: Note in `docs/m3.2a-boolean-marks-verdict.md`** that the shipped marks had this latent id-race, found in a browser session and fixed here (link the verdict).
- [ ] **Step 4: Commit.**
```bash
git add docs/unified-id-clock-verdict.md docs/undo-slice-verdict.md docs/m3.2a-boolean-marks-verdict.md
git commit -m "docs(unified-id-clock): verdict + resolve undo-slice §3 and M3.2a id-race notes"
```

---

## Self-Review

- **Spec coverage:** signature change (Task 1), `nextCounter`/`counterStart` retirement (Task 1), agent guard (Task 1 Step 1/3), all call sites (Task 1 Step 4), `undoAllocator` retirement (Task 2), headline property + repros (Task 1), walk-with-marks + splice analog (Task 3), verdict + §3 resolution (Task 4). All spec sections mapped.
- **Placeholder scan:** the only conditional is Task 2 (`undoAllocator` — delete vs document), which is an explicit investigate-then-act with both branches specified — not a placeholder.
- **Type consistency:** `undo`/`redo` gain `alloc: Allocator` consistently across Task 1 Steps 1, 3, 4; `emptyHistory(agent, { maxDepth? })` used consistently; `History` has no `nextCounter` anywhere after Task 1.
