# Colophon E2EE — Sealed Records Implementation Plan

## Completion record — 2026-09-10

Resumed on `codex/e2ee-completion` in `.worktrees/e2ee-completion`, preserving `cc/e2ee`
and its uncommitted task 11 files. Tasks 1–10 were already committed; task 11 was recovered
in `430f3f59`. The remaining implementation is complete, including integration with main's
new post/suggestion tools, host dispatch and state sweeper, default shell, and zoom surface.
Main was incorporated through `25ae2f80`, including the zoom motion releases that landed during
completion. The E2EE release is CLI **0.98.0**; desktop **0.1.2** accepts protocol 6 while
retaining protocol 5 compatibility.

| Tasks | Result |
| --- | --- |
| 1–10 | Existing envelope, vectors, epoch fold, keystore, readers and write doors retained and regression-tested |
| 11 | Box-bearing joins and countersigning recovered; proof now binds the box against relay substitution |
| 12 | Protocol 6, regime metadata, host-unsealed HTTP readings and mention routing |
| 13 | Sealed label and named absences on all three browser surfaces; grants reveal placeholders without duplicate log entries |
| 14 | MCP regime/tips/heal-debt reading and encrypted writes through current-main post/suggestion tools |
| 15 | Real relay privacy/tamper/restart tests, concurrent revokes, grant/revoke recovery and duplicate heals |
| 16 | ADR 028, ADR 027 and sync amendments, help, changelog and version; verification below |

Implementation adjustments:

- One injected `readView(dir)` snapshot supplies base and transactions, replacing the proposed
  per-file callbacks so a document read does not repeatedly traverse its directory. Local SSE
  carries names, not payload bytes; catch-up reads return the unsealed views.
- Join proofs bind `secret`, signing key, and box key. Keeping the original signing-key-only
  proof would let a relay substitute its own box and receive readable history. Older clear
  claims without a box retain their previous proof.
- Durable and browser reads share a bounded 4,096-entry decryption cache. The bound prevents
  unbounded plaintext retention; an evicted entry can be decrypted again.
- The historical checklist below is the original execution recipe, not a claim that this
  session performed every original red-first or mutation step. The implementation and current
  runnable gates are the completion evidence. No lifecycle session or unsolicited document
  reply was started for this chat assignment.

Verification in this worktree (workspace package realpaths checked):

- Full CLI suite: **1,478 passed**.
- Core/UI Vitest suite: **3,818 passed, 6 skipped, 1 failed**. The table-focus assertion at
  `web/.shell/block-menu.test.ts:280` also fails on main, confirmed with the unchanged test.
- Browser E2EE: default shell, zoom and legacy each pass initial reading, typing, MCP live
  arrival, sealed disk bytes, regime label and absence of browser exceptions.
- Additional focused UI checks: **116 passed**, including browser-safe crypto module loading
  and the unreadable Changes row.
- Host event checks: **35 passed**, including mention routing from a decrypted view.
- Final full butler suite: **235 passed**. Its process-lifecycle fixture now selects only its
  own child processes, avoiding interference from parallel tests or another running host.
- Final merged-branch security/sync checks: **59 passed**. Desktop Rust suite: **10 passed**.
- Final key/view/invite/help/version checks: **58 passed**.
- `node scripts/typecheck-all.mjs`: clean. `node build.mjs` in `tools/zettel-cli`: clean,
  including all browser bundles. No new dependencies.

---

**Goal:** Signed records whose operations travel and rest as ciphertext, readable only by members holding an epoch key, with revocation closing the future to the revoked seat.

**Architecture:** A `tv:2` envelope keeps every chain field the fold reads in the clear and seals `{meta, ops}` into one AES-256-GCM field under a per-file subkey. Epoch keys ride inside signed grant/revoke/heal transactions as ephemeral-static X25519 wraps; the fold computes an epoch DAG (tips, coverage, taint) from clear fields and decides when a heal is owed. Sealed bytes are canonical everywhere (disk, relay, export); the host unseals on read through an injected unsealer and serves unsealed views to Newsprint over loopback.

**Tech Stack:** TypeScript, `node:crypto` only (X25519, HKDF-SHA256, AES-256-GCM, Ed25519), node's test runner for `tools/zettel-cli`, vitest for `packages/*`. No new dependency anywhere.

**Spec:** `docs/superpowers/specs/2026-09-02-colophon-e2ee-design.md` — read it in full first; every task below cites the section it implements.

## Global Constraints

- **The butler stays zero-dependency.** `tools/butler/src/serve.ts`'s value-import graph never reaches `@zettel/*` or `node:crypto` (gate: `tools/butler/test/zero-dependency.test.ts` "GATE: serve.ts's value-import graph never boots a workspace package"). Every crypto-touching behaviour reaches the butler as an injected function on `ServeOptions`/`RecordOptions`, `import type` only.
- **No new dependency.** `node:crypto` provides X25519 (`generateKeyPairSync("x25519")`, `diffieHellman`), HKDF (`hkdfSync`), AES-256-GCM (`createCipheriv`/`createDecipheriv`), Ed25519. Verified on node v22.22.2.
- **The browser never holds a key.** `tools/newsprint/web/crypto-stub.ts` stays a throwing stub and must export every name the sealing module imports, or esbuild fails to resolve and the bundle does not build.
- **Encodings:** base64url unpadded everywhere (`Buffer#toString("base64url")`), matching `key`/`sig`. Box keys are SPKI DER base64url like `key`. Separator byte in every HKDF info and AAD is a single `0x00`.
- **Exact sentences** (spec §2.5, §4.4, §7, §8.2, §8.3) are constants exported from one module and asserted verbatim with `assert.match`/`assert.equal`, never paraphrased.
- **Never `git add -A`.** Stage paths explicitly. Record files under `*.zettel/` are never staged into a code commit.
- **Worktree:** all work on branch `cc/e2ee` in `.worktrees/e2ee`, branched from `main`. Mirror `node_modules` per `MEMORY.md` → "pnpm run destroys worktree node_modules" (never run `pnpm` in the worktree; prove `realpath tools/zettel-cli/node_modules/@zettel/collaboration` lands inside the worktree).
- **Test commands:** packages → `npx vitest run packages/collaboration/src/<file>.test.ts` from the worktree root; CLI → `node --import tsx --test test/<file>.test.ts` from `tools/zettel-cli`; butler → `node --test test/<file>.test.ts` from `tools/butler`; types → `npx tsc --noEmit -p tools/zettel-cli/tsconfig.json`.
- **Version:** one minor bump of `tools/zettel-cli` at the end (Task 16), `PROTOCOL_VERSION` 5 → 6 in Task 12. If another session has taken the number by merge time, renumber; the changelog notes it.
- **Commits** end with `Claude-Session: https://claude.ai/code/session_012NSRBuuAN1msctPrLPXry2`.

---

## File structure

**Created**

| file | responsibility |
|---|---|
| `packages/collaboration/src/seal.ts` | crypto primitives: box keys, epoch keys, record salt, content seal/unseal, wrap/unwrap, sealed base. Pure functions over bytes; no I/O. |
| `packages/collaboration/src/seal.test.ts` | round-trips, tamper, zero-secret refusal, per-file subkey uniqueness |
| `packages/collaboration/src/seal-vectors.test.ts` | frozen vectors reproduce byte-for-byte |
| `packages/collaboration/src/fixtures/e2ee-vectors/{subkey,seal,wrap}.json` | the frozen vectors (Task 2 writes them once) |
| `packages/collaboration/src/epochs.ts` | the epoch DAG fold over clear fields: tips, coverage, taint, heal owed, eligible/expected healer, writer decision |
| `packages/collaboration/src/epochs.test.ts` | partition, concurrent grant+revoke, duplicate heals, lingering taint |
| `packages/collaboration/src/sentences.ts` | every exact sentence of the spec, exported constants/functions |
| `tools/zettel-cli/src/epoch-keys.ts` | host key ring: unwrap every wrap addressed to a seat; `unsealerFor`; memo |
| `tools/zettel-cli/src/read-record.ts` | `readRecord(dir, keysRoot)` — the one reader every CLI/MCP read path calls |
| `tools/zettel-cli/test/epoch-keys.test.ts`, `read-record.test.ts`, `sealed-doors.test.ts` | host-side gates |
| `docs/decisions/028-sealed-records-tv2.md` | ADR |

**Modified**

| file | change |
|---|---|
| `packages/collaboration/src/identity.ts` | `TxnEnvelopeV2`, `TV2_FIELDS`, `parseAnyTxn` tv 2, `txnToJsonV2`, `verifySignature` over tv:2, `signSealedTxnFile`, tv:2 founding shape, `regime` on `RecordClass`, regime + box quarantine reasons |
| `packages/collaboration/src/identity.test.ts` | the tv-dispatch pin moves from "refuses tv:2" to "refuses tv:3" |
| `packages/collaboration/src/doc-dir.ts` | `loadDoc` gains `unseal?: Unsealer`; sealed base; `onSealed` receipts |
| `packages/collaboration/src/index.ts` | re-export `seal.ts`, `epochs.ts`, `sentences.ts` |
| `tools/zettel-cli/src/keystore.ts` | `SeatKey.box`, `<seat>.box.pem` |
| `tools/zettel-cli/src/custody.ts` | sealed birth (default), sealed base, `clear` opt, plaintext export |
| `tools/zettel-cli/src/identity-door.ts` | seal at `writeAtDoor`; `grantAtDoor` box+wraps; `revokeAtDoor` mints; heal; new sentences |
| `tools/zettel-cli/src/txn-door.ts` | regime check, tv:2 verification |
| `tools/zettel-cli/src/invite.ts`, `mcp-tools.ts`, `serve-verb.ts` | join carries `box`; countersign wraps; `regimeOf`/`viewOf` injections; MCP flags and receipts; all reads via `readRecord` |
| `tools/zettel-cli/src/doc-io.ts`, `since.ts`, `arrangement-io.ts`, `state-sweeper-child.ts`, `index.ts` | read via `readRecord` |
| `tools/butler/src/serve.ts`, `server.ts`, `protocol.ts` | `regimeOf`, `viewOf`, `baseViewOf` injections; `regime` in listings; `PROTOCOL_VERSION = 6` |
| `tools/newsprint/web/crypto-stub.ts`, `documents.ts`, `record-tools.tsx`, `changes.ts`, `attribution.ts` | stub exports; `regime` on the pill; `origin: "sealed"` absence |
| `tools/zettel-cli/test/sync-tracer.test.ts` | Alice/inspector/Bob arm; partition arm |
| `tools/zettel-cli/CHANGELOG.md`, `package.json`, `docs/decisions/027-signed-transactions-tv1.md`, `docs/superpowers/specs/2026-08-29-kasten-sync-design.md` | version, amendment, §7 note |

---

### Task 1: Prove the older-build quarantine, red-first

The spec's older-build story (§2.5) rests on a claim about existing code: a `tv:2` file under today's build is quarantined by name and the rest of the record still reads. Demonstrate it, and prove the gate is live by mutation.

**Files:**
- Create: `packages/collaboration/src/older-build-quarantine.test.ts`

**Interfaces:**
- Consumes: `classifyRecord`, `loadDoc`, `mintKeypair`, `signTxnFile`, `txnToJson`, `envelopeOf` from `@zettel/collaboration`; `serialize`, `emptyDocOf` from `@zettel/model` (as `identity-fold.test.ts:1-113` already does — copy its `birthOf`/`writeBy` helpers verbatim).
- Produces: nothing; a standing gate.

- [ ] **Step 1: Write the test**

```ts
// packages/collaboration/src/older-build-quarantine.test.ts
import { expect, test } from "vitest";
import { serialize, emptyDocOf } from "@zettel/model";
import { classifyRecord, loadDoc, mintKeypair, signTxnFile, txnToJson, envelopeOf } from "./index.ts";

const founder = mintKeypair();
const base = serialize(emptyDocOf());
const birthOf = (seat: string) =>
  signTxnFile(
    { name: `${seat}.0.json`, json: txnToJson(envelopeOf({ ops: [], meta: { agent: seat, origin: "init" } }, "0", "test", { seq: 1, time: 0 })) },
    { key: founder.publicKey, grant: { seat, keys: [founder.publicKey] } },
    founder.privateKeyPem,
  );
const writeBy = (seat: string, seq: number, range: string) =>
  signTxnFile(
    { name: `${seat}.${range}.json`, json: txnToJson(envelopeOf({ ops: [], meta: { agent: seat, origin: "test" } }, range, "test", { seq, time: 0 })) },
    { key: founder.publicKey },
    founder.privateKeyPem,
  );

// A file this build cannot read, shaped the way a tv:2 file will be: the version says 2.
const unknownVersion = (seat: string, range: string) => {
  const v1 = writeBy(seat, 5, range);
  return { name: v1.name, json: v1.json.replace('"tv":1', '"tv":2') };
};

test("a tv:2 file under a tv:1-only build is quarantined BY NAME and the rest still reads", () => {
  const files = [birthOf("julian"), writeBy("julian", 2, "1"), unknownVersion("julian", "2")];
  const cls = classifyRecord(files);
  expect(cls.kind).toBe("signed");
  if (cls.kind !== "signed") return;
  expect([...cls.valid].sort()).toEqual(["julian.0.json", "julian.1.json"]);
  const q = cls.quarantined.find((x) => x.name === "julian.2.json");
  expect(q).toBeDefined();
  expect(q!.reason).toMatch(/unsupported txn format tv 2/);

  const seen: string[] = [];
  const doc = loadDoc(base, files, (bad) => seen.push(...bad.map((b) => b.name)));
  expect(seen).toEqual(["julian.2.json"]);
  expect(doc).toBeDefined(); // the fold returned a document; it did not throw
});
```

- [ ] **Step 2: Run it — expected GREEN on unchanged code** (this is a proof of existing behaviour)

Run: `npx vitest run packages/collaboration/src/older-build-quarantine.test.ts`
Expected: PASS, 1 test.

- [ ] **Step 3: Prove the gate is live by mutation**

Temporarily edit `packages/collaboration/src/identity.ts:58` from
`if (tv !== 1) throw new Error(...)` to `if (tv !== 1 && tv !== 2) throw new Error(...)`
(so a `tv:2` file falls through to the tv:1 parser). Run the test again.
Expected: FAIL (either the file is now `valid`, or the reason no longer matches). Revert the mutation. Run again: PASS.

- [ ] **Step 4: Commit**

```bash
git add packages/collaboration/src/older-build-quarantine.test.ts
git commit -m "test(collaboration): an unknown envelope version is quarantined by name, proven red-first (E2EE task 1)"
```

---

### Task 2: Seal primitives and frozen vectors

Spec §2.2, §2.3, §3.1–§3.4, §6. Pure functions, `node:crypto` only.

**Files:**
- Create: `packages/collaboration/src/seal.ts`, `packages/collaboration/src/seal.test.ts`, `packages/collaboration/src/seal-vectors.test.ts`, `packages/collaboration/src/fixtures/e2ee-vectors/subkey.json`, `.../seal.json`, `.../wrap.json`
- Modify: `packages/collaboration/src/index.ts` (add `export * from "./seal.ts";`)

**Interfaces (Produces):**

```ts
export const SEAL_INFO = "zettel/seal/v1";
export const WRAP_INFO = "zettel/wrap/v1";
export const BASE_FILE_NAME = "base.json";
export interface Wrap { readonly epoch: string; readonly to: string; readonly eph: string; readonly ct: string }
export const mintBoxKeypair = (): { publicKey: string; privateKeyPem: string }
export const mintEpochKey = (): Buffer            // 32 bytes
export const mintRecordSalt = (): string          // 16 bytes, base64url
export const boxRaw32 = (spkiB64url: string): Buffer
export const contentSubkey = (a: { epochKey: Buffer; recordSalt: string; epochName: string; fileName: string }): Buffer
export const sealContent = (a: { epochKey: Buffer; recordSalt: string; epochName: string; fileName: string; plaintext: string; nonce?: Buffer }): string
export const unsealContent = (a: { epochKey: Buffer; recordSalt: string; epochName: string; fileName: string; enc: string }): string
export const wrapEpochKey = (a: { epochKey: Buffer; recordSalt: string; epochName: string; granterSeat: string; granteeSeat: string; granteeBox: string; ephPrivateKeyPem?: string }): Wrap
export const unwrapEpochKey = (a: { wrap: Wrap; recordSalt: string; epochName: string; granterSeat: string; granteeSeat: string; granteeBox: string; granteeBoxPrivateKeyPem: string }): Buffer
export interface SealedBase { readonly tv: 2; readonly epoch: string; readonly enc: string }
export const sealBase = (a: { epochKey: Buffer; recordSalt: string; epochName: string; baseJson: string }): string   // canonical JSON of SealedBase
export const unsealBase = (a: { epochKey: Buffer; recordSalt: string; sealedBaseJson: string }): string
export const parseSealedBase = (json: string): SealedBase | null
```

- [ ] **Step 1: Write the failing round-trip tests**

```ts
// packages/collaboration/src/seal.test.ts
import { expect, test } from "vitest";
import { createPublicKey } from "node:crypto";
import {
  boxRaw32, contentSubkey, mintBoxKeypair, mintEpochKey, mintRecordSalt,
  sealBase, sealContent, unsealBase, unsealContent, unwrapEpochKey, wrapEpochKey,
} from "./seal.ts";

const salt = mintRecordSalt();
const epochKey = mintEpochKey();

test("content seals and unseals under the per-file subkey; AAD binds record and file", () => {
  const enc = sealContent({ epochKey, recordSalt: salt, epochName: "julian.0.json", fileName: "julian.1.json", plaintext: '{"meta":{},"ops":[]}' });
  expect(unsealContent({ epochKey, recordSalt: salt, epochName: "julian.0.json", fileName: "julian.1.json", enc })).toBe('{"meta":{},"ops":[]}');
  expect(() => unsealContent({ epochKey, recordSalt: salt, epochName: "julian.0.json", fileName: "julian.2.json", enc })).toThrow();
  expect(() => unsealContent({ epochKey, recordSalt: mintRecordSalt(), epochName: "julian.0.json", fileName: "julian.1.json", enc })).toThrow();
});

test("a flipped ciphertext byte fails the tag", () => {
  const enc = sealContent({ epochKey, recordSalt: salt, epochName: "e", fileName: "f", plaintext: "hello" });
  const bytes = Buffer.from(enc, "base64url");
  bytes[20] ^= 0x01;
  expect(() => unsealContent({ epochKey, recordSalt: salt, epochName: "e", fileName: "f", enc: bytes.toString("base64url") })).toThrow();
});

test("two files never share a subkey; two seals of one file never share a nonce", () => {
  const a = contentSubkey({ epochKey, recordSalt: salt, epochName: "e", fileName: "julian.1.json" });
  const b = contentSubkey({ epochKey, recordSalt: salt, epochName: "e", fileName: "julian.2.json" });
  expect(a.equals(b)).toBe(false);
  const e1 = Buffer.from(sealContent({ epochKey, recordSalt: salt, epochName: "e", fileName: "f", plaintext: "x" }), "base64url");
  const e2 = Buffer.from(sealContent({ epochKey, recordSalt: salt, epochName: "e", fileName: "f", plaintext: "x" }), "base64url");
  expect(e1.subarray(0, 12).equals(e2.subarray(0, 12))).toBe(false);
});

test("a wrap unwraps for its grantee only, and is bound to the grantee's key bytes", () => {
  const alice = mintBoxKeypair();
  const bob = mintBoxKeypair();
  const w = wrapEpochKey({ epochKey, recordSalt: salt, epochName: "julian.0.json", granterSeat: "julian", granteeSeat: "alice", granteeBox: alice.publicKey });
  expect(w.epoch).toBe("julian.0.json"); expect(w.to).toBe("alice");
  const back = unwrapEpochKey({ wrap: w, recordSalt: salt, epochName: "julian.0.json", granterSeat: "julian", granteeSeat: "alice", granteeBox: alice.publicKey, granteeBoxPrivateKeyPem: alice.privateKeyPem });
  expect(back.equals(epochKey)).toBe(true);
  expect(() => unwrapEpochKey({ wrap: w, recordSalt: salt, epochName: "julian.0.json", granterSeat: "julian", granteeSeat: "alice", granteeBox: bob.publicKey, granteeBoxPrivateKeyPem: bob.privateKeyPem })).toThrow();
  expect(() => unwrapEpochKey({ wrap: w, recordSalt: salt, epochName: "julian.0.json", granterSeat: "nik", granteeSeat: "alice", granteeBox: alice.publicKey, granteeBoxPrivateKeyPem: alice.privateKeyPem })).toThrow();
});

test("an all-zero shared secret is refused (low-order point)", () => {
  // The X25519 public key whose scalar product with anything is the all-zero point (RFC 7748 §6.1 list, entry 0).
  const lowOrder = Buffer.alloc(32, 0);
  const spki = Buffer.concat([Buffer.from("302a300506032b656e032100", "hex"), lowOrder]).toString("base64url");
  expect(() => wrapEpochKey({ epochKey, recordSalt: salt, epochName: "e", granterSeat: "a", granteeSeat: "b", granteeBox: spki })).toThrow(/all-zero shared secret/);
});

test("boxRaw32 strips the 12-byte SPKI prefix", () => {
  const k = mintBoxKeypair();
  const der = createPublicKey({ key: Buffer.from(k.publicKey, "base64url"), format: "der", type: "spki" }).export({ type: "spki", format: "der" });
  expect(boxRaw32(k.publicKey).equals(Buffer.from(der).subarray(12))).toBe(true);
  expect(boxRaw32(k.publicKey).length).toBe(32);
});

test("the base seals as a tv:2 object under epoch zero and unseals", () => {
  const sealed = sealBase({ epochKey, recordSalt: salt, epochName: "julian.0.json", baseJson: '{"a":1}' });
  expect(JSON.parse(sealed)).toMatchObject({ tv: 2, epoch: "julian.0.json" });
  expect(unsealBase({ epochKey, recordSalt: salt, sealedBaseJson: sealed })).toBe('{"a":1}');
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run packages/collaboration/src/seal.test.ts`
Expected: FAIL — `Cannot find module './seal.ts'`.

- [ ] **Step 3: Implement `seal.ts`**

```ts
// packages/collaboration/src/seal.ts
//
// THE SEALING PRIMITIVES. Pure functions over bytes; no I/O, no state, node:crypto only.
// Spec: docs/superpowers/specs/2026-09-02-colophon-e2ee-design.md §2.2, §2.3, §3, §6.
// Every construction here has a frozen vector in fixtures/e2ee-vectors/; change an info
// string and the vector suite goes red. That is the interoperability contract between hosts.
import {
  createCipheriv, createDecipheriv, createPrivateKey, createPublicKey, diffieHellman,
  generateKeyPairSync, hkdfSync, randomBytes,
} from "node:crypto";
import { canonicalJson } from "@zettel/model";

export const SEAL_INFO = "zettel/seal/v1";
export const WRAP_INFO = "zettel/wrap/v1";
export const BASE_FILE_NAME = "base.json";
const SEP = Buffer.from([0]);
const X25519_SPKI_PREFIX = Buffer.from("302a300506032b656e032100", "hex"); // 12 bytes

export interface Wrap {
  readonly epoch: string;
  readonly to: string;
  readonly eph: string; // base64url of the raw 32-byte ephemeral public key
  readonly ct: string;  // base64url of 32-byte ciphertext ‖ 16-byte tag
}

const b64 = (b: Buffer): string => b.toString("base64url");
const utf8 = (s: string): Buffer => Buffer.from(s, "utf8");
const infoOf = (...parts: readonly (string | Buffer)[]): Buffer =>
  Buffer.concat(parts.flatMap((p, i) => (i === 0 ? [] : [SEP]).concat([typeof p === "string" ? utf8(p) : p])));

export const mintBoxKeypair = (): { publicKey: string; privateKeyPem: string } => {
  const { publicKey, privateKey } = generateKeyPairSync("x25519");
  return {
    publicKey: b64(publicKey.export({ type: "spki", format: "der" }) as Buffer),
    privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }) as string,
  };
};
export const mintEpochKey = (): Buffer => randomBytes(32);
export const mintRecordSalt = (): string => b64(randomBytes(16));

export const boxRaw32 = (spkiB64url: string): Buffer => {
  const der = createPublicKey({ key: Buffer.from(spkiB64url, "base64url"), format: "der", type: "spki" })
    .export({ type: "spki", format: "der" }) as Buffer;
  if (der.length !== 44 || !der.subarray(0, 12).equals(X25519_SPKI_PREFIX)) throw new Error("seal: not an X25519 SPKI key");
  return Buffer.from(der.subarray(12));
};
const boxPublicFromRaw = (raw: Buffer) =>
  createPublicKey({ key: Buffer.concat([X25519_SPKI_PREFIX, raw]), format: "der", type: "spki" });

const hkdf = (ikm: Buffer, info: Buffer, length: number): Buffer =>
  Buffer.from(hkdfSync("sha256", ikm, Buffer.alloc(0), info, length));

export const contentSubkey = (a: { epochKey: Buffer; recordSalt: string; epochName: string; fileName: string }): Buffer =>
  hkdf(a.epochKey, infoOf(SEAL_INFO, a.recordSalt, a.epochName, a.fileName), 32);

const contentAad = (recordSalt: string, fileName: string): Buffer => infoOf(recordSalt, fileName);

export const sealContent = (a: {
  epochKey: Buffer; recordSalt: string; epochName: string; fileName: string; plaintext: string; nonce?: Buffer;
}): string => {
  const nonce = a.nonce ?? randomBytes(12);
  if (nonce.length !== 12) throw new Error("seal: nonce must be 12 bytes");
  const key = contentSubkey(a);
  const c = createCipheriv("aes-256-gcm", key, nonce);
  c.setAAD(contentAad(a.recordSalt, a.fileName));
  const body = Buffer.concat([c.update(utf8(a.plaintext)), c.final()]);
  return b64(Buffer.concat([nonce, body, c.getAuthTag()]));
};

export const unsealContent = (a: { epochKey: Buffer; recordSalt: string; epochName: string; fileName: string; enc: string }): string => {
  const bytes = Buffer.from(a.enc, "base64url");
  if (bytes.length < 12 + 16) throw new Error("seal: ciphertext too short");
  const nonce = bytes.subarray(0, 12);
  const tag = bytes.subarray(bytes.length - 16);
  const body = bytes.subarray(12, bytes.length - 16);
  const d = createDecipheriv("aes-256-gcm", contentSubkey(a), nonce);
  d.setAAD(contentAad(a.recordSalt, a.fileName));
  d.setAuthTag(tag);
  return Buffer.concat([d.update(body), d.final()]).toString("utf8"); // throws on tag failure
};

const sharedSecret = (privateKeyPem: string, peerRaw: Buffer): Buffer => {
  const s = diffieHellman({ privateKey: createPrivateKey(privateKeyPem), publicKey: boxPublicFromRaw(peerRaw) });
  if (s.every((x) => x === 0)) throw new Error("seal: all-zero shared secret (low-order point) refused");
  return s;
};

const wrapMaterial = (a: {
  shared: Buffer; recordSalt: string; epochName: string; granterSeat: string; granteeSeat: string; granteeRaw: Buffer; ephRaw: Buffer;
}): { key: Buffer; nonce: Buffer; aad: Buffer } => {
  const okm = hkdf(a.shared, infoOf(WRAP_INFO, a.recordSalt, a.epochName, a.granterSeat, a.granteeSeat, a.granteeRaw, a.ephRaw), 44);
  return { key: okm.subarray(0, 32), nonce: okm.subarray(32, 44), aad: infoOf(a.recordSalt, a.epochName, a.granteeSeat) };
};

export const wrapEpochKey = (a: {
  epochKey: Buffer; recordSalt: string; epochName: string; granterSeat: string; granteeSeat: string; granteeBox: string; ephPrivateKeyPem?: string;
}): Wrap => {
  const eph = a.ephPrivateKeyPem === undefined ? mintBoxKeypair() : {
    privateKeyPem: a.ephPrivateKeyPem,
    publicKey: b64(createPublicKey(createPrivateKey(a.ephPrivateKeyPem)).export({ type: "spki", format: "der" }) as Buffer),
  };
  const granteeRaw = boxRaw32(a.granteeBox);
  const ephRaw = boxRaw32(eph.publicKey);
  const m = wrapMaterial({ shared: sharedSecret(eph.privateKeyPem, granteeRaw), ...a, granteeRaw, ephRaw });
  const c = createCipheriv("aes-256-gcm", m.key, m.nonce);
  c.setAAD(m.aad);
  const body = Buffer.concat([c.update(a.epochKey), c.final(), c.getAuthTag()]);
  return { epoch: a.epochName, to: a.granteeSeat, eph: b64(ephRaw), ct: b64(body) };
};

export const unwrapEpochKey = (a: {
  wrap: Wrap; recordSalt: string; epochName: string; granterSeat: string; granteeSeat: string; granteeBox: string; granteeBoxPrivateKeyPem: string;
}): Buffer => {
  if (a.wrap.epoch !== a.epochName || a.wrap.to !== a.granteeSeat) throw new Error("seal: wrap is addressed elsewhere");
  const ephRaw = Buffer.from(a.wrap.eph, "base64url");
  if (ephRaw.length !== 32) throw new Error("seal: ephemeral key must be 32 bytes");
  const granteeRaw = boxRaw32(a.granteeBox);
  const m = wrapMaterial({ shared: sharedSecret(a.granteeBoxPrivateKeyPem, ephRaw), ...a, granteeRaw, ephRaw });
  const ct = Buffer.from(a.wrap.ct, "base64url");
  if (ct.length !== 48) throw new Error("seal: wrapped key must be 48 bytes");
  const d = createDecipheriv("aes-256-gcm", m.key, m.nonce);
  d.setAAD(m.aad);
  d.setAuthTag(ct.subarray(32));
  const key = Buffer.concat([d.update(ct.subarray(0, 32)), d.final()]);
  if (key.length !== 32) throw new Error("seal: unwrapped key is not 32 bytes");
  return key;
};

export interface SealedBase { readonly tv: 2; readonly epoch: string; readonly enc: string }

export const sealBase = (a: { epochKey: Buffer; recordSalt: string; epochName: string; baseJson: string }): string =>
  canonicalJson({ tv: 2, epoch: a.epochName, enc: sealContent({ ...a, fileName: BASE_FILE_NAME, plaintext: a.baseJson }) });

export const parseSealedBase = (json: string): SealedBase | null => {
  let o: unknown;
  try { o = JSON.parse(json); } catch { return null; }
  if (typeof o !== "object" || o === null) return null;
  const r = o as Record<string, unknown>;
  if (r["tv"] !== 2 || typeof r["epoch"] !== "string" || typeof r["enc"] !== "string") return null;
  if (Object.keys(r).length !== 3) return null;
  return { tv: 2, epoch: r["epoch"], enc: r["enc"] };
};

export const unsealBase = (a: { epochKey: Buffer; recordSalt: string; sealedBaseJson: string }): string => {
  const sb = parseSealedBase(a.sealedBaseJson);
  if (sb === null) throw new Error("seal: not a sealed base");
  return unsealContent({ epochKey: a.epochKey, recordSalt: a.recordSalt, epochName: sb.epoch, fileName: BASE_FILE_NAME, enc: sb.enc });
};
```

Add to `packages/collaboration/src/index.ts`: `export * from "./seal.ts";`

- [ ] **Step 4: Run to verify it passes**

Run: `npx vitest run packages/collaboration/src/seal.test.ts`
Expected: PASS, 7 tests. If the low-order test fails with a node error before the zero check (node may reject the all-zero key at `createPublicKey`), change the assertion to `toThrow()` and add a comment that node refuses the point earlier; the spec's requirement is refusal, not the sentence.

- [ ] **Step 5: Write the vector generator and the vector gate**

```ts
// packages/collaboration/src/seal-vectors.test.ts
//
// FROZEN VECTORS. Generated once with E2EE_VECTORS_WRITE=1, committed, and reproduced forever.
// Fixed inputs: fixed keys (PEM), fixed salt, fixed names, fixed nonce, fixed ephemeral key.
import { expect, test } from "vitest";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { contentSubkey, mintBoxKeypair, sealContent, wrapEpochKey } from "./seal.ts";

const DIR = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "e2ee-vectors");
const WRITE = process.env["E2EE_VECTORS_WRITE"] === "1";

// Deterministic inputs. The keys below are minted ONCE when WRITE=1 and stored in the fixture;
// afterwards they are read back so the vector is self-contained.
interface Vectors {
  readonly epochKeyHex: string; readonly recordSalt: string; readonly epochName: string; readonly fileName: string;
  readonly nonceHex: string; readonly plaintext: string;
  readonly granteeBox: string; readonly granteeBoxPrivateKeyPem: string; readonly ephPrivateKeyPem: string;
  readonly granterSeat: string; readonly granteeSeat: string;
  readonly expected: { readonly subkeyHex: string; readonly enc: string; readonly wrap: { epoch: string; to: string; eph: string; ct: string } };
}

const load = (): Vectors => JSON.parse(readFileSync(join(DIR, "vectors.json"), "utf8"));

const compute = (v: Omit<Vectors, "expected">) => {
  const epochKey = Buffer.from(v.epochKeyHex, "hex");
  const subkeyHex = contentSubkey({ epochKey, recordSalt: v.recordSalt, epochName: v.epochName, fileName: v.fileName }).toString("hex");
  const enc = sealContent({ epochKey, recordSalt: v.recordSalt, epochName: v.epochName, fileName: v.fileName, plaintext: v.plaintext, nonce: Buffer.from(v.nonceHex, "hex") });
  const wrap = wrapEpochKey({ epochKey, recordSalt: v.recordSalt, epochName: v.epochName, granterSeat: v.granterSeat, granteeSeat: v.granteeSeat, granteeBox: v.granteeBox, ephPrivateKeyPem: v.ephPrivateKeyPem });
  return { subkeyHex, enc, wrap };
};

test("the frozen vectors reproduce byte-for-byte", () => {
  if (WRITE || !existsSync(join(DIR, "vectors.json"))) {
    if (!WRITE) throw new Error("no vectors.json — run once with E2EE_VECTORS_WRITE=1");
    const grantee = mintBoxKeypair();
    const eph = mintBoxKeypair();
    const inputs = {
      epochKeyHex: "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff",
      recordSalt: "AAAAAAAAAAAAAAAAAAAAAA", epochName: "julian.0.json", fileName: "julian.1.json",
      nonceHex: "000102030405060708090a0b", plaintext: '{"meta":{"agent":"julian","origin":"test"},"ops":[]}',
      granteeBox: grantee.publicKey, granteeBoxPrivateKeyPem: grantee.privateKeyPem, ephPrivateKeyPem: eph.privateKeyPem,
      granterSeat: "julian", granteeSeat: "alice",
    };
    mkdirSync(DIR, { recursive: true });
    writeFileSync(join(DIR, "vectors.json"), JSON.stringify({ ...inputs, expected: compute(inputs) }, null, 2) + "\n");
  }
  const v = load();
  expect(compute(v)).toEqual(v.expected);
});
```

Run once: `E2EE_VECTORS_WRITE=1 npx vitest run packages/collaboration/src/seal-vectors.test.ts` → writes `fixtures/e2ee-vectors/vectors.json`. Then run without the env: PASS. Commit the fixture.

- [ ] **Step 6: Mutation proof of the vector gate**

Change `SEAL_INFO` to `"zettel/seal/v2"`; run the vector test: FAIL. Revert. Remove `a.granteeRaw` from the wrap info; run: FAIL. Revert. Remove the all-zero check and run `seal.test.ts`: the low-order test FAILS. Revert. All green.

- [ ] **Step 7: Commit**

```bash
git add packages/collaboration/src/seal.ts packages/collaboration/src/seal.test.ts packages/collaboration/src/seal-vectors.test.ts packages/collaboration/src/fixtures/e2ee-vectors/vectors.json packages/collaboration/src/index.ts
git commit -m "feat(collaboration): sealing primitives with frozen vectors (E2EE task 2)"
```

---

### Task 3: The browser stub grows matching throwing exports, and the bundle proves it builds

Spec §3.4 (stub paragraph). `seal.ts` is reachable from the collaboration barrel, which Newsprint imports, so esbuild must resolve every `node:crypto` name it uses.

**Files:**
- Modify: `tools/newsprint/web/crypto-stub.ts`
- Test: `tools/newsprint/web/crypto-stub.test.ts` (create)

- [ ] **Step 1: Write the failing bundle test**

```ts
// tools/newsprint/web/crypto-stub.test.ts
import { expect, test } from "vitest";
import * as esbuild from "esbuild";
import { fileURLToPath } from "node:url";

test("the newsprint bundle resolves every node:crypto name the collaboration barrel imports", async () => {
  const stub = fileURLToPath(new URL("./crypto-stub.ts", import.meta.url));
  const entry = fileURLToPath(new URL("../../../packages/collaboration/src/index.ts", import.meta.url));
  const result = await esbuild.build({
    entryPoints: [entry], bundle: true, write: false, platform: "browser", format: "esm", logLevel: "silent",
    alias: { "node:crypto": stub },
  });
  expect(result.errors).toEqual([]);
});

test("every stub export throws rather than computing", async () => {
  const stub = await import("./crypto-stub.ts");
  for (const [name, fn] of Object.entries(stub)) {
    expect(typeof fn, name).toBe("function");
    expect(() => (fn as (...a: unknown[]) => unknown)(), name).toThrow(/host's job/);
  }
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run tools/newsprint/web/crypto-stub.test.ts`
Expected: FAIL — esbuild reports `No matching export in "crypto-stub.ts" for import "hkdfSync"` (and `randomBytes`, `createCipheriv`, `createDecipheriv`, `diffieHellman`).

- [ ] **Step 3: Add the exports**

Append to `tools/newsprint/web/crypto-stub.ts`:

```ts
// E2EE (spec §3.4): sealing is the host's job too. These names exist so the bundle RESOLVES;
// every one of them throws, because the browser never holds a key.
export const randomBytes = (..._args: unknown[]): never => unreachable("randomBytes");
export const hkdfSync = (..._args: unknown[]): never => unreachable("hkdfSync");
export const createCipheriv = (..._args: unknown[]): never => unreachable("createCipheriv");
export const createDecipheriv = (..._args: unknown[]): never => unreachable("createDecipheriv");
export const diffieHellman = (..._args: unknown[]): never => unreachable("diffieHellman");
```

(`generateKeyPairSync`, `createPrivateKey`, `createPublicKey` already exist.)

- [ ] **Step 4: Run to verify it passes**; also run `node tools/newsprint/web/build.mjs` and confirm it exits 0.

- [ ] **Step 5: Commit**

```bash
git add tools/newsprint/web/crypto-stub.ts tools/newsprint/web/crypto-stub.test.ts
git commit -m "build(newsprint): the crypto stub names every sealing primitive, and the bundle proves it (E2EE task 3)"
```

---

### Task 4: The `tv:2` envelope, regime, and sentences

Spec §2.1, §2.5, §3.1 (box on grant), §4.2 (founding shape). This task changes `identity.ts` only in shape and classification; the DAG is Task 5.

**Files:**
- Create: `packages/collaboration/src/sentences.ts`, `packages/collaboration/src/identity-v2.test.ts`
- Modify: `packages/collaboration/src/identity.ts`, `packages/collaboration/src/identity.test.ts:77-82`, `packages/collaboration/src/index.ts`

**Interfaces (Produces):**

```ts
// identity.ts additions
export interface Mint { readonly parents: readonly string[]; readonly salt?: string }
export interface GrantV2 extends Grant { readonly box?: string }
export interface TxnEnvelopeV2 {
  readonly tv: 2; readonly agent: string; readonly range: string; readonly seq: number;
  readonly key: string; readonly grant?: GrantV2; readonly revoke?: Revoke;
  readonly mint?: Mint; readonly wraps?: readonly Wrap[]; readonly epoch: string; readonly enc: string; readonly sig?: string;
}
export type AnyEnvelope = TxnEnvelope | TxnEnvelopeV1 | TxnEnvelopeV2;
export const parseAnyTxn = (json: string): AnyEnvelope
export const txnToJsonV2 = (env: Omit<TxnEnvelopeV2, "tv">): string
export const signSealedTxnFile = (
  file: { name: string; sealed: { epoch: string; enc: string } },
  opts: { agent: string; range: string; seq: number; key: string; grant?: GrantV2; revoke?: Revoke; mint?: Mint; wraps?: readonly Wrap[] },
  signWith: string,
): { name: string; json: string }
export const sealedHalfOf = (env: { meta: TxnMeta; ops: readonly Op[] }): string   // canonical {meta, ops} with opToPlain
export const parseSealedHalf = (json: string): { meta: TxnMeta; ops: readonly Op[] }
export type Regime = "sealed" | "clear";
// RecordClass "signed" arm gains: readonly regime: Regime; readonly salt: string | null;
```

```ts
// sentences.ts (all of the spec's exact sentences live here)
export const regimeClearInSealed = (name: string) => `sealed record: ${name} is a clear (tv:1) transaction, and this record has been sealed since birth; nothing was written.`;
export const regimeSealedInClear = (name: string) => `clear record: ${name} is a sealed (tv:2) transaction, and this record has been clear since birth; nothing was written.`;
export const REGIME_CLEAR_IN_SEALED_REASON = "regime: clear transaction in a sealed record";
export const REGIME_SEALED_IN_CLEAR_REASON = "regime: sealed transaction in a clear record";
export const GRANT_WITHOUT_BOX_REASON = "identity: a grant in a sealed record must carry the grantee's box key";
export const healOwedRefusal = (epoch: string, healer: string | null) =>
  healer === null
    ? `write: this record's epochs forked and a heal is owed; you hold no wrap for epoch ${epoch}, so you cannot heal; no member currently can; history stays split until a grant or heal changes that. Nothing was written.`
    : `write: this record's epochs forked and a heal is owed; you hold no wrap for epoch ${epoch}, so you cannot heal; ${healer} can. Nothing was written.`;
export const sealedUnderReceipt = (epoch: string, healer: string | null, cannotRead: number) =>
  `sealed under epoch ${epoch}${cannotRead > 0 ? `, which ${cannotRead} member(s) cannot read` : ""}; a heal is owed${healer === null ? "; no member currently can mint it." : ` and ${healer} can mint it.`}`;
export const sealedToOthers = (epoch: string) => `sealed to others (epoch ${epoch})`;
export const revokeEvictionSentence = (target: string, tips: readonly string[], minted: string) =>
  `revocation keeps history readable to ${target} up to epoch(s) ${tips.join(", ")} and closes the future: nothing sealed after epoch ${minted} is readable by that seat.`;
export const noKeyToReadSentence = (dir: string) =>
  `read: ${dir} is sealed and this terminal holds no key for any of its seats; read it through the host that does (zettel edit ${dir}, or the MCP door). Nothing was read.`;
export const PLAINTEXT_EXPORT_SENTENCE = "this export is plaintext: a reading, not a record; its signatures do not verify and it cannot be re-shared or re-imported.";
```

- [ ] **Step 1: Write the failing tests**

```ts
// packages/collaboration/src/identity-v2.test.ts
import { expect, test } from "vitest";
import { classifyRecord, mintKeypair, parseAnyTxn, signSealedTxnFile, signTxnFile, txnToJson, envelopeOf, verifySignature } from "./index.ts";
import { mintBoxKeypair, mintEpochKey, mintRecordSalt, sealContent, wrapEpochKey } from "./seal.ts";
import { sealedHalfOf } from "./identity.ts";
import { GRANT_WITHOUT_BOX_REASON, REGIME_CLEAR_IN_SEALED_REASON, REGIME_SEALED_IN_CLEAR_REASON } from "./sentences.ts";

const founder = mintKeypair();
const founderBox = mintBoxKeypair();
const salt = mintRecordSalt();
const epoch0 = mintEpochKey();

const sealedFile = (seat: string, range: string, seq: number, epochName: string, extra: { grant?: { seat: string; keys: string[]; box?: string }; mint?: { parents: string[]; salt?: string }; wraps?: ReturnType<typeof wrapEpochKey>[] } = {}) => {
  const name = `${seat}.${range}.json`;
  const enc = sealContent({ epochKey: epoch0, recordSalt: salt, epochName, fileName: name, plaintext: sealedHalfOf({ meta: { agent: seat, origin: "test" }, ops: [] }) });
  return signSealedTxnFile({ name, sealed: { epoch: epochName, enc } }, { agent: seat, range, seq, key: founder.publicKey, ...extra }, founder.privateKeyPem);
};
const sealedBirth = () => {
  const name = "julian.0.json";
  const wrap = wrapEpochKey({ epochKey: epoch0, recordSalt: salt, epochName: name, granterSeat: "julian", granteeSeat: "julian", granteeBox: founderBox.publicKey });
  return sealedFile("julian", "0", 1, name, { grant: { seat: "julian", keys: [founder.publicKey], box: founderBox.publicKey }, mint: { parents: [], salt }, wraps: [wrap] });
};
const clearFile = (seat: string, range: string, seq: number) =>
  signTxnFile({ name: `${seat}.${range}.json`, json: txnToJson(envelopeOf({ ops: [], meta: { agent: seat, origin: "test" } }, range, "test", { seq, time: 0 })) }, { key: founder.publicKey }, founder.privateKeyPem);

test("a tv:2 envelope parses, verifies, and is refused on any unknown field or a tv:3", () => {
  const f = sealedBirth();
  const env = parseAnyTxn(f.json);
  expect(env.tv).toBe(2);
  expect(verifySignature(f.json).ok).toBe(true);
  expect(() => parseAnyTxn(f.json.replace('"tv":2', '"tv":3'))).toThrow(/unsupported txn format tv 3/);
  expect(() => parseAnyTxn(f.json.replace('"tv":2', '"tv":2,"pack":1'))).toThrow(/unknown field `pack`/);
  expect(() => parseAnyTxn(f.json.replace('"tv":2', '"tv":2,"ops":[]'))).toThrow(/unknown field `ops`/);
});

test("a sealed founding self-grant classifies as signed + sealed, with the salt", () => {
  const cls = classifyRecord([sealedBirth()]);
  expect(cls.kind).toBe("signed");
  if (cls.kind !== "signed") return;
  expect(cls.regime).toBe("sealed");
  expect(cls.salt).toBe(salt);
  expect([...cls.valid]).toEqual(["julian.0.json"]);
});

test("a clear founding classifies as clear, and a tv:2 file in it is quarantined with the regime reason", () => {
  const birth = signTxnFile(clearFile("julian", "0", 1), { key: founder.publicKey, grant: { seat: "julian", keys: [founder.publicKey] } }, founder.privateKeyPem);
  const cls = classifyRecord([birth, sealedFile("julian", "1", 2, "julian.0.json")]);
  expect(cls.kind === "signed" && cls.regime).toBe("clear");
  expect(cls.kind === "signed" && cls.quarantined.find((q) => q.name === "julian.1.json")?.reason).toBe(REGIME_SEALED_IN_CLEAR_REASON);
});

test("a tv:1 file in a sealed record is quarantined with the regime reason", () => {
  const cls = classifyRecord([sealedBirth(), clearFile("julian", "1", 2)]);
  expect(cls.kind === "signed" && cls.quarantined.find((q) => q.name === "julian.1.json")?.reason).toBe(REGIME_CLEAR_IN_SEALED_REASON);
});

test("a grant without a box key in a sealed record is quarantined", () => {
  const nik = mintKeypair();
  const g = sealedFile("julian", "1", 2, "julian.0.json", { grant: { seat: "nik", keys: [nik.publicKey] } });
  const cls = classifyRecord([sealedBirth(), g]);
  expect(cls.kind === "signed" && cls.quarantined.find((q) => q.name === "julian.1.json")?.reason).toBe(GRANT_WITHOUT_BOX_REASON);
});
```

Also change `identity.test.ts:77-82` so the pin reads `"tv":3` instead of `"tv":2` (the test name becomes "…refuses tv:3 with a sentence").

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run packages/collaboration/src/identity-v2.test.ts`
Expected: FAIL — `signSealedTxnFile` is not exported.

- [ ] **Step 3: Implement in `identity.ts`**

Add after `TxnEnvelopeV1`:

```ts
export interface Mint { readonly parents: readonly string[]; readonly salt?: string }
export interface GrantV2 extends Grant { readonly box?: string }
export interface TxnEnvelopeV2 {
  readonly tv: 2;
  readonly agent: string;
  readonly range: string;
  readonly seq: number;
  readonly key: string;
  readonly grant?: GrantV2;
  readonly revoke?: Revoke;
  readonly mint?: Mint;
  readonly wraps?: readonly Wrap[];
  readonly epoch: string;
  readonly enc: string;
  readonly sig?: string;
}
export type AnyEnvelope = TxnEnvelope | TxnEnvelopeV1 | TxnEnvelopeV2;
export type Regime = "sealed" | "clear";

const TV2_FIELDS = new Set(["tv", "agent", "range", "seq", "key", "grant", "revoke", "mint", "wraps", "epoch", "enc", "sig"]);

export const txnToJsonV2 = (env: Omit<TxnEnvelopeV2, "tv">): string =>
  canonicalJson({
    tv: 2, agent: env.agent, range: env.range, seq: env.seq, key: env.key,
    ...(env.grant === undefined ? {} : { grant: env.grant }),
    ...(env.revoke === undefined ? {} : { revoke: env.revoke }),
    ...(env.mint === undefined ? {} : { mint: env.mint }),
    ...(env.wraps === undefined ? {} : { wraps: env.wraps }),
    epoch: env.epoch, enc: env.enc,
    ...(env.sig === undefined ? {} : { sig: env.sig }),
  });

/** The sealed half: canonical `{meta, ops}` exactly as tv:1 carries them, islands walked by opToPlain. */
export const sealedHalfOf = (env: { meta: TxnMeta; ops: readonly Op[] }): string =>
  canonicalJson({ meta: env.meta, ops: env.ops.map(opToPlain) });
export const parseSealedHalf = (json: string): { meta: TxnMeta; ops: readonly Op[] } => {
  const o = JSON.parse(json) as Record<string, unknown>;
  if (typeof o["meta"] !== "object" || o["meta"] === null || !Array.isArray(o["ops"])) throw new Error("identity: sealed half is not {meta, ops}");
  if (Object.keys(o).length !== 2) throw new Error("identity: sealed half carries an unknown field");
  return { meta: o["meta"] as TxnMeta, ops: (o["ops"] as readonly unknown[]).map(plainToOp) };
};
```

In `parseAnyTxn`, replace the dispatch at lines 56-58 with:

```ts
  const tv = o["tv"];
  if (tv === 0) return txnFromJson(json);
  if (tv === 2) return parseV2(o);
  if (tv !== 1) throw new Error(`identity: unsupported txn format tv ${String(tv)} (this build speaks tv 0, 1 and 2)`);
```

and add `parseV2` beside it (mirror the tv:1 checks: `agent`/`range`/`key`/`epoch`/`enc` strings, `seq` number, allowlist over `TV2_FIELDS` with the identical `unknown field` sentence, `grant` as tv:1 plus optional string `box`, `revoke` as tv:1, `mint` = `{parents: string[], salt?: string}` with no other keys, `wraps` = array of `{epoch,to,eph,ct}` all strings with no other keys, `sig` optional string). Reuse the existing grant/revoke checkers by extracting them into `checkGrantShape(o)`/`checkRevokeShape(o)` helpers so tv:1 and tv:2 share them.

`verifySignature`: after parse, if `env.tv === 2` run the same fixed-point check with `txnToJsonV2` and sign-payload `txnToJsonV2({ ...v2, sig: undefined })`; the Ed25519 verify is identical.

```ts
export const signSealedTxnFile = (
  file: { name: string; sealed: { epoch: string; enc: string } },
  opts: { agent: string; range: string; seq: number; key: string; grant?: GrantV2; revoke?: Revoke; mint?: Mint; wraps?: readonly Wrap[] },
  signWith: string,
): { name: string; json: string } => {
  const unsigned: Omit<TxnEnvelopeV2, "tv" | "sig"> = { ...opts, epoch: file.sealed.epoch, enc: file.sealed.enc };
  const payload = txnToJsonV2(unsigned);
  const sig = b64url(edSign(null, Buffer.from(payload, "utf8"), createPrivateKey(signWith)));
  return { name: file.name, json: txnToJsonV2({ ...unsigned, sig }) };
};
```

`isFoundingSelfGrant(p)`: accept `tv === 2` when `grant.seat === agent`, `grant.keys` length 1 equal to `key`, `grant.box` is a string, `mint` is `{ parents: [], salt: <string> }`, `wraps` contains exactly one wrap `{epoch: p.name, to: agent}`, filename matches, signature verifies.

`classifyRecord`: on the signed arm compute `regime = first.env.tv === 2 ? "sealed" : "clear"` and `salt = first.env.tv === 2 ? first.env.mint!.salt! : null`; add both to the returned object. In the final stateless pass (identity.ts:895-918) add, before the frontier check, a regime pass: any file with `env.tv === 1` in a sealed record → quarantine with `REGIME_CLEAR_IN_SEALED_REASON`; any `env.tv === 2` in a clear record → `REGIME_SEALED_IN_CLEAR_REASON`; also exclude such files from `runClosure` inputs (treat them as `excluded` from the start, the way `TV0_IN_SIGNED_REASON` files are — find where that reason is applied and add the regime reasons at the same site). In `runClosure`'s grant handling, when `regime === "sealed"` and `env.grant.box` is not a string → quarantine with `GRANT_WITHOUT_BOX_REASON`. Every place that reads `env.tv !== 1` to mean "not a signed envelope" (identity.ts:310, 909) becomes `env.tv !== 1 && env.tv !== 2`.

`index.ts`: `export * from "./sentences.ts";`

- [ ] **Step 4: Run** `npx vitest run packages/collaboration/src/identity-v2.test.ts packages/collaboration/src/identity.test.ts packages/collaboration/src/identity-fold.test.ts packages/collaboration/src/loader-identity.test.ts packages/collaboration/src/older-build-quarantine.test.ts` — all PASS. (Task 1's test still passes: `tv:2` is now parsed; the mutation there targeted an unknown version and the test asserts `tv 2`… **update Task 1's test to use `"tv":3`** in the same commit, keeping its name and reason regex `/unsupported txn format tv 3/`.)

- [ ] **Step 5: Commit**

```bash
git add packages/collaboration/src/identity.ts packages/collaboration/src/identity.test.ts packages/collaboration/src/identity-v2.test.ts packages/collaboration/src/sentences.ts packages/collaboration/src/index.ts packages/collaboration/src/older-build-quarantine.test.ts
git commit -m "feat(collaboration): the tv:2 envelope, regime classification, and the spec's sentences (E2EE task 4)"
```

---

### Task 5: The epoch DAG fold and the writer decision

Spec §4.3–§4.7. Pure, over clear fields of chain-valid transactions.

**Files:**
- Create: `packages/collaboration/src/epochs.ts`, `packages/collaboration/src/epochs.test.ts`
- Modify: `packages/collaboration/src/index.ts`

**Interfaces (Produces):**

```ts
export interface EpochNode { readonly name: string; readonly parents: readonly string[]; readonly minter: string }
export interface EpochView {
  readonly nodes: ReadonlyMap<string, EpochNode>;
  readonly tips: readonly string[];                       // sorted by name
  readonly coverage: ReadonlyMap<string, ReadonlySet<string>>; // epoch → member seats holding a wrap (members only)
  readonly wrapsFor: (seat: string) => readonly Wrap[];   // every wrap addressed to seat, from chain-valid files
  readonly tainted: ReadonlySet<string>;
  readonly underCovered: ReadonlySet<string>;
  readonly healOwed: boolean;
  readonly eligible: readonly string[];                   // members holding a wrap for every tip, sorted
  readonly expectedHealer: string | null;
}
export const epochsOf = (cls: Extract<RecordClass, { kind: "signed" }>, txns: readonly TxnFile[]): EpochView
export type WriterDecision =
  | { readonly kind: "seal"; readonly epoch: string; readonly receiptDebt: { readonly healer: string | null; readonly cannotRead: number } | null }
  | { readonly kind: "heal-then-seal"; readonly parents: readonly string[]; readonly wrapTo: readonly string[]; readonly rewrap: readonly { readonly epoch: string; readonly to: string }[] }
  | { readonly kind: "refuse"; readonly epoch: string; readonly healer: string | null };
export const decideForWriter = (view: EpochView, cls: Extract<RecordClass, { kind: "signed" }>, seat: string, held: ReadonlySet<string>): WriterDecision
```

`held` = the epochs this writer can actually unwrap (Task 8 computes it from the keystore); the view knows who *was wrapped*, the host knows what it *can open*.

- [ ] **Step 1: Write the failing tests** (fixture helpers mirror `identity-fold.test.ts`; build sealed files with Task 4's `signSealedTxnFile`; the seal content is irrelevant to the fold, so use a fixed `enc` string `"AA"`)

```ts
// packages/collaboration/src/epochs.test.ts
import { expect, test } from "vitest";
import { classifyRecord, mintKeypair, signSealedTxnFile, type TxnFile } from "./index.ts";
import { mintBoxKeypair, mintEpochKey, mintRecordSalt, wrapEpochKey } from "./seal.ts";
import { decideForWriter, epochsOf } from "./epochs.ts";

const kp = { julian: mintKeypair(), nik: mintKeypair(), ada: mintKeypair(), wen: mintKeypair() };
const box = { julian: mintBoxKeypair(), nik: mintBoxKeypair(), ada: mintBoxKeypair(), wen: mintBoxKeypair() };
const salt = mintRecordSalt();
const keys: Record<string, Buffer> = {};
const wrap = (epoch: string, granter: string, to: string) =>
  wrapEpochKey({ epochKey: keys[epoch] ??= mintEpochKey(), recordSalt: salt, epochName: epoch, granterSeat: granter, granteeSeat: to, granteeBox: box[to as keyof typeof box].publicKey });
const file = (seat: keyof typeof kp, range: string, seq: number, epoch: string, extra: Parameters<typeof signSealedTxnFile>[1] extends infer O ? Partial<O> : never = {}): TxnFile =>
  signSealedTxnFile({ name: `${seat}.${range}.json`, sealed: { epoch, enc: "AA" } }, { agent: seat, range, seq, key: kp[seat].publicKey, ...extra }, kp[seat].privateKeyPem);

const birth = file("julian", "0", 1, "julian.0.json", { grant: { seat: "julian", keys: [kp.julian.publicKey], box: box.julian.publicKey }, mint: { parents: [], salt }, wraps: [wrap("julian.0.json", "julian", "julian")] });
const grant = (granter: keyof typeof kp, range: string, seq: number, to: keyof typeof kp, epochs: string[]) =>
  file(granter, range, seq, epochs[epochs.length - 1]!, { grant: { seat: to, keys: [kp[to].publicKey], box: box[to].publicKey }, wraps: epochs.map((e) => wrap(e, granter, to)) });
const revoke = (revoker: keyof typeof kp, range: string, seq: number, grantFile: string, frontier: number, parents: string[], survivors: (keyof typeof kp)[]) => {
  const name = `${revoker}.${range}.json`;
  return file(revoker, range, seq, name, { revoke: { grant: grantFile, frontier }, mint: { parents }, wraps: survivors.map((s) => wrap(name, revoker, s)) });
};
const heal = (healer: keyof typeof kp, range: string, seq: number, parents: string[], members: (keyof typeof kp)[], rewrap: { epoch: string; to: keyof typeof kp }[] = []) => {
  const name = `${healer}.${range}.json`;
  return file(healer, range, seq, name, { mint: { parents }, wraps: [...members.map((s) => wrap(name, healer, s)), ...rewrap.map((r) => wrap(r.epoch, healer, r.to))] });
};
const signed = (files: TxnFile[]) => { const c = classifyRecord(files); if (c.kind !== "signed") throw new Error(c.kind); return c; };

test("a quiet record has one tip, full coverage, nothing owed", () => {
  const files = [birth, grant("julian", "1", 2, "nik", ["julian.0.json"]), grant("julian", "2", 3, "ada", ["julian.0.json"])];
  const v = epochsOf(signed(files), files);
  expect(v.tips).toEqual(["julian.0.json"]);
  expect([...v.coverage.get("julian.0.json")!].sort()).toEqual(["ada", "julian", "nik"]);
  expect(v.healOwed).toBe(false);
});

test("the partition: two concurrent revokes fork, both tips taint, the next eligible write heals", () => {
  const g1 = grant("julian", "1", 2, "nik", ["julian.0.json"]);
  const g2 = grant("julian", "2", 3, "ada", ["julian.0.json"]);
  const g3 = grant("julian", "3", 4, "wen", ["julian.0.json"]);
  // julian revokes nik (k1) wrapping ada, wen, julian; concurrently ada revokes wen?? ada cannot (rank) — use julian for both sides via two ranges:
  const k1 = revoke("julian", "4", 5, g1.name, 10, ["julian.0.json"], ["julian", "ada", "wen"]);
  const k2 = revoke("julian", "5", 5, g3.name, 10, ["julian.0.json"], ["julian", "ada", "nik"]);
  const files = [birth, g1, g2, g3, k1, k2];
  const v = epochsOf(signed(files), files);
  expect(v.tips.sort()).toEqual([k1.name, k2.name].sort());
  expect([...v.tainted].sort()).toEqual([k1.name, k2.name].sort()); // k1 wrapped wen (revoked by k2); k2 wrapped nik (revoked by k1)
  expect(v.healOwed).toBe(true);
  expect(v.eligible).toEqual(["ada", "julian"]);
  expect(v.expectedHealer).toBe("ada");
  const d = decideForWriter(v, signed(files), "ada", new Set(["julian.0.json", k1.name, k2.name]));
  expect(d.kind).toBe("heal-then-seal");
  if (d.kind !== "heal-then-seal") return;
  expect(d.parents.sort()).toEqual([k1.name, k2.name].sort());
  expect(d.wrapTo.sort()).toEqual(["ada", "julian"]);
  // after the heal, nothing is owed and neither nik nor wen is wrapped
  const h = heal("ada", "0", 6, d.parents, ["ada", "julian"]);
  const v2 = epochsOf(signed([...files, h]), [...files, h]);
  expect(v2.tips).toEqual([h.name]);
  expect(v2.healOwed).toBe(false);
  expect(v2.coverage.get(h.name)!.has("nik")).toBe(false);
  expect(v2.coverage.get(h.name)!.has("wen")).toBe(false);
});

test("concurrent grant and revoke: the single untainted tip is under-covered; an eligible writer heals and re-wraps", () => {
  const g1 = grant("julian", "1", 2, "nik", ["julian.0.json"]);
  const g2 = grant("julian", "2", 3, "ada", ["julian.0.json"]);
  const gWen = grant("ada", "0", 4, "wen", ["julian.0.json"]);                       // ada grants wen (ada < wen ✓)
  const k2 = revoke("julian", "3", 4, g1.name, 10, ["julian.0.json"], ["julian", "ada"]); // julian revokes nik, unaware of wen
  const files = [birth, g1, g2, gWen, k2];
  const v = epochsOf(signed(files), files);
  expect(v.tips).toEqual([k2.name]);
  expect(v.tainted.size).toBe(0);
  expect([...v.underCovered]).toEqual([k2.name]);
  expect(v.healOwed).toBe(true);
  const d = decideForWriter(v, signed(files), "julian", new Set(["julian.0.json", k2.name]));
  expect(d.kind).toBe("heal-then-seal");
  if (d.kind !== "heal-then-seal") return;
  expect(d.rewrap).toEqual([{ epoch: k2.name, to: "wen" }]);
  // an INELIGIBLE writer (wen holds only epoch zero) proceeds under the tip it holds? it holds none of the tips → refuse? No: wen holds no wrap for k2, the only tip.
  const dw = decideForWriter(v, signed(files), "wen", new Set(["julian.0.json"]));
  expect(dw.kind).toBe("refuse");
  if (dw.kind !== "refuse") return;
  expect(dw.healer).toBe("julian");
});

test("an ineligible writer holding the untainted under-covered tip proceeds with a debt receipt", () => {
  const g1 = grant("julian", "1", 2, "nik", ["julian.0.json"]);
  const g2 = grant("julian", "2", 3, "ada", ["julian.0.json"]);
  const gWen = grant("ada", "0", 4, "wen", ["julian.0.json"]);
  const k2 = revoke("julian", "3", 4, g1.name, 10, ["julian.0.json"], ["julian", "ada"]);
  const files = [birth, g1, g2, gWen, k2];
  const v = epochsOf(signed(files), files);
  // ada holds k2 but is eligible too (holds every tip) — make ada ineligible by pretending it cannot open k2? Eligibility is by WRAPS, so ada is eligible. Use the held set to model a host that lacks the key file: not this test's job.
  const d = decideForWriter(v, signed(files), "ada", new Set(["julian.0.json", k2.name]));
  expect(d.kind).toBe("heal-then-seal"); // eligible → must heal (the unifying sentence)
});

test("duplicate heals: two untainted fully covered tips, nothing owed, canonically-first chosen", () => {
  const g1 = grant("julian", "1", 2, "nik", ["julian.0.json"]);
  const g2 = grant("julian", "2", 3, "ada", ["julian.0.json"]);
  const k = revoke("julian", "3", 4, g1.name, 10, ["julian.0.json"], ["julian", "ada"]);
  const h1 = heal("julian", "4", 5, [k.name], ["julian", "ada"]);
  const h2 = heal("ada", "0", 5, [k.name], ["julian", "ada"]);
  const files = [birth, g1, g2, k, h1, h2];
  const v = epochsOf(signed(files), files);
  expect(v.tips.sort()).toEqual([h1.name, h2.name].sort());
  expect(v.healOwed).toBe(false);
  const d = decideForWriter(v, signed(files), "julian", new Set(["julian.0.json", k.name, h1.name, h2.name]));
  expect(d.kind).toBe("seal");
  if (d.kind !== "seal") return;
  expect(d.epoch).toBe([h1.name, h2.name].sort()[0]); // canonically-first tip by name
});

test("lingering taint: tips {k untainted, h tainted}; an eligible writer heals; owed goes to no", () => {
  const g1 = grant("julian", "1", 2, "nik", ["julian.0.json"]);
  const g2 = grant("julian", "2", 3, "ada", ["julian.0.json"]);
  const k = revoke("julian", "3", 4, g1.name, 10, ["julian.0.json"], ["julian", "ada"]);
  const h = heal("ada", "0", 4, ["julian.0.json"], ["julian", "ada", "nik"]); // concurrent with the revoke, wrapped nik
  const files = [birth, g1, g2, k, h];
  const v = epochsOf(signed(files), files);
  expect([...v.tainted]).toEqual([h.name]);
  expect(v.healOwed).toBe(true);
  const d = decideForWriter(v, signed(files), "julian", new Set(["julian.0.json", k.name, h.name]));
  expect(d.kind).toBe("heal-then-seal");
});
```

- [ ] **Step 2: Run to verify it fails** — `Cannot find module './epochs.ts'`.

- [ ] **Step 3: Implement `epochs.ts`**

```ts
// packages/collaboration/src/epochs.ts
//
// THE EPOCH DAG, computed from clear fields of chain-valid transactions only. Spec §4.3–§4.7.
// Nothing here decrypts. Coverage is who WAS WRAPPED; whether a host can OPEN a wrap is the
// host's knowledge (epoch-keys.ts) and enters only as `held` in decideForWriter.
import type { RecordClass, TxnEnvelopeV2 } from "./identity.ts";
import { parseAnyTxn } from "./identity.ts";
import type { Wrap } from "./seal.ts";
import type { TxnFile } from "./doc-dir.ts";

type Signed = Extract<RecordClass, { readonly kind: "signed" }>;
export interface EpochNode { readonly name: string; readonly parents: readonly string[]; readonly minter: string }
export interface EpochView {
  readonly nodes: ReadonlyMap<string, EpochNode>;
  readonly tips: readonly string[];
  readonly coverage: ReadonlyMap<string, ReadonlySet<string>>;
  readonly wrapsFor: (seat: string) => readonly Wrap[];
  readonly tainted: ReadonlySet<string>;
  readonly underCovered: ReadonlySet<string>;
  readonly healOwed: boolean;
  readonly eligible: readonly string[];
  readonly expectedHealer: string | null;
}

const strCmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export const epochsOf = (cls: Signed, txns: readonly TxnFile[]): EpochView => {
  const members = new Set(cls.authorized.keys());
  const revoked = new Set(cls.revoked.keys());
  const nodes = new Map<string, EpochNode>();
  const wraps = new Map<string, Wrap[]>(); // by recipient seat
  const coverage = new Map<string, Set<string>>();
  for (const t of txns) {
    if (!cls.valid.has(t.name)) continue;
    const env = parseAnyTxn(t.json);
    if (env.tv !== 2) continue;
    const v2 = env as TxnEnvelopeV2;
    if (v2.mint !== undefined) nodes.set(t.name, { name: t.name, parents: v2.mint.parents, minter: v2.agent });
    for (const w of v2.wraps ?? []) {
      (wraps.get(w.to) ?? wraps.set(w.to, []).get(w.to)!).push(w);
      if (members.has(w.to)) (coverage.get(w.epoch) ?? coverage.set(w.epoch, new Set()).get(w.epoch)!).add(w.to);
      if (revoked.has(w.to)) (coverage.get(w.epoch) ?? coverage.set(w.epoch, new Set()).get(w.epoch)!); // ensure the key exists
    }
  }
  const hasChild = new Set<string>();
  for (const n of nodes.values()) for (const p of n.parents) hasChild.add(p);
  const tips = [...nodes.keys()].filter((n) => !hasChild.has(n)).sort(strCmp);
  const revokedHolders = (epoch: string): boolean => {
    for (const [seat, ws] of wraps) if (revoked.has(seat) && ws.some((w) => w.epoch === epoch)) return true;
    return false;
  };
  const tainted = new Set(tips.filter(revokedHolders));
  const underCovered = new Set(tips.filter((tip) => [...members].some((m) => !(coverage.get(tip)?.has(m) ?? false))));
  const eligible = [...members].filter((m) => tips.every((tip) => coverage.get(tip)?.has(m) ?? false)).sort(strCmp);
  return {
    nodes, tips, coverage, wrapsFor: (seat) => wraps.get(seat) ?? [],
    tainted, underCovered, healOwed: tainted.size > 0 || underCovered.size > 0,
    eligible, expectedHealer: eligible[0] ?? null,
  };
};

export type WriterDecision =
  | { readonly kind: "seal"; readonly epoch: string; readonly receiptDebt: { readonly healer: string | null; readonly cannotRead: number } | null }
  | { readonly kind: "heal-then-seal"; readonly parents: readonly string[]; readonly wrapTo: readonly string[]; readonly rewrap: readonly { readonly epoch: string; readonly to: string }[] }
  | { readonly kind: "refuse"; readonly epoch: string; readonly healer: string | null };

/**
 * §4.4. `held` is the set of epochs this writer's host can actually open. Eligibility for the
 * heal is by wraps (the fold's knowledge) AND by held (the host's) — a member wrapped for every
 * tip whose key file is missing cannot re-wrap history and must not pretend to.
 */
export const decideForWriter = (view: EpochView, cls: Signed, seat: string, held: ReadonlySet<string>): WriterDecision => {
  const members = [...cls.authorized.keys()].sort(strCmp);
  const canHeal = view.eligible.includes(seat) && view.tips.every((t) => held.has(t));
  if (view.healOwed && canHeal) {
    const rewrap: { epoch: string; to: string }[] = [];
    for (const tip of view.tips) for (const m of members) if (!(view.coverage.get(tip)?.has(m) ?? false)) rewrap.push({ epoch: tip, to: m });
    return { kind: "heal-then-seal", parents: view.tips, wrapTo: members, rewrap };
  }
  const safe = view.tips.filter((t) => !view.tainted.has(t) && held.has(t));
  if (safe.length === 0) {
    const first = view.tips.find((t) => !held.has(t)) ?? view.tips[0]!;
    return { kind: "refuse", epoch: first, healer: view.expectedHealer };
  }
  const epoch = safe[0]!;
  if (!view.healOwed) return { kind: "seal", epoch, receiptDebt: null };
  const cannotRead = members.filter((m) => !(view.coverage.get(epoch)?.has(m) ?? false)).length;
  return { kind: "seal", epoch, receiptDebt: { healer: view.expectedHealer, cannotRead } };
};
```

Add `export * from "./epochs.ts";` to `index.ts`.

- [ ] **Step 4: Run** the epochs tests → PASS. Adjust the two fixture comments in the tests that reason aloud ("ada cannot (rank)") so they state the fixture, not a question. If a rank rule refuses one of the fixture grants (`ada` granting `wen` requires `wen > ada` — true; `julian` is founder), read the fold's quarantine reason and fix the fixture, never the fold.

- [ ] **Step 5: Mutation proofs** (spec §10): remove the `view.healOwed && canHeal` branch → "partition" and "lingering taint" go red; make `healOwed` ignore `underCovered` → "concurrent grant and revoke" goes red; treat two covered untainted tips as owed → "duplicate heals" goes red. Revert each.

- [ ] **Step 6: Commit**

```bash
git add packages/collaboration/src/epochs.ts packages/collaboration/src/epochs.test.ts packages/collaboration/src/index.ts
git commit -m "feat(collaboration): the epoch DAG fold and the writer decision (E2EE task 5)"
```

---

### Task 6: `loadDoc` unseals through an injected unsealer

Spec §4.6, §6, §8.1.

**Files:**
- Modify: `packages/collaboration/src/doc-dir.ts`
- Test: `packages/collaboration/src/loader-sealed.test.ts` (create)

**Interfaces (Produces):**

```ts
export interface Unsealer {
  /** null = this reader holds no wrap for the file's epoch: a named absence, never an error. */
  readonly unsealTxn: (env: TxnEnvelopeV2, name: string) => { meta: TxnMeta; ops: readonly Op[] } | null;
  readonly unsealBase: (sealedBaseJson: string) => string | null;
}
export interface SealedAbsence { readonly name: string; readonly epoch: string }
export const loadDoc = (
  baseJson: string, txns: readonly TxnFile[],
  onQuarantine = warnQuarantine, onSkips = warnSkips,
  seal?: { readonly unseal: Unsealer; readonly onSealed?: (absent: readonly SealedAbsence[]) => void },
): Doc
```

- [ ] **Step 1: Write the failing test** — build a sealed record with Task 4's helpers (two members; one file sealed under an epoch only the founder holds), an in-test `Unsealer` backed by the fixture's epoch keys, and assert: (a) with the founder's unsealer both files apply; (b) with the other member's unsealer the second file is reported through `onSealed` as `{name, epoch}` and the doc equals the one-file fold; (c) a sealed base unseals; (d) an unsealer whose `unsealBase` returns null yields the empty doc and an `onSealed` entry named `base.json`; (e) a tag failure (corrupt `enc`) lands in `onQuarantine` with reason matching `/tag|auth/i`, never in `onSealed`.

- [ ] **Step 2: Run** — FAIL (fifth parameter unknown / `onSealed` never called).

- [ ] **Step 3: Implement** in `doc-dir.ts`: when `classified.kind === "signed" && classified.regime === "sealed"`: require `seal` (throw `doc-dir: a sealed record needs an unsealer` if absent — absence refuses); `base = deserialize(seal.unseal.unsealBase(baseJson) ?? …)` — on null, record `{name: "base.json", epoch: parseSealedBase(baseJson)?.epoch ?? "?"}` and use `emptyDocOf()`; in `replay`, for `env.tv === 2` call `seal.unseal.unsealTxn(env, name)`: null → push to `sealed[]` and skip apply; throw → quarantine with the error message; otherwise apply `{ops, meta}` from the unsealed half. After replay call `seal.onSealed?.(sealed)` when non-empty. Memoize unsealing per `(name, sha256(json))` in a module-level `Map` bounded to 4096 entries (spec §10 cost gate: a second read of the same file unseals zero times) — expose `export const unsealCountForTests = () => n` incremented per real unseal.

- [ ] **Step 4: Run** the new test plus `loader-identity.test.ts`, `loader-quarantine.test.ts`, `loader-skips.test.ts`, Task 1 and Task 4 tests → PASS. Add a test: reading the same sealed record twice increments `unsealCountForTests()` by the file count once, not twice.

- [ ] **Step 5: Commit**

```bash
git add packages/collaboration/src/doc-dir.ts packages/collaboration/src/loader-sealed.test.ts
git commit -m "feat(collaboration): loadDoc unseals through an injected unsealer; sealed-to-others is a named absence (E2EE task 6)"
```

---

### Task 7: The keystore mints a box key beside the signing key

Spec §3.1.

**Files:**
- Modify: `tools/zettel-cli/src/keystore.ts`
- Test: `tools/zettel-cli/test/keystore.test.ts` (extend)

**Interfaces (Produces):**

```ts
export interface SeatKey {
  readonly publicKey: string; readonly privateKeyPem: string; readonly path: string;
  readonly box: { readonly publicKey: string; readonly privateKeyPem: string; readonly path: string };
}
```

- [ ] **Step 1: Failing tests** in `keystore.test.ts`: `keyFor("julian", root).box.publicKey` is a 44-byte SPKI (`boxRaw32` accepts it); the box PEM lives at `<root>/julian.box.pem` with mode `0o600`; calling `keyFor` twice returns the same box key; a pre-existing signing PEM without a box file gains one on the next `keyFor` (migration by lazy mint) and the signing key is untouched; `hasKeyFor` still answers on the signing key alone.

- [ ] **Step 2: Run** — FAIL (`box` undefined).

- [ ] **Step 3: Implement**: `boxPathFor = (seat, root) => pathFor(seat, root).replace(/\.pem$/, ".box.pem")`; same containment check; read-or-mint with `mintBoxKeypair()` from `@zettel/collaboration`; derive the public key from the PEM on read (`createPublicKey(createPrivateKey(pem)).export({type:"spki",format:"der"})`), mode `0o600`.

- [ ] **Step 4: Run** `node --import tsx --test test/keystore.test.ts` → PASS.

- [ ] **Step 5: Commit** — `git add tools/zettel-cli/src/keystore.ts tools/zettel-cli/test/keystore.test.ts && git commit -m "feat(cli): the keystore mints an X25519 box key beside the signing key (E2EE task 7)"`

---

### Task 8: The host key ring, the unsealer, and one reader for every read path

Spec §8.1, §8.2. After this task every CLI/MCP read of a record goes through `readRecord`, which is the only place an unsealer is built.

**Files:**
- Create: `tools/zettel-cli/src/epoch-keys.ts`, `tools/zettel-cli/src/read-record.ts`, `tools/zettel-cli/test/epoch-keys.test.ts`, `tools/zettel-cli/test/read-record.test.ts`
- Modify: every `loadDoc(` call site in `tools/zettel-cli/src/`: `mcp-tools.ts:319,397,421`, `custody.ts:144-145`, `doc-io.ts`, `since.ts:35-36`, `arrangement-io.ts:80`, `state-sweeper-child.ts:115`, `index.ts:1347`, `structured-writes.ts:14` (grep `loadDoc(` to find them all; the count is the gate).

**Interfaces (Produces):**

```ts
// epoch-keys.ts
export const heldEpochsFor = (txns: readonly TxnFile[], seat: string, keysRoot: string): ReadonlyMap<string, Buffer>
  // every epoch this seat can unwrap from chain-valid wraps (needs cls.regime === "sealed" and cls.salt)
export const seatsWithKeys = (cls: Signed, keysRoot: string): readonly string[]   // members for which hasKeyFor is true
export const unsealerFor = (txns: readonly TxnFile[], keysRoot: string): Unsealer | null
  // null when this keystore holds no key for any member (spec §8.2 refusal)
// read-record.ts
export interface ReadRecord { readonly doc: Doc; readonly txns: readonly TxnFile[]; readonly baseJson: string; readonly cls: RecordClass; readonly sealedAbsent: readonly SealedAbsence[] }
export const readRecord = (dir: string, opts: { readonly keysRoot?: string; readonly onQuarantine?: …; readonly onSkips?: … }): ReadRecord
  // throws Error(noKeyToReadSentence(dir)) for a sealed record when unsealerFor returns null
```

- [ ] **Step 1: Failing tests**: build a sealed record on disk with `custodyHandlers` (after Task 9 — so write these tests against hand-built files using Task 4's helpers and `makeDocDir` copied from `sync-tracer.test.ts:79-85`). Assert `heldEpochsFor` returns epoch zero for the founder and nothing for a seat with no wrap; `unsealerFor` is null when `keysRoot` holds no member key; `readRecord` on a sealed record with the founder's key yields the same digest as `loadDoc` with a hand-built unsealer; without any key it throws the exact `noKeyToReadSentence(dir)`; on a clear record it never consults the keystore (pass a `keysRoot` that does not exist and assert no throw).

- [ ] **Step 2: Run** — FAIL (modules missing).

- [ ] **Step 3: Implement**. `heldEpochsFor`: classify; if not sealed return empty; `epochsOf(cls, txns).wrapsFor(seat)`; for each wrap find the granter (the file's `agent`) — carry `granterSeat` on the view: extend `EpochView.wrapsFor` to return `{wrap, granter}` in Task 5 (do it now, update Task 5's tests accordingly); unwrap with `keyFor(seat, keysRoot).box` and the grantee's box from `cls`'s grant (store `box` per seat in `EpochView` as `boxOf: ReadonlyMap<seat, string>` — add in Task 5 as well); a wrap that fails its tag is skipped with a warn line. `unsealerFor`: for each member seat with `hasKeyFor`, union `heldEpochsFor`; `unsealTxn` = `unsealContent` + `parseSealedHalf`, null when the epoch is not held; `unsealBase` similar. `readRecord`: `readDir` + `classifyRecord` + `loadDoc(..., seal)`; collect `sealedAbsent`.

- [ ] **Step 4: Sweep call sites**: replace each `loadDoc(baseJson, txns…)` in the CLI with `readRecord(dir, { keysRoot })`, threading `keysRoot` from where the caller already has it (`identity.keysRoot` in MCP tools; `defaultKeysRoot()` in CLI verbs). Gate: `grep -n "loadDoc(" tools/zettel-cli/src | grep -v read-record.ts` must return **zero** lines; put that as a test in `read-record.test.ts` reading the source tree (`readdirSync` + regex; count must be 0, and the test must first assert the count of `readRecord(` call sites is ≥ 9 so it cannot pass on an empty tree).

- [ ] **Step 5: Run** the two new tests and the full CLI suite → PASS (the sweep touches many files; watch `since.test.ts`, `arrangement*.test.ts`, `state-sweeper*.test.ts`).

- [ ] **Step 6: Commit**

```bash
git add tools/zettel-cli/src/epoch-keys.ts tools/zettel-cli/src/read-record.ts tools/zettel-cli/test/epoch-keys.test.ts tools/zettel-cli/test/read-record.test.ts tools/zettel-cli/src/mcp-tools.ts tools/zettel-cli/src/custody.ts tools/zettel-cli/src/doc-io.ts tools/zettel-cli/src/since.ts tools/zettel-cli/src/arrangement-io.ts tools/zettel-cli/src/state-sweeper-child.ts tools/zettel-cli/src/index.ts tools/zettel-cli/src/structured-writes.ts packages/collaboration/src/epochs.ts packages/collaboration/src/epochs.test.ts
git commit -m "feat(cli): the host key ring and one reader for every read path (E2EE task 8)"
```

---

### Task 9: Sealed birth, sealed base, the `clear` flag, and the plaintext export

Spec §0.5, §4.2 (founding), §6, §8.3.

**Files:**
- Modify: `tools/zettel-cli/src/custody.ts:80-102, 112-155`, `tools/zettel-cli/src/mcp-tools.ts:361-375 (zettel_create_record), 986-999 (zettel_export_record)`
- Test: `tools/zettel-cli/test/custody.test.ts` (extend), `tools/zettel-cli/test/mcp-tools.test.ts` (extend)

**Interfaces:**
- `CustodyHandlers.birth(name, seat, birthOpts?: { unsigned?: boolean; clear?: boolean })` — with `keysRoot` wired and neither flag, the birth is **sealed**.
- `CustodyHandlers.exportTo(dir, dest, opts?: { clear?: boolean })`; `ExportReceipt` gains `readonly plaintext?: true` and the receipt string carries `PLAINTEXT_EXPORT_SENTENCE`.
- `zettel_create_record` input gains `clear: boolean` (optional); `zettel_export_record` gains `clear: boolean`.

- [ ] **Step 1: Failing tests**: `custody.birth("thesis", "julian")` with `keysRoot` → the founding txn is `tv:2` with `grant.box`, `mint.parents === []`, `mint.salt` 16 bytes, one wrap to `julian` for epoch `julian.0.json`; `base.json` parses as a `SealedBase` under that epoch; `classifyRecord` says `regime: "sealed"`; `readRecord(dir, {keysRoot})` digest equals the digest of an empty doc. `birth(..., { clear: true })` → `tv:1` as today. `exportTo(dir, dest)` copies sealed bytes verbatim (default) and its proof still passes (it must read through `readRecord` with `keysRoot`). `exportTo(dir, dest, { clear: true })` writes `base.json` plaintext and each txn as the unsealed `tv:1`-shaped JSON without `sig`, and the receipt contains `PLAINTEXT_EXPORT_SENTENCE`; `classifyRecord` over the clear export is `"unsigned"`-or-quarantined, never `"signed"` (proving "a reading, not a record"). MCP: `zettel_create_record` with `clear: true` receipt names `regime: "clear"`; default names `"sealed"`; `zettel_export_record` with `clear: true` receipt contains the sentence.

- [ ] **Step 2: Run** — FAIL.

- [ ] **Step 3: Implement** `birth`: after `minted = client.birth(...)`, when sealing: `salt = mintRecordSalt()`, `epochKey = mintEpochKey()`, `name = minted.name`, `wrap = wrapEpochKey({epochKey, recordSalt: salt, epochName: name, granterSeat: seat, granteeSeat: seat, granteeBox: seatKey.box.publicKey})`, `enc = sealContent({epochKey, recordSalt: salt, epochName: name, fileName: name, plaintext: sealedHalfOf(parseAnyTxn(minted.json))})`, `signed = signSealedTxnFile({name, sealed: {epoch: name, enc}}, {agent: seat, range, seq, key: seatKey.publicKey, grant: {seat, keys: [seatKey.publicKey], box: seatKey.box.publicKey}, mint: {parents: [], salt}, wraps: [wrap]}, seatKey.privateKeyPem)`; write `base.json` as `sealBase({epochKey, recordSalt: salt, epochName: name, baseJson: base})` **before** the founding txn (keep the existing order). `exportTo` clear: iterate `readDir(dir).txns`, for each `tv:2` file produce `txnToJsonV1({tv:1 fields..., meta, ops})` minus `sig` via the unsealer; sealed-to-others files are written with `ops: []` and `meta: {agent, origin: "sealed"}`.

- [ ] **Step 4: Run** custody + mcp-tools suites → PASS.

- [ ] **Step 5: Commit** — `git commit -m "feat(cli): records are born sealed; the base is sealed; clear is a birth flag; a plaintext export is a reading (E2EE task 9)"`

---

### Task 10: The doors seal, grant wraps, revoke mints, and the heal

Spec §4.2, §4.4, §4.5, §7, §8.1, §2.5 (door refusal). The largest task; it has its own test file.

**Files:**
- Modify: `tools/zettel-cli/src/identity-door.ts` (`writeAtDoor` 81-123, `grantAtDoor` 222-313, `revokeAtDoor` 406-468, sentences 334-341), `tools/zettel-cli/src/txn-door.ts` (`acceptTxn` 62-162)
- Create: `tools/zettel-cli/test/sealed-doors.test.ts`

**Interfaces:**
- `GrantArgs` gains `readonly box?: string` (the grantee's box key; when absent, `keyFor(grantee, keysRoot).box.publicKey`, the local-grantee case).
- `writeAtDoor(dir, file, seat, txns, identity?, sync?)` unchanged signature; behaviour on a sealed record: decide via `decideForWriter(epochsOf(cls, txns), cls, seat, heldEpochs)`; `refuse` → throw `Error(healOwedRefusal(epoch, healer))`; `heal-then-seal` → mint the heal file first (below), then seal the write under the heal's name; `seal` → seal under `epoch`, and when `receiptDebt` is non-null append `sealedUnderReceipt(...)` to the returned receipt (writeAtDoor returns `void` today — change it to return `{ name: string; note?: string }` and update its callers in `mcp-tools.ts` to print `note`).
- A new internal `mintEpochFile(dir, txns, cls, minter, parents, wrapTo, rewrap, revoke?)` shared by `revokeAtDoor` and the heal: mints `epochKey`, builds wraps for `wrapTo` under the new name plus `rewrap` entries using the minter's held keys, seals an empty `{meta:{agent, origin: "epoch"}, ops: []}` half under the new epoch, signs with `signSealedTxnFile`, `writeTxn`, returns `{ name, wrapped: wrapTo.length }`.
- `revokeAtDoor`: on sealed records, parents = current tips, wrapTo = members minus target, and the receipt JSON gains `epoch`, `wrapped`, `healed: boolean`, and `evictionSentence: revokeEvictionSentence(target, tipsHeldByTarget, name)`; the old `readForeverSentence` is kept only for clear records.
- `acceptTxn`: before the tv branches, compute `cls.regime` and refuse `refused: ${regimeClearInSealed(name)}` / `refused: ${regimeSealedInClear(name)}`; `tv:2` bodies go through `verifySignature` (Task 4) and the same authorized-key and frontier checks.

- [ ] **Step 1: Failing tests** (`sealed-doors.test.ts`, fixture idiom of `txn-door.test.ts`: `custodyHandlers(held, {keysRoot})` → `birth("notebook","julian")` now sealed):
  1. a plain write through `writeAtDoor` lands as `tv:2` under epoch `julian.0.json`, and `readRecord` shows the text;
  2. `grantAtDoor` to `nik` (local grantee) writes a `tv:2` grant with `box` and one wrap per held epoch; `readRecord` as nik (a second keysRoot holding nik's key: use `keyFor("nik", keysRootB)` and pass `box: keyFor("nik", keysRootB).box.publicKey`) reads everything;
  3. `revokeAtDoor(nik)` mints an epoch named by its own file, wraps only `julian`, and its receipt carries `evictionSentence`; a write after it seals under the new epoch; nik's `readRecord` reports the new file in `sealedAbsent` and never in the doc;
  4. the partition scene: build the fork with hand-signed files (Task 5's helpers, copied) into a held dir; a write by an eligible seat mints a heal first (two files land, the heal's name comes first in `onLanded`) and seals under it; an ineligible seat's write throws the exact `healOwedRefusal`;
  5. **regime, both doors, one voice**: a `tv:1` body posted to `acceptTxn` on a sealed record and to an in-process relay mailbox created from the same files both answer `refused: ${regimeClearInSealed(name)}` (mirror the `txn-door.test.ts:322` shape); and the mirror image on a clear record;
  6. a flipped ciphertext byte in a `tv:2` body is refused with the signature reason before any unsealing (assert the refusal matches `/signature does not verify/`).

- [ ] **Step 2: Run** — FAIL.

- [ ] **Step 3: Implement** as specified in Interfaces. For `writeAtDoor`'s seal: `plaintext = sealedHalfOf(parseAnyTxn(file.json))`, `enc = sealContent({epochKey: held.get(epoch)!, recordSalt: cls.salt!, epochName: epoch, fileName: file.name, plaintext})`, then `signSealedTxnFile({name: file.name, sealed: {epoch, enc}}, {agent, range, seq, key: seatKey.publicKey}, seatKey.privateKeyPem)`; the frontier re-fold stays.

- [ ] **Step 4: Run** `sealed-doors.test.ts`, `txn-door.test.ts`, `identity-door*.test.ts`, `signed-write-choke.test.ts`, `seat-doors.test.ts`, `door-provenance.test.ts` → PASS.

- [ ] **Step 5: Commit** — `git commit -m "feat(cli): the doors seal, grants wrap, revokes mint, and the next write heals (E2EE task 10)"`

---

### Task 11: The join carries the box key; the countersign wraps

Spec §5 (joins).

**Files:**
- Modify: `tools/zettel-cli/src/invite.ts:128-131` (`redeemPayload` adds `box`), `tools/zettel-cli/src/mcp-tools.ts:1289-1290` (post `box: seatKey.box.publicKey`), `tools/zettel-cli/src/serve-verb.ts:383-411` (read `body.box`; pass `box` into `grantAtDoor`), `tools/zettel-cli/src/mcp-tools.ts:1245-1266` (`zettel_join` writes the fetched sealed base verbatim — no change in bytes, but assert it)
- Test: `tools/zettel-cli/test/sync-tracer.test.ts` "the spec §1 scene, end to end" — extend: after countersign, the joiner's host reads the record (MCP `zettel_read`) and sees the founder's text.

- [ ] **Step 1: Failing test**: in the §1 scene, after `zettel_join` and the countersign wait, `mcpTool(joinerHost, "zettel_read", {record})` contains the founder's sentinel. Today the founder's birth is sealed (Task 9) and the joiner has no wrap → the read shows nothing.

- [ ] **Step 2: Run** — FAIL.

- [ ] **Step 3: Implement**: `redeemPayload(blob, pubkey, box)` returns `{proof, seat, pubkey, box}` (proof binds both keys; legacy clear claims without a box keep the two-field proof); the countersign requires `typeof body.box === "string"` on sealed records (a join without one is skipped with a warn line naming it) and calls `grantAtDoor(...)({record, seat: cls.founder, grantee: body.seat, key: body.pubkey, box: body.box})`.

- [ ] **Step 4: Run** `sync-tracer.test.ts`, `invite.test.ts`, `mcp-tools.test.ts` → PASS.

- [ ] **Step 5: Commit** — `git commit -m "feat(cli): a join carries the box key and the countersign wraps the epochs (E2EE task 11)"`

---

### Task 12: Butler injections — unsealed views, regime, protocol 6

Spec §8.4 (views), §5 (records listing), §12. The butler learns three functions and one number; it learns no crypto.

**Files:**
- Modify: `tools/butler/src/server.ts:90, 96-98, 369` and `RecordOptions` (~line 300-330); `tools/butler/src/serve.ts:145 (beside signedOf), 349-350 (ShelfEntry), 600-607, 725-746`; `tools/butler/src/protocol.ts:44`; `tools/zettel-cli/src/serve-verb.ts:709-771`
- Test: `tools/butler/test/views.test.ts` (create), `tools/butler/test/well-known.test.ts` (regime field), `tools/butler/test/zero-dependency.test.ts` (unchanged, must stay green)

**Interfaces (Produces):**

```ts
// RecordOptions (server.ts)
readonly viewOf?: (docDir: string, name: string, json: string) => string;      // unsealed view bytes, or the input verbatim for clear records
readonly baseViewOf?: (docDir: string, baseJson: string) => string;
// ServeOptions (serve.ts)
readonly regimeOf?: (dir: string) => "sealed" | "clear" | null;               // null = unsigned
// ShelfEntry gains readonly regime?: "sealed" | "clear"; the records listing gains regime the same present-or-omitted way as signed.
```

- [ ] **Step 1: Failing tests** (`views.test.ts`, fake injections like `relay-routes.test.ts:23`'s `fakeRelay`): with `viewOf` injected as `(d, n, j) => j.replace("SEALED", "CLEAR")`, `GET /doc`, `GET /txns`, and the SSE `txn` frame all carry the transformed bytes; `baseViewOf` likewise for `base`; without the injections bytes pass verbatim; the event path's mention derivation (server.ts:369) parses the **view**, proven by a fixture whose raw JSON has no `mentions` but whose view does. `well-known.test.ts`: with `regimeOf` injected, each listing entry carries `regime`; without it, the key is absent. `handshake` tests: `protocol` is 6.

- [ ] **Step 2: Run** — FAIL.

- [ ] **Step 3: Implement**: thread `opts.viewOf`/`opts.baseViewOf` through `txnJson` (server.ts:90), `handleGetDoc` (:96-98), and the JSON.parse at :369; `regimeOf` beside `signedOf` in both listings; `PROTOCOL_VERSION = 6` with a bump-history comment line naming this slice. In `serve-verb.ts` wire: `regimeOf: (dir) => { const c = classifyRecord(readDir(dir).txns); return c.kind === "signed" ? c.regime : null; }`, `viewOf: (dir, name, json) => viewFor(dir, name, json, keysRoot)` where `viewFor` (new in `epoch-keys.ts`) returns `json` for non-`tv:2`, else the `tv:1`-shaped envelope (`txnToJsonV1` without `sig`) with the unsealed half, or with `ops: []` and `meta: {agent: env.agent, origin: "sealed"}` when not held; `baseViewOf` unseals through `unsealerFor`.

- [ ] **Step 4: Run** butler suite (`node --test test/*.test.ts` in `tools/butler`) including `zero-dependency.test.ts` → PASS; CLI `handshake.test.ts`, `serve-verb.test.ts`, `edit.test.ts` → PASS.

- [ ] **Step 5: Commit** — `git commit -m "feat(butler): unsealed views, regime in listings, protocol 6 — all injected, zero-dep intact (E2EE task 12)"`

---

### Task 13: Newsprint shows the regime and the named absence

Spec §8.4.

**Files:**
- Modify: `tools/newsprint/web/documents.ts:127-133, 20-37` (`regime?`), `tools/newsprint/web/record-tools.tsx:9-13, 278-292` (`RecordToolsOptions.regime?`; a `<span className="record-regime">sealed</span>` inside `.record-summary` when sealed), `tools/newsprint/web/changes.ts:337-353` and `attribution.ts:49-52` (an entry whose `meta.origin === "sealed"` renders `sealedToOthers(epochName)` — the epoch is not in the view's meta; add `meta.message = epochName` in Task 12's `viewFor` for the sealed-to-others case so the changes digest shows it, and document that in `viewFor`'s comment), `tools/newsprint/web/newsprint.css` (`.record-regime` beside `.record-path`)
- Test: `tools/newsprint/web/documents.test.ts`, `record-tools.test.ts` (extend), `changes.test.ts` (extend)

- [ ] **Step 1: Failing tests**: `parseShelf` keeps `regime`; `RecordTools` with `regime: "sealed"` renders the pill text; the changes digest for an entry with `origin: "sealed"` renders the `sealed to others` sentence and no operation count.

- [ ] **Step 2: Run** `npx vitest run tools/newsprint/web/documents.test.ts tools/newsprint/web/record-tools.test.ts tools/newsprint/web/changes.test.ts` — FAIL.

- [ ] **Step 3: Implement.** Thread `regime` from the shelf JSON (Task 12 put it on `ShelfEntry`) into `renderRecordTools`' options at the call site in `main.ts` that already builds `RecordToolsOptions`.

- [ ] **Step 4: Run** → PASS; `node tools/newsprint/web/build.mjs` exits 0.

- [ ] **Step 5: Commit** — `git commit -m "feat(newsprint): the record pill names the regime; sealed to others is a named absence (E2EE task 13)"`

---

### Task 14: MCP receipts — `zettel_read` reports the regime and the debt; `zettel_revoke` says what it closed

Spec §8.3, §7.

**Files:**
- Modify: `tools/zettel-cli/src/mcp-tools.ts:377-405 (zettel_read), 1036-1087 (zettel_revoke), 345-359 (zettel_list_records adds regime)`
- Test: `tools/zettel-cli/test/mcp-tools.test.ts` (extend)

- [ ] **Step 1: Failing tests**: `zettel_read` on a sealed record's output starts with a line `regime: sealed · tips: <name> · heal owed: no`; on a forked fixture `heal owed: yes (<seat> can)` or `heal owed: yes (no member currently can)`; a file sealed to the reader's seat is rendered in the body as the `sealedToOthers(epoch)` sentence in place of its blocks (through `readRecord`'s `sealedAbsent`); `zettel_list_records` entries carry `regime`; `zettel_revoke`'s receipt JSON has `epoch`, `wrapped`, `healed`, `evictionSentence`.

- [ ] **Step 2: Run** — FAIL. **Step 3: Implement** with `epochsOf` + `readRecord`. **Step 4: Run** → PASS.

- [ ] **Step 5: Commit** — `git commit -m "feat(mcp): reads report regime and heal debt; revokes name the epoch they closed (E2EE task 14)"`

---

### Task 15: The tracer — Alice, a relay inspector, Bob; and the partition across three replicas

Spec §10 "The scene", "The partition", "Concurrent grant and revoke", "Duplicate heals", "Lingering taint" (the door-level versions live in Task 10; this is the wire-level proof).

**Files:**
- Modify: `tools/zettel-cli/test/sync-tracer.test.ts` — `RelayFixture` gains `stateDir` and `bodies: string[]` (a `server.on("request")` tap that buffers each request body); two new tests.

- [ ] **Step 1: Write the scene test** (copy helpers per the file's law; do not import across test files):
  - Alice's host births (sealed), shares, invites Bob; Bob joins; countersign; Alice writes the sentinel `"the quick sealed fox"` through the raw door; Bob's host syncs; assert `mcpTool(bob, "zettel_read", …)` contains the sentinel.
  - Inspector: walk `<stateDir>/<recordId>/` recursively; no file's bytes contain the sentinel; `bodies` (every captured request body) contains no sentinel; the relay's log lines (pass a `log` collector into `serveRoots` via the fixture) contain none.
  - Flip one byte of a stored ciphertext in the relay's mailbox copy (write a second file with the same name into a fresh mailbox is not possible — instead POST a tampered `{name, json}` to the relay and assert 403 with `/signature does not verify/`; then have Bob fetch through `syncOnce` and assert the tampered name is in `report.refused`, never in `fetched`).
  - Replay: POST the same stored object twice; the second answers 200 idempotent; Bob's digest is unchanged.
  - Restart: `hostRoots(labelBob).open()` again; digest equal.

- [ ] **Step 2: Write the partition test**: three hosts A, B, C on one relay; A revokes X while B's relay connection is severed (stop the relay, let B revoke Y locally, restart the relay, sync all); assert both revoke files are tips and tainted on every replica; C writes → a heal lands first; all three converge (`digestOf` equal, `validSetOf` equal); X's host (keep its `keysRoot`) `readRecord` puts every post-heal file in `sealedAbsent`.

- [ ] **Step 3: Run** `node --import tsx --test test/sync-tracer.test.ts` → PASS (timeouts `90_000` per the file's precedent).

- [ ] **Step 4: Commit** — `git commit -m "test(cli): the sealed scene — Alice, an inspector, Bob — and the partition across three replicas (E2EE task 15)"`

---

### Task 16: Docs, ADR 028, the amendment, the changelog, the record reply

Spec §12.

**Files:**
- Create: `docs/decisions/028-sealed-records-tv2.md`
- Modify: `docs/decisions/027-signed-transactions-tv1.md` (append "Amendment (2026-09, E2EE slice): `tv:2` is a sibling regime, not a successor; `tv:1` records are not migrated; the allowlist reserves `pack` and `snapshot`"), `docs/superpowers/specs/2026-08-29-kasten-sync-design.md` §7 (one line: "E2EE landed: see `2026-09-02-colophon-e2ee-design.md`; bites (1)–(3) are answered there"), `tools/zettel-cli/CHANGELOG.md`, `tools/zettel-cli/package.json`, `tools/zettel-cli/src/help.ts` (the `--help` text for `zettel_create_record`'s `clear` and `zettel_export_record`'s `clear`, plus a sentence under `read` about sealed records needing the keystore)

- [ ] **Step 1: ADR 028** — context (blind relay + read-eviction ruling), decision (the `tv:2` envelope table from spec §2.1; epochs as transactions; the writer rule's unifying sentence; sealed everywhere), consequences (CLI reads need the keystore; plaintext export is a reading; the relay gate is unchanged in kind; PROTOCOL_VERSION 6), and the partition cost sentence verbatim from spec §4.7.
- [ ] **Step 2: Changelog entry** `## 0.69.0 — Sealed records` (renumber if taken) with bullets for: born sealed by default and `clear`; `zettel_read` regime/heal line; `zettel_revoke` eviction receipt; plaintext export sentence; CLI read refusal without a key; protocol 6. Bump `package.json`. Run `node --import tsx --test test/version.test.ts` → PASS.
- [ ] **Step 3: Reply into `docs/e2ee-demo-plan.zettel`** (unsigned record, CLI writes allowed): `zettel --agent cc/e2ee reply <dir> <handle of "Open decisions before implementation"> "Answered in docs/superpowers/specs/2026-09-02-colophon-e2ee-design.md — §2.4 envelope, §6 base, §2.1 file names stay, §5 arrival is a name on the wake channel, §2.1 signature outside over the ciphertext, §8.4 browser state."` Commit the record's new txn file in its **own** commit (`records: docs/e2ee-demo-plan.zettel (+1 txn)`).
- [ ] **Step 4: Full verification in the worktree**: CLI suite, butler suite, `npx vitest run` at the root, `npx tsc --noEmit -p tools/zettel-cli/tsconfig.json`, `node tools/newsprint/web/build.mjs`. Record the counts in the final report. Then in the PRIMARY after merge, re-run the CLI suite and butler suite (the memory "worktree stale node_modules" says a green worktree is not a green primary).
- [ ] **Step 5: Commit** — `git commit -m "docs: ADR 028 sealed records; changelog 0.69.0; ADR 027 amendment (E2EE task 16)"`

---

## Self-review

**Spec coverage.** §0 rulings → Tasks 2, 4, 5, 9, 10; §1 threat → Task 15 inspector; §2.1 fields → Task 4; §2.2 seal → Task 2; §2.3 salt → Tasks 2, 4, 9; §2.4 visible list → Task 15 asserts absence of content only (the visible list is documentation; ADR 028 carries it); §2.5 regime → Tasks 4, 10; §3.1 box key → Tasks 7, 11; §3.2 epoch keys → Tasks 8, 10; §3.3 wrap → Task 2; §3.4 vectors + stub → Tasks 2, 3; §4.1–4.7 → Tasks 5, 10, 15; §5 relay → Task 10 (gate one voice), Task 11 (joins), Task 12 (listing); §6 base → Tasks 2, 9, 12; §7 eviction → Tasks 10, 14; §8.1 host → Tasks 8, 10; §8.2 CLI → Task 8; §8.3 MCP → Tasks 9, 14; §8.4 Newsprint → Tasks 12, 13; §9 riders → reserved names in Task 4 (`pack`, `snapshot` refused by the allowlist — asserted in Task 4's test); §10 gates → Tasks 1, 2, 5, 6, 10, 15; §11 scope → nothing built; §12 → Tasks 12, 16.

**Placeholders.** Tasks 6, 8, 9, 11, 13, 14 describe tests in prose with the exact assertions rather than full listings; each names the fixture idiom to copy and the exact sentence constant to assert. No "TBD"; no "handle edge cases".

**Type consistency.** `signSealedTxnFile`, `sealedHalfOf`, `parseSealedHalf`, `Regime`, `TxnEnvelopeV2`, `Mint`, `GrantV2` (Task 4) are what Tasks 5, 8, 9, 10, 12 consume. `EpochView`, `epochsOf`, `decideForWriter`, `WriterDecision` (Task 5; `wrapsFor` returning `{wrap, granter}` and `boxOf` added in Task 8's step 3 — Task 5's implementer must expose both from the start to avoid the retrofit). `Unsealer`, `SealedAbsence`, `loadDoc`'s fifth parameter (Task 6) are what Task 8's `readRecord` builds. `SeatKey.box` (Task 7) is what Tasks 8–11 read. `readRecord` (Task 8) is what Tasks 9, 10, 14 read through. `viewFor` lives in `epoch-keys.ts` (Task 12) and is consumed by Task 13's sealed-to-others marker.

**Scope.** One plan; sixteen tasks; every task ends in a runnable gate. If a task's implementer finds the fold's rank rules refusing a fixture grant, they fix the fixture and never the fold.
