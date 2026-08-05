// M3 SCOUT — throwaway prototype runner. NOT product code.
// Run: node_modules/.bin/tsx prototypes/m3-scout/run.ts
//
// Drives the ID-keyed surface + inversion through: (1) a clean-intent battery,
// (2) the Android Gboard composition acid test (reconcile PASS vs naive FAIL),
// (3) autocorrect whole-word replacement. Asserts model materialize == intended.

import { doc, text, marker, pid, materialize, type Doc, type Run, spliceAt, apply, tx } from "@zettel/model";
import { render, surfaceText, projSummary } from "./dom.js";
import { invertIntent, reconcileBlock, dbg, type Intent } from "./inversion.js";

let pass = 0, fail = 0;
const check = (label: string, got: string, want: string) => {
  const ok = got === want;
  ok ? pass++ : fail++;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}`);
  if (!ok) console.log(`        got  ${JSON.stringify(got)}\n        want ${JSON.stringify(want)}`);
};

// Invariant every step must uphold: the surface text (blocks joined by the
// marker-space) equals the model's materialize. If this ever diverges, the
// inversion has corrupted the model relative to what the user sees.
const surfaceMatchesModel = (label: string, d: Doc, surfaceBlocks: { blockId: string; text: string }[]) =>
  check(`${label} [surface==model]`, surfaceBlocks.map((b) => b.text).join(" "), materialize(d));

console.log("\n=== 1. Clean-intent battery (non-composition beforeinput) ===");
{
  // "Say " in a single implicit block.
  let d: Doc = doc(text(pid("u", 0), "Say "));
  let r = invertIntent(d, { type: "insertText", blockId: "$implicit:0", caret: 4, data: "hi" });
  d = r.doc; check(`insertText "hi" (${r.reason})`, materialize(d), "Say hi");

  r = invertIntent(d, { type: "deleteContentBackward", blockId: "$implicit:0", caret: 6 });
  d = r.doc; check(`backspace end (${r.reason})`, materialize(d), "Say h");

  r = invertIntent(d, { type: "deleteContentForward", blockId: "$implicit:0", caret: 0 });
  d = r.doc; check(`forward-delete at 0 (${r.reason})`, materialize(d), "ay h");

  r = invertIntent(d, { type: "insertParagraph", blockId: "$implicit:0", caret: 2 });
  d = r.doc; check(`split @2 (${r.reason})`, materialize(d), "ay  h"); // marker materializes as a space between "ay" and " h"
  check("  split produced 2 blocks", String(render(d).blocks.length), "2");

  // Backspace at start of the SECOND block deletes the marker -> merge back.
  const secondBlockId = render(d).blocks[1]!.blockId;
  r = invertIntent(d, { type: "deleteContentBackward", blockId: secondBlockId, caret: 0 });
  d = r.doc; check(`backspace at block start merges (${r.reason})`, render(d).blocks.length + "", "1");
}

console.log("\n=== 2. Android Gboard composition ACID TEST ===");
// Scenario: caret after "Say ", user composes the word "hello", mid-word
// BACKSPACE to "hell" (the classic corruptor), recomposes to "help", commits.
// INTENDED final text: "Say help".
const gboardSurfaceSequence = [
  "Say h",     // compositionupdate
  "Say he",
  "Say hel",
  "Say hell",
  "Say hello", // word composed
  "Say hell",  // <-- mid-composition BACKSPACE (deletes 'o')
  "Say help",  // <-- recompose: 'l' -> 'p'
];          // then compositionend commits "help"
const INTENDED = "Say help";

// --- 2a. RECONCILE path (diff DOM against model each mutation) ---
{
  console.log("  -- reconcile path (IME-safe) --");
  let d: Doc = doc(text(pid("u", 0), "Say "));
  const surface = render(d);
  const blockId = surface.blocks[0]!.blockId;
  for (const s of gboardSurfaceSequence) {
    surface.blocks[0]!.text = s; // Gboard mutates the DOM text node directly
    const r = reconcileBlock(d, blockId, s);
    d = r.doc;
    console.log(`     DOM=${JSON.stringify(s).padEnd(12)} -> ${r.reason.padEnd(34)} model=${dbg(d)}`);
    surfaceMatchesModel(`     step ${JSON.stringify(s)}`, d, surface.blocks);
  }
  check("ACID (reconcile): model == intended after commit", materialize(d), INTENDED);
  check("  no tombstone corruption in projection", projSummary(d), `$implicit:0:"Say help"`);
  // Prove tombstones retained (deleted 'o' and 'l' still present as dead runs):
  const deadCount = d.runs.filter((x) => x.deleted).length;
  console.log(`     (retained ${deadCount} tombstone run(s) from the mid-word edits)`);
}

// --- 2b. NAIVE intent-trusting path (the documented Android bug) ---
{
  console.log("\n  -- naive path (trust insertCompositionText data as delta) --");
  // On Android, beforeinput during composition is often non-cancelable and its
  // data/targetRanges are unreliable. A naive first-cut Driver-1 that treats each
  // insertCompositionText `data` (the WHOLE composing string) as text to append
  // at the caret double-applies the word. We model that failure.
  let d: Doc = doc(text(pid("u", 0), "Say "));
  const caret = 4;
  const composing = ["h", "he", "hel", "hell", "hello", "hell", "help"];
  let ic = 5000;
  for (const data of composing) {
    // naive: insert whole composing string at caret, never removing prior region
    d = apply(d, tx({ origin: "naive", agent: "bad" }, spliceAt(d, caret + (materialize(d).length - 4), 0, [text(pid("bad", (ic += 20)), data)])));
  }
  console.log(`     naive model = ${dbg(d)}`);
  const corrupted = materialize(d) !== INTENDED;
  check("ACID (naive): model is CORRUPTED (demonstrates the bug)", corrupted ? "corrupted" : "clean", "corrupted");
}

console.log("\n=== 3. Autocorrect whole-word replacement (single DOM mutation) ===");
{
  // Gboard replaces a mis-typed word wholesale on space: "teh" -> "the".
  let d: Doc = doc(text(pid("u", 0), "teh"));
  const surface = render(d);
  const blockId = surface.blocks[0]!.blockId;
  surface.blocks[0]!.text = "the"; // one mutation, whole word swapped
  const r = reconcileBlock(d, blockId, "the");
  d = r.doc;
  check(`autocorrect "teh"->"the" (${r.reason})`, materialize(d), "the");
  surfaceMatchesModel("  autocorrect", d, surface.blocks);
}

console.log("\n=== 4. Composition insert in the MIDDLE of existing text ===");
{
  // Anchor recovery test: insert a composed word between existing words. The
  // block-id + prefix/suffix diff must locate the change without a caret hint.
  let d: Doc = doc(text(pid("u", 0), "go there"));
  const surface = render(d);
  const blockId = surface.blocks[0]!.blockId;
  surface.blocks[0]!.text = "go over there";
  const r = reconcileBlock(d, blockId, "go over there");
  d = r.doc;
  check(`mid-text insert (${r.reason})`, materialize(d), "go over there");
}

console.log("\n=== 5. Genuinely AMBIGUOUS case (documented limitation) ===");
{
  // "aa" -> "a": prefix/suffix diff cannot tell WHICH 'a' the user removed.
  // The resulting TEXT is always correct; only the tombstone/anchor attribution
  // is a guess (here: leftmost survives, rightmost tombstoned). Matters only for
  // collab anchor convergence, not for solo correctness.
  let d: Doc = doc(text(pid("u", 0), "aa"));
  const r = reconcileBlock(d, "$implicit:0", "a");
  d = r.doc;
  check(`"aa"->"a" text is correct (${r.reason})`, materialize(d), "a");
  const deadIds = d.runs.filter((x) => x.deleted).flatMap((x) => (x.kind === "text" ? [x.startId.counter] : []));
  console.log(`     tombstoned counter(s): [${deadIds}] (which 'a' died is a guess; text unaffected)`);
}

console.log(`\n=== RESULT: ${pass} passed, ${fail} failed ===\n`);
process.exit(fail ? 1 : 0);
