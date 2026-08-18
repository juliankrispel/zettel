import { test } from "node:test";
import assert from "node:assert/strict";
import { doc, marker, pid, serialize, materialize, tx } from "@zettel/model";
import { Client } from "../src/client-core.ts";
import { blockedDeletes } from "../src/liveness-guard.ts";

// One birth marker, so materialize() is easy to reason about: the appended paragraph's marker
// lands at offset 1 and its text begins at offset 2 (client-core-append.test.ts's convention).
const seedBase = () => serialize(doc(marker(pid("julian", 0), "paragraph")));

// The stale-guard: an agent must not MINT a delete that cannot win, only to report it afterwards.
//
// `pidCompare` is agent-first, so the seat names here are load-bearing and not decoration:
// "advisor/claude" sorts BELOW "julian" and can never outrank it at any counter. Swapping them
// makes every test below pass for the wrong reason -- there would be no bar to refuse.

const HIGH = "julian";
const LOW = "advisor/claude";
const TEXT = "the paragraph under test";

/**
 * A record holding one paragraph, optionally carrying HIGH's liveness watermark over it.
 *
 * The watermark is laid the way the field one was: a delete immediately undone. It changes no text
 * -- asserted below, because that invisibility is the whole hazard -- but it leaves every position's
 * liveness register held by HIGH for the life of the record.
 */
const seed = (watermark: boolean): { txns: { name: string; json: string }[]; baseJson: string } => {
  const baseJson = seedBase();
  const c = new Client(HIGH, baseJson, []);
  const files = [c.append(TEXT, "test", 1)];
  if (watermark) {
    files.push(c.deleteRange(2, TEXT.length, "test", 2));
    const undone = c.undo("test", 3);
    if (undone === null || "barrier" in undone) throw new Error("fixture: the delete must be undoable");
    files.push(undone.file);
    assert.match(materialize(c.doc), new RegExp(TEXT), "the watermark must leave the text alone");
  }
  return { baseJson, txns: files.map((f) => ({ name: f.name, json: f.json })) };
};

test("a delete that cannot win is REFUSED at build time, not minted and reported", () => {
  const { baseJson, txns } = seed(true);
  const low = new Client(LOW, baseJson, txns);
  assert.throws(
    () => low.deleteRange(2, TEXT.length, "remove", 10),
    (e: Error) => {
      assert.match(e.message, /liveness stamp held by julian, which outranks this seat/);
      assert.match(e.message, /cannot succeed at any counter/, "must say retrying is futile");
      assert.match(e.message, /Ask julian to clear the stamp, or re-run from a seat that outranks it/);
      assert.match(e.message, /Nothing was written\./);
      return true;
    },
  );
});

test("the refusal is WHOLE-WRITE: a refused delete mints nothing and consumes no counters", () => {
  // The property that makes this a guard rather than a warning. If the refusal fired after the
  // Store had integrated the transaction, the client would be carrying a local edit it then
  // claimed not to have written -- and the next write would be numbered as though it had.
  const { baseJson, txns } = seed(true);
  const low = new Client(LOW, baseJson, txns);
  const before = { text: materialize(low.doc), files: low.files().length };

  assert.throws(() => low.deleteRange(2, TEXT.length, "remove", 10));

  assert.equal(materialize(low.doc), before.text, "the doc must be untouched by a refused write");
  assert.equal(low.files().length, before.files, "no txn file may be produced");

  // And the seat is still fully usable afterwards -- a refusal must not poison the allocator. The
  // insert lands at counter 0, proving the refused delete consumed none.
  const next = low.insertText(2, "ok ", "append", 11);
  assert.match(next.name, /^advisor\/claude\.0(-\d+)?\.json$/, `refused write consumed a counter: ${next.name}`);
  assert.match(materialize(low.doc), /ok the paragraph under test/);
});

test("no watermark: the very same delete from the very same seat is allowed through", () => {
  // The single-variable control. Identical seat, identical range, identical verb -- only the
  // watermark differs. Without this, a guard that refused EVERY delete would pass the tests above.
  const { baseJson, txns } = seed(false);
  const low = new Client(LOW, baseJson, txns);
  const file = low.deleteRange(2, TEXT.length, "remove", 10);
  assert.ok(file.name.startsWith(`${LOW}.`));
  assert.doesNotMatch(materialize(low.doc), new RegExp(TEXT), "the delete really landed");
});

test("the holder can always clear its own stamp -- same agent falls through to the counter", () => {
  // Remedy one from the refusal message, exercised rather than asserted. This is what makes the
  // guard survivable: the seat that laid the watermark is never blocked by it.
  const { baseJson, txns } = seed(true);
  const high = new Client(HIGH, baseJson, txns);
  high.deleteRange(2, TEXT.length, "remove", 10);
  assert.doesNotMatch(materialize(high.doc), new RegExp(TEXT), "julian clears julian's own stamp");
});

test("a seat that outranks the holder is allowed through -- remedy two, exercised", () => {
  const { baseJson, txns } = seed(true);
  const above = new Client("zz/repair", baseJson, txns);
  above.deleteRange(2, TEXT.length, "remove", 10);
  assert.doesNotMatch(materialize(above.doc), new RegExp(TEXT));
});

test("the guard's SEAM: commit()-based doors are covered, commitLocal deliberately is not", () => {
  // Pinned so the boundary reads as a decision rather than an oversight, and so nobody widens it
  // by accident. `commit()` is the sneakernet/CLI builder -- every zettel write verb routes through
  // it, and refusing there costs a non-zero exit on a command that wrote nothing. `commitLocal` is
  // the live editor's keystroke path (newsprint's commit-scheduler), which hands over an
  // already-built transaction and integrates it via applyExternal; throwing there would abort a
  // keypress mid-flight and lose the user's typing, which is a worse failure than the one being
  // prevented. What that path gets instead is the ORACLE (below): it announces the divergence
  // rather than blocking it.
  //
  // THE OLD JUSTIFICATION FOR LEAVING IT UNGUARDED HAS AN EXPIRY DATE, AND IT IS THIS REPO'S SEAT
  // GRAMMAR. "The editor's seat is the human one, so it is never blocked" holds only while human
  // seats are bare and agent seats are namespaced, as they are here. It fails in both directions
  // elsewhere, and the failures are not hypothetical:
  //   * PERSON-FIRST grammar (the zettels repo): "julian" < "julian/claude-advisor", so a human's
  //     own browser deletes lose to stamps HIS OWN AGENT laid. Every human sorts below their own
  //     agents -- "nik" < "nik/claude" too.
  //   * TWO HUMANS: "julian" < "nik", so one human's browser is barred by the other's stamps --
  //     silently, on the one surface with no refusal.
  // That is why the oracle exists rather than a comment promising the case cannot arise.
  //
  // If this path ever needs the REFUSAL too, it needs a refusal surface first (a way to decline a
  // keystroke visibly), not a throw. Tracked in docs/mark-lww-atemporality-finding.md.
  const { baseJson, txns } = seed(true);
  const low = new Client(LOW, baseJson, txns);
  assert.throws(() => low.deleteRange(2, TEXT.length, "remove", 10), /liveness stamp held by julian/);

  const built = low.doc; // untouched by the refusal above
  assert.match(materialize(built), new RegExp(TEXT));

  // The same unwinnable delete, handed to commitLocal as a pre-built transaction, is NOT refused.
  const viaLocal = new Client(LOW, baseJson, txns);
  const ids = Array.from({ length: TEXT.length }, (_, i) => pid("julian", 2 + i));
  const file = viaLocal.commitLocal(
    tx({ origin: "delete", agent: LOW }, { op: "splice", deleteIds: ids, livenessId: pid(LOW, 0) }),
    "editor/commit", 12,
  );
  assert.ok(file.name.startsWith(`${LOW}.`), "commitLocal is outside the guard, by design");
});

// ── The editor's half: an ORACLE on commitLocal, because typing cannot afford a refusal ───────

const unwinnableLocalDelete = (seat: string) =>
  tx({ origin: "delete", agent: seat },
    { op: "splice", deleteIds: Array.from({ length: TEXT.length }, (_, i) => pid("julian", 2 + i)), livenessId: pid(seat, 0) });

test("commitLocal ANNOUNCES a delete that did not take, and still lands the edit", () => {
  const { baseJson, txns } = seed(true);
  const c = new Client(LOW, baseJson, txns);
  const heard: { count: number; seats: string[] }[] = [];
  c.onLostDeletes((lost) => heard.push({ count: lost.length, seats: [...new Set(lost.map((l) => l.heldBy))] }));

  const file = c.commitLocal(unwinnableLocalDelete(LOW), "editor/commit", 12);

  assert.equal(heard.length, 1, "exactly one announcement for one diverging commit");
  assert.equal(heard[0]!.count, TEXT.length, "every lost position is reported");
  assert.deepEqual(heard[0]!.seats, ["julian"]);
  // NOT a refusal: the write landed, because on this path refusing would lose the keystroke.
  assert.ok(file.name.startsWith(`${LOW}.`));
  assert.match(materialize(c.doc), new RegExp(TEXT), "and the text really did survive -- that is the news");
});

test("commitLocal stays SILENT when the deletes take, so the notice is a signal not a heartbeat", () => {
  const { baseJson, txns } = seed(false); // no watermark: the deletes win
  const c = new Client(LOW, baseJson, txns);
  let fired = 0;
  c.onLostDeletes(() => { fired += 1; });
  c.commitLocal(unwinnableLocalDelete(LOW), "editor/commit", 12);
  assert.equal(fired, 0, "a clean local commit must not raise a banner");
  assert.doesNotMatch(materialize(c.doc), new RegExp(TEXT));
});

test("a throwing listener cannot unwrite an edit that already landed", () => {
  // The write is integrated before the listener runs, so a broken notifier must not be able to
  // turn a successful keystroke into an exception in the editor's commit path.
  const { baseJson, txns } = seed(true);
  const c = new Client(LOW, baseJson, txns);
  // COUNTED, not just installed. Without this the test passes when the listener is never called
  // at all -- proved by mutation: silencing the notifier left this green while it was supposedly
  // guarding the notifier's failure mode. The throw is only interesting if it actually happened.
  let calls = 0;
  c.onLostDeletes(() => { calls += 1; throw new Error("the host's banner blew up"); });
  const file = c.commitLocal(unwinnableLocalDelete(LOW), "editor/commit", 12);
  assert.equal(calls, 1, "the listener must have run and thrown for this test to mean anything");
  assert.ok(file.name.startsWith(`${LOW}.`), "the file is still produced");
  assert.equal(c.files().length, txns.length + 1, "and still on the wire");
});

test("the oracle's cost does not scale with how much is deleted: ONE pass, whatever the delete size", () => {
  // The reason `claimsFor` scans once instead of once per id. This runs on every keystroke commit
  // now, and a per-id walk would make a 400-position paste-delete do 400 full traversals of the
  // document per keypress.
  //
  // COUNTED, NOT TIMED. The first version of this pin was a stopwatch -- delete 2 positions, delete
  // 400, assert the second was not ~200x slower. It passed idle and FAILED under the load of the
  // full suite (load avg ~7), which is the signature of a timing assertion, not of a regression:
  // green on an idle machine is worthless evidence either way. Loosening the threshold would have
  // bought silence, not coverage. `runs()` is the honest instrument -- the single-pass shape calls
  // it exactly ONCE regardless of how many ids are deleted, and a per-id walk calls it once per id,
  // so counting calls discriminates the two exactly, deterministically, and at any load.
  const baseJson = seedBase();
  const big = new Client(HIGH, baseJson, []);
  const files = [big.append("x".repeat(400), "test", 1)];
  const c = new Client(LOW, baseJson, files.map((f) => ({ name: f.name, json: f.json })));

  // A plain wrapper, not a Proxy: `runs` is a read-only non-configurable own property on the real
  // store, so a Proxy `get` trap is required to hand back the actual value and cannot substitute.
  // `blockedDeletes` reads nothing but `runs`, so delegating the rest by spread is enough here.
  let passes = 0;
  const real = c.doc.store;
  const counting = {
    ...c.doc,
    store: { ...real, runs: () => { passes += 1; return real.runs(); } } as typeof real,
  };
  const bid = (n: number) => tx({ origin: "delete", agent: LOW },
    { op: "splice", deleteIds: Array.from({ length: n }, (_, i) => pid("julian", 2 + i)), livenessId: pid(LOW, 0) });

  passes = 0;
  blockedDeletes(counting, bid(2));
  assert.equal(passes, 1, "two deleted positions must cost exactly one traversal");

  passes = 0;
  blockedDeletes(counting, bid(400));
  assert.equal(passes, 1, "and 200x the deletes must still cost exactly one -- not 400 traversals");
});

test("a position already dead under the holder's stamp does not block a re-delete", () => {
  // Ordinary convergent traffic, and the case a naive guard gets wrong. HIGH deletes and does NOT
  // undo, so the span is dead and stamped by HIGH. A LOW write whose range covers those tombstones
  // is not failing at anything -- it wanted them gone and they are gone. Refusing here would make
  // any revise over a span containing someone else's tombstones impossible.
  const baseJson = seedBase();
  const high = new Client(HIGH, baseJson, []);
  const files = [high.append(TEXT, "test", 1), high.deleteRange(2, 4, "test", 2)];
  const low = new Client(LOW, baseJson, files.map((f) => ({ name: f.name, json: f.json })));
  const file = low.deleteRange(2, TEXT.length - 4, "remove", 10);
  assert.ok(file.name.startsWith(`${LOW}.`), "a re-delete over dead-and-stamped positions is allowed");
});
