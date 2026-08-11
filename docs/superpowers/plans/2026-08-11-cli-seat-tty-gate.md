# CLI Seat TTY-Gate Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make `zettel init` tell the truth about the seat it stores, and make the newsprint e2e suites name their seat, so ten currently-red gates run.

**Architecture:** Two independent halves that share one cause. The CLI half adds a line of output to `persistSeat` and `cmdGlobalSeat`; no seat-resolution logic changes. The e2e half adds `seat` to the harness's returned `Session`, then names that seat at each write call site and gives every CLI-setup assertion the process output as its failure message. A final task corrects the source finding in place and files the roadmap row it was blocked on.

**Tech Stack:** TypeScript, Node's built-in `node:test` runner (CLI tests), Vitest (unit), Playwright (e2e), pnpm workspaces.

**Spec:** `docs/superpowers/specs/2026-08-10-cli-seat-tty-gate-design.md`. Read it first — this plan does not restate its evidence or its reasoning.

## Global Constraints

- **The TTY gate is not touched.** `resolveSeat`, `requireAgent`, and `allowGlobal: process.stdin.isTTY` are out of scope. Ratified by Julian on 2026-08-10; a change there is a different slice.
- **The harness's `zettel()` helper gains no seat.** It must remain able to express a write with no seat, because the CLI's refusal path is a real behaviour something has to be able to reach. Name the seat at the call site.
- **Do not export `SEAT` from `harness.ts`.** The seat reaches call sites as `Session.seat`. Two ways to name one seat is how one of them drifts.
- **Exactly one record write, in Task 4 Step 3.** Tasks 1–3 append no transaction to any `.zettel` directory; Task 4 files the roadmap row through `zettel comment`, which is a record write and is the point of Acceptance §8. Outside that one step, a `*.zettel/txns/` file appearing in `git status` came from another live session — leave it, do not stage it, do not pause over it (AGENTS.md). Record files commit alone, never mixed into a code or docs commit.
- **Never `git add -A` or `git add .`.** Stage the paths named in each Commit step, and only those.
- **Existing assertions must keep passing.** `seat-verb.test.ts:133` and `seat-not-inherited.test.ts:86` match `/seat stored : .*identity\.json/`. The new wording goes on its **own line**, so those regexes are unaffected. Do not rewrite the existing line.

## Where the work happens, and how to run things

**Workspace:** `/Users/juliankrispel/projects/zettel/.worktrees/cli-seat-tty-gate`, branch
`agent/cli-seat-tty-gate` off `4469ed2`. All commands below assume that directory as cwd.

**Do not run `pnpm install` from inside the worktree.** On 2026-08-11 the primary tree's
`node_modules/.modules.yaml` was found recording
`virtualStoreDir: ../.worktrees/selection-direction/node_modules/.pnpm` — a previous install run
from inside a worktree had repointed the primary's virtual store at that worktree. Every pnpm
command in the primary then aborted with `ERR_PNPM_ABORTED_REMOVE_MODULES_DIR_NO_TTY`. Julian
repaired it by installing from the primary; do not recreate the damage.

The worktree's `node_modules` is instead **mirrored entry-by-entry** from the primary: real
directories holding one symlink per entry, with relative `@zettel/*` links recreated rather than
followed, so they resolve to the *worktree's* packages. Verified: `@zettel/editor` →
`.worktrees/cli-seat-tty-gate/packages/editor`. Nothing was copied and the primary was not touched.

**The commands, all verified in the worktree on 2026-08-11:**

| Purpose | Command |
|---|---|
| CLI tests (Task 1) | `node --import tsx --test tools/zettel-cli/test/seat-verb.test.ts` |
| All CLI tests | `node --import tsx --test tools/zettel-cli/test/*.test.ts` — 350 pass at baseline |
| Typecheck | `pnpm --config.verifyDepsBeforeRun=false typecheck` — the flag is required; plain `pnpm typecheck` aborts on the deps check in a mirrored worktree |
| e2e | `./node_modules/.bin/playwright test <file> --reporter=line` — use the binary directly, not `pnpm exec` |

Where a step below says `pnpm typecheck` or `pnpm exec playwright test`, use the table's form.

## File Structure

| File | Responsibility in this slice |
|---|---|
| `tools/zettel-cli/src/index.ts` | `persistSeat` — add the terminal-condition line to `init`'s seat report. One `console.log`. |
| `tools/zettel-cli/src/seat.ts` | `cmdGlobalSeat` — same line after `global seat is now …`. One `console.log`. |
| `tools/zettel-cli/test/seat-verb.test.ts` | Both new gates. Already has the `cli()` helper and runs non-TTY. |
| `tools/newsprint/e2e/harness.ts` | `Session` gains `readonly seat: string`; `startSession` returns the value it already computes. |
| `tools/newsprint/e2e/conversation.e2e.ts` | 11 write calls name `s.seat`; every CLI-setup assertion carries the process output. |
| `tools/newsprint/e2e/surface.e2e.ts` | 2 write calls, same treatment. |
| `docs/cli-seat-tty-gate-finding.md` | Corrected in place: line refs, cost table, retired `BLOCKED` section, estate survey. |
| `docs/roadmap.zettel` | The row the finding was blocked from filing. |

---

### Task 1: `init` and `seat --global` say when the stored seat is read

The store is real and the output says so. The half it never said is the condition on *reading* it. A reader of this line must be able to predict what the next non-TTY write verb does — today it refuses, and the output gives no way to know that.

**Files:**
- Modify: `tools/zettel-cli/src/index.ts:665`
- Modify: `tools/zettel-cli/src/seat.ts:422`
- Test: `tools/zettel-cli/test/seat-verb.test.ts`

**Interfaces:**
- Consumes: nothing from earlier tasks.
- Produces: nothing later tasks depend on. Task 1 and Tasks 2–3 are independent and may be done in either order.

- [ ] **Step 1: Write the two failing tests**

Append to `tools/zettel-cli/test/seat-verb.test.ts`. The existing `cli()` helper (line ~119) runs `execFileSync` with piped stdio, so these run exactly as non-TTY as the real complaint.

```ts
test("init says the stored default is read only from a terminal, and names both escapes", () => {
  const d = tmp();
  const rec = `${d}/r.zettel`;
  const init = cli(["init", rec, "--agent", "julian"], d);
  // The store is real and already asserted below. What init never said is the condition on
  // READING it: a reader of this output must be able to predict the next write verb, which in
  // a non-TTY context refuses -- and then advises the very command whose result it declined.
  assert.match(init, /seat stored : .*identity\.json/, init);
  assert.match(init, /terminal/, `init must say the default is read from a terminal, got: ${init}`);
  assert.match(init, /--agent/, `init must name the --agent escape, got: ${init}`);
  assert.match(init, /ZETTEL_AGENT/, `init must name the ZETTEL_AGENT escape, got: ${init}`);
  rmSync(d, { recursive: true, force: true });
});

test("seat --global makes the same promise, with the same condition attached", () => {
  const d = tmp();
  const out = cli(["seat", "--global", "julian-krispel"], d);
  assert.match(out, /global seat is now julian-krispel/, out);
  assert.match(out, /terminal/, `seat --global must say the default is read from a terminal, got: ${out}`);
  assert.match(out, /--agent/, `seat --global must name the --agent escape, got: ${out}`);
  assert.match(out, /ZETTEL_AGENT/, `seat --global must name the ZETTEL_AGENT escape, got: ${out}`);
  rmSync(d, { recursive: true, force: true });
});
```

- [ ] **Step 2: Run them and confirm both fail, for the right reason**

Run: `node --import tsx --test tools/zettel-cli/test/seat-verb.test.ts`

Expected: `# fail 2`. Each failure message must be the assertion's own message showing the current output — i.e. an `init` / `seat --global` block with no mention of `terminal`. If a test fails on `seat stored : .*identity\.json` or `global seat is now`, something else is wrong; stop and diagnose before writing any implementation.

- [ ] **Step 3: Add the line to `init`'s seat report**

In `tools/zettel-cli/src/index.ts`, in `persistSeat`, immediately after the existing `console.log` at line 665. Add a line; do not edit the existing one — two test files match on it.

```ts
  writeGlobalSeat(read.seat);
  console.log(`  seat stored : ${identityPath()}  (global human default — never inside the record, so it cannot travel with it)`);
  // The other half of the same fact. Storing the seat and reading it are gated differently:
  // requireAgent passes `allowGlobal: process.stdin.isTTY`, so this file is consulted only from
  // an interactive terminal. Saying only that it was stored is a promise at one boundary that
  // the next command breaks at another -- ADR 021's shape, and the reason this line exists.
  console.log("                read from a terminal only — a script, CI step, or test passes --agent <name> or sets ZETTEL_AGENT");
```

- [ ] **Step 4: Add the same line to `seat --global`**

In `tools/zettel-cli/src/seat.ts`, in `cmdGlobalSeat`, after the existing success log at line 422:

```ts
  writeGlobalSeat(next, opts);
  console.log(`global seat is now ${next}${before && before.seat !== next ? `  (was ${before.seat})` : ""}`);
  // Same promise as init's `seat stored` line, so it carries the same condition. See persistSeat.
  console.log("  read from a terminal only — a script, CI step, or test passes --agent <name> or sets ZETTEL_AGENT");
```

- [ ] **Step 5: Run the whole CLI suite**

Run: `node --import tsx --test tools/zettel-cli/test/*.test.ts`

Expected: `# fail 0`. The two new tests pass, and — this is the point of putting the wording on its own line — `seat-verb.test.ts:133` and `seat-not-inherited.test.ts:86` still match `/seat stored : .*identity\.json/`. If either regressed, the new text was added to the existing line instead of below it.

- [ ] **Step 6: Commit**

```bash
git add tools/zettel-cli/src/index.ts tools/zettel-cli/src/seat.ts tools/zettel-cli/test/seat-verb.test.ts
git commit -m "fix(cli): say when the stored seat is actually read

init and seat --global announced the store and not the condition on reading
it: requireAgent passes allowGlobal: process.stdin.isTTY, so a script, CI step,
or test never sees the seat either command said it had saved. The refusal then
advises running the very command whose stored result it declined to read.

The gate stays -- a stored human default flowing into unattended automation is
the shared-seat failure requireAgent exists to abolish. Only the description
changes."
```

---

### Task 2: `conversation.e2e.ts` names its seat

Eight tests in this file fail before reaching their own subject, at a setup line that writes through the CLI with no seat. This task also adds the `Session.seat` field that Task 3 consumes.

**Files:**
- Modify: `tools/newsprint/e2e/harness.ts:86-94` (the `Session` interface) and its `startSession` return
- Modify: `tools/newsprint/e2e/conversation.e2e.ts` — lines 81, 93, 160, 210, 255, 357, 361, 401, 406, 462, 625
- Test: the file itself is the test

**Interfaces:**
- Consumes: nothing from Task 1.
- Produces: `Session.seat: string` — a `readonly` field on the object `startSession` returns, carrying the seat the record was born with (`"julian-krispel"`, from `harness.ts`'s module-private `SEAT`). Task 3 uses it as `s.seat`.

- [ ] **Step 1: Confirm the starting state, and get the real line numbers**

Run, from the repo root:

```sh
grep -rn 'zettel(\[' tools/newsprint/e2e/{conversation,surface}.e2e.ts \
  | grep -E '"(append|comment|reply|resolve|reopen|revise|react|retract|answer|init)"' \
  | grep -v '\-\-agent'
```

Expected: **12 lines.** PR #139 merged on 2026-08-11 (`39eca07`), so `conversation.e2e.ts:625` already carries `--agent "julian-krispel"` and no longer appears here. Measured in the worktree at `4469ed2`. Work from what this grep returns, not from the numbers in this plan.

- [ ] **Step 2: Run the suite and record the baseline**

Run: `pnpm exec playwright test tools/newsprint/e2e/conversation.e2e.ts --reporter=line`

Expected: `7 failed, 3 passed` — measured in the worktree at `4469ed2` on 2026-08-11. (It was 8/2 before PR #139 merged; that branch fixed the `FINDING 2:` test's own call site.) Record the seven failing test titles — Step 8 checks the same seven, not merely the same count.

- [ ] **Step 3: Add `seat` to the returned `Session`**

In `tools/newsprint/e2e/harness.ts`, the interface at line 86:

```ts
export interface Session {
  readonly rec: string;
  readonly home: string;
  // The seat this record was born with, and the seat its browser surface writes as (`?agent=`
  // in `url` below). A CLI write in a test must name a seat: the stored global default is read
  // only from a terminal, and this harness drives the CLI through `spawnSync`, which is never
  // one. Exposed here rather than by exporting `SEAT` so there is exactly one name for it.
  readonly seat: string;
  readonly url: string;
  readonly butlerUrl: string;
  readonly butler: ChildProcess;
  readonly surface: ChildProcess;
  stop(): void;
}
```

`startSession` already computes `const seat = birthRecord(...)` at line 171 and then uses it only for the URL. Add it to the returned object:

```ts
  return {
    rec, home, seat, butlerUrl,
    url:
      `http://127.0.0.1:${sport}/?butler=${encodeURIComponent(butlerUrl)}` +
      `&agent=${encodeURIComponent(seat)}&doc=${encodeURIComponent(rec)}`,
    butler, surface,
    stop: () => {
      butler.kill("SIGKILL");
      surface.kill("SIGKILL");
      rmSync(home, { recursive: true, force: true });
    },
  };
```

- [ ] **Step 4: Rewrite the eleven call sites**

Each becomes two lines: the call, holding its result, then an assertion carrying the process output as its message. Both halves matter — the seat makes it run, the message makes the next failure legible. Variable names are distinct within each test.

Line 81 (test `G3:` at line 67):
```ts
    const appended = zettel(["--agent", s.seat, "append", s.rec, para], s.home);
    expect(appended.status, appended.stderr || appended.stdout).toBe(0);
```

Line 93 (same test):
```ts
    const commented = zettel(["--agent", s.seat, "comment", s.rec, handle, "note"], s.home);
    expect(commented.status, commented.stderr || commented.stdout).toBe(0);
```

Line 160 (test `G5-ii:` at 141), line 210 (test at 199), and line 255 (test at 226) are each the only write in their test and take the same form:
```ts
    const commented = zettel(["--agent", s.seat, "comment", s.rec, handle, "opening note"], s.home);
    expect(commented.status, commented.stderr || commented.stdout).toBe(0);
```

Lines 357–358 (test at 348) already hold the result; add the seat and the message, and keep the `commented.stdout` read on the line after:
```ts
    const commented = zettel(["--agent", s.seat, "comment", s.rec, handle, "note"], s.home);
    expect(commented.status, commented.stderr || commented.stdout).toBe(0);
    const threadHandle = /thread (\S+)/.exec(commented.stdout)?.[1];
```

Line 361 (same test):
```ts
    const resolved = zettel(["--agent", s.seat, "resolve", s.rec, threadHandle!], s.home);
    expect(resolved.status, resolved.stderr || resolved.stdout).toBe(0);
```

Line 401 (test at 392):
```ts
    const appended = zettel(["--agent", s.seat, "append", s.rec, paras.join("\n\n")], s.home);
    expect(appended.status, appended.stderr || appended.stdout).toBe(0);
```

Line 406 (same test):
```ts
    const commented = zettel(["--agent", s.seat, "comment", s.rec, handle, "note"], s.home);
    expect(commented.status, commented.stderr || commented.stdout).toBe(0);
```

Line 462 (test at 455):
```ts
    const appended = zettel(["--agent", s.seat, "append", s.rec, "aaaaaaaaaa bbbbbbbbbb cccccccccc dddddddddd eeeeeeeeee ffffffffff"], s.home);
    expect(appended.status, appended.stderr || appended.stdout).toBe(0);
```

Line 625 (test `FINDING 2:` at 616) — #139 has merged, so this line already reads `["--agent", "julian-krispel", "comment", …]` and currently passes. It still needs the literal replaced by `s.seat` (Global Constraints: one name for the seat) and the message added:
```ts
    const commented = zettel(["--agent", s.seat, "comment", s.rec, handle, "opening note"], s.home);
    expect(commented.status, commented.stderr || commented.stdout).toBe(0);
```

- [ ] **Step 5: Typecheck**

Run: `pnpm typecheck`

Expected: exit 0. Catches a mistyped `s.seat` or a duplicate `const` inside one test before a 45-second suite run does.

- [ ] **Step 6: Confirm no bare write remains in this file**

Run:

```sh
grep -rn 'zettel(\[' tools/newsprint/e2e/conversation.e2e.ts \
  | grep -E '"(append|comment|reply|resolve|reopen|revise|react|retract|answer|init)"' \
  | grep -v '\-\-agent'
```

Expected: no output.

- [ ] **Step 7: Prove the message works before trusting the green**

A passing suite does not prove the assertion messages are wired — they only appear on failure. Temporarily break one call site by removing `"--agent", s.seat,` from line 81, run:

`pnpm exec playwright test tools/newsprint/e2e/conversation.e2e.ts --reporter=line -g "G3:"`

Expected: it fails, and the failure text contains `no agent identity for a write` rather than `expected 0, received 1`. Restore the seat and re-run to confirm it passes again. This is the whole deliverable of Part 3 of the spec; a green run cannot show it.

- [ ] **Step 8: Run the suite**

Run: `pnpm exec playwright test tools/newsprint/e2e/conversation.e2e.ts --reporter=line`

Expected: `10 passed`, `0 failed` — and specifically the seven titles recorded in Step 2 now pass. A different count means something outside this cause moved; report it rather than adjusting the bar.

- [ ] **Step 9: Commit**

```bash
git add tools/newsprint/e2e/harness.ts tools/newsprint/e2e/conversation.e2e.ts
git commit -m "test(newsprint): name the seat in conversation e2e writes

Eight tests died at a setup line, before their own subject: a CLI write with no
seat, refused because the stored global default is read only from a terminal and
this harness is deliberately non-TTY. Ten of them asserted a bare .status, so the
failure read 'expected 0, received 1' and the cause had to be found by repro
twice -- once on 2026-08-06, once on 2026-08-10.

The seat is named per call site rather than injected by zettel(), so the CLI's
refusal path stays reachable from the suite. Every setup assertion now carries
the process output as its message."
```

---

### Task 3: `surface.e2e.ts` names its seat

Two of this file's four failures are the same cause. The other two are not, and this task must leave them standing without disguising them.

**Files:**
- Modify: `tools/newsprint/e2e/surface.e2e.ts:257`, `:311`
- Test: the file itself is the test

**Interfaces:**
- Consumes: `Session.seat` from Task 2. **Task 3 must run after Task 2**, or `s.seat` will not exist.
- Produces: nothing.

- [ ] **Step 1: Record the baseline, including which two are not this cause**

Run: `pnpm exec playwright test tools/newsprint/e2e/surface.e2e.ts --reporter=line`

Expected: `4 failed, 5 passed`. The four, measured 2026-08-10:

| Test | Fails with | This cause? |
|---|---|---|
| `:124` `` `zettel edit` itself opens a surface that writes `` | `nothing came up at http://127.0.0.1:…/index.html` | No — the surface process did not start |
| `:208` `with the bundle loaded, the surface becomes editable…` | `expect(locator).toHaveAttribute(expected) failed` | No |
| `:243` `a record commented from the CLI renders…no object-replacement glyph` | `no agent identity for a write` | **Yes** |
| `:304` `forward-delete at the end of the visible document…` | `expect(received).toBe(expected)` | **Yes** |

- [ ] **Step 2: Rewrite the two call sites**

Line 257 already holds its result and already carries a message — it is the one site in either suite whose failure named its own cause. It needs only the seat, and its message takes the standard form:
```ts
    const commented = zettel(["--agent", s.seat, "comment", s.rec, handle, "ein", "Kommentar"], s.home);
    expect(commented.status, commented.stderr || commented.stdout).toBe(0);
```

Line 311 (test at 304):
```ts
    const commented = zettel(["--agent", s.seat, "comment", s.rec, line.trim().split(/\s+/)[0]!, "ein", "Kommentar"], s.home);
    expect(commented.status, commented.stderr || commented.stdout).toBe(0);
```

- [ ] **Step 3: Typecheck**

Run: `pnpm typecheck`

Expected: exit 0.

- [ ] **Step 4: Confirm no bare write remains in either file**

Run the Acceptance §3 grep from the spec:

```sh
grep -rn 'zettel(\[' tools/newsprint/e2e/{conversation,surface}.e2e.ts \
  | grep -E '"(append|comment|reply|resolve|reopen|revise|react|retract|answer|init)"' \
  | grep -v '\-\-agent'
```

Expected: no output. This is the spec's Acceptance §3 and it is a bar.

- [ ] **Step 5: Run the suite and check the survivors by name**

Run: `pnpm exec playwright test tools/newsprint/e2e/surface.e2e.ts --reporter=line`

Expected: `2 failed, 7 passed`, and the two failures are `:124` and `:208` **with the same errors recorded in Step 1** — `nothing came up at …` and the `toHaveAttribute` failure. Spec Acceptance §6: a run that leaves a different pair standing, or leaves these two failing for new reasons, has not met the bar. Report it; do not adjust the expectation.

- [ ] **Step 6: Commit**

```bash
git add tools/newsprint/e2e/surface.e2e.ts
git commit -m "test(newsprint): name the seat in surface e2e writes

Two of this file's four failures were the seatless-write cause. The other two
(:124, the surface process not starting; :208, a toHaveAttribute assertion) are
untouched and still fail -- named in the plan so this slice cannot be read as
claiming a green suite it does not deliver."
```

---

### Task 4: correct the finding, survey the estate, file the roadmap row

The finding stays the evidence and is updated in place with re-verification dates and commits, rather than superseded by a second document about the same defect.

**Files:**
- Modify: `docs/cli-seat-tty-gate-finding.md`
- Modify: `docs/roadmap.zettel` (through the CLI, not by hand)

**Interfaces:**
- Consumes: the measured results of Tasks 1–3.
- Produces: nothing.

- [ ] **Step 1: Run the report-only estate survey**

Julian's nudge, and explicitly **not a bar** — no failure condition, nothing gates on the result:

```sh
grep -rn 'zettel(\[' tools/newsprint/e2e/*.e2e.ts \
  | grep -E '"(append|comment|reply|resolve|reopen|revise|react|retract|answer|init)"' \
  | grep -v '\-\-agent'
```

Record whatever it returns. A bare call in a file this slice did not touch is information for the handoff, not a defect to fix here. If one turns out to be a test whose *subject* is the refusal, that is the survey working — write that down too.

- [ ] **Step 2: Correct the finding in place**

In `docs/cli-seat-tty-gate-finding.md`, make exactly these changes. Do not rewrite the document; it is the evidence.

1. **The mechanism section.** `tools/zettel-cli/src/index.ts:493` → `:617`. Note the drift is line movement, not a behaviour change — the call is still `resolveSeat(dir, ARGV_AGENT, { allowGlobal: process.stdin.isTTY })`.
2. **"The cost, measured".** Replace the 10-of-13 table with the 2026-08-11 measurement from Tasks 2 and 3, and say what it is now: fixed, with the two `surface.e2e.ts` survivors named and their causes given.
3. **"Not fixed here, and why".** The two directions are no longer open. Record that direction 2 (keep the gate, tell the truth) was ratified by Julian on 2026-08-10 and implemented by this slice, and link `docs/superpowers/specs/2026-08-10-cli-seat-tty-gate-design.md`.
4. **"The roadmap row this deserves — BLOCKED".** Retire the section. The blocker was `zettel read docs/roadmap.zettel` crashing in `bodyReadings` on shadow containers, "verified blocked at `main` = `831a1cc`". Re-verified 2026-08-10 at `main` = `6e5bc21`: returns `rc=0` and prints the roadmap. Say so, with both commits, and point at the row filed in Step 3 — do not delete the section's history.
5. **The estate survey** from Step 1, as a short new section.

- [ ] **Step 3: File the roadmap row**

It belongs under **Milestone B, "Polish before announcement"**, whose acceptance is that "a
stranger can install the tarball, create a record, collaborate with an agent, and export markdown
without us explaining around rough edges." A stranger being told their seat is stored and then
refused by the next command is precisely that rough edge.

File it as a **comment on the Milestone B block**, not a new task bullet: by the time this lands
the work is done, and a task bullet would be stale the moment it was written. A comment records
the decision and what remains.

First get the handle (a read verb — no seat needed):

```sh
node --import tsx tools/zettel-cli/src/index.ts read docs/roadmap.zettel --handles \
  | grep "Milestone B"
```

Then write, using **your own session seat** (AGENTS.md: a seat identifying this session, e.g.
`agent/session-7f3a`) — never `julian-krispel`, and never a seat another session holds:

```sh
node --import tsx tools/zettel-cli/src/index.ts --agent <your-session-seat> \
  comment docs/roadmap.zettel <BLOCK-HANDLE> \
  "Stranger rough edge closed: 'zettel init' announced a stored seat that the next non-TTY write verb refused, then advised the very command whose stored result it had declined. The TTY gate stays (ratified 2026-08-10); init and 'seat --global' now say the default is read from a terminal and name both scripted escapes. Filed from docs/cli-seat-tty-gate-finding.md, which recorded this row as BLOCKED on 'zettel read docs/roadmap.zettel' crashing in bodyReadings at 831a1cc -- re-verified rc=0 at 6e5bc21. Spec: docs/superpowers/specs/2026-08-10-cli-seat-tty-gate-design.md. Still open, and not this slice: surface.e2e.ts:124 (surface process does not start) and :208 (toHaveAttribute), both measured and undiagnosed."
```

If the grep returns more than one candidate block, read the surrounding output and anchor on the
`### Milestone B: Polish before announcement` heading block itself.

- [ ] **Step 4: Commit, records separately**

Two commits, because `docs/roadmap.zettel` is a record and records never mix into a code or docs commit (AGENTS.md):

```bash
git add docs/cli-seat-tty-gate-finding.md
git commit -m "docs: retire the seat-TTY finding's open questions

The two directions it left open are decided (keep the gate, tell the truth --
ratified 2026-08-10) and implemented. Its roadmap section was BLOCKED on
zettel read crashing in bodyReadings at 831a1cc; re-verified rc=0 at 6e5bc21,
so the row is filed and the block is retired rather than deleted."

git add docs/roadmap.zettel
git commit -m "records: docs/roadmap.zettel (+1 txn)"
```

- [ ] **Step 5: Final verification, all three suites**

```sh
node --import tsx --test tools/zettel-cli/test/*.test.ts
pnpm exec playwright test tools/newsprint/e2e/conversation.e2e.ts tools/newsprint/e2e/surface.e2e.ts --reporter=line
pnpm typecheck
```

Expected: `# fail 0`; `17 passed, 2 failed` with the two being `surface.e2e.ts:124` and `:208`; exit 0. Report the two known failures explicitly in the handoff — a summary that says "all green" is false.

---

## Spec coverage

| Spec section | Task |
|---|---|
| Part 1 — the CLI tells the truth | Task 1 |
| Part 2 — the suites name their seat | Tasks 2, 3 (`Session.seat` in Task 2 Step 3) |
| Part 3 — the failure says why | Tasks 2, 3, proven by Task 2 Step 7 |
| Part 4 — the finding is corrected | Task 4 Step 2 |
| Acceptance §1, §2 | Task 1 Steps 1–5 |
| Acceptance §3 (grep, bar) | Task 3 Step 4 |
| Acceptance §4 | Tasks 2, 3 |
| Acceptance §5 (7 died at a seat line → 5 now pass, 2 have their own defect; "to zero" was unmeetable as written and is corrected in the spec) | Task 2 Step 8 |
| Acceptance §6 (4 → 2, exact pair) | Task 3 Step 5 |
| Acceptance §7 | Task 4 Step 2 |
| Acceptance §8 (roadmap row) | Task 4 Step 3 |
| Report-only estate survey | Task 4 Step 1 |
