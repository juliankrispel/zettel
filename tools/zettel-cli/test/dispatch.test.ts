import { test } from "node:test";
import assert from "node:assert/strict";
import { decideDispatch, type DispatchCtx } from "../src/dispatch.ts";
import { doc, marker, pid, serialize, text } from "@zettel/model";
import { registerCommentIsland } from "@zettel/island-comment";
import { Client } from "@zettel/collaboration";
import type { RunnerEntry } from "../src/runners-config.ts";

registerCommentIsland();

const runner: RunnerEntry = {
  seat: "cc/foo",
  argv: ["/usr/local/bin/claude", "-p", "{prompt}"],
  sessionIdField: "session_id",
  timeoutMs: 120_000,
  resumeWithinMs: 1_800_000,
  machine: { repos: ["/workspace/zettel"], egress: "none" },
};
const envMentioning = (author: string, mentioned: string, seq = 5): unknown => ({
  agent: author, seq,
  ops: [{ insert: { content: [{ kind: "inline-object", objectType: "mention", props: { seat: mentioned } }] } }],
});
const ctx = (over: Partial<DispatchCtx> = {}): DispatchCtx => ({
  recordId: "rid", record: "margin", file: "nik/x.1-1.json", thread: "thread-1",
  signed: true, granted: () => true, runners: [runner], ...over,
});

test("decideDispatch: an exact runner and independent record grant dispatch the mention", () => {
  assert.deepEqual(decideDispatch(envMentioning("nik/x", "cc/foo"), ctx()), {
    mentioned: ["cc/foo"],
    dispatches: [{
      runner,
      thread: "thread-1",
      wake: { recordId: "rid", record: "margin", seat: "cc/foo", file: "nik/x.1-1.json", seq: 5 },
    }],
    refusals: [],
  });
});

test("decideDispatch: author-skip — a transaction never summons its own author", () => {
  assert.deepEqual(decideDispatch(envMentioning("cc/foo", "cc/foo"), ctx()), {
    mentioned: ["cc/foo"], dispatches: [], refusals: [{ seat: "cc/foo", reason: "author-skip" }],
  });
});

test("decideDispatch: a signed record grant is checked independently of runner lookup", () => {
  assert.deepEqual(decideDispatch(envMentioning("nik/x", "cc/foo"), ctx({ granted: () => false })), {
    mentioned: ["cc/foo"], dispatches: [], refusals: [{ seat: "cc/foo", reason: "no grant" }],
  });
});

test("decideDispatch: an unsigned record has no grant ledger", () => {
  assert.equal(decideDispatch(envMentioning("nik/x", "cc/foo"), ctx({ signed: false, granted: () => false })).dispatches.length, 1);
});

test("decideDispatch: an unsigned local record carries null ids and coerces an unusable seq to null", () => {
  const found = decideDispatch(envMentioning("nik/x", "cc/foo", Number.NaN), ctx({ recordId: null, signed: false })).dispatches;
  assert.equal(found[0]!.wake.recordId, null);
  assert.equal(found[0]!.wake.seq, null);
});

test("decideDispatch: exact seat only — a configured seat is not a namespace", () => {
  assert.deepEqual(decideDispatch(envMentioning("nik/x", "cc/foo/subseat"), ctx()), {
    mentioned: ["cc/foo/subseat"], dispatches: [], refusals: [{ seat: "cc/foo/subseat", reason: "no runner" }],
  });
});

test("decideDispatch: a mention outside a thread is not spawnable", () => {
  assert.deepEqual(decideDispatch(envMentioning("nik/x", "cc/foo"), ctx({ thread: null })), {
    mentioned: ["cc/foo"], dispatches: [], refusals: [{ seat: "cc/foo", reason: "no thread" }],
  });
});

test("G17: a real reply in a record thread dispatches exactly like an anchored thread", () => {
  const base = serialize(doc(marker(pid("nik", 0), "paragraph"), text(pid("nik", 1), "prose")));
  const c = new Client("nik/x", base);
  const record = c.recordThread("post").handle;
  const anchored = c.comment(1, 6, "comment").handle;
  const inRecord = c.replyMarkdown(record, "@cc/foo look", "post", undefined, ["cc/foo"]);
  const inAnchored = c.replyMarkdown(anchored, "@cc/foo look", "reply", undefined, ["cc/foo"]);
  const dispatch = (file: { json: string }, thread: string) =>
    decideDispatch(JSON.parse(file.json), ctx({ thread })).dispatches;
  const a = dispatch(inRecord, record), b = dispatch(inAnchored, anchored);
  assert.equal(a.length, 1);
  assert.equal(b.length, 1);
  assert.equal(a[0]!.wake.seat, "cc/foo");
  assert.deepEqual(Object.keys(a[0]!.wake).sort(), Object.keys(b[0]!.wake).sort());
});
