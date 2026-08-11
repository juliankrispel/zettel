import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadDoc } from "../../collab-proto/src/doc-dir.ts";
import { readDir } from "../src/doc-io.ts";

const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = join(CLI_DIR, "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));
const ROOT = mkdtempSync(join(tmpdir(), "zettel-remove-"));
const RECORD = join(ROOT, "record.zettel");
const ENV = { ...process.env, ZETTEL_AGENT: "agent/remove-test", XDG_CONFIG_HOME: join(ROOT, "config") };

const run = (args: string[]): string => execFileSync(
  "node", ["--import", TSX_LOADER, CLI_ENTRY, ...args],
  { cwd: ROOT, env: ENV, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
);
const capture = (args: string[], env: NodeJS.ProcessEnv = ENV) => {
  const result = spawnSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args], { cwd: ROOT, env, encoding: "buffer" });
  return {
    status: result.status,
    stdout: result.stdout ?? Buffer.alloc(0),
    stderr: result.stderr ?? Buffer.alloc(0),
  };
};
const txnCount = (): number =>
  (readdirSync(join(RECORD, "txns"), { recursive: true }) as string[]).filter((name) => name.endsWith(".json")).length;
const jsonRows = (): Record<string, unknown>[] => run(["read", RECORD, "--handles", "--json"])
  .trim().split("\n").filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>);

run(["init", RECORD]);
run(["append", RECORD, "before\n\n```txt\n  leading spaces\ncafé ∆\nno final newline\n```\n\nafter"]);
const initial = jsonRows();
const empty = String(initial.find((row) => row["text"] === "")!["handle"]);
const before = String(initial.find((row) => row["text"] === "before")!["handle"]);
const removableRow = initial.find((row) => row["blockType"] === "code")!;
const removable = String(removableRow["handle"]);
const removedText = String(removableRow["text"]);
const after = String(initial.find((row) => row["text"] === "after")!["handle"]);
const thread = run(["comment", RECORD, before, "Keep this thread."]).match(/thread (\S+)/)![1]!;

test("remove writes one attributed tombstone and echoes every removed byte through EOF", () => {
  const count = txnCount();
  const result = capture(["remove", RECORD, removable]);
  assert.equal(result.status, 0, result.stderr.toString("utf8"));
  assert.equal(txnCount(), count + 1);

  const marker = Buffer.from("removed bytes follow:\n");
  const at = result.stdout.indexOf(marker);
  assert.notEqual(at, -1, result.stdout.toString("utf8"));
  assert.equal(result.stdout.subarray(at + marker.length).compare(Buffer.from(removedText)), 0);
  assert.match(result.stdout.subarray(0, at).toString("utf8"), new RegExp(`removed ${removable} as agent/remove-test`));

  const rows = jsonRows();
  assert.equal(rows.some((row) => row["handle"] === removable), false);
  assert.equal(rows.some((row) => row["handle"] === before), true);
  assert.equal(rows.some((row) => row["handle"] === after), true);
  const { baseJson, txns } = readDir(RECORD);
  const runs = [...loadDoc(baseJson, txns).store.runs()];
  assert.equal(runs.some((run) => run.kind === "marker" && run.deleted && run.id.agent === "agent/remove-test"), true);
});

test("the removed handle is stale and refuses without writing", () => {
  const count = txnCount();
  for (const args of [
    ["read", RECORD, "--block", removable],
    ["comment", RECORD, removable, "wrong"],
    ["revise", RECORD, removable, "wrong"],
    ["remove", RECORD, removable],
  ]) {
    const result = capture(args);
    assert.notEqual(result.status, 0, `${args.join(" ")} must refuse`);
    // `requireBodyBlock` now diagnoses through the shared resolver (src/handles.ts), whose
    // not-found wording is "no BLOCK <handle> in this record" rather than the bespoke
    // "block handle not found" this test used to pin.
    assert.match(result.stderr.toString("utf8"), /no BLOCK .* in this record/);
  }
  assert.equal(txnCount(), count);
});

test("remove accepts an empty structural block and echoes an empty payload", () => {
  const result = capture(["remove", RECORD, empty]);
  assert.equal(result.status, 0, result.stderr.toString("utf8"));
  const marker = Buffer.from("removed bytes follow:\n");
  const at = result.stdout.indexOf(marker);
  assert.notEqual(at, -1);
  assert.equal(result.stdout.subarray(at + marker.length).length, 0);
});

test("remove diagnoses a thread handle and malformed handles without writing", () => {
  const count = txnCount();
  const wrong = capture(["remove", RECORD, `thread=${thread}`]);
  assert.notEqual(wrong.status, 0);
  assert.match(wrong.stderr.toString("utf8"), /names a THREAD/);
  const malformed = capture(["remove", RECORD, "not-a-handle"]);
  assert.notEqual(malformed.status, 0);
  // Same resolver-wording change as the stale-handle test above.
  assert.match(malformed.stderr.toString("utf8"), /no BLOCK .* in this record/);
  assert.equal(txnCount(), count);
});

test("remove refuses before writing when no identity is available", () => {
  const count = txnCount();
  const env: NodeJS.ProcessEnv = { ...process.env, XDG_CONFIG_HOME: join(ROOT, "no-config") };
  delete env["ZETTEL_AGENT"];
  const outsideRepo = mkdtempSync(join(tmpdir(), "zettel-remove-no-seat-"));
  const result = spawnSync(
    "node", ["--import", TSX_LOADER, CLI_ENTRY, "remove", RECORD, after],
    { cwd: outsideRepo, env, encoding: "utf8" },
  );
  assert.notEqual(result.status, 0);
  assert.match(result.stderr ?? "", /no agent identity/);
  assert.equal(txnCount(), count);
});
