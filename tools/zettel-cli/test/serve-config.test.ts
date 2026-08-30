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
