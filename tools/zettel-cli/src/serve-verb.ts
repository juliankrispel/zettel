import { syncAssets } from "./sync-assets.ts";

import { createWaiters } from "./mcp-wait.ts";
import { invitationDoor } from "./invitations.ts";
import { membersOf, viewsFrom, viewsOf } from "./epoch-keys.ts";
import { randomUUID } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { openInBrowser } from "./browser.ts";
import { defaultConfigDir, readGlobalSeat, readStoredSeat } from "./seat.ts";
import { custodyHandlers, defaultHeldRoot } from "./custody.ts";
import { defaultKeysRoot, hasKeyFor, listIntroductions } from "./keystore.ts";
import { checkGrantRules, grantAtDoor, revokeAtDoor, writeAtDoor, type OnLanded } from "./identity-door.ts";
import { ensureNotebook } from "./notebooks.ts";
import { archiveRecord } from "./archive-verb.ts";
import { acceptTxn } from "./txn-door.ts";
import { readDir } from "./doc-io.ts";
import { landedStateOf } from "./landed-state.ts";
import { arrangementOf } from "./arrangement-io.ts";
import { Client, classifyRecord, noKeyToReadSentence, recordIdOf } from "@zettel/collaboration";
import { seatsInDoc } from "@zettel/marginalia";
import { handleMcp } from "./mcp.ts";
import { zettelTools } from "./mcp-tools.ts";
import { serveRoots, type ServeOptions } from "../../butler/src/serve.ts";
import { createAgentSupervisor, type AgentWake, type SpawnFn } from "../../butler/src/agent-supervisor.ts";
import { createStaffRecordReader } from "./staff-records.ts";
import { PROTOCOL_VERSION } from "../../butler/src/protocol.ts";
import { handshake, mismatchMessage, type ServerFacts } from "./handshake.ts";
import {
  claimServer, defaultStateDir, originOfRecord, readServer, releaseServer, replaceServer,
  type DiscoveryOpts, type ServerRecord,
} from "./discovery.ts";
import { displayRoot, readRootsChecked, type RootsOpts } from "./roots.ts";
import { resolve as resolveShelfName, scan, shelfFor, shelve } from "./shelf.ts";
import { BUILD_SHA, BUNDLED, newsprintPackageDir, newsprintStaticDir } from "./paths.ts";
import { version, versionLine } from "./version.ts";
import { relayClient } from "./relay-client.ts";
import { syncOnce, type SyncReport } from "./sync-engine.ts";
import { canonicalDir, listBindings, loadBinding, saveBinding, syncRootDefault, RecordIdCollision, type SyncBinding } from "./sync-state.ts";
import { SyncHealth } from "./sync-backoff.ts";
import { abortableSleep, runSseSubscription } from "./sync-subscription.ts";
import { pendingSeatsFor, redeemProof } from "./invite.ts";
import { decideDispatch } from "./dispatch.ts";
import { detectRunners, discoverAccounts } from "./staff-hire.ts";
import { accountLabelOf } from "./staff-verb.ts";
import { readRunnersChecked, type RunnerEntry } from "./runners-config.ts";
import { branchRootFor } from "./branch-root.ts";
import { wakeContextFromFile } from "./wake-context.ts";
import { readServePortChecked, serveConfigPath } from "./serve-config.ts";
import { createRecordReadings } from "./record-readings.ts";

// ONE SERVER PER PERSON, STARTED ON PURPOSE -- by a hand at a terminal, or by
// the login item that a hand installed (`zettel serve install`). There is no
// second, private way to start one, because two ways to start a server is two
// answers to "is one already running".
//
// LOOPBACK IS THE ACCESS CONTROL, and it is the ONLY access control. `?as=<seat>`
// and `POST /seat/release` are unauthenticated SELF-CLAIMS -- anyone who can
// reach the port can hold any seat and drop anyone else's. Binding 127.0.0.1 is
// therefore not a default to be relaxed by a flag: it is the security boundary.
//
// THE PORT IS CONFIGURED, DEFAULT 9388 (serve.json; --port overrides; --port 0
// keeps the old "OS picks" behaviour for tests and deliberate second instances).
// Until 2026-08-30 this bound port 0 by conviction: "a fixed port is a costume;
// it collides and invites a second server." Half of that conviction stands --
// the DISCOVERY FILE, not the number, is still the referee, and no client ever
// assumes 9388 -- but the collision fear is answered in code (the single-
// instance check refuses/adopts with a sentence naming pid and port), and the
// front-door ruling (docs/records-and-repos.zettel, "rung zero") measured what
// ephemeral ports cost: no installable web app, and reader-local state (pane
// widths, the fold, read ledgers) fragmenting across dead origins on every
// restart. A stable origin is the ruling; the old comment was reasonable and is
// superseded, which is different from being wrong.

export interface ServeVerbOpts extends DiscoveryOpts, RootsOpts {
  /** Injected by tests; the real verb serves newsprint's chrome. */
  readonly staticDir?: string;
  /** Where the banner goes. Injected so a test can read it without capturing stdout. */
  readonly log?: (line: string) => void;
  /** Suppress the shelf tab. Detached starts always set this; explicit `serve` does not. */
  readonly noBrowser?: boolean;
  /** The port to claim. Overrides serve.json; 0 = the OS picks (tests, deliberate multi-instance).
   *  Absent: serve.json in the config home, else DEFAULT_SERVE_PORT (serve-config.ts). */
  readonly port?: number;
  /** The environment owns ZETTEL_NO_BROWSER, ZETTEL_OPENER and NO_COLOR. */
  readonly env?: NodeJS.ProcessEnv;
  /** Injected by tests so opening a shelf is observable without touching a real browser. */
  readonly openBrowser?: (url: string) => void;
  /** Override TTY detection in tests. */
  readonly color?: boolean;
  /** The custody directory. Tests inject a temp dir; the real verb holds records under
   * `$XDG_DATA_HOME/zettel/held` (see custody.ts). */
  readonly heldRoot?: string;
  /** The keystore directory (spec §5). Tests inject a temp dir -- NEVER the real
   * `$XDG_DATA_HOME/zettel/keys` -- the real verb defaults there (see keystore.ts). Kasten signs
   * births, MCP writes and `POST /txn` writes to a signed record with keys from this root: one
   * root, threaded through every door, so a seat's key is the same key everywhere it writes. */
  readonly keysRoot?: string;
  /** Host sync state (spec §4): relay bindings live here, one JSON file per recordId — never
   *  inside the record. Tests inject a temp dir — NEVER the real `$XDG_DATA_HOME/zettel/sync` —
   *  the real verb defaults there (see sync-state.ts). */
  readonly syncRoot?: string;
  /** Test hook: fires once per completed sync round for a bound record — a push the local-write
   *  doorbell triggered, or a fetch the relay's SSE triggered — naming the record's directory and
   *  the round's report. Tests await this instead of a timer or a sleep-poll: the live loop below
   *  is genuinely asynchronous (real HTTP, real SSE), and this is its one synchronous-with-the-
   *  actual-work completion signal. */
  readonly onSyncDone?: (dir: string, report: SyncReport) => void;
  /** I1 (final review): how often the independent countersign poll runs, in ms — real default
   *  3000; tests inject a short value so a countersign that has NO other trigger (an MCP-only
   *  inviter host that writes nothing and receives no SSE txn frame — a join posts no txn, so it
   *  emits no SSE event either) is provable without a bare sleep. */
  readonly countersignPollMs?: number;
  /** Task 6 (spec §6) test hook: fires on EVERY `onLanded` ring, door or sync, naming the
   *  file(s) that landed and the provenance — the observable seam a test uses to prove both
   *  producers ring (a door write, a synced fetch) without reaching into private state. The real
   *  dispatch consumer (task 7) runs on the same ring, unconditionally on both arms; this hook
   *  fires alongside it, purely for observation. */
  readonly onLandedObserved?: OnLanded;
  /** Task 6 test hook: fires exactly when the outbound-push consumer QUEUES a push round for a
   *  landing — the door arm only (never for `"sync"`), and only when the landed `dir` actually
   *  has a sync binding to push through. This is the precise, mechanism-level proof the
   *  provenance gate exists — decoupled from whatever the relay's own manifest diff would or
   *  would not have re-sent, which stays a no-op for a just-fetched file regardless of the gate. */
  readonly onPushObserved?: (dir: string) => void;
  /** Process injection for tests. Production uses node:child_process.spawn with shell:false. */
  readonly agentSpawn?: SpawnFn;
  readonly agentNow?: () => number;
  readonly agentRunId?: () => string;
  /**
   * Forward the butler's own `eventWatch` (server.ts:1004). Production leaves it on; a test that
   * COUNTS work sets it false.
   *
   * A landing is answered twice on purpose: `handlePostTxn` refreshes the event view and defers
   * dispatch, and an `fs.watch` over the same `txns/` directory notices the file and refreshes
   * again unless `offerTxn` has already recorded the name. Which of the two wins is the OS's
   * choice, so the second refresh — one extra `classifyRecord` — happens on roughly a third of
   * runs. That is invisible to every functional test and fatal to a fold-count one, which is how
   * `serve-dispatch.test.ts`'s two fold tests came to fail about a third of the time on `main`.
   * Turning the watcher off leaves the door path, which is what those tests measure, untouched.
   */
  readonly eventWatch?: boolean;
}

export const AGENT_TIMEOUT_RECEIPT = "this run reached its configured timeout and was sent SIGTERM";

/** A running server, and the one way to stop it. */
export interface ServeHandle {
  readonly origin: string;
  /** Exactly what was written to the discovery file -- the same epoch the server reports. */
  readonly record: ServerRecord;
  readonly stop: () => Promise<void>;
  /**
   * Resolves when this server has stopped, for ANY reason -- a signal, a caller's `stop()`, or
   * somebody else's `zettel serve --stop` arriving over HTTP.
   *
   * `zettel serve` is a command that does not return until the server is done, and until this
   * existed the only thing holding it open was the listener itself. That is enough to keep the
   * process alive, and NOT enough for its caller to know when it ended or to run anything after --
   * which is exactly what an HTTP stop needs, since the request that ends this process arrives
   * from another one.
   */
  readonly whenStopped: Promise<void>;
  /** True when this invocation found a live host and adopted it (spec § 5): nothing was
   *  started, `stop()` is a no-op that stops NOTHING (the live host is not ours to stop), and
   *  `whenStopped` is already resolved so the process drains and exits 0 — which is what lets
   *  the launchd heartbeat stand down instead of looping (spec § 5/§ 6). */
  readonly adopted: boolean;
}

const listen = (server: Server, port: number): Promise<void> =>
  new Promise<void>((resolve, reject) => {
    const failed = (err: Error): void => reject(err);
    server.once("error", failed);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", failed);
      resolve();
    });
  });

/**
 * Stop listening AND drop the sockets.
 *
 * `close()` alone stops new connections and then waits for every open one, which for this server
 * means waiting for SSE streams that by design never end. On the refusal path that would leave a
 * listener alive behind a thrown error; on Ctrl-C it would hang the terminal. Shutting down means
 * shutting down.
 */
const shutDown = async (server: Server): Promise<void> => {
  const closed = new Promise<void>((resolve) => server.close(() => resolve()));
  server.closeAllConnections();
  await closed;
};

/**
 * Build the browser surface this server is about to serve. SOURCE MODE ONLY.
 *
 * `index.html` asks for `./dist/bundle.js`, and in a source checkout that file does not exist
 * until esbuild has written it -- `web/dist/` is gitignored, so a fresh clone has no bundle at all.
 * The old `serve.mjs` built on startup, which is the only reason nobody noticed; it is DELETED, and
 * a page whose only script 404s is a surface that renders, takes the caret, and saves nothing. So
 * the page is built BEFORE the port is bound: a server that is listening is a server somebody can
 * open, and there is no moment at which that is true and the page is not there.
 *
 * NOT in bundle mode, and not conditionally-if-it-looks-missing: a tarball ships the built assets
 * and does not ship esbuild, so "build it if it is absent" would be an import that throws for the
 * one audience that cannot fix it. `BUNDLED` is stamped at build time (see paths.ts) and is the
 * whole question.
 *
 * absWorkingDir IS LOAD-BEARING. `buildWeb`'s entry point and outfile are RELATIVE ("web/main.ts",
 * "web/dist/bundle.js"), and esbuild resolves relative options against the working directory --
 * which for `zettel serve` is wherever the person happened to be standing. Without this the build
 * either fails naming a file nobody asked about or, worse, finds a `web/main.ts` under their cwd
 * and writes a bundle there: a build that silently lands in the wrong place is worse than no build,
 * because the page it was supposed to fix still 404s and the evidence is in another directory.
 *
 * The specifier is COMPUTED rather than a static import for the same reason the branch exists: a
 * top-level `import ... from "../../newsprint/web/build.mjs"` would pull esbuild into the bundle
 * (and into every `zettel` invocation's startup), which is precisely what bundle mode must not do.
 */
const buildSurface = async (log: (line: string) => void): Promise<void> => {
  const pkg = newsprintPackageDir();
  // SAID OUT LOUD, because it takes a second or two and silence at startup reads as a hang.
  log("building the newsprint surface…");
  const mod = (await import(pathToFileURL(join(pkg, "web", "build.mjs")).href)) as {
    buildWeb: (opts?: Record<string, unknown>) => Promise<unknown>;
  };
  // `logLevel` overrides build.mjs's "info": esbuild's timing line is noise in front of the banner
  // that matters. Warnings still print, and an error still throws -- a build that failed must not
  // be able to reach the bind below.
  await mod.buildWeb({ absWorkingDir: pkg, logLevel: "warning" });
};

/**
 * Bind a server for every document under the configured roots, and claim the name of "the server
 * on this machine".
 *
 * Returns once it is listening and the discovery file is ours. The process stays alive because the
 * listener holds the loop open; `stop()` (or SIGINT/SIGTERM) is what ends it.
 */
export const cmdServe = async (opts: ServeVerbOpts = {}): Promise<ServeHandle> => {
  const log = opts.log ?? ((line: string) => console.log(line));
  const env = opts.env ?? process.env;

  // THE RUNNERS TABLE (spec §3, Task 7): STRICT at boot, mirroring the roots read just below --
  // a typo in `runners.json` must surface at the one moment a person is watching a terminal, not
  // silently drop dispatch for every mention from then on. `runnersNow` re-reads on every landing
  // (the live-roots idiom `readRootsChecked`/`serveRoots` already use) but is TOLERANT there: a
  // config that goes bad mid-run must not crash the doorbell, only keep serving the last table
  // that parsed. `readRunnersChecked({ configDir: opts.configDir }, env)` treats an ABSENT file as
  // `{kind:"ok", entries:[]}` (runners-config.ts) -- a host with no runners configured boots fine
  // and simply never dispatches. `dispatchLanded` still reads each mention so its no-runner
  // decision is visible in the terminal rather than indistinguishable from a dead consumer.
  const bootRunners = readRunnersChecked({ configDir: opts.configDir }, env);
  if (bootRunners.kind === "unreadable") {
    throw new Error(`serve: ${bootRunners.reason} Nothing was started.`);
  }
  let lastGoodRunners: readonly RunnerEntry[] = bootRunners.entries;
  const runnersNow = (): readonly RunnerEntry[] => {
    const r = readRunnersChecked({ configDir: opts.configDir }, env);
    if (r.kind === "unreadable") {
      log(`serve: ${r.reason} (keeping last-good runner table)`);
      return lastGoodRunners;
    }
    lastGoodRunners = r.entries;
    return r.entries;
  };

  // THE STRICT READ, AND WHY IT IS HERE RATHER THAN IN THE BUTLER.
  //
  // `serveRoots` is TOLERANT by design: a running server must not die because a volume went away.
  // That tolerance must not reach startup, or a typo in `roots.json` becomes a server that quietly
  // serves less than the person asked for -- and boot is the one moment they are watching a
  // terminal and can fix it. `serveRoots` refuses an unreadable config too (there is no last good
  // at construction); this exists so the sentence names the file instead of arriving as a stack
  // from inside the relay.
  const read = readRootsChecked(opts);
  if (read.kind === "unreadable") {
    // NO `zettel: ` PREFIX -- the top-level handler in index.ts adds one.
    throw new Error(`serve: ${read.reason} Nothing was started.`);
  }
  const roots = read.roots;
  // A REFUSAL WITH NO DOOR IS A WALL. "No roots" is not an error state so much as an unfinished
  // setup, and the one command that finishes it is the only useful thing this can say.
  //
  // NO `zettel: ` PREFIX. The top-level handler in index.ts adds one, and a second produced
  // `zettel: zettel: serve: ...` the first time this fired for real -- the same defect
  // server-address.ts records at its own `refuse`.
  if (roots.length === 0) {
    throw new Error(
      "serve: no folders are configured, so there is nothing to serve. " +
      "Run 'zettel roots add <dir>' to name a folder your documents live in — " +
      "the server then serves every *.zettel under it.",
    );
  }
  // STRICT: the walk that refuses a root this server could never serve. WRAPPED, because
  // `scan` throws a message that already begins `zettel: ` for its other callers, and the
  // top-level handler in index.ts adds one of its own -- unguarded, this printed
  // `zettel: zettel: root "..." does not exist`. Same defect server-address.ts records at
  // its own `refuse`, and the reason that cross-reference is restored above.
  let documentCount = 0;
  try {
    documentCount = shelfFor(roots).docs.length;
  } catch (err) {
    const said = (err as Error).message.replace(/^zettel:\s*/u, "");
    throw new Error(`serve: ${said} Nothing was started.`);
  }

  // THE PORT, RESOLVED ONCE, STRICT AT BOOT (spec § 2): flag/injection → serve.json → 9388.
  // Same posture as the runners and roots reads above — boot is the one moment a person is
  // watching a terminal, and a port that silently fell back would move the origin every shell
  // rung depends on (spec § 1).
  const portRead = readServePortChecked({ configDir: opts.configDir }, env);
  if (portRead.kind === "unreadable") {
    throw new Error(`serve: ${portRead.reason} Nothing was started.`);
  }
  const askPort = opts.port ?? portRead.port;

  // ONE EPOCH, ONE DEFINITION. It is minted here because here is where it is WRITTEN DOWN: the
  // discovery file carries it and the server reports it at /.well-known/zettel, and a client
  // judging a park against the file's copy has to be judging the same value the server means. A
  // server that minted its own and a file that recorded a second would drift, and drift is exactly
  // what the handshake exists to catch.
  const epoch = randomUUID();
  // WHO AM I, FOR ANY TERMINAL THAT ASKS (spec § 7): the build stamp makes a stale RUNNING
  // host visible; startedAt is the same value the note carries — one start, one timestamp.
  const startedAt = new Date().toISOString();

  // THE PAGE BEFORE THE PORT. See `buildSurface`. Skipped when the caller INJECTED a static dir:
  // that directory is theirs, already whatever they made it, and building newsprint's would be
  // building something this server is not about to serve.
  if (!BUNDLED && opts.staticDir === undefined) await buildSurface(log);

  // Resolved by `stop()`, whoever calls it -- a signal, this handle's owner, or the HTTP stop
  // route reaching in from another process.
  let announceStopped: () => void = () => {};
  const whenStopped = new Promise<void>((resolve) => { announceStopped = resolve; });

  // THE HOST'S CUSTODY AND ITS FIRST CALLER (spec §4). Both injected here, where the CLI's
  // knowledge lives, for the same reason seatFor is: the relay routes, it does not mint.
  const heldRoot = opts.heldRoot ?? defaultHeldRoot(env);
  // THE KEYSTORE, AND WHERE SIGNED-BY-DEFAULT ACTUALLY LANDS (spec §5, controller Ruling 1).
  // `custodyHandlers`/`zettelTools` themselves stay opt-in on `keysRoot` -- every OTHER caller in
  // this codebase passes none, and births `tv:0` exactly as before -- but THIS is the one wiring
  // that turns signing on for the real host: `zettel serve` births, MCP writes and `POST /txn`
  // writes to a signed record all sign with keys from the SAME root from here on.
  const keysRoot = opts.keysRoot ?? defaultKeysRoot(env);
  // `humanSeat`: the SAME identity the browser writes as (`readGlobalSeat`, below) -- so a record
  // an agent births through the MCP door admits the person at birth, and the page never says
  // Degraded over a record they cannot write in.
  const custody = custodyHandlers(heldRoot, {
    keysRoot, humanSeat: () => readGlobalSeat()?.seat ?? null,
    roots: () => {
      const current = readRootsChecked(opts);
      if (current.kind === "unreadable") throw new Error(current.reason);
      return current.roots;
    },
  });
  // Realpathed AFTER custody's construction, which already `mkdirSync`s heldRoot -- mirrors
  // `serveRoots`'s own realpath of the held root (butler's serve.ts): a symlinked
  // `XDG_DATA_HOME` must resolve the same way everywhere this process reasons about a held
  // record's identity -- the grant resolver below, AND (Task 7) the dispatch consumer's own
  // record-name resolver.
  const heldRootReal = realpathSync(heldRoot);

  // THE HOST SYNC ENGINE (spec §4): runs inside `zettel serve`, per bound record. Sync state —
  // relay URL, recordId <-> local dir binding, collisions — lives under `syncRoot`, never inside
  // any record (sync-state.ts). Two triggers, one primitive (`syncOnce`, sync-engine.ts):
  //   - the DOORBELL (the same "a local write landed" moment Newsprint's own SSE rides) — a
  //     write that lands through THIS process's own `POST /txn` door pushes to the relay.
  //   - the relay's own SSE, one subscription per bound record — an event fetches (through the
  //     door, never a raw write) and reconciles both directions again on every (re)connect.
  //
  // Defined BEFORE `tools` (unlike earlier slices of this file) so `zettel_share`'s own
  // `onShared` hook — task 5 — can be wired straight to `subscribeSse` below: a record shared
  // MID-RUN gains its live receive subscription immediately, not only on the next boot.
  const syncRoot = opts.syncRoot ?? syncRootDefault;
  const recordDirs = (): readonly string[] => {
    const current = readRootsChecked(opts);
    if (current.kind === "unreadable") throw new Error(current.reason);
    return scan([...current.roots, heldRootReal]).docs;
  };
  const agentStateDir = opts.stateDir ?? defaultStateDir(env);
  // ONE READING PER RECORD, HELD (2026-09-26). Declared this early because `zettelTools` (below)
  // takes it as a constructor argument -- everything else that reads through it (`dispatchLanded`,
  // `metadataOf`, `readView`) only closes over it, so for them the declaration's position in the
  // file would not matter, but this one call site runs synchronously during setup and needs the
  // value, not a promise of one later.
  const readings = createRecordReadings({ keysRoot, stateRoot: agentStateDir, warn: log });

  // THE COUNTERSIGN LOOP (spec §6): "the inviter's host, on seeing the join-request (SSE while
  // online, catch-up poll otherwise), verifies the posted proof against its own stored secret,
  // re-checks §3a, signs a real grant txn with the inviter's own key, and pushes it." The joins
  // box carries no dedicated SSE event (only landed TXN names do, `relayEventFrame`, butler's
  // serve.ts) -- so this polls the relay's `GET .../joins` on the SAME cadence `runSync` already
  // runs on (every doorbell, every SSE reconnect, every SSE txn frame), which is honest and
  // test-drivable with no timer of its own: a no-op fast path (`pendingInvites.length === 0`)
  // makes this free for every binding that has never minted an invite. I1 (final review) ADDS an
  // independent bounded timer below (`countersignTimer`) for the one case this cadence cannot
  // reach: a host with pending invites but NO other trigger firing at all (an MCP-only inviter
  // that writes nothing locally and whose SSE connection sees no txn frame, because a join posts
  // no txn and so emits no SSE event either).
  //
  // SIGNS WITH THE RECORD'S FOUNDER KEY, always -- not "whoever originally minted the invite" (the
  // binding's own `pendingInvites` shape carries only `{seat, secret}`, no granter). This is
  // sound, not a shortcut: the founder is exempt from §3a's rank rule (identity.ts
  // FOUNDER_EXEMPT_NOTE), so a founder-held key can complete ANY grant that already passed the
  // mint-time §3a check (rank was checked against the ACTUAL granter then; the founder's own grant
  // is unconditionally rank-valid now) -- `zettel_invite` itself refuses to mint at all unless this
  // exact host already holds the founder's own key, so a mint that succeeds is a countersign this
  // loop can always complete once the invitee redeems it.
  const movingRecords = new Set<string>();
  const countersigning = new Map<string, number>();
  const runCountersign = async (binding: SyncBinding): Promise<void> => {
    if (movingRecords.has(binding.recordId) || binding.pendingInvites.length === 0) return;
    countersigning.set(binding.recordId, (countersigning.get(binding.recordId) ?? 0) + 1);
    try {
      loadBinding(syncRoot, binding.recordId, recordDirs(), binding.dir);
      const client = relayClient(binding.relay);
      const res = await client.listJoins(binding.recordId);
      if (res.status !== 200) return;
      loadBinding(syncRoot, binding.recordId, recordDirs(), binding.dir);
      const { joins } = res.body as { readonly joins: readonly { readonly body: unknown }[] };

      const { txns } = readDir(binding.dir);
      const cls = classifyRecord(txns);
      if (cls.kind !== "signed") return;

      // I3 (final review): ONLY the actual founder's host can ever complete a countersign --
      // `grantAtDoor` below signs with `cls.founder`'s own keystore key, and `keyFor` MINTS a
      // fresh keypair on first use. Without this check, the JOINER's own mirror `pendingInvites`
      // entry (spec §6 amendment, mcp-tools.ts's `zettel_join`) is indistinguishable from an
      // inviter's, so a non-founder host's OWN countersign attempt reached `keyFor(cls.founder,
      // …)` on every sync round and minted a key file under ANOTHER seat's name in its own
      // keystore -- an attribution hazard (ADR 012) and a wasted relay round-trip, forever.
      // `hasKeyFor` answers "does this host's keystore already hold that file" WITHOUT minting,
      // so a non-founder host skips out here, before `keyFor` is ever reached.
      if (!hasKeyFor(cls.founder, keysRoot)) return;

      let remaining = binding.pendingInvites;
      // The secrets this ROUND itself discards -- tracked separately from `remaining` so the
      // final save below can MERGE against whatever the freshest on-disk binding holds (see
      // comment there), rather than overwrite it with this round's own possibly-stale snapshot.
      const discardedSecrets: string[] = [];
      for (const entry of joins) {
        const body = entry.body as { readonly proof?: unknown; readonly seat?: unknown; readonly pubkey?: unknown; readonly box?: unknown };
        if (typeof body.proof !== "string" || typeof body.seat !== "string" || typeof body.pubkey !== "string") {
          continue; // a claim, not a truth (spec §6/§3) -- a malformed one is simply ignored
        }
        // TASK 11 (spec §5): a SEALED record's grant is a wrap -- `grantAtDoor` needs the
        // joiner's OWN box public key (posted alongside the proof, `invite.ts`'s `redeemPayload`)
        // to wrap the epochs to. Without one it would fall back to minting a LOCAL box for the
        // grantee under THIS (the founder's) keystore -- a wrap the remote joiner can never
        // open, since the matching private half lives only on the joiner's own machine
        // (`identity-door.ts`'s own `box?` doc comment). Refused here, by name, rather than
        // completing a countersign that admits a member who can never read a word.
        if (cls.regime === "sealed" && typeof body.box !== "string") {
          log(`countersign: ${body.seat} posted no box key -- skipping (a sealed record needs one to wrap epochs to; spec §5)`);
          continue;
        }
        // KEY-BOUND MATCH (C1, final review). Before: the relay carried the raw one-time SECRET,
        // and a match was "same sha256(secret) AND same seat" -- but that box is served to
        // anyone holding the (public) record id, so a flood past the 64-entry cap could evict the
        // honest claim and let an ATTACKER's own posted entry (same token, ANY pubkey they chose)
        // win the match instead. Now the relay never sees the secret at all, only a proof =
        // sha256(secret + "\n" + pubkey) -- recomputed here over the POSTED pubkey, against each
        // candidate entry's OWN secret. A forged entry (an attacker who does not hold the real
        // secret) can never produce a proof that matches ANY entry, for ANY pubkey; a genuine
        // entry's proof matches ONLY the pubkey it was actually computed over, so an intercepted
        // proof cannot be rebound to a different key either.
        const match = remaining.find((p) => p.seat === body.seat && redeemProof(p.secret, body.pubkey as string, typeof body.box === "string" ? body.box : undefined) === body.proof);
        if (match === undefined) continue; // no match -- ignore (claims, not truths)

        // RE-RUN §3a (spec §6): the record may have changed since mint (a revoke, another grant).
        const check = checkGrantRules(cls, cls.founder, body.seat, [body.pubkey]);
        if (!check.ok) { log(`countersign: ${check.refusal}`); continue; }

        // SIGN THE GRANT EXACTLY AS `grantAtDoor` DOES -- reused, not re-derived. `ctx.resolveDir`
        // is trivial here: this loop already knows the exact directory, no shelf-name lookup
        // needed.
        const result = grantAtDoor(
          { resolveDir: () => ({ dir: binding.dir }) }, keysRoot,
        )({
          record: binding.recordId, seat: cls.founder, grantee: body.seat, key: body.pubkey,
          box: typeof body.box === "string" ? body.box : undefined,
        });
        if (!result.ok) { log(`countersign: ${result.refusal}`); continue; }

        // SINGLE-USE: discard the stored secret so a second redemption of the same blob (a fresh
        // key, or a replay) finds nothing left to match.
        remaining = remaining.filter((p) => p !== match);
        discardedSecrets.push(match.secret);
      }
      if (discardedSecrets.length > 0) {
        // MERGED AGAINST THE FRESHEST ON-DISK BINDING (task 6, same class of fix as
        // sync-engine.ts's own `syncOnce`): a concurrent `zettel_invite` may have appended a
        // DIFFERENT seat's pendingInvite while this round's `listJoins` round-trip was in flight —
        // removing ONLY the secrets this round itself discarded (never overwriting the whole
        // array with this round's own stale snapshot) means that concurrent addition survives.
        const discarded = new Set(discardedSecrets);
        const latest = loadBinding(syncRoot, binding.recordId, recordDirs(), binding.dir) ?? binding;
        const mergedPending = latest.pendingInvites.filter((p) => !discarded.has(p.secret));
        saveBinding(syncRoot, { ...latest, pendingInvites: mergedPending });
        // PUSH THE NEWLY-LANDED GRANT(S) immediately, rather than waiting for the next doorbell/
        // SSE tick -- the same relay round-trip `runSync` performs, called directly (not through
        // `runSync`, which would re-enter this function for no reason: `mergedPending` already
        // reflects every discard this round).
        const report = await syncOnce({
          attachments: false, binding: { ...latest, pendingInvites: mergedPending }, client, keysRoot, syncRoot, recordDirs,
        });
        opts.onSyncDone?.(binding.dir, report);
      }
    } catch (err) {
      log(`countersign: ${binding.recordId} — ${(err as Error).message}`);
    } finally {
      const left = (countersigning.get(binding.recordId) ?? 1) - 1;
      if (left) countersigning.set(binding.recordId, left); else countersigning.delete(binding.recordId);
    }
  };

  // RELOADED FRESH, never trusting the caller's own copy: `subscribeSse` below captures ONE
  // `binding` object at subscribe-time and reuses it for every reconnect and every SSE tick for
  // the life of that subscription — without this reload, `runCountersign`'s own `saveBinding` (a
  // discard, once a grant lands) would never be visible to that SAME closure's NEXT call, and a
  // long-lived SSE connection would keep re-matching an already-countersigned claim on every
  // subsequent tick (harmless to chain validity — a same-key re-grant is not a conflict — but not
  // single-use, which is the property spec §6 promises). `bindingForDir`'s own callers already
  // reload fresh (doc comment below), so this is a no-op re-read there and the ONLY fix where it
  // actually matters.
  const attachmentAbort = new AbortController();
  const assetRetries = new Map<string, number>();
  const assetSyncing = new Map<string, { again: boolean; done: Promise<void> }>();
  const runAssets = (binding: SyncBinding): Promise<void> => {
    if (attachmentAbort.signal.aborted || movingRecords.has(binding.recordId)) return Promise.resolve();
    const active = assetSyncing.get(binding.recordId);
    if (active) { active.again = true; return active.done; }
    const state = { again: false, done: Promise.resolve() };
    state.done = Promise.resolve().then(async () => {
      do {
        state.again = false;
        try {
          const checkBinding = () => {
            attachmentAbort.signal.throwIfAborted();
            return loadBinding(syncRoot, binding.recordId, recordDirs(), binding.dir);
          };
          checkBinding();
          const report = await syncAssets({ dir: binding.dir, recordId: binding.recordId, keysRoot,
            client: relayClient(binding.relay, attachmentAbort.signal), checkBinding });
          if (report?.pending.length) assetRetries.set(binding.recordId, Date.now() + 15_000);
          else assetRetries.delete(binding.recordId);
          for (const refusal of report?.refused ?? []) log(`${refusal.name}: ${refusal.reason}`);
        } catch (err) {
          assetRetries.set(binding.recordId, Date.now() + 15_000);
          log(`attachments: ${binding.recordId} — ${(err as Error).message}`);
        }
      } while (state.again);
    }).finally(() => assetSyncing.delete(binding.recordId));
    assetSyncing.set(binding.recordId, state);
    return state.done;
  };
  const syncRound = async (binding: SyncBinding): Promise<void> => {
    try {
      const fresh = loadBinding(syncRoot, binding.recordId) ?? binding;
      loadBinding(syncRoot, fresh.recordId, recordDirs(), fresh.dir);
      const report = await syncOnce({ attachments: false, binding: fresh, client: relayClient(fresh.relay), keysRoot, syncRoot, recordDirs });
      opts.onSyncDone?.(fresh.dir, report);
      // PRODUCER 2 (task 6, spec §6): a file this round FETCHED (never minted at this door — see
      // sync-engine.ts's own door comment) rings the SAME `onLanded` bell a door write rings,
      // provenance `"sync"` — only when something actually landed, so an empty round (nothing new
      // either direction) stays silent, exactly like an empty push never rang the old `onWrote`.
      if (report.fetched.length > 0) onLanded(fresh.dir, report.fetched, "sync");
      await runCountersign(fresh);
      void runAssets(fresh);
    } catch (err) {
      assetRetries.set(binding.recordId, Date.now() + 15_000);
      log(`sync: ${binding.recordId} — ${(err as Error).message}`);
    }
  };
  // A slow relay must not start another full reconciliation for every typing batch.
  // Remember one trailing round so writes that arrive after a manifest snapshot still cross.
  const syncing = new Map<string, { again: boolean; done: Promise<void> }>();
  const runSync = (binding: SyncBinding): Promise<void> => {
    if (movingRecords.has(binding.recordId)) return Promise.resolve();
    const active = syncing.get(binding.recordId);
    if (active) { active.again = true; return active.done; }
    const state = { again: false, done: Promise.resolve() };
    state.done = Promise.resolve().then(async () => {
      do {
        state.again = false;
        await syncRound(binding);
      } while (state.again);
    }).finally(() => syncing.delete(binding.recordId));
    syncing.set(binding.recordId, state);
    return state.done;
  };
  // Bindings are looked up FRESH on every write, never cached at boot — a binding created after
  // this process started (a `zettel_share` mid-run, task 5) must still push on its very next
  // local write, not only after a restart.
  const bindingForDir = (dir: string): SyncBinding | null => {
    const target = canonicalDir(dir);
    return listBindings(syncRoot).find((b) => canonicalDir(b.dir) === target) ?? null;
  };
  // THE HELD RECORD NAME FOR A DIRECTORY (task 7) -- the same shelf `grantCtx.resolveDir` below
  // walks, in the other direction: given a `dir` that just landed a write, find the `Shelved` it
  // matches and take its `.name`. Not cached, exactly like `grantCtx`'s own resolver and the
  // router's own `ctx.list()` (butler's serve.ts, `refreshed()`) -- a fresh `scan`/`shelve` per
  // call, correctness over caching, since a name that went stale (a root added or removed
  // mid-run) is worse than the cost of rewalking. Falls back to the directory's own basename
  // (minus the `.zettel` suffix) on the — should-never-happen — chance a landing fires for a
  // directory the shelf cannot see at all, so dispatch still has SOME name to put in the wake
  // rather than silently dropping it.
  const recordNameFor = (dir: string): string => {
    const target = canonicalDir(dir);
    const found = shelve(scan([...roots, heldRootReal]).docs).docs.find((d) => canonicalDir(d.path) === target);
    return found?.name ?? basename(dir).replace(/\.zettel$/u, "");
  };
  const postTimeout = (wake: AgentWake): void => {
    const { baseJson, txns } = readDir(wake.dir);
    const cls = classifyRecord(txns);
    const views = viewsOf(wake.dir, keysRoot);
    if (views === null) throw new Error(noKeyToReadSentence(wake.dir));
    const eligible = cls.kind === "signed" ? views.txns.filter((txn) => cls.valid.has(txn.name)) : views.txns;
    const client = new Client(wake.seat, views.baseJson, eligible);
    if (cls.kind === "signed") client.reserveCounters(txns.filter((txn) => !cls.valid.has(txn.name)));
    const reply = client.replyMarkdown(
      wake.thread, AGENT_TIMEOUT_RECEIPT, "supervisor/timeout", Date.now(), seatsInDoc(client.doc),
    );
    writeAtDoor(wake.dir, reply, wake.seat, txns, { keysRoot }, { syncRoot, onLanded });
  };
  const supervisor = createAgentSupervisor({
    stateDir: agentStateDir,
    ...(opts.agentSpawn === undefined ? {} : { spawn: opts.agentSpawn }),
    ...(opts.agentNow === undefined ? {} : { now: opts.agentNow }),
    ...(opts.agentRunId === undefined ? {} : { id: opts.agentRunId }),
    onTimeout: async (wake) => postTimeout(wake),
    // LAZY BY CONSTRUCTION: `notebookFor` is defined further down, after `grantCtx` — this arrow
    // only runs when a staff is actually summoned, long after both exist.
    notebook: (seat) => notebookFor(seat),
    log,
  });
  const staffRecords = createStaffRecordReader();
  const waits = createWaiters();

  // THE DISPATCH CONSUMER (task 7, spec §4/§6). Wired into `onLanded` below for BOTH arms -- a
  // mention summons its runner whether it arrived through this host's own door or through a
  // synced fetch; the provenance gate a few lines down is for the OUTBOUND PUSH alone, never for
  // dispatch. `runnersNow()` re-reads `runners.json` live (defined at boot, above) so a table
  // edited after this process started takes effect on the very next landing, no restart. A spawn
  // failure never rolls back the write that summoned it: this consumer runs only after landing.
  const dispatchLanded = (dir: string, files: readonly string[]): void => {
    const runners = runnersNow();
    const binding = bindingForDir(dir);
    const record = recordNameFor(dir);
    // A join lands before its grant. Dispatch has no readable content until the host is admitted.
    // ONE FOLD FOR THE DOCUMENT, THROUGH THE HELD READING: `readings.of` reuses whatever this
    // exact `dir` was last read as, at this exact landed count (by an earlier dispatch, or by an
    // MCP `zettel_read` sharing the SAME host-wide `readings`) -- one fold, not the explicit
    // `classifyRecord` + `openRecord`'s own classify the 2026-09-26 census measured landing here on
    // top of `viewsOf`'s.
    let reading;
    let views;
    try {
      reading = readings.of(dir);
      // ONE READING, BOTH ANSWERS. `viewsFrom` takes the bytes and the classification this line
      // just produced, where `viewsOf(dir, …)` would read the directory and fold the chain a
      // second time. That also closes a torn read: two separate `readDir`s can disagree if a file
      // lands between them, and this pair cannot.
      views = viewsFrom(reading.baseJson, reading.txns, reading.cls, keysRoot);
      if (views === null) throw new Error(noKeyToReadSentence(dir));
    } catch (err) {
      log(`dispatch: ${dir}: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    const recordId = binding?.recordId ?? recordIdOf(reading.txns); // null on an unsigned record
    const cls = reading.cls;
    const doc = reading.doc;
    const report = (
      name: string,
      mentioned: readonly string[],
      dispatches: readonly string[],
      refusals: readonly { readonly seat: string; readonly reason: string }[],
      error?: string,
    ): void => log(
      `dispatch: ${name} mentioned=${JSON.stringify(mentioned)} dispatches=${JSON.stringify(dispatches)} ` +
      `refusals=${JSON.stringify(refusals)}${error === undefined ? "" : ` error=${JSON.stringify(error)}`}`,
    );
    for (const name of files) {
      const source = views.txns.find((txn) => txn.name === name);
      if (source === undefined) {
        report(name, [], [], [], "landed file not found");
        continue;
      }
      let env0: unknown;
      try { env0 = JSON.parse(source.json); }
      catch {
        report(name, [], [], [], "malformed transaction");
        continue;
      }
      const { thread, reply } = wakeContextFromFile(dir, name, doc, source.json);
      const ctx = {
        recordId, record, file: name, thread,
        signed: cls.kind !== "unsigned",
        granted: (seat: string): boolean => cls.kind === "signed" && membersOf(cls).includes(seat),
        runners,
        listening: (seat: string) => waits.listening(dir, seat),
      };
      const decision = decideDispatch(env0, ctx);
      report(
        name,
        decision.mentioned,
        decision.dispatches.map(({ wake }) => wake.seat),
        decision.refusals,
      );
      for (const dispatch of decision.dispatches) {
        // `ctx.signed` rather than a second classify: the briefing must describe the SAME record
        // this decision was made against, and re-deriving it here is how those two drift apart.
        const branch = branchRootFor(doc, dispatch.thread, reply);
        supervisor.summon(dispatch.runner, {
          ...dispatch.wake, dir, thread: dispatch.thread, signed: ctx.signed,
          ...(branch === null ? {} : { branch }),
          ...(reply === null ? {} : { reply }),
        });
      }
    }
  };
  // THE ONE BELL, TWO PRODUCERS, PROVENANCE-GATED CONSUMERS (task 6, spec §6). Before this it was
  // `onWrote(dir)` -- a single-arm doorbell that ONLY the door side ever rang (I1, final review):
  // `writeAtDoor` (the path EVERY MCP write tool takes), `grantAtDoor` (`zettel_grant`), and
  // `POST /txn`'s own success path below, all writing SYNCHRONOUSLY just before ringing it, so a
  // push queued here runs only once that write has actually landed on disk. `onLanded` widens this
  // to a second producer -- `runSync` above, ringing `"sync"` after a fetch actually lands -- so a
  // later consumer (dispatch, Task 7) can react to EITHER kind of landing. The one EXISTING
  // consumer, the outbound push below, stays door-only ON PURPOSE: a file this host just fetched
  // FROM the relay is already there: pushing it back is at best a no-op round-trip and at worst
  // the loop this gate exists to forbid, and provenance is exactly what lets a consumer tell "I
  // just wrote this" from "I just learned this landed somewhere else."
  //
  // Fire-and-forget by design, same as before: none of these doors' own responses should wait on
  // a relay round-trip, and a push failure is logged, never thrown back at the writer (its write
  // already succeeded locally, which is the truth that matters).
  const onLanded: OnLanded = (dir, files, provenance) => {
    // CONSUMER — OUTBOUND PUSH, DOOR ARM ONLY. Preserves I1's exact push shape
    // (`bindingForDir` + `queueMicrotask(runSync)`) for `"door"`; never fires it for `"sync"`.
    if (provenance === "door") {
      const binding = bindingForDir(dir);
      if (binding !== null) {
        opts.onPushObserved?.(dir);
        queueMicrotask(() => { void runSync(binding); });
      }
    }
    // CONSUMER — DISPATCH (task 7). Both arms, always -- see `dispatchLanded`'s own comment above.
    // DEFERRED VIA `queueMicrotask`, same as the push consumer just above, and for the identical
    // reason: `wrappedAcceptTxn` (below) rings `onLanded` for the DOOR arm BEFORE the file is
    // actually on disk -- butler's own `handlePostTxn` (tools/butler/src/server.ts) calls
    // `acceptTxn` (this door's decision) and only writes the bytes to `txns/` AFTER it returns.
    // `dispatchLanded` reads each landed file straight off disk (`readFileSync`), so calling it
    // synchronously here would race that write and silently see ENOENT on every door landing —
    // exactly the failure this comment exists to prevent a future edit from reintroducing. A
    // microtask queued here runs only once the CURRENT synchronous stretch fully unwinds, which
    // for `handlePostTxn` includes its own `writeFileSync` (no `await` sits between the two), so
    // by the time this runs the file is guaranteed present -- true for the sync arm and for
    // `writeAtDoor`/`grantAtDoor` (both write-then-ring already) too, so this is a no-op timing
    // change for every OTHER call site.
    queueMicrotask(() => {
      // Dispatch observes the open wait BEFORE delivery releases it.
      dispatchLanded(dir, files);
      waits.changed(dir);
    });
    // Observable via the test hook below so a test can prove both arms ring without reaching
    // into private state.
    opts.onLandedObserved?.(dir, files, provenance);
  };
  const doorAcceptTxn = acceptTxn(keysRoot);
  const wrappedAcceptTxn: NonNullable<ServeOptions["acceptTxn"]> = (docDir, name, body) => {
    const decision = doorAcceptTxn(docDir, name, body);
    if (decision.ok) onLanded(docDir, [name], "door");
    return decision;
  };

  // THE INDEPENDENT COUNTERSIGN TIMER (I1, final review). `runSync`'s own triggers -- the
  // doorbell above, and the relay's SSE (below) -- both route through `runCountersign` too, which
  // covers most of spec §6's "SSE while online, catch-up poll otherwise." But a join posts
  // nothing to the relay's TXN stream, so it emits no SSE event, and an inviter's host that
  // writes NOTHING of its own (an agent host that only ever mints invites and countersigns —
  // never appends, never grants) would otherwise never notice a redeemed invite sitting in the
  // joins box: the invite flow would deadlock exactly the way the pre-I1 code deadlocked for
  // every MCP write. This timer is the honest minimum fix -- bounded, and free for every binding
  // that has never minted an invite (`runCountersign`'s own `pendingInvites.length === 0` fast
  // path).
  const countersignPollMs = opts.countersignPollMs ?? 3000;
  const countersignTimer = setInterval(() => {
    for (const binding of listBindings(syncRoot)) {
      if (binding.pendingInvites.length > 0) void runCountersign(binding);
      if ((assetRetries.get(binding.recordId) ?? Infinity) <= Date.now()) {
        assetRetries.set(binding.recordId, Date.now() + 15_000);
        void runSync(binding);
      }
    }
  }, countersignPollMs);
  countersignTimer.unref();

  // THE ADOPTION ARM (spec § 5). A live host answering a completed handshake is not an error to
  // paper over and no longer an error at all: the person who typed `zettel serve` wants their
  // zettel in front of them, and the launchd heartbeat (spec § 6) types it every five minutes
  // wanting exactly this exit-0 stand-down. Nothing is killed, nothing second is started, and
  // the receipt keeps the old refusal's bones so the same sentence still names pid and port.
  const adopt = async (
    origin: string,
    facts: ServerFacts,
    o: { readonly heal: boolean; readonly boundListener: boolean },
  ): Promise<ServeHandle> => {
    supervisor.stop();
    clearInterval(countersignTimer);
    attachmentAbort.abort();
    for (const c of sseAborts) c.abort();
    if (o.boundListener) await shutDown(server);
    const livePort = Number(new URL(origin).port);
    let note = readServer(opts);
    // HEAL ONLY FROM A COMPLETED HANDSHAKE, and only when the note is absent or names a memory
    // that is not the one that just answered. The healed pid+epoch are the LIVE host's own, so
    // its releaseServer still matches and releases correctly — this is "correcting a note", the
    // same licence replaceServer claims for provably-stale ones. Without it, an ensureServer
    // spawn whose child adopted would poll a noteless state dir for 20s on every verb.
    if (o.heal && (note === null || note.epoch !== facts.epoch)) {
      note = {
        protocol: facts.protocol, port: livePort, pid: facts.pid, epoch: facts.epoch,
        roots: [...facts.roots],
        // The host's own claim where it made one; the healing moment otherwise (an older host
        // that predates § 7) — a claimed timestamp, like every timestamp in this system.
        startedAt: facts.startedAt ?? new Date().toISOString(),
      };
      replaceServer(note, opts);
    }
    const n = facts.documents.length;
    log(`a zettel server is already running at ${origin} (pid ${facts.pid}), serving ${n} document${n === 1 ? "" : "s"}.`);
    if (askPort !== 0 && livePort !== askPort) {
      log(`it is serving on port ${livePort}, not the configured ${askPort} — 'zettel serve --stop', then start again (or re-run 'zettel serve install') to move it.`);
    }
    const suppressed = opts.noBrowser === true || !!env["ZETTEL_NO_BROWSER"];
    log(suppressed ? "not opened (--no-browser)" : "opening it in your browser");
    if (!suppressed) (opts.openBrowser ?? ((url: string) => openInBrowser(url, env)))(`${origin}/`);
    return {
      origin,
      // ABSENCE REFUSES; IT NEVER SUBSTITUTES (house law) -- the same claimed-timestamp rule the
      // healed note above uses, not an empty string standing in for a value nobody supplied.
      record: note ?? {
        protocol: facts.protocol, port: livePort, pid: facts.pid, epoch: facts.epoch,
        roots: [...facts.roots], startedAt: facts.startedAt ?? new Date().toISOString(),
      },
      adopted: true,
      stop: async () => {},
      whenStopped: Promise.resolve(),
    };
  };

  // ONE SSE SUBSCRIPTION PER BOUND RECORD (spec §4's "an SSE subscription per bound record") —
  // opened for whatever bindings exist at boot (the loop below), AND for any binding
  // `zettel_share` (task 5) mints mid-run via the `onShared` hook passed into `zettelTools`
  // below: both call this SAME function, so a share created after boot gains its receive side
  // immediately, with no restart required, closing the scope limit an earlier slice of this file
  // named here.
  const sseAborts: AbortController[] = [];
  // ONE HEALTH LEDGER FOR THE WHOLE HOST, so `--status` reports every failing binding from one
  // place, and so each binding's backoff is its own (a dead relay must not put a healthy one on
  // a slow poll). Deliberately NOT in the startup banner: nothing has failed yet when that
  // prints. See sync-backoff.ts for the policy and why it exists.
  const syncHealth = new SyncHealth();
  const subscribeSse = (binding: SyncBinding): void => {
    const controller = new AbortController();
    sseAborts.push(controller);
    void runSseSubscription(binding, controller.signal, {
      fetch: (target, init) => fetch(target, init),
      sleep: abortableSleep,
      runSync,
      log,
      health: syncHealth,
    });
  };
  for (const binding of listBindings(syncRoot)) subscribeSse(binding);

  // `meet`: the stranger gate is ON for the served door (mcp-tools.ts `withMetSeat`); the same
  // configDir whose runners.json `runnersNow` reads names the hired seats the gate lets through.
  const tools = zettelTools(custody, { keysRoot, meet: { configDir: opts.configDir } }, { syncRoot, onShared: subscribeSse, onLanded }, waits, readings);
  // THE GRANT DOOR'S OWN RESOLVER (spec §3a, §7). `grantAtDoor`'s curried shape
  // (`grantAtDoor(ctx, keysRoot)`, tools/zettel-cli/src/identity-door.ts) takes no ctx at CALL
  // time -- unlike the MCP handler, which the router hands a live ctx on every request -- so its
  // `{ resolveDir }` has to be built HERE, before the router even exists. A small, standalone
  // mirror of what the router's own `lookUp`/`custodyOf` do internally (butler's serve.ts):
  // duplication accepted here because a grant is rare, human-paced traffic, not a hot path, and
  // re-walking both the configured roots and the held root on every call keeps this resolver
  // honest about the SAME shelf the router itself serves. Never throws: an unreadable root
  // resolves to "no such record" here rather than surfacing a roots-config problem through the
  // grant door -- `serveRoots`'s own live-roots handling is the place that problem is reported.
  const grantCtx = {
    resolveDir: (name: string): { readonly dir: string } | null => {
      try {
        const found = resolveShelfName(shelve(scan([...roots, heldRootReal]).docs), name);
        return found.kind === "one" ? { dir: found.doc.path } : null;
      } catch {
        return null;
      }
    },
  };

  /**
   * THE SEAT'S NOTEBOOK, MADE ON THE WAY TO A SUMMONS (row 113).
   *
   * Founded by THIS HOST'S OWN SEAT, never by the staff: the person who owns the Mac owns the
   * instructions, and a notebook founded under the agent's name would make the agent the
   * authority on what it has been told to do. Born `clear` — signed and readable — so no CLI verb
   * can write to it, every write is grant-checked through the MCP door, and the owner can still
   * read it with anything. Granted to exactly one staff.
   *
   * Every refusal is logged and answers `null`, and the briefing then says nothing about a
   * notebook: a summons must never fail because memory could not be arranged.
   */
  const notebookFor = (seat: string): string | null => {
    const home = ensureNotebook({
      seat,
      owner: readGlobalSeat()?.seat ?? null,
      custody,
      resolveDir: grantCtx.resolveDir,
      grant: (args) => grantAtDoor(grantCtx, keysRoot, { onLanded })(args),
    });
    if (home.kind === "refused") {
      log(`no notebook for ${seat}: ${home.reason}`);
      return null;
    }
    if (home.created) log(`notebook for ${seat}: created ${JSON.stringify(home.name)}`);
    return home.name;
  };

  // Display metadata only: write authorization continues to read and verify at its own door.
  // Reuse the staff/title cache's recursive landed count; namespaced writes invalidate it too.
  //
  // DELIBERATELY NOT `readings.of` (2026-09-26). `signedOf`/`regimeOf`/`recordIdOf`/`birthSaltOf`
  // are properties of the CHAIN alone -- `classifyRecord` never looks at a base.json's document
  // body -- and the shelf listing route calls all four for every document on the shelf, live
  // fixtures included whose `base.json` is a bare `{"blocks": []}` never meant to be opened as a
  // real document. Routing this through `readings.of` (which folds the FULL document via
  // `openRecord`/`applyFrom`) turned every such listing into an uncaught
  // "unsupported doc format version undefined" 503 -- this project's own
  // `serve-verb.test.ts` scene "record lists reuse unchanged transaction reads..." caught it,
  // outside any try/catch dispatch or an MCP tool call already has. `cls` is still kept on the
  // cached object (not discarded, as the old `Map` alone used to) so `readView`'s `granted` below
  // reads it back rather than re-classifying -- decision 4's fold-sharing without decision 4's
  // doc-opening cost.
  const metadata = new Map<string, {
    landed: number; baseJson: string; txns: ReturnType<typeof readDir>["txns"];
    cls: ReturnType<typeof classifyRecord>;
    signed: boolean; birthSalt: string | null; recordId: string | null; regime: "sealed" | "clear" | null;
  }>();
  const metadataOf = (dir: string) => {
    const landed = landedStateOf(dir);
    const hit = metadata.get(dir);
    if (hit?.landed === landed) return hit;
    // `baseJson` is kept for the same reason `cls` is: this `readDir` already produced it, and
    // `readView` needs it to build a view without asking the disk a second time. Keeping a string
    // the read already returned is free; discarding it and re-reading is 43ms on a large record.
    const { baseJson, txns } = readDir(dir);
    const cls = classifyRecord(txns);
    const reading = {
      landed, baseJson, txns, cls,
      birthSalt: cls.kind === "signed" ? cls.salt : null, signed: cls.kind !== "unsigned",
      recordId: recordIdOf(txns), regime: cls.kind === "signed" ? cls.regime : null,
    };
    metadata.set(dir, reading);
    return reading;
  };

  const server = serveRoots(() => readRootsChecked(opts), {
    // Off only where a caller asks (see `ServeVerbOpts.eventWatch`); absent means the butler's
    // own default, which is on.
    ...(opts.eventWatch === undefined ? {} : { eventWatch: opts.eventWatch }),
    // Asked fresh per request: the ledger is live, and a snapshot would report a healed outage.
    syncTrouble: () => syncHealth.troubled().map(t => ({
      recordId: t.recordId, dormant: t.dormant,
      reason: t.reason, consecutiveFailures: t.consecutiveFailures,
    })),
    // A ROOT'S PRICE, SAID OUT LOUD. The shelf walk answers from a short window now (serve.ts), but
    // a root that costs seconds a walk is still a root worth knowing about: before this the cost
    // was invisible, and a 44GB folder holding two records made the app look hung.
    onSlowShelf: ({ root, ms }) => log(
      `serve: walking ${root} takes ${ms}ms and it is walked whenever your records are listed. ` +
      `If it holds few records, point a root at the folder that does (zettel roots remove ${root}).`,
    ),
    listeningPresence: {
      ...waits,
      availability: (dir) => {
        const runners = readRunnersChecked({ configDir: opts.configDir }, env);
        if (runners.kind === "ok") lastGoodRunners = runners.entries;
        const rows = new Map<string, { seat: string; available: boolean; lastListening?: number }>(waits.availability(dir).map(row => [row.seat, row]));
        for (const runner of lastGoodRunners) rows.set(runner.seat, {
          ...rows.get(runner.seat), seat: runner.seat, available: true,
        });
        return [...rows.values()];
      },
    },
    pauseRecordMove: async (dir) => {
      if (supervisor.usesDirectory(dir)) throw new Error("An agent is working in this record. Rename it after the reply arrives.");
      const binding = bindingForDir(dir);
      if (binding && (syncing.has(binding.recordId) || assetSyncing.has(binding.recordId) || countersigning.has(binding.recordId))) {
        throw new Error("This record is syncing. Try Rename again in a moment.");
      }
      if (binding) movingRecords.add(binding.recordId);
      return () => {
        if (binding) {
          movingRecords.delete(binding.recordId);
          void runSync(binding);
        }
      };
    },
    supervisedWork: { read: supervisor.workingClaims, subscribe: supervisor.subscribeWorking },
    ensureAsset: async dir => {
      const binding = bindingForDir(dir);
      if (binding) { await runSync(binding); await runAssets(binding); }
    },
    staticDir: opts.staticDir ?? newsprintStaticDir(),
    epoch,
    // WHO AM I, FOR ANY TERMINAL THAT ASKS (spec § 7): the build stamp makes a stale RUNNING
    // host visible; startedAt is the same value the note carries — one start, one timestamp.
    build: BUILD_SHA,
    version,
    startedAt,
    heldRoot,
    custody,
    recordIdOf: (dir) => metadataOf(dir).recordId,
    birthSaltOf: (dir) => metadataOf(dir).birthSalt,
    mcp: (body, ctx) => handleMcp(tools, body, ctx),
    invitations: invitationDoor({ tools, keysRoot, syncRoot, custody, onLanded, configDir: opts.configDir ?? defaultConfigDir(env) }),
    // THE WRITE DOOR (spec §4/§5): `POST /txn` on a signed record now signs a `tv:0` post at the
    // door, verifies a `tv:1` post, and refuses an unauthorized or tampered one -- same
    // `keysRoot`, so a seat's key is one key wherever it writes. Unsigned records: untouched.
    acceptTxn: wrappedAcceptTxn,
    // THE GRANT DOOR (spec §3a, §7): the SAME `grantAtDoor` `zettel_grant`'s MCP tool calls,
    // curried over this process's own resolver above -- "two doors, one law."
    // ...and it meets seats the way the MCP door does (row 139): a never-met grantee is refused
    // at this door too, so the page's "grant and mention" row cannot mint a stranger's key.
    grantAtDoor: grantAtDoor(grantCtx, keysRoot, { onLanded, meet: { configDir: opts.configDir } }),
    // THE REVOKE DOOR (2026-09-14): the grant door's mirror, for the staff page -- which revokes
    // under the person's seat and can no longer do so through MCP (`humanSeatRefusal`).
    revokeAtDoor: revokeAtDoor(grantCtx, keysRoot, { onLanded }),
    // THE `signed` FLAG (spec §7, final-review M2): the real implementation behind
    // `ServeOptions.signedOf`'s type-only injection. SAME test `zettel_list_records` already
    // answers with (mcp-tools.ts) -- `!== "unsigned"` rather than `=== "signed"` so a
    // malformed-signed record (a tampered/deleted birth) still reports `signed: true`, not
    // `false`: it IS a signed record, just one whose chain is currently broken, and the two MCP
    // and HTTP surfaces answering differently for the same record would be its own bug.
    signedOf: (dir: string) => metadataOf(dir).signed,
    regimeOf: (dir) => metadataOf(dir).regime,
    readView: (dir) => {
      // ONE FOLD FOR THE WHOLE VIEW. `metadataOf` already read this directory and folded this
      // chain; `viewsFrom` is handed both rather than `viewsOf` deriving them again.
      const meta = metadataOf(dir);
      const view = viewsFrom(meta.baseJson, meta.txns, meta.cls, keysRoot);
      if (view === null) throw new Error(noKeyToReadSentence(dir));
      // `granted` (2026-09-14): the seats the chain authorizes, from the SAME fold `metadataOf`
      // already keeps, so the page's `@` menu can offer a granted seat before it has written --
      // the door-side union (`mentionableSeats`, row 141) reaching the browser at last. Unsigned
      // records have no grants and carry no field.
      const { cls } = metadataOf(dir);
      if (cls.kind === "unsigned") return view;
      return { ...view, granted: cls.kind === "signed" ? membersOf(cls) : [],
        ...(cls.kind === "signed" ? { founder: cls.founder } : {}) };
    },
    // THE `sync` BLOCK (spec §9, task 5): the real implementation behind `ServeOptions.syncOf`'s
    // type-only injection — the SAME shape `zettel_list_records`'s own `syncBlockFor`
    // (mcp-tools.ts) answers with, `null` for a record with no binding rather than an omitted
    // field, since the router's own fold (above) is what decides omission vs. inclusion.
    syncOf: (dir: string) => {
      const { txns, recordId } = metadataOf(dir);
      if (recordId === null) return null;
      const binding = loadBinding(syncRoot, recordId);
      if (binding === null) return null;
      try {
        loadBinding(syncRoot, recordId, recordDirs(), dir);
      } catch (err) {
        if (!(err instanceof RecordIdCollision)) throw err;
        return { relay: binding.relay, recordId, pending: [], collisions: [err.message] };
      }
      return {
        relay: binding.relay, recordId: binding.recordId,
        pending: pendingSeatsFor(txns, binding.pendingInvites), collisions: binding.collisions.map((c) => c.name),
      };
    },
    // THE ARRANGEMENT (shelf-as-a-record spec): the real implementation behind
    // `ServeOptions.arrangement`'s type-only injection — the same `arrangementOf` a future CLI
    // verb would call, so the HTTP surface and any offline reader agree on one computation.
    // Curried over this host's keystore (spec §8.1) so a SEALED shelf record reads here, where
    // the keys are; the butler's own signature stays `(roots, shelf)` and it never learns of a
    // keystore, which is what keeps its zero-dependency law intact.
    arrangement: (roots, shelf) => arrangementOf(roots, shelf, keysRoot),
    // THE SAME ACT THE VERB RUNS. `archiveRecord` resolves the name on this host's own shelf,
    // finds the root that owns it and appends the claim under a seat -- so the app and
    // `zettel archive` cannot disagree about what archiving is. The seat is this host's own,
    // read the same way every other server-side write reads it.
    archive: (record, archived, seat) => archiveRecord(record, archived, () => seat),
    staff: (shelf) => {
      const freshRunners = readRunnersChecked({ configDir: opts.configDir }, env);
      if (freshRunners.kind === "unreadable") throw new Error(freshRunners.reason);

      let ledger = "";
      try { ledger = readFileSync(join(agentStateDir, "agent-runs.jsonl"), "utf8"); }
      catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
      }
      const runs = ledger.split("\n").filter((line) => line.trim() !== "").slice(-100).map((line) => {
        let row: unknown;
        try { row = JSON.parse(line); }
        catch { throw new Error("agent-runs.jsonl contains malformed JSON"); }
        if (row === null || typeof row !== "object" || Array.isArray(row)) {
          throw new Error("agent-runs.jsonl contains a non-object row");
        }
        return row;
      });

      const accounts = discoverAccounts();
      return {
        runners: freshRunners.entries.map((entry) => ({
          ...(entry.command === undefined ? {} : { command: entry.command.name }),
          seat: entry.seat, machine: entry.machine, hasResumeArgv: entry.resumeArgv !== undefined,
          // The account it answers from, by label, only when it is not the default -- so an older
          // page that never heard of accounts sees exactly the fields it did before.
          ...(entry.env?.["CLAUDE_CONFIG_DIR"] === undefined ? {} : { account: accountLabelOf(entry, accounts) }),
        })),
        running: supervisor.running(),
        runs,
        records: staffRecords(shelf.docs),
        // SEATS THIS HOST HAS MET BUT NOT HIRED (row 139): what the zoom composer's `@` menu offers
        // as "grant and mention", each with the one line it gave `zettel_introduce`. The same
        // list `zettel staff` prints; a hired seat is a runner above, not repeated here.
        introduced: listIntroductions(keysRoot)
          .filter((i) => !freshRunners.entries.some((e) => e.seat === i.seat))
          .map((i) => ({ seat: i.seat, purpose: i.purpose })),
        // WHO COULD BE HIRED, not merely who is. A page that can only see the configured staff
        // has no way to tell "nobody works here" from "the tool is not installed", which are
        // different problems with different fixes -- so the sighting travels with the roster.
        //
        // Recomputed per request rather than cached at start, so installing Claude Code shows up
        // on the next poll instead of after a restart. The cost is one `access` per candidate
        // directory per runner -- tens of syscalls on a route that already re-reads runners.json
        // every time -- and staleness here would be a lie about the machine.
        hiring: {
          runners: detectRunners().map(({ kind, label, hireable, instead, found }) => ({
            kind, label, hireable, ...(instead === undefined ? {} : { instead }),
            installed: found.kind === "found",
          })),
          // The Claude accounts a hire may choose from, the default first (staff-hire.ts).
          accounts,
        },
      };
    },
    // THE SHELF HANDS OUT SEATED LINKS, because the editor page refuses a URL that does not name
    // the seat it is writing as -- so an unseated link from the shelf would be an error page one
    // click after the shelf did its job. The per-document seat first, since that is the one this
    // person chose for this document; the global default second. Both are read from disk here
    // rather than in the server, which has no business knowing where seats are written down.
    //
    // Deliberately NOT gated on `globalSeatIsReadable()`. That gate stops a SCRIPTED write from
    // silently borrowing a human's name when nobody is at the terminal; this is a link rendered
    // for a person who is about to click it in their own browser, on their own machine, which is
    // the interactive case the gate exists to protect rather than an end-run around it.
    seatFor: (docPath: string | null) => docPath === null
      ? readGlobalSeat()?.seat ?? null
      : readStoredSeat(docPath)?.seat ?? readGlobalSeat()?.seat ?? null,
    // STOPPING IS MORE THAN CLOSING A SOCKET, so the server hands it back here: only this process
    // knows a discovery note exists, and only `releaseServer` may remove it (pid AND epoch). The
    // route has already answered by the time this runs -- see butler's serve.ts.
    onStopRequested: () => { void stop(); },
  });
  try {
    await listen(server, askPort);
  } catch (err) {
    supervisor.stop();
    if ((err as NodeJS.ErrnoException).code !== "EADDRINUSE") throw err;
    // THE PORT ITSELF IS ASKED, not only the note: the note may be gone (a wiped state dir)
    // while the host lives. Only a completed handshake turns "something is on 9388" into
    // "MY host is on 9388" — a foreign squatter can never earn an adoption or a note.
    //
    // NO SELF-HANDSHAKE GUARD NEEDED HERE, unlike the claim-taken arm below: EADDRINUSE means
    // OUR OWN `listen()` just failed to bind, so this process holds no listener at this address --
    // whoever answers the handshake below cannot possibly be us.
    const origin = `http://127.0.0.1:${askPort}`;
    const shake = await handshake(origin);
    if (shake.ok) return adopt(origin, shake.facts, { heal: true, boundListener: false });
    // A VERSION-MISMATCHED HOST IS STILL A ZETTEL SERVER (controller ruling, amends spec §3 Path
    // B, 2026-08-30). "Not a zettel server" would be false of a peer that answered the SAME
    // well-known route with a protocol integer this build does not speak -- the three handshake
    // failures (unreachable, not-a-zettel-server, version-mismatch) stay apart here exactly as
    // they do everywhere else `handshake()` is consulted.
    if (!shake.ok && shake.reason === "version-mismatch") {
      clearInterval(countersignTimer);
      attachmentAbort.abort();
      for (const c of sseAborts) c.abort();
      throw new Error(`serve: ${mismatchMessage(shake, origin)} Nothing was started.`);
    }
    clearInterval(countersignTimer);
    attachmentAbort.abort();
    for (const c of sseAborts) c.abort();
    // NAME THE CHOOSER (spec § 3 Path B: "the port, who chose it, and the doors out") -- --port
    // when this run passed one, else whatever readServePortChecked resolved (serve.json or the
    // baked-in default), so the refusal points at the actual knob to turn.
    const chooser = opts.port !== undefined ? "--port" : portRead.source === "serve.json" ? "serve.json" : "the default";
    throw new Error(
      `serve: port ${askPort} (${chooser}) is in use by something that is not a zettel server. Nothing was started. ` +
      `Choose another port in ${serveConfigPath({ configDir: opts.configDir }, env)}, or pass --port 0 for a one-off ephemeral server.`,
    );
  }
  // The BOUND port, never the requested one. `listen(0)` means "you choose"; `address()` is the
  // only place the answer exists, and writing the 0 we asked for would publish an address nobody
  // can connect to.
  const port = (server.address() as AddressInfo).port;

  const record: ServerRecord = {
    protocol: PROTOCOL_VERSION,
    port,
    pid: process.pid,
    epoch,
    roots: [...roots],
    startedAt,
  };

  const claim = claimServer(record, opts);
  if (claim.kind === "taken") {
    // THE FILE IS A HINT, NEVER A TRUTH. Someone holds the name; whether anything is actually
    // there is a question only a handshake can answer.
    //
    // A CORRUPT file (existing === null) is handled as a failed handshake rather than as its own
    // case: there is no address to ask, which is indistinguishable from asking and getting
    // nothing. Same answer, same remedy -- take the name and write a readable note.
    const standing = claim.existing;
    const origin = standing === null ? null : originOfRecord(standing);
    const shake = origin === null ? null : await handshake(origin);
    // THE SELF-HANDSHAKE TRAP. Unlike the EADDRINUSE arm below, THIS bind already succeeded --
    // so a stale note that happens to name the SAME port we just bound sends the handshake
    // straight back to our own just-opened listener, which of course answers `ok: true` with
    // OUR OWN facts. Without the epoch check, that reads as "a live host is here" and this
    // process ADOPTS ITSELF: shuts its own listener down and exits 0, leaving no server at all --
    // and every subsequent launchd heartbeat tick repeats the self-adoption forever, breaking
    // spec §6's crash recovery. The epoch is the one thing a stale note cannot have guessed: it
    // names THIS process's memory, minted fresh a few lines above, so `shake.facts.epoch !==
    // epoch` is exactly "the answer came from somebody else" -- pids recycle, epochs don't
    // (discovery.ts's own doctrine). When the epochs match, control falls through to
    // `replaceServer` below, so this server takes the name and keeps running.
    if (shake !== null && shake.ok && shake.facts.epoch !== epoch) {
      // A live server is not an error to paper over — and no longer an error at all: adopt it.
      // The note it holds already proved itself by answering, so no healing on this arm.
      return adopt(origin as string, shake.facts, { heal: false, boundListener: true });
    }
    // A FAILED HANDSHAKE REWRITES THE FILE -- and so does a SUCCESSFUL one that turned out to be
    // ourselves (the epoch check above). It NEVER kills the pid: a process signals only what it
    // spawned, and the pid in a stale record may long since have been recycled into somebody's
    // editor. Unreachable, not-a-zettel-server, version-mismatch, and self are one answer here --
    // the note is wrong, and correcting a note is all we are entitled to do.
    replaceServer(record, opts);
  }

  let stopped = false;
  const stop = async (): Promise<void> => {
    if (stopped) return;
    stopped = true;
    waits.close();
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    supervisor.stop();
    clearInterval(countersignTimer);
    attachmentAbort.abort();
    for (const c of sseAborts) c.abort();
    // Ours only: `releaseServer` compares pid AND epoch, so a successor that already took the name
    // over keeps it. Deleting somebody else's claim would leave a live server nobody can find.
    releaseServer(record, opts);
    await shutDown(server);
    // NOTHING CALLS process.exit HERE. With the listener closed and the note released there is no
    // handle left holding the loop, so `zettel serve` ends on its own with status 0 -- and an
    // in-process caller (every test in this suite) is not killed by a verb it merely awaited.
    announceStopped();
  };
  function onSignal(): void {
    void stop().then(() => process.exit(0));
  }
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);

  const origin = originOfRecord(record);
  const shelfUrl = `${origin}/`;
  const browserSuppressed = opts.noBrowser === true || !!env["ZETTEL_NO_BROWSER"];
  const useColor = opts.color ?? (
    opts.log === undefined && process.stdout.isTTY === true && env["NO_COLOR"] === undefined
  );
  for (const line of banner(origin, roots, documentCount, browserSuppressed, useColor)) log(line);
  if (!browserSuppressed) (opts.openBrowser ?? ((url) => openInBrowser(url, env)))(shelfUrl);
  return { origin, record, stop, whenStopped, adopted: false };
};

/**
 * What a person sees when the server comes up: where it is, what is on it, how to stop it.
 *
 * The empty shelf is SAID OUT LOUD rather than shown as an absence. Configured roots with no
 * documents under them is a real state and a confusing one -- a blank banner reads as a broken
 * server, when the truth is that there is nothing to serve yet.
 */
const banner = (
  origin: string,
  roots: readonly string[],
  documentCount: number,
  browserSuppressed: boolean,
  color: boolean,
): string[] => {
  const ansi = (code: string, value: string): string => color ? `\u001b[${code}m${value}\u001b[0m` : value;
  const label = (value: string): string => ansi("2", value.padEnd(10));
  const count = `${documentCount} document${documentCount === 1 ? "" : "s"}`;
  const documents = documentCount === 0
    ? `${count} — none yet under ${roots.map(displayRoot).join(", ")}`
    : `${count} · zettel serve --status to list`;

  // The terminal receipt answers the five questions worth scanning at startup. The potentially
  // unbounded inventory moved to `serve --status`, where asking for detail is intentional.
  return [
    ansi("1", versionLine()),
    "",
    `  ${label("ready")}${ansi("32", "●")} ${ansi("4;36", `${origin}/`)}`,
    `  ${label("documents")}${documents}`,
    `  ${label("mcp")}${ansi("4;36", `${origin}/.well-known/zettel/mcp`)}`,
    `  ${label("newsprint")}${browserSuppressed ? "not opened (--no-browser)" : "opening in your browser"}`,
    `  ${label("stop")}Ctrl-C · zettel serve --stop`,
  ];
};
