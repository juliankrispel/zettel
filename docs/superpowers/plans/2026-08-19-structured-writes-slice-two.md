# Structured Writes Slice Two Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Twelve CLI write paths join the canonical-builder discipline with ZERO behaviour
change, held by merge-base characterization goldens — per
`docs/superpowers/specs/2026-08-19-structured-writes-slice-two-design.md` (APPROVED, incl.
§10's three pins).

**Architecture:** A characterization harness records golden captures (stdout, stderr, exit
code, normalized txn bytes, door stamps) for ~50 scenarios across twelve verbs **at the merge
base, before any migration commit exists** (ruling requirement, true by task ordering). Each
verb's row then lands as gate work (Classes A/B: affirm + mutation-gate existing choke points)
or one code move (Class C: `init` → `Client.birth`), replayed byte-identical against the
goldens after every change. De-duplications are separate commits (Pin 2); normalizers account
for what they strip (Pin 1).

**Tech Stack:** TypeScript strict; node's native test runner for `tools/zettel-cli`
(`node --import tsx --test`); no new dependencies; no vitest anywhere in this slice.

## Global Constraints

- **Read the spec before Task 1.** Cited as §N; gates S2-G1…S2-G6 (§5); pins per §10.
- **ZERO behaviour change (spec §0).** Same refusal conditions and texts, same receipts
  (stdout AND stderr AND exit codes), same `meta.door`, same txn shapes and file sets. **Any
  delta discovered is a stop-and-report with its own board row — never a drive-by fix, even
  when the old behaviour looks wrong.** The five §6 findings are already frozen bug-for-bug;
  do not fix them in any migration commit.
- **Byte-identity is the comparison class for all twelve rows** (§4.4). The id-substitution
  normalizer is a documented downgrade needing a written why in the row's gate file; needing
  it unexpectedly is itself a stop-and-report.
- **Exactly two normalizations, accounted (Pin 1, §4.3):** `meta.time` strip and the
  staleness-warning strip, each counting what it removed per scenario, counts asserted on
  replay. Nothing else is ever normalized; a scenario whose output varies for another reason
  is authored wrong (see Task 2's path rule), not normalized harder.
- **Pin 2 (§6.4):** every de-duplication lands as its own commit, never inside a row's
  migration commit.
- **Fixtures only — no live record touched.** Goldens and board rows commit in their own
  `fixtures:`/`docs:` commits; never `git add -A`; stage explicit paths.
- **Worktree discipline:** all work in `.worktrees/sw-slice-two-spec` (branch
  `cc/structured-writes-slice-two-spec`, which carries the approved spec and this plan).
  Never any `pnpm` verb in the worktree; mirror `node_modules` additively; verify with
  `realpath` that packages under test resolve inside the worktree. Create nothing with a
  relative `git worktree add` — path resolves against the shell's persisted cwd (this exact
  ambush cost a relocate on 2026-08-19).
- **Run commands with `;` or `git -C`, never `cd X && cmd`** (nvm-wrapped `cd` exits 1).
- **Prove every gate red first, at gate granularity;** mutations restored from pristine
  (`git checkout -- <file>`), anchor text asserted (`grep -c`) before any substitution; no
  bulk substitution on fresh test files.
- **Plan snippets are starting points; the golden capture is the oracle.** Where a snippet
  guesses an output string, the recorder's capture at Task 3 corrects it — never the reverse.
- **Baselines measured at Task 1**, greens are counts against them.
- **Version: PATCH (spec §8),** bump + CHANGELOG entry in Task 12, same commit as the audit
  update — nothing lands under the previous version's name.
- **Signature stability for the parked branches plan (§7):** `buildReplyRich`,
  `Client.replyMarkdown`, `Client.replyBlocks` keep their shapes; only line numbers may move.

---

### Task 1: Baselines, environment, the five board rows

**Files:**
- Modify: `docs/task-board.md` (five new rows, next free numbers)

**Interfaces:**
- Produces: the recorded baseline block appended to this plan under `## Baselines (measured)`;
  the five board-row numbers, recorded there too (later tasks cite them in comments).

- [ ] **Step 1: Mirror node_modules additively; verify**

```bash
ls /Users/juliankrispel/projects/zettel/.worktrees/sw-slice-two-spec/node_modules 2>/dev/null || \
  ln -s /Users/juliankrispel/projects/zettel/node_modules \
        /Users/juliankrispel/projects/zettel/.worktrees/sw-slice-two-spec/node_modules
realpath /Users/juliankrispel/projects/zettel/.worktrees/sw-slice-two-spec/tools/zettel-cli/node_modules 2>/dev/null || \
  ln -s /Users/juliankrispel/projects/zettel/tools/zettel-cli/node_modules \
        /Users/juliankrispel/projects/zettel/.worktrees/sw-slice-two-spec/tools/zettel-cli/node_modules
```
This slice edits only `tools/zettel-cli`, `tools/collab-proto`, and docs — those two links
suffice; add sibling links the same way if a run reports `ERR_MODULE_NOT_FOUND`. (The
`@zettel/*` deps of zettel-cli resolve through the primary's store to SOURCE paths inside the
primary — acceptable here because packages/* is untouched by this slice and identical across
trees; the char gates rerun in the primary after merge regardless, Task 12.)

- [ ] **Step 2: Record merge-base baselines (counts, not colors)**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/sw-slice-two-spec/tools/zettel-cli; node --import tsx --test test/*.test.ts 2>&1 | tail -5
cd /Users/juliankrispel/projects/zettel/.worktrees/sw-slice-two-spec; node scripts/typecheck-all.mjs 2>&1 | tail -8
node_modules/.bin/vitest run packages/marginalia 2>&1 | tail -3
```
Append counts (and pre-existing typecheck debt, which is not yours to fix or hide) to this
plan under `## Baselines (measured)`.

- [ ] **Step 3: File the five board rows** (spec §6, verbatim intent; ruling requirement).
  Append to `docs/task-board.md` at the next free numbers, matching the board's column format
  (`| N | description | deps | pointers | claimant | status |`), one row each:

1. **`zettel image` bypasses `imageMarkdown`'s sanitizer** — alt containing `]` or newline
   reaches the record unescaped; `Client.appendImage`/`insertImage` dead from the CLI
   (`image.ts:24` vs `client-core.ts:496-499`). Frozen bug-for-bug by slice two's S2-G1/G2;
   fix separately.
2. **`remove` is not whole-write across multiple handles** — liveness guard refuses mid-loop
   leaving earlier deletes durable (`index.ts:866-877`). Frozen; decide build-then-write like
   `reply`'s beats.
3. **`"zettel append: empty markdown"` duplicated** (`append.ts:90` + `client-core.ts:744`,
   two conditions one string; near-dup `"zettel revise: empty markdown"` `client-core.ts:963`).
   Frozen; decide the collapse.
4. **Duplicated/near-dup receipt templates** — `printInteractionReceipt` vs `cmdSettle`
   (`index.ts:496/:989`, texts DIFFER by one word so NOT extractable under slice two's Q2
   guard); wording unification is this row's decision.
5. **Builder refusal texts name the wrong verb through some doors** — `zettel append:` via
   `image`, `reply:` via `answer`/`comment`; `commit`'s `door.split("/")[0]` precedent
   (`client-core.ts:678`) is the shape a fix would take. Frozen.

- [ ] **Step 4: Commit**

```bash
git -C /Users/juliankrispel/projects/zettel/.worktrees/sw-slice-two-spec add docs/task-board.md
git -C /Users/juliankrispel/projects/zettel/.worktrees/sw-slice-two-spec commit -m "docs(board): five rows pre-filed from slice-two spec 6 -- frozen defects, fixes land separately"
```

---

### Task 2: The characterization harness — scenarios, normalizer with accounting, recorder

**Files:**
- Create: `tools/zettel-cli/test/characterization-scenarios.ts` (scenario definitions — the
  single source both recorder and replay gates consume)
- Create: `tools/zettel-cli/test/characterization-harness.ts` (run + normalize + compare)
- Create: `tools/zettel-cli/test/record-characterization.ts` (the recorder, run by hand in
  Task 3; NOT matched by the `test/*.test.ts` glob)
- Test: `tools/zettel-cli/test/characterization-harness.test.ts` (the normalizer's own gates)

**Interfaces:**
- Produces (exact, later tasks depend on these):

```ts
// characterization-scenarios.ts
export interface CliStep {
  readonly args: readonly string[];   // argv after the binary; record dir paths RELATIVE
  readonly seat: string;              // ZETTEL_AGENT for this step
  readonly input?: string;            // stdin
  readonly files?: Readonly<Record<string, string>>; // path→base64, written under cwd before the step
}
export interface Scenario {
  readonly verb: string;              // "image" | "init" | ... | "rule"
  readonly name: string;              // unique per verb
  readonly seed: readonly CliStep[];  // unmeasured setup steps
  readonly act: CliStep;              // THE measured invocation
  readonly expectedDoors: readonly string[]; // meta.door per txn the act writes, in write order
}
export const SCENARIOS: readonly Scenario[];

// characterization-harness.ts
export interface Capture {
  readonly stdout: string;
  readonly stderr: string;            // after the staleness strip
  readonly exit: number;
  readonly txns: readonly { readonly name: string; readonly body: string }[]; // act's new files, sorted by name; body = canonical JSON with meta.time removed
  readonly doors: readonly string[];  // meta.door per txn, write order (from envelope seq)
  readonly normalized: { readonly times: number; readonly stalenessLines: number }; // Pin 1
}
export const runScenario = (s: Scenario): Capture;
export const compareCaptures = (golden: Capture, replay: Capture, label: string): void; // assert.deepEqual fields, INCLUDING normalized counts
```

- [ ] **Step 1: Write the normalizer's failing gates** — Pin 1 is a gate before it is code:

```ts
// characterization-harness.test.ts (node --import tsx --test)
import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeStderr, normalizeTxnBody } from "./characterization-harness.ts";

test("Pin 1: staleness strip is anchored tight and COUNTS", () => {
  const noisy = "zettel: this binary is 1 commit behind on tools/ and packages/\n" +
    "zettel: running deadbeef, checkout /x is at cafef00d. Reinstall before trusting --help or verifying a fix.\n" +
    "real refusal line\n";
  const { text, stripped } = normalizeStderr(noisy);
  assert.equal(text, "real refusal line\n");
  assert.equal(stripped, 2);
});

test("Pin 1: a line merely CONTAINING the phrase is NOT stripped (anchor, not contains)", () => {
  const { text, stripped } = normalizeStderr("refused: zettel: this binary is fine\n");
  assert.equal(stripped, 0);
  assert.ok(text.includes("this binary is fine"));
});

test("Pin 1: meta.time strip counts occurrences and touches nothing else", () => {
  const body = JSON.stringify({ agent: "a", meta: { door: "reply", time: 123, message: "m" }, ops: [] });
  const { body: out, times } = normalizeTxnBody(body);
  assert.equal(times, 1);
  const parsed = JSON.parse(out);
  assert.equal(parsed.meta.time, undefined);
  assert.equal(parsed.meta.door, "reply");
  assert.equal(parsed.meta.message, "m");
});

test("Pin 1: compareCaptures REDS when replay strips a different count than the golden", () => {
  // golden stripped 2 staleness lines; a replay stripping 3 must fail even if text matches
  // (construct two Capture literals differing only in normalized.stalenessLines and assert
  // compareCaptures throws)
});

test("path hygiene: a capture containing its scenario temp root refuses at record time", () => {
  // runScenario must throw "characterization: capture leaks the temp root" when any stream
  // or txn body contains the mkdtemp root — scenarios are authored with RELATIVE record
  // paths precisely so captures are location-independent; a leak is an authoring bug and
  // must be loud HERE, not a mystery diff at replay.
});
```

- [ ] **Step 2: Run to verify failure** (module not found):

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/sw-slice-two-spec/tools/zettel-cli
node --import tsx --test test/characterization-harness.test.ts
```

- [ ] **Step 3: Implement the harness.** Mechanics, all proven idioms from
  `builder-is-the-only-refuser.test.ts` / `doors-converge.test.ts`:
  - `runScenario`: `mkdtempSync` a root; write `files`; run each step via
    `execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args], { cwd: root, env: { ...process.env, ZETTEL_AGENT: step.seat }, stdio: "pipe" })`
    with refusals caught (non-zero exit captured, not thrown). Record the `txns/` listing
    before and after the `act`; the capture's `txns` are the NEW files only, `doors` read from
    each new envelope's `meta.door` ordered by envelope `seq`.
  - `normalizeStderr`: strip only lines matching `/^zettel: this binary is /` and
    `/^zettel: running [0-9a-f]+, checkout /` (anchored `^`), returning the count.
  - `normalizeTxnBody`: `JSON.parse`, delete `meta.time` when present (count), re-serialize
    with `JSON.stringify` (stable for parse-then-stringify of the same producer).
  - `compareCaptures`: `assert.deepEqual` on every field including `normalized` — the Pin 1
    accounting assertion.
  - The temp-root leak check runs inside `runScenario` on every capture, record and replay.

- [ ] **Step 4: Author `SCENARIOS` — the corpus, ~50 scenarios across twelve verbs.** Success
  cases cover every receipt branch in the spec's §3 table; refusal cases cover every door-level
  and choke-point refusal named there. The list (scenario names; argv is mechanical from the
  verb's usage line; seats are `julian` unless named):

  - `image` (5): `success-basic` (1×1 PNG via `files`, alt given), `success-after-handle`,
    `refuse-file-not-found`, `refuse-bad-format` (a `.txt`), `refuse-before-and-after`.
  - `init` (4): `success-fresh`, `success-name-corrected` (typed without `.zettel` → the
    `named :` line), `refuse-dir-not-empty`, `refuse-double-suffix`.
  - `comment` (5): `success-with-text` (2 txns, both doors `comment`), `success-no-text`
    (1 txn), `refuse-empty-block` (the init paragraph), `refuse-wrong-grain` (thread handle),
    `refuse-no-such-handle`.
  - `revise-legacy` (5): `success-replace`, `success-unchanged-early-exit` (0 txns, exit 0,
    `unchanged …`), `success-blast-radius` (1→2 blocks receipt), `refuse-object-placeholder`
    (block seeded via `image`), `refuse-table-markdown` (freezes the `zettel append:`-worded
    text through the revise door).
  - `remove` (5): `success-single` (payload-owns-EOF, byte-exact), `success-multi`
    (document-order output, reverse write order, N txns), `refuse-duplicate-handle`,
    `refuse-no-such-handle`, `refuse-liveness-blocked` (seed: `julian` removes a block, undo
    via a second seat is NOT needed — seed a `cc/agent` act attempting to remove a block whose
    positions `julian`'s prior remove already stamped, capturing `blockedDeleteRefusal`
    through the remove door; if constructing this stamp takes more than two seed steps, the
    recorder's capture of whatever refusal DOES fire is still the golden — the scenario
    freezes reality, not the plan's guess).
  - `reply` (6): `success-one-beat`, `success-three-beats` (`· 3 beats`),
    `success-via-reply-handle` (`via` clause), `success-mention` (`summoned` + the two
    `printInteractionReceipt` lines), `refuse-only-separators`, `refuse-wrong-grain-block`.
  - `answer` (5): `success-thread-handle`, `success-reply-handle`, `success-wake-file` (seed
    mints a mention from `julian` to `cc/agent`; the act answers the seed txn's FILENAME —
    deterministic, `julian.<range>.json`), `refuse-unresolvable`, `refuse-builder-kind`
    (a heading beat → `validateReplyBlocks`' `reply:`-worded refusal through the answer door).
  - `resolve` (4): `success-thread`, `success-via-reply` (`via reply=` receipt),
    `refuse-wrong-grain-block`, `refuse-no-such-handle`.
  - `react` (6): `success-on-thread`, `success-on-reply`, `success-unreact` (`--off`),
    `refuse-misplaced-emoji`, `refuse-four-arg-thread-first`, `refuse-cross-thread`.
  - `retract` (5): `success-reply-one-arg`, `success-thread-one-arg`, `success-two-arg`,
    `refuse-cross-thread`, `refuse-block-sibling` (freezes the `Try 'zettel remove …'` cell).
  - `mark` (8): `success-set-fresh` (`folds` + `now holds:` lines), `success-set-retires-prior`
    (`retired 1 prior claim by name:`), `success-unset`, `refuse-set-structural`
    (`blockType`), `refuse-set-no-name`, `refuse-unset-no-claim`, `refuse-unset-ambiguous`,
    `refuse-both-flags` (XOR).
  - `rule` (≥2): authored in Task 3 Step 1's mini-census (spec Q1) — at minimum
    `success-basic` and one refusal; `expectedDoors` from the census, not assumed.

  Plus two cross-cutting arms (S2-G3): `image/success-basic` asserts `expectedDoors:
  ["image"]` (the audit §7 trap — never `append/markdown`), and one `-m` scenario per a
  migrated-verb sample (`reply/success-one-beat` carries `-m`) whose golden shows `meta.door`
  and `meta.message` composing (the parent's gate-8 pin re-run here).

- [ ] **Step 5: Run harness gates green; commit (harness only — NO goldens yet)**

```bash
node --import tsx --test test/characterization-harness.test.ts
git -C /Users/juliankrispel/projects/zettel/.worktrees/sw-slice-two-spec add tools/zettel-cli/test/characterization-scenarios.ts tools/zettel-cli/test/characterization-harness.ts tools/zettel-cli/test/characterization-harness.test.ts tools/zettel-cli/test/record-characterization.ts
git -C /Users/juliankrispel/projects/zettel/.worktrees/sw-slice-two-spec commit -m "test(cli): characterization harness -- accounted normalizers, scenario corpus, recorder"
```

---

### Task 3: Record the goldens at the merge base; wire the twelve replay gates

**Files:**
- Create: `tools/zettel-cli/test/fixtures/characterization/<verb>.json` ×12 (the goldens)
- Create: `tools/zettel-cli/test/char-<verb>.test.ts` ×12 — verbs: `image`, `init`, `comment`,
  `revise-legacy`, `remove`, `reply`, `answer`, `resolve`, `react`, `retract`, `mark`, `rule`
- Modify: `tools/zettel-cli/test/characterization-scenarios.ts` (the `rule` scenarios, from
  this task's mini-census)

**Interfaces:**
- Consumes: Task 2's `SCENARIOS`, `runScenario`, `compareCaptures`.
- Produces: the goldens every later task replays against; the `rule` row's derived facts
  (door value, refusal set, receipt template) recorded as comments in `char-rule.test.ts` and
  carried into Task 11's audit update.

- [ ] **Step 1: The `rule` mini-census.** Read `cmdRule` (`index.ts:1637` area, decays —
  re-grep `cmdRule`) and `Client.rule` → `buildQuestionRuling`
  (`packages/marginalia/src/comments.ts`), plus `question-ruling.test.ts` /
  `question-cards`-era tests for the verb's flags and receipt. Record in the test file header:
  door value, txn count, every refusal with its source (door vs builder), receipt template.
  Author its scenarios accordingly.

- [ ] **Step 2: CRITICAL ORDERING CHECK — no migration commit exists yet.** By construction
  Tasks 1–2 touched only docs and new test files; verify:

```bash
git -C /Users/juliankrispel/projects/zettel/.worktrees/sw-slice-two-spec diff --stat $(git -C /Users/juliankrispel/projects/zettel/.worktrees/sw-slice-two-spec merge-base main HEAD)..HEAD -- tools/zettel-cli/src tools/collab-proto/src
```
Expected: **empty**. If not empty, STOP — the goldens would characterize a changed tree, and
the ruling's "captures at the merge base by construction" is broken.

- [ ] **Step 3: Record**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/sw-slice-two-spec/tools/zettel-cli
node --import tsx test/record-characterization.ts
```
The recorder runs every scenario, applies the leak check, asserts each scenario's
`expectedDoors`, and writes one JSON per verb. Eyeball two goldens (one success, one refusal)
against the spec's §3 oddities column — payload-owns-EOF, `now holds:`, `NOT REMOVED:` —
before trusting the corpus.

- [ ] **Step 4: The replay gates.** Each `char-<verb>.test.ts` is the same eight lines:

```ts
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { SCENARIOS } from "./characterization-scenarios.ts";
import { runScenario, compareCaptures, type Capture } from "./characterization-harness.ts";

const VERB = "reply"; // per file
const golden: Record<string, Capture> = JSON.parse(readFileSync(new URL(`./fixtures/characterization/${VERB}.json`, import.meta.url), "utf8"));
for (const s of SCENARIOS.filter((x) => x.verb === VERB)) {
  test(`S2-G1/G2/G3 ${VERB}/${s.name} replays byte-identical to the merge-base golden`, () => {
    compareCaptures(golden[s.name]!, runScenario(s), `${VERB}/${s.name}`);
  });
}
```

- [ ] **Step 5: Run all twelve — green at the merge base by construction; prove ONE red for
  the right reason** — apply a scratch mutation to one receipt string (e.g. `replied to` →
  `replied  to` in `index.ts`, anchor asserted first), confirm exactly `char-reply` reds and
  names the scenario, restore pristine.

```bash
node --import tsx --test test/char-*.test.ts 2>&1 | tail -5
```

- [ ] **Step 6: Commit — goldens in their own `fixtures:` commit, then the gates**

```bash
git -C /Users/juliankrispel/projects/zettel/.worktrees/sw-slice-two-spec add tools/zettel-cli/test/fixtures/characterization
git -C /Users/juliankrispel/projects/zettel/.worktrees/sw-slice-two-spec commit -m "fixtures: merge-base characterization goldens, twelve verbs, ~50 scenarios"
git -C /Users/juliankrispel/projects/zettel/.worktrees/sw-slice-two-spec add tools/zettel-cli/test/char-*.test.ts tools/zettel-cli/test/characterization-scenarios.ts
git -C /Users/juliankrispel/projects/zettel/.worktrees/sw-slice-two-spec commit -m "test(cli): twelve characterization replay gates over the frozen goldens"
```

---

### Task 4: Class A rows — reply, answer, comment onto `validateReplyBlocks` (gate work)

**Files:**
- Modify: `tools/zettel-cli/test/builder-is-the-only-refuser.test.ts` (three rows join
  `MIGRATED`)

**Interfaces:**
- Consumes: the existing `MIGRATED` table shape (`{ path, run(dir) }`, each `run` performing a
  CLI call that must REFUSE through the row's choke point).
- Produces: rows `reply`, `answer`, `comment` with runs that hit `validateReplyBlocks`
  (`packages/marginalia/src/comments.ts:399-450`) — e.g. a heading beat through each door.

- [ ] **Step 1: Add the three rows** (failing is not expected here — the choke point already
  refuses; the gate's value is the mutation):

```ts
{ path: "reply", run: (dir) => { const t = seedThread(dir); cli(["reply", dir, t, "# heading beat"]); } },
{ path: "answer", run: (dir) => { const t = seedThread(dir); cli(["answer", dir, t, "# heading beat"]); } },
{ path: "comment", run: (dir) => { const b = seededBlock(dir, "prose").handle; cli(["comment", dir, b, "# heading opener"]); } },
```
(`seedThread` = comment on a seeded block, read the thread handle from `read --comments`;
write it as a helper beside `seededBlock`.)

- [ ] **Step 2: Green run, then the mutation (S2-G5):** silence `validateReplyBlocks`' kind
  check (`false && …`, anchor asserted first) in
  `packages/marginalia/src/comments.ts` — expected red-set: **exactly** `reply`, `answer`,
  `comment` rows (and NO slice-one row). Any of the three staying green is a private door —
  the finding, not a nuisance. Record the observed red-set in the test file's header comment.
  Restore pristine (`git checkout -- packages/marginalia/src/comments.ts`).

- [ ] **Step 3: Replay chars + commit**

```bash
node --import tsx --test test/char-reply.test.ts test/char-answer.test.ts test/char-comment.test.ts test/builder-is-the-only-refuser.test.ts 2>&1 | tail -3
git -C /Users/juliankrispel/projects/zettel/.worktrees/sw-slice-two-spec add tools/zettel-cli/test/builder-is-the-only-refuser.test.ts
git -C /Users/juliankrispel/projects/zettel/.worktrees/sw-slice-two-spec commit -m "test(cli): reply/answer/comment join the builder-refusal table (validateReplyBlocks choke)"
```

---

### Task 5: Class A rows — resolve, react, retract, rule (gate work)

**Files:**
- Modify: `tools/zettel-cli/test/builder-is-the-only-refuser.test.ts` (four rows)

**Interfaces:**
- Consumes: Task 4's helpers; the spec §3 choke-point column per row.
- Produces: rows whose runs hit each verb's actual refusing choke point:
  - `resolve` / `react`: the addressing choke `requireHandle` (`handles.ts:78-116`) — run =
    wrong-grain call; mutation = silence `requireHandle`'s no-such-handle throw; **expected
    red-set spans every row that leans on it** — assert the exact set observed, and record it.
  - `react` second arm: the cross-thread refusal (`index.ts:1178-1187`) — a door-side check,
    named as such in the row comment (policy-at-the-door per spec §3's ruling for addressing).
  - `retract`: `replyBlockRange`'s not-found throw (`comments.ts:629`) — run = retract with a
    continuation-block id shape; mutation = silence it; expected red-set: `retract` alone.
  - `rule`: `buildQuestionRuling`'s own refusal (from Task 3's mini-census; if the census
    found none in the builder, the row targets its door-side refusal and says so — a row must
    name a REAL choke, never a hoped-for one).

- [ ] **Step 1: Add rows; green run.**
- [ ] **Step 2: The mutation round, one choke at a time, predicted red-set asserted, pristine
  restore between each.** Record each observed set in the file header.
- [ ] **Step 3: Replay the four char suites + commit**

```bash
node --import tsx --test test/char-resolve.test.ts test/char-react.test.ts test/char-retract.test.ts test/char-rule.test.ts test/builder-is-the-only-refuser.test.ts 2>&1 | tail -3
git -C /Users/juliankrispel/projects/zettel/.worktrees/sw-slice-two-spec add tools/zettel-cli/test/builder-is-the-only-refuser.test.ts
git -C /Users/juliankrispel/projects/zettel/.worktrees/sw-slice-two-spec commit -m "test(cli): resolve/react/retract/rule join the builder-refusal table"
```

---

### Task 6: Class B rows — image and revise/legacy join slice one's choke points

**Files:**
- Modify: `tools/zettel-cli/test/builder-is-the-only-refuser.test.ts` (two rows)

**Interfaces:**
- Consumes: slice one's three choke points (`refuseTables`, `validateForAppend`,
  `quotedTarget` — the first two are these rows'); the audit §7 trap.
- Produces: rows `image` (run = an image append whose markdown a silenced `refuseTables`
  would flatten — seed a scenario reaching the shared builder through `cmdAppend` with
  `door: "image"`) and `revise/legacy` (run = table markdown through the legacy arm).

- [ ] **Step 1: Add rows; green.**
- [ ] **Step 2: Mutation:** silence `refuseTables` — expected red-set: `append/markdown`
  (slice one's row), `revise/legacy`, and `image` together; assert and record. Restore.
- [ ] **Step 3: Replay + commit** (`char-image`, `char-revise-legacy`, refusal table), message
  `"test(cli): image and revise/legacy rows -- slice-one choke points, co-red recorded"`.

---

### Task 7: Class B rows — remove and mark, blessed in place

**Files:**
- Modify: `tools/collab-proto/src/client-core.ts` (comment-only: the blessing — a doc comment
  on `deleteRange`, `replaceMarkerMark`, `unsetMarkerMark` naming each as its verb's canonical
  choke point per spec §2 Class B, and naming the liveness guard as `remove`'s refusing choke)
- Modify: `tools/zettel-cli/test/builder-is-the-only-refuser.test.ts` (rows `remove`,
  `mark --set`, `mark --unset`)

**Interfaces:**
- Produces: rows targeting — `remove`: `blockedDeletes` (`client-core.ts:677`; run = the
  liveness-blocked scenario from the char corpus); `mark --set`: the structural denylist
  (`index.ts:1653-1660`, policy-at-the-door BY DECISION, spec §3 closing paragraph — the row
  comment cites it); `mark --unset`: the no-live-claim refusal (`index.ts:1692-1697`).

- [ ] **Step 1: Rows + blessing comments; green run.** Comments state the spec's ruling
  verbatim-in-spirit: extraction to `packages/*` is deliberately NOT this slice.
- [ ] **Step 2: Mutations:** (a) `blockedDeletes` return `[]` — expected red-set: `remove`
  plus any retract/revise row whose run splice-deletes under a stamp (predict from the runs
  you wrote; assert exactly); (b) denylist `false &&` — red-set: `mark --set` alone;
  (c) no-claim check — `mark --unset` alone. Restore pristine between each; record sets.
- [ ] **Step 3: Replay + commit** (`char-remove`, `char-mark`, refusal table), message
  `"feat(cli): remove and mark choke points blessed and gated in place (Class B)"`.

---

### Task 8: Class C — `init` onto `Client.birth` (the one code move)

**Files:**
- Modify: `tools/collab-proto/src/client-core.ts` (new method beside `edit`, ~line 835)
- Modify: `tools/zettel-cli/src/init.ts:47-51` (call it)
- Modify: `tools/zettel-cli/test/builder-is-the-only-refuser.test.ts` (row `init`, targeting
  the record-name refusals in `shelf.ts` as the door's addressing choke — the birth op itself
  refuses nothing, and the row says so)

**Interfaces:**
- Produces:

```ts
// client-core.ts — the birth transaction, verbatim the op init.ts hand-rolled (Class C move,
// spec 9 Q3 ruling). Same origin, same single paragraph marker, same claimed time 0 at the
// caller. Byte-identity is gated by char-init INCLUDING meta.time (a claimed literal, never
// stripped there).
birth(door: string, time?: number): TxnFile {
  return this.commit((doc: Doc, alloc: Allocator) => {
    const id = alloc.alloc(1)[0]!;
    return { txn: tx({ origin: "init", agent: this.agent }, spliceAt(doc, 0, 0, [marker(id, "paragraph")])), extra: null };
  }, door, time).file;
}
```
`init.ts` replaces its `client.edit(cb, "init", 0)` block with `client.birth("init", 0)` and
drops the now-unused `@zettel/model` op imports (`tx`, `spliceAt`, `marker` — keep whatever
`positionCount`/`serialize` still need).

- [ ] **Step 1: Confirm `char-init` is green BEFORE the move** (it is the gate; no new test
  needed — byte-exact including `meta.time: 0` and the birth txn's exact bytes).
- [ ] **Step 2: The move.** One caveat the implementer must check: `Client.edit` vs `commit`
  seq/clock behaviour — `birth` must produce the SAME envelope (`seq`, range token, filename)
  as the `edit` path did. If `edit` (`client-core.ts:835-837`) already delegates to `commit`,
  the swap is inert; if it differs in any envelope field, `char-init` reds and the difference
  is a stop-and-report, not something to absorb.
- [ ] **Step 3: Replay `char-init` — byte-identical.** Also run the whole char suite (the
  move touches shared `client-core.ts`).
- [ ] **Step 4: Row `init` in the refusal table; mutation = silence `recordDirName`'s
  wrong-suffix refusal (`shelf.ts:100-105`) → `init` row reds alone. Restore.**
- [ ] **Step 5: Commit**

```bash
git -C /Users/juliankrispel/projects/zettel/.worktrees/sw-slice-two-spec add tools/collab-proto/src/client-core.ts tools/zettel-cli/src/init.ts tools/zettel-cli/test/builder-is-the-only-refuser.test.ts
git -C /Users/juliankrispel/projects/zettel/.worktrees/sw-slice-two-spec commit -m "feat(cli): init births through Client.birth -- the last builder-less write path, byte-identical"
```

---

### Task 9: The permitted de-duplications — each its own commit (Pin 2)

**Files:**
- Modify: `tools/zettel-cli/src/index.ts` (two extractions)

**Interfaces:**
- Produces: `const reactReceipt = (off: boolean, emoji: string, handle: string): string` used
  at both `index.ts:1162`/`:1189` sites; `const retractedReplyReceipt = (reply: string,
  thread: string): string` at `:1214`/`:1224`. **Byte-identical output — the char gates are
  the proof, with zero golden or normalizer changes.**

- [ ] **Step 1: Extract the react template; run `char-react` (must be green untouched);
  commit ALONE:**

```bash
node --import tsx --test test/char-react.test.ts
git -C /Users/juliankrispel/projects/zettel/.worktrees/sw-slice-two-spec add tools/zettel-cli/src/index.ts
git -C /Users/juliankrispel/projects/zettel/.worktrees/sw-slice-two-spec commit -m "refactor(cli): one react receipt template for both arms -- byte-identical, char-gated (Pin 2: own commit)"
```

- [ ] **Step 2: Same for retract's pair; `char-retract`; its own commit.**
- [ ] **Step 3: Do NOT touch `printInteractionReceipt`/`cmdSettle`** — their texts differ by
  a word; that is board row 4 (Task 1), not a Q2 extraction.

---

### Task 10: S2-G4 — the reading is untouched

**Files:** none created; verification.

- [ ] **Step 1: Inversion frozen fixtures re-run untouched**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/sw-slice-two-spec
node_modules/.bin/vitest run packages/marginalia/src/pre-ship-reading.test.ts 2>&1 | tail -3
git -C /Users/juliankrispel/projects/zettel/.worktrees/sw-slice-two-spec diff --stat $(git -C /Users/juliankrispel/projects/zettel/.worktrees/sw-slice-two-spec merge-base main HEAD)..HEAD -- packages/marginalia/test-fixtures packages/marginalia/src/fixtures
```
Expected: tests green; diff **empty** (the migration may not move a byte of any reading or
its fixtures).

- [ ] **Step 2: Full marginalia + doors-converge + full CLI suite, counted vs Task 1
  baselines.** Commit nothing; record the counts in the task report.

---

### Task 11: The audit document completes — twelve rows, recorded mutation round (S2-G5)

**Files:**
- Modify: `docs/superpowers/audits/2026-08-15-builder-refusal-table.md`

- [ ] **Step 1: Fill the twelve blank `its gate` cells** with the char-gate and refusal-row
  test names (names, never line numbers); add the `rule` row the audit predates, with its
  Task 3 census facts; correct the audit's own decayed counts (19 `writeTxn` sites) the same
  way it corrected its brief's.
- [ ] **Step 2: Append the slice-two mutation round section**: every choke-point mutation from
  Tasks 4–8 with its predicted and observed red-set, verbatim run output tails, and the
  restore verification (`git diff --stat` empty per mutated file).
- [ ] **Step 3: Commit** — `"docs(audit): builder-refusal table complete -- twelve rows gated, mutation round recorded"`.

---

### Task 12: Version, changelog, whole-branch verification, report

**Files:**
- Modify: `tools/zettel-cli/package.json` (PATCH bump from whatever the tree holds),
  `tools/zettel-cli/CHANGELOG.md`

- [ ] **Step 1: PATCH bump + entry (spec §8), one commit:**

```markdown
## <current>+0.0.1
- Internal: twelve write paths (image, init, comment, revise/legacy, remove, reply, answer,
  resolve, react, retract, mark, rule) consolidated onto named, mutation-gated canonical
  builders. No behaviour change — characterized at the merge base across ~50 scenarios and
  held byte-identical (receipts, refusals, doors, transaction bytes). init now births through
  Client.birth. Five pre-existing defects found by the survey are frozen bug-for-bug and
  filed as board rows.
```

- [ ] **Step 2: Gate-liveness sweep (S2-G6):** from a pristine tree, re-run every mutation
  from Tasks 3–8 once more; each reds exactly its recorded set. `git stash` mutations away.
- [ ] **Step 3: Full suites + typecheck, counted:** CLI suite, marginalia, doors-converge,
  `node scripts/typecheck-all.mjs` (debt unchanged from Task 1's recording).
- [ ] **Step 4: Whole-branch review** — read `git diff main...HEAD` as one diff: production
  changes should be TINY (Class C move, two Pin-2 extractions, blessing comments); everything
  else is tests, fixtures, docs. Any production hunk outside that list is a finding.
- [ ] **Step 5: Report** on the roadmap record (append-only, via `zettel` under this session's
  seat, own `records:` commit): gates with counts, the mutation round's red-sets, the five
  filed board rows by number, the row-76 sequencing line (already on main, `069f4580`), and
  that the parked reply-branches plan may now run its rebase-check. **Nothing merges and
  nothing is pushed without Julian's word.**

---

## Baselines (measured)

**Environment note first, because it nearly poisoned the numbers below.** A fresh worktree's
symlinked `node_modules` only covers what a previous session mirrored; `realpath` on a
*non-existent* path is not a liveness check on this platform — macOS `/usr/bin/realpath`
canonicalizes a string whether or not anything is there, so `realpath X 2>/dev/null || ln -s …`
silently skips the `ln -s` even when `X` does not exist. The brief's own Step 1 command has this
shape. Caught by `ls -la` after the fact: `tools/zettel-cli/node_modules` and
`tools/collab-proto/node_modules` did not exist despite `realpath` reporting success on both.
Rebuilt the check as `[ -e "$path" ] || ln -s …` (existence, not resolution) and re-verified with
`ls -la` before trusting anything downstream — per `AGENTS.md`'s own rule ("verify with realpath
that the workspace packages under test resolve inside the worktree, not the primary"), which
still holds once existence is confirmed first. Every `@zettel/*` symlink resolves to the
**primary's `packages/*` sources**, which is correct and expected: `packages/*` is untouched by
this slice and identical across trees (brief, Step 1).

With only the two links the brief names, the full `zettel-cli` suite ran but reported 212/474 as
`ERR_MODULE_NOT_FOUND` on `@zettel/model` from `tools/collab-proto/src/txn-io.ts` — the
`tools/collab-proto/node_modules` link genuinely was missing (not a false positive this time) and
was added. That still left 11 failures on the first honestly-verified full run: `zettel serve`
never answered inside its 20s/40s window in `edit.test.ts` (×3), `ensure-server.test.ts` (×1),
`help-examples.test.ts` (×2, one of them the executed-README gate), and `serve-page.test.ts`
(×3), plus `pack-install.test.ts`'s packed-tarball end-to-end (×1) — all eleven traced to the
same root cause: `zettel serve` builds the Newsprint web bundle on demand, and esbuild's
resolution starting from each importing file's own directory hit `Could not resolve
"@zettel/model"`/`"@zettel/projection"` from `packages/editor/src/input-rule-ops.ts`, because
`packages/editor/node_modules` (and, transitively, the other `packages/*` and
`tools/newsprint/node_modules`) were not yet mirrored. Additively mirrored every `packages/*` and
`tools/newsprint` package's `node_modules` the same way (existence-checked, symlinked to the
primary, nothing removed) — after which the full suite matched the primary checkout exactly, run
for run.

**`tools/zettel-cli` full suite (`node --import tsx --test test/*.test.ts`, serial, worktree,
post-mirroring): 965 tests, 965 pass, 0 fail.** Cross-checked against the primary checkout at
`main` `e862ccf2` with the identical command: also 965/965. No pre-existing failures to record —
the 11 seen mid-investigation were a worktree-mirroring artifact, not a code defect, and did not
survive a correctly verified symlink set.

**Typecheck debt (`node scripts/typecheck-all.mjs`), worktree post-mirroring — matches the
primary checkout exactly:**
```
root (packages/* + tools/newsprint): 0 errors
zettel-cli: 0 errors
collab-proto (src+test): 16 errors
collab-proto (web): 0 errors
TOTAL: 16 errors
```
Not this task's to fix or hide. One correction to the board's own record while measuring:
`docs/task-board.md` row 63 last recorded collab-proto at 17 (measured `590234b4`,
2026-08-18); this run — worktree and primary, both on current `main` `e862ccf2` — reads 16. A
one-error drift downward since that measurement, not investigated further here; row 63 is not
this task's row to update. (The 17-vs-16 discrepancy in the *raw* per-command output is a
counting artifact worth naming precisely: several `collab-proto/test/*.test.ts` files import
`tools/md-import/src/import.ts` by relative path, and `tools/md-import/node_modules` was
initially unmirrored too, so its `Cannot find module '@zettel/markdown'` error was double-counted
— once under `root`'s `tsc -b` via `tools/newsprint/web/reply-doc.test.ts`'s own relative import
of the same file, once under `collab-proto`. Mirroring `tools/md-import/node_modules` collapsed
both to the true count above.)

**`vitest run packages/marginalia`, worktree: 21 test files, 165 tests, all pass.**

**Board rows filed (Step 3, `docs/task-board.md`): 78–82**, the next free numbers after the
existing table's highest (77). Each row's `image.ts:24`, `client-core.ts:496-499`, `index.ts:866-877`,
`append.ts:90`, `client-core.ts:744`, `client-core.ts:963`, `index.ts:496`, `index.ts:989`, and
`client-core.ts:678` citations were re-read against the worktree's current source before filing
and match verbatim.

- 78 — `zettel image` bypasses `imageMarkdown`'s sanitizer.
- 79 — `remove` is not whole-write across multiple handles.
- 80 — `"zettel append: empty markdown"` duplicated, near-dup in `revise`.
- 81 — Duplicated/near-dup receipt templates (`printInteractionReceipt` vs `cmdSettle`).
- 82 — Builder refusal texts name the wrong verb through some doors.

All five are filed **OPEN — unclaimed**, claimant `—`, deps `—`, frozen per the spec's intent:
later tasks in this slice (S2-G1/G2 in particular) characterize these behaviors bug-for-bug
rather than fixing them, and cite these row numbers.

## Self-review notes (writing-time)

- Spec coverage: §0 law → global constraints + every task's replay step; §1 twelve rows →
  Tasks 3–8 cover all twelve (A: 4,5; B: 6,7; C: 8; harness: 2,3); §3 table's oddities →
  Task 2 Step 4's corpus names each; §4 harness incl. Pin 1 → Task 2; §5 S2-G1/G2/G3 →
  Tasks 2–3, S2-G4 → Task 10, S2-G5 → Tasks 4–8 + 11, S2-G6 → Task 12; §6 rows → Task 1,
  Pin 2 → Task 9; §7 out-of-scope respected (no browser rows, no packages/* relocation, no
  verb changes); §8 → Task 12; §10 plan requirements (harness-first, merge-base captures by
  construction, rows filed first) → Task ordering + Task 3 Step 2's explicit check.
- Honest uncertainty, named rather than hidden: `remove`'s liveness-blocked scenario seeding
  (Task 2 Step 4) records whatever refusal reality produces — the golden freezes reality;
  and `rule`'s row details are census-first (Task 3 Step 1) because the survey predates it.
- Type consistency: `Scenario`/`CliStep`/`Capture`/`runScenario`/`compareCaptures`/
  `normalizeStderr`/`normalizeTxnBody`/`Client.birth` names used identically across Tasks
  2–12.
