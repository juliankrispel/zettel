// Task 3 Step 1 mini-census for `rule` (cmdRule -- index.ts ~1624-1639; Client.rule --
// packages/collaboration/src/client-core.ts:1110; buildQuestionRuling --
// packages/marginalia/src/comments.ts:271-324; test/question-rule.test.ts). See
// characterization-scenarios.ts's own RULE block for the fuller writeup this summarizes; the
// facts below are what Task 11's audit update consumes.
//
//   * door value: "rule" -- a single literal threaded cmdRule -> Client.rule(input, "rule") ->
//     Client#commit(..., "rule"). No door forking (unlike append's markdown/blocks split).
//   * txn count: exactly ONE file per successful rule. `buildQuestionRuling` composes all three
//     acts (chosen on the option, status=decided on the question, a comment thread + mentioning
//     reply summoning the asker) into a single `tx()`; `cmdRule` calls `writeTxn` once.
//     Independently asserted by question-rule.test.ts's own "writes ONE transaction" test.
//   * refusals, by source:
//       - DOOR (requireBodyBlock, index.ts:92, door="rule") -- ordinary "no such handle" /
//         wrong-grain, shared with every other verb's addressing choke.
//       - DOOR (requireQuestionParent, index.ts:122) -- "is not an option of a question — it
//         has no two-hop parent chain (a nested list, then that list's own parent) leading to
//         one. Read 'zettel read <dir> --handles' ..." (either hop missing/dead), and "'s
//         effective parent <question> does not carry a live kind=question mark. Read 'zettel
//         read <dir> --block <question> --marks' ..." (both hops resolve, but the question's own
//         kind claim is absent or was retired).
//       - BUILDER (buildQuestionRuling, comments.ts:280/285/293) -- "not in the same document
//         slot" / "was removed from this record" / "was never seen in this record" -- reached
//         only via a cross-slot (table-cell) path or genuine cross-replica staleness between the
//         door's read and the builder's own re-resolution; out of scope for this harness's
//         sequential CliStep model, so not exercised by any scenario here.
//   * receipt template (success): "ruled <option-handle> → <question-handle> decided, summoned
//     <asker> in thread <thread-handle>" + actingSuffix().
//   * flags: none beyond the `-m <message>` every write verb shares; the option handle
//     (`rest[0]`) is required or `usage()` fires (index.ts:1893).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SCENARIOS } from "./characterization-scenarios.ts";
import { runScenario, compareCaptures, type Capture } from "./characterization-harness.ts";

const VERB = "rule";
const golden: Record<string, Capture> = JSON.parse(readFileSync(new URL(`./fixtures/characterization/${VERB}.json`, import.meta.url), "utf8"));
test(`${VERB} golden has exactly one entry per scenario -- a deleted scenario cannot silently orphan its golden`, () => {
  assert.equal(Object.keys(golden).length, SCENARIOS.filter((x) => x.verb === VERB).length);
});
for (const s of SCENARIOS.filter((x) => x.verb === VERB)) {
  test(`S2-G1/G2/G3 ${VERB}/${s.name} replays byte-identical to the merge-base golden`, () => {
    compareCaptures(golden[s.name]!, runScenario(s), `${VERB}/${s.name}`);
  });
}
