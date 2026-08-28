# Kasten Identity (Slice 3) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Records that prove themselves — `tv:1` signed transactions, a founder-rooted membership chain inside the record, order-free verification with quarantine on read and refusal at the door, Kasten signing at the door with a per-seat keystore.

**Architecture:** A new identity leaf in `@zettel/collaboration` owns the `tv:1` envelope (extending `txn-io`), Ed25519 signing/verification against file bytes, and the reachability fixpoint + signedness trichotomy; `loadDoc` folds classification in so every reader gets quarantine free. CLI-side: a keystore, signed births in `custody`, transparent signing in the MCP write tools plus a `zettel_grant` tool, a `tv:0`-into-signed-record refusal at the `writeTxn` choke point, and an injected accept-hook for `POST /txn` (the `custody`/`mcp`/`seatFor` seam — butler stays zero-dependency).

**Tech Stack:** Node ≥22.18, `node:crypto` Ed25519 (no new dependencies anywhere), vitest for `packages/*`, `node --import tsx --test` for the CLI, plain `node --test` for the butler.

**Spec:** `docs/superpowers/specs/2026-08-28-kasten-identity-design.md` and `docs/decisions/027-signed-transactions-tv1.md` — reviewed as one; the ADR is normative for the envelope, the spec for the fold and the rules. Read both before any task.

## Global Constraints

- **Worktree:** `.worktrees/kasten-identity-spec`, branch `cc/kasten-identity-spec`. Never run pnpm/npm. Shell trap: `cd X; cmd`, never `cd X && cmd`.
- **Test commands** (the only ones): packages — from the worktree root, `npx vitest run packages/collaboration/src/<file>.test.ts` (full: `npx vitest run packages/collaboration`); CLI — `cd tools/zettel-cli; node --import tsx --test test/*.test.ts` (baseline 1115/1115); butler — `cd tools/butler; node --test test/*.test.ts` PLAIN node (baseline 171/171; butler tests may not value-import anything reaching `@zettel/*`).
- **Order-free law (spec §3):** no verification step may consult arrival order, directory order, or wall clock — validity is a function of the txn SET. Every task touching the fold carries a shuffled-arrival gate.
- **The three signedness cases (spec §2)** are exhaustive and exact: (1) canonically-first txn is a chain-valid founding self-grant → signed; (2) canonically-first is `tv:1` but not that → EVERYTHING withheld with the denial storm; (3) canonically-first is `tv:0` → unsigned, `tv:1` files skip with the named receipt, `tv:0` behavior byte-identical.
- **Grant rules (spec §3a):** rank rule binds every granter EXCEPT the founder (strict string-below for non-founders; founder unrestricted); one seat one key, conflicts resolved by canonical order (first wins); self-grants only at birth; `grant.keys` length exactly 1.
- **Fixed point (ADR 027):** signature covers canonical envelope with `sig` ABSENT; for signed records the canonical signed form IS the stored form; verification always reads FILE bytes; canonicalization idempotent byte-for-byte.
- **Public key encoding, everywhere:** base64url of the SPKI DER (`createPublicKey(...).export({ type: "spki", format: "der" })`). One encoding, no alternatives.
- **`tv:0` untouched:** every existing test stays green unmodified; unsigned records byte-identical forever.
- **Refusals are sentences; quarantine reasons name the failed rule and the file.** Wall-clock only in `meta`.
- **Butler zero-dependency law:** `tools/butler/src/*` gains no `@zettel/*` imports; new behavior arrives injected via `ServeOptions`/`RecordOptions` with `import type` only.
- **Version/changelog:** the slice ships as one MINOR bump of `tools/zettel-cli` (0.41.0 → 0.42.0 at plan time; bump minor from whatever the manifest holds) with a changelog entry, in the same commit as the first user-visible surface (Task 5), extended by later tasks. `PROTOCOL_VERSION` bumps once (Task 7) with a dated comment.
- **Git:** explicit paths only; never `git add -A`. Untracked `*.zettel` dirs are other sessions' records. Commit messages end with `Claude-Session: https://claude.ai/code/session_01UbrybJALsK6UeshuvxYB6s`.

---

### Task 0 (setup, controller): worktree toolchain

Same recipe as prior slices: symlink root `node_modules` to the primary's, `cp -R -P` per-package `node_modules`, force-relink every `@zettel/*` per-package entry to THIS worktree's `packages/*`, verify with `realpath` that `tools/zettel-cli/node_modules/@zettel/collaboration` and `packages/collaboration/node_modules/@zettel/model` resolve inside the worktree. Baseline all three suites (vitest `packages/collaboration`, CLI 1115/1115, butler 171/171) and record counts. No commit.

---

### Task 1: The `tv:1` envelope and the signature (identity core, part 1)

**Files:**
- Create: `packages/collaboration/src/identity.ts`
- Modify: `packages/collaboration/src/txn-io.ts` (tv-tolerant parse), `packages/collaboration/src/index.ts` (barrel export)
- Test: `packages/collaboration/src/identity.test.ts`

**Interfaces:**
- Consumes: `txn-io.ts`'s `TxnEnvelope`, `txnToJson`, `txnFromJson`, `canonicalJson` (via model).
- Produces (later tasks import these exact names from `@zettel/collaboration`):

```ts
export interface Grant { readonly seat: string; readonly keys: readonly string[] }
export interface TxnEnvelopeV1 extends Omit<TxnEnvelope, "tv"> {
  readonly tv: 1;
  readonly key: string;            // signer pubkey, spki-der-b64url
  readonly grant?: Grant;
  readonly sig?: string;           // absent only pre-signing
}
export const txnToJsonV1: (env: Omit<TxnEnvelopeV1, "tv">) => string;   // canonical; sig included iff present
export const parseAnyTxn: (json: string) => TxnEnvelope | TxnEnvelopeV1; // tv-discriminated; throws on other tv
export const mintKeypair: () => { publicKey: string; privateKeyPem: string };  // test + keystore use
export const signTxnFile: (file: { name: string; json: string }, opts: { key: string; grant?: Grant }, signWith: string /* privateKeyPem */) => { name: string; json: string };
export const verifySignature: (fileJson: string) => { ok: true; env: TxnEnvelopeV1 } | { ok: false; reason: string };
```

- [ ] **Step 1: Write the failing tests**

Create `packages/collaboration/src/identity.test.ts`:

```ts
import { expect, test } from "vitest";
import { Client } from "./client-core.js";
import { serialize, doc as emptyDocOf } from "@zettel/model";
import {
  mintKeypair, parseAnyTxn, signTxnFile, txnToJsonV1, verifySignature,
} from "./identity.js";

const base = serialize(emptyDocOf());
const someTxn = () => new Client("julian", base).birth("test/identity", 0);

test("signTxnFile upgrades tv:0 to a signed tv:1 whose signature verifies against the produced bytes", () => {
  const { publicKey, privateKeyPem } = mintKeypair();
  const signed = signTxnFile(someTxn(), { key: publicKey }, privateKeyPem);
  const back = verifySignature(signed.json);
  expect(back.ok).toBe(true);
  if (back.ok) {
    expect(back.env.tv).toBe(1);
    expect(back.env.key).toBe(publicKey);
    expect(back.env.agent).toBe("julian");
  }
});

test("the canonical signed form is idempotent — re-serializing the parsed envelope is byte-identical (ADR 027 gate 1)", () => {
  const { publicKey, privateKeyPem } = mintKeypair();
  const signed = signTxnFile(someTxn(), { key: publicKey, grant: { seat: "julian", keys: [publicKey] } }, privateKeyPem);
  const env = parseAnyTxn(signed.json);
  expect(env.tv).toBe(1);
  const again = txnToJsonV1(env as never);
  expect(again).toBe(signed.json);
});

test("one flipped byte in the stored form fails verification with a sentence", () => {
  const { publicKey, privateKeyPem } = mintKeypair();
  const signed = signTxnFile(someTxn(), { key: publicKey }, privateKeyPem);
  const tampered = signed.json.replace("\"seq\":", "\"seq\": 9, \"x\":"); // any byte change works; keep it valid JSON
  const back = verifySignature(tampered);
  expect(back.ok).toBe(false);
  if (!back.ok) expect(back.reason).toMatch(/signature/i);
});

test("a signature under a DIFFERENT key fails, naming the rule", () => {
  const a = mintKeypair(); const b = mintKeypair();
  const signed = signTxnFile(someTxn(), { key: a.publicKey }, b.privateKeyPem); // claims a, signed by b
  const back = verifySignature(signed.json);
  expect(back.ok).toBe(false);
});

test("parseAnyTxn still parses tv:0 unchanged, and refuses tv:2 with a sentence", () => {
  const t = someTxn();
  const env = parseAnyTxn(t.json);
  expect(env.tv).toBe(0);
  expect(() => parseAnyTxn(t.json.replace("\"tv\": 0", "\"tv\": 2"))).toThrow(/tv/);
});

test("grant.keys must be a list — length is the caller's rule, the format carries a list (ADR 027)", () => {
  const { publicKey, privateKeyPem } = mintKeypair();
  const signed = signTxnFile(someTxn(), { key: publicKey, grant: { seat: "nik", keys: [publicKey] } }, privateKeyPem);
  const env = parseAnyTxn(signed.json) as { grant?: { keys: readonly string[] } };
  expect(Array.isArray(env.grant?.keys)).toBe(true);
});
```

(Note the tamper test replaces a key that stays inside valid JSON — verifySignature must fail on SIGNATURE, not on parse. If `canonicalJson` renders `"seq":` without a space, adjust the needle to the actual bytes — inspect one produced `signed.json` first; the assertion's substance is one-changed-byte-fails.)

- [ ] **Step 2: Run to verify failure**

Run from the worktree root: `npx vitest run packages/collaboration/src/identity.test.ts`
Expected: FAIL — module `./identity.js` not found.

- [ ] **Step 3: Implement**

1. In `txn-io.ts`: keep `txnFromJson` exactly as is (tv:0 only — its existing callers' contract). Export the previously-private field validators if helpful, or simply have identity.ts re-validate. No behavior change to tv:0.

2. Create `packages/collaboration/src/identity.ts`:

```ts
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign as edSign, verify as edVerify } from "node:crypto";
import { canonicalJson } from "@zettel/model";
import { txnFromJson, type TxnEnvelope, type TxnMeta } from "./txn-io.ts";

// THE tv:1 ENVELOPE (ADR 027). tv:0 is txn-io's and untouched; this module owns the signed
// dialect: key (signer pubkey, spki-der-b64url), optional grant, sig over the canonical
// serialization WITH SIG ABSENT. For signed records the canonical signed form IS the stored
// form — the fixed point — so this module's writer is the only writer of tv:1 bytes.

export interface Grant { readonly seat: string; readonly keys: readonly string[] }
export interface TxnEnvelopeV1 extends Omit<TxnEnvelope, "tv"> {
  readonly tv: 1;
  readonly key: string;
  readonly grant?: Grant;
  readonly sig?: string;
}

const b64url = (b: Buffer): string => b.toString("base64url");

export const mintKeypair = (): { publicKey: string; privateKeyPem: string } => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return {
    publicKey: b64url(publicKey.export({ type: "spki", format: "der" }) as Buffer),
    privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }) as string,
  };
};

// Reuses txn-io's opToPlain by round-tripping through the tv:0 writer for the ops field is NOT
// possible without exporting it; instead ops arrive already-plain from parse, or from a tv:0
// file's parsed envelope. txnToJsonV1 therefore serializes ops via the same plain mapping
// txn-io uses — import { txnToJson } and splice? No: keep ONE plain-ops mapping by exporting
// txn-io's opToPlain/plainToOp (add `export` to those two consts in txn-io.ts — a pure
// visibility change, no behavior).
import { opToPlain } from "./txn-io.ts";

export const txnToJsonV1 = (env: Omit<TxnEnvelopeV1, "tv">): string =>
  canonicalJson({
    tv: 1, agent: env.agent, range: env.range, seq: env.seq, meta: env.meta,
    ops: env.ops.map(opToPlain),
    key: env.key,
    ...(env.grant !== undefined ? { grant: env.grant } : {}),
    ...(env.sig !== undefined ? { sig: env.sig } : {}),
  });

export const parseAnyTxn = (json: string): TxnEnvelope | TxnEnvelopeV1 => {
  const tv = (JSON.parse(json) as { tv?: unknown }).tv;
  if (tv === 0) return txnFromJson(json);
  if (tv !== 1) throw new Error(`identity: unsupported txn format tv ${String(tv)} (this build speaks tv 0 and 1)`);
  const o = JSON.parse(json) as Record<string, unknown>;
  // Field validation mirrors txnFromJson's, plus the v1 fields.
  if (typeof o["agent"] !== "string") throw new Error("identity: tv:1 envelope missing string `agent`");
  if (typeof o["range"] !== "string") throw new Error("identity: tv:1 envelope missing string `range`");
  if (typeof o["seq"] !== "number") throw new Error("identity: tv:1 envelope missing number `seq`");
  if (o["meta"] === null || typeof o["meta"] !== "object") throw new Error("identity: tv:1 envelope missing object `meta`");
  if (!Array.isArray(o["ops"])) throw new Error("identity: tv:1 envelope `ops` must be an array");
  if (typeof o["key"] !== "string") throw new Error("identity: tv:1 envelope missing string `key` (the signer's public key)");
  // ops re-hydration + grant/sig validation continue below — see the normative note.
  ...
```

**Normative note completing `parseAnyTxn`, `verifySignature`, and `signTxnFile` (implement exactly this):**
`parseAnyTxn`'s tv:1 branch re-hydrates `ops` with txn-io's `plainToOp` (exported in this task with `opToPlain` — visibility-only change), validates `grant` when present (object with string `seat` and array-of-strings `keys`), accepts optional string `sig`, and returns the frozen envelope object. `verifySignature(fileJson)`: parse via `parseAnyTxn`; refuse tv:0 ("a tv:0 envelope carries no signature"); require `sig` present; recompute payload = `txnToJsonV1({ ...env, sig: undefined })` — sig ABSENT (the spread-with-undefined must serialize identically to sig-absent; the conditional-spread writer above guarantees it — cover with the idempotence test); `edVerify(null, Buffer.from(payload, "utf8"), createPublicKey({ key: Buffer.from(env.key, "base64url"), format: "der", type: "spki" }), Buffer.from(env.sig, "base64url"))`; wrong → `{ ok: false, reason: "signature does not verify under the envelope's key for <name-agnostic content hash or agent.range>" }`. `signTxnFile(file, { key, grant }, privateKeyPem)`: parse the tv:0 (or tv:1-unsigned) file via `parseAnyTxn`; build the v1 envelope (carry agent/range/seq/meta/ops verbatim; attach `key`, optional `grant`); payload = `txnToJsonV1(env-without-sig)`; `sig = b64url(edSign(null, Buffer.from(payload), createPrivateKey(privateKeyPem)))`; return `{ name: file.name, json: txnToJsonV1({ ...env, sig }) }`. Export everything through the barrel (`index.ts`, one `export * from "./identity.ts"` line).

- [ ] **Step 4: Run to green, then the neighbors**

Run: `npx vitest run packages/collaboration/src/identity.test.ts` → PASS; then `npx vitest run packages/collaboration` (whole package — `txn-io.test.ts` and `loader-*.test.ts` must be untouched-green).

- [ ] **Step 5: Commit**

```bash
git add packages/collaboration/src/identity.ts packages/collaboration/src/identity.test.ts packages/collaboration/src/txn-io.ts packages/collaboration/src/index.ts
git commit -m "feat(collaboration): the tv:1 signed envelope — sign, verify, idempotent canonical form (ADR 027)

Claude-Session: https://claude.ai/code/session_01UbrybJALsK6UeshuvxYB6s"
```

---

### Task 2: The reachability fold and the trichotomy (identity core, part 2)

**Files:**
- Modify: `packages/collaboration/src/identity.ts`
- Test: `packages/collaboration/src/identity-fold.test.ts` (new)

**Interfaces:**
- Consumes: Task 1's `parseAnyTxn`, `verifySignature`, `TxnEnvelopeV1`, `Grant`.
- Produces:

```ts
export type RecordClass =
  | { kind: "unsigned"; skipped: readonly { name: string; reason: string }[] }          // case 3: tv:1 intruders named
  | { kind: "signed"; authorized: ReadonlyMap<string, readonly string[]>;               // seat -> keys
      valid: ReadonlySet<string>;                                                        // chain-valid file names
      quarantined: readonly { name: string; reason: string }[] }
  | { kind: "malformed-signed"; reason: string; withheld: readonly string[] };           // case 2: every file name
export const classifyRecord: (txns: readonly { name: string; json: string }[]) => RecordClass;
export const FOUNDER_EXEMPT_NOTE: string; // one-sentence constant used in refusals, tested verbatim
```

- [ ] **Step 1: Write the failing tests** — the heart of the slice; write them ALL first.

Create `identity-fold.test.ts` with a fixture builder and these tests (full code; adapt only mechanical details like Client seq wiring):

```ts
import { expect, test } from "vitest";
import { Client } from "./client-core.js";
import { serialize, doc as emptyDocOf } from "@zettel/model";
import { classifyRecord, mintKeypair, signTxnFile } from "./identity.js";

const base = serialize(emptyDocOf());
type F = { name: string; json: string };

// A signed record fixture: founder birth + optional extra writes/grants, all properly signed.
const founder = mintKeypair();
const birthOf = (seat: string, kp = founder): F =>
  signTxnFile(new Client(seat, base).birth("test/fold", 0), { key: kp.publicKey, grant: { seat, keys: [kp.publicKey] } }, kp.privateKeyPem);

// A follow-up write by `seat` using `kp`, seq high enough to sort after birth.
const writeBy = (seat: string, kp: { publicKey: string; privateKeyPem: string }, seq = 5): F => {
  const c = new Client(seat, base);
  const f = c.append("hello from " + seat, "test/fold", 0);
  const bumped = { name: f.name, json: f.json.replace(/"seq":\s*\d+/, `"seq": ${seq}`) };
  return signTxnFile(bumped, { key: kp.publicKey }, kp.privateKeyPem);
};

const grantBy = (granter: string, granterKp: { publicKey: string; privateKeyPem: string }, grantee: string, granteeKey: string, seq = 3): F => {
  const c = new Client(granter, base);
  const f = c.append(".", "test/fold", 0); // carrier txn; the grant rides the envelope
  const bumped = { name: f.name.replace(granter, granter), json: f.json.replace(/"seq":\s*\d+/, `"seq": ${seq}`) };
  return signTxnFile(bumped, { key: granterKp.publicKey, grant: { seat: grantee, keys: [granteeKey] } }, granterKp.privateKeyPem);
};

const shuffles = <T>(xs: readonly T[], n = 20): T[][] => {
  // deterministic LCG permutations — no Math.random, reproducible failures
  let s = 42; const rnd = () => (s = (s * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
  return Array.from({ length: n }, () => {
    const a = [...xs];
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j]!, a[i]!]; }
    return a;
  });
};

test("case 1: founder birth + founder write = signed, all valid, none quarantined", () => {
  const set = [birthOf("julian"), writeBy("julian", founder)];
  const r = classifyRecord(set);
  expect(r.kind).toBe("signed");
  if (r.kind === "signed") { expect(r.quarantined).toHaveLength(0); expect(r.valid.size).toBe(2); }
});

test("SHUFFLED ARRIVAL: same set, twenty permutations, identical classification (spec §3's adversarial gate)", () => {
  const nik = mintKeypair(); const agent = mintKeypair();
  const set = [
    birthOf("julian"),
    grantBy("julian", founder, "nik", nik.publicKey, 3),
    grantBy("nik", nik, "cc/agent", agent.publicKey, 4),
    writeBy("nik", nik, 6),
    writeBy("cc/agent", agent, 7),
    // an intruder: signed by a key granted by NOBODY
    writeBy("intruder", mintKeypair(), 8),
  ];
  const first = classifyRecord(set);
  expect(first.kind).toBe("signed");
  const canon = JSON.stringify(first, (_k, v) => (v instanceof Map ? [...v.entries()].sort() : v instanceof Set ? [...v].sort() : v));
  for (const p of shuffles(set)) {
    const r = classifyRecord(p);
    expect(JSON.stringify(r, (_k, v) => (v instanceof Map ? [...v.entries()].sort() : v instanceof Set ? [...v].sort() : v))).toBe(canon);
  }
});

test("rank rule: a MEMBER granting a higher-sorting seat is not chain-valid; the FOUNDER doing it is (spec §3a rule 1)", () => {
  const nik = mintKeypair(); const zz = mintKeypair();
  // founder julian grants nik (n > j: higher-sorting) — SUCCEEDS
  const good = [birthOf("julian"), grantBy("julian", founder, "nik", nik.publicKey, 3), writeBy("nik", nik, 5)];
  const g = classifyRecord(good);
  expect(g.kind).toBe("signed");
  if (g.kind === "signed") expect(g.quarantined).toHaveLength(0);
  // member cc/agent (granted by founder) grants "zz" (higher than cc/agent) — QUARANTINED
  const agent = mintKeypair();
  const bad = [
    birthOf("julian"),
    grantBy("julian", founder, "cc/agent", agent.publicKey, 3),
    grantBy("cc/agent", agent, "zz", zz.publicKey, 4),
    writeBy("zz", zz, 6),
  ];
  const b = classifyRecord(bad);
  expect(b.kind).toBe("signed");
  if (b.kind === "signed") {
    expect(b.quarantined.map((q) => q.reason).join(" ")).toMatch(/rank|outrank|sorts/i);
    expect(b.quarantined).toHaveLength(2); // the grant AND zz's write
  }
});

test("one seat one key: concurrent conflicting grants — canonical-order first wins, deterministically under shuffle (spec §3a rule 2)", () => {
  const k1 = mintKeypair(); const k2 = mintKeypair(); const nik = mintKeypair();
  const set = [
    birthOf("julian"),
    grantBy("julian", founder, "nik", nik.publicKey, 3),
    grantBy("julian", founder, "cc/x", k1.publicKey, 4),   // canonical earlier (seq 4)
    grantBy("nik", nik, "cc/x", k2.publicKey, 5),          // conflicting later binding
    writeBy("cc/x", k1, 7),                                // signed by the WINNING key
    writeBy("cc/x", k2, 8),                                // signed by the losing key
  ];
  const r = classifyRecord(set);
  expect(r.kind).toBe("signed");
  if (r.kind === "signed") {
    expect(r.authorized.get("cc/x")).toEqual([k1.publicKey]);
    const qNames = r.quarantined.map((q) => q.name);
    expect(qNames).toHaveLength(2); // the losing grant + the losing key's write
  }
  for (const p of shuffles(set, 10)) expect(JSON.stringify(classifyRecord(p))).toBe(JSON.stringify(r));
});

test("self-grants only at birth: a member re-binding their own seat is not chain-valid (spec §3a rule 3)", () => {
  const fresh = mintKeypair();
  const set = [birthOf("julian"), grantBy("julian", founder, "julian", fresh.publicKey, 3)];
  const r = classifyRecord(set);
  if (r.kind === "signed") expect(r.quarantined.map((q) => q.reason).join(" ")).toMatch(/self|rotation|birth/i);
});

test("case 2: birth deleted — every txn withheld under the denial storm (spec §2 case 2)", () => {
  const nik = mintKeypair();
  const full = [birthOf("julian"), grantBy("julian", founder, "nik", nik.publicKey, 3), writeBy("nik", nik, 5)];
  const tampered = full.slice(1); // birth gone
  const r = classifyRecord(tampered);
  expect(r.kind).toBe("malformed-signed");
  if (r.kind === "malformed-signed") {
    expect(r.withheld).toHaveLength(2);
    expect(r.reason).toMatch(/founding|birth/i);
  }
});

test("case 3: unsigned record + smuggled tv:1 file — tv:0 untouched, intruder skipped with the named receipt (spec §2 case 3)", () => {
  const c = new Client("julian", base);
  const plainBirth = c.birth("test/fold", 0);                 // tv:0
  const intruder = writeBy("smuggler", mintKeypair(), 9);     // tv:1, canonically later
  const r = classifyRecord([plainBirth, intruder]);
  expect(r.kind).toBe("unsigned");
  if (r.kind === "unsigned") {
    expect(r.skipped).toHaveLength(1);
    expect(r.skipped[0]!.reason).toMatch(/signing is a birth property/);
  }
});

test("wrong-key signature quarantines loudly with the rule named (tracer arm c)", () => {
  const nik = mintKeypair();
  const forged = signTxnFile(new Client("julian", base).append("forged", "test/fold", 0), { key: nik.publicKey }, nik.privateKeyPem);
  const bumped = { name: forged.name, json: forged.json }; // julian's seat, nik's unauthorized key
  const r = classifyRecord([birthOf("julian"), bumped]);
  if (r.kind === "signed") expect(r.quarantined.map((q) => q.reason).join(" ")).toMatch(/key|authorized/i);
});
```

**Fixture caveats the implementer must resolve honestly (not by weakening assertions):** `Client.append(markdown, door, time)` — confirm the exact signature; the seq-bump `.replace` must target the actual canonicalJson byte shape (inspect one file first); re-signing must happen AFTER any seq edit (a seq edit invalidates a signature by design — the fixtures edit the tv:0 json BEFORE signTxnFile, as `writeBy`/`grantBy` do). If `Client.birth`'s seq and `append`'s seq collide across fixtures, adjust seqs so the canonical order in each test matches its comment.

- [ ] **Step 2: Run to verify failure** — `npx vitest run packages/collaboration/src/identity-fold.test.ts` → FAIL (classifyRecord not exported).

- [ ] **Step 3: Implement `classifyRecord`** in `identity.ts`:

```ts
// THE FOLD (spec §3). Validity is a property of the SET: a least fixpoint over grant edges,
// never a walk in arrival or directory order. The only order this function consults is the
// canonical total order (seq, agent, from-counter) — itself a function of the set — and only
// where the spec says to: choosing the founding txn (§2) and breaking one-seat-one-key
// conflicts (§3a rule 2).
export const classifyRecord = (txns: readonly { name: string; json: string }[]): RecordClass => {
  // Parse everything up front; a file that cannot parse at all participates as an opaque
  // quarantine candidate in signed records and is loadDoc's existing quarantine in unsigned
  // ones (this function only sees parseable-or-not).
  type P = { name: string; env: ReturnType<typeof parseAnyTxn> | null; err?: string };
  const parsed: P[] = txns.map((t) => {
    try { return { name: t.name, env: parseAnyTxn(t.json), raw: t.json } as P & { raw: string }; }
    catch (e) { return { name: t.name, env: null, err: (e as Error).message }; }
  });
  const orderKey = (p: P): [number, string, number] => p.env === null
    ? [Number.MAX_SAFE_INTEGER, p.name, 0]
    : [p.env.seq, p.env.agent, Number(p.env.range.split("-")[0])];
  const sorted = [...parsed].sort((a, b) => {
    const [x, y] = [orderKey(a), orderKey(b)];
    return x[0] - y[0] || (x[1] < y[1] ? -1 : x[1] > y[1] ? 1 : 0) || x[2] - y[2];
  });
  const first = sorted[0];
  const isFoundingSelfGrant = (p: P): boolean => {
    if (p.env === null || p.env.tv !== 1 || p.env.grant === undefined) return false;
    const e = p.env;
    if (e.grant!.seat !== e.agent || e.grant!.keys.length !== 1 || e.grant!.keys[0] !== e.key) return false;
    const v = verifySignature((p as P & { raw: string }).raw);
    return v.ok;
  };
  // ... trichotomy on `first`, then for the signed case the fixpoint:
  //   authorized: Map<seat, keys[]>; founderSeat recorded.
  //   Repeat until no change: for each not-yet-valid tv:1 file, if verifySignature ok AND
  //   env.key ∈ authorized.get(env.agent): mark valid; if it carries a grant, apply §3a:
  //     rule 3 (grant.seat !== env.agent unless it IS the founding txn),
  //     rule 1 (env.agent === founderSeat || grant.seat < env.agent — strict string compare;
  //             else the grant txn itself is quarantined with the rank reason),
  //     rule 2 (if grant.seat already bound to different keys: the binding whose CARRIER txn
  //             sorts earlier in `sorted` wins — compare positions in `sorted`; the loser
  //             grant is quarantined with the one-seat-one-key reason).
  //   NOTE rule 2's "earlier" uses the canonical order (a set property), which is why the
  //   grants must be adjudicated as a set each pass, not first-seen-wins during iteration:
  //   collect all candidate bindings per seat first, sort by canonical position, apply.
  // Everything tv:1-and-not-valid at fixpoint → quarantined with its specific reason
  // (signature failed / key not authorized for seat / rank / conflict / self-grant).
  // Any tv:0 file in a signed record → quarantined ("a tv:0 transaction in a signed record").
};
```

The commented algorithm is normative — implement it in full, with the rule-2 adjudication done set-wise per pass exactly as described (the "first-seen-wins during iteration" shape is the order-dependent bug the spec names for killing). Reasons are sentences naming file and rule.

- [ ] **Step 4: Green, then whole package** — the shuffle tests are the gate; then `npx vitest run packages/collaboration`.

- [ ] **Step 5: Commit** (explicit paths: identity.ts, identity-fold.test.ts).

---

### Task 3: `loadDoc` learns the trichotomy

**Files:**
- Modify: `packages/collaboration/src/doc-dir.ts` (`loadDoc`)
- Test: `packages/collaboration/src/loader-identity.test.ts` (new; model on `loader-quarantine.test.ts`)

**Interfaces:**
- Consumes: `classifyRecord` (Task 2).
- Produces: `loadDoc` unchanged in signature; new behavior: before the existing parse/sort/apply, run `classifyRecord(txns)`. Case signed → files not in `valid` go to the existing `onQuarantine` channel with the fold's reasons, the rest proceed exactly as today (tv:1 envelopes apply via `txnOf`-equivalent — extend the parse phase to accept tv:1 via `parseAnyTxn`). Case malformed-signed → ALL files quarantined with the storm reason; `loadDoc` returns the bare base doc. Case unsigned → tv:1 files quarantined with the named-skip receipt ("tv:1 transaction in an unsigned record — skipped: signing is a birth property"), tv:0 path byte-identical (the existing tests are the gate).

- [ ] **Step 1: Failing tests** — four: (a) signed record loads, digest equals the same content loaded as tv:0-equivalent ops (build both from the same Client ops); (b) shuffled arrival: same signed set in 10 permuted arrays → identical `docDigest` AND identical quarantine name-lists via a collecting `onQuarantine`; (c) malformed-signed: doc equals bare base, every name quarantined, reason matches /founding|birth/; (d) unsigned + smuggled tv:1: doc digest identical to the record without the intruder, one quarantine receipt matching /signing is a birth property/. Full test code follows the fixture helpers from Task 2 (import them or re-declare locally — re-declare; test files don't import test files).

- [ ] **Step 2: Red** — `npx vitest run packages/collaboration/src/loader-identity.test.ts` (loadDoc currently THROWS on tv:1 via txnFromJson → quarantines them as parse failures; assertions about reasons and signed-case application fail).

- [ ] **Step 3: Implement** in `doc-dir.ts`: call `classifyRecord` first; route per class; in the signed case the phase-1 parse uses `parseAnyTxn` and phase-2 applies `{ ops, meta }` from the envelope exactly as today (the Transaction never sees key/sig). Keep the existing quarantine/skip reporting shape.

- [ ] **Step 4: Green + whole package + CLI suite** (the CLI suite exercises loadDoc everywhere; baseline must hold — unsigned behavior byte-identical).

- [ ] **Step 5: Commit.**

---

### Task 4: The keystore (CLI-side)

**Files:**
- Create: `tools/zettel-cli/src/keystore.ts`
- Test: `tools/zettel-cli/test/keystore.test.ts`

**Interfaces:**
- Consumes: `mintKeypair` from `@zettel/collaboration`.
- Produces:

```ts
export const defaultKeysRoot: (env?: NodeJS.ProcessEnv) => string;  // $XDG_DATA_HOME/zettel/keys else ~/.local/share/zettel/keys
export interface SeatKey { readonly publicKey: string; readonly privateKeyPem: string; readonly path: string }
export const keyFor: (seat: string, keysRoot: string) => SeatKey;   // load-or-mint; nested dirs for slash seats; file mode 0o600, dir 0o700
```

- [ ] Steps: failing tests first — mint-on-first-use creates `<root>/<seat>.pem` (slash seats nest: `cc/x` → `<root>/cc/x.pem`) with mode 0600 and parent dirs 0700; second call loads the SAME key (publicKey identical); `defaultKeysRoot` honors `XDG_DATA_HOME` and falls back (mirror `defaultHeldRoot`'s test). Tests inject a temp keysRoot ALWAYS — never the real default (the Task-7-slice-1 lesson; assert `~/.local/share/zettel/keys` absent after the suite in the tracer task). Then implement (~40 lines: `mkdirSync` 0o700 recursive, `writeFileSync` PEM with `{ mode: 0o600 }`, load path parses PEM and re-derives publicKey via `createPublicKey(createPrivateKey(pem))` export — or store a sidecar `.pub`; choose the re-derive form, no sidecar). Green; CLI file test only (`node --import tsx --test test/keystore.test.ts`); commit.

---

### Task 5: The write choke point and signed births

**Files:**
- Modify: `tools/zettel-cli/src/doc-io.ts` (writeTxn), `tools/zettel-cli/src/custody.ts` (birth), `tools/zettel-cli/package.json`, `tools/zettel-cli/CHANGELOG.md`
- Test: extend `tools/zettel-cli/test/custody.test.ts`, new `tools/zettel-cli/test/signed-write-choke.test.ts`

**Interfaces:**
- Consumes: `classifyRecord`, `signTxnFile`, `parseAnyTxn` (barrel), `keyFor`/`defaultKeysRoot` (Task 4).
- Produces:
  - `writeTxn(dir, file)` gains the refusal: **a `tv:0` file may not land in a signed record** — parse `file.json`'s `tv`; when 0 AND the record classifies signed (or malformed-signed), throw `"this record is signed; a tv:0 transaction cannot land in it — write through Kasten (MCP or Newsprint)"`. tv:1 files pass to the existing wx write. Unsigned records: behavior byte-identical (the whole CLI suite is the gate). Classification reads the txns dir once per write (`readDir`) — one-shot CLI cost, accepted; note it in a comment.
  - `custodyHandlers(heldRoot, opts?: { keysRoot?: string })` — birth signs by default: mint via `Client.birth` as today, then `signTxnFile(file, { key, grant: { seat, keys: [key] } }, priv)` with the seat's keystore key; write the signed form. `birth(name, seat, opts?: { unsigned?: boolean })` — the escape hatch preserves today's exact shape. `BirthReceipt` gains `keyPath?: string` and the receipt sentence: `"your key lives at <path>; if you lose it and you're the only member, this record becomes read-only"` (exposed so callers print it; the MCP create tool and the lifecycle route include it in their JSON).
- Version/changelog in THIS commit (first user-visible surface): minor bump + entry ("records are born signed…", the key-loss sentence, the CLI refusal on signed records).

- [ ] Steps: failing tests — (a) signed birth produces a record `classifyRecord` calls signed with zero quarantined and the birth chain-valid; verify against the FILE on disk (ADR gate 2); (b) `unsigned: true` birth byte-matches the pre-slice shape (compare against a fixture built the old way — the existing custody tests updated to pass `unsigned: true` where they assert tv:0 details, PLUS one new assertion that default births are tv:1); (c) writeTxn refuses a tv:0 file into the signed record with the sentence, whole-write (nothing created); (d) writeTxn on an unsigned record unchanged (existing suite). Red → implement → file tests + FULL CLI suite (expect baseline + new; existing custody/lifecycle/tracer tests that birth via HTTP routes now produce signed records — where they assert `txns.length === 1` etc. they still hold; where a test asserts tv:0 internals of a default birth, update it to `unsigned: true` ONLY if its subject is the old shape, and say so in the report) → commit with version+changelog.

---

### Task 6: MCP signs at the door; `zettel_grant`

**Files:**
- Modify: `tools/zettel-cli/src/mcp-tools.ts`, `tools/zettel-cli/CHANGELOG.md` (extend entry)
- Test: extend `tools/zettel-cli/test/mcp-tools.test.ts`

**Interfaces:**
- Consumes: everything above. `zettelTools(custody)` gains keystore access — extend the factory signature to `zettelTools(custody: CustodyHandlers | null, identity?: { keysRoot: string })` (default `defaultKeysRoot()`), threaded from `serve-verb` in Task 7.
- Produces:
  - A shared `writeAtDoor(dir, file, seat)` helper: classify once (from the `readDir` the Client already did — restructure so classification reuses those bytes, not a second read); unsigned record → `writeTxn` as today; signed record → `signTxnFile` with `keyFor(seat)` then `writeTxn`; a seat whose key cannot sign (no grant covers it) still writes — the fold quarantines on read? NO: the door must refuse — before writing, check `keyFor(seat).publicKey ∈ authorized[seat]` from the classification; absent → refuse: `"<seat> holds no granted key in this record; ask a member to zettel_grant one"`. Every existing write tool routes through it.
  - `zettel_grant` tool: params `record`, `seat` (the granter — signs), `grantee`, `key` (optional pubkey; defaults to `keyFor(grantee).publicKey` for local seats). Builds a carrier txn (empty-ops envelope via `envelopeOf({ ops: [], meta: { agent: granter } }, "<next-counter>", "grant/mcp", { seq: 1 + max seq present, time: Date.now() })` — next counter via `nextCounterFor(names, granter)`), attaches `grant: { seat: grantee, keys: [key] }`, signs with the granter's key, writes. DOOR-SIDE §3a refusals with sentences (rank for non-founders — founder detected from the classification's founder seat; one-seat-one-key against current `authorized`; self-grant). Receipt: `{ granted: grantee, by: seat }`.
  - `zettel_list_records` + lifecycle list gain `signed: true|false` (from classification kind).
- [ ] Steps: failing tests — grant happy path (founder grants `nik`-style HIGHER seat — succeeds, tracer arm b's positive half; grantee's write through a write tool then verifies via classifyRecord on disk); member-grants-higher refused at door with rank sentence (negative half); grant to already-bound seat refused; write by ungran­ted seat refused with the no-key sentence; a signed record's comment via `zettel_comment` lands tv:1 chain-valid (verify on disk). Red → implement → mcp-tools file + FULL CLI suite → commit (changelog bullet for `zettel_grant` + `signed` flag).

---

### Task 7: The `POST /txn` door hook and serve wiring

**Files:**
- Modify: `tools/butler/src/server.ts` (handlePostTxn takes an injected acceptor), `tools/butler/src/serve.ts` (`ServeOptions.acceptTxn`, threaded into `RecordOptions`), `tools/butler/src/protocol.ts` (v4), `tools/zettel-cli/src/serve-verb.ts` (wire the real acceptor), new `tools/zettel-cli/src/txn-door.ts` (the acceptor implementation)
- Test: `tools/butler/test/txn-door.test.ts` (fake acceptor — plain-node law), `tools/zettel-cli/test/txn-door.test.ts` (the real acceptor, unit)

**Interfaces:**
- `ServeOptions.acceptTxn?: (docDir: string, name: string, body: string) => { ok: true; bytes: string } | { ok: false; refusal: string }` — type-only in butler; absent → verbatim write (today, forever, for every test that doesn't inject). `handlePostTxn` calls it between validation and `writeFileSync`; a refusal answers 403 with the sentence.
- `tools/zettel-cli/src/txn-door.ts` exports `acceptTxn(keysRoot: string): ServeOptions["acceptTxn"]`: classify the record from disk; unsigned → `{ ok: true, bytes: body }` VERBATIM (byte-identical — gate it); signed → posted `tv:0` body gets upgraded: parse, sign with `keyFor(<agent from filename/envelope>)` when that key is authorized, return canonical signed bytes; posted `tv:1` body → `verifySignature` + authorized check, pass bytes through untouched when valid; anything else → refusal sentence naming the rule. `cmdServe` wires it with the same `keysRoot` as the tools.
- `PROTOCOL_VERSION` 3 → 4, dated comment: the wire now carries `tv:1` payloads on signed records, and the records namespace gains the grant route.
- **The grant route (spec §7)**: `POST /.well-known/zettel/records/grant`, body `{ record, seat, grantee, key? }`, matched in `serveRoots` beside the RECORDS routes (same unconstructible namespace), delegating to an injected handler `ServeOptions.grantAtDoor?: (args) => { ok: true; receipt: string } | { ok: false; refusal: string }` whose real implementation is the SAME door logic `zettel_grant` uses (extract it in Task 6 as an exported `grantAtDoor(custody-ish ctx, keysRoot)` so tool and route share one implementation — two doors, one law). 503-with-sentence when not injected; butler-side test with a fake handler (plain-node law), real-handler coverage via the tracer.
- [ ] Steps: butler-side failing test with a FAKE acceptor (uppercases bytes / refuses on demand — proves plumbing: accepted bytes are what lands on disk, refusal is a 403 sentence, absent hook = verbatim); CLI-side failing tests for the real acceptor (unsigned passthrough byte-identical; tv:0-into-signed gets signed and chain-valid on disk; unauthorized seat refused; tampered tv:1 refused). Red → implement → butler suite PLAIN node + CLI suite + changelog line (protocol v4) → commit.

---

### Task 8: The tracer

**Files:**
- Test: `tools/zettel-cli/test/identity-tracer.test.ts` (new)

One test file, HTTP-only via `cmdServe` (temp configDir/stateDir/staticDir/heldRoot/keysRoot — keysRoot must be injectable through `ServeVerbOpts` by Task 7's wiring), walking spec §7 end to end:

1. Birth signed over MCP (`zettel_create_record`) — receipt carries the key-loss sentence; record classifies signed on disk.
2. MCP write signed at door; SSE doorbell rings (bounded wait, the slice-1 pattern with `{ timeout }` + race — copy `host-tracer.test.ts`'s bounded doorbell verbatim).
3. `zettel_grant` admits a second seat; that seat's MCP write verifies on disk.
4. Tampered txn (flip one byte in a txn file directly — this is a TEST writing a hostile fixture into its own temp record, the one sanctioned direct-file touch) quarantines loudly on read with the rule named.
5. An unsigned record (birth `unsigned: true`) round-trips byte-identical: same fixture as slice-1 tracer's export leg.
6. Adversarial arms: (a) copy the signed record's txns into two dirs with different file-creation orders, `loadDoc` both, identical digests + quarantine lists; (b) member-grants-higher refused at door AND the same grant smuggled as a file quarantines; founder-grants-higher succeeds (from step 3 if the grantee sorts above the founder seat — use founder `julian`, grantee `nik`); (c) wrong-key write quarantines; (d) unsigned + smuggled tv:1 keeps its content, intruder skipped; (e) delete the birth txn from a COPY of the signed record → loadDoc reads empty under the storm.
7. Arm (f), spec §8: export the signed record (`zettel_export_record`), then attempt a CLI-style write against the exported copy by calling the CLI's own write path in-process (`clientFor`-equivalent: `readDir` + `new Client(...)` + `writeTxn` with the minted tv:0 file) — it must refuse whole-write with the signed-record sentence, and `classifyRecord` on the copy afterwards shows an empty quarantine set (nothing landed).
8. After the full run: `ls ~/.local/share/zettel/keys` and `.../held` both absent (isolation held).
9. Report (not assert) the cold-load timing of the signed record (ADR's perf note).

Then all three suites + `npx tsc --noEmit -p tsconfig.json` in tools/zettel-cli. Commit.

---

## After the last task

1. Re-run everything from the worktree; whole-branch diff read (`git diff main...cc/kasten-identity-spec`).
2. Final whole-branch review (most capable model), fix wave if needed, scoped re-review.
3. Newsprint live check is NOT needed this slice (browser path unchanged; the door signs behind it) — but one manual smoke with `zettel serve` + typing into a signed record proves the acceptor in vivo; ask Julian.
4. Merge to local main per standing approval; no push.
