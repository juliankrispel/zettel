// KEPT measurement instrument (Task 9, Finding 2 fix). Unlike Task 2's `classify-bench.mts`
// (deliberately deleted after use), this one stays in the tree so the next contributor can
// RE-DERIVE `op-corpus.ts`'s admission-standard numbers instead of re-inventing the harness or
// trusting a header comment on faith.
//
// Run from wherever you are actually working:
//   pnpm exec tsx tools/newsprint/web/op-corpus-bench.ts
//
// The record path below is resolved RELATIVE TO THIS FILE, never hardcoded to an absolute
// checkout -- a hardcoded absolute path is exactly what produced Task 9's first wrong header: it
// silently measured the PRIMARY checkout's copy of `docs/roadmap.zettel` (333 txns) while the
// worktree actually being worked in had 272. This repo's standing rule is to quote a replica
// identity with any claim about record state (txn count + digest), because a session once
// published wrong facts from a stale replica -- so this script prints one.
//
// It also registers the comment-thread island type before loading, the same ordering `boot.ts`
// enforces at module top level for the real app. A bare `loadDoc` call (as Task 9's first draft
// used) silently skips comment-thread island ops ("unregistered-island-type") and undercounts
// `fullLength()`. This is the load path the running editor actually uses, not an alternate one
// invented for this script -- there is exactly one right answer to "which load path", and it is
// "the one the app boots with."
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { registerCommentIsland } from "@zettel/island-comment";
import { positionCount, serialize } from "@zettel/model";
import { loadDoc } from "../../collab-proto/src/doc-dir.ts";
import { OP_CORPUS } from "../../../packages/fuzz/src/op-corpus.js";

registerCommentIsland();

const HERE = dirname(fileURLToPath(import.meta.url));
const DIR = join(HERE, "../../../docs/roadmap.zettel");
const TX = join(DIR, "txns");
const walk = (d: string): string[] => readdirSync(d).flatMap((n) => {
  const p = join(d, n);
  return statSync(p).isDirectory() ? walk(p) : p.endsWith(".json") ? [p] : [];
});
const txnFiles = walk(TX).map((p) => ({ name: p.slice(TX.length + 1), json: readFileSync(p, "utf8") }));

const quarantined: string[] = [];
const skipped: string[] = [];
const doc0 = loadDoc(
  readFileSync(join(DIR, "base.json"), "utf8"),
  txnFiles,
  (bad) => { for (const q of bad) quarantined.push(`${q.name}: ${q.reason}`); },
  (skips) => { for (const s of skips) skipped.push(JSON.stringify(s)); },
);

// Same digest formula as `zettel init`'s own replica-identity line (`tools/zettel-cli/src/init.ts`).
const digest = "sha256:" + createHash("sha256").update(serialize(doc0)).digest("hex").slice(0, 16);
console.log(`replica identity: txns=${txnFiles.length} · positions=${positionCount(doc0)} · digest=${digest}`);
console.log(`live=${doc0.store.liveLength()} full=${doc0.store.fullLength()}`);
if (quarantined.length > 0) console.log(`QUARANTINED: ${quarantined.join("; ")}`);
console.log(skipped.length > 0 ? `SKIPPED, even with registerCommentIsland(): ${skipped.join("; ")}` : "SKIPPED: none (registerCommentIsland() applied before load)");

console.log("\nPer-generation live/full deltas, straight from OP_CORPUS's own `steps()` -- not a hand-copy, so this can never drift from what ships:");
for (const member of OP_CORPUS) {
  if (member.pending !== undefined) { console.log(`  ${member.name}: PENDING, not measured`); continue; }
  const steps = member.steps(doc0);
  let prevLive = doc0.store.liveLength();
  let prevFull = doc0.store.fullLength();
  const deltas = steps.map((s, i) => {
    const liveDelta = s.store.liveLength() - prevLive;
    const fullDelta = s.store.fullLength() - prevFull;
    prevLive = s.store.liveLength();
    prevFull = s.store.fullLength();
    return `gen${i + 1}->gen${i + 2}: live ${liveDelta >= 0 ? "+" : ""}${liveDelta}, full ${fullDelta >= 0 ? "+" : ""}${fullDelta}`;
  });
  console.log(`  ${member.name} (${steps.length} generation${steps.length === 1 ? "" : "s"}): ${deltas.join(" | ")}`);
}
