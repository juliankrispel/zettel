# Row 104 — shared seats and stale-write refusal

Implementation is in `codex/shared-seat`, based on `e8aec040`. No merge or push.

## Delivery

Delivery commit: **`feat: share browser seats and refuse stale writes`** (the commit containing this report, on `codex/shared-seat`). The final chat receipt gives its hash.
Explicit staging succeeded. A first `git add REPORT.md` attempt was denied (`index.lock: Operation not permitted`); a later explicit add of REPORT.md and the two final boot files succeeded. All 18 changed paths are explicitly staged for this delivery, with no unstaged changes after the final add. No hooks are installed for this commit; no pnpm command is invoked.

- Shared event claims require `shared=1` from every live holder. Exclusive/mixed claims retain 423; hello is unchanged.
- Presence/roster retain one seat and its age, with selection cleanup and grace only after the last live holder closes. Every connection receives wakes.
- POST checks the on-disk recursive filename watermark after reading the body, before `acceptTxn` or writing. Exact-name retries remain 409; overlapping ranges return 412 without disk changes. The check/write path does not yield between scanning and `wx`, so concurrent HTTP POSTs cannot both pass the same watermark. Direct CLI files present when the scan runs count too.
- The browser opts in. A 412 permanently stops the poster, retries and unload beacons; the scheduler discards buffered edits. The tab removes contenteditable, disables composers/actions through native inert, and retains its SSE reader and sticky loss notice.
- Reconnect and visibility wake hold input until a successful catch-up, including overlapping refreshes. Capture guards prevent the editor's beforeinput/keydown listeners from minting while read-only. The notice API has no action slot, so the requested reload sentence is used.
- The CLI build includes both browser shells. Generated `dist/` is ignored, not staged.

## Scope deviations and coordinator decisions

1. **Version baseline differed from the brief.** HEAD already contained 0.100.0 and its passage-aperture changelog. Used the next minor, **0.101.0**, with the two requested changelog bullets, preserving the existing release. Asked asynchronously and announced this assumption before building.
2. **AGENTS/bootstrap conflict remains explicit.** The requested AGENTS.md sentence must be mirrored into `tools/zettel-cli/src/bootstrap.ts` to pass the canonical-instructions gate. That file is explicitly prohibited by this assignment, so it was not changed. The full CLI run reports that failure. Coordinator must mirror that one sentence, then rebuild and rerun the bootstrap gate.
3. Added `CommitScheduler.stop()` on the factory result to actually cancel the timer and discard a pending burst. Merely removing contenteditable would leave already-scheduled commits able to mint. Existing scheduler consumers retain their narrow interface.
4. Butler already imports the allowed leaf seat grammar by relative path. Reused its validator and parsed counter tokens locally; added no workspace package imports or dependencies. The zero-dependency gate passes.

## Red-first evidence

The stale test was added and run against the **unmodified POST path**, before changing server.ts:

Command (from tools/butler): `node --test test/stale-write.test.ts`

```text
TAP version 13
# Subtest: a stale range is refused 412 without changing the transaction directory
not ok 1 - a stale range is refused 412 without changing the transaction directory
  ---
  duration_ms: 19.77325
  type: 'test'
  location: '/Users/juliankrispel/projects/zettel/.worktrees/shared-seat/tools/butler/test/stale-write.test.ts:18:1'
  failureType: 'testCodeFailure'
  error: |-
    Expected values to be strictly equal:

    201 !== 412

  code: 'ERR_ASSERTION'
  name: 'AssertionError'
  expected: 412
  actual: 201
  operator: 'strictEqual'
  stack: |-
    TestContext.<anonymous> (file:///Users/juliankrispel/projects/zettel/.worktrees/shared-seat/tools/butler/test/stale-write.test.ts:23:10)
    process.processTicksAndRejections (node:internal/process/task_queues:103:5)
    async Test.run (node:internal/test_runner/test:1054:7)
    async startSubtestAfterBootstrap (node:internal/test_runner/harness:296:3)
  ...
1..1
# tests 1
# suites 0
# pass 0
# fail 1
# cancelled 0
# skipped 0
# todo 0
# duration_ms 156.529958
```

Other failing gates before their implementation:

| Command (root unless stated) | Red result | Green result |
| --- | --- | --- |
| `node --test tools/butler/test/clients.test.ts` | 11 pass / 2 fail: first close parked the shared seat (`1 !== 0`), and no-grace close erased its age (`undefined !== 123`). | 13 pass / 0 fail in subsequent focused runs. |
| `node --test tools/butler/test/shared-seat.test.ts` | 3 pass / 2 fail: two shared claims still answered `423 !== 200`. | 5 pass / 0 fail. |
| `npx vitest run --configLoader native tools/newsprint/web/reliable-post.test.ts` | 3 pass / 1 fail: onStale was never called (expected length 1, got 0). | 4 pass / 0 fail. |
| `npx vitest run --configLoader native tools/newsprint/web/commit-scheduler.test.ts` | 6 pass / 1 fail: `scheduler.stop is not a function`. | 7 pass / 0 fail. |
| `npx vitest run --configLoader native tools/newsprint/web/.shell/boot.test.ts` | 11 pass / 4 fail: shared flag null; stale freeze and reconnect/visibility hold left contenteditable present. | Initially 15 pass / 0 fail; 16 pass with the overlapping/failure recovery check added. |

The final read-only accessibility assertion was also proven red (15 pass / 1 fail): making the whole margin inert hid its conversation prose from accessibility. The implementation now makes only its controls inert; final boot gates pass 16/0. Rebuilt the CLI after this refinement.

The initial shared-selection fixture used an invalid null anchor (corrected to doc-start). Its first green attempt was 4 pass / 1 fail; corrected run was 5/0. The initial boot green attempt also exposed test-fixture mistakes (`Doc.length` instead of `positionCount`) and the old interruption wording assertion; these were corrected before the 15/0 run. A full butler run exposed a race in the new wake assertion (it waited for only the second socket): now it waits for both.

## Verification

All commands ran inside this worktree. No pnpm invocation. `realpath` confirmed newsprint's model/collaboration and CLI's collaboration packages resolve inside this worktree, not the primary.

| Command | Result |
| --- | --- |
| `cd tools/butler && node --test test/stale-write.test.ts` (first green) | 1 pass / 0 fail. |
| `cd tools/butler && node --test test/clients.test.ts test/stale-write.test.ts` | 18 pass / 0 fail. |
| `cd tools/butler && node --test test/clients.test.ts test/shared-seat.test.ts test/stale-write.test.ts test/roster.test.ts test/seats-here.test.ts test/zero-dependency.test.ts` | **45 pass / 0 fail**. |
| `cd tools/butler && node --test test/clients.test.ts test/stale-write.test.ts test/shared-seat.test.ts test/seats-here.test.ts test/roster.test.ts test/parks.test.ts` | 52 pass / 3 fail; the three unchanged park replay failures below. |
| `cd tools/butler && node --test test/*.test.ts` (first full run) | 241 pass / 6 fail, 247 total. Five existing/environment failures plus the new test's socket-wait race, subsequently fixed. |
| `cd tools/butler && node --test test/*.test.ts` (final) | **243 pass / 5 fail**, 248 total; all new gates pass. |
| `npx vitest run --configLoader native tools/newsprint/web/.shell/boot.test.ts tools/newsprint/web/reliable-post.test.ts tools/newsprint/web/commit-scheduler.test.ts` (final) | **27 pass / 0 fail**, 3 files. |
| `npx vitest run --configLoader native tools/newsprint/web` | 1739 pass / 10 fail / 16 skipped, 1765 tests; 163 files pass / 3 files fail. Run preceded the additional overlapping-catch-up test (covered in final focused run). Nine failures launch Chromium; one existing table focus failure. The additional `.shell/zoom/motion.test.ts` browser-dependent suite fails during setup. |
| `npx tsc --noEmit -p tools/newsprint/tsconfig.json` | Final pass, zero diagnostics. First attempt exposed scheduler test doubles lacking stop; the factory result now supplies stop without widening their interface. |
| `npx tsc --noEmit -p tools/newsprint/tsconfig.shell.json` | Pass, zero diagnostics (also checked after the final boot test addition). This separate config includes the hidden .shell tree. |
| `npx tsc --noEmit -p tools/butler/tsconfig.json` | 1 existing diagnostic: lifecycle.test.ts:17 BirthReceipt mock lacks regime. Reproduced with HEAD sources. |
| `cd tools/zettel-cli && node build.mjs` | Pass, exit 0, both initial and final builds. Built the CLI, workers, classic shell, zoom shell and legacy page. |
| `cd tools/zettel-cli && node --import tsx --test test/*.test.ts` | **Final: 1475 pass / 3 fail**, 1478 total, after final rebuild. First run: 1476 pass / 2 fail. Failures named below; the additional shelf-presence failure passes its focused rerun. |
| `cd tools/zettel-cli && node --import tsx --test test/shelf-state.test.ts` (after full-run failure) | **12 pass / 0 fail**. |
| `npx playwright test --project=newsprint tools/newsprint/e2e/shared-seat.e2e.ts --list` | Pass: **1 test in 1 file**. Browser execution **unrun**. |
| `git diff --check` / `git diff --cached --check` | Final source and staged checks pass. Staged report initially exposed trailing whitespace copied from TAP output; trimmed and re-staged before the passing final check. |

An extra direct-file tsc probe (before finding tsconfig.shell.json) initially required `--ignoreConfig`; with that flag it found a CSS side-effect declaration and the existing harness's HTMLElement/SVGElement union error, plus the same union in the new test. The new test now casts to HTMLElement. Exact probe: `npx tsc --ignoreConfig --target ES2023 --module NodeNext --moduleResolution NodeNext --lib ES2023,DOM,DOM.Iterable --types node --strict --noUncheckedIndexedAccess --allowImportingTsExtensions --jsx react-jsx --jsxImportSource preact --verbatimModuleSyntax --noEmit --skipLibCheck tools/newsprint/web/.shell/boot.ts tools/newsprint/web/.shell/boot.test.ts tools/newsprint/e2e/shared-seat.e2e.ts` (initial attempt omitted `--ignoreConfig`). Use the passing shell config above for production shell verification; E2E collection does not claim typechecking the existing harness.

### Existing/environment failures, reproduced or named

- `parks.test.ts`: gate 4a client cursor replay, gate 3 close-time watermark, gate 9 retention floor. An unchanged HEAD-source run of `node --test tools/butler/test/parks.test.ts` produced **12 pass / 3 fail**, exactly the same failures. These fixtures expect filesystem-watch delivery in 60ms; that delivery did not occur here.
- `shelf-state-route.test.ts`: failed-sweep 503 and sweeper shutdown gates cannot discover their child process: `pgrep: Cannot get process list`, `sysmond service not found`, then `no new state sweeper child appeared within 3000ms`.
- `.shell/block-menu.test.ts:280`: a restored table cell fails `:focus`. An unchanged HEAD-source run of `npx vitest run --configLoader native tools/newsprint/web/.shell/block-menu.test.ts` produced **11 pass / 1 fail**, same assertion.
- `.shell/css-contract.test.ts` and the browser-dependent suite setup fail because Chromium cannot launch in this sandbox. The mandated full newsprint command includes these existing browser tests; no separate browser launch or E2E execution was attempted.
- Butler typecheck on HEAD reproduces the same missing `regime` diagnostic.
- CLI `help-examples.test.ts` attend example cannot initialize Codex SQLite state under `/Users/juliankrispel/.codex` (sandbox write refusal), then times out after 60 seconds. No seat is claimed.
- CLI `shelf-state.test.ts:143` intermittently reads `owed` instead of `here` in the full run. It passed the first full run and a focused rerun (**12/0**); no production change made to hide it. Coordinator should investigate if it recurs outside the sandbox.
- CLI canonical-bootstrap failure is caused by the required AGENTS.md change and prohibited mirror file, not an environment failure.

For the baseline probes, saved the changed source bytes, temporarily supplied the corresponding HEAD bytes in **this worktree only**, ran the targeted commands, and restored every saved file in a Python finally block. No checkout, reset, other worktree, primary implementation file, or record was touched.

## Coordinator browser checks

Run `tools/newsprint/e2e/shared-seat.e2e.ts` with the project's Playwright newsprint runner in a Chromium-capable environment. The existing root Playwright webServer invokes pnpm, so use the coordinator's permitted browser setup; this agent only used --list, which starts no server.

The scenario opens the same seat on one record twice, writes in both directions, checks live delivery/no refusal and one roster entry, then severs only page one's SSE socket. It routes page one's SSE and file-list fetches, lets page two write, restores fetch connectivity, and types a distinct-range stale burst. SSE reopening is held until that POST returns 412, making the before-open race deterministic; after open the separate catch-up gate correctly prevents minting altogether. Finally it checks the notice, read-only host, continued peer delivery, and the durable CLI reading containing the winning text and none of the losing burst.

Also check by hand:

- Plain and zoom shell composer/action controls really become inert, including controls repainted by a peer and the nested table editor. Copying/reading remains possible and the stale notice survives reconnects.
- Reconnect and waking a background tab keep edits held through a slow /txns response and restore after it completes, without a catch-up banner. Exercise IME composition around a wake; browser composition behavior is not proven by jsdom.
- Agent/CLI exclusive claims still get 423 against a shared browser holder, and closing one shared tab does not blink presence or clear the surviving caret.
- Agree the 0.101.0 version adjustment and apply the one-sentence bootstrap mirror before landing.

## Not done

No packages/**, apps/**, tools/zettel-cli/src/**, zoom implementation files, task-board.md, or repository *.zettel records edited. No live butler on :9388 contacted/restarted. No Chromium launch outside the required full suite's existing browser tests. No pnpm, new worktree, merge, push, dependency, transaction rewrite, or unrelated baseline fix. No Reload button added because the existing status-notice API supports text only. No cross-process lock was added: this implements the requested scan-before-write guard; a direct filesystem writer racing after that scan is outside this gate. Exact-name 409 semantics were preserved as requested; the stale browser scenario deliberately uses a different counter range.
