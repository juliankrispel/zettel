# Retire In-App Runners, Staff and Notebooks — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove the in-app runner — the machinery that spawns an agent session under a runner's argv when a mention arrives — so that the only way an agent answers in Colophon is by being brought: a seat introduces itself, holds the seat through `zettel_wait`, and is told when it is mentioned.

**Architecture:** This is not a leaf deletion. Eleven doomed modules have 22 import sites, and the ones that matter are in files that **survive**: `mcp-tools.ts` (the MCP door), `identity-door.ts` (the grant door), `invitations.ts` (the `hire` action) and `serve-verb.ts` (the hub, which imports seven of them). So the work runs inwards: first change the two gates that read `runners.json`, then unpick the hub, then retire the verbs, and only then delete the modules — each step leaving a tree that compiles and a suite that runs. The deletions are the last task, not the first.

**Tech Stack:** TypeScript, run through `tsx` type-stripping (so **types are not checked by the suite** — see Global Constraints); `node --test` for the CLI suite; Vitest for packages; Playwright for newsprint e2e.

**Spec:** `docs/task-board.md` row 180 (the decision, with its exact file list and its "What replaces it, exactly" paragraph) and `docs/superpowers/audits/2026-09-26-redundancy-audit.md` §C plus its 2026-09-27 amendment. Row 180 is the authority; where this plan and row 180 disagree, row 180 wins and the plan is wrong.

## Global Constraints

- **`node scripts/typecheck-all.mjs` must print `typecheck-all: clean` before any merge.** The suites run through esbuild/tsx, which strip types without checking them, so a type-incorrect file passes every test and merges. `main` carried 88 type errors for four releases exactly this way. Running the tests is not running the typecheck.
- **Compare suites against the merge base by failing test NAME, not by count.** Equal counts with different names is a regression in disguise.
- **Measured baseline on this worktree, `cc/retire-runners` at `a2060ce6` (chunk aa of 4, 50 files):** three pre-existing failures, all server-spawn lifecycle tests, all environmental (agent sandbox cannot spawn/bind as the test expects) — `zettel edit binds nothing: it exits, and the server it names is still serving this document`; `killing zettel edit in flight leaves the server serving — same process, same epoch`; `two concurrent ensureServer calls yield ONE server, and both connect to it`. These three are **expected red** and are not this slice's doing. Chunks ab/ac/ad were still running when this plan was written: **re-establish the full baseline before Task 1 and record every failing name**, because a name not on the list is yours.
- **Running the CLI suite in this sandbox needs `TMPDIR` pointed somewhere writable.** `scripts/with-fresh-tmpdir.mjs` exits **rc=1 with zero output** — silently — when its one `mkdtempSync` hits the machine temp (currently 2.2 GB, 40+ hours of leaked fixtures). Run suites as `TMPDIR=<scratch> TMP=<scratch> TEMP=<scratch> node ../../scripts/with-fresh-tmpdir.mjs node --import tsx --test test/*.test.ts`, and in **chunks of ~50 files** — the full 200-file glob dies silently in this environment even with TMPDIR set.
- **Version and changelog in the same commit as the change.** Derive the bump: read the live `tools/zettel-cli/package.json`, assert it matches the newest `CHANGELOG.md` heading, increment from there — never type a number read earlier. This slice **removes verbs a reader of the help text must unlearn**, so it is a **minor**, not a patch.
- **Changelog copy guard.** Entries go in the native update dialog. Say what the person can do now or which annoyance is fixed, in the names they see in the app; one change per bullet; no implementation detail, no "seamless"/"robust".
- **Nothing is deleted from any record.** Notebook records stay as ordinary records. This slice deletes code, never anyone's writing.
- **Never `git add -A` or `git add .`** — stage explicit paths. Record files appear from other live seats at any moment.
- **`runners.json` is ignored by name, never silently.** An existing file gets one line naming *Working here*. Absence refuses; it never substitutes.

---

## File Structure

**Gates that change behaviour (survive):**
- `tools/zettel-cli/src/mcp-tools.ts` — the stranger gate `withMetSeat` (line ~420) loses its `runners.json` branch; `MeetSeats` and the `notebookName` import go.
- `tools/zettel-cli/src/identity-door.ts` — the grant door's unmet-grantee gate (lines 556-559) loses its `runners.json` escape hatch.
- `tools/zettel-cli/src/invitations.ts` — the `hire` action (line ~102) becomes introduce-only.

**The hub (survives, heavily edited):**
- `tools/zettel-cli/src/serve-verb.ts` — imports seven doomed modules (lines 17, 46, 47, 51) and wires them at lines 635 (`agentSpawn`), 644/1131 (`staffRecords`), 702 (`wakeContextFromFile`), 710 (`decideDispatch`), 921 (`ensureNotebook`), 1120 (`discoverAccounts`), 1147 (`detectRunners`).

**The verb surface (survives, four verbs removed):**
- `tools/zettel-cli/src/index.ts` — `sessions` (1925), `staff` (1984), `attend` (2014), `watch` (2166), plus imports at 20, 22, 23, 68 and the lifecycle counters at 1137/2192.
- `tools/zettel-cli/src/help.ts` — the `attend` (626), `watch` (650) and `sessions` (676) entries, and the cross-references at 394 and 417.

**Deleted outright (11 modules, 1 config, ~3,150 lines):**
- `tools/zettel-cli/src/watch/` (9 files, 1,113 lines) · `attend.ts` (345) · `dispatch.ts` (63) · `runners-config.ts` (128) · `staff-hire.ts` (370) · `staff-records.ts` (58) · `staff-verb.ts` (331) · `notebooks.ts` (98) · `mention-hire.ts` (71) · `wake-context.ts` (46) · `codex-app-server.ts` (386) · `sessions-state.ts` (143, only if the audit's "if runner-only" proves true — Task 5 decides it by grep, not by assumption)

**Deleted tests (~4,100 lines):** `watch-*.test.ts` (9), `attend-loop`, `staff-hire`, `staff-records`, `staff-verb`, `runners-config`, `wake-context`, `mention-hire`, `notebooks`, `notebook-birth`, `codex-app-server`, `dispatch`, `sessions-state`, `sessions-verb`.

**UI surface:** filled in by Tasks 6-7 from the inventory in `docs/superpowers/plans/2026-09-27-retire-in-app-runners-ui-inventory.md`.

---

## Task 1: The met-predicate loses its runners.json branch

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

Use the file's existing fixture helpers rather than inventing `freshHome`/`writeRunners`/`introduceSeat`; read the top of `mcp-tools.test.ts` and reuse whatever it already calls its harness. If no `writeRunners` helper exists, write the file directly with `writeFileSync(join(configDir, "runners.json"), JSON.stringify({ runners: [...] }))` in the shape `runners-config.ts` parses — check that shape by reading `readRunnersChecked` before writing the test, not after it fails.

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

## Task 2: The `hire` action becomes introducing

**Files:**
- Modify: `tools/zettel-cli/src/invitations.ts:1` (the `prepareMentionHire` import), `:38` (the action union), `:102` (the `hire` branch)
- Test: `tools/zettel-cli/test/invitations.test.ts`, `tools/zettel-cli/test/mention-hire.test.ts` (read it for the behaviour being replaced, then delete it in Task 5)

**Interfaces:**
- Consumes: Task 1's narrowed gates — an agent is met by introducing, so `hire` has nothing left to do but mint the seat name and the grant.
- Produces: the action union at `:38` drops `"hire"` **only if** Task 2's investigation shows no caller sends it; otherwise `hire` survives as an alias that introduces. Decide by grep (Step 1), and whichever way it goes, record the decision in the commit message — Task 6's UI work needs to know which name the browser calls.

- [ ] **Step 1: Find out who calls the `hire` action, before changing it**

```bash
grep -rn '"hire"' tools/newsprint tools/butler tools/zettel-cli/src apps/desktop --include='*.ts' --include='*.rs' --include='*.html' | grep -v node_modules
```

Write the answer into the plan file as a note under this task before continuing. If the browser calls `hire`, it must keep working (renaming a wire action is a separate, visible change and not this slice's business); if nothing calls it, remove it from the union.

- [ ] **Step 2: Write the failing test**

```ts
test("hire introduces a seat and grants it, and stores no command", async () => {
  const home = freshSignedHome();
  const res = await invitationsAction("hire", { record: home.record, seat: "julian", grantee: "cc/brought" }, home.ctx);
  assert.equal(res.ok, true);
  assert.ok(hasKeyFor("cc/brought", home.keysRoot), "the seat must be met after being hired");
  assert.equal(existsSync(join(home.configDir, "runners.json")), false, "hiring must store no command");
});
```

- [ ] **Step 3: Run it and watch it fail**

Run: `TMPDIR=$S TMP=$S TEMP=$S node ../../scripts/with-fresh-tmpdir.mjs node --import tsx --test test/invitations.test.ts`
Expected: FAIL — today `prepareMentionHire` writes a runner entry, so the `runners.json` assertion is the one that goes red. If instead the *first* assertion fails, the fixture is not signed and `hire` refused for an unrelated reason; fix the fixture before reading the result as a finding.

- [ ] **Step 4: Rewrite the `hire` branch to introduce and grant**

Replace the `prepareMentionHire` call at `:102` with the introduce-then-grant pair the MCP door already exposes: mint the grantee's key through the same code path `zettel_introduce` uses, then call `grantAtDoor` with the granter the args name. Read `mention-hire.ts` first to see which of its steps were the *grant* (keep those) and which were the *runner* (drop those) — it is 71 lines and the split is legible. Store nothing in `runners.json`.

- [ ] **Step 5: Run the tests**

Run: `TMPDIR=$S TMP=$S TEMP=$S node ../../scripts/with-fresh-tmpdir.mjs node --import tsx --test test/invitations.test.ts test/invite.test.ts test/grant-and-mention.test.ts`
Expected: PASS, with baseline's names and no others.

- [ ] **Step 6: Typecheck and commit**

```bash
node scripts/typecheck-all.mjs
git add tools/zettel-cli/src/invitations.ts tools/zettel-cli/test/invitations.test.ts
git commit -m "feat(cli): hiring is introducing -- the seat and the grant, and no command"
```

---

## Task 3: Unpick the hub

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

## Task 4: Retire the four verbs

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

## Task 5: Delete the modules and their tests

Last, not first — by now nothing imports them, and this task proves it.

**Files:** the 11 modules and `watch/`, listed under File Structure, plus their tests.

**Interfaces:**
- Consumes: Tasks 1-4, which removed all 22 import sites.
- Produces: nothing. If anything still imports a deleted module, the typecheck says so — which is the point of running it here.

- [ ] **Step 1: Prove nothing imports them any more**

```bash
cd tools/zettel-cli/src
for m in attend dispatch runners-config staff-hire staff-records staff-verb notebooks mention-hire wake-context codex-app-server sessions-state; do
  echo "--- $m"; grep -rn "from \"\(\./\)\?$m\.ts\"" . --include='*.ts' | grep -v "^\./$m\.ts:"
done
grep -rn 'watch/' . --include='*.ts' | grep -v '^\./watch/'
```

Expected: no output at all. Any line printed is a site Tasks 1-4 missed — fix it there, in a commit of its own, before deleting.

- [ ] **Step 2: Decide `sessions-state.ts` by evidence**

Row 180 says "`sessions-state.ts` **if runner-only**". Grep it: `grep -rn "sessions-state" tools/ packages/ apps/ --include='*.ts' --include='*.rs' | grep -v node_modules`. If the only survivors are the deleted verbs, delete it. If the butler, the desktop app or a surviving verb reads session state, **keep it** and say so in the commit message. Do not resolve this by assumption; the audit flagged it as a question precisely because it looked like both.

- [ ] **Step 3: Delete**

```bash
git rm -r tools/zettel-cli/src/watch
git rm tools/zettel-cli/src/{attend,dispatch,runners-config,staff-hire,staff-records,staff-verb,notebooks,mention-hire,wake-context,codex-app-server}.ts
git rm tools/zettel-cli/test/{watch-butler-restart,watch-decide,watch-dispatch,watch-leave,watch-queue,watch-resume,watch-seen,watch-verb,watch-writability}.test.ts
git rm tools/zettel-cli/test/{attend-loop,staff-hire,staff-records,staff-verb,runners-config,wake-context,mention-hire,notebooks,notebook-birth,codex-app-server,dispatch,sessions-verb}.test.ts
```

`sessions-state.ts` and `sessions-state.test.ts` only if Step 2 said so.

- [ ] **Step 4: Typecheck, then run the suite in chunks**

Run: `node scripts/typecheck-all.mjs` — expect `typecheck-all: clean`. Then the CLI suite in chunks of 50, comparing **failing names** against the Global Constraints baseline. The three environmental server-spawn names are expected; anything else is yours.

- [ ] **Step 5: Commit**

```bash
git commit -m "refactor(cli): delete the in-app runner -- 11 modules, ~3,150 lines

Nothing imported them after the four preceding commits; the typecheck is the
proof. Notebook records are untouched: this deletes the code that minted them,
never anyone's writing."
```

---

## Tasks 6-7: the staff UI surface and the staff→agent rename

**Blocked on inventory.** These two tasks cover the zoom shell's `#staff` level, `.shell/staff.{html,ts,css}` + `staff-model.ts`, the `/.staff/` route in `tools/butler/src/serve.ts`, the newsprint build entries, and the complete `zoom-disc-staff` → `zoom-disc-agent` class rename with its CSS selectors. Writing them without the exact file:line inventory would put placeholders in a plan whose whole job is to have none, so they are deliberately unwritten here and are filled from the survey now running. **Do not start Task 6 until they are written.** Tasks 1-5 are independent of them and can proceed.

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
