# Doc serialization Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended)
> or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax.

**Goal:** A `Doc` (including islands) round-trips through `@zettel/model`'s `serialize`/`deserialize`
losslessly, byte-canonically, byte-faithfully, and with zero per-type code / zero registry dependency.

**Architecture:** `serialize(d) = canonicalJson({ v:1, ...body(d) })` where `body` recurses island slots
to `{runs, markOps}` (markOps sorted by `pidCompare`); a strict `canonicalJson` (sorted keys, throws on
non-JSON-plain) is the format engine. Both live in `@zettel/model` (DOM-free); `@zettel/editor`
re-exports. Governed by ADR 015.

**Tech Stack:** TypeScript, `@zettel/model`, `@zettel/fuzz`, vitest, fast-check.

## Global Constraints

- **Byte-faithful, no corrections:** tombstones (`deleted`/`livenessId`), the mark-op log, and emergent
  structural malformation survive verbatim. Full-space.
- **Canonical:** converged replicas serialize byte-identically; `serialize(deserialize(s)) === s`. Rules
  are ADR 015 (sorted keys UTF-16 code-unit; `markOps` sorted by `pidCompare`; sorted slot keys; numbers
  per ECMAScript; reject non-JSON-plain).
- **Strict/faithful boundary:** reject missing/unknown `v`, unknown run `kind`, run malformed for its
  kind; PRESERVE unknown island `type` and emergent tree malformation.
- **Registry-independent + DOM-free:** pure structural recursion; no registry lookup; `@zettel/model`
  stays a DOM-less tsc program.
- **Scope:** `serialize(doc)` is the document value ONLY — history is out.
- **Test runner:** `pnpm -w exec vitest run <path>` (per-pkg `test` script is a no-op). Typecheck:
  `pnpm -w exec tsc -b`.

---

### Task 1: The strict canonical stringifier

**Files:**
- Create: `packages/model/src/canonical-json.ts`
- Create: `packages/model/src/canonical-json.test.ts`
- Modify: `packages/model/src/index.ts` (add `export * from "./canonical-json.js";`)

**Interfaces:**
- Produces: `canonicalJson(value: unknown): string` — deterministic canonical JSON; throws on non-JSON-plain.

- [ ] **Step 1: Write failing tests**

```ts
import { test, expect } from "vitest";
import { canonicalJson } from "./canonical-json.js";

test("object keys are emitted in sorted (UTF-16 code-unit) order regardless of insertion order", () => {
  expect(canonicalJson({ b: 1, a: 2, Z: 3 })).toBe(canonicalJson({ a: 2, Z: 3, b: 1 }));
  expect(canonicalJson({ b: 1, a: 2 })).toBe('{"a":2,"b":1}');
});
test("arrays preserve order; nesting recurses", () => {
  expect(canonicalJson({ x: [{ b: 1, a: 2 }, 3] })).toBe('{"x":[{"a":2,"b":1},3]}');
});
test("finite numbers match ECMAScript Number->String (same as JSON for finite)", () => {
  expect(canonicalJson(1.7777777)).toBe("1.7777777");
  expect(canonicalJson(1e21)).toBe(JSON.stringify(1e21));
  expect(canonicalJson(-0)).toBe("0");
});
test("non-ASCII strings use JSON string escaping (pinned byte behaviour)", () => {
  expect(canonicalJson("café — 日本")).toBe(JSON.stringify("café — 日本"));
});
test("throws (never silently emits) on non-JSON-plain values", () => {
  expect(() => canonicalJson(NaN)).toThrow(/finite|NaN/i);
  expect(() => canonicalJson(Infinity)).toThrow(/finite/i);
  expect(() => canonicalJson(undefined)).toThrow(/JSON-plain|undefined/i);
  expect(() => canonicalJson(() => 0)).toThrow(/JSON-plain|function/i);
  expect(() => canonicalJson(new Date())).toThrow(/plain/i);
  expect(() => canonicalJson(new Map())).toThrow(/plain/i);
  expect(() => canonicalJson({ a: undefined })).toThrow(/undefined/i); // JSON.stringify would drop it silently
});
test("null-prototype dicts are allowed (plain data)", () => {
  const d = Object.create(null); d.a = 1;
  expect(canonicalJson(d)).toBe('{"a":1}');
});
```

- [ ] **Step 2: Run — verify fail** (`pnpm -w exec vitest run packages/model/src/canonical-json.test.ts`) → FAIL (module missing).

- [ ] **Step 3: Implement**

```ts
// Strict canonical JSON. Sorted object keys (UTF-16 code-unit = JS default sort), arrays preserve order,
// finite numbers via ECMAScript Number->String, and a THROW on any non-JSON-plain value so a lossy record
// is impossible by construction (ADR 015 rule 5). This is the format's engine — DOM-free, no deps.
export const canonicalJson = (value: unknown): string => {
  const out: string[] = [];
  write(value, out);
  return out.join("");
};

const write = (v: unknown, out: string[]): void => {
  if (v === null) { out.push("null"); return; }
  const t = typeof v;
  if (t === "string") { out.push(JSON.stringify(v)); return; }
  if (t === "boolean") { out.push(v ? "true" : "false"); return; }
  if (t === "number") {
    if (!Number.isFinite(v)) throw new Error(`canonicalJson: non-finite number ${String(v)}`);
    out.push(String(v)); // finite Number::toString === JSON number production
    return;
  }
  if (Array.isArray(v)) {
    out.push("[");
    for (let i = 0; i < v.length; i++) { if (i) out.push(","); write(v[i], out); }
    out.push("]");
    return;
  }
  if (t === "object") {
    const proto = Object.getPrototypeOf(v);
    if (proto !== Object.prototype && proto !== null)
      throw new Error(`canonicalJson: non-plain object (${(v as { constructor?: { name?: string } }).constructor?.name ?? "?"})`);
    const keys = Object.keys(v as object).sort(); // UTF-16 code-unit order (ADR 015 rule 1)
    out.push("{");
    let first = true;
    for (const k of keys) {
      const val = (v as Record<string, unknown>)[k];
      if (val === undefined) throw new Error(`canonicalJson: undefined value at key ${JSON.stringify(k)}`);
      if (!first) out.push(","); first = false;
      out.push(JSON.stringify(k), ":"); write(val, out);
    }
    out.push("}");
    return;
  }
  throw new Error(`canonicalJson: non-JSON-plain value of type ${t}`); // undefined, function, symbol, bigint
};
```

- [ ] **Step 4: Run — verify pass. Add the barrel export. `tsc -b` clean.**

- [ ] **Step 5: Commit** — `feat(model): strict canonical JSON stringifier (ADR 015 format engine)`

---

### Task 2: `serialize`/`deserialize` in `@zettel/model` (recursive, canonical, strict)

**Files:**
- Create: `packages/model/src/serialize.ts`
- Create: `packages/model/src/serialize.test.ts`
- Modify: `packages/model/src/index.ts` (add `export * from "./serialize.js";`)

**Interfaces:**
- Consumes: `canonicalJson` (Task 1); `sumTree` (`./sumtree.js`); `pidCompare` (`./ids.js`); `Doc`
  (`./doc.js`); `Run`, `IslandRun` (`./runs.js`); `MarkOp` (`./marks.js`).
- Produces: `serialize(d: Doc): string`, `deserialize(str: string): Doc`.

- [ ] **Step 1: Write failing tests** (core round-trips; the named-gate rows are Task 4)

**CONSTRAINT — model tests must NOT import `@zettel/projection`** (projection depends on model → a
circular workspace dep that breaks `tsc -b`; see the note atop `mark-invert.test.ts`). Compare semantics
via `store.runs()` (full-space atom identity) + `attributesAt` (effective marks per offset). Only the
`@zettel/fuzz` tests (Task 5) may use `project()`.

```ts
import { test, expect } from "vitest";
import { doc, text, marker, island, inlineObject } from "./fixtures.js";
import { pid } from "./ids.js";
import { tx, apply } from "./transaction.js";
import { addMark, attributesAt } from "./marks.js";
import { spliceAt } from "./ops.js";
import { positionCount } from "./doc.js";
import type { Doc } from "./doc.js";
import { serialize, deserialize } from "./serialize.js";

// Semantic round-trip: full-space atom identity (live+dead runs) + effective marks per offset — NOT
// markOps array-identity (that canonicalizes) and NOT projection (circular dep). Recurses island slots.
const sameDoc = (a: Doc, b: Doc): boolean => {
  const ar = [...a.store.runs()], br = [...b.store.runs()];
  if (JSON.stringify(ar.map((r) => ({ ...r, slots: undefined }))) !== JSON.stringify(br.map((r) => ({ ...r, slots: undefined })))) return false;
  const n = positionCount(a);
  if (positionCount(b) !== n) return false;
  for (let o = 0; o < n; o++) if (JSON.stringify(attributesAt(a, o)) !== JSON.stringify(attributesAt(b, o))) return false;
  // recurse island slots
  for (let i = 0; i < ar.length; i++) {
    const ra = ar[i], rb = br[i];
    if (ra.kind === "island" && rb.kind === "island")
      for (const k of Object.keys(ra.slots)) if (!sameDoc(ra.slots[k], rb.slots[k])) return false;
  }
  return true;
};

test("flat doc round-trips (semantic) and re-serialize is a byte fixpoint", () => {
  const d = doc(marker(pid("p", 0), "paragraph"), text(pid("a", 0), "hello"));
  const s = serialize(d);
  expect(serialize(deserialize(s))).toBe(s);          // byte fixpoint
  expect(sameDoc(deserialize(s), d)).toBe(true);       // semantic
});

test("island slots round-trip recursively (zero per-type code)", () => {
  const cell = doc(text(pid("a", 0), "hi"));
  const d = doc(marker(pid("p", 0), "paragraph"), island(pid("t", 0), "figure", { k: 1 }, { caption: cell }));
  const s = serialize(d);
  expect(serialize(deserialize(s))).toBe(s);
  const back = deserialize(s);
  // the nested slot Doc is reconstructed with a real store
  const isl = [...back.store.runs()].find((r) => r.kind === "island") as import("./runs.js").IslandRun;
  expect([...isl.slots.caption.store.runs()].some((r) => r.kind === "text")).toBe(true);
});

test("tombstones + livenessId survive (full-space, no corrections)", () => {
  let d = doc(text(pid("a", 0), "abc"));
  d = apply(d, tx({ origin: "e", agent: "a" }, spliceAt(d, 1, 1, undefined, undefined, undefined, pid("a", 9))));
  const back = deserialize(serialize(d));
  expect([...back.store.runs()].some((r) => r.deleted)).toBe(true); // dead atom preserved
});

test("markOps canonicalize by pidCompare but resolve identically (projection-safe)", () => {
  // build a doc whose markOps append order != pidCompare order, assert re-serialize sorts them
  // and the semantic round-trip is projection-identical.
});

test("unknown version is rejected with a clear error (strict envelope)", () => {
  const s = serialize(doc(text(pid("a", 0), "x"))).replace('"v":1', '"v":2');
  expect(() => deserialize(s)).toThrow(/version/i);
});

test("unknown run kind is rejected (closed vocabulary)", () => {
  const s = serialize(doc(text(pid("a", 0), "x"))).replace('"kind":"text"', '"kind":"bogus"');
  expect(() => deserialize(s)).toThrow(/kind/i);
});
```

- [ ] **Step 2: Run — verify fail.**

- [ ] **Step 3: Implement**

```ts
import type { Doc } from "./doc.js";
import type { Run, IslandRun } from "./runs.js";
import type { MarkOp } from "./marks.js";
import { pidCompare } from "./ids.js";
import { sumTree } from "./sumtree.js";
import { canonicalJson } from "./canonical-json.js";

const FORMAT_VERSION = 1;
const KNOWN_KINDS = new Set(["text", "marker", "island", "inline-object"]);

interface DocBody { readonly runs: readonly unknown[]; readonly markOps: readonly MarkOp[] }

const docBody = (d: Doc): DocBody => ({
  runs: [...d.store.runs()].map(runToSer),
  markOps: [...d.markOps].sort((a, b) => pidCompare(a.id, b.id)), // canonical log order
});

const runToSer = (r: Run): unknown => {
  if (r.kind !== "island") return r; // text/marker/inline-object are already plain
  const slots: Record<string, DocBody> = {};
  for (const [slotId, slotDoc] of Object.entries(r.slots)) slots[slotId] = docBody(slotDoc);
  return { ...r, slots }; // canonicalJson sorts the slot keys + prop keys
};

export const serialize = (d: Doc): string => canonicalJson({ v: FORMAT_VERSION, ...docBody(d) });

export const deserialize = (str: string): Doc => {
  const o = JSON.parse(str) as { v?: unknown } & Partial<DocBody>;
  if (o.v !== FORMAT_VERSION)
    throw new Error(`@zettel/model: unsupported doc format version ${String(o.v)} (expected ${FORMAT_VERSION})`);
  return bodyToDoc(o);
};

const bodyToDoc = (b: Partial<DocBody>): Doc => ({
  store: sumTree((b.runs ?? []).map(serToRun)),
  markOps: (b.markOps ?? []) as Doc["markOps"],
});

const serToRun = (r: unknown): Run => {
  const kind = (r as { kind?: unknown })?.kind;
  if (typeof kind !== "string" || !KNOWN_KINDS.has(kind))
    throw new Error(`@zettel/model: unknown run kind ${JSON.stringify(kind)}`);
  if (kind === "island") {
    const isl = r as IslandRun & { slots: Record<string, Partial<DocBody>> };
    const slots: Record<string, Doc> = {};
    for (const [slotId, body] of Object.entries(isl.slots)) slots[slotId] = bodyToDoc(body);
    return { ...(r as IslandRun), slots };
  }
  return r as Run; // faithful: emergent malformation preserved; per-kind field validation below if needed
};
```

Per-kind field validation depth: reject a run missing its kind's required identity field (`text`:
`startId`+`text`; `marker`/`island`/`inline-object`: `id`). Add minimal guards in `serToRun` that throw
on a structurally malformed run, but do NOT validate emergent tree properties (parents, nesting) — those
are faithful data. Keep it to identity-field presence.

- [ ] **Step 4: Run — verify pass. `tsc -b` clean (DOM-free — no DOM/Node imports).**

- [ ] **Step 5: Commit** — `feat(model): recursive canonical Doc serialize/deserialize (islands, ADR 015)`

---

### Task 3: `@zettel/editor` re-exports the model format

**Files:**
- Modify: `packages/editor/src/serialize.ts` (replace body with a re-export)
- Modify: `packages/editor/src/serialize.test.ts` (flip the throw-on-island test to a round-trip)

**Interfaces:**
- Consumes: `serialize`/`deserialize` from `@zettel/model`.

- [ ] **Step 1: Re-export**

Replace the entire body of `packages/editor/src/serialize.ts` with:
```ts
// Serialization is a model-value concern (DOM-free, registry-independent) — see @zettel/model's
// serialize.ts + ADR 015. @zettel/editor re-exports for API continuity.
export { serialize, deserialize } from "@zettel/model";
```

- [ ] **Step 2: Flip the deferral test**

In `packages/editor/src/serialize.test.ts`, replace the test asserting `serialize` THROWS on an island
run with one asserting it now ROUND-TRIPS: build the same island doc, `expect(serialize(deserialize(serialize(d)))).toBe(serialize(d))` and a semantic check. Keep the other editor serialize tests.

- [ ] **Step 3: Run editor suite + tsc**

Run: `pnpm -w exec vitest run packages/editor && pnpm -w exec tsc -b`
Expected: green. The re-export keeps `@zettel/editor`'s API (`index.ts` already re-exports from
`./serialize.js`).

- [ ] **Step 4: Commit** — `refactor(editor): re-export serialize/deserialize from @zettel/model`

---

### Task 4: Named-gate model-only tests (registry-independence, spans+marked-cell, inline-object, canonical idempotence)

**Files:**
- Create: `packages/model/src/serialize-gates.test.ts`

**Interfaces:**
- Consumes: `serialize`/`deserialize`, `island`/`inlineObject`/`doc`/`text`/`marker`, `addMark`/`tx`/`apply`.

- [ ] **Step 1: Registry-independence (model-only)** — zero registrations; a doc with an UNREGISTERED
  island type (nested slots + rich props) round-trips losslessly.

```ts
test("registry-independence: an unregistered island type round-trips losslessly (no registrations)", () => {
  const cell = doc(text(pid("a", 0), "data"));
  const d = doc(marker(pid("p", 0), "paragraph"),
    island(pid("z", 0), "totally-unregistered-widget", { a: 1, nested: { b: [1, 2] } }, { slotX: cell }));
  const s = serialize(d);
  expect(serialize(deserialize(s))).toBe(s);
  // props + slot survive verbatim
  const isl = [...deserialize(s).store.runs()].find((r) => r.kind === "island") as import("./runs.js").IslandRun;
  expect(isl.islandType).toBe("totally-unregistered-widget");
  expect(isl.props).toEqual({ a: 1, nested: { b: [1, 2] } });
});
```

- [ ] **Step 2: Table with spans + tombstoned rows + a MARKED cell** — hand-build a table-shaped island
  (rowIds/colIds/merges/deletedRows props + cell slots), one cell carrying **bold text** (a NESTED
  markOps log), round-trip + byte-fixpoint. Pins that `pidCompare` sort applies at every recursion level.

```ts
test("table with spans + tombstoned rows + a bold cell round-trips (nested markOps canonicalized)", () => {
  let cell = doc(text(pid("c", 0), "bold me"));
  cell = apply(cell, tx({ origin: "e", agent: "c" }, addMark(cell, 0, 4, "bold", pid("c", 5), true)));
  const props = { rowIds: [pid("r", 0), pid("r", 1)], colIds: [pid("k", 0)],
    deletedRows: [pid("r", 1)], merges: [{ id: pid("m", 0), anchorRow: pid("r", 0), anchorCol: pid("k", 0), rows: [pid("r", 0)], cols: [pid("k", 0)] }] };
  const d = doc(island(pid("t", 0), "table", props, { "r0:k0": cell }));
  const s = serialize(d);
  expect(serialize(deserialize(s))).toBe(s);
  // the bold survives in the rehydrated slot
  const isl = [...deserialize(s).store.runs()].find((r) => r.kind === "island") as import("./runs.js").IslandRun;
  expect(isl.slots["r0:k0"].markOps.length).toBe(1);
});
```

- [ ] **Step 3: Inline-object round-trip** — `inlineObject(pid, objectType, props)` with JSON-plain props.

- [ ] **Step 4: Canonical idempotence with the cross-runtime-risky values** — an island whose props carry
  a **float** (`aspectRatio: 1.7777777`) AND a **non-ASCII string**, plus a bold cell; assert
  `serialize(deserialize(s)) === s` and that the serialized bytes contain the exact float + escaped
  string (pinning today's byte behaviour).

- [ ] **Step 5: Fail-loud** — a doc whose island props contain `NaN` / a `Date` → `serialize` throws.

- [ ] **Step 6: Run + `tsc -b` (DOM-less program stays clean). Commit** — `test(model): serialization named-gate rows (registry-independence, spans+marked cell, inline-object, canonical idempotence)`

---

### Task 5: Fuzz gates — semantic round-trip + converged-replicas byte-identity (rule-6 discovery)

**Files:**
- Create: `packages/fuzz/src/serialize-roundtrip.test.ts`
- Create: `packages/fuzz/src/serialize-convergence.test.ts`
- (Conditional) Modify: `packages/model/src/serialize.ts` (activate ADR 015 rule 6 coalescing — ONLY if byte-identity goes red)

**Interfaces:**
- Consumes: `serialize`/`deserialize`; the existing fuzz op-generators + convergence harness (see
  `packages/fuzz/src/delivery-order.test.ts` / `table-spans-differential.test.ts` for the two-agent,
  both-rebase-orders pattern).

- [ ] **Step 1: Round-trip fuzz** — over the corpus (random splice+mark bursts, and island docs),
  `deserialize(serialize(d))` is semantically equal to `d` (full-space atoms + `project()` identical) AND
  `serialize(deserialize(serialize(d))) === serialize(d)` (byte fixpoint). Generous `numRuns`.

- [ ] **Step 2: Converged-replicas byte-identity fuzz** — generate concurrent ops from two agents; apply
  in both rebase orders → two Docs known to converge; assert `serialize(docA) === serialize(docB)`.

- [ ] **Step 3: Run — the rule-6 decision point**

Run: `pnpm -w exec vitest run packages/fuzz/src/serialize-convergence.test.ts` (several reseeded runs).
- **If GREEN:** convergence heals fragmentation identically; runs emit as-stored; ADR 015 rule 6 stays
  reserved. Note this outcome in the task report (it's a real finding — the pre-commitment did NOT fire).
- **If RED on fragmentation** (two semantically-identical docs, different run boundaries): activate ADR
  015 rule 6 — add **canonical run coalescing** to `docBody`'s run emission: merge adjacent runs that are
  same-`kind`, same-agent, consecutive-counter, same-liveness (both live, or both dead same `livenessId`).
  Re-run until green. Update ADR 015 rule 6 status from "reserved" to "active", and record in the report
  that the pre-commitment fired. Do NOT weaken the gate.

- [ ] **Step 4: Run the full model + fuzz suites + `tsc -b`. Commit** — `test(fuzz): serialization round-trip + converged-replicas byte-identity[ + rule-6 coalescing]`

---

## After all tasks
- Final whole-branch review (superpowers:requesting-code-review, most capable model) over `main..HEAD`.
- Verdict: `docs/doc-serialization-verdict.md` — confirm record-not-reading, registry-independence as a
  theorem (the model-only test), canonical byte-identity (and whether rule 6 fired), the float/non-ASCII +
  nested-log pins, DOM-freeness, and name the deferrals (history persistence; export-as-readings; JCS/v2).
  Then superpowers:finishing-a-development-branch.
