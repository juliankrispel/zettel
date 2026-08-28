import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { serialize, doc, marker, text, pid, materialize, offsetOf, positionIdAt, tx, addMark, type Doc } from "@zettel/model";
import { Client } from "../src/client-core.ts";
import { registerCommentIsland } from "@zettel/island-comment";

registerCommentIsland();

// TASK 1 GATE (homepage-record-followups.md "URGENT — id allocation"). After a reload the client
// must re-derive its next counter from the txn envelopes' RANGE TOKENS — the append-only filing
// system, the authoritative ledger of every counter a batch consumed — NEVER from a walk of the
// replayed doc. A doc walk is a lossy reconstruction: it cannot see a splice's `livenessId` (a
// liveness-register id on a tombstone, not a run/markOp/prop) nor register-claim ids, so after a
// reload it undercounts and the next edit re-mints a counter an earlier op already spent. That is
// how (julian,376)/(julian,458) got sold twice in the flagship record. The fix is measured here at
// the ledger: across an edit → reload → reallocate → edit cycle over ALL op kinds, no agent ever
// consumes the same counter in two txns (equivalently: no two of its append-only txn filenames
// overlap), and the live doc's offset indexes never see a duplicate id.

const seed = (): string => serialize(doc(
  marker(pid("import/md", 0), "paragraph"), text(pid("import/md", 1), "The quick brown fox jumps"),
  marker(pid("import/md", 100), "paragraph"), text(pid("import/md", 101), "over the lazy dog again"),
));

// A reload = a brand-new process/session: the SAME agent, rebuilt from ONLY the emitted txn files
// (exactly the CLI/browser reload path — Client's constructor replays them as external).
const reload = (c: Client): Client => new Client(c.agent, seed(), c.files());

// Parse a txn filename `<agent>.<from>-<to>.json` (or `<agent>.<n>.json`) into the counter span the
// batch consumed. This is the range token — the ledger entry the allocator must derive from.
const spanOf = (name: string): { agent: string; from: number; to: number } => {
  const m = /^(.+)\.(\d+)(?:-(\d+))?\.json$/.exec(name);
  assert.ok(m, `unparseable txn filename: ${name}`);
  const from = Number(m![2]);
  return { agent: m![1], from, to: m![3] === undefined ? from : Number(m![3]) };
};

// The core invariant: across every emitted txn file, no agent consumes any counter twice (no two of
// its range tokens overlap). A double-sell shows up here as an overlap; a well-behaved allocator
// keeps every agent's spans strictly disjoint and increasing.
const assertNoDoubleSell = (files: readonly { name: string }[]): void => {
  const byAgent = new Map<string, { from: number; to: number; name: string }[]>();
  for (const f of files) {
    const s = spanOf(f.name);
    (byAgent.get(s.agent) ?? byAgent.set(s.agent, []).get(s.agent)!).push({ ...s, name: f.name });
  }
  for (const [agent, spans] of byAgent) {
    spans.sort((a, b) => a.from - b.from);
    for (let i = 1; i < spans.length; i++) {
      assert.ok(
        spans[i]!.from > spans[i - 1]!.to,
        `agent ${agent} sold a counter twice: ${spans[i - 1]!.name} (…${spans[i - 1]!.to}) overlaps ${spans[i]!.name} (${spans[i]!.from}…)`,
      );
    }
  }
};

// 0 iff the live doc holds no duplicate position ids (offsetOf∘positionIdAt round-trips for every
// offset) — the semantic backstop to the ledger check.
const roundTripFailures = (d: Doc): number => {
  const n = materialize(d).length;
  let bad = 0;
  for (let o = 0; o < n; o++) if (offsetOf(d, positionIdAt(d, o)) !== o) bad++;
  return bad;
};

// ---- minimal deterministic repro: a livenessId is invisible to the doc walk -------------------

test("reload after a delete does not re-sell the tombstone's livenessId counter", () => {
  // julian's very first op is a DELETE of import/md text: it mints only a `livenessId` (counter 0),
  // which lives in a liveness register, not in any run/markOp/prop. A doc walk sees NOTHING under
  // julian and restarts him at 0; deriving from the range token (`julian.0.json`) sees the spent
  // counter and moves to 1.
  const c1 = new Client("julian", seed());
  const del1 = c1.deleteRange(4, 6, "test", 1_785_000_000_001); // delete "quick " -> livenessId counter 0
  const c2 = reload(c1);
  const del2 = c2.deleteRange(4, 4, "test", 1_785_000_000_002); // next delete must NOT reuse counter 0
  assert.notEqual(del2.name, del1.name, "reloaded delete re-sold the livenessId counter (filename collision)");
  assertNoDoubleSell(c2.files());
});

test("reload after a mark does not re-sell the markOp counter, and marks survive replay", () => {
  const c1 = new Client("julian", seed());
  const mk = c1.edit((d, alloc) => tx({ origin: "mark", agent: "julian" }, addMark(d, 4, 9, "strong", alloc.alloc(1)[0]!)), "test", 1_785_000_000_010);
  const c2 = reload(c1);
  const nextEdit = c2.insertText(0, "!", "test", 1_785_000_000_011);
  assert.notEqual(nextEdit.name, mk.name);
  assertNoDoubleSell(c2.files());
});

// ---- the reload-storm fuzz across all op kinds -------------------------------------------------

type OpKind = "insert" | "delete" | "replace" | "mark" | "comment" | "reply" | "resolve" | "react" | "undo" | "redo" | "reload";

// Drive a random script of ops against a live Client, injecting reloads. Each op is applied only if
// valid against the CURRENT state (offsets clamped, register ops need an open handle) so the fuzz
// always produces a well-formed history. Returns the final client (whose files() is the full ledger)
// plus the live doc for the semantic check.
const runScenario = (script: readonly { kind: OpKind; a: number; b: number; flag: boolean }[]): Client => {
  let c = new Client("julian", seed());
  const handles: string[] = [];
  let t = 1_785_000_100_000;
  const len = () => materialize(c.doc).length;
  const clamp = (x: number, hi: number) => hi <= 0 ? 0 : ((x % (hi + 1)) + hi + 1) % (hi + 1);
  for (const step of script) {
    const time = t++;
    try {
      switch (step.kind) {
        case "insert": c.insertText(clamp(step.a, len()), "abc".slice(0, 1 + (step.b % 3)), "test", time); break;
        case "delete": { const n = len(); if (n < 2) break; const from = clamp(step.a, n - 2); c.deleteRange(from, 1 + (step.b % Math.max(1, n - from - 1)), "test", time); break; }
        case "replace": { const m = materialize(c.doc); const from = clamp(step.a, Math.max(0, m.length - 3)); const old = m.slice(from, from + 1 + (step.b % 3)); c.replaceBlockText(from, old, old + "Z", "test", time); break; }
        case "mark": { const n = len(); if (n < 2) break; const from = clamp(step.a, n - 2); const to = from + 1 + (step.b % Math.max(1, n - from - 1)); c.edit((d, alloc) => tx({ origin: "mark", agent: "julian" }, addMark(d, from, to, step.flag ? "strong" : "em", alloc.alloc(1)[0]!)), "test", time); break; }
        case "comment": { const n = len(); if (n < 2) break; const from = clamp(step.a, n - 2); const to = from + 1 + (step.b % Math.max(1, n - from - 1)); handles.push(c.comment(from, to, "test", time).handle); break; }
        case "reply": { if (!handles.length) break; c.replyMarkdown(handles[step.a % handles.length]!, "reply body text", "test", time); break; }
        case "resolve": { if (!handles.length) break; c.resolve(handles[step.a % handles.length]!, "test", time); break; }
        case "react": { if (!handles.length) break; const h = handles[step.a % handles.length]!; c.react(h, h, step.flag ? "👍" : "🎉", step.b % 2 === 0, "test", time); break; }
        case "undo": c.undo("test", time); break;
        case "redo": c.redo("test", time); break;
        case "reload": c = reload(c); break;
      }
    } catch { /* an op that can't legally apply against this state is skipped, not a gate failure */ }
  }
  return c;
};

test("reload-storm fuzz: an edit→reload→reallocate→edit cycle over all op kinds never sells an id twice", () => {
  const opKind = fc.constantFrom<OpKind>("insert", "delete", "replace", "mark", "comment", "reply", "resolve", "react", "undo", "redo", "reload");
  const stepArb = fc.record({ kind: opKind, a: fc.integer({ min: 0, max: 40 }), b: fc.integer({ min: 0, max: 40 }), flag: fc.boolean() });
  fc.assert(
    fc.property(fc.array(stepArb, { minLength: 6, maxLength: 60 }), (script) => {
      // guarantee at least one reload with edits on both sides so every run exercises the cycle
      const withReloads = [...script, { kind: "reload" as const, a: 0, b: 0, flag: false }, { kind: "insert" as const, a: 3, b: 2, flag: false }, { kind: "delete" as const, a: 1, b: 0, flag: false }];
      const c = runScenario(withReloads);
      assertNoDoubleSell(c.files());
      assert.equal(roundTripFailures(c.doc), 0, "live doc holds a duplicate position id");
    }),
    { numRuns: 300 },
  );
});
