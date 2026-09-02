import { test } from "node:test";
import assert from "node:assert/strict";
import { decideDispatch, type DispatchCtx } from "../src/dispatch.ts";
import { doc, marker, pid, serialize, text } from "@zettel/model";
import { registerCommentIsland } from "@zettel/island-comment";
import { Client } from "@zettel/collaboration";

registerCommentIsland();

// A minimal envelope shaped like a txn: `agent` (author) + `ops` mentioning a seat.
// The mention run shape follows @zettel/marginalia's mentionedSeats contract:
// `{ kind: "inline-object", objectType: "mention", props: { seat } }` (see
// packages/marginalia/src/mentions.ts's `seatOf`) — the brief's literal
// `{ kind: "mention" }` shorthand does not match the shipped parser, so this
// helper was corrected to the real contract during Step 2 (tests failed on
// assertion, not on "not defined", revealing the mismatch).
const envMentioning = (author: string, mentioned: string, seq = 5): unknown => ({
  agent: author, seq,
  ops: [{ insert: { content: [{ kind: "inline-object", objectType: "mention", props: { seat: mentioned } }] } }],
});

const ctx = (over: Partial<DispatchCtx> = {}): DispatchCtx => ({
  recordId: "rid", record: "margin", file: "nik/x.1-1.json",
  signed: true, homed: () => true,
  runners: [{ prefix: "cc/", url: "http://cc" }],
  ...over,
});

test("decideDispatch: a mention of a homed, matched seat posts the wake", () => {
  const out = decideDispatch(envMentioning("nik/x", "cc/foo"), ctx());
  assert.equal(out.length, 1);
  assert.deepEqual(out[0], {
    url: "http://cc",
    wake: { recordId: "rid", record: "margin", seat: "cc/foo", file: "nik/x.1-1.json", seq: 5 },
  });
});

test("decideDispatch: author-skip — a txn never summons its own author", () => {
  const out = decideDispatch(envMentioning("cc/foo", "cc/foo"), ctx());
  assert.equal(out.length, 0);
});

test("decideDispatch: signed record, seat not homed here → no post (homed-seat check)", () => {
  const out = decideDispatch(envMentioning("nik/x", "cc/foo"), ctx({ homed: () => false }));
  assert.equal(out.length, 0);
});

test("decideDispatch: unsigned record ignores the homed check (operator responsibility)", () => {
  const out = decideDispatch(
    envMentioning("nik/x", "cc/foo"),
    ctx({ signed: false, homed: () => false }),
  );
  assert.equal(out.length, 1);
});

test("decideDispatch: no matching runner → no post", () => {
  const out = decideDispatch(envMentioning("nik/x", "nik/bot"), ctx());
  assert.equal(out.length, 0);
});

test("decideDispatch: fires always — the decision installs no suppression", () => {
  const c = ctx();
  const e = envMentioning("nik/x", "cc/foo");
  assert.equal(decideDispatch(e, c).length, 1);
  assert.equal(decideDispatch(e, c).length, 1);   // identical input, identical output, no dedupe
});

test("G17: decideDispatch over a real reply in a RECORD thread posts one wake, same as in an anchored thread", () => {
  const base = serialize(doc(marker(pid("nik", 0), "paragraph"), text(pid("nik", 1), "prose")));
  const c = new Client("nik/x", base);
  const record = c.recordThread("post").handle;
  const anchored = c.comment(1, 6, "comment").handle;
  const inRecord = c.replyMarkdown(record, "@cc/foo look", "post", undefined, ["cc/foo"]);
  const inAnchored = c.replyMarkdown(anchored, "@cc/foo look", "reply", undefined, ["cc/foo"]);
  const wakeFor = (file: { json: string }) => {
    const parsed = JSON.parse(file.json);
    const env = { ...parsed, seq: typeof parsed.seq === "number" ? parsed.seq : 5 };
    return decideDispatch(env, ctx());
  };
  const a = wakeFor(inRecord), b = wakeFor(inAnchored);
  assert.equal(a.length, 1);
  assert.equal(b.length, 1);
  assert.equal(a[0]!.wake.seat, "cc/foo");
  assert.deepEqual(Object.keys(a[0]!.wake).sort(), Object.keys(b[0]!.wake).sort());
});
