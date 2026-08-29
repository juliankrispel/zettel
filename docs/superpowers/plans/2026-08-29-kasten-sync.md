# Kasten Sync Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Two Kasten hosts share one signed record through a dumb self-hostable
store-and-forward relay: share, invite/join, converge, revoke under a counter frontier.

**Architecture:** The relay is a mailbox keyed by `recordId = sha256(founding txn bytes)`
with one reflex (a chain-validity spam gate run over its own copy); sync is set
reconciliation on `(name, sha256)` manifest entries; revocation is a `revoke` txn field
enforced in the fold (convergence) AND at every door (receipts). Hosts re-verify all
arrivals at their own doors; the relay makes no truth.

**Tech Stack:** TypeScript, `node:crypto` only (no new deps). Butler stays
zero-dependency (`import type` only). Relay + sync live in `tools/zettel-cli`;
primitives in `packages/collaboration`.

**Spec:** `docs/superpowers/specs/2026-08-29-kasten-sync-design.md` (the binding
authority; its §5 frontier semantics and §4 collision semantics resolve every conflict).
ADR 027 (`docs/decisions/027-signed-transactions-tv1.md`) is amended by Task 1.

## Global Constraints

- Butler tests run under plain `node --test test/*.test.ts` — **no value imports that
  reach `@zettel/*`** (`.js`-suffixed internal imports fail bare node). Butler source
  takes injected hooks; `import type` only.
- CLI tests: `node --import tsx --test test/*.test.ts` (from `tools/zettel-cli`).
  Collaboration tests: `npx vitest run packages/collaboration` **from the repo root**
  (root-relative include patterns; running inside the package collects zero files).
- Shell: `cd X; cmd` — never `cd X && cmd` (nvm-wrapped `cd` can exit nonzero).
- **No test may touch real `~/.local/share|state|config` paths.** Every `cmdServe`,
  relay, keystore, and sync-state call in tests injects temp roots; spawned processes
  get `XDG_DATA_HOME`/`XDG_STATE_HOME` env overrides; `after()` hooks assert absence.
- Records are append-only: never edit or delete a txn file, anywhere, including tests
  simulating hostile input (hostile files are *added* copies in temp fixtures).
- Every new gate is proven red first (run the failing test before the implementation
  lands; sabotage-check any determinism/shuffle gate by breaking the property once).
- Key files mode 0600, key dirs 0700; path containment at every choke that joins a
  caller-influenced name onto a root (`resolve(...)` + `startsWith(root + sep)`).
- Refusals are sentences that name the rule and the remedy. Exact user-visible strings
  in this plan are **verbatim**; a changed string is a defect.
- Version/changelog: ship as CLI **0.43.0** (new verbs/tools = minor), entry in
  `tools/zettel-cli/CHANGELOG.md` in the same commit (Task 8).
- `PROTOCOL_VERSION` in `tools/butler/src/protocol.ts` bumps to **5** when the relay
  routes land (Task 3).
- Git: stage explicit paths only; commits use the house style
  (`feat(sync): …` / `test(relay): …`).

---

### Task 1: The `revoke` envelope field and the frontier in the fold

**Files:**
- Modify: `packages/collaboration/src/identity.ts` (parseAnyTxn allowlist + shape check;
  `classifyRecord` revocation adjudication)
- Modify: `docs/decisions/027-signed-transactions-tv1.md` (amendment: allowlist gains
  `revoke`; frontier semantics recorded)
- Test: `packages/collaboration/src/identity-fold.test.ts` (extend),
  `packages/collaboration/src/identity.test.ts` (extend)

**Interfaces:**
- Consumes: existing `parseAnyTxn`, `classifyRecord`, `TxnFile`, `rangeEnd`, the §3a
  rank comparison and the rule-2 canonical-first restart machinery already in
  `identity.ts` (read them first; reuse, do not re-derive).
- Produces: tv:1 envelopes may carry
  `revoke: { grant: string, frontier: number }` (grant = the filename of the grant txn
  being retired, e.g. `"julian.0.json"`; frontier = integer ≥ 0). `RecordClass` (the
  `signed` variant) gains `revoked: ReadonlyMap<string, { frontier: number; by: string; grant: string }>`
  keyed by revoked seat. Quarantine reasons gain the exact string
  `` `revoked at frontier ${frontier}: range ends above it` `` and
  `` `grant retired by revocation` `` (for a would-be re-grant of a revoked seat).

Semantics (spec §5, normative):
1. A revoke txn must itself be chain-valid; its `revoke.grant` must name a chain-valid
   grant file in the set (by filename — ADR 027's filename↔envelope binding makes the
   name load-bearing). The revoked seat is the named grant's `grant.seat`.
2. Authority mirrors granting: founder revokes anyone; a non-founder's revoke is
   chain-valid only if the revoked seat sorts strictly below the revoker's (same string
   comparison as §3a rule 1); **self-revocation is always allowed**.
3. Where two chain-valid revokes retire the same seat, the canonically-first wins
   (reuse rule-2's adjudication + restart-to-stability verbatim).
4. With a seat revoked at frontier F: every txn signed by that seat with
   `rangeEnd(range) > F` is not chain-valid; every one with `rangeEnd(range) ≤ F` keeps
   exactly its pre-revocation validity. Grants/revokes above F fall with it (existing
   cascade restart; each restart strictly grows the excluded set — termination).
5. A revoked seat never gains a new chain-valid grant (reason string above).

- [ ] **Step 1: failing parse tests** — in `identity.test.ts`: a tv:1 envelope with a
  well-formed `revoke` field parses; `revoke` with a non-string `grant`, negative /
  non-integer `frontier`, or extra keys inside `revoke` is rejected with a named error;
  the old unknown-field rejection still fires for `bogus: true`. Run; expect FAIL
  (unknown field `revoke`).
- [ ] **Step 2: implement the allowlist + shape check** in `parseAnyTxn`; tests green.
- [ ] **Step 3: failing fold tests** — extend `identity-fold.test.ts` using its existing
  fixture builders and `shuffles()` seeded-LCG helper. Cases (each asserted under ≥ 5
  shuffled arrival orders — identical valid/quarantine sets every order):
  - founder revokes a granted seat at frontier F: seat's txns at ≤ F stay valid, one at
    F+1 quarantines with the verbatim frontier reason;
  - **third-replica convergence**: build set S = {birth, grant B, B's txns 1..F and
    F+1..F+3, revoke at F}; classify S and every shuffle — the F+1..F+3 txns quarantine
    in ALL of them (this is the set-level form of tracer arm (a));
  - non-founder revoking an equal/higher-sorting seat: revoke not chain-valid;
    self-revoke: chain-valid;
  - dual revokes, different frontiers: canonically-first governs, deterministic under
    shuffle;
  - cascade: B (revoked at F) had granted C above F → C's grant falls, C's txns
    quarantine, restart converges;
  - re-grant of a revoked seat: not chain-valid, verbatim reason.
  Run; expect FAIL.
- [ ] **Step 4: implement** revocation adjudication in `classifyRecord` (after the grant
  fixpoint, adjudicate revokes canonical-first, quarantine above-frontier, restart on
  cascade — reuse the existing restart loop). Tests green.
- [ ] **Step 5: sabotage-prove one shuffle gate** — temporarily make adjudication walk
  arrival order (e.g. skip the canonical sort once); the dual-revoke shuffle test must
  go red; revert; green.
- [ ] **Step 6: amend ADR 027** — allowlist line gains `revoke`; add a short "Amendment
  (2026-08-29, sync slice)" section stating the field's shape, the frontier rule, and
  that an 0.42.0 binary strict-quarantines a revoke txn (one file, named skip) by
  design. The amendment MUST include this lineage sentence (Julian's ruling,
  2026-08-29, near-verbatim): "Frontier-quarantine is retirement-by-name over a counter
  range — the revoke names the grant file it retires and the frontier is part of the
  retirement's content, a pure set function whose excluded set only grows; it is
  ADR 019's lineage, never a comparison-resolved register — re-reading history was
  never the sin, consulting arrival was, and no step here does."
- [ ] **Step 7: run suites** (`npx vitest run packages/collaboration` from root; expect
  all green) **and commit** (identity.ts, both test files, the ADR).

### Task 2: `recordIdOf` and content-hashed manifests

**Files:**
- Create: `packages/collaboration/src/sync-manifest.ts`
- Modify: `packages/collaboration/src/index.ts` (export the new module)
- Test: `packages/collaboration/src/sync-manifest.test.ts`

**Interfaces:**
- Consumes: `classifyRecord` (to find the founding txn), `TxnFile`.
- Produces (exact signatures; Tasks 3–8 rely on these names):

```ts
import { createHash } from "node:crypto";

export const hashOf = (bytes: string): string =>
  createHash("sha256").update(bytes, "utf8").digest("base64url");

// The record's global identity: sha256 of the founding self-grant FILE BYTES, b64url.
// null when the set is unsigned or malformed-signed (spec §2: only signed records sync).
export const recordIdOf = (files: readonly TxnFile[]): string | null => { /* Task */ };

export interface ManifestEntry { readonly name: string; readonly hash: string; }
// Sorted by name; includes one entry per txn file. base.json travels separately.
export const manifestOf = (files: readonly TxnFile[]): readonly ManifestEntry[] => { /* Task */ };

export interface ManifestDiff {
  readonly missingHere: readonly string[];   // names remote has, local lacks → fetch
  readonly missingThere: readonly string[];  // names local has, remote lacks → push
  readonly collisions: readonly { name: string; hereHash: string; thereHash: string }[];
}
export const diffManifests = (
  here: readonly ManifestEntry[], there: readonly ManifestEntry[],
): ManifestDiff => { /* Task */ };
```

- [ ] **Step 1: failing tests** — `recordIdOf`: a signed fixture yields a stable 43-char
  b64url id; byte-identical set → identical id; a one-byte change to the founding txn →
  different id; unsigned set → null; malformed-signed set → null. `manifestOf`: sorted,
  hashes match `hashOf` of the bytes. `diffManifests`: disjoint names split into
  missingHere/missingThere; same name + same hash appears nowhere; **same name +
  different hash lands in `collisions` and in NEITHER missing list**. Run; FAIL.
- [ ] **Step 2: implement**; green.
- [ ] **Step 3: commit.**

### Task 3: The relay — mailbox store, spam gate, routes, `zettel relay`

**Files:**
- Create: `tools/zettel-cli/src/relay-store.ts`, `tools/zettel-cli/src/relay-handlers.ts`,
  `tools/zettel-cli/src/relay-verb.ts`
- Modify: `tools/butler/src/serve.ts` (ServeOptions gains `relay?`, type-only),
  `tools/butler/src/server.ts` (route dispatch under `/.well-known/zettel/relay/`),
  `tools/butler/src/protocol.ts` (PROTOCOL_VERSION 4 → 5),
  `tools/zettel-cli/src/index.ts` (register the `relay` verb + help)
- Test: `tools/butler/test/relay-routes.test.ts` (fake handlers, plain node),
  `tools/zettel-cli/test/relay.test.ts` (real store + gate)

**Interfaces:**
- Consumes: butler's existing injected-handler pattern (read how `custody` handlers are
  declared in `serve.ts` and dispatched in `server.ts` — mirror it exactly, `import
  type` only), `classifyRecord`, `parseAnyTxn`, `recordIdOf`, `manifestOf`, `hashOf`.
- Produces — butler side (type-only, in `serve.ts`):

```ts
export interface RelayHandlers {
  create(body: { base: string; founding: { name: string; json: string } }):
    { status: number; body: unknown };            // 201 {recordId} | 200 idempotent | 4xx {error}
  manifest(recordId: string): { status: number; body: unknown };
  base(recordId: string): { status: number; body: unknown };
  txnGet(recordId: string, name: string): { status: number; body: unknown };
  txnPost(recordId: string, body: { name: string; json: string }):
    { status: number; body: unknown };            // 201 | 200 idempotent | 403 gate | 409 collision
  joinPost(recordId: string, body: unknown): { status: number; body: unknown };
  joinList(recordId: string): { status: number; body: unknown };
  eventsSince(recordId: string, cursor: number): { status: number; body: unknown };
    // {cursor, names} — long-poll-friendly; SSE wiring reuses butler's existing stream helper
}
```

  Routes (server.ts): `POST /.well-known/zettel/relay/records` → create;
  `GET  …/records/<id>/manifest|base|txns/<name>|joins|events?cursor=N`;
  `POST …/records/<id>/txns|joins`. 404 for any relay route when no handlers injected.
- Produces — CLI side: `relayHandlers(stateRoot: string): RelayHandlers` in
  `relay-handlers.ts`; mailbox layout `stateRoot/<recordId>/{base.json, txns/}`.
  `cmdRelay({ port, stateRoot })` in `relay-verb.ts` (both injectable; defaults
  `$XDG_DATA_HOME/zettel/relay`). CLI: `zettel relay [--port N] [--state-dir DIR]`.

Gate rules in `txnPost` (each refusal a sentence naming the rule):
1. filename↔envelope binding (`${agent}.${range}.json`) — refuse mismatch;
2. chain validity against the mailbox's current set **plus the posted file** via
   `classifyRecord` — the posted file must land in `valid` (this inherits §3a AND the
   Task-1 frontier rule for free); refusal quotes the fold's reason, e.g.
   `"refused: <seat> revoked at frontier N: range ends above it"`;
3. existing name: identical bytes → 200 `{ok: true, idempotent: true}`; different
   bytes → **409** `{error: "collision: <name> exists with different bytes", hereHash, thereHash}`
   — never overwrite, never adjudicate.
`create` verifies the founding txn is a chain-valid founding self-grant (classifyRecord
of `[founding]` yields signed) and derives the id itself. `joinPost` enforces the
bounded box: max 64 entries, 8 KiB each, oldest evicted first; entries are stored
verbatim (claims, not truths). Path containment on `<id>` and `<name>` before any fs
join.

- [ ] **Step 1: failing butler route tests** (plain node, fake handlers recording
  calls): each route dispatches with parsed params; no-handlers → 404; unknown relay
  path → 404. FAIL, then wire serve.ts/server.ts, green. Bump PROTOCOL_VERSION to 5
  (fix the version-pin test butler carries if one exists — read
  `tools/butler/test` first).
- [ ] **Step 2: failing store/gate tests** (CLI side, real fs in a temp stateRoot):
  create (valid founding → 201 + correct id; tampered founding → 4xx; re-create
  idempotent); txnPost (valid signed append lands; tv:0 refused; unauthorized key
  refused; **above-frontier refused with the verbatim sentence** — build the revoked
  fixture with Task 1's helpers; renamed file refused; re-post identical 200;
  different-bytes 409 with both hashes); joins cap (65th entry evicts the first);
  containment probes (`../evil` in id and name refuse). FAIL.
- [ ] **Step 3: implement** relay-store + relay-handlers; green.
- [ ] **Step 4: `cmdRelay`** + verb registration + `zettel relay --help` text; a spawn
  test proving it serves a manifest over HTTP with injected state dir and env-isolated
  XDG. Green.
- [ ] **Step 5: run both suites + `tsc` ×3; commit.**

### Task 4: The host sync engine

**Files:**
- Create: `tools/zettel-cli/src/sync-state.ts`, `tools/zettel-cli/src/sync-engine.ts`,
  `tools/zettel-cli/src/relay-client.ts`
- Modify: `tools/zettel-cli/src/serve-verb.ts` (per-bound-record sync loop wired
  beside the existing doorbell)
- Test: `tools/zettel-cli/test/sync-engine.test.ts`

**Interfaces:**
- Consumes: `manifestOf`/`diffManifests`/`recordIdOf`, the host door (`acceptTxn` —
  arrivals land through it, never raw fs), `readDir`-style txn listing in `doc-dir`,
  the doorbell hook `cmdServe` already fires on local writes (read `serve-verb.ts`
  first and name it in the report).
- Produces:

```ts
// sync-state.ts — host state, never inside the record (spec §4).
export interface SyncBinding {
  readonly recordId: string; readonly relay: string; readonly dir: string;
  readonly collisions: readonly { name: string; hereHash: string; thereHash: string }[];
  readonly pendingInvites: readonly { seat: string; tokenHash: string }[];
}
export const syncRootDefault: string;             // $XDG_DATA_HOME/zettel/sync
export const loadBinding = (syncRoot: string, recordId: string): SyncBinding | null => …;
export const saveBinding = (syncRoot: string, b: SyncBinding): void => …;
export const listBindings = (syncRoot: string): readonly SyncBinding[] => …;

// relay-client.ts — thin fetch wrapper over Task 3's routes (node fetch, no deps).
export interface RelayClient { manifest(id): …; fetchTxn(id, name): …; postTxn(id, f): …;
  base(id): …; create(…): …; postJoin(…): …; listJoins(id): …; eventsSince(id, cursor): …; }
export const relayClient = (url: string): RelayClient => …;

// sync-engine.ts
export interface SyncReport {
  readonly pushed: readonly string[]; readonly fetched: readonly string[];
  readonly refused: readonly { name: string; reason: string }[];   // door refusals, named
  readonly collisions: readonly { name: string; hereHash: string; thereHash: string }[];
}
export const syncOnce = (opts: {
  binding: SyncBinding; client: RelayClient; keysRoot: string; syncRoot: string;
}): Promise<SyncReport> => …;
```

Rules: fetched files land through `acceptTxn` (verified pass-through — a file the door
refuses goes into `refused` with the door's sentence and is **not** written; it will be
re-offered by every future diff, which is correct: the record's own fold decides).
Collisions are recorded in the binding, warned loudly on every sync
(`"collision: <name> — the same seat has signed different transactions under one name; a seat lives on exactly one host — mint a fresh seat for the second device"`),
and **do not stop** other names. Push side sends every local name the relay lacks;
a relay 409 becomes a recorded collision; a relay 403 goes into `refused`.

- [ ] **Step 1: failing sync-state tests** (temp syncRoot; roundtrip, list, containment
  on recordId). FAIL → implement → green.
- [ ] **Step 2: failing engine tests** — in-process relay (Task 3 handlers behind a
  real `http` server on an ephemeral port) + two temp held records built from one
  signed birth: (a) A writes, syncOnce(A) pushes, syncOnce(B) fetches, digests equal;
  (b) offline catch-up — three A-writes with no B sync, one syncOnce(B) fetches all
  three; (c) collision — hand-build divergent same-name files in the two dirs (copies;
  append-only law respected — these are fixtures, not edits): both sides record the
  collision with both hashes, the verbatim remedy sentence appears, and a fourth
  ordinary txn still crosses; (d) a door-refused file (above-frontier, from Task 1
  fixtures) lands in `refused` and not on disk. FAIL.
- [ ] **Step 3: implement** relay-client + sync-engine; green.
- [ ] **Step 4: wire the live loop into `cmdServe`** — on doorbell: push; a poll/SSE
  subscription per binding fetching on new events; injectable `syncRoot` (test-pollution
  law). One spawn-free test through `cmdServe`'s handlers proving a write on A appears
  on B without an explicit syncOnce call (drive the loop hook directly if the loop is
  timer-based; do not sleep-poll — await the hook).
- [ ] **Step 5: suites + tsc; commit.**

### Task 5: `zettel_share` and sync-aware listings

**Files:**
- Modify: `tools/zettel-cli/src/mcp-tools.ts` (new tool + listing fields),
  `tools/zettel-cli/src/serve-verb.ts` (pass syncRoot/relay wiring into tool ctx)
- Test: `tools/zettel-cli/test/mcp-tools.test.ts` (extend)

**Interfaces:**
- Consumes: Task 4's `sync-state`/`relay-client`, `recordIdOf`, the existing MCP tool
  registry + door conventions (`"share/mcp"` — verb first), custody's held-record
  resolution.
- Produces: MCP tool `zettel_share({ record, relay })` → creates the mailbox (POST
  create with base + founding txn), pushes the full record, saves the binding, receipt
  `{ recordId, relay, pushed }`. Refusal on an unsigned record, verbatim:
  `"this record is unsigned; only signed records sync — signing is a birth property (zettel_create births signed records)"`.
  `zettel_list_records` and the lifecycle listing gain, per record, an optional
  `sync: { relay, recordId, pending: string[], collisions: string[] }` (present only
  when bound; `pending` filled by Task 6).

- [ ] **Step 1: failing tests** — share a signed held record against an in-process
  relay: mailbox created, id matches `recordIdOf`, listing shows `sync` block; share an
  unsigned record: verbatim refusal; share twice: idempotent (same id, no duplicate
  binding). FAIL → implement → green.
- [ ] **Step 2: suites + tsc; commit.**

### Task 6: Invites — mint, join, countersign, and the honest pending state

**Files:**
- Create: `tools/zettel-cli/src/invite.ts`
- Modify: `tools/zettel-cli/src/mcp-tools.ts` (`zettel_invite`, `zettel_join`; pending
  in listings + write-tool refusal sentence), `tools/zettel-cli/src/serve-verb.ts`
  (countersign loop beside the sync loop)
- Test: `tools/zettel-cli/test/invite.test.ts`, `tools/zettel-cli/test/mcp-tools.test.ts`
  (extend)

**Interfaces:**
- Consumes: `checkGrantRules` (identity-door — the §3a checks, reused at mint AND at
  countersign), the keystore's `keyFor`, the grant-signing path `grantAtDoor` uses
  (read `identity-door.ts` first; sign the same way), Task 4's state + client, Task 3's
  joins box.
- Produces:

```ts
// invite.ts
export interface InviteBlob { readonly v: 1; readonly relay: string;
  readonly recordId: string; readonly seat: string; readonly secret: string; }
export const mintInvite = (opts: { binding: SyncBinding; seat: string;
  granterSeat: string; files: readonly TxnFile[] }): { blob: string; tokenHash: string }
  // blob = base64url(JSON) of InviteBlob; secret = 32 random bytes b64url;
  // REFUSES AT MINT when checkGrantRules forbids granterSeat granting seat, with the rule's sentence.
export const parseInvite = (blob: string): InviteBlob;   // strict; named errors
export const redeemPayload = (blob: InviteBlob, pubkey: string):
  { token: string; seat: string; pubkey: string };
```

Flows:
- `zettel_invite({ record, seat })`: mints, stores `{seat, tokenHash}` in the binding's
  `pendingInvites`, receipt carries the blob and this verbatim sentence:
  `"anyone holding this invite can claim the seat <seat>; send it over a channel you trust"`.
- `zettel_join({ blob })`: parse; fetch base + manifest by id (read capability); land
  the record into a new held dir (alias from a `name` param defaulting to a
  caller-chosen slug); mint keypair for the seat locally; POST the redeem payload to
  joins; save a binding. The record is readable at once; the seat is ungranted, so
  every existing write door already refuses — this task only upgrades the sentence:
  when the binding shows a join was posted for the acting seat and no chain-valid grant
  exists yet, write refusals read
  `"your join is pending — <granter seat> has not countersigned yet; if it never lands, redeem the invite again (a flooded relay join box drops the oldest claims)"`.
  Listings show the seat under `sync.pending`. **Derived from record bytes + the posted join; no
  stored pending flag to clean up.**
- Countersign loop (in `cmdServe`, on joins events + on startup catch-up): for each
  join entry, sha256 the token; match against `pendingInvites`; on match → re-run
  `checkGrantRules` → sign the grant with the granter's key exactly as `grantAtDoor`
  does → push it → **discard the stored hash** (single-use). No match → ignore
  (claims, not truths).

- [ ] **Step 1: failing invite.ts unit tests** — mint/parse roundtrip; mint-time §3a
  refusal (non-founder minting for a higher-sorting seat, verbatim rank sentence from
  `checkGrantRules`); parse rejects wrong `v`/missing fields; token hash matches.
  FAIL → implement → green.
- [ ] **Step 2: failing flow tests** (in-process relay + two hosts as in Task 4):
  full join — invite on A, join on B, countersign fires, grant syncs, B's write lands
  and verifies on A; **the sleeping inviter** — join posted while A's countersign loop
  is not running: B's write refuses with the verbatim pending sentence and listing
  shows pending; start A's loop; grant lands; B's write now succeeds; **single-use** —
  a second redeem of the same blob (fresh key) is ignored, no second grant appears.
  FAIL → implement → green.
- [ ] **Step 3: suites + tsc; commit.**

### Task 7: `zettel_revoke` and the door sentences

**Files:**
- Modify: `tools/zettel-cli/src/mcp-tools.ts` (`zettel_revoke`),
  `tools/zettel-cli/src/identity-door.ts` (revoke authority check + signing),
  `tools/zettel-cli/src/txn-door.ts` (refusal sentence mapping for frontier
  quarantines — the fold already refuses; make the sentence first-class)
- Test: `tools/zettel-cli/test/mcp-tools.test.ts`, `tools/zettel-cli/test/txn-door.test.ts`
  (extend)

**Interfaces:**
- Consumes: Task 1's fold semantics + reason strings, the keystore, `classifyRecord`'s
  `revoked` map, Task 4 push.
- Produces: `zettel_revoke({ record, seat })`: finds the seat's chain-valid grant
  filename from the fold; computes `frontier = max(rangeEnd(range))` over the seat's
  **valid** files in the local replica (0 if none); authority check (founder / strictly
  -below / self); signs and lands the revoke txn; pushes when bound. Receipt, verbatim
  sentences (all three):
  `"revoked <seat> at frontier <N>: their transactions numbered above <N> are quarantined everywhere this revocation reaches"`,
  `"the frontier is your claim of the highest counter you held; a false-low frontier vandalizes the reading, not the record"`,
  and
  `"revocation does not revoke reading: anyone holding this record's id can read everything it ever writes; read-eviction needs a new record (succession) or E2E encryption (future slice)"`.
  Door refusals (host `acceptTxn` and relay gate) for an above-frontier arrival read
  `"refused: <seat> revoked at frontier <N>: range ends above it"` — assert the same
  string at BOTH doors.

- [ ] **Step 1: failing tests** — revoke by founder (frontier computed correctly from
  fixtures; receipt byte-matches both sentences); non-founder revoking higher-sorting
  seat refused with the rank sentence; self-revoke succeeds; post-revoke arrival above
  frontier refused at host door AND relay gate with the identical verbatim sentence;
  at-frontier arrival still lands. FAIL → implement → green.
- [ ] **Step 2: suites + tsc; commit.**

### Task 8: The adversarial tracer, version, changelog

**Files:**
- Create: `tools/zettel-cli/test/sync-tracer.test.ts`
- Modify: `tools/zettel-cli/package.json` (0.42.0 → 0.43.0),
  `tools/zettel-cli/CHANGELOG.md` (0.43.0 entry: `zettel relay`; `zettel_share`,
  `zettel_invite`, `zettel_join`, `zettel_revoke`; sync status in listings; the
  frontier; PROTOCOL_VERSION 5)

**Interfaces:** consumes everything above through public surfaces only (MCP tools +
`cmdRelay` + `cmdServe` with injected roots); no test reaches into module internals.

- [ ] **Step 1: the spec-§1 scene as one test** — in-process relay + host A + host B
  (separate temp XDG roots): birth signed on A → share → invite → join on B →
  countersign → both write → both replicas' `loadDoc` digests equal → B "offline"
  (no sync) while A writes twice → one sync catches B up → digests equal again.
- [ ] **Step 2: arm (a) — offline-write-races-revocation, three replicas** — B writes
  ranges ending above what A holds; C (a bare replica: a directory built by copying
  A's files + B's extra files — the "received before the revoke" replica) holds B's
  above-frontier work; A revokes at its own frontier; after full sync + handing C the
  revoke file, `classifyRecord` on A's, B's, and C's file sets yields the SAME valid
  set and `loadDoc` the same digest — and assert this under shuffled TxnFile arrays
  for each replica (seeded LCG, ≥ 3 shuffles each).
- [ ] **Step 3: arm (b) — same-name-different-bytes** — divergent fixtures under one
  name on A and B: both sides report the collision with both hashes + the verbatim §8
  remedy sentence; the relay answers 409; an unrelated txn written after the collision
  still crosses and converges.
- [ ] **Step 4: arm (c) — the sleeping inviter** end-to-end at tracer level (join →
  pending sentence → inviter wakes → grant lands → write verifies), plus the mint-time
  §3a refusal.
- [ ] **Step 5: version + changelog** in the same commit as the tracer; run ALL suites
  (collaboration from root, butler plain node, CLI tsx, `tsc` ×3) and commit.
