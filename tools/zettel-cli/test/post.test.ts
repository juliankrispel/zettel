import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { txnFromJson } from "@zettel/collaboration";
import { readDir } from "../src/doc-io.ts";

// `zettel post` -- record-scoped-threads spec §5.1, G13. A thread to the record itself: no
// handle, no anchor; the text is the first turn; whole-write like `comment`.

const CLI_ENTRY = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));
const ROOT = mkdtempSync(join(tmpdir(), "zettel-post-"));
const ENV = { ...process.env, ZETTEL_AGENT: "julian", XDG_CONFIG_HOME: join(ROOT, "config"), ZETTEL_NO_BROWSER: "1" };
const run = (args: string[], seat = "julian"): { out: string; code: number } => {
  try {
    return { out: execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "--agent", seat, ...args],
      { cwd: ROOT, env: ENV, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }), code: 0 };
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string; status?: number };
    return { out: `${err.stdout ?? ""}${err.stderr ?? ""}`, code: err.status ?? 1 };
  }
};
let n = 0;
const fresh = (): string => { const dir = join(ROOT, `r${n++}.zettel`); run(["init", dir]); run(["append", dir, "Some prose."]); return dir; };
const txnCount = (dir: string): number => readdirSync(join(dir, "txns")).length;

test("post files a thread and its first turn, two txns, and prints the receipt", () => {
  const dir = fresh();
  const before = txnCount(dir);
  const r = run(["post", dir, "@julian is anything missing?"]);
  assert.equal(r.code, 0, r.out);
  const m = /^posted to (\S+) → thread (\S+)/.exec(r.out);
  assert.ok(m, `receipt shape: ${r.out}`);
  assert.equal(m![1], dir);
  assert.equal(txnCount(dir), before + 2);
  const comments = run(["read", dir, "--comments"]).out;
  assert.match(comments, new RegExp(`thread=${m![2]}`));
  assert.match(comments, /is anything missing\?/);
});

test("every thread verb reaches a record thread: reply, answer, resolve, react, retract", () => {
  const dir = fresh();
  const thread = /thread (\S+)/.exec(run(["post", dir, "a question for the record @agent/x"]).out)![1]!;
  assert.equal(run(["reply", dir, thread, "an answer"], "agent/x").code, 0);
  const reply = [...run(["read", dir, "--comments"]).out.matchAll(/reply=(\S+)/g)].at(-1)![1]!;
  assert.equal(run(["answer", dir, reply, "noted"]).code, 0);
  assert.match(run(["resolve", dir, thread]).out, new RegExp(`resolved ${thread}`));
  assert.match(run(["read", dir, "--comments"]).out, new RegExp(`\\[resolved\\][^\\n]*thread=${thread}`));
  assert.equal(run(["react", dir, thread, "👍"]).code, 0);
  assert.match(run(["retract", dir, thread]).out, new RegExp(`retracted thread ${thread}`));
  assert.doesNotMatch(run(["read", dir, "--comments"]).out, new RegExp(`thread=${thread}`));
});

test("comment with a record-thread handle is refused by the grain sentence, unchanged", () => {
  const dir = fresh();
  const thread = /thread (\S+)/.exec(run(["post", dir, "hello"]).out)![1]!;
  const r = run(["comment", dir, thread, "no"]);
  assert.notEqual(r.code, 0);
  assert.match(r.out, /names a THREAD, and comment takes a BLOCK/);
  assert.match(r.out, /'zettel reply' \/ 'zettel resolve' takes a THREAD/);
});

test("empty text is refused with the derived sentence, and nothing is written", () => {
  const dir = fresh();
  const before = txnCount(dir);
  const r = run(["post", dir, "   "]);
  assert.notEqual(r.code, 0);
  assert.match(r.out, /zettel post: empty markdown/);
  assert.equal(txnCount(dir), before);
  const none = run(["post", dir]);
  assert.notEqual(none.code, 0, "no text at all is a usage error");
  assert.equal(txnCount(dir), before);
});

test("the receipt names summoned seats like comment does", () => {
  const dir = fresh();
  run(["reply", dir, /thread (\S+)/.exec(run(["post", dir, "seed"]).out)![1]!, "hi"], "agent/y"); // agent/y now exists in the doc
  const r = run(["post", dir, "@agent/y please read"]);
  assert.match(r.out, /agent\/y/);
});

test("G11: the head line of a record thread is `● (this record)  thread=…`, anchored heads unchanged", () => {
  const dir = fresh();
  const block = /^(\S+)\s+Some prose\./m.exec(run(["read", dir, "--handles"]).out)![1]!;
  const anchored = /thread (\S+)/.exec(run(["comment", dir, block, "on prose"]).out)![1]!;
  const record = /thread (\S+)/.exec(run(["post", dir, "to the record"]).out)![1]!;
  const out = run(["read", dir, "--comments"]).out;
  assert.match(out, new RegExp(`^● \\(this record\\)  thread=${record}$`, "m"));
  assert.match(out, new RegExp(`^● “Some prose\\.”  thread=${anchored}$`, "m"));
  run(["resolve", dir, record]);
  assert.match(run(["read", dir, "--comments"]).out, new RegExp(`^● \\[resolved\\] \\(this record\\)  thread=${record}$`, "m"));
  assert.doesNotMatch(out, /\(deleted\)/);
});

// Finding 1 -- `post` was missing from the message-verb set: help.ts advertised `-m <message>`
// but main() refused it, even though cmdPost already threaded `message` through withTxnMessage.
test("-m stamps claimed intent on both txns a post writes", () => {
  const dir = fresh();
  const before = new Set(readDir(dir).txns.map((f) => f.name));
  const r = run(["post", "-m", "why I'm asking", dir, "@julian is anything missing?"]);
  assert.equal(r.code, 0, r.out);
  const written = readDir(dir).txns.filter((f) => !before.has(f.name));
  assert.equal(written.length, 2);
  for (const file of written) {
    assert.equal(txnFromJson(file.json).meta.message, "why I'm asking");
  }
});
