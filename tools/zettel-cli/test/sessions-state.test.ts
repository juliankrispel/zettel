import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { registerSession, readSessions, sessionFor, sessionsPath } from "../src/sessions-state.ts";

/** Hand-write a sessions.json for a test, creating the state dir on the way (mirrors registerSession). */
const writeHand = (env: NodeJS.ProcessEnv, contents: string): void => {
  const path = sessionsPath(env);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, contents);
};

// Every test injects its own XDG_STATE_HOME, so no run can touch the developer's real
// ~/.local/state/zettel -- same discipline as discovery.test.ts.
const sandboxEnv = (): NodeJS.ProcessEnv => {
  const stateDir = realpathSync(mkdtempSync(join(tmpdir(), "sessions-state-")));
  return { XDG_STATE_HOME: stateDir } as NodeJS.ProcessEnv;
};

test("register then read round-trips a session row", () => {
  const env = sandboxEnv();
  registerSession("cc/foo", "https://claude.ai/code/session_abc", 1000, env);
  const rows = readSessions(env);
  assert.deepEqual([...rows], [{ seat: "cc/foo", url: "https://claude.ai/code/session_abc", at: 1000 }]);
});

test("a second register for the same seat replaces it -- last-writer -- and other seats survive", () => {
  const env = sandboxEnv();
  registerSession("cc/foo", "https://claude.ai/code/session_1", 1000, env);
  registerSession("cc/bar", "https://claude.ai/code/session_bar", 1500, env);
  registerSession("cc/foo", "https://claude.ai/code/session_2", 2000, env);
  const rows = readSessions(env);
  assert.equal(rows.length, 2, "cc/foo's row was replaced, not appended");
  assert.deepEqual(sessionFor("cc/foo", env), { seat: "cc/foo", url: "https://claude.ai/code/session_2", at: 2000 });
  assert.deepEqual(sessionFor("cc/bar", env), { seat: "cc/bar", url: "https://claude.ai/code/session_bar", at: 1500 });
});

test("a hand-written file with one malformed row and one valid row reads the valid row and warns once", () => {
  const env = sandboxEnv();
  writeHand(env, JSON.stringify([
    { seat: "cc/bad", at: 1000 }, // missing url -- malformed
    { seat: "cc/good", url: "https://claude.ai/code/session_good", at: 2000 },
  ]));
  const warnings: string[] = [];
  const rows = readSessions(env, (line) => warnings.push(line));
  assert.deepEqual([...rows], [{ seat: "cc/good", url: "https://claude.ai/code/session_good", at: 2000 }]);
  assert.equal(warnings.length, 1, "exactly one warning for the one malformed row");
});

test("readSessions never throws on invalid JSON, and warns rather than exploding", () => {
  const env = sandboxEnv();
  writeHand(env, "{ not json at all");
  const warnings: string[] = [];
  assert.doesNotThrow(() => readSessions(env, (line) => warnings.push(line)));
  assert.deepEqual([...readSessions(env)], []);
});

test("a missing file reads as an empty list, not a throw", () => {
  const env = sandboxEnv();
  assert.equal(existsSync(sessionsPath(env)), false);
  assert.deepEqual([...readSessions(env)], []);
});

test("sessionFor returns null when the seat has no row", () => {
  const env = sandboxEnv();
  registerSession("cc/foo", "https://claude.ai/code/session_1", 1000, env);
  assert.equal(sessionFor("cc/nobody", env), null);
});

test("sessionsPath respects XDG_STATE_HOME and sits beside server.json", () => {
  const env = { XDG_STATE_HOME: "/somewhere/state" } as NodeJS.ProcessEnv;
  assert.equal(sessionsPath(env), join("/somewhere/state", "zettel", "sessions.json"));
});

test("registerSession creates the state dir on a clean machine", () => {
  const env = sandboxEnv();
  const path = sessionsPath(env);
  assert.equal(existsSync(path), false);
  registerSession("cc/foo", "https://claude.ai/code/session_1", 1000, env);
  assert.equal(existsSync(path), true);
});
