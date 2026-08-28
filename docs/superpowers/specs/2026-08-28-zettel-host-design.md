# The Zettel Host — Slice 1 Design

*Status: draft for Julian's review. Brainstormed 2026-08-28 (Julian Krispel + Claude Code).*
*Naming (ruled by Julian, 2026-08-28, post-implementation): the app is **Kasten** — the box the
slips live in. "The host" in this document is Kasten's working name; the MCP `serverInfo.name`
is `kasten`. Zettel remains the editor framework's name.*
*This is sub-project 1 of the zettel-as-app decomposition. The full decomposition and its
settled decisions are recorded in §9; this spec designs only slice 1.*

## 1. What this is

A resident daemon — **the host** — that owns the record lifecycle for **app-held**
records: birth, reads, writes, live rendering, and export to the plain-file format.
It is the foundation every later sub-project (caller surfaces, identity, p2p sync,
agent hub) plugs into.

Slice 1 is a tracer bullet through the whole shape:

> The host starts. A record is **born app-held** through the host's lifecycle API.
> It is **edited through MCP** — the first thin caller, making every agent a client
> on day one. It **renders live in Newsprint**. It **exports byte-faithfully** to a
> `.zettel` directory a user owns.

It proves the three riskiest carried-over assumptions: (a) the kernel works behind a
custody boundary, (b) hybrid custody is real — export produces byte-faithful records,
(c) one shared core serves multiple callers.

## 2. What exists today (the facts this design stands on)

- **One process.** `zettel serve` (`tools/zettel-cli/src/serve-verb.ts`) builds the
  Newsprint bundle, mints an epoch, and runs `serveRoots`
  (`tools/butler/src/serve.ts`) — the only router — on a loopback port-0 listener,
  discoverable via `$XDG_STATE_HOME/zettel/server.json`. Loopback **is** the access
  control.
- **Disk is the transport; SSE is the doorbell.** The CLI writes txn files straight
  to disk (`writeTxn`, `tools/zettel-cli/src/doc-io.ts`, `wx` flag); the butler's
  `fs.watch` notices and publishes `txn`/`mention` SSE frames; Newsprint fetches the
  files and integrates. The butler never parses a txn to write it.
- **The kernel is `@zettel/collaboration`** — five leaves: `client-core` (the
  `Client`, every write verb), `doc-dir` (`loadDoc`, `nextCounterFor`, `docDigest`),
  `txn-io` (envelope `tv:0`), `seat-grammar`, `liveness-guard`.
- **No lifecycle API exists** (no create/list/export over HTTP), and **no MCP
  anywhere** in the repo.
- **The txn wire format is explicitly not frozen** (`txn-io.ts`, `tv:0`); the Doc
  serialization **is** (ADR 015). The txn envelope is the one free surface.

## 3. Custody — the central design move

**App-held custody is a matter of *location and door*, not format.** An app-held
record uses the exact on-disk shape records use today — `base.json` + append-only
`txns/` + `assets/` — but lives in a host-private directory:

```
$XDG_DATA_HOME/zettel/held/<record-name>.zettel/
```

and the **only door to it is the host's HTTP surface**. No second writer exists
because no other process knows or owns the path — the single-writer property is
enforced by custody, not by locks.

Consequences, all deliberate:

- **Export is (nearly) the identity function**: materialize the directory at a
  user-chosen path. Byte-faithfulness is by construction; the acceptance test is
  `docDigest(loadDoc(exported)) === docDigest(loadDoc(held))` *and* file-level
  identity of `base.json` and every txn file.
- **File-backed records are unchanged.** A record in `roots.json` keeps today's
  behavior (CLI writes to disk, `fs.watch` doorbell). Hybrid custody = the shelf
  unions two sources: `roots.json` dirs (file-backed) + the held directory
  (app-held). One lifecycle API, two custody modes.
- **E2E-at-rest later is a store swap** behind the same API, invisible to callers.
- **ADR 023 is honored for free**: reads and writes go through the same
  `Client`/Store machinery file-backed records use. The host grows no second
  materializer and no second fold.

The `import` direction (adopt an existing `.zettel` dir into custody) is **out of
slice 1** — export only. Import raises questions (does the original become a stale
copy? a file-backed alias?) that deserve their own decision.

## 4. Architecture

**The host is `zettel serve`, evolved — not a new process.** The existing single
process already owns routing, SSE, presence, discovery, epoch, and the Newsprint
bundle; a second resident process would immediately recreate the
lifecycle-coordination problems this project exists to delete. "The app" is this
daemon plus its callers; packaging (login-start, menubar shell) is later work.

New modules, and where they live:

| Module | Home | Responsibility |
|---|---|---|
| **Custody module** | `tools/zettel-cli/src/custody.ts` | Knows the held directory; births/exports held records using the same kernel path `zettel init` uses (`Client.birth`, `writeTxn`). Owns the invariant *one held record ⇒ one name, one directory, host-writable only*. **Injected** into `serveRoots` as an option, exactly as `seatFor` already is — the butler stays zero-dependency and routes; the CLI side owns record birth. |
| **Lifecycle routes** | `serveRoots` (`tools/butler/src/serve.ts`) | `POST /.well-known/zettel/records` (birth), `GET /.well-known/zettel/records` (list with custody mode), `POST /<name>/export` (materialize to a user path, router-level like `/backlinks`). See §5. |
| **MCP surface** | `tools/zettel-cli/src/mcp.ts` + `mcp-tools.ts`, mounted by `serveRoots` at `/.well-known/zettel/mcp` | Streamable-HTTP MCP endpoint on the same listener, injected like custody. Tools are thin wrappers over the same `Client` verbs the CLI uses. See §6. |
| **Shelf union** | `serveRoots`'s existing scan | The shelf becomes `roots.json` ∪ the held root, each entry tagged with its custody mode. A birth whose name is already on the shelf (either custody) is a refusal at birth time, not a runtime tiebreak. |

*Amendment (plan-time, 2026-08-28):* the lifecycle and MCP routes live under
`/.well-known/zettel/…`, not at `/records` and `/mcp` as first drafted. A document
can legitimately be named `records` or `mcp`, and a root-level route would steal
that name from someone's shelf; `shelf.ts` prunes dot-prefixed directories, so
`/.well-known/…` paths are **unconstructible** as document names — the same
argument the handshake route already documents. Same amendment moved the custody
and MCP modules CLI-side with injection, preserving the butler's zero-dependency
law (kernel birth needs `@zettel/model` + `Client`, which the butler must not
import).

**Writes to app-held records** reuse the existing record surface unchanged:
Newsprint keeps POSTing `POST /<name>/txn?name=…` and listening on `/events`; the
only difference is which directory the record closure (`createRecord`) points at.
The `fs.watch` doorbell keeps working because the held record is still a
directory — slice 1 changes custody, not plumbing. (Replacing `fs.watch` with
in-process notification for held records is a follow-up, not a slice-1 risk.)

`PROTOCOL_VERSION` bumps to 3 (new routes = wire change, per the protocol's own
"when it is arguable, bump" rule).

## 5. Lifecycle API (REST)

All routes refuse with a sentence, never a silent default (ADR 021), and speak in
names, never offsets or paths-as-identity (ADR 024).

- **`POST /.well-known/zettel/records`** `{ name, seat }` → births an app-held record: `zettel init`
  semantics (same base-doc birth path the CLI uses) into the held directory,
  registered on the shelf. Refusals: name already on the shelf (either custody),
  invalid name, invalid seat.
- **`GET /.well-known/zettel/records`** → the shelf as JSON, each entry
  `{ name, custody: "held" | "file", dir? }` (`dir` only for file-backed — a held
  record's path is private).
- **`POST /<name>/export`** `{ dest }` → materializes a held record at `dest`
  (refuses if `dest` exists, if the record is file-backed, or if the copy's digest
  mismatches). Responds with `{ dest, txns, digest }` — a replica identity, quoted
  per docket 012. Export is a **copy**, not a move: the held record remains live
  and authoritative; the export is a snapshot.

Existing record routes (`/doc`, `/txns`, `/txn`, `/events`, `/roster`, assets,
ephemerals) apply to held records verbatim.

## 6. MCP surface (the first caller)

A streamable-HTTP MCP endpoint at `/.well-known/zettel/mcp` on the host's
listener. Slice-1 tools —
deliberately few, mirroring existing verbs so no new write model is invented
(ADR 026 stays unimplemented; MCP writes go through the same `Client` verbs the
CLI uses):

| Tool | Maps to |
|---|---|
| `zettel_list_records` | the shelf union (name + custody per record) |
| `zettel_create_record` | the custody module's birth |
| `zettel_read` | `loadDoc` + the CLI's reading projection (`reading.ts`), with `--comments`/`--handles` equivalents as parameters |
| `zettel_comment` / `zettel_reply` | `Client.comment` / `Client.reply` — handle-addressed, exactly the CLI semantics including mention validation and liveness refusals |
| `zettel_export_record` | `POST /<name>/export` |

Seats: each MCP session declares its seat (`cc/…` grammar enforced by
`seat-grammar`); the host owns one `Client` per (record, seat) and serializes its
writes, so counter allocation keeps its invariants (range-token derivation, no
double-sell). Keypair binding of seats is sub-project 3, not slice 1 — on
loopback, the trust model is today's.

Out of slice 1: `revise`, `remove`, `resolve`, `react`, marks, images over MCP.
The tracer needs birth → read → comment → reply; the rest is mechanical follow-up
once the pattern is proven.

## 7. What slice 1 does NOT do

- No identity/keypairs, no signed txns (sub-project 3).
- No p2p, no relay (sub-project 4).
- No agent-hub changes — butler presence/leases/watch behavior untouched
  (sub-project 5).
- No CLI rebase onto the host API (sub-project 2; the CLI keeps writing file-backed
  records to disk exactly as today).
- No import-to-custody, no E2E, no packaging/login-start.
- No changes to `@zettel/model`, `@zettel/collaboration` semantics, or the Doc
  serialization (ADR 015 frozen surface untouched).

## 8. Testing

- **Custody registry + lifecycle routes**: node-test suites beside the butler's
  existing ones (birth, list union, name-collision refusal, export refusals,
  export digest identity — the acceptance check from §3, asserted at both digest
  and file-bytes level).
- **MCP**: protocol-level tests against `/mcp` (initialize, list-tools, each tool's
  happy path and its named refusals). No SDK dependency in tests either.
- **The tracer as an end-to-end test**: one test that births a held record via MCP,
  comments via MCP, asserts the SSE `txn` frame arrives on `/events`, fetches
  `/doc`, exports, and compares digests. This test is the slice's definition of
  done.
- **Newsprint live-render**: covered by the existing e2e harness pointed at a held
  record (the record surface is unchanged, so this is a fixture change, not new
  test machinery). Manual verification in the browser before merge.
- Version/changelog: new verbs and routes are new surface — **minor** bump of the
  CLI (`serve` gains the lifecycle surface) with a changelog entry, per the
  novelty rule.

## 9. The full decomposition (context, approved 2026-08-28)

Settled decisions from the brainstorm:

1. **Foundation carries over; CLI repositioned** as one caller among CLI, REST,
   MCP, browser, p2p peers, all against a shared core.
2. **Custody hybrid, default in-app**, export to files always available.
3. **Topology: p2p with a dumb relay** — self-hostable store-and-forward of
   *opaque* txns; the relay never reads content (keeps the E2E upgrade clean).
4. **Identity: keypair-backed seats** — signed txns; seat names remain the human
   layer, bound to keys per record; invite = key exchange.
5. **The app is the agent hub, layered, never an executor** — agents connect over
   MCP/REST; presence is *observed* (heartbeat leases, not roster claims);
   dispatch is an app module; execution is delegated to registered runners
   (per-seat-prefix hooks). Harnesses keep spawning and sandboxing their own
   agents.
6. **Host shape: headless daemon**, Newsprint in the browser as its face; desktop
   shell is packaging, later.

Sub-projects in dependency order: **1. the host** (this spec) → **2. caller
surfaces** (full MCP/REST verb coverage; CLI rebased as a thin client) →
**3. identity** → **4. sync** (p2p + relay) → **5. agent hub** → later: E2E,
app-shell packaging.
