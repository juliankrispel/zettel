# Stable Origin and the Login Item — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `zettel serve` claims a configured stable port (default 9388) so the origin survives restarts; `zettel serve install`/`uninstall` manage a macOS launchd login item; a second `serve` against a live host adopts it (receipt + browser + exit 0) instead of erroring.

**Architecture:** All changes live in `tools/zettel-cli` (plus one field-addition in `tools/butler/src/serve.ts` and one Playwright gate in `tools/newsprint/e2e`). Two new modules — `serve-config.ts` (the port choice) and `serve-install.ts` (the launchd unit) — and surgical edits to `serve-verb.ts` (bind + adoption), `handshake.ts`/butler (build/startedAt fields), `serve-control.ts` (stale-host nag), `index.ts` and `help.ts` (surface). The discovery file stays the referee; loopback stays the bind.

**Tech Stack:** TypeScript run through tsx, node's native test runner (`node --import tsx --test`), Playwright for the browser gate, launchd (`launchctl bootout`/`bootstrap`) behind an injectable runner.

**Spec:** `docs/superpowers/specs/2026-08-30-stable-origin-design.md` — read it first; every receipt sentence and design defense below argues from it.

## Global Constraints

- **Branch/worktree:** implement on branch `cc/stable-origin` in a dedicated worktree (`git worktree add .worktrees/stable-origin -b cc/stable-origin main` from the repo root). Never work on `main`; leave the primary checkout on `main`.
- **NEVER run any `pnpm` command in the worktree** — it tries to delete `node_modules`. A fresh worktree has no `node_modules` at all: mirror the primary's per-package `node_modules` **symlink-by-symlink** (create the same `@zettel/*` and tool symlinks the primary has inside each package's own `node_modules`, plus a repo-root `node_modules` symlink), then verify with `realpath` that packages under test resolve **inside** the worktree.
- **Test command for the CLI package** (its `package.json` name is `zettel`, NOT `@zettel/zettel-cli`; vitest collects zero files here): `cd <worktree>/tools/zettel-cli; node --import tsx --test test/<file>.test.ts` — join with `;`, never `&&` (the nvm-wrapped `cd` can exit 1 and silently skip the command).
- **Every test that starts a server MUST pin its port**: in-process `cmdServe` fixtures pass `port: 0` (or a probed port when the gate is *about* the port); subprocess fixtures write `serve.json` `{"port": 0}` into their sandboxed XDG config or pass `--port 0`. Node runs test files concurrently — an unpinned fixture binds 9388 and adopts a *sibling suite's* host (or the developer's real one). This is a correctness rule, not hygiene.
- **Version law:** the CLI version bump (0.48.0 → **0.49.0**, minor — new subcommands, new flag, a documented invocation whose outcome changes) and its CHANGELOG entry land in the same commit (Task 9). `test/version.test.ts` gates entry-matches-manifest but cannot decide minor-vs-patch for you.
- **Receipt sentences are load-bearing.** Copy user-visible strings from this plan verbatim; tests assert them. No `zettel: ` prefix inside thrown messages (index.ts's top-level handler adds one; doubling it is a recorded defect class).
- **Prove every new gate red first**, and prove it fails for the right reason (delete/disable the guarded mechanism, watch the gate fail, restore).
- **Never edit or delete any file under a `*.zettel/` directory**; untracked `.zettel` dirs in `docs/` are other sessions' traffic — leave them alone. Stage paths explicitly; never `git add -A`.
- **After the final task**, run the whole CLI suite (`node --import tsx --test test/*.test.ts`) and `tsc -b` **from the repo root config that actually includes the package** — note that `tsc -b` has shipped red packages as green when the root config skips them; run `cd <worktree>/tools/zettel-cli; npx tsc --noEmit` as well.

---

### Task 1: `serve-config.ts` — the configured port

**Files:**
- Create: `tools/zettel-cli/src/serve-config.ts`
- Test: `tools/zettel-cli/test/serve-config.test.ts`

**Interfaces:**
- Consumes: `defaultConfigDir(env)` from `src/seat.ts` (exists).
- Produces (Tasks 2, 4, 7 rely on these exact names):
  - `DEFAULT_SERVE_PORT: number` (9388)
  - `serveConfigPath(opts?: { configDir?: string | null }, env?: NodeJS.ProcessEnv): string`
  - `type ServePortRead = { kind: "ok"; port: number; source: "serve.json" | "default" } | { kind: "unreadable"; reason: string }`
  - `readServePortChecked(opts?: { configDir?: string | null }, env?: NodeJS.ProcessEnv): ServePortRead`

- [ ] **Step 1: Write the failing test**

```ts
// tools/zettel-cli/test/serve-config.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_SERVE_PORT, readServePortChecked, serveConfigPath } from "../src/serve-config.ts";

const sandbox = (): string => mkdtempSync(join(tmpdir(), "serve-config-"));
const write = (dir: string, body: string): void => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "serve.json"), body);
};

test("the default is 9388, and absence of serve.json is the default, not an error", () => {
  const configDir = sandbox();
  assert.equal(DEFAULT_SERVE_PORT, 9388);
  assert.deepEqual(readServePortChecked({ configDir }), { kind: "ok", port: 9388, source: "default" });
});

test("a configured port is read, and 0 is a legal value meaning the OS picks", () => {
  const a = sandbox();
  write(a, JSON.stringify({ port: 4711 }));
  assert.deepEqual(readServePortChecked({ configDir: a }), { kind: "ok", port: 4711, source: "serve.json" });
  const b = sandbox();
  write(b, JSON.stringify({ port: 0 }));
  assert.deepEqual(readServePortChecked({ configDir: b }), { kind: "ok", port: 0, source: "serve.json" });
});

test("malformed serve.json refuses, naming the file — never a silent default", () => {
  for (const body of ["{not json", "[]", JSON.stringify({ port: "9388" }), JSON.stringify({ port: 1.5 }), JSON.stringify({ port: -1 }), JSON.stringify({ port: 65536 }), JSON.stringify({})]) {
    const configDir = sandbox();
    write(configDir, body);
    const read = readServePortChecked({ configDir });
    assert.equal(read.kind, "unreadable", `body ${body} must refuse`);
    assert.ok((read as { reason: string }).reason.includes(serveConfigPath({ configDir })), "the refusal names the file");
  }
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd tools/zettel-cli; node --import tsx --test test/serve-config.test.ts`
Expected: FAIL — `Cannot find module '../src/serve-config.ts'`

- [ ] **Step 3: Write the implementation**

```ts
// tools/zettel-cli/src/serve-config.ts
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { defaultConfigDir } from "./seat.ts";

// THE PORT THE PERSON CHOSE — which is why this lives in the CONFIG home beside roots.json and
// runners.json, not in the state dir: a chosen port survives reboots and belongs in a backup,
// while the port a server actually LANDED on stays a process fact in the discovery file. Nothing
// but `zettel serve` reads this: clients keep finding the server through the note and the
// handshake, so the referee does not move (spec § 2).
//
// 9388 spells ZETT on a phone keypad, sits outside every OS's ephemeral range (macOS/BSD
// 49152–65535, Linux 32768–60999) so a transient outgoing socket can never be squatting on it at
// boot, carries no IANA assignment, and is not dev-server country (3000/5173/8000/8080/4200) or
// Chrome-blocked. Spec § 2 carries the full defense.
export const DEFAULT_SERVE_PORT = 9388;

export const serveConfigPath = (
  opts?: { configDir?: string | null },
  env: NodeJS.ProcessEnv = process.env,
): string => join(opts?.configDir ?? defaultConfigDir(env), "serve.json");

export type ServePortRead =
  | { readonly kind: "ok"; readonly port: number; readonly source: "serve.json" | "default" }
  | { readonly kind: "unreadable"; readonly reason: string };

// STRICT, and read ONCE at boot (the port is bound once — there is no live re-read to be
// tolerant for). Same posture as runners-config.ts: an unreadable config must surface at the one
// moment a person is watching a terminal, never become a silently different port.
export const readServePortChecked = (
  opts?: { configDir?: string | null },
  env: NodeJS.ProcessEnv = process.env,
): ServePortRead => {
  const path = serveConfigPath(opts, env);
  let raw: string;
  try { raw = readFileSync(path, "utf8"); }
  catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return { kind: "ok", port: DEFAULT_SERVE_PORT, source: "default" };
    }
    return { kind: "unreadable", reason: `serve.json could not be read: ${(err as Error).message} (${path})` };
  }
  let parsed: unknown;
  try { parsed = JSON.parse(raw); }
  catch { return { kind: "unreadable", reason: `serve.json is not valid JSON (${path})` }; }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { kind: "unreadable", reason: `serve.json must be a JSON object like {"port": 9388} (${path})` };
  }
  const port = (parsed as { port?: unknown }).port;
  if (typeof port !== "number" || !Number.isInteger(port) || port < 0 || port > 65535) {
    return { kind: "unreadable", reason: `serve.json needs an integer "port" between 0 and 65535 (0 means the OS picks) (${path})` };
  }
  return { kind: "ok", port, source: "serve.json" };
};
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd tools/zettel-cli; node --import tsx --test test/serve-config.test.ts`
Expected: PASS (3 tests)

- [ ] **Step 5: Commit**

```bash
git add tools/zettel-cli/src/serve-config.ts tools/zettel-cli/test/serve-config.test.ts
git commit -m "feat(serve): serve.json port config — default 9388, strict at boot"
```

---

### Task 2: thread the port through `cmdServe`; pin every existing fixture to port 0; gate the stable origin

**Files:**
- Modify: `tools/zettel-cli/src/serve-verb.ts` (the `listen` helper ~:120, `ServeVerbOpts` ~:51, boot sequence in `cmdServe` ~:190)
- Modify: every test fixture that calls `cmdServe` — known: `tools/zettel-cli/test/serve-verb.test.ts` (`sandbox()`), `serve-stop.test.ts`, `serve-dispatch.test.ts`, `serve-page.test.ts`, `ensure-server.test.ts`, `codex-app-server.test.ts`, `help-examples.test.ts` — confirm the full set with `grep -ln "cmdServe(" test/*.test.ts`
- Test: `tools/zettel-cli/test/serve-stable-port.test.ts` (create)

**Interfaces:**
- Consumes: `readServePortChecked`, `serveConfigPath` (Task 1).
- Produces: `ServeVerbOpts` gains `readonly port?: number` (flag/test injection; overrides serve.json; 0 = ephemeral). `listen` becomes `listen(server: Server, port: number)`. Tasks 4 and 7 rely on both.

- [ ] **Step 1: Write the failing gates (spec § 10 gates 1 and 6)**

```ts
// tools/zettel-cli/test/serve-stable-port.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cmdServe, type ServeVerbOpts } from "../src/serve-verb.ts";
import { readServer } from "../src/discovery.ts";
import { addRoot } from "../src/roots.ts";
import { serveConfigPath } from "../src/serve-config.ts";

// Same containment rules as serve-verb.test.ts: every fixture injects configDir, stateDir,
// heldRoot, keysRoot, staticDir so nothing touches the developer's real XDG homes.
interface Sandbox extends ServeVerbOpts { readonly configDir: string; readonly stateDir: string; readonly lines: string[]; }
const sandbox = (): Sandbox => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "stable-port-")));
  const lines: string[] = [];
  return {
    configDir: join(base, "config"), stateDir: join(base, "state"), staticDir: join(base, "static"),
    heldRoot: join(base, "held"), keysRoot: join(base, "keys"), noBrowser: true,
    lines, log: (line: string) => { lines.push(line); },
  };
};
const withRoot = (opts: Sandbox): void => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "stable-root-")));
  const dir = join(root, "r.zettel");
  mkdirSync(join(dir, "txns"), { recursive: true });
  writeFileSync(join(dir, "base.json"), JSON.stringify({ blocks: [] }));
  assert.equal(addRoot(root, opts).kind, "added");
};
// The gate is ABOUT the port, so it may not use 0 — probe a free one. The bind-close-reuse race
// is real and accepted: the window is microseconds and the assertion below is origin EQUALITY
// across restarts, which a lost race fails loudly, not silently.
const probePort = (): Promise<number> => new Promise((resolve, reject) => {
  const s = createServer();
  s.once("error", reject);
  s.listen(0, "127.0.0.1", () => {
    const port = (s.address() as AddressInfo).port;
    s.close(() => resolve(port));
  });
});

test("gate 1: the port is stable across restarts, and the discovery note agrees, both times", async () => {
  const opts = sandbox();
  withRoot(opts);
  const port = await probePort();
  mkdirSync(opts.configDir, { recursive: true });
  writeFileSync(serveConfigPath(opts), JSON.stringify({ port }));

  const first = await cmdServe(opts);
  const firstOrigin = first.origin;
  assert.equal(firstOrigin, `http://127.0.0.1:${port}`);
  assert.equal(readServer(opts)?.port, port, "the note says what the server GOT");
  await first.stop();

  const second = await cmdServe(opts);
  assert.equal(second.origin, firstOrigin, "same origin after a restart — the motivating claim");
  assert.equal(readServer(opts)?.port, port);
  await second.stop();
});

test("gate 1a: opts.port overrides serve.json, and 0 still means the OS picks", async () => {
  const opts = sandbox();
  withRoot(opts);
  mkdirSync(opts.configDir, { recursive: true });
  writeFileSync(serveConfigPath(opts), JSON.stringify({ port: 1 })); // would refuse to bind; the override must win
  const handle = await cmdServe({ ...opts, port: 0 });
  assert.notEqual(new URL(handle.origin).port, "1");
  await handle.stop();
});

test("gate 6: a malformed serve.json refuses at boot, naming the file, starting nothing", async () => {
  const opts = sandbox();
  withRoot(opts);
  mkdirSync(opts.configDir, { recursive: true });
  writeFileSync(serveConfigPath(opts), "{broken");
  await assert.rejects(cmdServe(opts), (err: Error) => {
    assert.match(err.message, /serve\.json/u);
    assert.ok(err.message.includes(serveConfigPath(opts)));
    assert.match(err.message, /Nothing was started\./u);
    assert.doesNotMatch(err.message, /^zettel: /u, "index.ts adds the prefix; two is a stutter");
    return true;
  });
  assert.equal(readServer(opts), null, "no note was written");
});
```

- [ ] **Step 2: Run to verify the gates fail**

Run: `cd tools/zettel-cli; node --import tsx --test test/serve-stable-port.test.ts`
Expected: FAIL — gate 1 gets an OS-picked origin, not `:${port}` (cmdServe still binds 0); gate 6 resolves instead of rejecting.

- [ ] **Step 3: Implement the port threading in `serve-verb.ts`**

Three edits:

(a) `ServeVerbOpts` gains (place after `noBrowser`):

```ts
  /** The port to claim. Overrides serve.json; 0 = the OS picks (tests, deliberate multi-instance).
   *  Absent: serve.json in the config home, else DEFAULT_SERVE_PORT (serve-config.ts). */
  readonly port?: number;
```

(b) `listen` takes the port (replace the existing helper):

```ts
const listen = (server: Server, port: number): Promise<void> =>
  new Promise<void>((resolve, reject) => {
    const failed = (err: Error): void => reject(err);
    server.once("error", failed);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", failed);
      resolve();
    });
  });
```

(c) In `cmdServe`, directly after the roots strict-read block (after the `documentCount` try/catch), resolve the port — import `readServePortChecked, serveConfigPath, DEFAULT_SERVE_PORT` from `./serve-config.ts`:

```ts
  // THE PORT, RESOLVED ONCE, STRICT AT BOOT (spec § 2): flag/injection → serve.json → 9388.
  // Same posture as the runners and roots reads above — boot is the one moment a person is
  // watching a terminal, and a port that silently fell back would move the origin every shell
  // rung depends on (spec § 1).
  const portRead = readServePortChecked({ configDir: opts.configDir }, env);
  if (portRead.kind === "unreadable") {
    throw new Error(`serve: ${portRead.reason} Nothing was started.`);
  }
  const askPort = opts.port ?? portRead.port;
```

and change the call site `await listen(server);` to `await listen(server, askPort);` (Task 4 wraps this in the EADDRINUSE handler; here a plain bind failure may still throw raw — the gate for the wrapped form comes with Task 4).

The existing comment on the `port` read below `listen` ("The BOUND port, never the requested one") stays — it is *more* true now: `listen(0)` still exists via `--port 0`, and `address()` remains the only truth.

- [ ] **Step 4: Pin every existing fixture to port 0**

Run `grep -ln "cmdServe(" test/*.test.ts` in `tools/zettel-cli`. For each file, add `port: 0` to the fixture's shared opts object (in `serve-verb.test.ts` that is the object literal returned by `sandbox()`; in files that build opts inline, add it to each literal). Add this comment once per file, at the fixture:

```ts
    // Port 0 ALWAYS in tests: node runs test files concurrently, and an unpinned fixture would
    // claim the real default (9388) — colliding with sibling suites and with any live host on
    // the developer's machine (and, worse, ADOPTING one — Task 4). See the plan's global rule.
    port: 0,
```

For `help-examples.test.ts` (a subprocess fixture — opts cannot reach it), add to the fixture setup right after the `ENV` definition:

```ts
// `zettel serve`'s example runs verbatim, and serve now claims the configured port (default
// 9388) — which on this machine may be a REAL live host, which the example would then ADOPT.
// The sandboxed config home pins the example to an ephemeral port; the example line itself
// stays byte-for-byte what the help prints.
mkdirSync(join(ROOT, "config", "zettel"), { recursive: true });
writeFileSync(join(ROOT, "config", "zettel", "serve.json"), JSON.stringify({ port: 0 }));
```

(`mkdirSync` may need adding to that file's `node:fs` import.)

- [ ] **Step 5: Run the new gates and every touched suite**

Run: `cd tools/zettel-cli; node --import tsx --test test/serve-stable-port.test.ts test/serve-verb.test.ts test/serve-stop.test.ts test/serve-dispatch.test.ts test/serve-page.test.ts test/ensure-server.test.ts test/help-examples.test.ts test/codex-app-server.test.ts`
Expected: PASS. If any other file surfaced in the grep, run it too.

- [ ] **Step 6: Prove gate 1 red for the right reason**

Temporarily change `await listen(server, askPort)` back to `await listen(server, 0)`, run `test/serve-stable-port.test.ts`, watch gate 1 fail on the origin assertion (not on setup), restore, re-run green.

- [ ] **Step 7: Commit**

```bash
git add tools/zettel-cli/src/serve-verb.ts tools/zettel-cli/src/serve-config.ts tools/zettel-cli/test/serve-stable-port.test.ts tools/zettel-cli/test/serve-verb.test.ts tools/zettel-cli/test/serve-stop.test.ts tools/zettel-cli/test/serve-dispatch.test.ts tools/zettel-cli/test/serve-page.test.ts tools/zettel-cli/test/ensure-server.test.ts tools/zettel-cli/test/help-examples.test.ts tools/zettel-cli/test/codex-app-server.test.ts
git commit -m "feat(serve): claim the configured port — stable origin across restarts, every test fixture pinned to port 0"
```

(Adjust the `git add` list to the grep's actual result.)

---

### Task 3: `/.well-known/zettel` reports `build` and `startedAt`; the handshake carries them

**Files:**
- Modify: `tools/butler/src/serve.ts` (`ServeOptions` ~:34, `helloJson` ~:513)
- Modify: `tools/zettel-cli/src/handshake.ts` (`ServerFacts` ~:23, validator ~:139)
- Modify: `tools/zettel-cli/src/serve-verb.ts` (the `serveRoots(...)` options object ~:626)
- Test: extend `tools/zettel-cli/test/serve-verb.test.ts` and `tools/zettel-cli/test/server-address.test.ts` — put the new handshake-validator cases wherever that file already exercises `handshake` (check `grep -ln "handshake(" test/*.test.ts`; if a dedicated `handshake` block exists elsewhere, extend that file instead and say so in the commit)

**Interfaces:**
- Consumes: `BUILD_SHA` from `src/paths.ts` (exists).
- Produces (Tasks 4 and 5 rely on these exact shapes):
  - butler `ServeOptions` gains `readonly build?: string; readonly startedAt?: string`
  - `ServerFacts` gains `readonly build: string | null; readonly startedAt: string | null` — `null` = "the host did not say" (an older build), never a substitute value.

- [ ] **Step 1: Write the failing tests**

In the file that exercises `handshake` against a stub server (follow its existing stub idiom — an `http.createServer` answering `/.well-known/zettel` with a JSON body):

```ts
test("handshake: build and startedAt ride along when the host says them, and are null when it does not", async () => {
  // Stub A: a current host.
  const a = await stubWellKnown({ protocol: PROTOCOL_VERSION, epoch: "e", pid: 1, roots: [], documents: [], unreachableRoots: [], rootsProblem: null, build: "abc1234", startedAt: "2026-08-30T00:00:00.000Z" });
  const shakeA = await handshake(a.origin);
  assert.ok(shakeA.ok);
  assert.equal(shakeA.facts.build, "abc1234");
  assert.equal(shakeA.facts.startedAt, "2026-08-30T00:00:00.000Z");
  await a.close();
  // Stub B: an older host that predates the fields. Absence is an ANSWER, not a refusal.
  const b = await stubWellKnown({ protocol: PROTOCOL_VERSION, epoch: "e", pid: 1, roots: [], documents: [], unreachableRoots: [], rootsProblem: null });
  const shakeB = await handshake(b.origin);
  assert.ok(shakeB.ok);
  assert.equal(shakeB.facts.build, null);
  assert.equal(shakeB.facts.startedAt, null);
  await b.close();
  // Stub C: present but mistyped refuses — strict when said, exactly like every other field.
  const c = await stubWellKnown({ protocol: PROTOCOL_VERSION, epoch: "e", pid: 1, roots: [], documents: [], unreachableRoots: [], rootsProblem: null, build: 42 });
  const shakeC = await handshake(c.origin);
  assert.ok(!shakeC.ok && shakeC.reason === "not-a-zettel-server");
  await c.close();
});
```

(`stubWellKnown` — write it in the test if the file has no equivalent: `createServer` answering that JSON at the path, listening on `127.0.0.1:0`, returning `{origin, close}`.)

In `serve-verb.test.ts`, extend an existing running-server test (or add one using `sandbox()` + `port: 0`):

```ts
test("the live host reports its build and start time at /.well-known/zettel", async (t: TestContext) => {
  const opts = sandbox();
  rootWith(opts, "r");
  const handle = await cmdServe(opts);
  t.after(() => handle.stop());
  const res = await fetch(`${handle.origin}/.well-known/zettel`);
  const body = await res.json() as { build?: unknown; startedAt?: unknown };
  assert.equal(typeof body.build, "string");
  assert.equal(body.startedAt, handle.record.startedAt, "one start, one timestamp — the note and the handshake agree");
});
```

- [ ] **Step 2: Run to verify both fail**

Expected: handshake test fails on `facts.build` (property absent / type error); serve-verb test fails on `body.build` being `undefined`.

- [ ] **Step 3: Implement**

(a) butler `ServeOptions` (beside `epoch`):

```ts
  /** The build the CLI stamped (paths.ts BUILD_SHA) — reported at /.well-known/zettel so a
   *  stale RUNNING host is visible from any terminal (stable-origin spec § 7). Optional: the
   *  butler itself has no build identity; the CLI injects its own. */
  readonly build?: string;
  /** When this server came up, ISO — same value the discovery note carries. */
  readonly startedAt?: string;
```

Destructure both where `epoch: givenEpoch` is pulled from options (~:354), and in `helloJson` add after `rootsProblem`:

```ts
      // OPTIONAL BY CONSTRUCTION: spread-when-present, so an injector that says nothing produces
      // a body without the keys — absence must read as "did not say", never as null-the-string.
      ...(build === undefined ? {} : { build }),
      ...(startedAt === undefined ? {} : { startedAt }),
```

(b) `handshake.ts` — `ServerFacts` gains:

```ts
  /** The host's build stamp, or null: the host did not say (a build that predates § 7). */
  readonly build: string | null;
  readonly startedAt: string | null;
```

In the validator, after the `rootsProblem` check:

```ts
  // OPTIONAL PAIR (stable-origin spec § 7): absent reads as "the host did not say" — an older
  // build, which is itself the signal — but PRESENT and mistyped refuses like every other field:
  // strictness is about what was said, and these were said.
  const { build, startedAt } = said;
  if (build !== undefined && typeof build !== "string") return notUs(`${origin} answered with a "build" that is not a string`);
  if (startedAt !== undefined && typeof startedAt !== "string") return notUs(`${origin} answered with a "startedAt" that is not a string`);
```

and extend the return: `facts: { ..., build: build ?? null, startedAt: startedAt ?? null }`.

(c) `serve-verb.ts` — the `ServerRecord`'s `startedAt` is currently minted at `record` construction (after listen). Hoist it: just after `const epoch = randomUUID();` add `const startedAt = new Date().toISOString();`, use `startedAt` in the `record` literal, and pass both into `serveRoots(...)`:

```ts
    // WHO AM I, FOR ANY TERMINAL THAT ASKS (spec § 7): the build stamp makes a stale RUNNING
    // host visible; startedAt is the same value the note carries — one start, one timestamp.
    build: BUILD_SHA,
    startedAt,
```

(import `BUILD_SHA` from `./paths.ts`).

- [ ] **Step 4: Run the touched suites**

Run: `cd tools/zettel-cli; node --import tsx --test test/serve-verb.test.ts test/server-address.test.ts test/ensure-server.test.ts test/serve-stop.test.ts`
Expected: PASS (the new fields are optional, so every existing stub body stays valid).

- [ ] **Step 5: Commit**

```bash
git add tools/butler/src/serve.ts tools/zettel-cli/src/handshake.ts tools/zettel-cli/src/serve-verb.ts tools/zettel-cli/test/serve-verb.test.ts tools/zettel-cli/test/server-address.test.ts
git commit -m "feat(serve): /.well-known/zettel reports build + startedAt; handshake carries them, optional"
```

---

### Task 4: the adoption arm — EADDRINUSE handling, note healing, no-op tick

**Files:**
- Modify: `tools/zettel-cli/src/serve-verb.ts` (`ServeHandle` ~:102, the listen/claim sequence ~:681–726)
- Test: extend `tools/zettel-cli/test/serve-stable-port.test.ts`; modify the existing second-start refusal test in `tools/zettel-cli/test/serve-verb.test.ts` (find it: `grep -n "already running" test/serve-verb.test.ts`)

**Interfaces:**
- Consumes: `handshake` facts incl. `build`/`startedAt` (Task 3); `replaceServer`, `readServer`, `originOfRecord` (exist); `askPort` (Task 2).
- Produces: `ServeHandle` gains `readonly adopted: boolean` (false on every fresh start; true when a live host was adopted — `stop()` is then a no-op and `whenStopped` is already resolved). Task 6's gates and Task 7's dispatch rely on this exact field.

- [ ] **Step 1: Write the failing gates (spec § 10 gates 2, 3, 4b)**

Append to `test/serve-stable-port.test.ts`:

```ts
import { readFileSync, unlinkSync } from "node:fs";
import { discoveryPath } from "../src/discovery.ts";

test("gates 2+3: a second serve on the same port adopts — receipt, browser, no second server, note untouched", async () => {
  const opts = sandbox();
  withRoot(opts);
  const port = await probePort();
  const first = await cmdServe({ ...opts, port });
  try {
    const noteBefore = readFileSync(discoveryPath(opts), "utf8");
    const opened: string[] = [];
    const second = await cmdServe({
      ...opts, port, lines: [], log: (l: string) => { opts.lines.push(l); },
      noBrowser: false, openBrowser: (url: string) => { opened.push(url); },
    });
    // Gate 2: the receipt, and nothing started.
    const said = opts.lines.join("\n");
    assert.match(said, new RegExp(`a zettel server is already running at ${first.origin.replace(/[.:/]/gu, "\\$&")} \\(pid ${process.pid}\\), serving 1 document\\.`, "u"));
    assert.equal(second.adopted, true);
    assert.equal(second.origin, first.origin);
    assert.equal(readFileSync(discoveryPath(opts), "utf8"), noteBefore, "the note is byte-identical — same pid, same epoch");
    // Gate 3: the browser opened on the LIVE host's shelf, exactly once.
    assert.deepEqual(opened, [`${first.origin}/`]);
    // The adopted handle is inert: stopping it must not stop the real host.
    await second.stop();
    const res = await fetch(`${first.origin}/.well-known/zettel`);
    assert.equal(res.status, 200, "the live host survived the adopted handle's stop()");
    await res.body?.cancel();
  } finally { await first.stop(); }
});

test("gate 2 (healing): a wiped note is restored from the completed handshake — pid and epoch are the live host's own", async () => {
  const opts = sandbox();
  withRoot(opts);
  const port = await probePort();
  const first = await cmdServe({ ...opts, port });
  try {
    unlinkSync(discoveryPath(opts));
    const second = await cmdServe({ ...opts, port, noBrowser: true });
    assert.equal(second.adopted, true);
    const healed = readServer(opts);
    assert.equal(healed?.pid, first.record.pid);
    assert.equal(healed?.epoch, first.record.epoch, "healed with the LIVE host's epoch, so ITS releaseServer still matches");
    assert.equal(healed?.port, port);
    assert.equal(healed?.startedAt, first.record.startedAt, "startedAt from the handshake, not invented");
  } finally { await first.stop(); }
});

test("gate 2 (claim-taken arm): a live host on ANOTHER port is adopted too, and the receipt names the drift", async () => {
  const opts = sandbox();
  withRoot(opts);
  const first = await cmdServe({ ...opts, port: 0 }); // ephemeral live host, note claimed
  try {
    const other = await probePort();
    const second = await cmdServe({ ...opts, port: other, noBrowser: true });
    assert.equal(second.adopted, true);
    assert.equal(second.origin, first.origin, "the live host wins; nothing was killed");
    const said = opts.lines.join("\n");
    assert.match(said, new RegExp(`it is serving on port ${new URL(first.origin).port}, not the configured ${other}`, "u"));
  } finally { await first.stop(); }
});

test("gate 4b: the healthy heartbeat tick is a genuine no-op — exit-0 path, no browser, note byte-identical, receipt only", async () => {
  const opts = sandbox();
  withRoot(opts);
  const port = await probePort();
  const first = await cmdServe({ ...opts, port });
  try {
    const noteBefore = readFileSync(discoveryPath(opts), "utf8");
    const opened: string[] = [];
    const tickLines: string[] = [];
    // The unit's exact posture: same port, --no-browser (spec § 6 ProgramArguments).
    const tick = await cmdServe({ ...opts, port, noBrowser: true, log: (l: string) => tickLines.push(l), openBrowser: (u: string) => opened.push(u) });
    assert.equal(tick.adopted, true);
    assert.deepEqual(opened, []);
    assert.equal(readFileSync(discoveryPath(opts), "utf8"), noteBefore);
    assert.ok(tickLines.length <= 2, `the receipt and the browser line, nothing more — got:\n${tickLines.join("\n")}`);
    await tick.whenStopped; // already resolved — an adopted handle holds nothing open
  } finally { await first.stop(); }
});

test("a NON-zettel squatter on the port refuses, naming port, chooser, and both doors out", async () => {
  const opts = sandbox();
  withRoot(opts);
  // A raw TCP listener that is not a zettel server.
  const squatter = createServer();
  const port = await new Promise<number>((resolve) => squatter.listen(0, "127.0.0.1", () => resolve((squatter.address() as AddressInfo).port)));
  try {
    await assert.rejects(cmdServe({ ...opts, port }), (err: Error) => {
      assert.match(err.message, new RegExp(`port ${port} is in use by something that is not a zettel server`, "u"));
      assert.match(err.message, /Nothing was started\./u);
      assert.ok(err.message.includes(serveConfigPath(opts)), "names the durable remedy");
      assert.match(err.message, /--port 0/u, "names the one-off remedy");
      return true;
    });
  } finally { await new Promise((r) => squatter.close(r)); }
});
```

Also update the **existing** second-start test in `serve-verb.test.ts` (it currently asserts a *rejection* with "already running"): keep its receipt-sentence assertion but move it onto the log lines, assert `adopted === true` and resolution instead of rejection, and keep its no-second-server assertions. Do not delete its "closes its own listener first" property — assert the first host still answers after the second's return, as gate 2 above does.

- [ ] **Step 2: Run to verify the gates fail**

Run: `cd tools/zettel-cli; node --import tsx --test test/serve-stable-port.test.ts test/serve-verb.test.ts`
Expected: FAIL — second `cmdServe` currently rejects (`a zettel server is already running…` as an *error*), EADDRINUSE surfaces raw, `adopted` does not exist.

- [ ] **Step 3: Implement in `serve-verb.ts`**

(a) `ServeHandle` gains (with the doc comment):

```ts
  /** True when this invocation found a live host and adopted it (spec § 5): nothing was
   *  started, `stop()` is a no-op that stops NOTHING (the live host is not ours to stop), and
   *  `whenStopped` is already resolved so the process drains and exits 0 — which is what lets
   *  the launchd heartbeat stand down instead of looping (spec § 5/§ 6). */
  readonly adopted: boolean;
```

Add `adopted: false` to the normal-path return.

(b) Define the adoption helper inside `cmdServe`, after `onLanded`/`wrappedAcceptTxn` are set up and before `serveRoots` is called (it closes over `countersignTimer`, `sseAborts`, `server`, `log`, `opts`, `env`) — place it after the `countersignTimer` block so the closure references are initialized:

```ts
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
    clearInterval(countersignTimer);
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
      record: note ?? { protocol: facts.protocol, port: livePort, pid: facts.pid, epoch: facts.epoch, roots: [...facts.roots], startedAt: facts.startedAt ?? "" },
      adopted: true,
      stop: async () => {},
      whenStopped: Promise.resolve(),
    };
  };
```

(import `type ServerFacts` from `./handshake.ts`.)

(c) Wrap the bind (replacing the bare `await listen(server, askPort);`):

```ts
  try {
    await listen(server, askPort);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EADDRINUSE") throw err;
    // THE PORT ITSELF IS ASKED, not only the note: the note may be gone (a wiped state dir)
    // while the host lives. Only a completed handshake turns "something is on 9388" into
    // "MY host is on 9388" — a foreign squatter can never earn an adoption or a note.
    const origin = `http://127.0.0.1:${askPort}`;
    const shake = await handshake(origin);
    if (shake.ok) return adopt(origin, shake.facts, { heal: true, boundListener: false });
    clearInterval(countersignTimer);
    for (const c of sseAborts) c.abort();
    throw new Error(
      `serve: port ${askPort} is in use by something that is not a zettel server. Nothing was started. ` +
      `Choose another port in ${serveConfigPath({ configDir: opts.configDir }, env)}, or pass --port 0 for a one-off ephemeral server.`,
    );
  }
```

(d) Replace the claim-taken refusal (the `throw new Error("serve: a zettel server is already running…")` block, including its own abort/shutDown lines) with:

```ts
    if (shake !== null && shake.ok) {
      // A live server is not an error to paper over — and no longer an error at all: adopt it.
      // The note it holds already proved itself by answering, so no healing on this arm.
      return adopt(origin as string, shake.facts, { heal: false, boundListener: true });
    }
```

- [ ] **Step 4: Run the gates**

Run: `cd tools/zettel-cli; node --import tsx --test test/serve-stable-port.test.ts test/serve-verb.test.ts test/ensure-server.test.ts test/serve-stop.test.ts test/help-examples.test.ts`
Expected: PASS. (`ensure-server.test.ts` matters here: the spawn-race behaviour it gates must survive adoption — a losing child now adopts and exits 0 instead of refusing, and the parent still finds the winner's note.)

- [ ] **Step 5: Prove the healing gate red for the right reason**

Comment out the `replaceServer(note, opts)` line, run `test/serve-stable-port.test.ts`, watch **only** the healing gate fail (on `healed?.pid`), restore, re-run green.

- [ ] **Step 6: Commit**

```bash
git add tools/zettel-cli/src/serve-verb.ts tools/zettel-cli/test/serve-stable-port.test.ts tools/zettel-cli/test/serve-verb.test.ts
git commit -m "feat(serve): adoption arm — a live host is adopted with receipt+browser+exit 0; EADDRINUSE handshakes the port and heals the note"
```

---

### Task 5: `--status` reports the host's build and nags when it is stale

**Files:**
- Modify: `tools/zettel-cli/src/serve-control.ts` (`cmdServeStatus` ~:194)
- Test: extend `tools/zettel-cli/test/serve-stop.test.ts` (that file holds the serve-control gates; confirm with `grep -n "cmdServeStatus" test/*.test.ts` and use whichever file already stubs a status server)

**Interfaces:**
- Consumes: `facts.build`/`facts.startedAt` (Task 3), `BUILD_SHA` from `./paths.ts`.
- Produces: two new `--status` lines; no shape change to `StatusOutcome`.

- [ ] **Step 1: Write the failing test**

Follow the file's existing stub-server idiom (a `ServerRecord` written via `replaceServer` + an `http.createServer` answering `/.well-known/zettel`). Two cases:

```ts
test("--status names the host's build, and nags when this CLI's stamp differs", async () => {
  // Stub host reporting build "aaaaaaa" while this CLI (source mode) cannot compare — no nag,
  // but the build line still prints.
  const { origin, opts, lines, close } = await stubStatusServer({ build: "aaaaaaa", startedAt: "2026-08-30T00:00:00.000Z" });
  try {
    await cmdServeStatus(opts);
    const said = lines.join("\n");
    assert.match(said, /build\s+aaaaaaa/u);
    assert.match(said, /started\s+2026-08-30T00:00:00\.000Z/u);
    // Source-mode CLI (BUILD_SHA === "source") must NOT claim staleness it cannot judge.
    assert.doesNotMatch(said, /Restart it to serve the newer build/u);
  } finally { await close(); }
});

test("--status against a host that predates build reporting says so, and does not invent a stamp", async () => {
  const { opts, lines, close } = await stubStatusServer({});
  try {
    await cmdServeStatus(opts);
    assert.match(lines.join("\n"), /build\s+\(the host did not say — its build predates 0\.49\.0\)/u);
  } finally { await close(); }
});
```

The *nag itself* cannot fire under a source-mode CLI (`BUILD_SHA === "source"`), so gate the comparison function directly — export it:

```ts
test("staleBuildNag compares bare shas, dirty-insensitive, and stays silent on source/unknown", () => {
  assert.equal(staleBuildNag("aaa1111", "aaa1111"), null);
  assert.equal(staleBuildNag("aaa1111-dirty", "aaa1111"), null);
  assert.match(staleBuildNag("aaa1111", "bbb2222") ?? "", /the running host is build aaa1111; this install is bbb2222\. Restart it to serve the newer build: 'zettel serve install' \(installed hosts — reinstall is the restart\) or 'zettel serve --stop' and your next command starts a fresh one\./u);
  assert.equal(staleBuildNag(null, "bbb2222"), null);
  assert.equal(staleBuildNag("aaa1111", "source"), null);
  assert.equal(staleBuildNag("aaa1111", "unknown"), null);
});
```

- [ ] **Step 2: Run to verify it fails** — `staleBuildNag` is not exported; the build line does not print.

- [ ] **Step 3: Implement in `serve-control.ts`**

```ts
import { BUILD_SHA } from "./paths.ts";

/**
 * One line when the running host's build is not this install's, or null (spec § 7).
 *
 * Compared only when BOTH sides name real shas: a source-mode side has no build to be stale, and
 * "unknown" cannot be compared to anything — version.ts draws the same line for the CLI's own
 * nag. `-dirty` is stripped: the sha still names the commit, and dirtiness is version.ts's beat.
 */
export const staleBuildNag = (hostBuild: string | null, cliBuild: string = BUILD_SHA): string | null => {
  if (hostBuild === null) return null;
  const bare = (s: string): string => s.replace(/-dirty$/u, "");
  for (const s of [hostBuild, cliBuild]) if (s === "source" || s === "unknown") return null;
  if (bare(hostBuild) === bare(cliBuild)) return null;
  return `the running host is build ${hostBuild}; this install is ${cliBuild}. ` +
    `Restart it to serve the newer build: 'zettel serve install' (installed hosts — reinstall is the restart) ` +
    `or 'zettel serve --stop' and your next command starts a fresh one.`;
};
```

In `cmdServeStatus`, after the `zettel is serving …` line:

```ts
  log(`  build     ${facts.build ?? "(the host did not say — its build predates 0.49.0)"}`);
  if (facts.startedAt !== null) log(`  started   ${facts.startedAt}`);
  const nag = staleBuildNag(facts.build);
  if (nag !== null) log(nag);
```

- [ ] **Step 4: Run** — `cd tools/zettel-cli; node --import tsx --test test/serve-stop.test.ts` — PASS.

- [ ] **Step 5: Commit**

```bash
git add tools/zettel-cli/src/serve-control.ts tools/zettel-cli/test/serve-stop.test.ts
git commit -m "feat(serve): --status reports the host's build/startedAt and nags on a stale running host"
```

---

### Task 6: `serve-install.ts` — the launchd login item

**Files:**
- Create: `tools/zettel-cli/src/serve-install.ts`
- Test: `tools/zettel-cli/test/serve-install.test.ts`

**Interfaces:**
- Consumes: `spawnArgsFor`, `cliEntry` from `./paths.ts`; `defaultStateDir` from `./discovery.ts`.
- Produces (Task 7 wires these):
  - `LAUNCHD_LABEL = "com.zettel.serve"`
  - `type LaunchctlRun = (args: readonly string[]) => { readonly status: number; readonly detail: string }`
  - `interface InstallOpts { launchAgentsDir?: string; launchctl?: LaunchctlRun; log?: (line: string) => void; env?: NodeJS.ProcessEnv; uid?: number; platform?: NodeJS.Platform }`
  - `plistPathFor(opts?: InstallOpts): string`
  - `cmdServeInstall(opts?: InstallOpts): void`
  - `cmdServeUninstall(opts?: InstallOpts): void`

- [ ] **Step 1: Write the failing test (spec § 10 gate 4 + heartbeat content)**

```ts
// tools/zettel-cli/test/serve-install.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cmdServeInstall, cmdServeUninstall, LAUNCHD_LABEL, plistPathFor, type InstallOpts } from "../src/serve-install.ts";
import { cliEntry, spawnArgsFor } from "../src/paths.ts";

interface Fixture extends InstallOpts { readonly calls: string[][]; readonly lines: string[]; }
const fixture = (env: NodeJS.ProcessEnv = {}): Fixture => {
  const calls: string[][] = [];
  const lines: string[] = [];
  return {
    launchAgentsDir: mkdtempSync(join(tmpdir(), "serve-install-")),
    launchctl: (args) => { calls.push([...args]); return { status: 0, detail: "" }; },
    log: (l) => { lines.push(l); },
    env, uid: 501, platform: "darwin",
    calls, lines,
  };
};

test("gate 4: install writes the unit — every plist key asserted — and bootstraps it", () => {
  const f = fixture({ XDG_CONFIG_HOME: "/tmp/xdg-config" });
  cmdServeInstall(f);
  const plist = readFileSync(plistPathFor(f), "utf8");
  assert.match(plist, new RegExp(`<string>${LAUNCHD_LABEL}</string>`, "u"));
  // The exact spawn story ensureServer uses — one story about how this package starts itself.
  for (const arg of [process.execPath, ...spawnArgsFor(cliEntry()), "serve", "--no-browser"]) {
    assert.ok(plist.includes(`<string>${arg}</string>`), `ProgramArguments carries ${arg}`);
  }
  assert.match(plist, /<key>RunAtLoad<\/key>\s*<true\/>/u);
  // Crash-only KeepAlive: --stop keeps meaning stop; adoption's exit 0 stands the unit down.
  assert.match(plist, /<key>KeepAlive<\/key>\s*<dict>\s*<key>SuccessfulExit<\/key>\s*<false\/>\s*<\/dict>/u);
  // The heartbeat that closes adoption's supervision hole (spec § 5/§ 6 pin).
  assert.match(plist, /<key>StartInterval<\/key>\s*<integer>300<\/integer>/u);
  assert.match(plist, /<key>StandardOutPath<\/key>\s*<string>[^<]*serve\.log<\/string>/u);
  assert.match(plist, /<key>StandardErrorPath<\/key>\s*<string>[^<]*serve\.log<\/string>/u);
  // XDG stamping: present iff set at install time.
  assert.match(plist, /<key>XDG_CONFIG_HOME<\/key>\s*<string>\/tmp\/xdg-config<\/string>/u);
  assert.doesNotMatch(plist, /XDG_STATE_HOME/u, "unset vars are not stamped");
  assert.deepEqual(f.calls, [
    ["bootout", `gui/501/${LAUNCHD_LABEL}`],
    ["bootstrap", "gui/501", plistPathFor(f)],
  ]);
});

test("gate 4: install twice converges — same plist bytes, bootout-then-bootstrap each time", () => {
  const f = fixture();
  cmdServeInstall(f);
  const first = readFileSync(plistPathFor(f), "utf8");
  cmdServeInstall(f);
  assert.equal(readFileSync(plistPathFor(f), "utf8"), first);
  assert.equal(f.calls.length, 4, "reinstall is the restart: it bounces the unit again");
});

test("gate 4: a bootout failure on install is tolerated (nothing loaded yet); a bootstrap failure throws, naming launchctl's own words", () => {
  const f = fixture();
  let n = 0;
  const failing: Fixture = { ...f, launchctl: (args) => { f.calls.push([...args]); n++; return n === 1 ? { status: 3, detail: "Boot-out failed: 3: No such process" } : { status: 5, detail: "Bootstrap failed: 5: Input/output error" }; } };
  assert.throws(() => cmdServeInstall(failing), /Bootstrap failed: 5/u);
});

test("gate 4: uninstall boots out and removes; uninstall twice reports and exits clean", () => {
  const f = fixture();
  cmdServeInstall(f);
  f.calls.length = 0;
  cmdServeUninstall(f);
  assert.equal(existsSync(plistPathFor(f)), false);
  assert.deepEqual(f.calls, [["bootout", `gui/501/${LAUNCHD_LABEL}`]]);
  assert.match(f.lines.join("\n"), /stops the host it was running/u);
  f.calls.length = 0; f.lines.length = 0;
  cmdServeUninstall(f); // absence is an answer, not an error
  assert.deepEqual(f.calls, [], "nothing installed: launchctl is not consulted");
  assert.match(f.lines.join("\n"), /no login item is installed/u);
});

test("install refuses off-darwin with the systemd sentence", () => {
  const f: Fixture = { ...fixture(), platform: "linux" };
  assert.throws(() => cmdServeInstall(f), /the login item is launchd, macOS only for now\. The Linux story is a systemd --user unit behind this same command — a named follow-up, not a missing thought\./u);
});
```

- [ ] **Step 2: Run to verify it fails** — module does not exist.

- [ ] **Step 3: Write the implementation**

```ts
// tools/zettel-cli/src/serve-install.ts
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { defaultStateDir } from "./discovery.ts";
import { cliEntry, spawnArgsFor } from "./paths.ts";

// THE LOGIN ITEM — A DELIBERATE OPERATOR ACT, NEVER A SIDE EFFECT (spec § 6). Exactly two
// things touch the plist: these two subcommands, run by a person. ensureServer never installs,
// no verb installs as a bonus, and the host never installs itself.
//
// KeepAlive is CRASH-ONLY ({SuccessfulExit:false}): --stop keeps meaning stop, and an adoption
// tick's exit 0 stands the unit down. StartInterval is the heartbeat that closes the hole crash-
// only KeepAlive leaves: launchd only watches processes IT is running, and an adoption's clean
// exit ends that job — so the death of a host launchd never owned (one ensureServer spawned
// before login) would otherwise go uncaught until the next login. Every five minutes the unit
// re-runs: a live host means adopt-and-exit-0 in milliseconds with no observable side effect
// (gate 4b); a dead one means a fresh host within the interval.

export const LAUNCHD_LABEL = "com.zettel.serve";
const START_INTERVAL_S = 300;

export type LaunchctlRun = (args: readonly string[]) => { readonly status: number; readonly detail: string };

export interface InstallOpts {
  /** Injected in tests; the real dir is ~/Library/LaunchAgents. */
  readonly launchAgentsDir?: string;
  /** Injected in tests; the real runner shells `launchctl`. */
  readonly launchctl?: LaunchctlRun;
  readonly log?: (line: string) => void;
  readonly env?: NodeJS.ProcessEnv;
  readonly uid?: number;
  readonly platform?: NodeJS.Platform;
}

const realLaunchctl: LaunchctlRun = (args) => {
  const r = spawnSync("launchctl", [...args], { encoding: "utf8" });
  return { status: r.status ?? 1, detail: `${r.stdout ?? ""}${r.stderr ?? ""}`.trim() };
};

export const plistPathFor = (opts: InstallOpts = {}): string =>
  join(opts.launchAgentsDir ?? join(homedir(), "Library", "LaunchAgents"), `${LAUNCHD_LABEL}.plist`);

const xml = (s: string): string => s.replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;");

const plistFor = (env: NodeJS.ProcessEnv, logPath: string): string => {
  // The exact argv ensureServer spawns — one story about how this package starts itself
  // (paths.ts's own rule). Absolute by construction, which is all launchd's bare environment
  // gets to rely on; a moved node or entry is repaired by re-running install (spec § 7).
  const argv = [process.execPath, ...spawnArgsFor(cliEntry()), "serve", "--no-browser"];
  // Stamped ONLY when set in the installing shell: the login item serves the same config the
  // installing operator was looking at, rather than silently switching to launchd's defaults.
  const xdg = (["XDG_CONFIG_HOME", "XDG_STATE_HOME", "XDG_DATA_HOME"] as const)
    .flatMap((k) => { const v = env[k]; return typeof v === "string" && v.trim() !== "" ? [[k, v] as const] : []; });
  const envBlock = xdg.length === 0 ? "" : [
    "  <key>EnvironmentVariables</key>",
    "  <dict>",
    ...xdg.map(([k, v]) => `    <key>${k}</key>\n    <string>${xml(v)}</string>`),
    "  </dict>",
  ].join("\n") + "\n";
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LAUNCHD_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${argv.map((a) => `    <string>${xml(a)}</string>`).join("\n")}
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>StartInterval</key>
  <integer>${START_INTERVAL_S}</integer>
  <key>StandardOutPath</key>
  <string>${xml(logPath)}</string>
  <key>StandardErrorPath</key>
  <string>${xml(logPath)}</string>
${envBlock}</dict>
</plist>
`;
};

const requireDarwin = (opts: InstallOpts): void => {
  if ((opts.platform ?? process.platform) !== "darwin") {
    throw new Error(
      "serve install: the login item is launchd, macOS only for now. The Linux story is a " +
      "systemd --user unit behind this same command — a named follow-up, not a missing thought. " +
      "Nothing was installed.",
    );
  }
};

export const cmdServeInstall = (opts: InstallOpts = {}): void => {
  requireDarwin(opts);
  const log = opts.log ?? ((line: string) => console.log(line));
  const env = opts.env ?? process.env;
  const uid = opts.uid ?? process.getuid?.() ?? 501;
  const launchctl = opts.launchctl ?? realLaunchctl;
  const file = plistPathFor(opts);
  const logPath = join(defaultStateDir(env), "serve.log");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, plistFor(env, logPath));
  // Bootout-first, tolerated: "not loaded" is the ordinary first install. This is also what
  // makes REINSTALL THE RESTART (spec § 7): re-running install bounces the unit and re-resolves
  // every absolute path in the plist.
  launchctl(["bootout", `gui/${uid}/${LAUNCHD_LABEL}`]);
  const boot = launchctl(["bootstrap", `gui/${uid}`, file]);
  if (boot.status !== 0) {
    throw new Error(`serve install: launchctl bootstrap failed — ${boot.detail || `status ${boot.status}`}. The plist is written at ${file}; nothing is loaded.`);
  }
  log(`installed the login item ${LAUNCHD_LABEL} — ${file}`);
  log(`zettel serve now starts at login, restarts on crash, and re-checks itself every ${START_INTERVAL_S}s.`);
  log(`its output lands in ${logPath}. Re-run this command after upgrading zettel — reinstall is the restart.`);
  log("remove it with 'zettel serve uninstall'.");
};

export const cmdServeUninstall = (opts: InstallOpts = {}): void => {
  requireDarwin(opts);
  const log = opts.log ?? ((line: string) => console.log(line));
  const uid = opts.uid ?? process.getuid?.() ?? 501;
  const file = plistPathFor(opts);
  if (!existsSync(file)) {
    log(`no login item is installed: there is no ${file}, so there is nothing to remove.`);
    log("install one with 'zettel serve install'.");
    return;
  }
  // Bootout also stops the host the unit was running — said out loud, because "uninstall" that
  // silently kills a server reads as a crash from the browser's side.
  (opts.launchctl ?? realLaunchctl)(["bootout", `gui/${uid}/${LAUNCHD_LABEL}`]);
  unlinkSync(file);
  log(`removed the login item ${LAUNCHD_LABEL} and stops the host it was running.`);
  log("zettel serve no longer starts at login. A terminal 'zettel serve' (or any verb) still starts one on demand.");
};
```

- [ ] **Step 4: Run** — `cd tools/zettel-cli; node --import tsx --test test/serve-install.test.ts` — PASS (6 tests).

- [ ] **Step 5: Gate 4a, verb-level (spec § 10):** append to `test/serve-stable-port.test.ts`:

```ts
test("gate 4a: a heartbeat tick where the host DIED starts a fresh one — dead note and all", async () => {
  const opts = sandbox();
  withRoot(opts);
  const port = await probePort();
  const first = await cmdServe({ ...opts, port });
  await first.stop(); // the port is free and the note is released — "the adopted host died"
  // A tick with the unit's exact posture (same argv semantics: configured port, no browser)
  // must produce a live server again, not an adoption of a ghost.
  const tick = await cmdServe({ ...opts, port, noBrowser: true });
  assert.equal(tick.adopted, false, "nothing to adopt: this tick IS the recovery");
  assert.equal(tick.origin, `http://127.0.0.1:${port}`);
  // Stale-note variant: the host died WITHOUT releasing (a real crash leaves the note).
  const staleNote = { ...tick.record, pid: 99999999, epoch: "gone" };
  await tick.stop();
  replaceServer(staleNote, opts);
  const tick2 = await cmdServe({ ...opts, port, noBrowser: true });
  assert.equal(tick2.adopted, false, "a note pointing at nothing alive is taken over, not adopted");
  assert.equal(readServer(opts)?.epoch, tick2.record.epoch);
  await tick2.stop();
});
```

(add `replaceServer` to the discovery import.) The real five-minute wall-clock pass is the runsheet's step 8 (spec § 11) — Julian's, not CI's.

Run: `cd tools/zettel-cli; node --import tsx --test test/serve-stable-port.test.ts` — PASS.

- [ ] **Step 6: Commit**

```bash
git add tools/zettel-cli/src/serve-install.ts tools/zettel-cli/test/serve-install.test.ts tools/zettel-cli/test/serve-stable-port.test.ts
git commit -m "feat(serve): install/uninstall — launchd login item, crash-only KeepAlive + 300s heartbeat, reinstall-is-restart"
```

---

### Task 7: CLI wiring — `--port`, `install`/`uninstall`, help, and the comment rewrites

**Files:**
- Modify: `tools/zettel-cli/src/index.ts` (serve dispatch ~:1823–1841; option reads near `RUNNER_PORT_ARG` ~:1483)
- Modify: `tools/zettel-cli/src/help.ts` (the `serve` entry ~:485)
- Modify: `tools/zettel-cli/src/serve-verb.ts` (the head comment, lines 36–49)
- Modify: `tools/zettel-cli/src/discovery.ts` (head comment lines 7–9: "It binds `127.0.0.1:0` …")
- Test: `tools/zettel-cli/test/help.test.ts` / `help-not-content.test.ts` adjust if usage-shape assertions exist (run them; fix what reds)

**Interfaces:**
- Consumes: `cmdServeInstall`, `cmdServeUninstall` (Task 6); `ServeVerbOpts.port` (Task 2). `"port"` is already a declared value option in `args.ts` `CLI_OPTIONS` — no parser change.

- [ ] **Step 1: index.ts dispatch** — replace the serve branch:

```ts
  // `zettel serve` takes at most ONE positional — `install` or `uninstall`, the two deliberate
  // operator acts that manage the login item (serve-install.ts). The port comes from --port,
  // serve.json, or the default (serve-config.ts); the documents come from the configured roots.
  // Run bare, it returns once it is listening and the listener holds the process open — or, when
  // a live host already holds the port, it adopts: receipt, browser, exit 0 (spec § 5).
  else if (verb === "serve") {
    if (rest.length > 0) usage();
    if (dir !== undefined) {
      if (dir !== "install" && dir !== "uninstall") usage();
      if (flags.has("stop") || flags.has("status") || SERVE_PORT_ARG !== null) usage();
      if (dir === "install") cmdServeInstall();
      else cmdServeUninstall();
    }
    // `--stop` and `--status` are mutually exclusive: each is a different question about the one
    // running server, and a caller who typed both has not said which answer they want.
    else if (flags.has("stop") && flags.has("status")) usage();
    else if (flags.has("stop")) await cmdServeStop();
    else if (flags.has("status")) await cmdServeStatus();
    else {
      if (SERVE_PORT_ARG !== null && !/^\d+$/.test(SERVE_PORT_ARG)) {
        throw new Error(`zettel serve: --port must be a non-negative integer, not ${JSON.stringify(SERVE_PORT_ARG)}. Nothing was started.`);
      }
      await cmdServe({
        noBrowser: flags.has("no-browser"),
        ...(RUNNER_CONFIG_DIR_ARG === null ? {} : { configDir: RUNNER_CONFIG_DIR_ARG }),
        ...(SERVE_PORT_ARG === null ? {} : { port: Number(SERVE_PORT_ARG) }),
      });
    }
  }
```

with, beside `RUNNER_PORT_ARG` (same shared `"port"` option, per that site's existing comment):

```ts
const SERVE_PORT_ARG = PARSED.options["port"] ?? null;
```

and the imports: `import { cmdServeInstall, cmdServeUninstall } from "./serve-install.ts";`

- [ ] **Step 2: help.ts** — update the serve entry. Usage line:

```ts
    usage: "zettel serve [install|uninstall] [--port <port>] [--no-browser] [--stop] [--status]",
```

Replace the prose paragraph beginning "It binds a port the operating system chooses" through "Ctrl-C stops it and takes the note with it." with:

```ts
      "It binds 127.0.0.1 and nothing else: holding a seat is an unauthenticated\n" +
      "self-claim, so the loopback bind is the whole of the access control, not a\n" +
      "default. The port is configured and stable — 9388 unless serve.json in your\n" +
      "config directory says otherwise — so the origin survives restarts: your\n" +
      "browser's per-origin state (pane widths, the fold, read positions) stays\n" +
      "yours, and an installed web app has an address that will still exist\n" +
      "tomorrow. --port overrides for one run; --port 0 asks the OS to pick, for\n" +
      "tests and deliberate second instances. On a shared machine, give each\n" +
      "person their own port in serve.json — loopback ports are machine-global.\n" +
      "Where it landed is written down in your state directory, so every other\n" +
      "command finds this server without being told — and starts one for you if\n" +
      "none is running. A second serve never starts a second server: finding a\n" +
      "live one, it says so, opens it in your browser, and exits 0 — adoption,\n" +
      "not an error. A note pointing at nothing alive is taken over rather than\n" +
      "believed, and the process it named is never signalled: a note can be\n" +
      "stale, and its number may belong to something else entirely by now.\n" +
      "Ctrl-C stops it and takes the note with it.\n" +
      "'zettel serve install' writes a macOS login item (launchd): the server\n" +
      "starts at login, restarts on crash, and re-checks itself every five\n" +
      "minutes. Installing is always your act, never a side effect, and re-running\n" +
      "install after an upgrade is how you restart onto the new build.\n" +
      "'zettel serve uninstall' removes it, stopping the host it was running.\n" +
```

(keep the surrounding paragraphs — shelf, banner, `--status`/`--stop` — as they are; the `--status` paragraph gains one clause: `--status also names the running host's build, and says so when it is older than this install.`). The example stays `zettel serve` — no new Example lines for the subcommands (an install example would manage the real launchd of whatever machine runs the suite; the one-example-per-verb guarantee is satisfied by the verb's existing line).

- [ ] **Step 3: The comment rewrites (spec § 8).** Replace serve-verb.ts lines 36–49 with the spec's § 8 draft verbatim (it is written to be pasted). In `discovery.ts`, replace the sentence `It binds \`127.0.0.1:0\`, so the port is not knowable in advance and probing a range is not an answer: the server writes down where it landed, and every CLI invocation reads that note.` with:

```
// One server per person serves every `*.zettel` under the configured roots. Since 2026-08-30 it
// claims a CONFIGURED port (serve-config.ts, default 9388) rather than port 0 -- and this file
// changes not at all: the note, not the number, is still the referee. The server writes down
// where it actually landed, every CLI invocation reads that note, and nothing anywhere assumes
// the configured value.
```

- [ ] **Step 4: Run the full CLI suite**

Run: `cd tools/zettel-cli; node --import tsx --test test/*.test.ts`
Expected: PASS, with a **count** (compare total against a pre-change baseline run on the branch base — a suite that collects fewer files than the baseline is a broken runner, not a green). Fix any help-shape or front-page gates that redden (e.g. `help-not-content.test.ts`, `option-boundary.test.ts` if it enumerates serve's legal flags).

- [ ] **Step 5: Commit**

```bash
git add tools/zettel-cli/src/index.ts tools/zettel-cli/src/help.ts tools/zettel-cli/src/serve-verb.ts tools/zettel-cli/src/discovery.ts tools/zettel-cli/test
git commit -m "feat(serve): CLI surface — install/uninstall subcommands, --port, help rewrite; port-0 conviction comment superseded with date"
```

---

### Task 8: reader-local state survives a restart — the Playwright gate, and the harness pin

**Files:**
- Modify: `tools/newsprint/e2e/harness.ts` (the serve spawn inside its session builder gains `"--port", "0"`; amend the `NO freePort ANY MORE` comment block ~:53)
- Create: `tools/newsprint/e2e/stable-origin.e2e.ts`

**Interfaces:**
- Consumes: `zettel`, `waitFor`, `CLI_ENTRY`, `TSX_LOADER` from `./harness`; the `--port` flag (Task 7).

- [ ] **Step 1: Pin the harness.** Find the `spawn(...)` inside the session builder that launches `"serve"` and add `"--port", "0"` to its argv. Replace the `// NO freePort ANY MORE …` comment block with:

```ts
// THE HARNESS PINS `--port 0`, AND THE PIN IS LOAD-BEARING. Production `zettel serve` claims the
// configured port (default 9388, stable-origin spec § 2) — which on a developer's machine may be
// a REAL live host, and an unpinned session would ADOPT it: green tests against somebody's
// actual documents. Ephemeral-per-session keeps every suite isolated; the discovery note still
// says where each one landed, which is how `untilServing` finds it. The ONE gate that needs a
// FIXED port (stable-origin.e2e.ts — origin stability is its subject) probes a free one itself.
```

- [ ] **Step 2: Write the failing gate (spec § 10 gate 5)**

```ts
// tools/newsprint/e2e/stable-origin.e2e.ts
import { test, expect } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CLI_ENTRY, TSX_LOADER, waitFor, zettel } from "./harness";

// GATE 5 (stable-origin spec § 10): reader-local state survives a server restart — the
// motivating claim of the whole slice. localStorage lives in the browser PER ORIGIN, so this
// only holds if the origin is byte-identical across restarts; before the stable port, every
// restart was a fresh origin and a browser that had forgotten everything.

const probePort = (): Promise<number> => new Promise((resolve, reject) => {
  const s = createServer();
  s.once("error", reject);
  s.listen(0, "127.0.0.1", () => {
    const port = (s.address() as AddressInfo).port;
    s.close(() => resolve(port));
  });
});

const spawnServe = (home: string): { child: ChildProcess; output: () => string } => {
  const child = spawn("node", ["--import", TSX_LOADER, CLI_ENTRY, "serve", "--no-browser"], {
    cwd: home, detached: true, stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env, ZETTEL_AGENT: "",
      XDG_CONFIG_HOME: join(home, "xdg"), XDG_STATE_HOME: join(home, "state"),
      XDG_DATA_HOME: join(home, "data"), ZETTEL_NO_BROWSER: "1",
    },
  });
  let buf = "";
  child.stdout?.on("data", (d: Buffer) => { buf += d.toString(); });
  child.stderr?.on("data", (d: Buffer) => { buf += d.toString(); });
  return { child, output: () => buf };
};

const reap = (child: ChildProcess | undefined): void => {
  if (!child?.pid) return;
  try { process.kill(-child.pid, "SIGKILL"); } catch { /* already gone */ }
};

test("reader-local state survives a server restart at the stable origin", async ({ page }) => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "stable-origin-e2e-")));
  // The port is FIXED for this test — that is its subject — via the session's own serve.json,
  // so the restart needs no flag and exercises the configured path end to end.
  const port = await probePort();
  mkdirSync(join(home, "xdg", "zettel"), { recursive: true });
  writeFileSync(join(home, "xdg", "zettel", "serve.json"), JSON.stringify({ port }));
  mkdirSync(join(home, "docs"), { recursive: true });
  expect(zettel(["roots", "add", join(home, "docs")], home).status).toBe(0);

  const origin = `http://127.0.0.1:${port}`;
  let run = spawnServe(home);
  try {
    await waitFor(`${origin}/.well-known/zettel`);
    await page.goto(`${origin}/`);
    await page.evaluate(() => localStorage.setItem("stable-origin-gate", "survived"));

    const stop = zettel(["serve", "--stop"], home);
    expect(stop.stdout + stop.stderr).toContain("stopped the zettel server");
    reap(run.child);

    run = spawnServe(home);
    await waitFor(`${origin}/.well-known/zettel`);
    await page.goto(`${origin}/`);
    expect(await page.evaluate(() => localStorage.getItem("stable-origin-gate")))
      .toBe("survived"); // same origin, same browser memory — the debt rung zero repays
  } finally {
    reap(run.child);
  }
});
```

- [ ] **Step 3: Run it red-capable, then green.** From the repo root: `ZETTEL_NO_BROWSER=1 npx playwright test tools/newsprint/e2e/stable-origin.e2e.ts` (run this file alone — the wider e2e suite has known pre-existing reds; do not launder them into this task). Prove it can fail: temporarily change the second `spawnServe` env to add a different `XDG_CONFIG_HOME` (fresh config → different/ephemeral port → `waitFor` on the old origin times out and fails) — watch it fail, restore, re-run green.

- [ ] **Step 4: Run one existing e2e file** (e.g. `conversation.e2e.ts`) to prove the harness pin didn't break sessions: `ZETTEL_NO_BROWSER=1 npx playwright test tools/newsprint/e2e/conversation.e2e.ts` — compare against the same file's result on the branch base if it reds.

- [ ] **Step 5: Commit**

```bash
git add tools/newsprint/e2e/harness.ts tools/newsprint/e2e/stable-origin.e2e.ts
git commit -m "test(e2e): reader-local state survives a restart at the stable origin; harness pins --port 0"
```

---

### Task 9: version, changelog, whole-branch verification

**Files:**
- Modify: `tools/zettel-cli/package.json` (`"version": "0.48.0"` → `"0.49.0"`)
- Modify: `tools/zettel-cli/CHANGELOG.md` (new entry at top, under the header prose)

**Interfaces:** none — this is the version law (bump + entry, same commit).

- [ ] **Step 1: Write the changelog entry** (top of the version list):

```markdown
## 0.49.0

- **The origin is stable.** `zettel serve` now claims a configured port — 9388 by default, or
  whatever `serve.json` in your config directory says (`{"port": 4711}`) — so
  `http://127.0.0.1:9388` survives restarts: browser per-origin state (pane widths, the fold,
  read positions) stops fragmenting across dead origins, and an installable web app has an
  address that outlives the process. `--port <n>` overrides for one run; `--port 0` keeps the
  old OS-picks behaviour as an explicit act for tests and deliberate second instances. The
  discovery note is still the only way anything finds the server; nothing assumes the number.
- **A second `serve` adopts instead of erroring.** Finding a live host, it prints the standing
  receipt (origin, pid, document count), opens the shelf in your browser (`--no-browser`
  suppresses), and exits 0 — nothing second is started, nothing is killed. A wiped or stale
  discovery note is healed from the live host's own handshake. A non-zettel process squatting
  the port still refuses, naming the port, `serve.json`, and `--port 0`.
- **New subcommands: `zettel serve install` / `uninstall`** (macOS). Writes and bootstraps a
  launchd login item: starts at login, restarts on crash (clean exits — `--stop`, adoption —
  stay down), re-checks itself every 300s so a host launchd never owned is still recovered.
  Installing is always your act, never a side effect; re-running `install` after an upgrade is
  the restart. Logs land in the state dir's `serve.log`. Linux/systemd is a named follow-up;
  `install` refuses there with a sentence saying so.
- **`--status` names the running host's build** (`/.well-known/zettel` now reports `build` and
  `startedAt`) and says when it is older than the CLI asking — the staleness nag, extended from
  invocations to the long-running host.
```

- [ ] **Step 2: Bump `"version"` to `0.49.0`** in `tools/zettel-cli/package.json`.

- [ ] **Step 3: Run the gates**

Run: `cd tools/zettel-cli; node --import tsx --test test/version.test.ts` — PASS.
Run the whole suite with a count: `cd tools/zettel-cli; node --import tsx --test test/*.test.ts 2>&1 | tail -20` — compare pass/fail totals against the branch-base baseline taken before Task 1 (take it if you have not).
Run typecheck where it actually sees the package: `cd tools/zettel-cli; npx tsc --noEmit` — clean (or identical to the branch base's output).

- [ ] **Step 4: Commit**

```bash
git add tools/zettel-cli/package.json tools/zettel-cli/CHANGELOG.md
git commit -m "chore(cli): 0.49.0 — stable origin, adoption, login item, stale-host nag"
```

- [ ] **Step 5: Whole-branch review pass** (standing practice): read `git diff main...HEAD` as one diff. Hunt specifically for: receipt strings that drifted between plan text and code; a fixture that starts a server without pinning its port; adoption paths that leak a timer/listener (`clearInterval` + `abort` + conditional `shutDown` on every early return); and any comment still claiming port 0 is the default (`grep -rn "127.0.0.1:0\|listen(0" tools/zettel-cli/src tools/butler/src tools/newsprint/e2e`). Fix what you find in a `fix:` commit. Then hand back for review — merging to main and the runsheet handoff are the operator's calls, per the spec's § 11.

---

## Self-Review (performed while writing)

- **Spec coverage:** § 2 → Tasks 1, 2, 7; § 3 → Tasks 2, 4; § 5 → Task 4 (+ heartbeat halves in 6); § 6 → Task 6; § 7 → Tasks 3, 5, 6 (reinstall-is-restart); § 8 → Task 7; § 10 gates 1/6 → Task 2, 2/3/4b → Task 4, 4/4a → Task 6, 5 → Task 8; § 9 version note → Task 9. § 11 runsheet stays in the spec, handed to Julian at review — no task "runs" it, by design.
- **Consistency spots checked:** `ServeVerbOpts.port` (Tasks 2/4/7), `adopted` (Tasks 4/6), `build/startedAt` null-vs-absent (Tasks 3/4/5), receipt strings identical in Task 4 code and tests, `SERVE_PORT_ARG` name matches the `RELAY_PORT_ARG` idiom.
- **Known judgment calls left to the implementer, named:** which existing file hosts the handshake stub tests (Task 3 step 1 says how to decide); the exact set of fixtures pinned in Task 2 (grep-driven, files listed as known-minimum).
