import { test } from "node:test";
import assert from "node:assert/strict";
import { serialize } from "@zettel/model";
import { registerCommentIsland } from "@zettel/island-comment";
import { Client } from "../src/client-core.ts";
import { loadDoc, type TxnFile } from "../src/doc-dir.ts";
import { importMarkdown } from "../../md-import/src/import.ts";

// Pin 2 (the transition's own gate): the new Store-driven Client must converge BIT-IDENTICAL to the
// oracle — `doc-dir.ts`'s canonical-order replay (`loadDoc`), the mechanism the client used before it
// moved onto the shared core — over RANDOMISED concurrent histories, coincident anchors and undo
// included. Same method the model's `invert` was proved with: drive many pseudo-random interleavings
// and require the two derivations to agree, not just spot cases.
//
// Why this is the load-bearing test of the slice: the model's `apply` is NOT order-free to byte
// identity (two agents inserting at the same offset give "AB" vs "BA"), so a Store that integrated
// peers in ARRIVAL order would silently diverge from `loadDoc`. This asserts the Store's replay
// reproduces the oracle exactly — so the extraction changed the engine, not the bytes.

registerCommentIsland();

// A tiny deterministic PRNG (mulberry32) so any failure reproduces from its seed — no Math.random.
const rng = (seed: number) => () => {
  seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const shuffle = <T>(arr: readonly T[], rand: () => number): T[] => {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j]!, a[i]!]; }
  return a;
};

const base = (): string => importMarkdown("# Shared\n\nThe quick brown fox jumps over the lazy dog. Pack my box.");
const CHARS = "★☆abcXYZ .";

// Drive one randomised concurrent history: `agents` clients each make random local edits against
// THEIR OWN current doc (so offsets are always in range), producing txn files onto a shared wire.
// Deliberately biases inserts toward LOW offsets so different agents collide on coincident anchors —
// the byte-order-sensitive case. Occasionally undoes an agent's own last edit (a broadcast inverse).
const runHistory = (seed: number, steps: number): { baseJson: string; files: TxnFile[] } => {
  const rand = rng(seed);
  const baseJson = base();
  const agents = ["julian", "advisor/cli", "reviewer"];
  const clients = agents.map((a) => new Client(a, baseJson));
  const files: TxnFile[] = [];
  let clock = 1_000_000; // deterministic claimed wall-times, monotone

  for (let i = 0; i < steps; i++) {
    const c = clients[Math.floor(rand() * clients.length)]!;
    const pc = c.positionCount();
    const roll = rand();
    const time = clock++;
    try {
      if (roll < 0.55) {
        // insert, biased to a low offset (>=1 to stay past the leading block marker) to force
        // coincident anchors between agents
        const off = 1 + Math.floor(rand() * rand() * Math.max(1, pc - 1));
        const s = CHARS[Math.floor(rand() * CHARS.length)]!;
        files.push(c.insertText(Math.min(off, pc), s, "test", time));
      } else if (roll < 0.8 && pc > 3) {
        const off = 1 + Math.floor(rand() * (pc - 2));
        files.push(c.deleteRange(off, 1, "test", time));
      } else {
        const u = c.undo("test", time);
        if (u && "file" in u) files.push(u.file);
      }
    } catch {
      // a random offset that produced an empty batch — skip; the history stays valid
    }
  }
  return { baseJson, files };
};

test("PIN 2 oracle differential: Store-driven clients converge bit-identical to loadDoc over randomised concurrent histories", () => {
  for (let seed = 1; seed <= 40; seed++) {
    const { baseJson, files } = runHistory(seed, 24);
    const oracle = serialize(loadDoc(baseJson, files)); // the canonical-replay reference derivation

    // Every fresh reader, integrating the full set in a RANDOM order, must match the oracle exactly.
    for (let r = 0; r < 3; r++) {
      const reader = new Client(`reader-${r}`, baseJson);
      reader.integrate(shuffle(files, rng(seed * 100 + r)));
      assert.equal(reader.digest(), oracle, `seed ${seed}, reader ${r}: Store replay diverged from the loadDoc oracle`);
    }
  }
});

test("PIN 2 oracle differential: active participants (own edits + integration) also match the oracle", () => {
  // Not just fresh readers: an agent that MADE some of the edits locally (through the Store's commit
  // path) and integrated the rest must still land on the same bytes as the pure-replay oracle.
  for (let seed = 101; seed <= 130; seed++) {
    const rand = rng(seed);
    const baseJson = base();
    const agents = ["a", "b"];
    const clients = agents.map((a) => new Client(a, baseJson));
    const files: TxnFile[] = [];
    let clock = 2_000_000;
    for (let i = 0; i < 20; i++) {
      const c = clients[Math.floor(rand() * clients.length)]!;
      const pc = c.positionCount();
      const off = 1 + Math.floor(rand() * rand() * Math.max(1, pc - 1));
      try { files.push(c.insertText(Math.min(off, pc), CHARS[Math.floor(rand() * CHARS.length)]!, "test", clock++)); } catch { /* empty batch */ }
    }
    const oracle = serialize(loadDoc(baseJson, files));
    // each participant integrates everything (its own files dedup by name) → converges to the oracle
    for (const c of clients) { c.integrate(files); assert.equal(c.digest(), oracle, `seed ${seed}: participant diverged from oracle`); }
  }
});
