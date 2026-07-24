# Comments v2 — Reactions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add emoji reactions — a toggleable per-`(target, agent, emoji)` LWW register on the comment-thread island — reachable from the CLI (`react` verb) and rendered read-only on the rail card, with convergence/undo/serialization gates.

**Architecture:** Reactions are the spec's one genuinely new model piece and are modelled exactly like `island-table`'s liveness registers (ADR 016): a new `CommentChange` union member `react`, a new `reactions` register field on `CommentProps`, and an LWW `writeReaction` helper resolved by `pidCompare` on the writing op's id — dispatched through the frozen `op:"island"` seam with **zero core edits** (§4's "spec-stopping finding" does not fire). Because the *claiming agent is part of the key*, two agents' claims are separate registers and can never LWW-override each other. Undo rides the existing `invertChange` facet. The CLI gains a `react` verb and a `--agent` flag (reactions and links need a real acting agent, not the hardcoded `advisor/cli`). The browser shows reaction chips **read-only** on the existing rail card; the interactive picker is deferred to the Panel plan (feature 3), where per-reply targeting lives.

**Tech Stack:** TypeScript; `@zettel/model` seams (`defineIslandModel`, `pidCompare`, `pidEquals`, `Allocator`); vitest (packages); Node ≥22.18 native TS type-stripping + `node --test` / `tsx` (tools/**); esbuild (web).

## Global Constraints

- **Zero core edits.** Everything lands in `@zettel/island-comment` (`packages/island-comment/src/index.ts`), `tools/collab-proto/src/`, `tools/zettel-cli/src/index.ts`, and the seam-demo web page. `scripts/island-gates.sh` must stay green (core-island-free, reference purity).
- **`tools/**` is standalone** (outside the pnpm workspace), run via Node native type-stripping. Native strip-only mode **rejects TS parameter properties, enums, and namespaces** — use explicit fields only in `tools/**`. (`packages/island-comment` is a normal workspace package — full TS is fine there.)
- **Register shapes stay JSON-plain (ADR 015).** A `ReactionEntry` is `{ present: boolean, opId: {agent,counter}, emoji: string, target: {agent,counter}, agent: string }` — the canonical serializer handles it like any other prop; no serializer change.
- **Reaction key** = `` `${pidKey(target)}|${agent}|${emoji}` `` where `pidKey(id)` = `` `${id.agent}:${id.counter}` ``. The key is **only ever a Map key — never parsed back**, so delimiter collisions are a non-issue for correctness; the entry denormalizes `emoji`/`target`/`agent` for read-time grouping.
- **Convergence rule:** LWW by `pidCompare(opId)` **within a key only**; different claiming agents are different keys and never compete. Stale writer (`pidCompare(opId, cur.opId) <= 0`) loses → idempotent + order-independent.
- **Undo rule:** the inverse carries a **fresh** id from `alloc` (dominates by `pidCompare`), and you only undo your *own* reactions (local History is local-agent-only), so the inverse's key equals the original key (same claiming agent) and LWW resolves within it.
- **Test commands** (run from repo root unless noted):
  - Model: `./node_modules/.bin/vitest run packages/island-comment`
  - Collab/CLI: `cd tools/collab-proto && node --import tsx --test test/reactions.test.ts`
  - Island gate: `bash scripts/island-gates.sh`

---

### Task 1: CLI `--agent` flag

**Files:**
- Modify: `tools/zettel-cli/src/index.ts:21` (the `AGENT` constant) and `:193-195` (argv parsing)
- Test: `tools/collab-proto/test/reactions.test.ts` (created here; extended in later tasks)

**Interfaces:**
- Consumes: nothing.
- Produces: the acting agent for every CLI verb now comes from `--agent <id>` / `--agent=<id>` / `ZETTEL_AGENT` env / default `"advisor/cli"`. `clientFor(dir)` builds a `Client` with that agent.

- [ ] **Step 1: Write the failing test**

Create `tools/collab-proto/test/reactions.test.ts`:

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readAgent } from "../../zettel-cli/src/args.ts";

test("readAgent: --agent <id> is extracted, positionals preserved", () => {
  const { agent, rest } = readAgent(["react", "dir", "--agent", "julian", "th", "bl", "👍"]);
  assert.equal(agent, "julian");
  assert.deepEqual(rest, ["react", "dir", "th", "bl", "👍"]);
});

test("readAgent: --agent=<id> form", () => {
  const { agent, rest } = readAgent(["reply", "dir", "--agent=advisor/x", "th", "hi"]);
  assert.equal(agent, "advisor/x");
  assert.deepEqual(rest, ["reply", "dir", "th", "hi"]);
});

test("readAgent: default when absent", () => {
  const { agent, rest } = readAgent(["read", "dir"]);
  assert.equal(agent, "advisor/cli");
  assert.deepEqual(rest, ["read", "dir"]);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd tools/collab-proto && node --import tsx --test test/reactions.test.ts`
Expected: FAIL — `Cannot find module '../../zettel-cli/src/args.ts'`.

- [ ] **Step 3: Write minimal implementation**

Create `tools/zettel-cli/src/args.ts`:

```ts
// Extract the acting agent from argv without disturbing positional order. `--agent <id>` and
// `--agent=<id>` are both accepted; env `ZETTEL_AGENT` is the fallback, then the default. The
// agent flows into meta.agent, the id allocator, and the txn filename (client-core.ts), so this
// one choke point governs attribution for every verb (reactions keyed by agent, links `agent:counter`).
export const readAgent = (
  argv: readonly string[],
  fallback = process.env["ZETTEL_AGENT"] ?? "advisor/cli",
): { agent: string; rest: string[] } => {
  const rest: string[] = [];
  let agent = fallback;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--agent") { agent = argv[++i] ?? agent; continue; }
    if (a.startsWith("--agent=")) { agent = a.slice("--agent=".length); continue; }
    rest.push(a);
  }
  return { agent, rest };
};
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd tools/collab-proto && node --import tsx --test test/reactions.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Wire `readAgent` into the CLI**

In `tools/zettel-cli/src/index.ts`:
- Add near the top imports: `import { readAgent } from "./args.ts";`
- Replace the `const AGENT = "advisor/cli";` line (`:21`) with nothing (delete it); the agent is now per-invocation.
- Change `clientFor` (`:49-52`) to take the agent:

```ts
const clientFor = (dir: string, agent: string): Client => {
  const { baseJson, txns } = readDir(dir);
  return new Client(agent, baseJson, txns);
};
```

- Replace the argv parsing block (`:193-195`) with:

```ts
const { agent: AGENT, rest: argv } = readAgent(process.argv.slice(2));
const [verb, dir, ...rest] = argv;
const flags = new Set(rest.filter((a) => a.startsWith("--")));
const args = rest.filter((a) => !a.startsWith("--"));
```

- Update every `clientFor(dir)` call in the verbs to `clientFor(dir, AGENT)` (in `cmdRead`, `cmdComment`, `cmdReply`, `cmdResolve` — `:141, :148, :158, :164`). `cmdStat` does not use `clientFor`, leave it.
- Add `--agent <id>` to the `usage()` banner text (`:198-203`), e.g. a trailing line: `\n  (any verb: --agent <id>  — sets the acting agent; default advisor/cli)`.

- [ ] **Step 6: Verify the CLI still runs**

Run: `cd tools/zettel-cli && node --import tsx src/index.ts 2>&1 | head -8`
Expected: the usage banner prints (no crash), now including the `--agent` line.

- [ ] **Step 7: Commit**

```bash
git add tools/zettel-cli/src/args.ts tools/zettel-cli/src/index.ts tools/collab-proto/test/reactions.test.ts
git commit -m "feat(cli): --agent flag for per-invocation acting agent"
```

---

### Task 2: Model — the `react` change kind + LWW register

**Files:**
- Modify: `packages/island-comment/src/index.ts` (add types, reducer branch, builder, key/write helpers)
- Test: `packages/island-comment/src/reactions.test.ts` (created here)

**Interfaces:**
- Consumes: `pidCompare`, `pidEquals`, `PositionId`, `AgentId`, `Path`, `IslandChange`, `IslandRun` from `@zettel/model`.
- Produces:
  - `interface ReactionEntry { readonly present: boolean; readonly opId: PositionId; readonly emoji: string; readonly target: PositionId; readonly agent: AgentId }`
  - `CommentProps` gains `readonly reactions?: Readonly<Record<string, ReactionEntry>>`
  - `CommentChange` gains `| { readonly kind: "react"; readonly id: PositionId; readonly target: PositionId; readonly emoji: string; readonly value: boolean }`
  - `export const react = (islandId: PositionId, id: PositionId, target: PositionId, emoji: string, value: boolean, path?: Path): IslandChange`
  - `export const reactionKey = (target: PositionId, agent: AgentId, emoji: string): string`

- [ ] **Step 1: Write the failing test**

Create `packages/island-comment/src/reactions.test.ts`:

```ts
import { describe, test, expect, beforeAll } from "vitest";
import { pid, getIslandModel, apply, doc } from "@zettel/model";
import type { IslandRun, Doc, Op } from "@zettel/model";
import { commentThreadIsland, react, reactionKey, registerCommentIsland } from "./index.ts";
import type { CommentProps } from "./index.ts";

beforeAll(() => registerCommentIsland());

// Build a doc whose only run is one comment-thread island, so `apply` can route island ops to it.
const withThread = (id = pid("julian", 1)): { d: Doc; islandId: ReturnType<typeof pid> } => {
  const island = commentThreadIsland(id, { store: doc([]).store, markOps: [] });
  return { d: { store: doc([island]).store, markOps: [] }, islandId: id };
};

const propsOf = (d: Doc, islandId: ReturnType<typeof pid>): CommentProps => {
  for (const r of d.store.runs()) if (r.kind === "island") return r.props as CommentProps;
  throw new Error("no island");
};

describe("react change", () => {
  test("a toggle-on writes one present register entry keyed by (target, agent, emoji)", () => {
    const { d, islandId } = withThread();
    const opId = pid("julian", 5);
    const target = islandId; // reacting to the opening comment (target = thread id)
    const op: Op = react(islandId, opId, target, "👍", true);
    const after = apply(d, { meta: { origin: "react", agent: "julian" }, ops: [op] });
    const reg = propsOf(after, islandId).reactions!;
    const key = reactionKey(target, "julian", "👍");
    expect(reg[key]).toEqual({ present: true, opId, emoji: "👍", target, agent: "julian" });
  });
});
```

> Note: confirm the exact `apply`/transaction call shape against `packages/island-comment/src/index.test.ts` (it uses `apply` + a `{ meta, ops }` transaction). If `pid`/`doc`/`apply` are not all exported from `@zettel/model`, mirror whatever `index.test.ts` imports — it exercises the same apply path.

- [ ] **Step 2: Run test to verify it fails**

Run: `./node_modules/.bin/vitest run packages/island-comment/src/reactions.test.ts`
Expected: FAIL — `react` / `reactionKey` are not exported.

- [ ] **Step 3: Write minimal implementation**

In `packages/island-comment/src/index.ts`:

- Extend the imports (`:15-16`) to add `pidEquals` and the `AgentId` type:

```ts
import { arrayStore, defineIslandModel, pidCompare, pidEquals } from "@zettel/model";
import type { PositionId, SlotId, Doc, IslandRun, Path, IslandChange, Allocator, AgentId } from "@zettel/model";
```

- After `CommentProps` (`:28-31`) add the reaction entry type and extend `CommentProps`:

```ts
// A reaction is a toggleable claim by an agent about a seat (ADR 016 prop-taxonomy: mutable → LWW
// register). Register key = (target, claiming agent, emoji). Because the agent is IN the key, two
// agents' claims are separate registers and never LWW-override each other; only an agent's own
// toggle history competes with itself. `emoji`/`target`/`agent` are denormalized onto the entry so
// readers group chips without parsing the opaque key.
export interface ReactionEntry {
  readonly present: boolean;
  readonly opId: PositionId;
  readonly emoji: string;
  readonly target: PositionId;
  readonly agent: AgentId;
}
```

- Add `reactions` to `CommentProps`:

```ts
export interface CommentProps {
  readonly resolved?: boolean;
  readonly resolvedBy?: PositionId;
  readonly reactions?: Readonly<Record<string, ReactionEntry>>;
}
```

- Extend `CommentChange` (`:33`) into a union:

```ts
export type CommentChange =
  | { readonly kind: "setResolved"; readonly id: PositionId; readonly value: boolean }
  | { readonly kind: "react"; readonly id: PositionId; readonly target: PositionId; readonly emoji: string; readonly value: boolean };
```

- Add the key builder + LWW register write near the other helpers (after `bodyDoc`, `:46`):

```ts
// The reaction register's map key. NEVER parsed back — used only for Map identity — so delimiter
// collisions are a non-issue. Target first (as pidKey), then the claiming agent, then the emoji.
const pidKey = (id: PositionId): string => `${id.agent}:${id.counter}`;
export const reactionKey = (target: PositionId, agent: AgentId, emoji: string): string =>
  `${pidKey(target)}|${agent}|${emoji}`;

// LWW register write (ADR 016, mirrors island-table's writeLiveness): keep the entry whose opId
// wins pidCompare; a non-winning writer is stale and loses — so the same write twice, or two
// writers in either delivery order, converge on the same entry.
const writeReaction = (
  reg: Readonly<Record<string, ReactionEntry>> | undefined,
  key: string,
  entry: ReactionEntry,
): Readonly<Record<string, ReactionEntry>> => {
  const cur = (reg ?? {})[key];
  if (cur && pidCompare(entry.opId, cur.opId) <= 0) return reg ?? {}; // stale writer loses
  return { ...(reg ?? {}), [key]: entry };
};
```

- Add the `react` branch to `applyComment` (`:52-58`), before the final `return island` fallthrough. Change the early `setResolved`-only guard into a per-kind dispatch:

```ts
const applyComment = (island: IslandRun, change: unknown): IslandRun => {
  const c = change as CommentChange;
  const p = island.props as CommentProps;
  if (c.kind === "setResolved") {
    if (p.resolvedBy !== undefined && pidCompare(c.id, p.resolvedBy) <= 0) return island; // stale writer loses
    return { ...island, props: { ...p, resolved: c.value, resolvedBy: c.id } };
  }
  if (c.kind === "react") {
    const key = reactionKey(c.target, c.id.agent, c.emoji);
    const entry: ReactionEntry = { present: c.value, opId: c.id, emoji: c.emoji, target: c.target, agent: c.id.agent };
    return { ...island, props: { ...p, reactions: writeReaction(p.reactions, key, entry) } };
  }
  return island; // unknown change: identity (faithful — no throw)
};
```

- Add the `react` op builder after `setResolved` (`:73-74`):

```ts
export const react = (islandId: PositionId, id: PositionId, target: PositionId, emoji: string, value: boolean, path?: Path): IslandChange =>
  change(islandId, { kind: "react", id, target, emoji, value }, path); // touches reactions
```

- [ ] **Step 4: Run test to verify it passes**

Run: `./node_modules/.bin/vitest run packages/island-comment/src/reactions.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/island-comment/src/index.ts packages/island-comment/src/reactions.test.ts
git commit -m "feat(island-comment): react change kind + (target,agent,emoji) LWW register"
```

---

### Task 3: Model — clock-advance ids, fieldTouches, registration

**Files:**
- Modify: `packages/island-comment/src/index.ts` (`idsInCommentChange`, `idsInCommentProps`, `fieldTouches`)
- Test: `packages/island-comment/src/reactions.test.ts`

**Interfaces:**
- Consumes: Task 2's `CommentChange`/`CommentProps`/`ReactionEntry`.
- Produces: `idsInChange`/`idsInProps` now enumerate reaction ids (so `applyExternal`'s clock-advance observes them); `fieldTouches.react = ["reactions"]`.

- [ ] **Step 1: Write the failing test**

Append to `packages/island-comment/src/reactions.test.ts`:

```ts
import { getIslandModel as _facet } from "@zettel/model"; // (already imported above; illustrative)

describe("react clock-advance metadata", () => {
  test("idsInChange enumerates the op id and the target", () => {
    const facet = getIslandModel("comment-thread")!;
    const c = { kind: "react", id: pid("julian", 9), target: pid("julian", 1), emoji: "🎉", value: true };
    const ids = facet.idsInChange!(c);
    expect(ids).toContainEqual(pid("julian", 9));
    expect(ids).toContainEqual(pid("julian", 1));
  });

  test("idsInProps enumerates every reaction opId", () => {
    const facet = getIslandModel("comment-thread")!;
    const opId = pid("mira", 3);
    const props = { reactions: { k: { present: true, opId, emoji: "👍", target: pid("julian", 1), agent: "mira" } } };
    expect(facet.idsInProps!(props)).toContainEqual(opId);
  });

  test("fieldTouches declares react writes reactions", () => {
    const facet = getIslandModel("comment-thread")!;
    expect(facet.fieldTouches["react"]).toEqual(["reactions"]);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `./node_modules/.bin/vitest run packages/island-comment/src/reactions.test.ts`
Expected: FAIL — `idsInChange` returns only `[c.id]`; `fieldTouches.react` is undefined.

- [ ] **Step 3: Write minimal implementation**

In `packages/island-comment/src/index.ts`:

- Replace `idsInCommentChange` and `idsInCommentProps` (`:65-66`) with switch-based versions (the `switch` avoids the discriminated-union narrowing pitfall documented in `island-table/src/index.ts:177-196`):

```ts
const idsInCommentChange = (c: CommentChange): PositionId[] => {
  const ids: PositionId[] = [c.id];
  switch (c.kind) {
    case "react":
      ids.push(c.target); // a reference, not freshly minted — harmless to observe (advance no-ops)
      break;
    // setResolved carries no extra ids
  }
  return ids;
};

const idsInCommentProps = (props: CommentProps): PositionId[] => {
  const ids: PositionId[] = [];
  if (props.resolvedBy !== undefined) ids.push(props.resolvedBy);
  for (const e of Object.values(props.reactions ?? {})) ids.push(e.opId, e.target);
  return ids;
};
```

- In `registerCommentIsland` (`:126-132`), extend `fieldTouches`:

```ts
    fieldTouches: { setResolved: ["resolved", "resolvedBy"], react: ["reactions"] },
```

- [ ] **Step 4: Run test to verify it passes**

Run: `./node_modules/.bin/vitest run packages/island-comment/src/reactions.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/island-comment/src/index.ts packages/island-comment/src/reactions.test.ts
git commit -m "feat(island-comment): react clock-advance ids + fieldTouches"
```

---

### Task 4: Model — invert (undo) for react

**Files:**
- Modify: `packages/island-comment/src/index.ts` (`invertCommentChange`)
- Test: `packages/island-comment/src/reactions.test.ts`

**Interfaces:**
- Consumes: Task 2's `applyComment`/`react`, `Allocator`.
- Produces: `invertCommentChange` handles the `react` kind — returns a `react` change with a fresh id restoring the target key's *prior* `present` value.

- [ ] **Step 1: Write the failing test**

Append to `packages/island-comment/src/reactions.test.ts`:

```ts
import { counting } from "@zettel/model"; // an Allocator factory; confirm name against index.test.ts imports

describe("react undo", () => {
  test("invert of a toggle-on restores present:false for the same key, with a dominating id", () => {
    const facet = getIslandModel("comment-thread")!;
    const target = pid("julian", 1);
    // apply a toggle-on so the island has a present entry
    const { d, islandId } = withThread(target);
    const onId = pid("julian", 5);
    const on = react(islandId, onId, target, "👍", true);
    const afterOn = apply(d, { meta: { origin: "react", agent: "julian" }, ops: [on] });
    const island = [...afterOn.store.runs()].find((r) => r.kind === "island") as IslandRun;

    const alloc = counting("julian", 10);
    const inv = facet.invertChange!(island, (on as { change: unknown }).change, alloc) as
      { kind: "react"; id: ReturnType<typeof pid>; target: ReturnType<typeof pid>; emoji: string; value: boolean };
    expect(inv.kind).toBe("react");
    expect(inv.value).toBe(false);          // prior state was absent → false
    expect(inv.emoji).toBe("👍");
    expect(inv.target).toEqual(target);
    expect(pidCompare(inv.id, onId)).toBeGreaterThan(0); // fresh id dominates the op it reverses

    // applying the inverse toggles the chip off, register entry retained (present:false)
    const afterUndo = apply(afterOn, { meta: { origin: "undo", agent: "julian" }, ops: [react(islandId, inv.id, target, "👍", false)] });
    const reg = ([...afterUndo.store.runs()].find((r) => r.kind === "island") as IslandRun).props as CommentProps;
    expect(reg.reactions![reactionKey(target, "julian", "👍")]!.present).toBe(false);
  });
});
```

> `counting`/`pidCompare` import names: confirm against `@zettel/model`'s barrel (Task 2 already imports `pidCompare` in the module under test; the test file imports from the package). Use whatever `packages/island-comment/src/index.test.ts` and `island-table` tests use for an allocator.

- [ ] **Step 2: Run test to verify it fails**

Run: `./node_modules/.bin/vitest run packages/island-comment/src/reactions.test.ts`
Expected: FAIL — `invertCommentChange` ignores `react` and returns a `setResolved` change.

- [ ] **Step 3: Write minimal implementation**

Replace `invertCommentChange` (`:89-93`) in `packages/island-comment/src/index.ts`:

```ts
// Base-diff invert (ADR 016): restore the target's OWN prior value, not a fixed "undo" rule, so
// undoing a redundant toggle is a no-visible-change restore. The inverse carries a FRESH id (from
// `alloc`) so it dominates by pidCompare. INVARIANT: you only undo your own reactions (local
// History is local-agent-only), so `alloc.agent === c.id.agent` and the inverse's key —
// reactionKey(target, freshId.agent, emoji) — equals the original key; the LWW race resolves
// within that one register.
const invertCommentChange = (island: IslandRun, c: CommentChange, alloc: Allocator): CommentChange => {
  const freshId = alloc.alloc(1)[0]!;
  const p = island.props as CommentProps;
  if (c.kind === "react") {
    const before = p.reactions?.[reactionKey(c.target, c.id.agent, c.emoji)]?.present ?? false;
    return { kind: "react", id: freshId, target: c.target, emoji: c.emoji, value: before };
  }
  const before = p.resolved ?? false;
  return { kind: "setResolved", id: freshId, value: before };
};
```

- [ ] **Step 4: Run test to verify it passes**

Run: `./node_modules/.bin/vitest run packages/island-comment/src/reactions.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/island-comment/src/index.ts packages/island-comment/src/reactions.test.ts
git commit -m "feat(island-comment): react undo via invertChange facet"
```

---

### Task 5: Model — `summarizeReactions` read helper

**Files:**
- Modify: `packages/island-comment/src/index.ts` (export `ReactionSummary` + `summarizeReactions`)
- Test: `packages/island-comment/src/reactions.test.ts`

**Interfaces:**
- Consumes: Task 2's `CommentProps`/`ReactionEntry`, `pidEquals`.
- Produces:
  - `export interface ReactionSummary { readonly emoji: string; readonly count: number; readonly agents: readonly AgentId[] }`
  - `export const summarizeReactions = (props: CommentProps, target: PositionId): ReactionSummary[]` — present-only, grouped by emoji, `agents` sorted, chips sorted by emoji. Consumed by the CLI reader (Task 7) and the web card (Task 8).

- [ ] **Step 1: Write the failing test**

Append to `packages/island-comment/src/reactions.test.ts`:

```ts
import { summarizeReactions } from "./index.ts";
import type { ReactionSummary } from "./index.ts";

describe("summarizeReactions", () => {
  test("two agents, same emoji, same target → one chip, count 2, both agents", () => {
    const target = pid("julian", 1);
    const props: CommentProps = {
      reactions: {
        [reactionKey(target, "julian", "👍")]: { present: true, opId: pid("julian", 5), emoji: "👍", target, agent: "julian" },
        [reactionKey(target, "mira", "👍")]:   { present: true, opId: pid("mira", 2),   emoji: "👍", target, agent: "mira" },
      },
    };
    const sum = summarizeReactions(props, target);
    expect(sum).toEqual([{ emoji: "👍", count: 2, agents: ["julian", "mira"] }] satisfies ReactionSummary[]);
  });

  test("present:false entries are excluded; other targets excluded", () => {
    const t1 = pid("julian", 1), t2 = pid("julian", 2);
    const props: CommentProps = {
      reactions: {
        [reactionKey(t1, "julian", "👍")]: { present: false, opId: pid("julian", 6), emoji: "👍", target: t1, agent: "julian" },
        [reactionKey(t2, "julian", "🎉")]: { present: true,  opId: pid("julian", 7), emoji: "🎉", target: t2, agent: "julian" },
      },
    };
    expect(summarizeReactions(props, t1)).toEqual([]);
    expect(summarizeReactions(props, t2)).toEqual([{ emoji: "🎉", count: 1, agents: ["julian"] }]);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `./node_modules/.bin/vitest run packages/island-comment/src/reactions.test.ts`
Expected: FAIL — `summarizeReactions` is not exported.

- [ ] **Step 3: Write minimal implementation**

Append to `packages/island-comment/src/index.ts` (after the `react` builder is fine):

```ts
// Read model for chips: present reactions on `target`, grouped by emoji. Deterministic order
// (agents sorted, chips sorted by emoji) so CLI/web output is stable. Consumed by the CLI reader
// and the rail card.
export interface ReactionSummary {
  readonly emoji: string;
  readonly count: number;
  readonly agents: readonly AgentId[];
}

export const summarizeReactions = (props: CommentProps, target: PositionId): ReactionSummary[] => {
  const byEmoji = new Map<string, AgentId[]>();
  for (const e of Object.values(props.reactions ?? {})) {
    if (!e.present || !pidEquals(e.target, target)) continue;
    const agents = byEmoji.get(e.emoji) ?? [];
    agents.push(e.agent);
    byEmoji.set(e.emoji, agents);
  }
  return [...byEmoji.entries()]
    .map(([emoji, agents]) => ({ emoji, count: agents.length, agents: [...agents].sort() }))
    .sort((a, b) => (a.emoji < b.emoji ? -1 : a.emoji > b.emoji ? 1 : 0));
};
```

- [ ] **Step 4: Run test to verify it passes**

Run: `./node_modules/.bin/vitest run packages/island-comment/src/reactions.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/island-comment/src/index.ts packages/island-comment/src/reactions.test.ts
git commit -m "feat(island-comment): summarizeReactions read helper"
```

---

### Task 6: Model — the §6 Reactions gates (convergence, two-registers, undo, serialization)

**Files:**
- Test: `packages/island-comment/src/reactions.test.ts` (gate block)

**Interfaces:**
- Consumes: everything from Tasks 2–5, plus `serialize`/`deserialize` from `@zettel/model`.
- Produces: no new production code — this task is the acceptance gate. If a gate fails, the defect is in Tasks 2–5; fix there.

- [ ] **Step 1: Write the gate tests**

Append to `packages/island-comment/src/reactions.test.ts`:

```ts
import { serialize, deserialize } from "@zettel/model"; // confirm these are on the model barrel

// All permutations of an array (small n) — for order-independence gates.
const permutations = <T,>(xs: readonly T[]): T[][] =>
  xs.length <= 1 ? [xs.slice()] : xs.flatMap((x, i) =>
    permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p]));

const applyOps = (base: Doc, islandId: ReturnType<typeof pid>, ops: Op[]): CommentProps =>
  (([...ops.reduce((d, op) => apply(d, { meta: { origin: "react", agent: op && "agent" in op ? "x" : "x" }, ops: [op] }), base).store.runs()]
    .find((r) => r.kind === "island") as IslandRun).props) as CommentProps;

describe("§6 Reactions gates", () => {
  test("convergence: a single agent's toggle storm per key converges to the last (highest-id) toggle in every order", () => {
    const { d, islandId } = withThread();
    const target = islandId;
    // three toggles by julian on the same key, increasing counters: on(5) → off(6) → on(7)
    const ops: Op[] = [
      react(islandId, pid("julian", 5), target, "👍", true),
      react(islandId, pid("julian", 6), target, "👍", false),
      react(islandId, pid("julian", 7), target, "👍", true),
    ];
    const key = reactionKey(target, "julian", "👍");
    const finals = permutations(ops).map((perm) => applyOps(d, islandId, perm).reactions![key]);
    // every delivery order converges to the highest-id write (counter 7, present:true)
    for (const f of finals) expect(f).toEqual({ present: true, opId: pid("julian", 7), emoji: "👍", target, agent: "julian" });
  });

  test("cross-agent same-emoji → TWO registers, never one", () => {
    const { d, islandId } = withThread();
    const target = islandId;
    const ops: Op[] = [
      react(islandId, pid("julian", 5), target, "👍", true),
      react(islandId, pid("mira", 2),   target, "👍", true),
    ];
    for (const perm of permutations(ops)) {
      const reg = applyOps(d, islandId, perm).reactions!;
      expect(Object.keys(reg).sort()).toEqual([reactionKey(target, "julian", "👍"), reactionKey(target, "mira", "👍")].sort());
    }
  });

  test("react → undo → chip gone, claim still in record", () => {
    const { d, islandId } = withThread();
    const target = islandId;
    const on = react(islandId, pid("julian", 5), target, "👍", true);
    const afterOn = apply(d, { meta: { origin: "react", agent: "julian" }, ops: [on] });
    const island = [...afterOn.store.runs()].find((r) => r.kind === "island") as IslandRun;
    const facet = getIslandModel("comment-thread")!;
    const inv = facet.invertChange!(island, (on as { change: unknown }).change, counting("julian", 10)) as CommentChange;
    const afterUndo = apply(afterOn, { meta: { origin: "undo", agent: "julian" }, ops: [{ op: "island", islandId, change: inv } as Op] });
    const props = ([...afterUndo.store.runs()].find((r) => r.kind === "island") as IslandRun).props as CommentProps;
    expect(summarizeReactions(props, target)).toEqual([]);                      // chip gone
    expect(props.reactions![reactionKey(target, "julian", "👍")]).toBeTruthy(); // claim retained
  });

  test("react → serialize → deserialize round-trips byte-identically", () => {
    const { d, islandId } = withThread();
    const target = islandId;
    const afterOn = apply(d, { meta: { origin: "react", agent: "julian" }, ops: [react(islandId, pid("julian", 5), target, "🎉", true)] });
    const bytes = serialize(afterOn);
    expect(serialize(deserialize(bytes))).toEqual(bytes);
  });
});
```

> The `applyOps` helper's `meta.agent` is cosmetic for these gates (island apply routes purely on `op.islandId` + `change`). Simplify it to a fixed agent if the reduce reads awkwardly — the assertion is on the resulting register, not on meta.

- [ ] **Step 2: Run the gates**

Run: `./node_modules/.bin/vitest run packages/island-comment/src/reactions.test.ts`
Expected: PASS (all gate tests). If convergence fails, re-check `writeReaction`'s `<= 0` stale-writer guard; if the two-registers gate fails, re-check that `reactionKey` includes the claiming agent; if serialization fails, the register isn't JSON-plain (check no functions/PositionId methods leaked in).

- [ ] **Step 3: Run the full model suite + island gate (no regressions)**

Run: `./node_modules/.bin/vitest run packages/island-comment && bash scripts/island-gates.sh`
Expected: PASS — existing `index.test.ts` and `invert.test.ts` unaffected; island gate confirms zero core-island code crept in.

- [ ] **Step 4: Commit**

```bash
git add packages/island-comment/src/reactions.test.ts
git commit -m "test(island-comment): §6 reaction gates — convergence, two-registers, undo, serialize"
```

---

### Task 7: CLI — `buildReact`, `Client.react`, the `react` verb, reply handles, chip reading

**Files:**
- Modify: `tools/collab-proto/src/comments.ts` (add `buildReact`; extend `Reply`/`Thread` reads with handles + reaction summaries)
- Modify: `tools/collab-proto/src/client-core.ts` (add `react` method)
- Modify: `tools/zettel-cli/src/index.ts` (`react` verb, dispatch, `--comments` chip rendering)
- Modify: `tools/collab-proto/package.json` (`test:model` includes `test/reactions.test.ts`)
- Test: `tools/collab-proto/test/reactions.test.ts`

**Interfaces:**
- Consumes: `react`, `summarizeReactions`, `reactionKey`, `ReactionSummary`, `CommentProps` from `@zettel/island-comment`; the CLI's `AGENT` from Task 1.
- Produces:
  - `export const buildReact = (_doc: Doc, agent: AgentId, alloc: Allocator, thread: string, target: string, emoji: string, value: boolean): Transaction`
  - `Reply` gains `readonly handle: string` and `readonly reactions: readonly ReactionSummary[]`; `Thread` gains `readonly reactions: readonly ReactionSummary[]` (reactions on the opening comment, target = thread id).
  - `Client.react(thread, target, emoji, value, time?): TxnFile`
  - CLI verb `react <dir> <thread> <block> <emoji> [--off]` (`block === thread` targets the opening comment).

- [ ] **Step 1: Write the failing test**

Append to `tools/collab-proto/test/reactions.test.ts`:

```ts
import { Client } from "../src/client-core.ts";
import { readThreads } from "../src/comments.ts";
import { registerCommentIsland } from "@zettel/island-comment";
import { importMarkdown } from "../../md-import/src/index.ts";

registerCommentIsland();

const seededDir = () => {
  const base = importMarkdown("Hello world paragraph here.\n", "import/md");
  return new Client("julian", base, []);
};

test("Client.react on the opening comment surfaces a chip via readThreads", () => {
  const c = seededDir();
  // comment the first block, then react to the opening comment (target = thread handle)
  const range = { from: 1, to: 6 }; // 'Hello' — offsets depend on the seed; compute from c.doc in practice
  const { handle } = c.comment(range.from, range.to, 1000);
  c.react(handle, handle, "👍", true, 1001);
  const t = readThreads(c.doc).find((x) => x.handle === handle)!;
  assert.equal(t.reactions.length, 1);
  assert.equal(t.reactions[0]!.emoji, "👍");
  assert.equal(t.reactions[0]!.count, 1);
});

test("react --off toggles the chip away", () => {
  const c = seededDir();
  const { handle } = c.comment(1, 6, 1000);
  c.react(handle, handle, "👍", true, 1001);
  c.react(handle, handle, "👍", false, 1002);
  const t = readThreads(c.doc).find((x) => x.handle === handle)!;
  assert.equal(t.reactions.length, 0);
});
```

> The `range` offsets are illustrative — in the test, derive a real in-block range from `c.doc` (e.g. reuse the `blockRange` approach or pick offsets inside the seeded paragraph). Keep the seed tiny and deterministic.

- [ ] **Step 2: Run test to verify it fails**

Run: `cd tools/collab-proto && node --import tsx --test test/reactions.test.ts`
Expected: FAIL — `Client.react` is not a function; `Thread.reactions` undefined.

- [ ] **Step 3: Implement `buildReact` + reads in `comments.ts`**

In `tools/collab-proto/src/comments.ts`:
- Extend the island-comment import (`:6`):

```ts
import { commentThreadIsland, setResolved, react, summarizeReactions } from "@zettel/island-comment";
import type { CommentProps, ReactionSummary } from "@zettel/island-comment";
```

- Add `buildReact` after `buildResolve` (`:63-64`):

```ts
// React to a target (the thread's opening comment, target = thread id; or a reply block, target =
// that block's marker id). One island op on the thread. `value=false` retracts (toggle off).
export const buildReact = (
  _doc: Doc, agent: AgentId, alloc: Allocator, thread: string, target: string, emoji: string, value: boolean,
): Transaction =>
  tx(meta("react", agent), react(parsePositionId(thread), alloc.alloc(1)[0]!, parsePositionId(target), emoji, value));
```

- Extend `Reply` and `Thread` (`:68-75`):

```ts
export interface Reply {
  readonly author: AgentId;
  readonly handle: string;                        // the reply block marker's serialized id (react target)
  readonly text: string;
  readonly reactions: readonly ReactionSummary[];
}
export interface Thread {
  readonly handle: string;
  readonly resolved: boolean;
  readonly replies: readonly Reply[];
  readonly reactions: readonly ReactionSummary[]; // reactions on the opening comment (target = thread id)
  readonly anchor: { readonly from: number; readonly to: number } | null;
  readonly anchorText: string;
}
```

- In `readThreads` (`:80-100`), pass the island props to the reply reader and summarize the opening-comment reactions. Replace the `out.push(...)` line and the `readReplies` call:

```ts
    const props = r.props as CommentProps;
    out.push({
      handle,
      resolved: props.resolved === true,
      replies: readReplies(r.slots["body"], props),
      reactions: summarizeReactions(props, r.id),   // target = thread island id
      anchor,
      anchorText,
    });
```

- Update `readReplies` (`:109-120`) to emit a per-reply `handle` (the reply block marker's id) and its reaction summary. The marker's `PositionId` is the reply handle; summarize reactions targeting it:

```ts
const readReplies = (body: Doc | undefined, props: CommentProps): Reply[] => {
  if (!body) return [];
  const replies: Reply[] = [];
  let current: { author: AgentId; markerId: PositionId; text: string } | null = null;
  const flush = () => {
    if (!current) return;
    replies.push({
      author: current.author,
      handle: serializePositionId(current.markerId),
      text: current.text,
      reactions: summarizeReactions(props, current.markerId),
    });
  };
  for (const r of body.store.runs()) {
    if (r.deleted) continue;
    if (r.kind === "marker") { flush(); current = { author: r.id.agent, markerId: r.id, text: "" }; continue; }
    if (r.kind === "text" && current) current.text += r.text;
  }
  flush();
  return replies;
};
```

- [ ] **Step 4: Implement `Client.react`**

In `tools/collab-proto/src/client-core.ts`:
- Add `buildReact` to the `comments.ts` import at the top of the file (find the existing `import { buildComment, buildReply, buildResolve, ... }` and add `buildReact`).
- Add the method after `resolve` (`:194-196`):

```ts
  react(thread: string, target: string, emoji: string, value: boolean, time?: number): TxnFile {
    return this.commit((doc, alloc) => ({ txn: buildReact(doc, this.agent, alloc, thread, target, emoji, value), extra: null }), time).file;
  }
```

- [ ] **Step 5: Add the `react` verb to the CLI**

In `tools/zettel-cli/src/index.ts`:
- Add the verb function near `cmdResolve` (`:163-167`):

```ts
const cmdReact = (dir: string, thread: string, target: string, emoji: string, off: boolean): void => {
  const c = clientFor(dir, AGENT);
  writeTxn(dir, c.react(thread, target, emoji, !off, Date.now()));
  console.log(`${off ? "unreacted" : "reacted"} ${emoji} on ${target}`);
};
```

- Add to the dispatch chain (`:207-214`), after the `resolve` branch:

```ts
  else if (verb === "react") { if (!args[0] || !args[1] || !args[2]) usage(); else cmdReact(dir, args[0], args[1], args[2], flags.has("--off")); }
```

- Add to `usage()` (`:198-203`):

```
  zettel react   <dir> <thread> <block> <emoji> [--off]   (block == thread reacts to the opening comment)
```

- Render chips in `commentsText` (`:102-112`) so `zettel read --comments` shows reactions. Replace the map body:

```ts
const chip = (rs: readonly ReactionSummary[]): string => rs.length ? "  " + rs.map((r) => `${r.emoji}${r.count}`).join(" ") : "";
const commentsText = (doc: Doc): string => {
  const threads = readThreads(doc);
  if (threads.length === 0) return "(no comments)";
  return threads
    .map((t) => {
      const head = `● ${t.resolved ? "[resolved] " : ""}“${t.anchorText || "(deleted)"}”  ${t.handle}${chip(t.reactions)}`;
      const replies = t.replies.map((r) => `    ${r.author}: ${r.text}${chip(r.reactions)}   [${r.handle}]`).join("\n");
      return replies ? `${head}\n${replies}` : head;
    })
    .join("\n\n");
};
```

- Add the `ReactionSummary` type import to the CLI's `@zettel/island-comment` usage. At the top, alongside `import { registerCommentIsland } from "@zettel/island-comment";` add:

```ts
import type { ReactionSummary } from "@zettel/island-comment";
```

- [ ] **Step 6: Wire the test file into the collab-proto test script**

In `tools/collab-proto/package.json`, extend `test:model` to include the new file:

```json
"test:model": "node --import tsx --test test/txn-io.test.ts test/collab.test.ts test/gates.test.ts test/resolved-reading.test.ts test/undo.test.ts test/reactions.test.ts",
```

- [ ] **Step 7: Run tests to verify they pass**

Run: `cd tools/collab-proto && node --import tsx --test test/reactions.test.ts`
Expected: PASS. Then the whole tools suite: `cd tools/collab-proto && npm test` — Expected: PASS (no regressions in layout/txn-io/collab/gates/resolved-reading/undo).

- [ ] **Step 8: Smoke-test the actual CLI binary end-to-end**

```bash
cd tools/collab-proto && npm run seed && cp -r demo /tmp/react-smoke && mkdir -p /tmp/react-smoke/txns && mv /tmp/react-smoke/base.json /tmp/react-smoke/ 2>/dev/null; \
node ../zettel-cli/src/index.ts read /tmp/react-smoke --comments
```

Then, using a real block handle from `read --authors`/`--comments` output, exercise the round trip (substitute `<blk>`/`<thread>` with printed handles):

```bash
node tools/zettel-cli/src/index.ts comment /tmp/react-smoke <blk> "first note" --agent julian
node tools/zettel-cli/src/index.ts react   /tmp/react-smoke <thread> <thread> 👍 --agent mira
node tools/zettel-cli/src/index.ts read     /tmp/react-smoke --comments
```

Expected: the final `read --comments` shows the thread head with a `👍1` chip; `git status` in `/tmp/react-smoke` (if it were a repo) would show only added txn files. Confirm the reaction txn filename is `mira.<range>.json` (attribution flowed from `--agent`).

- [ ] **Step 9: Commit**

```bash
git add tools/collab-proto/src/comments.ts tools/collab-proto/src/client-core.ts tools/zettel-cli/src/index.ts tools/collab-proto/package.json tools/collab-proto/test/reactions.test.ts
git commit -m "feat(cli): react verb + reply handles + reaction chips in read --comments"
```

---

### Task 8: Web — read-only reaction chips on the rail card (seam-demo)

**Files:**
- Modify: `tools/collab-proto/web/seam-demo.ts` (card rendering — append a chip row from `summarizeReactions`)
- Modify: `tools/collab-proto/web/seam-demo.html` (chip CSS)

**Interfaces:**
- Consumes: `readThreads` (already used by the seam-demo rail) now carries `Thread.reactions`; `ReactionSummary`.
- Produces: reaction chips rendered on each open thread's rail card. **Read-only** — the interactive picker (write) is deferred to the Panel plan (feature 3), where per-reply targeting exists. The end-to-end write path for feature 1 is the CLI (`react` verb) integrated over the butler.

- [ ] **Step 1: Locate the card builder**

Read `tools/collab-proto/web/seam-demo.ts` around `renderRail`/`buildCard` (~`:268-293`). Confirm each card is built from a `Thread` (via `readThreads(editor.doc)`), and note where the card's inner HTML is assembled.

- [ ] **Step 2: Add a chip row to the card**

In the card builder, after the existing anchor/reply-count content, append a chip row when `thread.reactions.length > 0`:

```ts
// Reaction chips (read-only in this slice; the interactive picker lands with the panel).
if (thread.reactions.length > 0) {
  const chips = document.createElement("div");
  chips.className = "chips";
  for (const r of thread.reactions) {
    const chip = document.createElement("span");
    chip.className = "chip";
    chip.title = r.agents.join(", ");
    chip.textContent = `${r.emoji} ${r.count}`;
    chips.appendChild(chip);
  }
  card.appendChild(chips);
}
```

(Match the exact local variable name for the card element used in the surrounding code.)

- [ ] **Step 3: Add chip CSS**

In `tools/collab-proto/web/seam-demo.html`, add to the `<style>` block:

```css
.chips { display: flex; gap: 4px; margin-top: 6px; flex-wrap: wrap; }
.chip { font-size: 12px; line-height: 1; padding: 2px 6px; border: 1px solid #ccc; border-radius: 10px; background: #f6f6f6; cursor: default; }
```

- [ ] **Step 4: Build the bundle and verify no build error**

Run: `cd tools/collab-proto && node web/build.mjs`
Expected: both bundles build; no esbuild error. (This slice's browser piece is read-only, so no runtime interaction test is required here; the model/CLI gates already prove correctness. Visual confirmation happens against the butler when the panel lands.)

- [ ] **Step 5: Commit**

```bash
git add tools/collab-proto/web/seam-demo.ts tools/collab-proto/web/seam-demo.html
git commit -m "feat(web): read-only reaction chips on the seam-demo rail card"
```

---

## Self-Review

**Spec coverage (§4 Reactions + §6 Reactions gates):**
- Op shape `{kind:"react", target, emoji, value}`, id-carrying → Task 2. ✅
- Register key `(target, claiming agent, emoji)`; LWW by pidCompare within a key → Task 2 (`reactionKey`, `writeReaction`). ✅
- Agents never LWW-override each other (agent in the key) → Task 2 + gate in Task 6. ✅
- Targets = any block handle (each reply) + the opening comment → Task 7 (`Reply.handle`, thread-id target). ✅
- Toggle = new claim; undo = inverse claim → Task 4 + gate in Task 6. ✅
- Concurrent same-emoji two agents → two registers, never merged → Task 6 gate. ✅
- CLI `react <dir> <thread> <block> <emoji> [--off]` → Task 7. ✅
- Chips UI → Task 8 (read-only this slice; picker → feature 3, noted). ✅
- Pin (vocabulary): `react` lands in `@zettel/island-comment`, zero core edits, same way as `setResolved` → Tasks 2–5 + island-gate in Task 6. No core op-vocabulary extension needed (not a spec-stopper). ✅
- §6 gates: fuzz/permutation convergence, cross-agent two-registers, react→undo→chip gone (claims retained), serialize round-trip → Task 6. ✅
- `--agent` decision (accepted) → Task 1. ✅

**Placeholder scan:** No "TBD"/"add error handling"/"similar to Task N". Two illustrative-value notes (test id-import names in Task 2/4; seed offsets in Task 7) are flagged inline with how to resolve them against existing sibling tests — not silent gaps.

**Type consistency:** `reactionKey`/`ReactionEntry`/`ReactionSummary`/`summarizeReactions`/`react`/`buildReact`/`Client.react` names are used identically across tasks. `Reply.handle`/`Thread.reactions` introduced in Task 7 and consumed in Task 8. `AGENT`/`clientFor(dir, agent)` signature change from Task 1 is threaded through Task 7's `cmdReact`.

---

## Roadmap — the remaining three feature plans

This is plan **1 of 4** (feature-by-feature slicing, accepted). Each subsequent plan is written when its predecessor lands (so it references real, merged code, not projected code):

2. **Deletion & three states** — delete-reply = body-slot splice; delete-thread = one txn `[splice-delete the island run w/ livenessId, removeMark the anchor]`, undo = inverse txn; open/resolved/deleted kept distinct; `showDeleted` reading struck-through in the deleter's colour on the collab surface (reads `island.deleted` at the `readThreads` layer — core `showDeleted` projection reveals text only). CLI + rail rendering. **Pin:** the "Retract" vs "Delete" naming, decided in the demo.
3. **Panel + rich text** — an adjustable-width side panel on the seam-demo page (UI state = module-level `let`, never record); the composer = a second `createEditor()` mount on the thread's `body` slot (own `TxnLoop`/`History`/`Allocator`); bold/italic/code/links/paragraphs; `applyExternal` mid-composition preserves composer selection; CLI `reply` accepts markdown (port the md-import inline emission over the live model runtime); cross-modal equivalence gate. The **interactive reaction picker** (deferred from Task 8) lands here with per-reply targeting.
4. **Links & addressing** — a new human-facing address grammar `<record>#thread=<agent>:<counter>` layered at the CLI/URL boundary (the on-disk `serializePositionId` handle stays untouched); browser deep-link opens the panel + pins the highlight; CLI `thread <id> [--brief]`; deleted thread resolves under `showDeleted` (honest 410). Depends on the panel (feature 3) existing for the deep-link.
