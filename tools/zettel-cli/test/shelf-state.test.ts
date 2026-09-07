import { test } from "node:test";
import assert from "node:assert/strict";
import { apply, createAllocator, doc, marker, pid, serialize, text } from "@zettel/model";
import { shelfStateFor, titleOf, QUIET_AFTER_MS, type RecordConversation } from "../src/shelf-state.ts";

const NOW = Date.parse("2026-09-01T12:00:00Z");
const quiet: RecordConversation = { owedCount: 0, counterpart: null, counterparts: 0, openCount: 0 };

test("the first level-one heading is the document title", () => {
  const reading = doc(
    marker(pid("julian", 0), "heading-2"), text(pid("julian", 1), "Not the title"),
    marker(pid("julian", 2), "heading"), text(pid("julian", 3), "  The quiet shelf  "),
    marker(pid("julian", 4), "heading"), text(pid("julian", 5), "Not this one"),
  );
  assert.equal(titleOf(reading), "The quiet shelf");
  assert.equal(titleOf(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), "No heading"))), null);
});

// §4 rule 1 — presence beats everything, including being owed a turn.
test("rule 1: seats connected now outrank every other rule", () => {
  const reason = shelfStateFor({
    conversation: { owedCount: 3, counterpart: "advisor/claude", counterparts: 1, openCount: 5 },
    seatsHere: ["julian", "atlas"],
    active: new Date(NOW).toISOString(),
    now: NOW,
  });
  assert.equal(reason.rule, "here");
  assert.deepEqual(reason.rule === "here" ? reason.seats : null, ["julian", "atlas"]);
});

// §4 rule 2 — and it names the counterpart, because "1 thread waiting on you" does not say who to.
test("rule 2: owed threads name the counterpart and count the rest", () => {
  const reason = shelfStateFor({
    conversation: { owedCount: 2, counterpart: "advisor/claude", counterparts: 2, openCount: 4 },
    seatsHere: [],
    active: new Date(NOW).toISOString(),
    now: NOW,
  });
  assert.deepEqual(reason, { rule: "owed", count: 2, counterpart: "advisor/claude", others: 1 });
});

// §4 rule 4 — open threads, none of them mine.
test("rule 4: open threads owed by nobody here", () => {
  const reason = shelfStateFor({
    conversation: { owedCount: 0, counterpart: null, counterparts: 0, openCount: 3 },
    seatsHere: [],
    active: new Date(NOW).toISOString(),
    now: NOW,
  });
  assert.deepEqual(reason, { rule: "open", count: 3 });
});

// §4 rule 5 — nothing open, and cold. The date is the SERVER'S observation, not a writer's claim.
test("rule 5: quiet since, only past the seven-day line", () => {
  const old = new Date(NOW - QUIET_AFTER_MS - 1).toISOString();
  const reason = shelfStateFor({ conversation: quiet, seatsHere: [], active: old, now: NOW });
  assert.deepEqual(reason, { rule: "quiet", since: old });
});

// §4 rule 6 — a young record with nothing open says NOTHING. Silence, not a shrug.
test("rule 6: a young quiet record has no line at all", () => {
  const fresh = new Date(NOW - 1000).toISOString();
  const reason = shelfStateFor({ conversation: quiet, seatsHere: [], active: fresh, now: NOW });
  assert.deepEqual(reason, { rule: "silent" });
});

// A record the server could not date cannot be called quiet: it has no observation to stand on.
test("rule 5 needs an observation; without one the record is silent, never quiet", () => {
  const reason = shelfStateFor({ conversation: quiet, seatsHere: [], active: undefined, now: NOW });
  assert.deepEqual(reason, { rule: "silent" });
});

// THE HOUSE LAW. "I could not read this" is not "nothing is happening here".
test("an unreadable record reports unknown, never quiet", () => {
  const reason = shelfStateFor({
    conversation: { unknown: "base.json is not JSON" },
    seatsHere: [],
    active: new Date(NOW - QUIET_AFTER_MS - 1).toISOString(),
    now: NOW,
  });
  assert.deepEqual(reason, { rule: "unknown", detail: "base.json is not JSON" });
});

// THE HOUSE LAW AGAIN, but the input this time is not the sweep's own report -- it is a
// conversation `conversationOf` could never produce (owed with no counterpart), the shape an IPC
// channel could one day carry. It must not fall through and render as rule 4's "open" answer.
test("an owed count with no counterpart is unknown, never open", () => {
  const reason = shelfStateFor({
    conversation: { owedCount: 1, counterpart: null, counterparts: 0, openCount: 3 },
    seatsHere: [],
    active: new Date(NOW).toISOString(),
    now: NOW,
  });
  assert.equal(reason.rule, "unknown");
  assert.notEqual(reason.rule, "open");
});

// Presence still wins over a failed read: the butler KNOWS who is connected, whatever the sweep did.
test("presence outranks an unreadable record", () => {
  const reason = shelfStateFor({
    conversation: { unknown: "nope" }, seatsHere: ["julian"], active: undefined, now: NOW,
  });
  assert.equal(reason.rule, "here");
});

// RULING 2, gated: no rule in this kernel derives "unread" from anything. Rule 3 is absent by
// construction, so nothing can accidentally render as "everything is new".
test("there is no unread rule, and no input that could fake one", () => {
  const reason = shelfStateFor({ conversation: quiet, seatsHere: [], active: undefined, now: NOW });
  assert.notEqual(reason.rule, "unread");
});


test("debt survives presence on the real shelf route, without changing the band", async () => {
  const { owedFor } = await import("../src/shelf-state-kernel.ts");
  assert.equal(owedFor({ unknown: "unreadable" }), null);
  assert.equal(owedFor(quiet), null);
  assert.equal(owedFor({ ...quiet, owedCount: 1 }), null);
  const { buildRecordThread, buildReplyRich } = await import("@zettel/marginalia");
  const { registerCommentIsland } = await import("@zettel/island-comment");
  registerCommentIsland();
  const { mkdirSync, mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { serveRoots } = await import("../../butler/src/serve.ts");
  const root = mkdtempSync(join(tmpdir(), "desktop-debt-"));
  const dir = join(root, "note.zettel");
  mkdirSync(join(dir, "txns"), { recursive: true });
  let reading = doc(marker(pid("seed", 0), "paragraph"), text(pid("seed", 1), "body"));
  const alloc = createAllocator("agent/test");
  const thread = buildRecordThread(reading, alloc.agent, alloc);
  reading = apply(reading, thread.txn);
  reading = apply(reading, buildReplyRich(reading, alloc.agent, alloc, thread.handle, [{ text: "@julian please", spans: [] }]));
  writeFileSync(join(dir, "base.json"), serialize(reading));
  const server = serveRoots(() => ({ kind: "ok", roots: [root] }));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as import("node:net").AddressInfo).port}`;
  const abort = new AbortController();
  try {
    await fetch(`${origin}/note/events?as=julian`, { signal: abort.signal });
    const res = await fetch(`${origin}/.shelf/state?as=julian`);
    const body = await res.json() as { states: import("../src/shelf-state-kernel.ts").ShelfRecordState[] };
    assert.equal(body.states[0]?.reason.rule, "here");
    assert.equal(body.states[0]?.waiting, false);
    assert.deepEqual(body.states[0]?.owed, { count: 1, counterpart: "agent/test" });
  } finally {
    abort.abort();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(root, { recursive: true, force: true });
  }
});
