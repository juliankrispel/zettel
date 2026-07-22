# DX Probe 3 — block links Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make a marker `PositionId` a permanent block handle: `resolveBlock(doc, handle) → {position, exact} | null`, a canonical URL-safe `serializePositionId`/`parsePositionId`, the edit-matrix guarantee tests, and a thin `@zettel/editor` userland surface — plus a mini-ADR.

**Architecture:** Pure additive functions over existing model primitives (`offsetOf`/`isDeleted`/`blockAt`). No new package; no model/projection behavior change.

**Tech Stack:** TypeScript (strict, ESM `.js` suffixes), `@zettel/model` + `@zettel/editor`, Vitest, fast-check (property tests).

## Global Constraints

- No `class` keyword anywhere. `.js` import suffixes; `@zettel/*` specifiers. TS strict; no `any` leaks.
- No `@zettel/model`/`@zettel/projection` behavior change — only additive functions.
- Base64url must be browser+node safe: `TextEncoder`/`TextDecoder` + `btoa`/`atob` (NOT Node `Buffer`), with `String.fromCharCode` applied in **chunks** (avoid arg-count limits on large inputs).
- Serialization is **canonical**: token string-equality ≡ id equality. `serialize` always emits canonical; `parse` is strict (rejects non-canonical / reserved-format / empty-agent).

---

### Task 1: `serializePositionId` / `parsePositionId` + ADR 014

**Files:**
- Modify: `packages/model/src/ids.ts` (add the two functions)
- Test: `packages/model/src/id-serialize.test.ts` (new — round-trip + canonicality property tests)
- Create: `docs/decisions/014-positionid-url-serialization.md`

**Interfaces:**
- Consumes: `type PositionId` (`ids.ts`), `pidEquals`.
- Produces: `serializePositionId(id: PositionId): string`; `parsePositionId(token: string): PositionId`.

- [ ] **Step 1: Write the failing property tests** — create `packages/model/src/id-serialize.test.ts`:

```ts
import { test, expect } from "vitest";
import fc from "fast-check";
import { serializePositionId, parsePositionId, pidEquals, type PositionId } from "./ids.js";

// Hostile agent strings: unicode, ".", ":", emoji, whitespace, empty (invalid),
// and a multi-kilobyte agent (exercises the chunked fromCharCode path).
const hostileAgent = fc.oneof(
  fc.string(),
  fc.constantFrom("a.b", "a:b", "  ", "\n\t", "😀🚀", "über", "a/b+c=d", "."),
  fc.string({ minLength: 3000, maxLength: 5000 }), // multi-KB
);
const arbId = fc.record({ agent: hostileAgent.filter((s) => s.length > 0), counter: fc.nat() });

test("round-trip: parse(serialize(id)) deep-equals id, over hostile agents", () => {
  fc.assert(fc.property(arbId, (id: PositionId) => {
    expect(pidEquals(parsePositionId(serializePositionId(id)), id)).toBe(true);
  }), { numRuns: 2000 });
});

test("canonicality: serialize(parse(token)) string-equals token (canonical form)", () => {
  fc.assert(fc.property(arbId, (id: PositionId) => {
    const t = serializePositionId(id);
    expect(serializePositionId(parsePositionId(t))).toBe(t);
  }), { numRuns: 2000 });
});

test("token equality mirrors id equality (map-key contract)", () => {
  fc.assert(fc.property(arbId, arbId, (a, b) => {
    const eq = pidEquals(a, b);
    expect(serializePositionId(a) === serializePositionId(b)).toBe(eq);
  }), { numRuns: 2000 });
});

test("serialize rejects an empty agent and a non-integer/negative counter", () => {
  expect(() => serializePositionId({ agent: "", counter: 1 })).toThrow();
  expect(() => serializePositionId({ agent: "a", counter: -1 })).toThrow();
  expect(() => serializePositionId({ agent: "a", counter: 1.5 })).toThrow();
});

test("parse rejects reserved (non-digit-start), leading-zero counter, missing dot, empty agent, non-canonical base64", () => {
  const good = serializePositionId({ agent: "user", counter: 42 });
  expect(() => parsePositionId("z" + good)).toThrow();      // non-digit start = reserved future format
  expect(() => parsePositionId("042.dXNlcg")).toThrow();    // leading-zero counter
  expect(() => parsePositionId("42dXNlcg")).toThrow();       // no dot
  const emptyAgentTok = "1." + ""; // "1."
  expect(() => parsePositionId(emptyAgentTok)).toThrow();    // empty agent
  // padded base64 is non-canonical (serialize emits unpadded):
  expect(() => parsePositionId("42.dXNlcg==")).toThrow();
});

test("digit-start canonical token round-trips a known value", () => {
  const id = { agent: "user-a1b2", counter: 42 };
  const t = serializePositionId(id);
  expect(/^[0-9]/.test(t)).toBe(true);   // digit-start = this format
  expect(t.includes(".")).toBe(true);
  expect(pidEquals(parsePositionId(t), id)).toBe(true);
});
```

- [ ] **Step 2: Run to verify fail** — `npx vitest run packages/model/src/id-serialize.test.ts` → FAIL (functions don't exist).

- [ ] **Step 3: Implement in `ids.ts`** (append):

```ts
// URL-safe, CANONICAL serialization of a PositionId (ADR 014). Format:
// `${counter}.${base64urlUnpadded(utf8(agent))}`. Canonical so token
// string-equality === id equality (tokens are map keys: backlink indexes,
// anchor caches). Digit-start identifies this format; non-digit-start tokens
// are reserved for future formats (version dispatch, no prefix today).
const toBase64Url = (s: string): string => {
  const bytes = new TextEncoder().encode(s);
  let bin = "";
  const CHUNK = 0x8000; // chunk fromCharCode to avoid arg-count limits on large agents
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const fromBase64Url = (t: string): string => {
  const b64 = t.replace(/-/g, "+").replace(/_/g, "/");
  const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
  const bin = atob(padded);
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
};

export const serializePositionId = (id: PositionId): string => {
  if (id.agent.length === 0) throw new Error("serializePositionId: empty agent id is invalid");
  if (!Number.isInteger(id.counter) || id.counter < 0) throw new Error(`serializePositionId: counter must be a non-negative integer, got ${id.counter}`);
  return `${id.counter}.${toBase64Url(id.agent)}`; // String(counter) is canonical decimal (no leading zeros)
};

export const parsePositionId = (token: string): PositionId => {
  if (!/^[0-9]/.test(token)) throw new Error(`parsePositionId: non-digit-start token is a reserved/unknown format: ${JSON.stringify(token)}`);
  const dot = token.indexOf("."); // split on the FIRST dot; base64url never contains "."
  if (dot === -1) throw new Error(`parsePositionId: missing separator in ${JSON.stringify(token)}`);
  const counterStr = token.slice(0, dot);
  const agentB64 = token.slice(dot + 1);
  if (!/^(0|[1-9][0-9]*)$/.test(counterStr)) throw new Error(`parsePositionId: non-canonical counter ${JSON.stringify(counterStr)}`);
  if (agentB64.length === 0) throw new Error("parsePositionId: empty agent segment");
  if (!/^[A-Za-z0-9_-]+$/.test(agentB64)) throw new Error(`parsePositionId: invalid base64url in agent segment`);
  const agent = fromBase64Url(agentB64);
  if (agent.length === 0) throw new Error("parsePositionId: empty agent id is invalid");
  if (toBase64Url(agent) !== agentB64) throw new Error("parsePositionId: non-canonical base64url (padding/encoding)");
  return { agent, counter: Number(counterStr) };
};
```

- [ ] **Step 4: Run to verify pass** — `npx vitest run packages/model/src/id-serialize.test.ts` → PASS. Then `npx tsc -b` → clean.

- [ ] **Step 5: Write ADR 014** — create `docs/decisions/014-positionid-url-serialization.md`: the format (`counter.base64url(agent)`, canonical: decimal-no-leading-zeros counter, single `.`, unpadded base64url); WHY canonical (token≡id equality — tokens are map keys); the digit-start version-dispatch reservation; that the **base64url-of-JSON alternative was rejected** (JSON.stringify canonicalization isn't guaranteed cross-language, which would break token≡id); the two `resolveBlock` margins (**`null` = never here; `{exact:false}` = was here, died**; **a handle names the marker, not the prose**); and one sentence that URL *context* (fragment conventions like `#b:<token>`) is app-level, out of scope — the token is the bare id.

- [ ] **Step 6: Commit**

```bash
git add packages/model/src/ids.ts packages/model/src/id-serialize.test.ts docs/decisions/014-positionid-url-serialization.md
git commit -m "feat(model): serializePositionId/parsePositionId — canonical URL-safe token (ADR 014); property-tested over hostile agents"
```

---

### Task 2: `resolveBlock` + the edit-matrix guarantee tests

**Files:**
- Create: `packages/model/src/block-link.ts` (the resolver)
- Modify: `packages/model/src/index.ts` (export `resolveBlock`)
- Test: `packages/model/src/block-link.test.ts` (the edit matrix — permanent guarantees)

**Interfaces:**
- Consumes: `offsetOf`, `isDeleted`, `type Doc`, `type PositionId`.
- Produces: `resolveBlock(doc: Doc, handle: PositionId): { position: number; exact: boolean } | null`.

- [ ] **Step 1: Write the failing edit-matrix tests** — create `packages/model/src/block-link.test.ts`. Build fixtures with SPACED ids (text runs claim `counter..counter+len-1` — never let a marker id collide with a text run's counters). Cover: text-edit-elsewhere → `{exact:true}` position tracks; `turnInto` → `{exact:true}` id stable; **split mid-block** → original marker with first half `{exact:true}`, second half a new id; **split-at-start** (characterization) → original marker heads an empty block `{exact:true}`, prose under the new marker; **merge/delete** → `{exact:false}` at the collapse point (a valid in-doc offset); **paste** (copy the subtree with fresh ids) → original `{exact:true}`, copy a different id; **concurrent** (a second agent's ops rebased/applied) → local handle unchanged; **foreign id** → `null`. Assert each precisely (the split-at-start and merge rows are characterizations — ground the actual result first with a scratch run, then pin it; if the observed split-at-start differs from "prose moves to the new marker", pin what actually happens and note it, do NOT force a wrong assertion).

  Use `materialize`/`offsetOf`/`isDeleted` to verify. Example skeleton for the merge row:
  ```ts
  // [P1 "one"][P2 "two"], handle = P2; delete P2's marker (merge P2 into P1).
  const merged = apply(d, tx({origin:"u",agent:"u",undoGroup:"g"}, spliceAt(d, offsetOf(d, P2)!, 1, [], undefined, undefined, alloc.alloc(1)[0]!)));
  expect(resolveBlock(merged, P2)).toEqual({ position: offsetOf(merged, P2), exact: false });
  expect(offsetOf(merged, P2)).not.toBeNull(); // tombstone still addressable (collapse point)
  ```

- [ ] **Step 2: Run to verify fail** — `npx vitest run packages/model/src/block-link.test.ts` → FAIL (`resolveBlock` doesn't exist).

- [ ] **Step 3: Implement `block-link.ts`**:

```ts
import { offsetOf, isDeleted, type Doc } from "./doc.js";
import type { PositionId } from "./ids.js";

// Resolve a block handle (a marker PositionId) against the current doc.
//   { exact: true }  -> the block still exists; `position` is its live offset.
//   { exact: false } -> the block WAS here and died (merge/delete); `position`
//                       is the collapse point (former offset -> inside the
//                       merged/neighbor block). Tombstone-preserved (ADR 006/013).
//   null             -> the id was NEVER in this doc (foreign/unknown handle).
// The null vs {exact:false} distinction is deliberate: dead-link UX must tell
// "gone" from "not mine". Block-level sibling of resolveAnchor (ADR 013).
export const resolveBlock = (doc: Doc, handle: PositionId): { position: number; exact: boolean } | null => {
  const at = offsetOf(doc, handle);
  if (at === null) return null;
  return { position: at, exact: !isDeleted(doc, handle) };
};
```

Export from `packages/model/src/index.ts`: add `export * from "./block-link.js";` (place it near the other doc/anchor exports).

- [ ] **Step 4: Run to verify pass + typecheck** — `npx vitest run packages/model/src/block-link.test.ts` → PASS; `npx tsc -b` → clean; `npx vitest run packages/model` → all model tests green.

- [ ] **Step 5: Commit**

```bash
git add packages/model/src/block-link.ts packages/model/src/index.ts packages/model/src/block-link.test.ts
git commit -m "feat(model): resolveBlock(doc, handle) -> {position,exact}|null + edit-matrix guarantee tests (text-edit/turnInto/split/merge/delete/paste/concurrent/foreign)"
```

---

### Task 3: `@zettel/editor` userland surface + the ~20-line probe

**Files:**
- Modify: `packages/editor/src/editor.ts` (add `blockHandleAt`, `resolveBlockHandle` to `Editor`)
- Test: `packages/editor/src/block-link.test.ts` (the userland probe)

**Interfaces:**
- Consumes: `@zettel/model` (`serializePositionId`, `resolveBlock`, `parsePositionId`, and the doc's `blockAt`), the mounted `MountHandle` (for `getDoc`).
- Produces: `Editor.blockHandleAt(offset: number): string | null`; `Editor.resolveBlockHandle(token: string): { position: number; exact: boolean } | null`.

- [ ] **Step 1: Write the failing userland probe** — create `packages/editor/src/block-link.test.ts` (jsdom): `createEditor()` → mount → build two blocks (type "one", Enter, type "two") → `const h = editor.blockHandleAt(<offset inside block 2>)` (assert it's a non-null string) → type into block 1 → `editor.resolveBlockHandle(h)` is `{exact:true}` and its position is inside block 2 → merge block 2 into block 1 (Backspace at block-2 start, or Delete at block-1 end — reuse the merge gesture) → `resolveBlockHandle(h)` is `{exact:false}`. Plus: `blockHandleAt` over an offset with no preceding marker returns `null` (construct/verify the head-block case — if the façade always seeds a leading paragraph so no such offset exists via the façade, test `blockHandleAt` against a doc built without a leading marker by loading a crafted `opts.doc`, OR document that the façade's seed makes it unreachable and test the underlying null path directly). Do NOT weaken to a trivially-true assertion — the `{exact:true}→{exact:false}` transition across a real merge is load-bearing.

- [ ] **Step 2: Run to verify fail** — `npx vitest run packages/editor/src/block-link.test.ts` → FAIL.

- [ ] **Step 3: Implement** — in `packages/editor/src/editor.ts`, add to the `Editor` interface and the returned object:

```ts
  // (interface)
  blockHandleAt(offset: number): string | null;
  resolveBlockHandle(token: string): { position: number; exact: boolean } | null;
```
```ts
  // (implementation, using need() for the mount guard and model helpers)
  blockHandleAt(offset) {
    const d = need().getDoc();
    const m = d.store.blockAt(offset);
    return m === null ? null : serializePositionId(m);
  },
  resolveBlockHandle(token) {
    return resolveBlock(need().getDoc(), parsePositionId(token));
  },
```
Import `serializePositionId`, `parsePositionId`, `resolveBlock` from `@zettel/model` at the top of `editor.ts`. (`d.store.blockAt(offset)` returns the nearest strictly-preceding marker id, or `null` — the head-block case.)

- [ ] **Step 4: Run to verify pass + full suite + typecheck** — `npx vitest run packages/editor` → green; `npx vitest run` → all green (fuzz timeouts are fixed now); `npx tsc -b` → clean.

- [ ] **Step 5: Commit**

```bash
git add packages/editor/src/editor.ts packages/editor/src/block-link.test.ts
git commit -m "feat(editor): blockHandleAt/resolveBlockHandle — URL-safe block handles survive real edits (Probe 3 userland)"
```

---

### Task 4: Verdict

**Files:**
- Create: `docs/probe3-block-links-verdict.md`

- [ ] **Step 1: Write the verdict** — a marker PositionId is a permanent block handle: `resolveBlock → {position,exact}|null` (the three-way outcome, with the null-vs-died distinction dead-link UX needs), a canonical URL-safe token (token≡id, digit-start version reservation, base64url-of-JSON rejected), the edit-matrix guarantees (text-edit/turnInto/split/split-at-start characterization/merge/delete/paste/concurrent/foreign) as permanent model invariants, the thin editor userland surface + ~20-line probe, real test numbers, and the deferrals (range links, backlinks index, dead-link UX, URL-fragment convention, Probe 2/`@zettel/react`). Note resolve reuses existing primitives (no substrate change).

- [ ] **Step 2: Commit**

```bash
git add docs/probe3-block-links-verdict.md
git commit -m "docs(probe3-block-links): verdict — marker PositionId as a permanent block handle; canonical token + edit-matrix guarantees"
```

---

## Self-Review

- **Spec coverage:** serialize/parse + ADR + property tests (Task 1), resolveBlock + edit matrix incl. split-at-start/foreign/null (Task 2), editor surface + head-block-null + userland probe (Task 3), deferrals in verdict (Task 4). All spec sections mapped.
- **Placeholder scan:** none — the serialize/parse bodies, resolveBlock, editor methods, and property tests are verbatim; the edit-matrix rows say "ground-then-pin" for the two characterization rows (split-at-start, merge) with explicit "don't force a wrong assertion" — a discipline instruction, not a placeholder.
- **Type consistency:** `serializePositionId(id): string` / `parsePositionId(token): PositionId`; `resolveBlock(doc, handle): {position,exact}|null`; `blockHandleAt(offset): string|null` / `resolveBlockHandle(token): {position,exact}|null`. `blockAt` is `doc.store.blockAt(offset): PositionId|null`. All match existing model signatures.
