# Retire In-App Runners, Staff and Notebooks — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove the in-app runner — the machinery that spawns an agent session under a runner's argv when a mention arrives — so that the only way an agent answers in Colophon is by being brought: a seat introduces itself, holds the seat through `zettel_wait`, and is told when it is mentioned.

**Architecture:** This is not a leaf deletion. Eleven doomed modules have 22 import sites, and the ones that matter are in files that **survive**: `mcp-tools.ts` (the MCP door), `identity-door.ts` (the grant door), `invitations.ts` (the `hire` action) and `serve-verb.ts` (the hub, which imports seven of them). So the work runs inwards: first change the two gates that read `runners.json`, then unpick the hub, then retire the verbs, and only then delete the modules — each step leaving a tree that compiles and a suite that runs. The deletions are the last task, not the first.

**Tech Stack:** TypeScript, run through `tsx` type-stripping (so **types are not checked by the suite** — see Global Constraints); `node --test` for the CLI suite; Vitest for packages; Playwright for newsprint e2e.

**Spec:** `docs/task-board.md` row 180 (the decision, with its exact file list and its "What replaces it, exactly" paragraph) and `docs/superpowers/audits/2026-09-26-redundancy-audit.md` §C plus its 2026-09-27 amendment. Row 180 is the authority; where this plan and row 180 disagree, row 180 wins and the plan is wrong.

## Global Constraints

- **`node scripts/typecheck-all.mjs` must print `typecheck-all: clean` before any merge.** The suites run through esbuild/tsx, which strip types without checking them, so a type-incorrect file passes every test and merges. `main` carried 88 type errors for four releases exactly this way. Running the tests is not running the typecheck.
- **Compare suites against the merge base by failing test NAME, not by count.** Equal counts with different names is a regression in disguise.
- **THE BASELINE IS ZERO. 1,803 passing, 0 failing**, across all 199 files (every `test/*.test.ts` except `sync-tracer`), measured twice on `cc/retire-runners` — once by Task 3's implementer and once independently by the reviewer, four chunks, every chunk `rc=0`. **Any failing name at all is this slice's doing.**

  *Superseded, and worth knowing why:* this section previously listed **12 expected-red** failures and called them environmental — server spawn/bind/pack/asset-build tests the sandbox supposedly could not satisfy. They were real, but the cause was not the sandbox: it was the **72,785-entry / 2.2 GB machine temp**, cleared mid-slice (down to 737 entries; board row 182). All twelve now pass. A "known environmental failures" list is exactly the thing that ossifies into cover for real regressions — this one survived two rounds of correction inside this very document before the environment was fixed instead. **If a failure looks environmental, repair the environment and re-measure before writing it down as expected.**

- **One test file wedges the whole CLI suite in the agent sandbox: `test/sync-tracer.test.ts`.** It hangs at **0.0% CPU, on its own**, past 200s — not slow, parked. It is a 771-line two-host relay/sync integration test (`serveRoots` at `:136`, cross-host `fetch` at `:309`/`:330`) and something it awaits never resolves here. Any run that includes it wedges: a 200-file glob sat **71 minutes** at 0% CPU, and a 50-file chunk sat 22 minutes after reporting 273 subtests.

  **Exclude exactly one file and the suite runs:** `node --import tsx --test $(ls test/*.test.ts | grep -v sync-tracer)`, still in chunks of ~50.

  Two traps that cost this session three wrong diagnoses, written down so they cost the next one nothing:
  1. **A hung run reaches the harness as `exit 1` with zero bytes of output** — identical to a crashed wrapper. It is not crashed; the process is alive and parked. `ps -o pid,etime,%cpu` before concluding anything, and in particular before blaming `scripts/with-fresh-tmpdir.mjs`, which this session accused twice and which is innocent.
  2. **Do not infer the culprit from position in the file list.** `serve-stop`, `serve-verb` and `server-address` were blamed because a timing-out chunk began with them. Run individually they **pass** — 11, 15 and 10 tests green. The chunk that still timed out after excluding them is what proved it. Bisect; do not reason from ordering.

  All 197 other files run. `sync-tracer` is unrelated to this slice — no task touches it — so state in the receipt that it was **not run here** rather than implying a clean sweep, and let Julian decide whether it wants its own row.
- **Point `TMPDIR` somewhere writable when running the suite**, because the machine temp holds 2.2 GB of leaked fixtures and `mkdtempSync` gropes it for a free name:
  `cd tools/zettel-cli; TMPDIR=<scratch> TMP=<scratch> TEMP=<scratch> node ../../scripts/with-fresh-tmpdir.mjs node --import tsx --test <files>`
  This is a speed measure, not a correctness one — `with-fresh-tmpdir.mjs` is not the thing that hangs (see the bullet above).
- **A fresh worktree has no `tools/newsprint/node_modules`, and `typecheck-all` then reports ~1,111 errors that are not yours.** They are all `Cannot find module 'preact'` and its JSX fallout, entirely under `tools/newsprint/web/**`, **zero in `tools/zettel-cli`**. Fix it by symlinking, never by running a `pnpm` verb in the worktree (any pnpm verb there fires a destructive dep check that deletes the worktree's `node_modules`): link `preact` and `lucide-preact` to the primary's store copies, and link `@zettel/*` to **this worktree's** `packages/`. Then `realpath` a couple of them to confirm they resolve inside the worktree — green from the primary's packages is not green.
- **Version and changelog in the same commit as the change.** Derive the bump: read the live `tools/zettel-cli/package.json`, assert it matches the newest `CHANGELOG.md` heading, increment from there — never type a number read earlier. This slice **removes verbs a reader of the help text must unlearn**, so it is a **minor**, not a patch.
- **Changelog copy guard.** Entries go in the native update dialog. Say what the person can do now or which annoyance is fixed, in the names they see in the app; one change per bullet; no implementation detail, no "seamless"/"robust".
- **Nothing is deleted from any record.** Notebook records stay as ordinary records. This slice deletes code, never anyone's writing.
- **Never `git add -A` or `git add .`** — stage explicit paths. Record files appear from other live seats at any moment.
- **`runners.json` is ignored by name, never silently.** An existing file gets one line naming *Working here*. Absence refuses; it never substitutes.

---

## File Structure

**Gates that change behaviour (survive):**
- `tools/zettel-cli/src/mcp-tools.ts` — the stranger gate `withMetSeat` (line ~420) loses its `runners.json` branch. **`MeetSeats` stays** (its presence is what switches the gate on at `:2052`, so it is load-bearing even though `configDir` is no longer read), and **the `notebookName` import at `:4` stays** — it is still used at `:619`, and removing it breaks the build. That import goes with Task 5. *(Both clauses corrected 2026-09-27: the original line said they went, contradicting Task 1's own Interfaces block, and Task 1's implementer caught it.)*
- `tools/zettel-cli/src/identity-door.ts` — the grant door's unmet-grantee gate (lines 556-559) loses its `runners.json` escape hatch.
- `tools/zettel-cli/src/invitations.ts` — the `hire` action (line ~102) becomes introduce-only.

**The hub (survives, heavily edited):**
- `tools/zettel-cli/src/serve-verb.ts` — imports seven doomed modules (lines 17, 46, 47, 51) and wires them at lines 635 (`agentSpawn`), 644/1131 (`staffRecords`), 702 (`wakeContextFromFile`), 710 (`decideDispatch`), 921 (`ensureNotebook`), 1120 (`discoverAccounts`), 1147 (`detectRunners`).

**The verb surface (survives, four verbs removed):**
- `tools/zettel-cli/src/index.ts` — `sessions` (1925), `staff` (1984), `attend` (2014), `watch` (2166), plus imports at 20, 22, 23, 68 and the lifecycle counters at 1137/2192.
- `tools/zettel-cli/src/help.ts` — the `attend` (626), `watch` (650) and `sessions` (676) entries, and the cross-references at 394 and 417.

**Deleted outright (11 modules, 1 config, ~3,150 lines):**
- `tools/zettel-cli/src/watch/` (**6** files, 1,113 lines — *this said 9 until 2026-09-28; the 9 was the nine `watch-*.test.ts` files bleeding into the src line, and 9 is exactly the number a reader sanity-checks `git rm -r` against*) · `attend.ts` (345) · `dispatch.ts` (63) · `runners-config.ts` (128) · `staff-hire.ts` (370) · `staff-records.ts` (58) · `staff-verb.ts` (331) · `notebooks.ts` (98) · `mention-hire.ts` (71) · `wake-context.ts` (46) · `codex-app-server.ts` (386) · `sessions-state.ts` (143, only if the audit's "if runner-only" proves true — Task 5 decides it by grep, not by assumption)

**Deleted tests (~4,100 lines):** `watch-*.test.ts` (9), `attend-loop`, `staff-hire`, `staff-records`, `staff-verb`, `runners-config`, `wake-context`, `mention-hire`, `notebooks`, `notebook-birth`, `codex-app-server`, `dispatch`, `sessions-state`, `sessions-verb`.

**UI surface (Tasks 6-7), measured:** deleted — `.shell/staff.html` (37), `staff.ts` (610), `staff.css` (92), `staff.test.ts` (645), `zoom/staff-level.test.ts` (141), `butler/test/staff-route.test.ts` (107), `e2e/shell-staff.e2e.ts` (179), `e2e/shell-zoom-staff.e2e.ts` (154), `e2e/mention-hire.e2e.ts` (58) = **2,023 lines**. Kept and narrowed — `.shell/staff-model.ts` (155) + its test (78), because the `@` menu and the margin read through it. Edited — 20 zoom/shell modules and 14 test files the inventory enumerates in Task 6.

---

## Task 1: The met-predicate loses its runners.json branch — ✅ DONE (`e8e2ebab`)

**Landed 2026-09-27.** `withMetSeat` and the grant door both lost the `runners.json` branch; `MeetSeats`, both call sites, and both refusal strings are unchanged. The red-first requirement was met and reported honestly: *"runners.json no longer meets a seat that never introduced itself"* failed with `Missing expected rejection` before the edit — the hired-but-uintroduced seat's birth succeeded — and passed after. Its twin passed already, which is the observation that makes the narrowing safe. Verified independently by the reviewer: 162/163 pass on the eight affected files, `typecheck-all: clean`, worktree clean.

**One test is KNOWINGLY RED and must not be "fixed" here:** `mention-hire.test.ts`'s *"@ hire creates a granted session and one briefing; first wait returns it without a runner"*. The contradiction is structural and was verified at the reviewer's insistence rather than taken on trust. The test's own setup grants `runner/claude` through the **served** grant route — which does pass `meet` — so without an introduction it now gets a 403 naming `zettel_introduce`. Introduce it instead and `mention-hire.ts:45` throws *"runner/claude already exists"*, because the native-adoption arm is defined at `:44` as `runnerReady && introductionOf(seat) === null` — it requires the seat to hold **no** key, while the served grant door now requires one. Task 2 dissolves this by making hire *be* the introduction; Task 5 deletes the file. **Consequence for Task 6:** the `@` menu's native-hire path is broken on this branch until Task 2 lands.



The crux of the slice, and the one place a wrong move silently locks agents out. **Read this before touching code:** a seat is "met" when the keystore holds its key **or** when `runners.json` hires it (`mcp-tools.ts:417-419`). The key is minted by `zettel_introduce`, which is **excluded** from the stranger gate (`EXCLUDED_SEAT_TOOLS`, `mcp-tools.ts:383`) — so a stranger can always introduce itself, and introduction is a complete path to "met" without `runners.json`. That is why removing this branch does not lock out brought agents. Verify that claim yourself with the Step 1 test before deleting anything.

**Files:**
- Modify: `tools/zettel-cli/src/mcp-tools.ts:420-437` (`withMetSeat`), `:4` (`notebookName` import), `:31` (`runners-config` import), `:412-419` (the `MeetSeats` doc comment)
- Modify: `tools/zettel-cli/src/identity-door.ts:556-559`, `:12` (import)
- Test: `tools/zettel-cli/test/mcp-tools.test.ts`, `tools/zettel-cli/test/introduce-seat.test.ts`, `tools/zettel-cli/test/grant-and-mention.test.ts`

**Interfaces:**
- Consumes: nothing from earlier tasks.
- Produces: `MeetSeats` keeps its shape `{ readonly configDir?: string | null }` so **no caller signature changes** — `serve-verb.ts:884` and `mcp-tools.ts:2049` still pass `meet` and still turn the gate on. Only the predicate inside narrows. Do not remove `MeetSeats`, and do not make `meet` optional-away; Task 3 depends on that call staying put.

- [ ] **Step 1: Write the failing tests — introduction is the whole path to met**

Add to `tools/zettel-cli/test/mcp-tools.test.ts`. Two tests: an introduced seat writes, and a hired-but-uintroduced seat no longer does.

```ts
test("an introduced seat is met with no runners.json at all", async () => {
  const home = freshHome();                      // no runners.json written
  await introduceSeat(home, "cc/brought", "what I am for");
  const res = await callTool("zettel_append", { seat: "cc/brought", record: home.record, markdown: "hello" }, home.ctx);
  assert.equal(res.ok, true, "an introduced seat must be able to write without being hired");
});

test("runners.json no longer meets a seat that never introduced itself", async () => {
  const home = freshHome();
  writeRunners(home, [{ seat: "cc/hired", argv: ["echo"] }]);   // hired, never introduced
  await assert.rejects(
    () => callTool("zettel_append", { seat: "cc/hired", record: home.record, markdown: "hello" }, home.ctx),
    /is a seat this host has not met/,
    "being listed in runners.json must no longer substitute for introducing yourself",
  );
});
```

**Put these in `test/introduce-seat.test.ts`, not `mcp-tools.test.ts`.** *(Corrected 2026-09-27.)* The gate only fires when a host passes `meet`, and `mcp-tools.test.ts` never does — every fixture there calls `zettelTools(custody, { keysRoot })` with the gate off, so both tests would have been vacuous. `introduce-seat.test.ts` is the stranger gate's own test file and its `host()` helper already builds a configDir, a `meet`, and a `runners.json`; reuse it.

**`runners.json` is a top-level JSON ARRAY**, not `{ runners: [...] }` — `readRunnersChecked` refuses anything else with *"runners.json must be a JSON array"* (`runners-config.ts:118`). Entries also need `timeoutMs` and `machine: { repos, egress }`, and `argv[0]` must be an absolute non-shell path (`parseEntry`, `:65-95`). The fixtures in `introduce-seat.test.ts` and `grant-and-mention.test.ts` already have the right shape; copy one rather than composing a new one.

- [ ] **Step 2: Run them and confirm the SECOND one fails for the right reason**

Run: `TMPDIR=$S TMP=$S TEMP=$S node ../../scripts/with-fresh-tmpdir.mjs node --import tsx --test test/mcp-tools.test.ts`
Expected: test one PASSES already (introduction always worked); test two **FAILS** — the append succeeds, because `runners.json` currently meets the seat. If test two passes before you change anything, stop: either the fixture never wrote a readable `runners.json` or the gate is not on in that fixture, and the test is vacuous. Prove it can fail before trusting it.

- [ ] **Step 3: Narrow the gate in `mcp-tools.ts`**

```ts
// A seat is MET when the keystore already holds its key — minted by `zettel_introduce`, which is
// excluded from this gate precisely so a stranger can introduce itself. Being listed in a
// runners.json no longer meets anyone: in-app runners are retired (board row 180), agents are
// brought, and a brought agent introduces itself like any other.
const withMetSeat = (tool: McpTool, keysRoot: string, meet: MeetSeats): McpTool => {
  if (!STRANGER_GATED_TOOLS.has(tool.name)) return tool;
  return {
    ...tool,
    call: async (args, ctx) => {
      const seat = args["seat"];
      if (typeof seat === "string" && seat !== "" && !seat.includes("/")) throw new Error(humanSeatRefusal(tool.name, seat));
      if (typeof seat === "string" && seat.includes("/") && !hasKeyFor(seat, keysRoot)) {
        throw new Error(strangerSeatRefusal(tool.name, seat));
      }
      return tool.call(args, ctx);
    },
  };
};
```

Then drop the now-unused `matchRunner, readRunnersChecked` import at `:31`, and rewrite the `MeetSeats` doc comment at `:412-419` so it no longer says runners.json meets anyone. Leave the interface itself alone. Leave `strangerSeatRefusal`'s wording alone — it already names `zettel_introduce` as the remedy, which is now the only remedy.

- [ ] **Step 4: Narrow the grant gate in `identity-door.ts`**

Replace lines 556-559 with the branch that no longer consults runners.json:

```ts
  if (sync?.meet !== undefined && args.key === undefined && grantee.includes("/") && !hasKeyFor(grantee, keysRoot)) {
    return { ok: false, refusal: unmetGranteeRefusal(grantee) };
  }
```

Drop the `runners-config` import at `:12`. **Do not touch `unmetGranteeRefusal`** (`:481`): it already reads *"`<grantee>` has not met this host; it introduces itself (zettel_introduce) before anyone can grant it"* — which was true-with-an-exception before and is now simply true. Update the `meet` doc comment at `:495-503`, which currently says "a namespaced grantee with no key **and no runners.json entry**" — that clause is the part that stops being true.

- [ ] **Step 5: Run the tests and the three doors that read these gates**

Run: `TMPDIR=$S TMP=$S TEMP=$S node ../../scripts/with-fresh-tmpdir.mjs node --import tsx --test test/mcp-tools.test.ts test/introduce-seat.test.ts test/grant-and-mention.test.ts test/identity-tracer.test.ts test/seat-doors.test.ts test/human-seat.test.ts`
Expected: both new tests PASS, everything else unchanged from baseline. A failure in `grant-and-mention` is the interesting one — it exercises the `@` menu's grant-and-mention row, which row 180 makes the hiring door; read the failure rather than fixing it past, because it is telling you what the UI flow now needs.

- [ ] **Step 6: Typecheck, then commit**

Run: `node scripts/typecheck-all.mjs` — expect `typecheck-all: clean`.

```bash
git add tools/zettel-cli/src/mcp-tools.ts tools/zettel-cli/src/identity-door.ts tools/zettel-cli/test/mcp-tools.test.ts
git commit -m "feat(cli): introduction is the only way to be met -- runners.json meets nobody

A seat was met when the keystore held its key OR runners.json hired it. The
second clause existed for in-app runners, which row 180 retires. The key is
minted by zettel_introduce, which is excluded from the stranger gate precisely
so a stranger can introduce itself -- so introduction was always a complete
path to met, and is now the only one. Both gates that read runners.json (the
MCP stranger gate and the grant door's unmet-grantee refusal) lose that branch;
neither refusal's wording changes, because both already named zettel_introduce
as the remedy."
```

---

## Task 2: The `hire` action becomes introducing — ✅ DONE (`5dd98cc5`)

**Landed 2026-09-27.** Hiring now introduces the seat (minting its key, which since Task 1 is the whole of being met) and grants it, storing no command: `runnerReady`, `nativeHire`, the `readRunnersChecked` call and the *"Hire this runner through the Colophon app first"* refusal are gone, `introduceSeat` moved ahead of the grants, and `opts` lost `configDir`. **Task 1's red test is green.** Verified independently by the reviewer: 203/203 across eleven affected files, `typecheck-all: clean`.

**Step 1's answer — the wire action keeps its name.** The `@` menu posts `/.well-known/zettel/invitations/hire` twice per hire (`hire.ts:96`, `check:true` then `check:false`), so `"hire"` stays in `invitations.ts`'s union and in the butler's route allow-list (`serve.ts:164`, `:1020`). The other greps are not the wire action: `staff-verb.ts:297` (`zettel staff hire`) and `apps/desktop/src/main.rs:495` are Task 4's.

**Two consequences this task deliberately left for later, both verified by the reviewer rather than taken on trust:**

1. **`runnerReady` is gone from the HTTP response, and `hire.ts:106` reads it.** With it undefined, `ready.runnerReady !== true` always holds, so a `claude`-holder hire always invokes the native `request_mention_hire` even when the runner was already configured. **This is not a crash and cannot reach a browser:** the `claude` choice only exists when `invoke` is set (`hire.ts:37`, `dataset.host === "desktop"` plus a Tauri bridge) *and* the snapshot reports a hireable claude runner (`:43`). So the interim cost is one redundant native dialog, desktop only, on a path Task 3 deletes when it removes `detectRunners`. **Task 6 owns removing `hire.ts:106`'s branch.**
2. **The "already exists" guard got WIDER, not just shorter.** It was `hasKeyFor && !seeded && !nativeHire && !(existing && introductionOf === null)`; it is now `hasKeyFor && !seeded`. The dropped second hatch admitted a seat that holds a key but has no introduction — which includes **legacy pre-gate seats**, not only native hires. Such a seat with an existing notebook used to be hireable and now refuses with *"already exists. Choose its full seat in the @ menu."* Judged correct on review: the seat does exist, and the refusal names the alternative. Recorded because it is a behaviour change the plan did not ask for.

 — ✅ DONE

**Step 1's answer (2026-09-27): the browser calls `hire`, so the action name STAYS.** The grep found
three real callers of the wire action and two false positives:

- `tools/newsprint/web/.shell/zoom/conversation/hire.ts:96` — the `@` menu posts
  `POST /.well-known/zettel/invitations/hire`, twice per hire (`check: true`, then `check: false`).
  **This is the decider: `"hire"` is removed from neither the union nor the route.**
- `tools/butler/src/serve.ts:164` (the `invitations` option's action union) and `:1020` (the route's
  allow-list) — both must keep `"hire"`.
- `tools/zettel-cli/src/invitations.ts:38`, `:102` — the union and the branch themselves.
- Not the wire action: `tools/zettel-cli/src/staff-verb.ts:297` (`zettel staff hire`, a CLI
  subcommand, Task 4) and `apps/desktop/src/main.rs:495` (`vec!["staff", "hire", "--runner", …]`,
  the native shell-out, Task 4/6).

**Two places where Task 2's own text was wrong about the code**, corrected here so the next reader is
not misled:

1. **Step 2's test snippet does not match the API.** `hire` takes `{ record, seat, name, holder,
   briefing, check? }` and derives the seat as `` `${name}/${holder}` `` — there is no `grantee`
   argument, and `freshSignedHome()` / `invitationsAction()` do not exist. The surviving test was
   therefore written against the served route with the real argument shape, in
   `invitations.test.ts`, as *"hire introduces a seat and grants it, and stores no command"*.
2. **`runnerReady` is part of the response, not only an internal.** Dropping it (as instructed) is
   visible at `hire.ts:106`, which reads `ready.runnerReady !== true` to decide whether to call the
   native `request_mention_hire`. That branch now always fires for `holder: "claude"` — **a Task 6
   item**, and one row 180 already implies, since the `claude` choice itself is gated at
   `hire.ts:43` on `snapshot.hiring.runners`, which Task 3 removes. Nothing in `tools/zettel-cli`
   or `tools/butler` reads `runnerReady`.

Also landed: `prepareMentionHire`'s `opts` loses `configDir` (it was read for nothing but
`runners.json`), the `introduceSeat` call moves **before** the grants so hiring introduces then
grants rather than the reverse, and the "already exists" guard narrows to
`hasKeyFor(seat) && !seeded` — the two escape hatches it carried (`nativeHire`, and an existing
notebook whose seat held a key but no introduction) existed only for the native hire.

**Files:**
- Modify: `tools/zettel-cli/src/invitations.ts:1` (the `prepareMentionHire` import), `:38` (the action union), `:102` (the `hire` branch)
- Test: `tools/zettel-cli/test/invitations.test.ts`, `tools/zettel-cli/test/mention-hire.test.ts` (read it for the behaviour being replaced, then delete it in Task 5)

**Interfaces:**
- Consumes: Task 1's narrowed gates — an agent is met by introducing, so `hire` has nothing left to do but mint the seat name and the grant.
- Produces: the action union at `:38` drops `"hire"` **only if** Task 2's investigation shows no caller sends it; otherwise `hire` survives as an alias that introduces. Decide by grep (Step 1), and whichever way it goes, record the decision in the commit message — Task 6's UI work needs to know which name the browser calls.

- [x] **Step 1: Find out who calls the `hire` action, before changing it**

```bash
grep -rn '"hire"' tools/newsprint tools/butler tools/zettel-cli/src apps/desktop --include='*.ts' --include='*.rs' --include='*.html' | grep -v node_modules
```

Write the answer into the plan file as a note under this task before continuing. If the browser calls `hire`, it must keep working (renaming a wire action is a separate, visible change and not this slice's business); if nothing calls it, remove it from the union.

- [x] **Step 2: Write the failing test**

```ts
test("hire introduces a seat and grants it, and stores no command", async () => {
  const home = freshSignedHome();
  const res = await invitationsAction("hire", { record: home.record, seat: "julian", grantee: "cc/brought" }, home.ctx);
  assert.equal(res.ok, true);
  assert.ok(hasKeyFor("cc/brought", home.keysRoot), "the seat must be met after being hired");
  assert.equal(existsSync(join(home.configDir, "runners.json")), false, "hiring must store no command");
});
```

- [x] **Step 3: Run it and watch it fail**

Run: `TMPDIR=$S TMP=$S TEMP=$S node ../../scripts/with-fresh-tmpdir.mjs node --import tsx --test test/invitations.test.ts`
Expected: FAIL — today `prepareMentionHire` writes a runner entry, so the `runners.json` assertion is the one that goes red. If instead the *first* assertion fails, the fixture is not signed and `hire` refused for an unrelated reason; fix the fixture before reading the result as a finding.

- [x] **Step 4: Rewrite the `hire` branch to introduce and grant**

Replace the `prepareMentionHire` call at `:102` with the introduce-then-grant pair the MCP door already exposes: mint the grantee's key through the same code path `zettel_introduce` uses, then call `grantAtDoor` with the granter the args name. Read `mention-hire.ts` first to see which of its steps were the *grant* (keep those) and which were the *runner* (drop those) — it is 71 lines and the split is legible. Store nothing in `runners.json`.

- [x] **Step 5: Run the tests**

Run: `TMPDIR=$S TMP=$S TEMP=$S node ../../scripts/with-fresh-tmpdir.mjs node --import tsx --test test/invitations.test.ts test/invite.test.ts test/grant-and-mention.test.ts`
Expected: PASS, with baseline's names and no others.

- [x] **Step 6: Typecheck and commit**

```bash
node scripts/typecheck-all.mjs
git add tools/zettel-cli/src/invitations.ts tools/zettel-cli/test/invitations.test.ts
git commit -m "feat(cli): hiring is introducing -- the seat and the grant, and no command"
```

---

## A SECOND gap: the desktop app calls a verb Task 4 deletes — and the audit says do not touch the desktop

Found reviewing Task 2. `apps/desktop/src/main.rs` carries three symbols tied to in-app hiring:

- `:495` — `let mut args: Vec<&str> = vec!["staff", "hire", "--runner", runner];` — the native hire **shells out to `zettel staff hire`**, which Task 4 retires.
- `:513` — `async fn request_mention_hire(...)`, the Tauri command the `@` menu invokes at `hire.ts:107`.
- `:1039` — both registered in `invoke_handler` beside `request_hire`.

**Row 180 does not mention `apps/desktop` at all, and the audit's "What not to touch" section names the desktop app explicitly.** Those cannot both hold: deleting the `staff` verb leaves the desktop shelling out to a verb that no longer exists, and it will fail at runtime rather than at build time, because it is a string in a `Vec<&str>` — nothing typechecks it. **This is Julian's call, not an operator's**, and it is a genuine gap rather than an oversight in the plan. Two shapes it could take: retire the three Rust symbols with Task 4 (which contradicts the audit), or leave them and accept a dead native path until a desktop row picks it up (which ships a button that errors). Recommend the first, in Task 4, with the audit amended — a retired verb behind a live button is the worse of the two.

Until it is decided, **Task 4 must not be considered complete**: retiring `staff` without answering this leaves `main.rs:495` calling a deleted verb.

---

## Task 3: Unpick the hub — ✅ DONE (`3c8b330c`)

**Landed 2026-09-27.** The dispatch consumer is now a mention **reporter**: `mentioned`,
`listening`, and the two surviving refusals (`no thread`, `author-skip`). `listeningPresence`
answers from the waiters alone, the staff reading narrows, `ServeVerbOpts` loses `agentSpawn`, and
`notebookFor`/`recordNameFor` go with the wake they fed. `typecheck-all: clean`.

**THE GATE WENT RED FIRST, on three independent observables** — measured, not asserted. The scene
configures a `runners.json` row matching the mentioned seat exactly, on a signed record where that
seat IS granted, with no session holding it: the shape that used to summon a process. Before the
edit, (1) the supervisor's run directory under `stateDir/agent-runs` held one entry — a REAL
`/usr/bin/false` child, since there is no injected spawn any more; (2) the log line read
`dispatches=["cc/away"]`; (3) the availability frame reported `cc/away` `available: true`. All three
green after. Test: *"a mention of a seat with no live session spawns nothing and says the seat's own
word"* in `test/serve-dispatch.test.ts`.

**Six errors in Task 3's own text, corrected here so the next reader is not misled:**

1. **`ServeOptions` loses `agentSpawn` — wrong interface.** `agentSpawn` was on **`ServeVerbOpts`**
   (`serve-verb.ts:129`), the verb's own options. Butler's `ServeOptions` never carried it. The
   distinction matters because the paired instruction — `ServeOptions.staff` must survive — IS about
   butler's type (`serve.ts:256`), so the two sentences name two different interfaces.
2. **The file list is incomplete by four imports and four call sites.** Removing what it names
   forces: `:48` `accountLabelOf` (fed only the deleted `:1127`); `:29` `createStaffRecordReader`;
   `:50` `branchRootFor` (fed only `supervisor.summon`), and with it `recordNameFor` (`:582-594`)
   and the `basename` import; and **`:49` `readRunnersChecked`/`RunnerEntry` with its four call
   sites** — `:257`/`:263` (the strict boot read and `runnersNow`), `:993`, `:1102`. Task 8 already
   presupposes those are gone ("where `readRunnersChecked` used to be called from `serve-verb.ts`");
   Task 3's list never mentions them.
3. **`:993` is the row-161 site and is not in the list at all.** `listeningPresence.availability`
   folded every configured runner into the rows as `available: true` — that is the exact mechanism
   that made a seat nobody was holding read as present on the page, so it is the most on-subject
   line in the file and the plan omits it.
4. **`serve-dispatch.test.ts` is NOT on Task 5's deletion list**, yet it is the only file that
   injected `agentSpawn` (ten sites) — so Produces' "Task 5 deletes those tests" is false for the
   only tests it applies to, and Step 5's own `git add` line contradicts it by staging the file as
   edited. Dealt with here: six spawn-subject scenes deleted, four narrowed to their surviving
   subject, the staff scene rewritten around introduced seats, one author-skip scene added.
5. **`no thread` keeps no served coverage.** It survives in code, as the plan asks. But a mention
   only ever reaches a record as a reply `object`, and a reply is inside a thread by construction,
   so no door in this suite can mint a mention outside one. Its only coverage is `dispatch.test.ts`'s
   unit tests over `decideDispatch` — which **Task 5 deletes**. Flagged rather than faked; if that
   fact is worth pinning, it needs a unit-level home that outlives `dispatch.ts`.
6. **The `staff:` supplier could not simply drop the keys whose suppliers died.**
   `staff-model.ts`'s `snapshotOf` (`:70`) throws *"the staff reading has the wrong shape"* unless
   `runners`, `running`, `runs` AND `records` are all arrays, and `known-seats.ts`/`margin.ts` both
   parse through it. Dropping `runners`/`records` would have blanked the `@` menu and the margin for
   the whole of this branch. **The snapshot now contains** `runners: []`, `running:
   supervisor.running()`, `runs` (the ledger, still read, still the one thing that can 503 this
   route), `records: []`, `introduced: <every introduced seat, unfiltered>` — and **no `hiring`**,
   which is optional in the validator and optional-chained at `hire.ts:43`, so the desktop `claude`
   choice disappears exactly as Task 6 expects. Verified end to end: `snapshotOf` accepts the shape
   and `fetchKnownSeats` returns the introduced seat with `source: "introduced"`.

**A seventh finding, about the baseline rather than the task.** Global Constraints records 12
expected-red tests. **None of them failed here.** All 199 non-`sync-tracer` files ran in four
chunks: 1,803 passing, **0 failing**, and all twelve names — `zettel edit binds nothing`, `every
command in the package README runs, too`, `the packed tarball installs…`, and the rest — ran and
passed. So that baseline is environment-specific (very likely the 2.2 GB machine temp the plan
itself names, via `with-fresh-tmpdir`), not a property of the branch. **Treat 0 as the baseline from
here**: on this environment any failing name at all is the slice's doing.

**Left standing on purpose:** `createAgentSupervisor` is still constructed. `supervisedWork`,
`pauseRecordMove`'s "an agent is working in this record" guard and the snapshot's `running` all read
through it, all three now answer "nothing", and `tools/butler/src/agent-supervisor.ts`'s own fate is
the open question the plan already flags for Task 6 Step 1 — not Task 3's to settle. `postTimeout`
and `AGENT_TIMEOUT_RECEIPT` stay wired to it and are now unreachable; they go with the supervisor.

### Task 3 as written

`serve-verb.ts` is where the runner was actually wired. Seven imports, nine call sites. Nothing here is subtle, but it is the task most likely to leave a dangling option that typechecks and does nothing — so the test is about the *served surface*, not about the internals.

**Files:**
- Modify: `tools/zettel-cli/src/serve-verb.ts` — imports at `:17`, `:46`, `:47`, `:51`; the `spawn` injection doc at `:129`; `agentSpawn` at `:635`; `staffRecords` at `:644` and `:1131`; `wakeContextFromFile` at `:702`; `decideDispatch` at `:710`; `ensureNotebook` at `:921`; `discoverAccounts` at `:1120`; `detectRunners` at `:1147`
- Test: `tools/zettel-cli/test/serve-verb.ts`'s suite, `test/serve-dispatch.test.ts`, `test/serve-cli-dispatch.test.ts`, `test/roster-absence.test.ts`

**Interfaces:**
- Consumes: Task 1's `MeetSeats` (unchanged shape — `:884` still passes `meet`).
- Produces: `ServeOptions` loses `agentSpawn`. Every test that injected a fake spawn must stop; Task 5 deletes those tests, so leave them failing across Task 3 **only if** they are on Task 5's deletion list, and note which ones in the commit message. A test that is not on that list and goes red here is a real regression.

- [ ] **Step 1: Write the failing test — a mention with no listener spawns nothing and says the seat's word**

```ts
test("a mention of a seat with no live session spawns nothing and says so", async () => {
  const home = await serveFixture();                  // no runners.json, no session holding the seat
  await mention(home, "cc/away");
  const page = await fetchRosterFor(home, "cc/away");
  assert.match(page.word, /hasn't answered here yet|away \(last listening/);
  assert.equal(home.spawns.length, 0, "nothing may be spawned");
});
```

- [ ] **Step 2: Run it**

Run: `TMPDIR=$S TMP=$S TEMP=$S node ../../scripts/with-fresh-tmpdir.mjs node --import tsx --test test/serve-dispatch.test.ts`
Expected: with no runners.json configured this may already pass — which is fine and worth knowing, but then it is not yet a gate on the change. Make it a real gate by adding a `runners.json` that *would* have matched: the assertion `spawns.length === 0` must fail before Task 3's edit and pass after. If you cannot make it fail, say so in the commit message rather than claiming a gate you did not prove.

- [ ] **Step 3: Remove the wiring**

Delete the four imports and every call site listed above. `decideDispatch`'s vocabulary moves rather than vanishing: `no thread` and `author-skip` stay as facts about a mention; `listening` becomes the only positive path; `no grant` moves to the wait door's refusal (`test/wait-claim-refusal.test.ts` is its home); `no runner` ceases to exist. Whatever inline replacement you write for the roster answer, it reports *listening* or the seat's absence word (row 161) and never a runner.

- [ ] **Step 4: Run the served suites**

Run: `TMPDIR=$S TMP=$S TEMP=$S node ../../scripts/with-fresh-tmpdir.mjs node --import tsx --test test/serve-verb.test.ts test/serve-dispatch.test.ts test/serve-cli-dispatch.test.ts test/roster-absence.test.ts test/wait-claim-refusal.test.ts test/mcp-wait.test.ts test/presence-lease-answer.test.ts`
Expected: the new test PASSES; failures confined to files on Task 5's deletion list.

- [ ] **Step 5: Typecheck and commit**

```bash
node scripts/typecheck-all.mjs
git add tools/zettel-cli/src/serve-verb.ts tools/zettel-cli/test/serve-dispatch.test.ts
git commit -m "feat(cli): the served door stops spawning -- listening, or the seat's own word"
```

---

## Task 4: Retire the four verbs — ✅ DONE (`4da2ec47`)

**Landed 2026-09-28**, with Julian's desktop ruling folded in. The four verbs refuse by name:
`zettel <verb> is retired -- <because>: an agent introduces its seat through the MCP door ('zettel
serve' prints the url) and holds it with zettel_wait, which is where a mention of that seat is
delivered.` Red-first was proved by stashing only `src/index.ts` and `src/help.ts`: all four
retired-verb tests failed, all four verbs dispatched. Suite: **1,795 pass / 0 fail across 197
files** (`sync-tracer` excluded and NOT run). `typecheck-all: clean`. `cargo test` in
`apps/desktop`: **40 pass, 0 fail, 2 ignored**.

**Three errors in Task 4's own text, and one thing it could not have known:**

1. **`--help` is intercepted BEFORE dispatch, so a retired-verb branch in `main()` is not enough.**
   Step 1's own test (`runCli([verb, "--help"])`, expecting a non-zero exit) could not have passed
   as the task describes it: `index.ts`'s `if (flags.has("help") || !verb)` gate answers on stdout
   with exit 0 for anything `VERBS` does not carry, so removing the four entries would have turned
   `zettel watch --help` into the front-page shrug — the exact failure the task forbids. The
   refusal is therefore installed at **both** sites (`index.ts:1557` and `:1737`), and
   `RETIRED_VERBS` is declared above the gate rather than beside `usage()`.
2. **The import list is wrong by two lines.** `:19` (`cmdStaff`) and `:21` (`readSessions`) are not
   in it; `:20` and `:23` only PARTLY go — `acknowledgeSeat` (from `watch/index.ts`) and
   `fetchRoster` (from `watch/dispatch.ts`) are still used by `cmdAnswer` and `mintableSeats`. See
   the Task 5 warning below.
3. **A `Map`, not an object literal.** `RETIRED["toString"]` is truthy on a plain object, so a
   mistyped verb would have got a retirement notice instead of the front page — the class
   `help.test.ts`'s own prototype-key gate records. Two control tests pin it.

**Seven files the task's list does not mention, each a real consequence:**

- `settle` printed a pasteable `resume watch:` recipe (`index.ts`'s `resumeWatchCommand`). A
  retired verb in a receipt is a button that errors, so the line now reads `listening again:
  zettel_wait through this host's MCP door (<origin>)` (`index.ts:1090`), with
  `presence-lease-answer.test.ts` re-pointed at it and the two `doesNotMatch` assertions in
  `reply-mentions.test.ts` / `settle.test.ts` kept meaningful.
- `RESUME-TOKEN` and `SERVER-ORIGIN` left `EXAMPLE_PLACEHOLDERS` (`help.ts:66`): the only examples
  that carried them were `watch`'s and `attend`'s, and `help.test.ts` fails a placeholder no example
  uses. `--server <origin>` is still a real option; what it no longer has is an executed example.
- `test/help.test.ts`'s *"human lifecycle help keeps the turnkey and generic adapter doors
  unambiguous"* went with the doors. `help-examples.test.ts` lost the two long-running example
  tests and both names from `LONG_RUNNING`.
- **`tools/zettel-cli/README.md` is gated by `help-examples.test.ts`** (*"every command in the
  package README runs, too"*), which refuses a verb `VERBS` does not carry — so the README's
  `watch`/`attend` lines and the paragraph describing them had to go in this commit.
- `seat-doors.test.ts` lost `["watch", rec]` from its every-write-verb list (the seat refusal is no
  longer what `watch` answers) and its *"watch requires a server origin"* test.
- `test/fixtures/characterization/answer.json` pinned the old wake-file refusal string verbatim;
  one string re-pinned by hand rather than re-recording every verb's golden.
- `scripts/tmp-dir-allowlist.json` names test files by path, so deleting one goes red until the
  entry goes too.

**Three test files whose subject was a retired verb, deleted here rather than left red** (the
baseline is zero, so a red name is a regression): `sessions-verb.test.ts` (7 tests, already on Task
5's list), `branch-root-working-claim.test.ts` (203 lines, **not** on Task 5's list — it drove
`markWorking`'s branch POST through `watch --next --json`, the only door that reached it), and two
CLI-spawning tests inside `watch-verb.test.ts`. That file's **40 `runWatch` tests stay**: they are
facts about the module, not the verb, and they go with the module in Task 5.

### ⚠️ TASK 5 CANNOT RUN ITS `git rm` AS WRITTEN

Two of its deletions have live importers in `index.ts` **after** this commit, and its Step 1 grep
will print them:

- **`src/watch/` is still imported twice**: `acknowledgeSeat` (`index.ts:19`) is `cmdAnswer`'s
  presence-lease acknowledgement, and `fetchRoster`/`RosterFailure` (`:20`) is `mintableSeats`'s
  roster read — the thing that lets a connected-but-never-written seat be mentioned. `git rm -r
  src/watch` breaks the build until those two move somewhere that survives.
- **`src/wake-context.ts` is still imported** (`index.ts:70`): `wakeContextFromFile` is how `answer`
  accepts a wake FILE, which is a documented argument of a surviving verb. That door still works
  (the butler's `mention` event names the file); what no longer exists is a CLI verb that prints
  one, and every prose reference was reworded to say so.

Two answers Task 5 will want, settled by grep here: **`sessions-state.ts` is now runner-only** —
after this commit its only reader is its own `test/sessions-state.test.ts` — and **`staff-verb.ts`'s
`staffListing` is imported by `introduce-seat.test.ts:12`**, which is *not* on the deletion list, so
that test needs a home for its assertion before the module goes.

**Newly dead, reported rather than deleted (out of Task 4's scope):** `lifecycle-log.ts` in full
(`recordLifecycleInvocation` had exactly two callers, both retired; only its own test imports it
now, and nothing writes `lifecycle.jsonl` any more), and `markWorking` in `interaction-state.ts`
(no caller at all; `clearWorking` and `settlementStatus` beside it are still live). `postTimeout`
and `AGENT_TIMEOUT_RECEIPT` are **unchanged** by this task — still wired to
`createAgentSupervisor`'s `onTimeout` at `serve-verb.ts:629`, still unreachable, still going with
the supervisor as Task 3 said. The retired verbs' flags stay declared in `args.ts` per this repo's
own convention for retired options (`index.ts`'s `--port` note).

### Task 4 as written

**Files:**
- Modify: `tools/zettel-cli/src/index.ts` — imports at `:20`, `:22`, `:23`, `:68`; the counter at `:1137`; `sessions` at `:1925`; `staff` at `:1984`; `attend` at `:2014`; `watch` at `:2166` and its counter at `:2192`
- Modify: `tools/zettel-cli/src/help.ts` — `attend` at `:626`, `watch` at `:650`, `sessions` at `:676`, and the cross-references at `:394` and `:417`
- Test: `tools/zettel-cli/test/help.test.ts`, `test/help-examples.test.ts`, `test/cli.test.ts`, `test/args.test.ts`

**Interfaces:**
- Consumes: Task 3's hub, which no longer calls into the runner.
- Produces: the dispatched verb set loses `attend`, `staff`, `watch`, `sessions`. `help-examples.test.ts` executes one **Example** line per verb against a real record — removing a verb removes its example, and that test is the gate that proves the help text and the dispatcher still agree.

- [ ] **Step 1: Write the failing test — the four verbs refuse by name**

```ts
for (const verb of ["attend", "staff", "watch", "sessions"]) {
  test(`${verb} is retired and says so`, async () => {
    const { code, stderr } = await runCli([verb, "--help"]);
    assert.notEqual(code, 0, `${verb} must not dispatch`);
    assert.match(stderr, /retired|no longer/, `${verb} must refuse by name, not with an unknown-verb shrug`);
  });
}
```

A retired verb refuses **by name** — "absence refuses; it never substitutes" is this repository's house law, and a person who typed `zettel watch` deserves a sentence, not a generic usage dump. Point it at `zettel_wait` through the MCP door.

- [ ] **Step 2: Run it**

Run: `TMPDIR=$S TMP=$S TEMP=$S node ../../scripts/with-fresh-tmpdir.mjs node --import tsx --test test/cli.test.ts`
Expected: FAIL — all four still dispatch and exit 0.

- [ ] **Step 3: Remove the four branches and add the named refusal**

Delete the four `else if` branches and the two `countLifecycleInvocation` calls, add a retired-verb table that refuses with one sentence naming `zettel_wait` and the MCP door, and delete the three `help.ts` entries. Fix `help.ts:394` and `:417`, which describe the one-shot watch recipe and the wake file printed by `zettel watch --next --json` — that recipe no longer exists and must not be left describing it.

- [ ] **Step 4: Run the help and CLI gates**

Run: `TMPDIR=$S TMP=$S TEMP=$S node ../../scripts/with-fresh-tmpdir.mjs node --import tsx --test test/cli.test.ts test/help.test.ts test/help-examples.test.ts test/help-not-content.test.ts test/args.test.ts test/characterization-harness.test.ts`
Expected: PASS. `help-examples` is the one to watch — if it still tries to execute a removed verb's example, the help table and the dispatcher have diverged.

- [ ] **Step 5: Typecheck and commit**

```bash
node scripts/typecheck-all.mjs
git add tools/zettel-cli/src/index.ts tools/zettel-cli/src/help.ts tools/zettel-cli/test/cli.test.ts
git commit -m "feat(cli)!: retire attend, staff, watch and sessions -- agents are brought, not run"
```

---

## Task 5: Delete the modules — REWRITTEN 2026-09-28, because it could not run as written

**The original Task 5 opened with `git rm -r tools/zettel-cli/src/watch` and would have broken the build.** Task 4's implementer found why, and the reviewer confirmed each one by grep. Three of the doomed modules still have live importers in code that *survives*, and one has a test importer that is not on any deletion list:

| still imported | by | what it does for a surviving verb |
|---|---|---|
| `watch/index.ts` → `acknowledgeSeat` | `index.ts:19` | `cmdAnswer`'s presence-lease acknowledgement |
| `watch/dispatch.ts` → `fetchRoster`, `RosterFailure` | `index.ts:20` | `mintableSeats`' roster read — what lets a connected-but-never-written seat be mentioned |
| `wake-context.ts` → `wakeContextFromFile` | `index.ts:70` | how `answer` accepts a wake **file**, a documented argument of a surviving verb |
| `staff-verb.ts` → `staffListing` | `test/introduce-seat.test.ts:12`, `:228` | a test that is **not** on the deletion list |

So Task 5 splits. **5a moves the survivors out; 5b deletes.** Deleting first is what the original got wrong, and the mistake is instructive: the plan derived its deletion list from row 180's *intent* rather than from the import graph, and three of eleven modules turned out to be carrying a passenger.

**Settled by grep, so later steps need not re-ask:** `sessions-state.ts` **is** now runner-only (only its own test reads it) — row 180's "if runner-only" resolves to yes, delete it.

### Task 5a: Move the four survivors to homes that outlive the deletion

**Files:**
- Create: `tools/zettel-cli/src/presence-ack.ts` — `acknowledgeSeat`, lifted from `watch/index.ts:237`
- Create: `tools/zettel-cli/src/roster.ts` — `fetchRoster`, `RosterRead`, `RosterFailure`, lifted from `watch/dispatch.ts:56-60`
- Create: `tools/zettel-cli/src/wake-file.ts` — `wakeContextFromFile` and the `WakeContext` type, lifted from `wake-context.ts:18`. *(Note: Task 3 already inlined the **thread** half of `wake-context.ts` into `serve-verb.ts:141` as `threadTouched`; this is the other half, and the two must not drift — if `threadTouched` and this share logic, say so rather than duplicating it silently.)*
- Modify: `tools/zettel-cli/src/index.ts:19`, `:20`, `:70` — re-point the three imports
- Modify: `tools/zettel-cli/test/introduce-seat.test.ts:12` — either re-point `staffListing` or stop using it; **decide by reading `:228`'s assertion.** If that assertion is about *introduced seats* (which its file name suggests), the listing is incidental and the test should assert against the introduction store directly; if it is genuinely about the staff listing, that listing has no home after Task 5b and the test must say what it now means. Report which, with the assertion quoted.

- [ ] **Step 1: Prove the move changes no behaviour, before moving anything**

Run the surviving verbs' tests and record the numbers: `test/presence-lease-answer.test.ts`, `test/unanswered.test.ts`, `test/roster-absence.test.ts`, `test/seat-doors.test.ts`, `test/introduce-seat.test.ts`. These are the tests that exercise `acknowledgeSeat`, `fetchRoster` and the wake file through their real callers. **This is a pure relocation — a function that moves file must keep its name, its signature and its behaviour, so these counts must be identical afterwards.** A changed count means you refactored while moving, which is the one thing this step forbids.

- [ ] **Step 2: Move the code, imports and all**

Copy each function verbatim — do not "tidy" it in transit. Carry its doc comment with it; those comments explain a presence lease and a roster read, and they are the only explanation those mechanisms have. Keep `watch/`'s copies in place for now so the tree compiles at every point.

- [ ] **Step 3: Re-point the three imports in `index.ts` and run the Step 1 tests**

Expected: byte-identical counts to Step 1. Then `node scripts/typecheck-all.mjs` → `typecheck-all: clean`.

- [ ] **Step 4: Commit 5a on its own**

```bash
git add tools/zettel-cli/src/presence-ack.ts tools/zettel-cli/src/roster.ts tools/zettel-cli/src/wake-file.ts tools/zettel-cli/src/index.ts tools/zettel-cli/test/introduce-seat.test.ts
git commit -m "refactor(cli): move the presence ack, the roster read and the wake file out of watch/"
```

A separate commit matters here: if 5b turns out to delete something it should not have, the relocation is worth keeping and should not have to be disentangled from a 3,000-line deletion.

### Task 5b: Delete the nine dead modules — ✅ DONE (`1aeda03c`)

**Landed 2026-09-28** on the second dispatch. 39 files, 13 insertions, **6,786 deletions**; 2,983 source lines of runner. Verified independently by the reviewer: all nine modules and `src/watch/` gone, `notebooks.ts` and `hire.ts` correctly kept, **1,595 pass / 0 fail** across 180 files with the arithmetic closing exactly (1,795 − 85 `watch-*` − 114 others − 1 `suffix-hint`), `typecheck-all: clean`, and the e2e ratchet baseline **byte-unchanged**.

The implementer widened Step 1's gate beyond what was asked — repo-wide across `*.ts,*.mjs,*.js,*.json,*.rs`, plus dynamic `import()` and `export … from` forms — on the grounds that the list had been wrong three times. **No tenth passenger.** It also named the false positives so nobody re-chases them: `butler/src/agent-supervisor.ts:16` mentions `runners-config.ts` in a *comment*, `newsprint/e2e/mention-hire.e2e.ts` shares a name but imports nothing, `apps/desktop/src/tests.rs:192` is a comment.

The three non-deletions, all handled: `suffix-hint.test.ts` 4→3 tests (kept); `mcp-tools.test.ts` narrowed and renamed to *"a granted seat that has never written is mentionable through the door, **and the mention really lands**"*, 114→114; `wake-context.test.ts` → `wake-file.test.ts`, re-pointed, 3→3. The allowlist was **derived by re-running `tmp-dir-gate.test.ts`'s own `callersNow()` logic** rather than trusting the plan's list — 9 removed, 2 renamed, 159→150 entries, re-derived clean afterwards.

**Three errors in this task's text, all bookkeeping rather than substance** — and the contrast is worth noting, because 5b's *substance* held everywhere it mattered (the nine-module list, the two live exclusions, all three non-deletion diagnoses with line numbers, and the allowlist list were each correct against the tree):
1. File Structure said `src/watch/` was **9 files**; it was **6**. Fixed above.
2. This task had **duplicate step numbers** — two "Step 3", two "Step 4" — so the dispatch brief had to renumber them to be sayable. Same class of defect as the Step 1 that was deleted outright: the scaffolding, not the content.
3. Step 4 listed `wake-context` under "entries stranded by Step 3" while parenthetically admitting it was "(renamed, not deleted)", and its closing sentence then named only two renames. A rename is not a stranding. **It cost nothing only because the same step also said to derive the list from the file** — which is the general lesson: an instruction to re-derive survives a wrong list, and a list alone does not.

- [ ] **Step 1: Run the grep, and compare it against this list before deleting anything**

```bash
cd tools/zettel-cli/src
for m in attend dispatch runners-config staff-hire staff-records staff-verb codex-app-server sessions-state wake-context; do
  echo "--- $m"; grep -rn "from \"\(\./\)\?$m\.ts\"" . --include='*.ts' | grep -v "^\./$m\.ts:"
done
grep -rn 'watch/' . --include='*.ts' | grep -v '^\./watch/'
cd ../test && grep -rln 'src/watch\|src/attend\|src/dispatch\|src/runners-config\|src/staff-\|src/codex-app-server\|src/sessions-state\|src/wake-context' . | sort
```

**Expected:** the `src` greps name only other doomed modules (e.g. `staff-verb.ts` importing `runners-config.ts` — both dying) and never a survivor. The `test` grep names the deletion list below **plus `suffix-hint.test.ts`, `mcp-tools.test.ts` and `wake-context.test.ts`**, all three handled in Step 3. **Anything else is a tenth passenger.** This list has been wrong three times. Stop and report rather than improvising.

- [ ] **Step 2: Rename the hire door before deleting anything around it**

```bash
git mv tools/zettel-cli/src/mention-hire.ts tools/zettel-cli/src/hire.ts
git mv tools/zettel-cli/test/mention-hire.test.ts tools/zettel-cli/test/hire.test.ts
```

Then fix `invitations.ts:1`'s import, and the entry for `mention-hire` in `scripts/tmp-dir-allowlist.json` (it names test files **by path**). Leave the module's *contents* alone — Task 2's body is correct and 5c will touch its `ensureNotebook` call, not 5b.

- [ ] **Step 3: Delete the nine, and handle the three non-deletions**

```bash
git rm -r tools/zettel-cli/src/watch
git rm tools/zettel-cli/src/{attend,dispatch,runners-config,staff-hire,staff-records,staff-verb,codex-app-server,sessions-state,wake-context}.ts
git rm tools/zettel-cli/test/{watch-butler-restart,watch-decide,watch-dispatch,watch-leave,watch-queue,watch-resume,watch-seen,watch-verb,watch-writability}.test.ts
git rm tools/zettel-cli/test/{attend-loop,staff-hire,staff-records,staff-verb,runners-config,codex-app-server,sessions-state,dispatch}.test.ts
```

**NOT deleted here:** `notebooks.ts` + `notebooks.test.ts` + `notebook-birth.test.ts` (Task 5c), `mention-hire.ts`/`hire.ts` (never).

The three non-deletions, all three verified accurate by the stopped run:
1. **`test/suffix-hint.test.ts`** — `runWatch` at `:8`, which genuinely dies. Drop the two `runWatch` arms: `:40` (in the test at `:37`) and the arm at `:60` (in the test at `:48`). **Keep the file** — its other two tests exercise `readDir` (`:19`) and `cmdEdit` (`:28`), and `suffixHint` is `src/shelf.ts:221` and survives. Keep its allowlist entry.
2. **`test/mcp-tools.test.ts`** — `decideDispatch` (`:27`), `type RunnerEntry` (`:28`), used at `:788`/`:792` in the test at `:766`, *"a granted seat that has never written is mentionable through the door, and really wakes"*. **Narrow it to its surviving half and RENAME it.** "Mentionable through the door" is `mintableSeats`/`fetchRoster`, alive in `src/roster.ts` since 5a; "really wakes" was the runner. A name still promising a wake would be a lie.
3. **`test/wake-context.test.ts`** — imports `wakeContextFromFile` from the dying `src/wake-context.ts` at `:9`, but that function **survives** at `src/wake-file.ts:29` (5a moved it) and is a documented argument of the surviving `answer` verb. **Re-point to `../src/wake-file.ts`, `git mv` to `wake-file.test.ts`, update its allowlist entry. Do not delete it.**

- [ ] **Step 4: The tmp-dir allowlist, in this same commit**

`scripts/tmp-dir-allowlist.json` names test files **by path** and is gated by `test/tmp-dir-gate.test.ts`, so a deleted file whose entry survives turns the suite red for a reason that is not a regression. **The original 5b never mentioned this file.** Entries stranded by Step 3: `sessions-state`, `staff-hire`, `staff-records`, `staff-verb`, `wake-context` (renamed, not deleted), `watch-leave`, `watch-resume`, `watch-seen`, `watch-verb`, `watch-writability`. `suffix-hint` and `mention-hire`→`hire` are renames or survivors, not removals. **Derive the real list from the file rather than trusting this one.**

- [ ] **Step 3: Typecheck, then the whole suite**

`node scripts/typecheck-all.mjs` → `typecheck-all: clean`. Then all 197 remaining files except `sync-tracer`, in chunks of ~50. **The baseline is ZERO** — 1,795 passing after Task 4 — so any failing name is yours. Expect the count to drop by the deleted files' tests and report the arithmetic: Task 4 reconciled its own −8 exactly, and that is the standard.

- [ ] **Step 4: Report the newly dead, do not delete it**

Task 4 found three things that became unreachable and left them alone, correctly. Check whether 5b makes them deletable and **report** rather than acting:
- `lifecycle-log.ts` in full — `recordLifecycleInvocation`'s only two callers were retired verbs; nothing writes `lifecycle.jsonl` now, and only its own test imports it.
- `markWorking` in `interaction-state.ts` — no caller at all (`clearWorking` and `settlementStatus` beside it stay live).
- `postTimeout` / `AGENT_TIMEOUT_RECEIPT` — still wired to `createAgentSupervisor`'s `onTimeout` (`serve-verb.ts:629`), still unreachable. Task 3 said these go **with the supervisor**, whose fate is Task 6 Step 1's question.

- [ ] **Step 5: Commit**

```bash
git commit -m "refactor(cli): delete the in-app runner -- nine modules and watch/

5a moved out the presence ack, the roster read and the wake file; the typecheck
is the proof nothing else imported these. Two of row 180's eleven are NOT here:
notebooks.ts is load-bearing for zettel_wait and goes in 5c with the memory
abstraction, and mention-hire.ts is the surviving hire door, renamed hire.ts.
Notebook records are untouched: this deletes code, never anyone's writing."
```

---

## Task 5c: Retire the memory abstraction — `zettel_wait` stops carrying a notebook

**Julian's ruling, 2026-09-28.** Row 180 quotes him asking to retire *"the memory abstraction and the notion of staff inside the app"*, and the memory abstraction is the notebook. Asked directly whether a brought agent still receives its notebook on first `zettel_wait`, he chose **no — retire it in full**. Whoever brings an agent supplies its context; that is what BYO means. **Existing notebook records are untouched and stay as ordinary records**, exactly as row 180 says — this removes the code that minted and delivered them, never anyone's writing.

This is separated from 5b because it is a **behaviour change with user-facing copy**, not a deletion, and it deserves its own review.

**Files:**
- Modify: `tools/zettel-cli/src/mcp-tools.ts` — the delivery at `:617-630` (`let notebook`, the `since`-guard, the `resolveDir`/`readOf`/`membersOf` block, and the `...(notebook === undefined ? {} : { notebook })` spread at `:630`); the `:4` `notebookName` import; **and two pieces of user-facing text**: the summary at `:375` (*"a bounded reading of owed mentions with its own cursor and optional notebook"*) and the tool description at `:576` (*"Returns {event, cursor}, plus your granted notebook on the first call (without since); read it before working."*)
- Modify: `tools/zettel-cli/src/hire.ts` (5b's rename of `mention-hire.ts`) — the `ensureNotebook` call and the notebook it creates
- Delete: `tools/zettel-cli/src/notebooks.ts`, `test/notebooks.test.ts`, `test/notebook-birth.test.ts`, and their `tmp-dir-allowlist.json` entries
- Triage: **15 test files mention "notebook"** — `custody`, `host-tracer`, `identity-tracer`, `mcp-tools`, `hire`, `notebook-birth`, `notebooks`, `reading-margin-question`, `sealed-doors`, `serve-verb`, `signed-write-choke`, `staff-verb` (deleted by 5b), `sync-engine`, `txn-door`, `watch-writability` (deleted by 5b). **Most of these almost certainly use notebook-shaped records as incidental fixtures rather than asserting delivery.** Separate the two by reading, not by grepping a count: a fixture keeps working and needs no edit; an assertion about delivery must go or change.

- [ ] **Step 1: Write the failing test — a first wait carries no notebook**

```ts
test("a first wait carries no notebook -- the memory abstraction is retired", async () => {
  const h = await waitFixture();                 // a seat with a notebook record that exists
  const res = await callTool("zettel_wait", { seat: h.seat, record: h.record }, h.ctx);
  assert.equal("notebook" in JSON.parse(res.text), false, "the wait must not carry a notebook");
});
```

**The fixture must have a notebook record that WOULD have been delivered** — a signed record named `notebookName(seat)` with the seat as a member and a non-empty body. Otherwise the assertion passes for the wrong reason and proves nothing. Build it before you change any source, watch the test go red, and say plainly if you cannot make it red.

- [ ] **Step 2: Run it** — expect FAIL: today the response carries `notebook`.
- [ ] **Step 3: Remove the delivery and the two copy strings.** Reword `:375` and `:576` so neither promises a notebook. `:576` currently tells an agent to *"read it before working"* — that instruction must go, not merely lose the noun, or the sentence will tell agents to read something that is never sent.
- [ ] **Step 4: Remove `ensureNotebook` from the hire path**, then delete `notebooks.ts` and its two test files, and their allowlist entries. `notebookName` has no other caller once `:619` is gone — verify by grep rather than assuming.
- [ ] **Step 5: Triage the 15**, then run the whole suite in chunks (never `sync-tracer`). Baseline is **1,795 pass / 0 fail**; report the arithmetic test-by-test.
- [ ] **Step 6: `node scripts/typecheck-all.mjs` → `typecheck-all: clean`**, and check the **ratcheted e2e baseline did not grow** — `mcp-tools.ts` sits inside it, and the stopped 5b run showed this file can add errors there.
- [ ] **Step 7: Commit.** This one has user-visible MCP copy, so note in the message that Task 10's bump is a **minor** on its account as well as the verbs'.


## A gap in row 180, found while inventorying the UI — read before Task 6

Row 180 keeps the `@` menu as the surviving hiring door and deletes the staff surface. **Those two instructions conflict**, and the conflict is not visible from row 180's file list.

The `@` menu's seat list comes from `fetchKnownSeats` (`tools/newsprint/web/.shell/zoom/conversation/known-seats.ts:16-24`), which fetches **`/.well-known/zettel/staff`** and parses it with `snapshotOf` from `.shell/staff-model.ts`. That endpoint is served by `tools/butler/src/serve.ts:1039-1058` from a reader injected as `ServeOptions.staff` (`:254-256`), and the only thing that fills it is `tools/zettel-cli/src/serve-verb.ts:1101` — built from `detectRunners`, `staffRecords` and `discoverAccounts`, all of which Tasks 3 and 5 delete. `.shell/margin.ts` reads the same endpoint on a timer (`primeMarginStaff`, `:312`).

So deleting the staff reader outright would leave the `@` menu — row 180's *replacement* hiring door — with no seats to offer, and the margin polling a 503. The endpoint and `staff-model.ts` therefore **survive in narrowed form**: `fetchKnownSeats` already reads a `snapshot.introduced` array beside `snapshot.runners`, so the change is to keep `introduced` and drop `runners`. This contradicts the audit's §B "retire with A" for the staff *reader*; the staff *page* still goes. Flagged for Julian as an amendment row 180 needs; the plan below assumes the narrowed reader, because the alternative is a hiring door that cannot name anyone.

**Also not in row 180:** `tools/butler/src/agent-supervisor.ts` is in-app agent supervision (its `:139` tells an agent "Being available as staff does not change your role…"). Row 180's list does not mention it. Task 6 Step 1 decides its fate by grep and reports it rather than assuming.

---

## Task 6: Retire the staff page; narrow the staff reader to introduced seats — ✅ DONE (`e08fa5ed`)

**Landed 2026-09-29.** The page, `/.staff/`, `staff.css`, the zoom `#staff` level and its hash
grammar, three e2e scenes and the `place`/`staff` find kinds are gone; the reader is narrowed.
`/.well-known/zettel/staff` keeps its path, loses `runners` and `hiring`, and keeps `running`,
`runs`, `records: []` and `introduced`. **The `@` menu was demonstrated, not asserted:**
`shell-zoom-page.e2e.ts`'s *"mention picker stays compact…"* introduces eight seats through the
real MCP door and the menu offers nine options (the eight plus Hire), green against a live server.
`typecheck-all: clean`; both ratchet baselines byte-unchanged (`929aa288…`, `f01606ec…`). CLI suite
**1,587 pass / 0 fail across 178 files** (`sync-tracer` excluded and NOT run). Newsprint e2e
compared full-run against a baseline worktree at `7d861662`: **65 failing names → 64, none of them
new**; the five that left are the retired scenes.

### Step 1's two answers, by grep

1. **`tools/butler/src/agent-supervisor.ts` IS reachable, and is NOT dead.** `serve-verb.ts:28`
   imports `createAgentSupervisor` and `type AgentWake`, and Task 3 left the supervisor
   constructed: `supervisedWork`, `pauseRecordMove`'s "an agent is working in this record" guard
   and the staff reading's `running` all read through it (all three now answer "nothing"), and
   `tools/butler/test/agent-supervisor.test.ts` still drives it directly. So it was NOT deleted
   here. **If Julian rules it out, these go with it:** `postTimeout` and `AGENT_TIMEOUT_RECEIPT`
   (`serve-verb.ts:605`/`:629`/`:139`, wired to `onTimeout` and unreachable since Task 3), the
   whole notebook briefing paragraph it still carries (`:69-77`, `:119-158`, `:246-254`, unfilled
   since Task 3) including `:139`'s *"Being available as staff does not change your role"*, the
   `running` key of the staff reading, and `agent-runs.jsonl` — which is still the one thing that
   can make that route answer 503. Row 180 never listed it; this is a decision, not a deletion.
2. **Every reader of `runners` off the snapshot, and what each one does now:**
   `staff-model.ts:71,73` (the validator) and `:129` (`staffRows`) — removed with `Runner`,
   `StaffRow`, `hiring`, `HireableRunner`, `HireableAccount`, `mayActOn` and `recordRows`, none of
   which had a caller outside the deleted page. `known-seats.ts:21` — removed; `introduced` is the
   whole list. `hire.ts:41,43,62` — removed with the chooser. `staff.ts:176` — deleted with the
   page. `margin.ts:263,265,282,291,367,389` — **the one the plan's file list misses**: the margin
   has its own parser, not `snapshotOf`, and it REQUIRED `runners`, so dropping the key would have
   made every poll of a current host fail its parse. `runners` is optional there now, defaulting to
   empty, which is what the host already sends.

### Nine errors in Task 6's own text

1. **`known-seats.test.ts` already exists** (89 lines of `grantThenCatchUp` tests). Step 2 says
   "create it if absent — the inventory found no test file for it".
2. **Step 3's expectation is wrong about which test goes red.** It predicts only the second fails.
   **Both did**, and the first is the more interesting one: `snapshotOf` requires `runners`, so a
   reading without the key throws *"the staff reading has the wrong shape"* before any mapping
   happens. That is the validator narrowing, and the plan does not mention it is needed.
3. **Step 2's second snippet cannot prove what it claims.** `{ seat: "cc/old" }` alone is refused
   by the runner shape check, so the test would have gone red on validation rather than on the
   mapping. Written here with a fully valid runner row instead.
4. **`margin.ts` is missing from the file list** (see Step 1's answer 2). Only `margin.test.ts` is
   listed, and its tests pass either way — the parser is what breaks.
5. **`tools/newsprint/web/.shell/margin/view.tsx:137` is missing, and it is a fourth false
   string:** the margin's grant note offered to revoke *"from the staff page"*. Now *"revocable
   later"* — the only revoke surface left is the zoom People panel, which a margin reader cannot
   reach, so naming a place would be a second false direction.
6. **`tools/zettel-cli/test/pack-install.test.ts:148` is missing** and went red: it asserts the
   tarball ships *"all four static pages"*, and `.shell/staff.html` was the fourth. Now asserted as
   the exact three by name rather than as a count.
7. **`desktop-host.ts`'s `desktopHire` is missing.** It invoked `request_hire`, which Task 4
   deleted from the Rust; its only caller was the staff page. Retired here with the two dangling
   invokes the brief already named.
8. **Step 5 removes the only `place` row but keeps the `place` kind.** With Staff gone that kind
   has no producer and no second instance, so `FindKind` loses `place` as well as `staff`. The
   claims those rows carried — every kind is findable, and a row belonging to no record is found by
   name but never offered unasked — moved to `act`, which is the surviving kind with exactly those
   properties, rather than being deleted.
9. **`e2e/shell-mention-menu.e2e.ts` is listed as "modify, do not delete", but both its scenes were
   already red at `7d861662`** — measured, by restoring the pre-Task-6 reader and running them.
   The first asserts `staffReading.runners` equals two configured seats; the second cannot open a
   mention menu at all. Scene 1 is rewritten around what survives (a human who has written is
   offered, an agent-shaped seat is not, and a mention starts nothing) and passes against a live
   server. **Scene 2's subject is gone rather than moved, and that is a finding for Julian:** the
   margin computes "not yet granted on this document" from the reading's `records`, which Task 3
   set to `[]` when `staffRecords` was deleted — so grant-at-send from the margin has been inert
   since Task 3, and restoring it needs a supplier this slice deleted.

**Two false strings left for Task 7, both in Rust:** `apps/desktop/src/updates.rs:140` (*"The app
and its staff will restart after your edits are saved"*) and `src/main.rs:598` (*"Staff will stop
answering until Colophon runs again"*). Neither is a rename: they assert a mechanism that no longer
exists. Left here because Task 6's list stops at the web surface and touching Rust means `cargo
test`.

**One leftover named rather than removed:** `record-menu.ts`'s `render({ archived, hidden })` keeps
its `hidden` option, now always passed `false` — the staff root was its only producer. Removing it
is a `record-menu.ts` + test edit outside this task's list.


**Files:**
- Delete: `tools/newsprint/web/.shell/staff.html` (37), `staff.ts` (610), `staff.css` (92), `staff.test.ts` (645)
- Delete: `tools/newsprint/e2e/shell-staff.e2e.ts` (179), `shell-zoom-staff.e2e.ts` (154), `mention-hire.e2e.ts` (58)
- Delete: `tools/newsprint/web/.shell/zoom/staff-level.test.ts` (141), `tools/butler/test/staff-route.test.ts` (107)
- **Keep, narrowed:** `tools/newsprint/web/.shell/staff-model.ts` (155) and `staff-model.test.ts` (78) — `snapshotOf` survives for `known-seats.ts` and `margin.ts`
- Modify: `tools/newsprint/web/build.mjs:23` (remove the `.shell/staff.ts` entry); `tools/zettel-cli/build.mjs:154-155` (entry) and `:171` (drop `staff.html`, `staff.css` from the copy list)
- Modify: `tools/butler/src/serve.ts:1405-1412` (delete the `/.staff/` static route), keep `:1039-1058` (the JSON reader)
- Modify: `tools/newsprint/web/.shell/shelf.ts:73` (remove the `Staff` link)
- Modify: `tools/newsprint/web/.shell/zoom/index.html:39` (drop `../staff.css`), `:79-81` (drop `#zoom-staff`, `#staff-refusal`, `#staff-list`)
- Modify: `tools/newsprint/web/.shell/zoom/main.ts` — the import at `:32`, `staffHost` at `:51`, `staff`/`hideStaff` at `:67-71`, the level branch at `:278-279` and `:410-426`, and `hideStaff()` at `:403`, `:429`, `:606`, `:629`, `:674`
- Modify: `tools/newsprint/web/.shell/zoom/levels.ts` — `StaffLevel` at `:18-19`, the union at `:21`, `hashFor` at `:42`, `levelFromHash` at `:54` and `:63`
- Modify: `tools/newsprint/web/.shell/zoom/mount.ts:487-491`, `:138`, `:144`, `:572`; `topbar.ts:36`, `:172`, `:199`, `:207`, `:276`, `:281`, `:289-290`, `:309`, `:348`; `find-sources.ts:48`; `find-rank.ts:19`, `:81`; `find.ts:38`, `:55`, `:77`; `sidebar.ts:154-156`, `:167`; `people.ts:115`, `:186`
- Modify: `tools/newsprint/web/.shell/zoom/conversation/hire.ts` — reads the endpoint at `:38`; the `claude` choice at `:43` (gated on `snapshot.hiring.runners`, which Task 3 removes, so the choice disappears); and **`:106`'s `ready.runnerReady !== true` branch plus the `request_mention_hire` invoke at `:107`, which Task 2 left dangling** — see Task 2's consequence 1
- Modify tests, do not delete: `.shell/margin.test.ts` (33 hits), `css-contract.test.ts:23-26,606,618,622,624`, `zoom/topbar.test.ts` (15 hits), `zoom/levels.test.ts:60,61,69,70,74,396`, `zoom/find.test.ts:9,146-158`, `zoom/find-rank.test.ts`, `zoom/people.test.ts:65,93`, `zoom/sidebar.test.ts:77,132,134,141`, `zoom/motion.test.ts:1003`, `.shell/shelf.test.ts:110`, `zoom/conversation/{view,mount}.test.ts`, `e2e/shell-mention-menu.e2e.ts`, `e2e/shell-zoom-page.e2e.ts:2358-2365`

**Interfaces:**
- Consumes: Tasks 3 and 5, which removed the runner half of the reader.
- Produces: `/.well-known/zettel/staff` keeps its path and its `{ introduced: [...] }` shape and **loses `runners`**. `fetchKnownSeats` keeps its signature `(fetcher?: typeof fetch) => Promise<readonly KnownSeat[]>` and returns only `source: "introduced"` seats. `snapshotOf` keeps its name and its export site (`.shell/staff-model.ts`). Do not rename the endpoint in this task — a path rename is a visible change deserving its own row, and `margin.ts`, `hire.ts` and `known-seats.ts` all hardcode it.

- [ ] **Step 1: Settle the two open questions by grep, and write the answers here**

```bash
grep -rn "agent-supervisor" tools/ apps/ --include='*.ts' --include='*.rs' | grep -v node_modules
grep -rn "snapshot.runners\|\.runners\b" tools/newsprint/web/.shell --include='*.ts' | grep -v test
```

First tells you whether `agent-supervisor.ts` is reachable from anything that survives; second tells you every place that reads `runners` off the snapshot and so must stop. Write both answers into this task as a note before editing. Do not assume `agent-supervisor.ts` goes — row 180 does not list it, so its removal needs evidence or Julian.

- [ ] **Step 2: Write the failing test — the `@` menu still names an introduced seat with no runners anywhere**

```ts
test("the @ menu offers introduced seats when the host has no runners at all", async () => {
  const seats = await fetchKnownSeats(stubFetch({ introduced: [{ seat: "cc/brought", purpose: "review" }] }));
  assert.deepEqual(seats.map(s => s.seat), ["cc/brought"]);
  assert.equal(seats.every(s => s.source === "introduced"), true);
});

test("a snapshot that still carries runners does not offer them", async () => {
  const seats = await fetchKnownSeats(stubFetch({ runners: [{ seat: "cc/old" }], introduced: [] }));
  assert.deepEqual(seats, [], "a leftover runner entry must not appear in the menu");
});
```

Put these in `tools/newsprint/web/.shell/zoom/conversation/known-seats.test.ts` (create it if absent — the inventory found no test file for it, which is itself worth fixing here).

- [ ] **Step 3: Run them**

Run: `node scripts/with-fresh-tmpdir.mjs npx vitest run tools/newsprint/web/.shell/zoom/conversation/known-seats.test.ts`
Expected: the second test FAILS — today `fetchKnownSeats` maps `snapshot.runners` into the list with `source: "hired"`. If both pass immediately, your stub is not shaped like the real snapshot; check it against `snapshotOf` before believing it.

- [ ] **Step 4: Narrow `fetchKnownSeats` and the reader**

Drop the `snapshot.runners.map(...)` clause from `known-seats.ts:21`, leaving the `introduced` clause. In `serve-verb.ts:1101`, rebuild the reader to report introduced seats only. Rewrite the doc comment at `known-seats.ts:11-15`, which currently says "introduced … **and hired (a runner, named by the person at the hire)**" — that clause becomes false here, and a stale comment describing a retired mechanism is exactly what this repository's prose rule forbids.

- [ ] **Step 5: Delete the page and its routes, then fix every referrer**

Delete the files listed above; remove the build entries; delete `serve.ts:1405-1412`; remove the `shelf.ts:73` link; strip the staff markup and stylesheet link from `zoom/index.html`; remove `StaffLevel` and its hash grammar from `levels.ts`; remove the level branch and mount from `zoom/main.ts`; remove the `place`/`staff` rows from `find-sources.ts:48` and the `staff` member of `FindKind` (`find-rank.ts:19`, its rank at `:81`, the label at `find.ts:38`); reword the three find/sidebar strings that enumerate "records, passages, conversations and staff" (`find.ts:55`, `:77`, `sidebar.ts:167`) and the two `people.ts` sentences (`:115`, `:186`).

- [ ] **Step 6: Run every suite the inventory named**

Run: `node scripts/with-fresh-tmpdir.mjs npx vitest run tools/newsprint tools/butler`
Expected: the two new tests pass; the "modify, do not delete" tests pass after their staff assertions are updated. `css-contract.test.ts` is the informative one — it asserts `staff.css` resolves the shared dark tokens, and that assertion must be *removed*, not made vacuous. Then `npx playwright test` for the e2e set, remembering that three scenes are deleted and `shell-zoom-page.e2e.ts:2358-2365` is edited.

- [ ] **Step 7: Typecheck and commit**

```bash
node scripts/typecheck-all.mjs
git commit -m "feat(newsprint): retire the staff page; the @ menu reads introduced seats

The staff page, its route, its stylesheet and its three e2e scenes go. The
staff READER does not: the @ menu row 180 keeps as the hiring door reads its
seat list from /.well-known/zettel/staff, and the margin polls the same
endpoint, so deleting it would leave the replacement door unable to name
anyone. The endpoint keeps its path and loses its runners, offering introduced
seats only."
```

---

## Grant-at-send from the margin: RETIRED by ruling, 2026-09-29

**Task 3 broke it and the reviewer approved Task 3 without noticing.** `serve-verb.ts` used to supply `records: staffRecords(shelf.docs)`; Task 3 deleted `staffRecords` and wrote `records: []`. But `margin.ts:284` finds the current record in that array to learn its `founder`/`granted`/`revoked` — the state grant-at-send needs to know a seat is not yet granted here. With an empty array the `find` is always `undefined` and `staffFor` returns `emptyMentionStaff()`, so mentioning an agent from the margin stopped granting it.

The line read as staff machinery being zeroed. It was **record grant state that merely lived in the staff reader** — which is why a review that traced `listeningPresence` carefully still walked past it.

**Julian's ruling:** let it go. Row 180 makes the `@` menu the hiring door, and that one works — Task 6 demonstrated it against a live server, introducing eight seats through the real MCP door and getting nine options back. The margin's version retires with the staff reader.

**Consequences to carry:**
- **Task 10 must list this in the changelog.** A capability that worked is gone; that is user-visible whether or not anyone asks for it, and it was not row 180's request.
- `shell-mention-menu.e2e.ts`'s second scene stays dead — its subject no longer exists. Task 6 rewrote scene 1 around what survives.
- **`margin.ts`'s staff reading is now dead weight**: it still polls `/.well-known/zettel/staff` on a timer to compute something that is always empty. Not this slice's to remove, but it should not be left indefinitely — file a row.
- `records: []` stays in the snapshot only because `margin.ts`'s own parser requires the key. That is now the whole of its job.

---

## Task 7: `staff` becomes `agent` in the words and the classes

Row 158 ruled the UI word is *agents*; row 180 names `zoom-disc-staff` → `zoom-disc-agent`. This task is the rename, and it comes last because it is the one task that is pure search-and-replace risk: **do not run a bulk `sed` over these files.** Fresh assertions written in Tasks 1-6 contain the word "staff" in test names and comments deliberately, and a sweep inverts them. Targeted edits only.

**Files:**
- Modify: `tools/newsprint/web/.shell/zoom/topbar.ts:45-47` — `discKindFor`'s return type `"you" | "staff" | "person"` becomes `"you" | "agent" | "person"`, and the returned literal changes
- Modify: `tools/newsprint/web/.shell/zoom/people.ts:139` — the **only inline literal**: `person.seat === seat ? "you" : agent ? "staff" : "person"`
- Modify: `tools/newsprint/web/.shell/zoom.css:498` — `.zoom-disc-staff` → `.zoom-disc-agent` (and the comment at `:495-497`)
- Modify tests that assert the class by name: `zoom/topbar.test.ts:42`, `:257`; `zoom/conversation/view.test.ts:193`
- Untouched by design: the six sites that build the class as `zoom-disc-${kind}` (`topbar.ts:332`, `sidebar.ts:146`, `door.ts:214`, `passage-page.ts:76`, `documents-view.ts:245`, `conversation/view.ts:70`) need no edit — they follow `discKindFor`
- Modify: `tools/butler/src/agent-supervisor.ts:139` — Task 6 Step 1 found the module **IS reachable** (`serve-verb.ts:28` imports `createAgentSupervisor`; `supervisedWork`, `pauseRecordMove`'s guard and the reading's `running` key all read through it), so it survives and this string is yours
- **Two false strings in the Rust, added 2026-09-29 by Julian's ruling.** Neither is a rename — both assert a mechanism that no longer exists, so they need rewriting: `apps/desktop/src/updates.rs:140` (*"The app and its staff will restart after your edits are saved"*) and `apps/desktop/src/main.rs:598` (*"Staff will stop answering until Colophon runs again"*). Nothing restarts or stops answering now; say what actually happens. Re-run `cargo check` after — and note `build.rs` needs `sidecar/node-aarch64-apple-darwin` and `sidecar/dist`, which a worktree lacks; symlink them from the primary, run, then **remove them again**

**Interfaces:**
- Consumes: Task 6's deletions (so no deleted file is renamed).
- Produces: `discKindFor` returns `"you" | "agent" | "person"`. Every consumer interpolates it, so the type is the whole contract.

- [ ] **Step 1: Write the failing test**

```ts
test("an agent seat's disc is classed agent, not staff", () => {
  const bar = mountTopbar({ seats: ["cc/brought"], self: "julian" });
  assert.ok(bar.querySelector(".zoom-disc-agent"), "the agent disc must carry the agent class");
  assert.equal(bar.querySelector(".zoom-disc-staff"), null, "and must not carry the retired one");
});
```

- [ ] **Step 2: Run it** — expect FAIL on the first assertion (the class is still `zoom-disc-staff`).

- [ ] **Step 3: Rename, in the four places that decide it**

`discKindFor`'s type and literal; `people.ts:139`'s inline literal; the CSS selector; the three test assertions. Nothing else — `grep -rn 'zoom-disc-staff' tools/` must come back empty afterwards, and `grep -rn 'zoom-disc-agent' tools/` must show the CSS rule plus the tests, with the six interpolation sites unchanged.

- [ ] **Step 4: Prove the accessible name did not change**

The inventory established that the `"staff"` kind never reaches an `aria-label` or `title` — `topbar.ts:338`, `door.ts:219` and `passage-page.ts:81` branch only on `"you"`. Confirm that still holds: `grep -n 'aria-label\|\.title' tools/newsprint/web/.shell/zoom/{topbar,door,passage-page}.ts` and check no line interpolates `kind`. If one does, this rename changes what a screen reader says and needs a copy decision, not a find-and-replace.

- [ ] **Step 5: Run the zoom suites**

Run: `node scripts/with-fresh-tmpdir.mjs npx vitest run tools/newsprint/web/.shell/zoom`
Expected: PASS. Then the zoom e2e scenes.

- [ ] **Step 6: Typecheck and commit**

```bash
node scripts/typecheck-all.mjs
git commit -m "refactor(newsprint): the disc of an agent is classed agent (row 158)"
```

---

## Task 8: `runners.json` is ignored by name

- [ ] **Step 1: Write the failing test**

```ts
test("an existing runners.json is ignored with one line naming Working here", async () => {
  const home = freshHome();
  writeRunners(home, [{ seat: "cc/old", argv: ["echo"] }]);
  const { stderr } = await serveOnce(home);
  assert.match(stderr, /runners\.json/, "the file must be named");
  assert.match(stderr, /Working here/, "and the replacement must be named too");
});
```

- [ ] **Step 2: Run it** — expect FAIL (today the file is read, not announced).
- [ ] **Step 3: Add the notice** at startup where `readRunnersChecked` used to be called from `serve-verb.ts`. One line. It names the file, says in-app runners are retired, and names *Working here* as where an agent is brought instead. Never silent: a person who configured runners deserves to learn their config stopped mattering.
- [ ] **Step 4: Run it** — expect PASS.
- [ ] **Step 5: Commit** — `git commit -m "feat(cli): name a stale runners.json instead of ignoring it quietly"`

---

## Task 9: `bootstrap`'s sentences describe a brought agent

Row 162 keeps `bootstrap`; row 180 says its runner and worktree sentences are rewritten for a brought agent.

- [ ] **Step 1** — `grep -n "runner\|worktree\|argv" tools/zettel-cli/src/bootstrap*.ts tools/zettel-cli/src/help.ts` and read every sentence that describes how an agent is started.
- [ ] **Step 2** — Write the test that the bootstrap output names the MCP door and never a runner argv: `assert.doesNotMatch(out, /runner|argv/)` plus `assert.match(out, /zettel mcp|\.well-known\/zettel\/mcp/)`.
- [ ] **Step 3** — Run it; expect FAIL on the `runner` match.
- [ ] **Step 4** — Rewrite the sentences: an agent is brought, connects over MCP, introduces its seat, holds it with `zettel_wait`. Keep "first live agent runs against a scratch record only" — row 180 says that one stays, for brought agents too.
- [ ] **Step 5** — Run; expect PASS. Commit.

---

## Task 10: Version, changelog, board

- [ ] **Step 1: Derive the bump, do not type it**

```bash
node -e 'const v=require("./tools/zettel-cli/package.json").version;
const h=require("node:fs").readFileSync("./tools/zettel-cli/CHANGELOG.md","utf8").split("\n").find(l=>/^##\s/.test(l));
if(!h.includes(v)) { console.error(`ABORT: manifest ${v} is not the newest heading ${h}`); process.exit(1); }
console.log("current:", v);'
```

Abort on mismatch — `main` moves under long work, and a number read twenty minutes ago is a collision waiting to happen. **Minor**: four verbs a reader of the help text must unlearn.

- [ ] **Step 2: Write the entry**, one bullet per change, in the names people see. Draft:
  - `Agents you bring answer mentions; Colophon no longer starts agents itself. Introduce a seat, connect it over MCP, and it is told when it is mentioned.`
  - `The attend, staff, watch and sessions commands are retired; each says so and points at the MCP door.`
  - `A leftover runners.json is named on startup instead of being read.`

  Then read it as someone deciding whether to update: no implementation detail, no line counts, no "seamless".

- [ ] **Step 3** — `node --test test/version.test.ts` (it fails when the newest entry is not the manifest's, or has no bullets).
- [ ] **Step 4** — Mark row 180 landed in `docs/task-board.md` with the merge commit, **in its own commit on main after the merge**, never mixed with code.
- [ ] **Step 5** — Commit the version and changelog together with the code they describe.

---

## Task 11: The merge gate

- [ ] `node scripts/typecheck-all.mjs` → `typecheck-all: clean`. If red, check whether `main` is red too before assuming it is yours.
- [ ] CLI suite in chunks of 50, compared against the recorded baseline **by name**.
- [ ] `packages/` suites and the newsprint suites touched by Tasks 6-7.
- [ ] `realpath node_modules/@zettel/model` — confirm it resolves **inside** this worktree. Green from the primary's packages is not green.
- [ ] Ask the merge question in so many words before merging, and leave the primary on `main`.

## Self-Review

**Spec coverage against row 180.** Covered: the module list (Tasks 1-5); the `spawn` hook (3); `identity-door`'s hired test (1); the four verbs (4); dispatch's vocabulary shrink and `no grant` moving to the wait door (3); hiring as introducing (2); `runners.json` ignored by name (8); `bootstrap`'s sentences (9); notebook records untouched (stated in Global Constraints and Task 5's commit). **Not covered here, by design:** the zoom `#staff` level, `.shell/staff.*`, `/.staff/`, and the staff→agent string and class rename — Tasks 6-7, blocked on the inventory. **Julian's, not an operator's:** `CLAUDE.md`'s "runner argv is the enforcement boundary" and "no browser-editable runner config without the native hire door" sentences, now moot; `CLAUDE.md`/`AGENTS.md` also describe `zettel watch`'s dispatch rule and the doorbell, which Task 4 retires — those sentences need his hand, and this plan must not edit them.

**Type consistency.** `MeetSeats` keeps its shape across Tasks 1 and 3 (checked: `serve-verb.ts:884` and `mcp-tools.ts:2049` are the only two callers and neither changes). `strangerSeatRefusal` and `unmetGranteeRefusal` keep their signatures and their wording. `decideDispatch` disappears rather than changing shape, so no caller inherits a changed return type.

**Known risk this plan does not remove.** Task 3's gate is the weakest: if a fixture has no `runners.json`, the "spawns nothing" assertion passes before the change and proves nothing. Step 2 says to make it fail first and to say so if it cannot. A vacuous gate here would let a spawn path survive under a green suite, which is the failure this repository has met before.
