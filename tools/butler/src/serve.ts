import { recordMove } from "./record-move.ts";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { mkdirSync, readdirSync, realpathSync, statSync, existsSync, constants } from "node:fs";
import { readFile, stat, access } from "node:fs/promises";
import { extname, join, resolve as resolvePath, sep } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { idleWatch, type IdleExit } from "./idle.ts";
import { createRecord, type RecordOptions, type ServedRecord } from "./server.ts";
import {
  refusalFor, resolve as resolveName, scan, shelve, type RootTrouble, type Shelf,
} from "../../zettel-cli/src/shelf.ts";
import type { RootsRead } from "../../zettel-cli/src/roots.ts";
import { recordCopies } from "../../zettel-cli/src/shelf-names.ts";
import { createLinkSweeper } from "../../zettel-cli/src/links-sweeper.ts";
import { createStateSweeper, type StateSweeper } from "../../zettel-cli/src/state-sweeper.ts";
import { landedStateOf } from "../../zettel-cli/src/landed-state.ts";
import type { RecordTitle } from "../../zettel-cli/src/shelf-state.ts";
import { PROTOCOL_VERSION } from "./protocol.ts";
import { prefersHtml, frontDoorPage, relayPage } from "./front-door.ts";
import type { CustodyHandlers } from "../../zettel-cli/src/custody.ts";
import type { McpCtx, McpReply } from "../../zettel-cli/src/mcp.ts";
// TYPE ONLY. `arrangementOf` (the real computation) needs `loadDoc` (`@zettel/collaboration`),
// which transitively needs `@zettel/projection`/`@zettel/marginalia` -- exactly the packages this
// zero-dependency relay must not import, for the same law `custody`/`mcp`/`grantAtDoor`/
// `signedOf`/`syncOf`/`relay` are all injected for. See `ServeOptions.arrangement` and
// `arrangement-io.ts`'s own header comment.
import type { Arrangement } from "../../zettel-cli/src/arrangement-io.ts";
// TWO PURE FUNCTIONS, FROM THE KERNEL FILE, NOT `shelf-state.ts`. `shelf-state.ts` also holds
// `conversationOf`, which needs `@zettel/marginalia` -- a workspace package this zero-dependency
// relay must never pull in at runtime (same law as `custody`/`mcp`/`grantAtDoor`/`signedOf`/
// `syncOf`/`relay`/`arrangement`), and a module import runs the WHOLE module, so importing
// `shelfStateFor` from `shelf-state.ts` would boot that dependency regardless of which names are
// used. `shelf-state-kernel.ts` imports nothing but types (see its own header for how this was
// found: `zero-dependency.test.ts`'s GATE, red the moment this file first tried the direct
// import). `state-sweeper.ts`'s client reaches the sweeper child through a TYPE-ONLY declaration
// -- the compiler erases it before node ever sees it -- so that half of the original claim holds.
import { shelfStateFor, owedFor, isWaiting, type ShelfRecordState } from "../../zettel-cli/src/shelf-state-kernel.ts";

// ONE SERVER, MANY DOCUMENTS.
//
// This serves every record under a set of roots, and owns the process. The per-record machinery
// is `createRecord` (server.ts): the same closure, built once per document and kept.
//
// The split of ownership: the event log, the seat book, the parks, the retention floor and the
// sequence numbers are PER RECORD -- one server holding many documents must not let a busy
// document evict a quiet one's tail, or a seat held in one refuse the same seat in another. The
// epoch is PER PROCESS: it names the memory all of those live in, and they die together.
//
// THIS IS THE ONLY ROUTER. The per-document `createButler` -- which split a `/<name>/` prefix
// against the single name it was built for -- died with the two-process shape (row 73; its header
// here named that duplication transitional so it would be removed rather than settle in). Two
// routers deciding which document a request means is exactly the shape of defect that removal
// closed; `test/retired-lifecycle.test.ts` keeps it closed.

export interface ServeOptions extends Omit<RecordOptions, "epoch" | "idle"> {
  readonly idleExit?: IdleExit;
  /**
   * How long one root walk answers for, in ms (default 1000; 0 walks every time).
   *
   * A listing used to be worked out from disk on EVERY request. Measured on the owner's machine
   * 2026-09-21: a configured root holding 24,600 directories and 2 records cost 2046ms a walk, the
   * app's own server sat at 100% CPU while idle, and clicking a record in the sidebar queued behind
   * walks and looked like a hang. Within the window the last walk answers; a record THIS server
   * makes drops the cache through `invalidateShelf` at once, so only a change made outside the app
   * waits, and never longer than this.
   */
  readonly shelfCacheMs?: number;
  /**
   * The walk cost, in ms, above which the window applies at all (default 50; 0 caches always).
   *
   * THE CACHE IS THE PRICE OF A SLOW WALK, AND NOTHING ELSE PAYS IT. A shelf that answers in a
   * millisecond keeps the old rule -- every listing worked out from disk, so a record made in a
   * terminal is on the shelf the instant it exists. A shelf that costs tens of milliseconds a walk
   * is one where re-walking per request is the bigger lie, and it trades up to `shelfCacheMs` of
   * staleness for an app that answers.
   */
  readonly shelfSlowMs?: number;
  /** The clock the shelf window and its slow-walk report read. Injected so tests own time. */
  readonly now?: () => number;
  /**
   * Told when one walk crossed `SLOW_SHELF_MS`, once per process, with the root that cost the most.
   * The cost of a root was invisible before this: nothing told the owner that one folder was
   * charging two seconds a click.
   */
  readonly onSlowShelf?: (report: { readonly root: string; readonly ms: number }) => void;
  /**
   * The name of THIS PROCESS'S MEMORY, when the caller has somewhere else to write it down.
   *
   * `zettel serve` puts the epoch in the discovery file and this server reports it at
   * `/.well-known/zettel`, and those two have to be the SAME value or the handshake is comparing a
   * number against a copy of itself. One epoch, one definition: the caller mints it once and hands
   * it here, rather than reading back what the server chose (which is a second definition wearing a
   * getter). Absent, the server mints its own -- the shape every caller that has nowhere to write
   * it down still wants.
   */
  readonly epoch?: string;
  /** The build the CLI stamped (paths.ts BUILD_SHA) — reported at /.well-known/zettel so a
   *  stale RUNNING host is visible from any terminal (stable-origin spec § 7). Optional: the
   *  butler itself has no build identity; the CLI injects its own. */
  readonly build?: string;
  /** Running CLI semver, injected alongside its build stamp. */
  readonly version?: string;
  /** When this server came up, ISO — same value the discovery note carries. */
  readonly startedAt?: string;
  /**
   * Sync bindings that are failing right now, asked FRESH on every request — the butler holds no
   * sync state of its own, and a snapshot taken at startup would report an outage that has since
   * healed. Absent means the caller runs no sync; an empty result means it runs sync and all of
   * it is well, and the two must not collapse into one another.
   */
  readonly syncTrouble?: () => readonly {
    readonly recordId: string; readonly dormant: boolean;
    readonly reason: string; readonly consecutiveFailures: number;
  }[];
  /**
   * The editor's static chrome — `index.html`, its stylesheet and its bundle.
   *
   * Absent means this server relays records and serves no page, which is what every test that
   * predates the merge wants. Present means `GET /<name>/` is the editor.
   */
  readonly staticDir?: string;
  /**
   * Which seat to offer for a document, given its directory -- read by both the front door's
   * fallback list (front-door.ts) and the raw JSON at `GET /`. A null directory asks for the
   * host's existing default seat, for an empty front door that has no document to resolve from.
   *
   * A FUNCTION rather than a map, and injected rather than read here, because where a person's
   * seats are written down is the CLI's business: this server relays records and would other-
   * wise have to grow an opinion about a config file it has no other reason to know exists.
   * Absent, links carry no seat -- which is what every test that predates the door wants.
   */
  readonly seatFor?: (docPath: string | null) => string | null;
  /**
   * "I was asked to stop" — told to whoever OWNS this server, because stopping is more than
   * closing a socket.
   *
   * `zettel serve` holds a discovery note that says where it is, and that note has to be released
   * by the process that wrote it (`releaseServer` compares pid AND epoch, so a successor's claim
   * survives). This server cannot do that: it does not know the note exists. So it does the half
   * it owns -- answer the request -- and hands the rest back to its owner.
   *
   * Called ONCE, and only AFTER the response has flushed. Absent, the server closes itself, which
   * is what every caller with nowhere to write anything down wants.
   */
  readonly onStopRequested?: () => void;
  readonly pauseRecordMove?: (path: string) => Promise<(path: string) => void>;
  /**
   * The host's private custody directory (spec §3). Present, every `*.zettel` under it joins the
   * shelf beside the configured roots — same scan, same record machinery, one lifecycle. It is
   * NOT a configured root: the handshake's `roots` stays what the person configured, because
   * clients compare that list against roots.json and the held root is the host's own business.
   * The directory is created here rather than reported unreachable — the host owns it.
   */
  readonly heldRoot?: string;
  /**
   * The custody module (spec §4) — birth and export for held records. INJECTED, exactly as
   * `seatFor` is and for the same reason: birthing a record needs @zettel/model and the Client,
   * which this zero-dependency relay must not import. Absent, the lifecycle routes refuse with a
   * sentence rather than pretending this server holds anything.
   */
  readonly custody?: CustodyHandlers;
  /** The MCP endpoint's handler (spec §6) — injected like `custody`, and for the same law. */
  readonly mcp?: (body: string, ctx: McpCtx) => Promise<McpReply>;
  readonly invitations?: (action: "people" | "invite" | "join" | "find" | "hire", args: Record<string, unknown>, ctx: McpCtx) => Promise<unknown>;
  /**
   * The grant door (spec §3a, §7) — injected like `custody`/`mcp`, and for the same law: it
   * needs `@zettel/collaboration` to fold chain validity, which this zero-dependency relay must
   * not import. Its shape is CURRIED at the caller (`grantAtDoor(ctx, keysRoot)` in
   * `tools/zettel-cli/src/identity-door.ts`) so the SAME function this server calls is the one
   * `zettel_grant`'s MCP tool calls too — "two doors, one law." This router's own job is only the
   * glue: parse the POSTed JSON, hand it straight to whatever was injected, and translate the
   * answer into a status line.
   */
  readonly grantAtDoor?: (args: {
    readonly record: string;
    readonly seat: string;
    readonly grantee: string;
    readonly key?: string;
  }) => { readonly ok: true; readonly receipt: string } | { readonly ok: false; readonly refusal: string };
  /**
   * The revoke door -- the grant door's mirror, injected for the same law and curried the same
   * way (`revokeAtDoor(ctx, keysRoot)` in `identity-door.ts`), so the SAME function
   * `zettel_revoke`'s MCP tool calls answers the page's revoke. Added 2026-09-14 when the MCP
   * door stopped signing for a bare human seat: the staff page revokes under the person's seat,
   * so it needed a door of its own that is not an MCP tool.
   */
  readonly revokeAtDoor?: (args: {
    readonly record: string;
    readonly seat: string;
    readonly target: string;
  }) => { readonly ok: true; readonly receipt: string } | { readonly ok: false; readonly refusal: string };
  /**
   * Is the record at `dir` signed (spec §2/§7)? Injected like `custody`/`mcp`/`grantAtDoor`, and
   * for the same law: classifying a record needs `@zettel/collaboration`'s `classifyRecord`,
   * which this zero-dependency relay must not import. TYPE-ONLY here — the real implementation
   * (`classifyRecord(readDir(dir).txns).kind !== "unsigned"`, the SAME test `zettel_list_records`
   * already answers with, mcp-tools.ts) is wired in `serve-verb.ts`'s `cmdServe`.
   *
   * Absent, `GET /.well-known/zettel/records` entries carry no `signed` field at all — not
   * `signed: false` — so every caller and test that predates this hook sees byte-identical
   * output (final-review M2: spec §7 names `signed` on "`zettel_list_records` and the lifecycle
   * list" both; the MCP tool had it, this route did not).
   */
  readonly signedOf?: (dir: string) => boolean;
  /** Identity for the native rename preview. Reading the founding grant belongs to the CLI;
   * this router only joins that reading to its own shelf and existing backlink sweeper. */
  readonly recordIdOf?: (dir: string) => string | null;
  /** Unsalted legacy births can share an id without being copies. */
  readonly birthSaltOf?: (dir: string) => string | null;
  readonly regimeOf?: (dir: string) => "sealed" | "clear" | null;
  /**
   * The `sync` block (spec §9) for a record at `dir` on this host's shelf — relay, recordId,
   * pending (Task 6 fills this in; the field ships now so its shape is stable), and collision
   * names. Injected like `signedOf`, and for the same law: resolving a record's `recordId` needs
   * `@zettel/collaboration`'s `recordIdOf`, and its binding lives in `sync-state.ts`'s
   * `loadBinding` — both zettel-cli concerns this zero-dependency relay must not import. The real
   * implementation (`mcp-tools.ts`'s own `syncBlockFor`, the same shape `zettel_list_records`
   * answers with) is wired in `serve-verb.ts`'s `cmdServe`.
   *
   * `null` for a record with no binding — the hook itself always answers SOMETHING (never
   * `undefined`), so this router's own fold ("was a hook even injected" vs. "did it answer with a
   * binding") stays two honest questions instead of one ambiguous one. Absent hook, absent
   * `sync` key altogether — the same present-or-omitted contract `signedOf` already keeps.
   */
  readonly syncOf?: (dir: string) => {
    readonly relay: string;
    readonly recordId: string;
    readonly pending: readonly string[];
    readonly collisions: readonly string[];
  } | null;
  /**
   * `GET /.shelf/arrangement`'s real computation (shelf-as-a-record spec) — injected like
   * `signedOf`/`syncOf`, and for the same law: reading a shelf record needs `loadDoc`
   * (`@zettel/collaboration`), which drags in `@zettel/projection` and `@zettel/marginalia`
   * through `groupsIn`/`outcomeFor` — all of it exactly what this zero-dependency relay must not
   * import. The real implementation (`arrangementOf`, `tools/zettel-cli/src/arrangement-io.ts`)
   * is wired in `serve-verb.ts`'s `cmdServe`, beside `signedOf`/`syncOf`.
   *
   * Takes the roots to search (this router already knows how to union `cachedRoots` with
   * `heldRoot` — see the route) and the current `Shelf`, so the resolution of every member name
   * happens against the SAME shelf the rest of this process is answering from.
   *
   * Absent, the route answers 503, never an empty arrangement — "started without a reader" and
   * "nobody has arranged anything" are different facts, and answering the second for the first
   * would be substituting for absence.
   */
  readonly arrangement?: (roots: readonly string[], shelf: Shelf) => Arrangement;
  /**
   * Put a record away, or take it back. Injected for the arrangement's own reason: the claim is
   * appended to a root's `shelf.zettel` under a seat, and roots, shelves and seats are the CLI
   * host's business. Returns the receipt; throws with a reason a person can read.
   */
  readonly archive?: (record: string, archived: boolean, seat: string) => string;
  /** The read-only staff snapshot. Injected because runner config, process state, and ledgers
   * belong to the CLI host; this router only owns the GET boundary and current shelf. */
  readonly staff?: (shelf: Shelf) => unknown;
  /**
   * The relay's mailboxes (spec §3, the Kasten sync design) — injected exactly like
   * `custody`/`mcp`/`grantAtDoor`, and for the same law: gating a posted transaction against a
   * mailbox's own chain validity needs `@zettel/collaboration`'s `classifyRecord`, which this
   * zero-dependency relay must not import. Declared HERE rather than in `zettel-cli` (unlike
   * `CustodyHandlers`/`McpCtx`) because `RelayHandlers`' shape is itself plain data — every
   * field is a primitive or `unknown` — so it costs this file nothing to own it directly, and a
   * reader of ONE file sees the whole wire contract this router's relay routes speak.
   *
   * Absent, EVERY relay route answers 404 — not 503, unlike custody/mcp/grant. Those three
   * routes serve documents this process may or may not hold; the relay namespace is not "this
   * server's own document surface with one capability missing," it is a second protocol this
   * router merely knows how to carry. A server started without it carries no trace of it at all.
   */
  readonly relay?: RelayHandlers;
  readonly ensureAsset?: (dir: string) => Promise<void>;
}

/**
 * The relay's mailbox surface (spec §3): store-and-forward for one signed record's txn set,
 * behind a capability-by-knowledge id. Every method is synchronous and returns a status+body
 * pair rather than writing the response itself — the router (below) owns HTTP; this contract
 * owns none of it, so the CLI-side implementation (`relayHandlers`, tools/zettel-cli/src/
 * relay-handlers.ts) can be unit-tested with no HTTP server at all, and this file's own tests
 * can fake it with no `@zettel/collaboration` import (the zero-dependency law).
 *
 * The relay "authenticates nobody" (spec §3): reads are capability-by-knowledge (the record id
 * IS the token), and the ONE write check — `txnPost`'s spam gate — is a chain-validity fold, not
 * an identity check. Nothing here signs, orders, or adjudicates; a relay that lied about bytes
 * is caught by the very signatures it moved.
 */
export interface RelayHandlers {
  readonly assetGet?: (recordId: string, id: string) => { readonly status: number; readonly body: unknown };
  readonly assetPost?: (recordId: string, body: unknown) => { readonly status: number; readonly body: unknown };
  /** `POST records` — verify the founding txn is a chain-valid founding self-grant, derive the
   *  record id from its bytes, and create the mailbox. 201 `{recordId}` on a fresh mailbox, 200
   *  `{recordId, ok: true, idempotent: true}` re-creating an identical one, 4xx on a tampered or
   *  unsigned founding txn or a base/founding mismatch under an already-taken id. */
  readonly create: (body: { readonly base: string; readonly founding: { readonly name: string; readonly json: string } }) =>
    { readonly status: number; readonly body: unknown };
  /** `GET records/<id>/manifest` — `{manifest: {name, hash}[]}`, sorted by name (spec §4). 404 for
   *  an unknown id. */
  readonly manifest: (recordId: string) => { readonly status: number; readonly body: unknown };
  /** `GET records/<id>/base` — the mailbox's `base.json` bytes, verbatim. 404 for an unknown id. */
  readonly base: (recordId: string) => { readonly status: number; readonly body: unknown };
  /** `GET records/<id>/txns/<name>` — one txn file's bytes, verbatim. 404 for an unknown mailbox
   *  or an unknown name. */
  readonly txnGet: (recordId: string, name: string) => { readonly status: number; readonly body: unknown };
  /** `POST records/<id>/txns` — the spam gate (spec §3): chain-valid against the mailbox's own
   *  current set PLUS the posted file → 201 `{ok: true}`. An existing name, identical bytes →
   *  200 `{ok: true, idempotent: true}`. An existing name, different bytes → 409, naming both
   *  hashes, never overwritten. Not chain-valid → 403, quoting the fold's own reason. */
  readonly txnPost: (recordId: string, body: { readonly name: string; readonly json: string }) =>
    { readonly status: number; readonly body: unknown };
  /** `POST records/<id>/joins` — the invite box (spec §6): bounded, oldest evicted first, stored
   *  verbatim — claims, not truths; the relay cannot verify a join token. */
  readonly joinPost: (recordId: string, body: unknown) => { readonly status: number; readonly body: unknown };
  /** `GET records/<id>/joins` — every claim currently in the box. */
  readonly joinList: (recordId: string) => { readonly status: number; readonly body: unknown };
  /** The catch-up primitive `GET records/<id>/events` is built on: `{cursor, names}`, the txn
   *  names landed since `cursor` and the cursor to resume from next. Synchronous and
   *  unit-testable on its own (relay.test.ts) — the ROUTE below calls this once, on connect, for
   *  the immediate replay, then calls `subscribe` for everything after. A wake-up signal only —
   *  reconciliation is always a manifest diff (spec §4), never a replay of missed events. */
  readonly eventsSince: (recordId: string, cursor: number) => { readonly status: number; readonly body: unknown };
  /** Register `onEvent` to fire with a txn's name the moment it lands in `recordId`'s mailbox
   *  (`create`'s founding write, or a `txnPost` that reaches `valid`) — the SSE route's live-push
   *  half, the same "publish to every open connection" shape `server.ts`'s own `/events` route
   *  uses (`publish`/`book.clients`), scoped to one mailbox instead of one process's seats.
   *  Returns the unsubscribe function; the route calls it from the connection's `close` handler.
   *  A recordId with no mailbox (yet, or ever) is not an error here — nothing ever fires, and the
   *  route itself has already 404'd via `eventsSince` before a subscription would be attempted. */
  readonly subscribe: (recordId: string, onEvent: (name: string) => void) => () => void;
}

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json",
  ".map": "application/json", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
  ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml", ".woff2": "font/woff2",
  ".txt": "text/plain", ".webmanifest": "application/manifest+json",
};

/**
 * Send a file, refusing anything that resolves outside `root`.
 *
 * The containment check is on the RESOLVED path, not the requested one: `..` survives being
 * decoded, joined and normalised, and only comparing the final absolute path can see where the
 * request actually landed.
 *
 * IT IS UNREACHABLE OVER HTTP TODAY, and that is worth saying rather than leaving for someone to
 * discover: the router refuses any path with a `..` segment before this runs, so no request can
 * arrive here carrying one. Deleting it changes no test — measured, by deleting it. It stays as
 * defence in depth with a real reason rather than a hopeful one: `sendFile` takes a root and a
 * caller-supplied relative path, and the next caller may not have the router's refusal in front of
 * it. The gate that has teeth is on the router's check, where the refusal actually happens.
 */
const sendFile = async (res: ServerResponse, root: string, relative: string, head = false): Promise<void> => {
  const file = resolvePath(join(root, relative));
  if (file !== root && !file.startsWith(root + sep)) {
    res.writeHead(403, { "content-type": "application/json" });
    return void res.end(JSON.stringify({ error: "that path is outside the directory it was asked of" }));
  }
  try {
    if (head) {
      if (!(await stat(file)).isFile()) throw new Error("not a file");
      await access(file, constants.R_OK);
    }
    const bytes = head ? undefined : await readFile(file);
    res.writeHead(200, {
      "content-type": CONTENT_TYPES[extname(file).toLowerCase()] ?? "application/octet-stream",
      ...(extname(file) === ".bin" ? { "content-disposition": "attachment", "x-content-type-options": "nosniff" } : {}),
    });
    res.end(bytes);
  } catch {
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: `no such file: ${relative}` }));
  }
};

/**
 * A resolution that named SOMETHING -- `unknown` never leaves `split`, which returns null instead.
 *
 * Spelled out because the router relies on it: after the `ambiguous` branch returns, what is left
 * has to be the `one` case for `hit.found.doc` to mean anything. Typed as the full `Resolution` it
 * was a latent error, invisible because nothing typechecked this file until a test in the CLI
 * package imported it. Behaviour unchanged -- the narrowing was already true, it was just unsaid.
 */
type Routed = Exclude<ReturnType<typeof resolveName>, { kind: "unknown" }>;

/** Where a client asks "are you a zettel server, and which one". See the router for why here. */
const WELL_KNOWN = "/.well-known/zettel";

/** Where the app chrome (manifest, icons) lives — dot-first, unconstructible as a document name
 *  for the same reason `WELL_KNOWN` is (see the router). */
const APP_CHROME = "/.app/";

/** Where a client asks this server to stop. Under the handshake, for the same reason it is. */
const STOP = `${WELL_KNOWN}/stop`;

/** Where a client asks the lifecycle to birth or list records. Under the handshake, same reason. */
const RECORDS = `${WELL_KNOWN}/records`;

/** One atomic, read-only view of the configured and recently active staff. */
const STAFF = `${WELL_KNOWN}/staff`;

/** Where a client asks the lifecycle to admit a second seat's key (spec §3a, §7). Nested under
 *  RECORDS -- "records" is unconstructible as a document name (shelf.ts prunes dot-prefixed
 *  directories), and a further path segment under an unconstructible prefix is unconstructible
 *  too, so this needs no reservation of its own. */
const GRANT = `${RECORDS}/grant`;

/** Where a client asks the lifecycle to revoke a seat's key (spec §3a). Under RECORDS, same reason. */
const REVOKE = `${RECORDS}/revoke`;

/** Where a client speaks MCP JSON-RPC. Under the handshake, same reason. */
const MCP = `${WELL_KNOWN}/mcp`;

/** Where a client speaks to the relay (spec §3). Under the handshake, same reason: "relay" is
 *  unconstructible as a document name (`shelf.ts` prunes dot-prefixed directories), so this
 *  namespace steals nothing. */
const RELAY_RECORDS = `${WELL_KNOWN}/relay/records`;

/** Where a client asks for the arrangement (shelf-as-a-record, Task 2). Dot-prefixed, same
 *  unconstructibility as `WELL_KNOWN`/`APP_CHROME`: `shelf.ts`'s `scan` prunes any directory
 *  whose name starts with `.`, so no document can ever be named `.shelf`. */
const ARRANGEMENT = "/.shelf/arrangement";
const ARCHIVE = "/.shelf/archive";

/** Where a client asks what the shelf owes it. Dot-prefixed like ARRANGEMENT, for the same
 *  reason: it cannot collide with a record name. */
const SHELF_STATE = "/.shelf/state";

/** One SSE frame naming a landed txn — the relay's own minimal dialect (a `name` only; it moves
 *  no bytes, `GET .../txns/<name>` does that), the same `event: <type>\ndata: <json>\n\n` shape
 *  `server.ts`'s `eventFrame` uses for its own `/events` route. */
const relayEventFrame = (name: string): string => `event: txn\ndata: ${JSON.stringify({ name })}\n\n`;

/** How often the relay's SSE connections get a comment frame to keep an idle socket (and any
 *  proxy between here and the caller) from deciding nothing is there — same purpose as
 *  `server.ts`'s own per-record heartbeat, a much longer period here since a mailbox has no
 *  lease/grace machinery counting on traffic. */
const RELAY_SSE_HEARTBEAT_MS = 15_000;

/** Everything the shelf knows about one document, for `GET /`. */
interface ShelfEntry {
  readonly copies?: readonly string[];
  readonly regime?: "sealed" | "clear";
  readonly name: string; readonly path: string; readonly root: string;
  readonly seat: string | null; readonly active: string | null;
  readonly title?: string;
}

/**
 * When this record last changed: the newest txn-file mtime, or base.json's for a record that has
 * never been written to. Claimed by the filesystem, not by txn `meta` — meta timestamps are
 * unverified by covenant, and mtime is what "recently active" means to the person who was here.
 */
const newestActivity = (docPath: string): string | null => {
  let newest = 0;
  const consider = (file: string): void => {
    try { const t = statSync(file).mtimeMs; if (t > newest) newest = t; } catch {}
  };
  const walk = (dir: string): void => {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p); else consider(p);
    }
  };
  walk(join(docPath, "txns"));
  if (newest === 0) consider(join(docPath, "base.json"));
  return newest === 0 ? null : new Date(newest).toISOString();
};

/** The one error `readBody` rejects with on a limit breach -- distinguished from a stream
 * `error` event so the router can respond BEFORE tearing the connection down (see below). */
class BodyOverLimit extends Error {}

/**
 * Read a request body, bounded. A body over the cap is a refusal, not a truncation.
 *
 * On breach this used to `req.destroy()` in the same tick as the reject -- and `req` and `res`
 * share one socket, so destroying the request destroyed the response's only way out too. The
 * caller (a `.then`/`.catch` continuation) runs on a LATER microtask, by which point the
 * refusal it was about to write had nowhere left to go: the client saw a dropped connection,
 * not the 400 naming why. Fixed by not destroying here at all -- only marking the stream
 * `over` so no more bytes are buffered -- and leaving the actual close to whoever writes the
 * response (`connection: close`, socket destroyed only after that response has flushed).
 */
const readBody = (req: IncomingMessage, limit: number): Promise<string> =>
  new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let settled = false;
    req.on("data", (c: Buffer) => {
      if (settled) return;
      size += c.length;
      if (size > limit) {
        settled = true;
        reject(new BodyOverLimit(`body over ${limit} bytes`));
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => { if (!settled) { settled = true; resolve(Buffer.concat(chunks).toString("utf8")); } });
    req.on("error", (err) => { if (!settled) { settled = true; reject(err); } });
  });

/**
 * Answer a `readBody` rejection. RESPOND FIRST, CLOSE SECOND -- the same rule the STOP route
 * above already follows: the refusal is written and flushed before the socket that carried the
 * still-arriving oversize body is torn down, so the client actually receives the 400 rather
 * than seeing the connection vanish out from under it. Only `BodyOverLimit` needs the explicit
 * `connection: close` + destroy — every other rejection here (bad JSON, a genuine stream
 * error) leaves the request already ended or errored, with nothing left to close early.
 */
const refuseBody = (req: IncomingMessage, res: ServerResponse, err: Error): void => {
  // Not `sendJson` (defined below, scoped to `serveRoots`) -- this helper is written out in
  // full so it can sit beside `readBody`, the module-level function whose contract it answers.
  if (err instanceof BodyOverLimit) {
    res.writeHead(400, { "content-type": "application/json", "connection": "close" });
    res.end(JSON.stringify({ error: err.message }), () => req.destroy());
    return;
  }
  res.writeHead(400, { "content-type": "application/json" });
  res.end(JSON.stringify({ error: err.message }));
};

/** A walk slower than this is worth naming: a shelf that costs a fifth of a second per request is
 *  a configured root the owner cannot see the price of. */
const SLOW_SHELF_MS = 250;

export const serveRoots = (rootsNow: () => RootsRead, opts: ServeOptions = {}): Server => {
  const idle = idleWatch(opts.idleExit);
  const {
    idleExit: _idleExit, epoch: givenEpoch, onStopRequested: _onStopRequested, seatFor,
    // Renamed on the way out: `build` (below) is already the name of this closure's own root
    // walker (see the `const build = (roots) => ...` a few lines down) -- a second `const build`
    // in the same scope would be a duplicate declaration, not a shadow.
    heldRoot: _heldRoot, custody: _custody, mcp: _mcp, invitations: _invitations, grantAtDoor: _grantAtDoor, revokeAtDoor: _revokeAtDoor, staff: _staff, build: buildStamp,
    startedAt, syncTrouble, ...recordOpts
  } = opts;
  // See RecordOptions: ONE value, decided once here, and handed to every record this process
  // builds -- and, when the caller supplied it, the same one it wrote in the discovery file.
  const epoch = givenEpoch ?? randomUUID();

  const records = new Map<string, ServedRecord>();
  const staticRoot = opts.staticDir === undefined ? null : resolvePath(opts.staticDir);

  // REALPATHED, NOT MERELY RESOLVED. `scan()` realpaths every record it finds (shelf.ts), so a
  // held root reached through a symlink (XDG_DATA_HOME under a dotfile-managed link, a linked
  // `~/.local`) would otherwise never match `custodyOf`'s lexical comparison -- every held record
  // would misclassify as "file", leaking its private path and refusing export. The `mkdirSync`
  // above guarantees the directory exists, so `realpathSync` here cannot itself throw ENOENT.
  let heldRoot = opts.heldRoot === undefined ? null : resolvePath(opts.heldRoot);
  if (heldRoot !== null) {
    mkdirSync(heldRoot, { recursive: true });
    heldRoot = realpathSync(heldRoot);
  }
  const custodyOf = (path: string): "held" | "file" =>
    heldRoot !== null && (path === heldRoot || path.startsWith(heldRoot + sep)) ? "held" : "file";

  const now = opts.now ?? Date.now;
  const shelfCacheMs = opts.shelfCacheMs ?? 1_000;
  const shelfSlowMs = opts.shelfSlowMs ?? 50;
  /** What the last walk cost: the window only applies once a walk has proved itself expensive. */
  let lastWalkMs = 0;
  let saidSlow = false;

  /** Everything one walk produces: the names, and the roots that could not be walked. */
  const build = (roots: readonly string[]): { shelf: Shelf; unreachable: readonly RootTrouble[] } => {
    const all = heldRoot === null ? roots : [...roots, heldRoot];
    const began = now();
    const scanned = scan(all, { onUnreachableRoot: "report" });
    const ms = now() - began;
    lastWalkMs = ms;
    // WHICH ROOT COST IT, not merely that something did. Attributing means walking the roots one
    // at a time, which is why it happens ONCE per process and only after a walk has already proved
    // itself slow: a report nobody can act on is worth less than the walk it costs.
    if (ms >= SLOW_SHELF_MS && !saidSlow && opts.onSlowShelf !== undefined) {
      saidSlow = true;
      let worst = { root: all[0] ?? "", ms: 0 };
      for (const root of all) {
        const at = now();
        try { scan([root], { onUnreachableRoot: "report" }); } catch { continue; }
        const cost = now() - at;
        if (cost > worst.ms) worst = { root, ms: cost };
      }
      opts.onSlowShelf({ root: worst.root, ms: Math.max(worst.ms, ms) });
    }
    return { shelf: shelve(scanned.docs), unreachable: scanned.unreachable };
  };

  const sameRoots = (a: readonly string[], b: readonly string[]): boolean =>
    a.length === b.length && a.every((root, i) => root === b[i]);

  // AT CONSTRUCTION THERE IS NO LAST GOOD, SO CONSTRUCTION IS STRICT. An empty shelf built from
  // an unreadable config is precisely the silent degradation the last-good rule below exists to
  // prevent, and at boot there is no previous state to hold. This throws BEFORE `listen`, so
  // nothing is ever bound behind it.
  const boot = rootsNow();
  if (boot.kind === "unreadable") throw new Error(`serve: ${boot.reason}`);
  let cachedRoots: readonly string[] = boot.roots;
  let built = build(cachedRoots);
  let rootsProblem: string | null = null;

  // Hoisted beside the shelf, at serveRoots scope — one sweeper per process, so a second request
  // for a record nothing has touched costs nothing (the cache it keeps warm lives in the sweeper;
  // see createSweep, keyed by txn count). Nothing is spawned until the first backlinks question.
  const linkSweeper = createLinkSweeper();

  // Same footing as `linkSweeper` above, and for the same reason: the CLIENT is cheap to hold --
  // its child is spawned lazily, on the first `/.shelf/state` question -- and it is closed with
  // the server (`server.on("close", ...)` below).
  const stateSweeper: StateSweeper = createStateSweeper();

  /**
   * The shelf, against the roots as they are NOW.
   *
   * THE READ IS CHEAP AND THE WALK IS NOT, which is what makes it affordable to check on every
   * consultation including hits -- a `stat` plus ~200 bytes, against a 10ms directory walk that
   * only runs when the list actually differs.
   *
   * INVALIDATING ON HITS IS LOAD-BEARING. Adding a root can LENGTHEN an existing document's name
   * (see shelf.ts), so a request for `/margin/` can still HIT a stale shelf while `margin` has
   * already become ambiguous -- and would be answered confidently with a document the shelf no
   * longer names.
   *
   * AN UNREADABLE CONFIG HOLDS THE LAST GOOD ROOTS. Reading once made this server immune to
   * everything `roots.json` can do wrong; live reads spend that immunity, so it is bought back
   * here. A server that was serving correctly a second ago must not serve LESS because a text
   * editor is mid-save. The problem is reported (see `rootsProblem`), never silent.
   */
  const currentShelf = (): Shelf => {
    const read = rootsNow();
    if (read.kind === "unreadable") { rootsProblem = read.reason; return built.shelf; }
    rootsProblem = null;
    if (!sameRoots(read.roots, cachedRoots)) {
      // WALK FIRST, PUBLISH SECOND, and take a copy of the list. Assigning `cachedRoots` before
      // `build` returns would, on a throw from `build`, leave the NEW roots cached beside the OLD
      // shelf -- and `sameRoots` would then answer "same" forever, so the walk would never run
      // again and the handshake would publish new roots beside old documents permanently. That is
      // GATE 1b's exact defect, reached through a throw path rather than an ordering one; doing it
      // in this order makes the invariant unconditional instead of contingent on `build` not
      // throwing. The copy is the same argument one level down: a reader that ever handed back an
      // array it later mutated in place could otherwise defeat `sameRoots` by making the cached
      // list change underneath it.
      const next = build(read.roots);
      cachedRoots = [...read.roots];
      built = next;
    }
    return built.shelf;
  };

  const lookUp = (name: string): ReturnType<typeof resolveName> => {
    const first = resolveName(currentShelf(), name);
    if (first.kind !== "unknown") return first;
    // A miss is exactly the moment the cache might be wrong about DOCUMENTS -- a record created
    // under a root that has not itself changed. Hits pay nothing for this.
    built = build(cachedRoots);
    return resolveName(built.shelf, name);
  };

  /**
   * Re-read the roots, and re-walk when the last walk has aged out (`shelfCacheMs`).
   *
   * A CHANGE OF ROOTS IS NEVER HELD BACK: `currentShelf()` above walks unconditionally when the
   * configured roots differ, because that is a different shelf, not a staler one.
   */
  let walkedAt = -Infinity;
  const refreshed = (): Shelf => {
    const before = built;
    currentShelf();
    const at = now();
    if (built !== before) { walkedAt = at; return built.shelf; }
    if (lastWalkMs >= shelfSlowMs && at - walkedAt < shelfCacheMs) return built.shelf;
    built = build(cachedRoots);
    walkedAt = at;
    return built.shelf;
  };
  /** Forget the last walk: this server just changed which records exist. */
  const invalidateShelf = (): void => { walkedAt = -Infinity; };

  const invitationContext = (): McpCtx => ({
    list: () => refreshed().docs.map(doc => ({ name: doc.name, dir: doc.path, custody: custodyOf(doc.path) })),
    resolveDir: name => {
      const found = lookUp(name);
      return found.kind === "one" ? { name: found.doc.name, dir: found.doc.path, custody: custodyOf(found.doc.path) } : null;
    },
  });

  /** Split against one shelf. The caller decides when a disk refresh is actually warranted. */
  const splitOn = (shelf: Shelf, pathname: string): { found: Routed; rest: string } | null => {
    const segments = pathname.split("/").filter((s) => s !== "");
    for (let take = segments.length; take > 0; take--) {
      const name = segments.slice(0, take).join("/");
      const found = resolveName(shelf, name);
      if (found.kind === "one" || found.kind === "ambiguous") {
        const rest = segments.slice(take).join("/");
        return { found, rest: rest === "" ? "/" : `/${rest}` };
      }
    }
    return null;
  };

  /**
   * Split `/a/b/c` into the LONGEST leading run that names a document, and the rest.
   *
   * Longest-first, because a name grows a segment when two documents collide (`docs/margin`), and
   * a shortest-first scan would match a hypothetical `docs` and hand `margin/doc` to it as a route.
   * The remainder always starts with "/", the shape every `createRecord` route handler expects.
   *
   * One request consults one cached shelf. Calling `lookUp` for every possible prefix used to turn
   * `/margin/doc` into a full roots walk for the unknown candidate `margin/doc`; bundle paths paid
   * that cost more than once. A known document is the hit. Only a path with no known document
   * prefix can be a newly-created record, so only that miss refreshes the shelf, once.
   */
  const split = (pathname: string): { found: Routed; rest: string } | null => {
    const first = splitOn(currentShelf(), pathname);
    if (first !== null) return first;
    built = build(cachedRoots);
    return splitOn(built.shelf, pathname);
  };

  // KEYED BY PATH, NOT NAME. A name is a lookup key -- the shelf can hand out a different name
  // for the same directory (it grows a segment when a second document collides, shelf.ts), and
  // conversely a name that used to resolve to one directory can start resolving to a different
  // one once roots change. A directory's identity is its path; caching by name would never
  // rebind when custody moves under a name (an export, or any future rename/retire), silently
  // serving the OLD directory's live record forever under the name that now means something
  // else.
  const recordFor = (dir: string): ServedRecord => {
    const already = records.get(dir);
    if (already !== undefined) return already;
    const made = createRecord(dir, { ...recordOpts, epoch, idle });
    records.set(dir, made);
    return made;
  };

  // A short write barrier closes the gap between the native move and path reconciliation.
  // ponytail: holds all HTTP writes briefly; scope per record if unrelated typing makes refusals frequent.
  // Existing SSE streams keep running; the native process is still the only folder mover.
  const activePosts = new Set<IncomingMessage>();
  const moves = recordMove({
    lookup: (path) => {
      const doc = refreshed().docs.find(doc => doc.path === path);
      if (!doc || custodyOf(path) !== "held") throw new Error("Rename is for app-held records.");
      return { record: recordFor(path), recordId: opts.recordIdOf?.(path) ?? null };
    },
    pauseRuntime: opts.pauseRecordMove ?? (async () => () => {}),
    rekey: (source, destination, record) => {
      records.delete(source); records.set(destination, record); invalidateShelf(); refreshed();
    },
  });

  // UI readers can leave archives dormant. Keep their identities in the index for links, but
  // only replay their histories when somebody opens Archived or includes them in a search.
  const sweepDocs = (shelf: Shelf, url: URL) => {
    if (url.searchParams.get("archived") !== "0") return shelf.docs;
    const roots = heldRoot === null ? cachedRoots : [...cachedRoots, heldRoot];
    const away = new Set(opts.arrangement?.(roots, shelf).archives
      ?.filter((claim) => claim.archived).map((claim) => claim.name));
    return shelf.docs.filter((doc) => !away.has(doc.name));
  };

  const shelfReading = (shelf: Shelf): {
    readonly signature: string;
    json(titles?: ReadonlyMap<string, RecordTitle>): string;
  } => {
    // Longest first makes nested configured roots honest: a document beneath `/notes/work` is
    // grouped there, not under an earlier `/notes` prefix. `cachedRoots` and this shelf come from
    // the same shelf consultation at the call site.
    const roots = [...cachedRoots].sort((a, b) => b.length - a.length);
    const rootFor = (path: string): string => roots.find((root) =>
      path === root || path.startsWith(root.endsWith(sep) ? root : `${root}${sep}`)) ?? "";
    const entries = shelf.docs.map((doc) => {
      let landed: number | null = null;
      try { landed = landedStateOf(doc.path); } catch {}
      return {
        name: doc.name,
        path: doc.path,
        root: rootFor(doc.path),
        seat: seatFor === undefined ? null : seatFor(doc.path),
        landed,
        recordId: opts.recordIdOf?.(doc.path) ?? null,
        birthSalt: opts.birthSaltOf?.(doc.path) ?? null,
      };
    });
    const copies = recordCopies(entries);
    return {
      signature: JSON.stringify(entries),
      json(titles = new Map()) {
        return JSON.stringify(entries.map((entry): ShelfEntry => {
          const title = titles.get(entry.path);
          const regime = opts.regimeOf?.(entry.path);
          return {
            name: entry.name,
            ...(copies.has(entry.name) ? { copies: copies.get(entry.name)! } : {}),
            ...(regime == null ? {} : { regime }),
            ...(typeof title === "string" && title !== "" ? { title } : {}),
            path: entry.path,
            root: entry.root,
            seat: entry.seat,
            active: newestActivity(entry.path),
          };
        }));
      },
    };
  };
  // The signature omits the expensive title fold AND activity stat walk. Every legitimate
  // activity change is an append-only landing, so the landed state invalidates both even when a
  // filesystem gives two writes the same mtime; the ETag still hashes the full body served.
  let shelfResponse: { readonly signature: string; readonly etag: string } | null = null;

  /**
   * The handshake: what a client needs to turn a discovery file's HINT into a fact.
   *
   * The pid rides along because a client that refuses this server has to be able to name the
   * process to act on; the epoch because a park is only judgeable against the memory it was made
   * in; the roots and documents because "is my document here" is the next question every caller
   * asks, and one round trip is better than two.
   */
  const helloJson = (): string => {
    // BEFORE THE LITERAL, DELIBERATELY. `refreshed()` is what re-reads the roots, and object
    // properties evaluate top-to-bottom -- spreading `cachedRoots` above a `refreshed()` call
    // publishes the OLD roots beside the NEW documents, and `edit.ts` builds a shelf out of
    // exactly that pair. `built.unreachable` and `rootsProblem` are the SAME story: `refreshed()`
    // is what updates them too, so they are read after it runs for the same reason `documents` is.
    const documents = refreshed().docs.map((doc) => doc.name);
    return JSON.stringify({
      protocol: PROTOCOL_VERSION,
      ...(opts.version === undefined ? {} : { version: opts.version }),
      seat: seatFor?.(null) ?? null,
      epoch,
      pid: process.pid,
      roots: [...cachedRoots],
      documents,
      // TWO DIFFERENT PROBLEMS WITH TWO DIFFERENT REMEDIES, so two fields rather than one list.
      // A folder that cannot be walked is fixed by fixing the folder; a config that cannot be read
      // is fixed by fixing the file. Folding them together would make the one place that reports
      // both -- `zettel serve --status` -- say one sentence about two situations. (The front door's
      // HTML does not render either field at all; see the comment on that gap in
      // tools/zettel-cli/test/serve-stop.test.ts.)
      unreachableRoots: built.unreachable.map((t) => ({ root: t.root, reason: t.reason })),
      rootsProblem,
      // OPTIONAL BY CONSTRUCTION: spread-when-present, so an injector that says nothing produces
      // a body without the keys — absence must read as "did not say", never as null-the-string.
      ...(buildStamp === undefined ? {} : { build: buildStamp }),
      ...(startedAt === undefined ? {} : { startedAt }),
      // OPTIONAL, AND NOT A PROTOCOL BUMP: the client reads it when present and never insists on
      // it, so a host that predates this field still satisfies a new client. (The v2 bump for
      // `unreachableRoots` was forced by the opposite choice — that client REQUIRES the field.)
      ...(syncTrouble === undefined ? {} : { syncTrouble: syncTrouble() }),
    });
  };

  const sendJson = (res: ServerResponse, status: number, body: string, headers: Record<string, string> = {}): void => {
    res.writeHead(status, { "content-type": "application/json", ...headers });
    res.end(body);
  };

  /**
   * What "I was asked to stop" does when nobody upstream wants to hear about it.
   *
   * Closing the connections as well as the listener, not `close()` alone: `close()` waits for every
   * open connection, and this server's `/events` streams are by design never done. A shutdown that
   * waits for them is a shutdown that never happens.
   */
  const stopRequested = opts.onStopRequested ?? ((): void => {
    server.closeAllConnections();
    server.close();
  });

  const route = (req: IncomingMessage, res: ServerResponse): void => {
    // Remote loopback pages need a response policy too; Tauri's asset CSP alone does not cover them.
    if (staticRoot !== null) res.setHeader("Content-Security-Policy", "default-src 'self'; connect-src 'self' ipc: http://ipc.localhost; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; object-src 'none'; base-uri 'self'; form-action 'self'");
    const url = new URL(req.url ?? "/", "http://localhost");
    // Decoded, so `%2e%2e` cannot smuggle a traversal past a check written against literal dots.
    // A malformed escape is a refusal, never a pass-through: `decodeURIComponent` throws on one.
    let pathname: string;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      return sendJson(res, 400, JSON.stringify({ error: "malformed percent-encoding in the path" }));
    }
    // A name is a key into the shelf, never a path to walk. `..` cannot appear in a name the shelf
    // produced, so a request carrying one cannot match -- but refusing it by NAME rather than
    // letting it fall through to "no document named" says which rule it broke.
    if (pathname.split("/").some((s) => s === "..")) {
      return sendJson(res, 400, JSON.stringify({ error: "a document name cannot contain '..'" }));
    }

    if (pathname === `${WELL_KNOWN}/record-move`) {
      if (req.method !== "POST") return sendJson(res, 405, JSON.stringify({ error: "record-move requires POST" }));
      void readBody(req, 65536).then(async body => {
        const data = JSON.parse(body);
        if (data?.action === "finish") return moves.finish(data.token);
        if (data?.action !== "prepare") throw new Error("Choose prepare or finish.");
        if (activePosts.size > 0) throw new Error("An edit or agent request is still finishing. Try Rename again in a moment.");
        return moves.prepare(data.source, data.destination, data.recordId);
      }).then(result => sendJson(res, 200, JSON.stringify(result)),
        error => sendJson(res, 409, JSON.stringify({ error: error.message }))).catch(() => {});
      return;
    }
    if (req.method !== "GET" && req.method !== "HEAD" && pathname !== STOP) {
      if (moves.busy()) return sendJson(res, 503, JSON.stringify({ error: "A record is being renamed. Try again in a moment." }));
      activePosts.add(req);
      const end = res.end;
      res.end = function (this: ServerResponse, ...args: unknown[]) {
        activePosts.delete(req);
        return Reflect.apply(end, this, args);
      } as typeof res.end;
      req.once("aborted", () => { if (!req.complete) activePosts.delete(req); });
    }

    // STOPPING, OVER HTTP, BECAUSE THE ALTERNATIVE IS A SIGNAL.
    //
    // This server is long-lived and usually detached: whoever started it has typically gone home,
    // so a person needs a way to end it that does not involve finding it in `ps`. The standing rule
    // in this codebase is that nothing ever signals a pid it did not itself spawn -- a note's pid
    // may have been recycled into somebody's editor an hour ago (see `replaceServer`) -- and a
    // `--stop` built on `process.kill` would turn that into "never, except here", which is not a
    // rule, it is a habit with an exception. Asking the server to stop needs no exception at all:
    // only a process that is really there can answer, and what answers stops itself.
    //
    // LOOPBACK IS THE ACCESS CONTROL, and it is the only one -- exactly as it is for `?as=<seat>`
    // and `POST /seat/release`, which are equally unauthenticated self-claims. Anyone who can reach
    // this port can already hold any seat and drop anyone else's; the bind address is the boundary,
    // and this route sits inside the same boundary rather than inventing a second, weaker one.
    //
    // POST, AND ONLY POST. GET is what a browser prefetch, a link preview, a restored tab and a
    // curl-to-see-what-that-does all send, and a server that stopped on one could be taken down by
    // a mouse resting over a link. 405 rather than 404, because someone who guessed the method
    // still deserves a door: the refusal names the method that works.
    //
    // RESPOND FIRST, CLOSE SECOND. If the socket dropped before the response flushed, the client
    // would see a dead connection and could not tell "it stopped" from "it crashed" -- one symptom
    // for two opposite facts. So the acknowledgement is written, and only its `finish` callback --
    // the response is on the wire -- calls the hook that ends the process. `connection: close` says
    // so in the response itself, so the client never waits for a keep-alive that is not coming.
    //
    // Matched BEFORE the shelf split, for the reason the handshake is: `shelf.ts` prunes any
    // directory whose name begins with a dot, so no document can ever be named `.well-known`, and
    // this path is unconstructible rather than merely reserved.
    if (pathname === STOP) {
      if (req.method !== "POST") {
        return sendJson(res, 405, JSON.stringify({
          error: `stopping this server is a POST to ${STOP}; ${req.method ?? "that"} is not answered here, and nothing was stopped`,
        }));
      }
      res.writeHead(200, { "content-type": "application/json", "connection": "close" });
      return void res.end(
        JSON.stringify({ stopping: true, pid: process.pid, epoch }),
        () => stopRequested(),
      );
    }

    // THE LIFECYCLE, under the handshake's namespace for the handshake's reason: `records` is a
    // perfectly good document name, and a root-level route would steal it. Dot-prefixed paths are
    // unconstructible as document names (shelf.ts prunes them), so nothing is stolen here.
    if (pathname === RECORDS) {
      if (req.method === "GET") {
        const signedOf = opts.signedOf;
        const syncOf = opts.syncOf;
        const entries = refreshed().docs.map((doc) => {
          const base = custodyOf(doc.path) === "held"
            ? { name: doc.name, custody: "held" as const }
            : { name: doc.name, custody: "file" as const, dir: doc.path };
          // signed OMITTED (not `signed: false`) when no hook was injected -- byte-identical to
          // every pre-M2 caller/test. See `ServeOptions.signedOf`.
          const regime = opts.regimeOf?.(doc.path);
          const withRegime = regime == null ? base : { ...base, regime };
          const withSigned = signedOf === undefined ? withRegime : { ...withRegime, signed: signedOf(doc.path) };
          // sync OMITTED both when no hook was injected AND when the hook answers `null` (no
          // binding for this record) -- same present-or-omitted contract as `signed`. See
          // `ServeOptions.syncOf`.
          if (syncOf === undefined) return withSigned;
          const sync = syncOf(doc.path);
          return sync === null ? withSigned : { ...withSigned, sync };
        });
        return sendJson(res, 200, JSON.stringify(entries));
      }
      if (req.method !== "POST") {
        return sendJson(res, 405, JSON.stringify({ error: `the lifecycle speaks GET and POST at ${RECORDS}; ${req.method} is not answered here` }));
      }
      const custody = opts.custody;
      if (custody === undefined) {
        return sendJson(res, 503, JSON.stringify({ error: "this server holds no custody; it was started without a held root" }));
      }
      void readBody(req, 65536).then((body) => {
        let asked: { name?: unknown; seat?: unknown };
        try { asked = JSON.parse(body) as { name?: unknown; seat?: unknown }; }
        catch { return sendJson(res, 400, JSON.stringify({ error: "the birth request is a JSON object: {\"name\": …, \"seat\": …}" })); }
        if (typeof asked.name !== "string" || asked.name === "") {
          return sendJson(res, 400, JSON.stringify({ error: "a birth names the record: {\"name\": …}" }));
        }
        if (typeof asked.seat !== "string" || asked.seat === "") {
          return sendJson(res, 400, JSON.stringify({ error: "a birth names the seat that owns the birth transaction: {\"seat\": …}" }));
        }
        if (lookUp(asked.name).kind !== "unknown") {
          return sendJson(res, 409, JSON.stringify({ error: `a record named ${JSON.stringify(asked.name)} is already on this shelf` }));
        }
        try {
          const receipt = custody.birth(asked.name, asked.seat);
          // THIS PROCESS JUST CHANGED WHICH RECORDS EXIST, so the walk window does not apply: a
          // record you made is on the shelf the moment you ask for it, not up to a second later.
          invalidateShelf();
          // SPREAD, NOT PICKED: a signed birth's receipt carries `keyPath`/`keyNote` (spec §5's
          // key-loss sentence, "your key lives at …"), and this is the one door a caller with no
          // MCP client (a plain curl, a future non-MCP lifecycle client) has to receive it
          // through. `zettel_create_record` (mcp-tools.ts) already spreads the same receipt; this
          // mirrors it rather than naming `name` alone and silently dropping the other two.
          return sendJson(res, 201, JSON.stringify({ ...receipt, custody: "held" }));
        } catch (err) {
          return sendJson(res, 400, JSON.stringify({ error: (err as Error).message }));
        }
      }).catch((err: Error) => refuseBody(req, res, err));
      return;
    }

    if (pathname.startsWith(`${WELL_KNOWN}/invitations/`)) {
      const action = pathname.slice(`${WELL_KNOWN}/invitations/`.length);
      if (action !== "people" && action !== "invite" && action !== "join" && action !== "find" && action !== "hire") return sendJson(res, 404, JSON.stringify({ error: "Unknown invitation action." }));
      if (req.method !== "POST") return sendJson(res, 405, JSON.stringify({ error: "Invitations use POST." }));
      const local = new URL(`http://${req.headers.host ?? "invalid"}`);
      if (!["127.0.0.1", "localhost", "[::1]"].includes(local.hostname)
        || (req.headers.origin !== undefined && req.headers.origin !== local.origin)) {
        return sendJson(res, 403, JSON.stringify({ error: "Invitations belong to this local Colophon window." }));
      }
      if (!req.headers["content-type"]?.startsWith("application/json")) return sendJson(res, 415, JSON.stringify({ error: "Invitations use JSON." }));
      if (!opts.invitations) return sendJson(res, 503, JSON.stringify({ error: "This host cannot handle invitations." }));
      void readBody(req, 32768).then(async body => {
        let args: unknown;
        try { args = JSON.parse(body); } catch { return sendJson(res, 400, JSON.stringify({ error: "Invalid invitation request." })); }
        if (!args || typeof args !== "object" || Array.isArray(args)) return sendJson(res, 400, JSON.stringify({ error: "Invalid invitation request." }));
        try { sendJson(res, 200, JSON.stringify(await opts.invitations!(action, args as Record<string, unknown>, invitationContext()))); }
        catch (error) { sendJson(res, 400, JSON.stringify({ error: (error as Error).message })); }
      }).catch((error: Error) => refuseBody(req, res, error));
      return;
    }

    if (pathname === STAFF) {
      if (req.method !== "GET") {
        return sendJson(res, 405, JSON.stringify({ error: `staff is a GET at ${STAFF}; ${req.method} is not answered here` }));
      }
      if (opts.staff === undefined) {
        return sendJson(res, 503, JSON.stringify({ error: "this server was started without a staff reader" }));
      }
      try {
        const body = JSON.stringify(opts.staff(refreshed()));
        const etag = `"${createHash("sha256").update(body).digest("base64url")}"`;
        const validators = req.headers["if-none-match"]?.split(",").map((tag) => tag.trim()) ?? [];
        if (validators.includes("*") || validators.includes(etag)) {
          res.writeHead(304, { etag });
          return void res.end();
        }
        return sendJson(res, 200, body, { etag });
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        return sendJson(res, 503, JSON.stringify({ error: `staff could not be read: ${reason}` }));
      }
    }

    // THE GRANT ROUTE (spec §3a, §7): "two doors, one law" — the SAME `grantAtDoor(ctx,
    // keysRoot)` function `zettel_grant`'s MCP tool calls, injected here as `ServeOptions.
    // grantAtDoor`. This router does no chain-validity reasoning of its own: it parses the
    // POSTed JSON into the shape the door wants, calls it, and turns the answer into a status
    // line. METHOD BEFORE CONFIGURATION, for the same reason the MCP route orders it that way —
    // POST-or-405 is true regardless of whether this server was started with a grant door.
    if (pathname === GRANT) {
      if (req.method !== "POST") {
        return sendJson(res, 405, JSON.stringify({ error: `granting is a POST to ${GRANT}; ${req.method} is not answered here` }));
      }
      const grantAtDoor = opts.grantAtDoor;
      if (grantAtDoor === undefined) {
        return sendJson(res, 503, JSON.stringify({ error: "this server was started without a grant door" }));
      }
      void readBody(req, 65536).then((body) => {
        let asked: { record?: unknown; seat?: unknown; grantee?: unknown; key?: unknown };
        try { asked = JSON.parse(body) as typeof asked; }
        catch {
          return sendJson(res, 400, JSON.stringify({
            error: "a grant is a JSON object: {\"record\": …, \"seat\": …, \"grantee\": …, \"key\"?: …}",
          }));
        }
        if (typeof asked.record !== "string" || asked.record === "") {
          return sendJson(res, 400, JSON.stringify({ error: "a grant names the record: {\"record\": …}" }));
        }
        if (typeof asked.seat !== "string" || asked.seat === "") {
          return sendJson(res, 400, JSON.stringify({ error: "a grant names the granting seat: {\"seat\": …}" }));
        }
        if (typeof asked.grantee !== "string" || asked.grantee === "") {
          return sendJson(res, 400, JSON.stringify({ error: "a grant names the grantee seat: {\"grantee\": …}" }));
        }
        if (asked.key !== undefined && typeof asked.key !== "string") {
          return sendJson(res, 400, JSON.stringify({ error: "key, when given, is a string public key" }));
        }
        try {
          const result = grantAtDoor({
            record: asked.record, seat: asked.seat, grantee: asked.grantee,
            ...(asked.key === undefined ? {} : { key: asked.key }),
          });
          if (!result.ok) return sendJson(res, 403, JSON.stringify({ error: result.refusal }));
          return sendJson(res, 200, result.receipt);
        } catch (err) {
          return sendJson(res, 400, JSON.stringify({ error: (err as Error).message }));
        }
      }).catch((err: Error) => refuseBody(req, res, err));
      return;
    }

    // THE REVOKE ROUTE: the grant route's mirror, glue only -- parse, hand to the injected door,
    // translate. Same method-before-configuration ordering.
    if (pathname === REVOKE) {
      if (req.method !== "POST") {
        return sendJson(res, 405, JSON.stringify({ error: `revoking is a POST to ${REVOKE}; ${req.method} is not answered here` }));
      }
      const revokeAtDoor = opts.revokeAtDoor;
      if (revokeAtDoor === undefined) {
        return sendJson(res, 503, JSON.stringify({ error: "this server was started without a revoke door" }));
      }
      void readBody(req, 65536).then((body) => {
        let asked: { record?: unknown; seat?: unknown; target?: unknown };
        try { asked = JSON.parse(body) as typeof asked; }
        catch {
          return sendJson(res, 400, JSON.stringify({
            error: "a revoke is a JSON object: {\"record\": …, \"seat\": …, \"target\": …}",
          }));
        }
        if (typeof asked.record !== "string" || asked.record === "") {
          return sendJson(res, 400, JSON.stringify({ error: "a revoke names the record: {\"record\": …}" }));
        }
        if (typeof asked.seat !== "string" || asked.seat === "") {
          return sendJson(res, 400, JSON.stringify({ error: "a revoke names the revoking seat: {\"seat\": …}" }));
        }
        if (typeof asked.target !== "string" || asked.target === "") {
          return sendJson(res, 400, JSON.stringify({ error: "a revoke names the seat being revoked: {\"target\": …}" }));
        }
        try {
          const result = revokeAtDoor({ record: asked.record, seat: asked.seat, target: asked.target });
          if (!result.ok) return sendJson(res, 403, JSON.stringify({ error: result.refusal }));
          return sendJson(res, 200, result.receipt);
        } catch (err) {
          return sendJson(res, 400, JSON.stringify({ error: (err as Error).message }));
        }
      }).catch((err: Error) => refuseBody(req, res, err));
      return;
    }

    if (pathname === MCP) {
      // METHOD BEFORE CONFIGURATION. The method rule ("MCP here is a POST") is true regardless
      // of whether this server happens to have been started with an MCP handler -- a GET is
      // wrong on ANY server, so it earns 405 before a missing handler earns 503. Checking
      // configuration first told a caller who merely used the wrong verb "unavailable" even on
      // a server that speaks MCP perfectly well, once a handler is supplied.
      if (req.method !== "POST") {
        return sendJson(res, 405, JSON.stringify({ error: `MCP here is a POST to ${MCP}; ${req.method} is not answered` }));
      }
      const mcp = opts.mcp;
      if (mcp === undefined) {
        return sendJson(res, 503, JSON.stringify({ error: "this server was started without an MCP surface" }));
      }
      // THE CTX IS THE ROUTER'S OWN SHELF — one resolver, not a second one growing in the tools.
      const disconnected = new AbortController();
      const onClose = (): void => { if (!res.writableEnded) disconnected.abort(); };
      res.once("close", onClose);
      const ctxNow: McpCtx = {
        signal: disconnected.signal,
        seatsHere: (dir) => [...new Set([
          ...(records.get(dir)?.seatsHere() ?? []),
          ...(opts.supervisedWork?.read(dir) ?? []).map((claim) => claim.seat),
        ])],
        list: () => refreshed().docs.map((doc) => ({ name: doc.name, dir: doc.path, custody: custodyOf(doc.path) })),
        resolveDir: (name: string) => {
          const found = lookUp(name);
          return found.kind === "one"
            ? { name: found.doc.name, dir: found.doc.path, custody: custodyOf(found.doc.path) }
            : null;
        },
      };
      void readBody(req, 4 * 1024 * 1024).then(async (body) => {
        try {
          const call = JSON.parse(body);
          if (call?.method === "tools/call" && call.params?.name === "zettel_wait") activePosts.delete(req);
        } catch { /* The MCP handler supplies the protocol error. */ }
        const reply = await mcp(body, ctxNow);
        if (reply.body === null) { res.writeHead(reply.status); return void res.end(); }
        sendJson(res, reply.status, reply.body);
      }).catch((err: Error) => refuseBody(req, res, err))
        .finally(() => res.off("close", onClose));
      return;
    }

    // THE RELAY (spec §3): a mailbox store-and-forward surface, entirely separate from this
    // process's own document shelf — a mailbox has no `dir`, no seat, no editor. Injected like
    // custody/mcp/grant, but ABSENT means the WHOLE NAMESPACE is unconstructible (404 for every
    // relay route, never 503): unlike custody/mcp/grant, which serve documents this process may
    // or may not hold, a `zettel serve` without a relay injected carries no trace of the relay
    // protocol at all — there is no "relay with one capability missing" to report unavailable.
    if (pathname === RELAY_RECORDS || pathname.startsWith(`${RELAY_RECORDS}/`)) {
      const relay = opts.relay;
      if (relay === undefined) {
        return sendJson(res, 404, JSON.stringify({ error: `no relay route for ${req.method} ${pathname}` }));
      }

      if (pathname === RELAY_RECORDS) {
        if (req.method !== "POST") {
          return sendJson(res, 405, JSON.stringify({ error: `creating a mailbox is a POST to ${RELAY_RECORDS}; ${req.method} is not answered here` }));
        }
        void readBody(req, 4 * 1024 * 1024).then((raw) => {
          let asked: { base?: unknown; founding?: unknown };
          try { asked = JSON.parse(raw) as typeof asked; }
          catch {
            return sendJson(res, 400, JSON.stringify({
              error: "a mailbox creation is a JSON object: {\"base\": …, \"founding\": {\"name\": …, \"json\": …}}",
            }));
          }
          if (typeof asked.base !== "string") {
            return sendJson(res, 400, JSON.stringify({ error: "\"base\" must be the base.json bytes, as a string" }));
          }
          const founding = asked.founding as { name?: unknown; json?: unknown } | null | undefined;
          if (typeof founding !== "object" || founding === null
            || typeof founding.name !== "string" || typeof founding.json !== "string") {
            return sendJson(res, 400, JSON.stringify({
              error: "\"founding\" must be {\"name\": …, \"json\": …}, both strings",
            }));
          }
          const result = relay.create({ base: asked.base, founding: { name: founding.name, json: founding.json } });
          return sendJson(res, result.status, JSON.stringify(result.body));
        }).catch((err: Error) => refuseBody(req, res, err));
        return;
      }

      // A sub-resource under one mailbox: "<id>/<tail...>". `<name>` (the `/txns/<name>` leaf)
      // can itself carry a `/` — a slash seat's own convention, same as every other txn name in
      // this codebase — so this splits on the FIRST `/` only, never re-splits the whole path.
      const rest = pathname.slice(RELAY_RECORDS.length + 1);
      const slash = rest.indexOf("/");
      if (slash === -1) {
        return sendJson(res, 404, JSON.stringify({ error: `no relay route for ${req.method} ${pathname}` }));
      }
      const recordId = rest.slice(0, slash);
      const tail = rest.slice(slash); // starts with "/"

      if (tail === "/assets" || tail.startsWith("/assets/")) {
        if (!relay.assetGet || !relay.assetPost) return sendJson(res, 501, JSON.stringify({ error: "relay needs an attachment-sync update" }));
        if (tail === "/assets" && req.method === "POST") {
          // 25 MiB files plus the sealed/base64 envelope. Bounded before JSON parsing.
          void readBody(req, 48 * 1024 * 1024).then(raw => {
            let body: unknown;
            try { body = JSON.parse(raw); } catch { return sendJson(res, 400, JSON.stringify({ error: "invalid attachment JSON" })); }
            const r = relay.assetPost!(recordId, body);
            sendJson(res, r.status, JSON.stringify(r.body));
          }).catch(err => refuseBody(req, res, err));
          return;
        }
        if (tail.startsWith("/assets/") && req.method === "GET") {
          const r = relay.assetGet(recordId, tail.slice(8));
          return sendJson(res, r.status, JSON.stringify(r.body));
        }
        return sendJson(res, 405, JSON.stringify({ error: "attachments use POST assets or GET assets/<id>" }));
      }
      if (tail === "/manifest") {
        if (req.method !== "GET") {
          return sendJson(res, 405, JSON.stringify({ error: `the manifest is a GET; ${req.method} is not answered here` }));
        }
        const r = relay.manifest(recordId);
        return sendJson(res, r.status, JSON.stringify(r.body));
      }
      if (tail === "/base") {
        if (req.method !== "GET") {
          return sendJson(res, 405, JSON.stringify({ error: `base.json is a GET; ${req.method} is not answered here` }));
        }
        const r = relay.base(recordId);
        return sendJson(res, r.status, JSON.stringify(r.body));
      }
      // SSE, per spec §3's own words ("SSE stream of newly landed txn names, for live sync") —
      // NOT a poll. `eventsSince` still does every byte of the actual work: it is the catch-up
      // source (called once, here, for the immediate replay past `?cursor=`) AND stays the
      // synchronous, unit-testable seam relay-handlers.ts's tests drive directly. This route is
      // only transport around it, exactly as `server.ts`'s own `handleEvents` is transport
      // around its record's state — a live txn after that is delivered through `subscribe`,
      // never by the caller polling this route again.
      if (tail === "/events") {
        if (req.method !== "GET") {
          return sendJson(res, 405, JSON.stringify({ error: `events is a GET; ${req.method} is not answered here` }));
        }
        const cursorParam = url.searchParams.get("cursor");
        const parsedCursor = cursorParam === null ? 0 : Number(cursorParam);
        const cursor = Number.isFinite(parsedCursor) && parsedCursor >= 0 ? Math.floor(parsedCursor) : 0;

        // Answered as ordinary JSON, not SSE, when there is nothing to stream — a missing
        // mailbox or an escaping recordId is a 404/400 a caller can read like any other relay
        // route's refusal, not a stream that opens and then has nothing to say.
        const initial = relay.eventsSince(recordId, cursor);
        if (initial.status !== 200) {
          return sendJson(res, initial.status, JSON.stringify(initial.body));
        }

        req.socket.setTimeout(0);
        res.socket?.setTimeout(0);
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });

        // Guarded like every other client write in this file: a socket that died between
        // `writeHead` and here is ordinary traffic (the `close` handler below cleans up), not a
        // throw that should take the router down.
        const write = (frame: string): void => { try { res.write(frame); } catch { /* socket already gone */ } };

        const { names } = initial.body as { readonly cursor: number; readonly names: readonly string[] };
        for (const name of names) write(relayEventFrame(name));
        write(": connected\n\n"); // a comment frame flushes headers immediately, same as server.ts's own route

        // SUBSCRIBE AFTER THE CATCH-UP, IN THE SAME SYNCHRONOUS TICK. Nothing async separates
        // `eventsSince` (above) from `subscribe` (here) — no `await`, no queued microtask — so no
        // other request on this single-threaded process can land a txn in the gap between "read
        // the snapshot" and "start listening past it." A txn is therefore delivered exactly once:
        // in the replay above if it landed before this line, or through `onEvent` below if not.
        const unsubscribe = relay.subscribe(recordId, (name) => write(relayEventFrame(name)));
        const heartbeat = setInterval(() => write(": heartbeat\n\n"), RELAY_SSE_HEARTBEAT_MS);
        req.on("close", () => {
          clearInterval(heartbeat);
          unsubscribe();
        });
        return;
      }
      if (tail === "/joins") {
        if (req.method === "GET") {
          const r = relay.joinList(recordId);
          return sendJson(res, r.status, JSON.stringify(r.body));
        }
        if (req.method === "POST") {
          void readBody(req, 16384).then((raw) => {
            let body: unknown;
            try { body = JSON.parse(raw); }
            catch { return sendJson(res, 400, JSON.stringify({ error: "a join entry is a JSON value" })); }
            const r = relay.joinPost(recordId, body);
            return sendJson(res, r.status, JSON.stringify(r.body));
          }).catch((err: Error) => refuseBody(req, res, err));
          return;
        }
        return sendJson(res, 405, JSON.stringify({ error: `joins speaks GET and POST; ${req.method} is not answered here` }));
      }
      if (tail === "/txns") {
        if (req.method !== "POST") {
          return sendJson(res, 405, JSON.stringify({ error: `posting a txn is a POST to .../txns; ${req.method} is not answered here` }));
        }
        void readBody(req, 4 * 1024 * 1024).then((raw) => {
          let asked: { name?: unknown; json?: unknown };
          try { asked = JSON.parse(raw) as typeof asked; }
          catch {
            return sendJson(res, 400, JSON.stringify({ error: "a txn post is a JSON object: {\"name\": …, \"json\": …}" }));
          }
          if (typeof asked.name !== "string" || typeof asked.json !== "string") {
            return sendJson(res, 400, JSON.stringify({ error: "a txn post names both \"name\" and \"json\", as strings" }));
          }
          const r = relay.txnPost(recordId, { name: asked.name, json: asked.json });
          return sendJson(res, r.status, JSON.stringify(r.body));
        }).catch((err: Error) => refuseBody(req, res, err));
        return;
      }
      if (tail.startsWith("/txns/")) {
        if (req.method !== "GET") {
          return sendJson(res, 405, JSON.stringify({ error: `a txn file is a GET; ${req.method} is not answered here` }));
        }
        const name = tail.slice("/txns/".length);
        const r = relay.txnGet(recordId, name);
        return sendJson(res, r.status, JSON.stringify(r.body));
      }

      return sendJson(res, 404, JSON.stringify({ error: `no relay route for ${req.method} ${pathname}` }));
    }

    // THE HANDSHAKE, AND WHY IT IS AT THIS PATH RATHER THAN `/hello`.
    //
    // A document could legitimately be named `hello`, and a whitelisted `/hello` would then shadow
    // a real document -- the route would be stealing a name that belongs to somebody's record, and
    // the theft would only surface for the one person unlucky enough to have used it.
    //
    // `shelf.ts`'s `scan` prunes any directory whose name starts with `.` (see `prunes` there), so
    // NO document name's first segment can ever begin with a dot. `/.well-known/...` is therefore
    // UNCONSTRUCTIBLE as a document path, not merely reserved: there is no name to lose, and no
    // fixture that could take it. Make the lookalike unconstructible rather than whitelisting the
    // real one -- a reservation is a promise someone can break, and this is not.
    //
    // Matched BEFORE the shelf split, so no document -- present or future -- is consulted first,
    // and before the chrome, so a static file cannot answer a protocol question with a page.
    if (pathname === WELL_KNOWN) {
      if (req.method !== "GET" && req.method !== "HEAD") {
        return sendJson(res, 405, JSON.stringify({ error: `the handshake is a GET; ${req.method} is not answered here` }));
      }
      return sendJson(res, 200, helloJson());
    }

    // `/.app/...` IS THE SAME LAW AS `/.well-known/...` ABOVE: `shelf.ts`'s `scan` prunes any
    // dot-prefixed directory, so no document name can ever begin with `.` — the app chrome
    // (manifest, icons) is unconstructible as a document path, not merely reserved. Matched
    // before the shelf split for the same reason WELL_KNOWN is: no document is consulted first.
    if (pathname.startsWith(APP_CHROME)) {
      if (req.method !== "GET" && req.method !== "HEAD") {
        return sendJson(res, 405, JSON.stringify({ error: `the app chrome is a GET; ${req.method} is not answered here` }));
      }
      if (staticRoot === null) {
        return sendJson(res, 404, JSON.stringify({ error: "this server carries no browser surface" }));
      }
      return void sendFile(res, resolvePath(join(staticRoot, "app")), pathname.slice(APP_CHROME.length));
    }

    // Host-wide Staff and its assets. A dot-prefixed path cannot collide with a record name.
    if (pathname.startsWith("/.staff/")) {
      if (req.method !== "GET" && req.method !== "HEAD") {
        return sendJson(res, 405, JSON.stringify({ error: "Staff is a GET or HEAD" }));
      }
      if (staticRoot === null) return sendJson(res, 404, JSON.stringify({ error: "this server carries no browser surface" }));
      return void sendFile(res, resolvePath(join(staticRoot, ".shell")), pathname.slice("/.staff".length));
    }

    // THE ARRANGEMENT (shelf-as-a-record, Task 2): its own route, not part of `/` -- the shelf
    // list is on the render path and must stay immediate, and this is a second phase the pane
    // fills in later. Matched before the shelf split for the same reason WELL_KNOWN and
    // APP_CHROME are: `.shelf` is unconstructible as a document name (`shelf.ts` prunes
    // dot-prefixed directories), so no document is consulted first.
    //
    // THE COMPUTATION IS INJECTED, NEVER IMPORTED HERE — see `ServeOptions.arrangement`'s own
    // comment for the law this follows. Absent, this answers 503, never an empty arrangement:
    // "started without a reader" and "nobody has arranged anything" are different facts, and
    // answering the second for the first would be substituting for absence.
    // PUTTING A RECORD AWAY, AND TAKING IT BACK. Injected like the arrangement reader above and
    // for the same law: appending the claim needs the shelf, the roots and a seat, none of which
    // this server may know about. The browser asks the host to archive rather than learning the
    // claim's shape itself -- one implementation, the same one `zettel archive` runs.
    if (pathname === ARCHIVE) {
      if (req.method !== "POST") {
        return sendJson(res, 405, JSON.stringify({ error: `archiving is a POST; ${req.method} is not answered here` }));
      }
      const archive = opts.archive;
      if (archive === undefined) {
        return sendJson(res, 503, JSON.stringify({ error: "this server holds no archive door; it was started without one" }));
      }
      return void readBody(req, 65536).then((body) => {
        let asked: { record?: unknown; archived?: unknown; seat?: unknown };
        try { asked = JSON.parse(body) as typeof asked; }
        catch { return sendJson(res, 400, JSON.stringify({ error: "the body is not JSON" })); }
        // THE SEAT COMES FROM THE CALLER, because the claim is testimony about who put a record
        // away — and the reader's seat is the one on their screen, not whatever this host's
        // global default happens to be. Same trust model as every other write door here: the
        // butler binds loopback, and a caller that can reach the port can already name a seat.
        if (typeof asked.record !== "string" || asked.record === "" || typeof asked.archived !== "boolean"
          || typeof asked.seat !== "string" || asked.seat === "") {
          return sendJson(res, 400, JSON.stringify({ error: 'archiving needs {"record": <name>, "archived": <boolean>, "seat": <seat>}' }));
        }
        try {
          return sendJson(res, 200, JSON.stringify({ receipt: archive(asked.record, asked.archived, asked.seat) }));
        } catch (thrown) {
          const detail = thrown instanceof Error ? thrown.message : String(thrown);
          return sendJson(res, 409, JSON.stringify({ error: detail }));
        }
      }).catch((thrown: unknown) => {
        const detail = thrown instanceof Error ? thrown.message : String(thrown);
        return sendJson(res, 400, JSON.stringify({ error: detail }));
      });
    }

    if (pathname === ARRANGEMENT) {
      if (req.method !== "GET") {
        return sendJson(res, 405, JSON.stringify({ error: `the arrangement is a GET; ${req.method} is not answered here` }));
      }
      const arrangementOf = opts.arrangement;
      if (arrangementOf === undefined) {
        return sendJson(res, 503, JSON.stringify({ error: "this server holds no arrangement reader; it was started without one" }));
      }
      const shelf = refreshed();
      // THE HELD ROOT IS A ROOT HERE TOO — same union, same reason `build()` (above) already
      // unions it with `cachedRoots`: a held record belongs to no configured root, and an
      // arrangement that iterated `cachedRoots` alone would leave it permanently unfiled with no
      // way to arrange it.
      const arrangeable = heldRoot === null ? cachedRoots : [...cachedRoots, heldRoot];
      return sendJson(res, 200, JSON.stringify(arrangementOf(arrangeable, shelf)));
    }

    // THE SHELF'S STATE (shelf-state spec §6), PHASE TWO. `GET /` is unchanged and still answers
    // immediately; this answers the derived state afterwards and the pane fills it in. A slow or
    // failed phase two must leave a working shelf with no state lines -- never a blank pane.
    //
    // TWO SOURCES, JOINED HERE AND ONLY HERE. The sweeper says what the FILES say (seconds of
    // replay, off this thread); `seatsHere` says who is CONNECTED (free, in-process, and stale the
    // instant it crosses a channel). `shelfStateFor` owns the precedence between them.
    if (pathname === SHELF_STATE) {
      if (req.method !== "GET") {
        return sendJson(res, 405, JSON.stringify({ error: `the shelf's state is a GET; ${req.method} is not answered here` }));
      }
      // THE VIEWER IS THE QUESTION. "What is owed" is meaningless without knowing to whom, and
      // guessing a seat would answer a question nobody asked -- so this refuses rather than
      // defaulting. `?as=` is the same self-claim the presence roster already takes.
      const viewer = url.searchParams.get("as");
      if (viewer === null || viewer === "") {
        return sendJson(res, 400, JSON.stringify({ error: "the shelf's state is per-reader; name one with ?as=<seat>" }));
      }
      // `refreshed()`, NOT `currentShelf()` (fix round 1, ruling 2026-09-01). This route LISTS
      // documents, exactly the case `refreshed`'s own docstring calls out: "every answer that
      // LISTS documents is worked out from disk". `GET /` and `/.shelf/arrangement` both already
      // pay this cost on the same page load, so a record created since the last root change
      // cannot appear in those two and be silently missing here -- a row `GET /` draws would
      // otherwise never get a state line.
      const shelf = refreshed();
      const docs = sweepDocs(shelf, url);
      const paths = docs.map((doc) => doc.path);
      // NOT `await`. THE ROUTER IS SYNCHRONOUS -- the try/catch in `createServer`, below, wraps a
      // call to `route(req, res)` and never awaits it, so an `async route` would return a promise
      // into a `void` context and its rejections would escape that catch entirely. The
      // `/backlinks` route below already solved this: `void ...then(onResolved, onRejected)`, with
      // the failure arm answering rather than throwing. Same shape here, for the same reason.
      // BOTH QUESTIONS AT ONCE. The conversation is per-reader and the activity is not, but they
      // are answered by the same child from the same replay -- asking in parallel means the
      // second one is a cache hit rather than a second read (state-sweeper-child.ts's `stateOf`).
      void Promise.all([stateSweeper.conversationsFor(paths, viewer), stateSweeper.activityFor(paths)]).then(
        ([swept, activityByPath]) => {
          const states: ShelfRecordState[] = docs.map((doc) => {
            const conversation = swept.get(doc.path) ?? { unknown: "this record was not in the sweep's answer" };
            // PRESENCE IS READ FROM RECORDS ALREADY SERVED, NEVER `recordFor(dir)`. That function
            // CREATES a served record -- a watcher, an event log, a seat book -- so asking it
            // about presence would spin up that machinery for every record on the shelf just to be
            // told nobody is there. `records` is keyed by `doc.path` (verified: its only caller is
            // the `recordFor(doc.path)` call in the route below), and a record nobody has opened
            // has no entry -- which correctly means no seats.
            const seatsHere = records.get(doc.path)?.seatsHere() ?? [];
            const reason = shelfStateFor({
              conversation,
              seatsHere,
              // `newestActivity` returns `string | null`; `ShelfStateInput.active` is
              // `active?: string`, optional-undefined, never null. `?? undefined` bridges the two.
              active: newestActivity(doc.path) ?? undefined,
              now: Date.now(),
            });
            // `?? null` is "the sweep could not read this record", the same absence the child
            // reports -- never an empty summary, which would read as "nothing has happened here".
            return {
              record: doc.name,
              waiting: isWaiting(reason),
              reason,
              owed: owedFor(conversation),
              activity: activityByPath.get(doc.path) ?? null,
            };
          });
          sendJson(res, 200, JSON.stringify({ states }));
        },
        // THE SWEEP COULD NOT BE RUN AT ALL. A 503 WITH A SENTENCE, never `{states: []}` --
        // "nothing is owed" and "I could not look" are different answers, and the client is built
        // to tell them apart.
        (err: Error) => sendJson(res, 503, JSON.stringify({ error: `the shelf's state could not be swept: ${err.message}` })),
      ).catch(() => {
        // THE `.then(ok, err)` TAIL IS OTHERWISE UNOWNED (fix round 1, finding 5, 2026-09-01). If
        // `sendJson` itself throws inside either arm -- the client is already gone, the socket is
        // destroyed -- that throw becomes an unhandled rejection on a promise nobody held, which
        // by Node's default TERMINATES THE BUTLER. This route fires on every shelf load, far more
        // often than `/backlinks`, so it is worth a line neither arm above can reach: there is
        // nothing further to answer once `sendJson` itself has failed, so this only stops the
        // crash.
      });
      return;
    }

    if (pathname === "/" || pathname === "") {
      // ONE URL, TWO REPRESENTATIONS, decided by what the caller asked for. `/` is the only root
      // path that cannot collide with a document name, so it has to be both the machine list and
      // the page a person is handed. `prefersHtml` requires an EXPLICIT `text/html`, so a bare
      // wildcard -- every fetch() and curl, the editor page here included -- still gets JSON.
      // A RELAY IS NOT THE READING APP, AND MUST NOT DRESS AS IT. A relay-only server — started
      // with mailbox handlers and NO roots (`cmdRelay`) — was serving Colophon's front door to
      // anyone who opened it in a browser: a masthead, a "New document" field, a Create button,
      // and an instruction to run `zettel seat --global`. Every one of those is inert there (no
      // custody door, no MCP surface, no shelf; the Create button answers 503), which is the only
      // reason this was a lie rather than a hole. But a public endpoint that makes its operator
      // ask "is that right?" — as the first hosted relay did on 2026-09-13, twice — is answering
      // the wrong question. It says what it is instead.
      //
      // Keyed on the ROOTS, not on the document count: a reading host with no records yet is
      // still a reading host and still wants its front door, empty state and all.
      if (opts.relay !== undefined && cachedRoots.length === 0) {
        const body = { relay: true, protocol: PROTOCOL_VERSION };
        if (prefersHtml(req.headers.accept)) {
          res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
          return void res.end(relayPage());
        }
        res.writeHead(200, { "content-type": "application/json" });
        return void res.end(JSON.stringify(body));
      }
      if (prefersHtml(req.headers.accept)) {
        // This fresh snapshot is sufficient to reopen the last document without a title sweep.
        const entries = refreshed().docs.map((doc) => ({
          name: doc.name,
          seat: seatFor === undefined ? null : seatFor(doc.path),
          active: newestActivity(doc.path),
        }));
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        return void res.end(frontDoorPage(entries, seatFor === undefined ? null : seatFor(null)));
      }
      // Page boot already followed a URL resolved from this shelf. Re-walking every configured
      // root again on that same boot only delays `/doc`; the Documents pane and ordinary API
      // callers omit this flag and still receive a fresh disk listing.
      const shelf = url.searchParams.get("cached") === "1" ? currentShelf() : refreshed();
      const reading = shelfReading(shelf);
      const paths = sweepDocs(shelf, url).map((doc) => doc.path);
      const signature = reading.signature + JSON.stringify(paths);
      const validators = req.headers["if-none-match"]?.split(",").map((tag) => tag.trim()) ?? [];
      if (shelfResponse?.signature === signature
        && (validators.includes("*") || validators.includes(shelfResponse.etag))) {
        res.writeHead(304, { etag: shelfResponse.etag });
        return void res.end();
      }
      const answer = (body: string, remember = true): void => {
        const etag = `"${createHash("sha256").update(body).digest("base64url")}"`;
        shelfResponse = remember ? { signature, etag } : null;
        sendJson(res, 200, body, { etag });
      };
      void stateSweeper.titlesFor(paths, shelf.docs.map((doc) => doc.path)).then(
        (titles) => answer(reading.json(titles)),
        () => answer(reading.json(), false),
      ).catch(() => {});
      return;
    }

    const hit = split(pathname);
    if (hit === null) {
      return sendJson(res, 404, JSON.stringify({
        error: `no document named ${JSON.stringify(pathname.split("/").filter(Boolean)[0] ?? "")} in this server's roots`,
      }));
    }
    if (hit.found.kind === "ambiguous") {
      // Named, never guessed: two documents answering to one name is the caller's to resolve.
      return sendJson(res, 409, JSON.stringify({ error: refusalFor(hit.found) }));
    }
    const doc = hit.found.doc;
    if (moves.holds(doc.path)) return sendJson(res, 503, JSON.stringify({ error: "This record is being renamed. Try again in a moment." }));
    const legacy = hit.rest.startsWith("/legacy/")
      || (hit.rest === "/legacy" && pathname.endsWith("/"));
    // THE READING PAGE IS A PAGE PREFIX, STRIPPED LIKE `/legacy`, AND FOR THE SAME REASON.
    // The page lives at `/<record>/zoom/` so its own relative assets resolve to its bundle, but
    // everything the EDITOR resolves relative to the page -- `assets/<sha>.png` above all -- would
    // then ask for `/<record>/zoom/assets/...` and 404. Stripping the segment before the record
    // routes means one record has one set of endpoints no matter which page is reading it; without
    // it every figure in the document renders broken, and only there.
    const zoom = !legacy && (hit.rest.startsWith("/zoom/") || hit.rest === "/zoom");
    const rest = legacy
      ? hit.rest === "/legacy" ? "/" : hit.rest.slice("/legacy".length)
      : zoom
        ? hit.rest === "/zoom" ? "/" : hit.rest.slice("/zoom".length)
        : hit.rest;

    // This is only a preview. No HTTP verb moves a directory: the desktop owns that act.
    // Refresh before resolving, since a sheet must count against the disk, not a cached name.
    if (rest === "/rename-preview" || rest === "/trash-preview") {
      if (req.method !== "GET") return sendJson(res, 405, JSON.stringify({ error: "folder preview is a GET; folder changes live in the desktop app" }));
      const shelf = refreshed();
      const target = shelf.docs.find((entry) => entry.path === doc.path);
      if (target === undefined) return sendJson(res, 409, JSON.stringify({ error: "the record moved; reopen it before continuing" }));
      const recordId = opts.recordIdOf?.(target.path);
      if (rest === "/rename-preview" && (custodyOf(target.path) !== "held" || recordId == null)) {
        return sendJson(res, 409, JSON.stringify({ error: "Rename is for signed app-held records. File-root and unsigned records keep their computed folder names; rename them outside the app while their host is stopped." }));
      }
      void linkSweeper.backlinksTo(shelf, target).then(
        (all) => sendJson(res, 200, JSON.stringify({
          name: target.name, path: target.path, recordId: recordId ?? "",
          linkingRecords: new Set(all.map((back) => back.path)).size,
        })),
        (err: Error) => sendJson(res, 503, JSON.stringify({ error: `the link sweep could not be read: ${err.message}` })),
      );
      return;
    }

    // BACKLINKS ARE A READING, SERVED WHERE THE FILESYSTEM IS. The browser resolves names
    // itself (shelf-names.ts bundles), but "what links here" needs every record on the shelf,
    // which only this process can read. Nothing is written.
    //
    // AND IT IS SWEPT SOMEWHERE ELSE. A cold sweep is seconds of CRDT replay (9.1s measured on
    // this repository's own shelf), and node is single-threaded: swept here, this route would
    // stop every SSE frame and every txn POST for every seat on this server while one reader's
    // page loaded its foot. `linkSweeper` answers from a process of its own; see
    // links-sweeper-child.ts. A FAILED SWEEP IS A 503 WITH A SENTENCE, never `{backlinks: []}` --
    // "nobody cites this" and "I could not look" are different answers, and newsprint's
    // `fetchBacklinks` is built to tell them apart.
    //
    // THE SHELF IT SWEEPS IS THE ONE THAT NAMED `doc`. `split` reached here through `lookUp`, which
    // is what re-reads the roots and re-walks, so `built.shelf` is already current -- and it is the
    // very shelf `doc` was resolved from. Calling `currentShelf()` again would buy nothing but a
    // second roots read, and could hand the sweeper a shelf that no longer contains `doc`.
    if (req.method === "GET" && rest === "/backlinks") {
      void linkSweeper.backlinksTo(built.shelf, doc).then(
        (all) => sendJson(res, 200, JSON.stringify({
          backlinks: all
            // A record citing itself is not news, and the sweeper carries `path` so this stays a
            // comparison of paths rather than of names.
            .filter((back) => back.path !== doc.path)
            .map((back) => ({ record: back.record, handle: back.handle, snippet: back.snippet })),
        })),
        (err: Error) => sendJson(res, 503, JSON.stringify({ error: `the link sweep could not be read: ${err.message}` })),
      );
      return;
    }

    // EXPORT: materialize a held record at a caller-chosen path (spec §5). Router-level like
    // /backlinks — it needs the custody boundary, which only this process knows. A file-backed
    // record refuses: it is already the caller's file.
    if (req.method === "POST" && rest === "/export") {
      const custody = opts.custody;
      if (custody === undefined || custodyOf(doc.path) !== "held") {
        return sendJson(res, 409, JSON.stringify({ error: `${doc.name} is not app-held; a file-backed record needs no export` }));
      }
      void readBody(req, 65536).then((body) => {
        let asked: { dest?: unknown };
        try { asked = JSON.parse(body) as { dest?: unknown }; }
        catch { return sendJson(res, 400, JSON.stringify({ error: "an export names its destination: {\"dest\": …}" })); }
        if (typeof asked.dest !== "string" || asked.dest === "") {
          return sendJson(res, 400, JSON.stringify({ error: "an export names its destination: {\"dest\": …}" }));
        }
        try {
          return sendJson(res, 200, JSON.stringify(custody.exportTo(doc.path, asked.dest)));
        } catch (err) {
          return sendJson(res, 400, JSON.stringify({ error: (err as Error).message }));
        }
      }).catch((err: Error) => refuseBody(req, res, err));
      return;
    }

    // ONE RECORD, TWO STATIC TREES. The default page and files come from `.shell`; `/legacy/`
    // strips that one prefix and feeds the same record/static handlers the old page always used.
    // Nothing is copied and no endpoint list can drift. Trailing slashes remain load-bearing for
    // both pages because their own references are relative; every redirect keeps the seat query.
    if (staticRoot !== null) {
      if (hit.rest === "/.shell" || hit.rest.startsWith("/.shell/")) {
        const marker = pathname.lastIndexOf("/.shell");
        const recordPath = pathname.slice(0, marker);
        const suffix = pathname.slice(marker + "/.shell".length) || "/";
        res.writeHead(308, { location: `${recordPath}${suffix}${url.search}` });
        return void res.end();
      }
      if (hit.rest === "/legacy" && !pathname.endsWith("/")) {
        res.writeHead(302, { location: `${pathname}/${url.search}` });
        return void res.end();
      }
      // Same reason as `/legacy`: the page's own references are relative, so the trailing slash
      // is what makes `./dist/bundle.js` mean the reading page's bundle rather than the record's.
      if (zoom && hit.rest === "/zoom" && !pathname.endsWith("/")) {
        res.writeHead(302, { location: `${pathname}/${url.search}` });
        return void res.end();
      }
      if (hit.rest === "/" && !pathname.endsWith("/")) {
        res.writeHead(302, { location: `${pathname}/${url.search}` });
        return void res.end();
      }
      // THE READING PAGE, CHOSEN BY `?view=zoom`. It redirects to the directory the page actually
      // lives in rather than rendering it at the record root, and that is not cosmetic: the page's
      // own `src`/`href` are relative, so serving `.shell/zoom/index.html` at `/<record>/` would
      // resolve `./dist/bundle.js` to the CLASSIC bundle and `../tokens.css` off the record
      // entirely. Redirecting makes the served base equal the on-disk directory, which is also
      // what lets pack-install's parsed-HTML asset gate check this page the same way as the
      // others. The seat query rides along, minus the `view` that has now been honoured.
      if (!legacy && url.searchParams.get("view") === "zoom" && hit.rest === "/") {
        const query = new URLSearchParams(url.search);
        query.delete("view");
        const carried = query.toString();
        res.writeHead(302, { location: `${pathname}zoom/${carried === "" ? "" : `?${carried}`}` });
        return void res.end();
      }
      if (rest === "/") {
        return void sendFile(res, staticRoot,
          legacy ? "index.html" : zoom ? ".shell/zoom/index.html" : ".shell/index.html");
      }
      // A record's own assets live under the record, not the chrome, and each record's are reached
      // only through its own name.
      if (rest.startsWith("/assets/")) {
        const name = rest.slice("/assets/".length);
        if (opts.ensureAsset && /^[a-f0-9]{64}\.(?:bin|png|jpg|gif|webp)$/.test(name)
          && !existsSync(join(doc.path, "assets", name))) {
          return void opts.ensureAsset(doc.path).then(() => existsSync(join(doc.path, "assets", name))
            ? sendFile(res, resolvePath(join(doc.path, "assets")), name, req.method === "HEAD")
            : sendJson(res, 503, JSON.stringify({ error: "Attachment is not available on this Mac yet. Try again shortly." })))
            .catch(() => sendJson(res, 503, JSON.stringify({ error: "Attachment is still syncing. Try again shortly." })));
        }
        return void sendFile(res, resolvePath(join(doc.path, "assets")), name, req.method === "HEAD");
      }
    }

    if (recordFor(doc.path).handle(req, res, rest, url)) return;
    // Not a record route. It may still be a file the page asked for -- the chrome is tried AFTER
    // the record, so a static file can never shadow an endpoint.
    if (staticRoot !== null && req.method === "GET") {
      const chrome = legacy ? staticRoot
        : resolvePath(join(staticRoot, zoom ? ".shell/zoom" : ".shell"));
      return void sendFile(res, chrome, rest.slice(1));
    }
    sendJson(res, 404, JSON.stringify({ error: `no route for ${req.method} ${hit.rest}` }));
  };

  /**
   * THE BACKSTOP, AND WHY IT GUARDS A CLASS RATHER THAN A CORPSE.
   *
   * `shelfFor` used to throw from inside this callback on an unusable root, and a throw in an http
   * listener is an uncaught exception -- one dead volume ended the process and took every other
   * document with it. Tasks 1-3 close every known path to that. This closes the CLASS: whatever
   * the next person adds under `currentShelf()`, a server that cannot work out its shelf answers
   * "unavailable" and stays up.
   *
   * IT IS SYNCHRONOUS-ONLY, AND THAT IS THE LIMIT OF THE CLASS IT CLOSES. A `try`/`catch` around a
   * call catches what that call THROWS, never what a promise it started later REJECTS -- and
   * `sendFile` is async and called fire-and-forget at three sites in `route`, so a rejection from
   * one of those would be an unhandled rejection and would still end the process. Nothing in
   * `sendFile` can presently reject (it catches its own read), so there is no live hole; the point
   * is that this backstop does not make the listener throw-proof and must not be read as though it
   * does. Any async work added to the router carries its OWN `.catch()` -- the `void handleX(req,
   * res).catch(() => sendJson(res, 500, JSON.stringify({ error: "..." })))` pattern already used throughout `server.ts`.
   *
   * `headersSent` matters: a throw halfway through a response cannot be re-headed, so the only
   * honest move is to end the socket rather than write a second status line into it.
   */
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    try {
      route(req, res);
    } catch (err) {
      if (res.headersSent) return void res.end();
      sendJson(res, 503, JSON.stringify({
        error: `this server could not work out its shelf: ${(err as Error).message}`,
      }));
    }
  });

  server.on("listening", () => idle.ready());
  server.on("close", () => {
    for (const record of records.values()) record.close();
    records.clear();
    idle.stop();
    // The sweeper exists for this server and dies with it. It also watches its own channel (see
    // links-sweeper-child.ts) for the case where this line never runs.
    linkSweeper.close();
    // Same reason, same footing: a state sweeper the server forgets to close is an orphan the
    // moment nothing polls it again. See state-sweeper-child.ts for its own disconnect handler,
    // the second layer for the case where this line never runs.
    stateSweeper.close();
  });
  // The record-making doors above this one (a birth through custody, an adoption, an archive) are
  // this process changing which records exist; they drop the walk rather than waiting out the
  // window. `zettel serve` wires its own doors to this same handle.
  (server as Server & { invalidateShelf: () => void }).invalidateShelf = invalidateShelf;
  return server;
};
