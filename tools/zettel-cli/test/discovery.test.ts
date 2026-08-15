import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, sep } from "node:path";
import { realpathSync } from "node:fs";
import {
  claimServer, defaultStateDir, discoveryPath, originOfRecord, readServer, releaseServer,
  replaceServer, type ServerRecord,
} from "../src/discovery.ts";
import { defaultConfigDir } from "../src/seat.ts";
import { addRoot, readRoots } from "../src/roots.ts";
import { PROTOCOL_VERSION } from "../../butler/src/protocol.ts";

// Every test injects its own stateDir (or a synthetic env), so no run can touch the developer's
// real ~/.local/state/zettel. Realpathed because mkdtemp hands back /var/... on macOS, which is a
// symlink to /private/var/... -- the containment assertions below compare strings.
const sandbox = (): { stateDir: string } => ({
  stateDir: realpathSync(mkdtempSync(join(tmpdir(), "discovery-state-"))),
});
const tmp = (...parts: string[]): string => {
  const p = join(realpathSync(mkdtempSync(join(tmpdir(), "discovery-"))), ...parts);
  if (parts.length > 0) mkdirSync(p, { recursive: true });
  return p;
};

const record = (over: Partial<ServerRecord> = {}): ServerRecord => ({
  protocol: 1,
  port: 51713,
  pid: 4242,
  epoch: "0f3a9c71-2b44-4a1e-9d55-6f0c1e2b7a83",
  roots: ["/Users/someone/notes"],
  startedAt: "2026-08-13T10:00:00.000Z",
  ...over,
});

/** `a` contains `b` (or is `b`), separator-aware so `/a` does not "contain" `/ab`. */
const covers = (a: string, b: string): boolean => a === b || b.startsWith(a + sep);

test("a claim on a clean state dir writes the file, creating the state dir on the way", () => {
  const stateDir = join(tmp(), "state", "zettel");
  assert.equal(existsSync(stateDir), false, "the state dir really is absent to begin with");
  const rec = record();
  assert.deepEqual(claimServer(rec, { stateDir }), { kind: "claimed" });
  assert.deepEqual(readServer({ stateDir }), rec, "and reads back as what was claimed");
});

test("the discovery file is created private to this user -- mode 0600, loopback's only company", () => {
  // `?as=<seat>` and POST /seat/release are unauthenticated self-claims: the loopback bind is the
  // whole of the access control, and this file is the address that makes it reachable. Anything
  // group- or world-readable hands the address to every account on the machine.
  const opts = sandbox();
  claimServer(record(), opts);
  const mode = statSync(discoveryPath(opts)).mode & 0o777;
  assert.equal(mode.toString(8), "600", "the discovery file is readable only by its owner");
});

test("a second claim while one stands reports taken and hands back the standing record", () => {
  // Losing the race means RE-READ AND CONNECT, never spawn. So the loser needs the winner's
  // address in the same breath as the refusal, and the winner's file must survive untouched.
  const opts = sandbox();
  const winner = record({ port: 51713, pid: 100, epoch: "winner" });
  const loser = record({ port: 62000, pid: 200, epoch: "loser" });
  assert.equal(claimServer(winner, opts).kind, "claimed");
  const out = claimServer(loser, opts);
  assert.equal(out.kind, "taken");
  assert.deepEqual(out.kind === "taken" ? out.existing : null, winner, "the standing record, so the caller can connect to it");
  assert.deepEqual(readServer(opts), winner, "and the winner's file was not overwritten");
});

test("a claim that loses to a CORRUPT file is still taken, with no record to hand back", () => {
  // Corrupt is not free: it means someone else holds the name. The caller must not spawn on the
  // strength of an unreadable file -- it gets `taken` with `existing: null` and handshakes.
  const opts = sandbox();
  writeFileSync(discoveryPath(opts), "{ half a record");
  const out = claimServer(record(), opts);
  assert.equal(out.kind, "taken");
  assert.equal(out.kind === "taken" ? out.existing : undefined, null);
});

test("the discovery file lives outside the config dir and outside every configured root", () => {
  // A discovery file inside a watched root would be scanned by the very shelf the server exists
  // to serve; and config is what the USER CHOSE, while a port is what a PROCESS IS DOING.
  const base = tmp();
  const env = {
    XDG_CONFIG_HOME: join(base, "config"),
    XDG_STATE_HOME: join(base, "state"),
  } as NodeJS.ProcessEnv;
  const configDir = defaultConfigDir(env);
  const file = discoveryPath({ stateDir: defaultStateDir(env) });

  assert.equal(covers(configDir, file), false, `${file} must not be under the config dir ${configDir}`);

  const notes = tmp("notes");
  assert.equal(addRoot(notes, { configDir }).kind, "added");
  for (const root of readRoots({ configDir })) {
    assert.equal(covers(root, file), false, `${file} must not be under the watched root ${root}`);
  }
});

test("XDG_STATE_HOME decides the state dir, and the fallback is ~/.local/state/zettel", () => {
  assert.equal(defaultStateDir({ XDG_STATE_HOME: "/somewhere/state" } as NodeJS.ProcessEnv), join("/somewhere/state", "zettel"));
  assert.equal(defaultStateDir({} as NodeJS.ProcessEnv), join(homedir(), ".local", "state", "zettel"));
});

test("a corrupt discovery file reads as null rather than throwing", () => {
  // One bad byte must not make every verb refuse -- the same degradation readRoots already does
  // for a corrupt roots.json. The file is a HINT: an unreadable hint is simply no hint.
  const opts = sandbox();
  writeFileSync(discoveryPath(opts), "{ not json at all");
  assert.equal(readServer(opts), null);
});

test("a record missing any required field reads as null -- a half-record is a lie, not a hint", () => {
  // "roots" is deliberately excluded: it is a compatibility field now (see discovery.ts), and its
  // absence is covered separately below rather than by this loop.
  const fields = ["protocol", "port", "pid", "epoch", "startedAt"] as const;
  for (const field of fields) {
    const opts = sandbox();
    const partial: Record<string, unknown> = { ...record() };
    delete partial[field];
    writeFileSync(discoveryPath(opts), JSON.stringify(partial));
    assert.equal(readServer(opts), null, `a record with no ${field} must read as null`);
  }
});

test("a record with a field of the wrong type reads as null", () => {
  // "roots" is deliberately excluded: it is a compatibility field now (see discovery.ts), and a
  // malformed value there no longer poisons the whole record -- covered separately below.
  const bad: ReadonlyArray<readonly [string, unknown]> = [
    ["protocol", "1"], ["port", "51713"], ["pid", null], ["epoch", 7], ["startedAt", 0],
  ];
  for (const [field, value] of bad) {
    const opts = sandbox();
    writeFileSync(discoveryPath(opts), JSON.stringify({ ...record(), [field]: value }));
    assert.equal(readServer(opts), null, `${field}=${JSON.stringify(value)} must read as null`);
  }
});

test("an absent discovery file reads as null, which is how 'no server' normally looks", () => {
  assert.equal(readServer(sandbox()), null);
});

test("replaceServer overwrites a standing claim -- this is the failed-handshake path", () => {
  // A failed handshake REWRITES the file. It never signals the pid it found: a process signals
  // only what it spawned.
  const opts = sandbox();
  const stale = record({ port: 51713, pid: 100, epoch: "stale", protocol: 1 });
  claimServer(stale, opts);
  const fresh = record({ port: 62000, pid: 200, epoch: "fresh", protocol: 2 });
  replaceServer(fresh, opts);
  assert.deepEqual(readServer(opts), fresh);
});

test("releaseServer removes our own claim", () => {
  const opts = sandbox();
  const mine = record();
  claimServer(mine, opts);
  assert.equal(releaseServer(mine, opts), true);
  assert.equal(existsSync(discoveryPath(opts)), false);
  assert.equal(readServer(opts), null);
});

test("releaseServer refuses to remove a claim whose PID differs", () => {
  const opts = sandbox();
  const theirs = record({ pid: 100, epoch: "theirs" });
  claimServer(theirs, opts);
  assert.equal(releaseServer(record({ pid: 999, epoch: "theirs" }), opts), false);
  assert.deepEqual(readServer(opts), theirs, "their claim is still standing");
});

test("releaseServer refuses to remove a claim whose EPOCH differs, even on a matching pid", () => {
  // Pids are recycled. The epoch names THIS process's memory, so a release that checked pid alone
  // would happily delete a SUCCESSOR's claim that merely inherited the number.
  const opts = sandbox();
  const successor = record({ pid: 4242, epoch: "successor" });
  claimServer(successor, opts);
  assert.equal(releaseServer(record({ pid: 4242, epoch: "predecessor" }), opts), false);
  assert.deepEqual(readServer(opts), successor, "the successor's claim is still standing");
});

test("releasing when there is no file at all is false, not a throw", () => {
  assert.equal(releaseServer(record(), sandbox()), false);
});

test("originOfRecord addresses loopback and nothing else", () => {
  assert.equal(originOfRecord(record({ port: 51713 })), "http://127.0.0.1:51713");
});

test("GATE 10: a record with no 'roots' field is still a usable hint", () => {
  const opts = sandbox();
  writeFileSync(discoveryPath(opts), JSON.stringify({
    protocol: PROTOCOL_VERSION, port: 4321, pid: 99, epoch: "e", startedAt: "2026-08-14T00:00:00Z",
  }));
  const note = readServer(opts);
  // A future build stops writing this field. If absence poisoned the whole record, THIS build
  // would read "no server", spawn a second one, and `replaceServer` would overwrite a live
  // server's note -- two servers on one shelf, which is the defect this shape exists to abolish.
  assert.notEqual(note, null, "an absent compatibility field must not poison the record");
  assert.equal(note?.port, 4321);
  assert.deepEqual([...(note?.roots ?? ["!"])], []);
});

test("a malformed 'roots' is treated as absent, not as a reason to discard the address", () => {
  const opts = sandbox();
  writeFileSync(discoveryPath(opts), JSON.stringify({
    protocol: PROTOCOL_VERSION, port: 4321, pid: 99, epoch: "e",
    startedAt: "2026-08-14T00:00:00Z", roots: "not-an-array",
  }));
  assert.notEqual(readServer(opts), null);
});

test("a half-record with no PORT is still a lie, and still refused", () => {
  const opts = sandbox();
  writeFileSync(discoveryPath(opts), JSON.stringify({
    protocol: PROTOCOL_VERSION, pid: 99, epoch: "e", startedAt: "2026-08-14T00:00:00Z", roots: [],
  }));
  assert.equal(readServer(opts), null, "relaxing ONE compatibility field is not relaxing the rule");
});
