import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_SERVE_PORT, readServePortChecked, serveConfigPath } from "../src/serve-config.ts";
import { cmdServe } from "../src/serve-verb.ts";
import { addRoot } from "../src/roots.ts";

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

// A LEFTOVER runners.json IS NAMED, NOT IGNORED IN SILENCE (board row 180, task 8).
// In-app runners are retired and nothing reads this file any more. Someone who configured one is
// waiting for it to answer a mention, and without a line at boot the failure they meet is an agent
// that simply never speaks -- no refusal, no remedy, nothing to search for. That is the shape this
// repository's house law exists to forbid: absence refuses, it never substitutes.
test("a leftover runners.json is named at boot, with where agents come from now", async () => {
  const root = mkdtempSync(join(tmpdir(), "stale-runners-"));
  const configDir = join(root, "config");
  mkdirSync(configDir, { recursive: true });
  const files = join(root, "files"); mkdirSync(files, { recursive: true });
  addRoot(files, { configDir });
  writeFileSync(join(configDir, "runners.json"), JSON.stringify([
    { seat: "cc/old", argv: ["/bin/echo", "{prompt}"], timeoutMs: 1000, machine: { repos: [], egress: "none" } },
  ]));
  const lines: string[] = [];
  const host = await cmdServe({
    configDir, heldRoot: join(root, "held"), keysRoot: join(root, "keys"),
    staticDir: undefined, stateDir: join(root, "state"), syncRoot: join(root, "sync"),
    port: 0, noBrowser: true, log: (l: string) => lines.push(l),
  });
  try {
    const said = lines.join("\n");
    assert.match(said, /runners\.json/, "the file must be named");
    assert.match(said, /retired/, "and said to be retired, not merely absent");
    assert.match(said, /zettel_wait/, "and where a mention goes instead");
    assert.match(said, /Working here/, "and where to say it cost you something");
  } finally { await host.stop?.(); rmSync(root, { recursive: true, force: true }); }
});

test("a config directory with no runners.json says nothing about one", async () => {
  const root = mkdtempSync(join(tmpdir(), "no-runners-"));
  const configDir = join(root, "config");
  mkdirSync(configDir, { recursive: true });
  const files = join(root, "files"); mkdirSync(files, { recursive: true });
  addRoot(files, { configDir });
  const lines: string[] = [];
  const host = await cmdServe({
    configDir, heldRoot: join(root, "held"), keysRoot: join(root, "keys"),
    staticDir: undefined, stateDir: join(root, "state"), syncRoot: join(root, "sync"),
    port: 0, noBrowser: true, log: (l: string) => lines.push(l),
  });
  try {
    assert.doesNotMatch(lines.join("\n"), /runners\.json/, "no file, no sentence about one");
  } finally { await host.stop?.(); rmSync(root, { recursive: true, force: true }); }
});
