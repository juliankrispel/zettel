// Fixture process for round-trip.test.ts's G-4 gate (a zero-width code span must not hang
// serialize). Run in a CHILD PROCESS with a wall-clock kill timeout, because a synchronous
// infinite loop blocks the whole thread forever — vitest's own per-test timeout races a Promise
// against a timer, and there is no event-loop turn left for that timer to ever fire against a
// tight synchronous `for` loop. This process exits 0 whether serialize() returns OR throws; the
// gate's only job is to prove the process didn't have to be killed.
import { serialize } from "./serialize.ts";
import type { Block } from "./blocks.ts";

const blocks: Block[] = [
  { kind: "paragraph", inline: { text: "", spans: [{ type: "code", from: 0, to: 0 }] } },
];

try {
  serialize(blocks);
} catch {
  // Expected: serialize refuses a zero-width code span rather than hanging on it.
}
process.exit(0);
