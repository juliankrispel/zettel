# Butler supervisor and spawn-on-mention implementation plan

> Plan only. Return this document to the advisor before writing product code.

**Goal:** Make the long-running `zettel serve` butler the sole local supervisor for durable
agent seats. A mention landing in a thread starts at most one process for that seat, cold or
with `--resume`; every answer lands back in the record through `zettel post`.

**Basis, read in order:**

1. `docs/superpowers/specs/2026-09-03-agents-kickoff.md`, Track B, including the amendment that
   strikes the warm hold and stdin nudges.
2. `docs/research/2026-09-03-agent-spawn-timings.md` — measured landed-write medians are
   7.0/8.6 seconds cold and 4.5/5.2 seconds resumed, so no resident agent process is justified.
3. `docs/superpowers/specs/2026-09-02-record-scoped-threads-design.md` — mentions are found from
   landed transaction structure; the wake file identifies the thread, and agents publish their
   answers with `zettel post`.

## Fixed shape

- `zettel serve` owns the supervisor. Delete the extra webhook hop and the resident
  `zettel runner` daemon; two local lifecycle owners buy nothing now that the butler is allowed
  to parent the process.
- Starts have exactly two temperatures: fresh argv, or the same argv with
  `--resume <session-id>`. No warm process, stdin nudge, watcher, or third state.
- One exact runner entry backs one durable seat. Prefix registrations are retired: addressability
  is a promise about a seat, not a namespace.
- One in-memory pid-table row per seat. A second mention never starts a concurrent process for
  that seat; it leaves one pending wake per thread, drained after the current process closes.
- Process output and history are machine facts. stdout/stderr go under
  `$XDG_STATE_HOME/zettel/agent-runs/<run-id>/`; one completion object is appended to
  `$XDG_STATE_HOME/zettel/agent-runs.jsonl`. Neither is written into a `.zettel` record.
- A timeout sends `SIGTERM`, writes one fixed, honest timeout reply into the summoning thread,
  and keeps the seat occupied until the child actually closes. Do not claim the process exited
  merely because termination was requested.
- Presence is never written. The pid table, pending wakes, resume cache, timestamps, and logs
  remain process- or machine-local and disappear from every record reading.
- Record access and machine access remain separate ledgers. The signed-record grant fold decides
  whether the seat may write that record; the XDG runner entry declares the argv, repositories,
  and egress available on this machine. Neither is copied into the other.
- **Standing sealed-record rule:** an internet-reaching runner is barred from a sealed record by
  default and requires an explicit per-record act. Sealing has no shipped representation today,
  so this slice records the rule and the future guard point without inventing a fake `sealed`
  flag or an unenforceable override.

## Runner configuration

Replace the current `{prefix,url}` webhook rows in
`$XDG_CONFIG_HOME/zettel/runners.json` with exact-seat process entries:

```json
[
  {
    "seat": "cc/agent-supervisor",
    "argv": [
      "/Users/juliankrispel/.local/bin/claude",
      "-p",
      "--model", "sonnet",
      "--output-format", "stream-json",
      "--verbose",
      "{prompt}"
    ],
    "timeoutMs": 120000,
    "resumeWithinMs": 1800000,
    "machine": {
      "repos": ["/Users/juliankrispel/projects/zettel"],
      "egress": "none"
    }
  }
]
```

Validation is whole-file and strict at boot, last-good on live reload as today:

- `seat` passes the shared mintable-seat grammar and occurs once in the file;
- `argv` is a non-empty string array, `argv[0]` is absolute, every element is non-empty and
  NUL-free, and exactly one element is the whole token `{prompt}`;
- configured `--resume` is refused because the supervisor owns the only temperature decision;
- a shell executable (`sh`, `bash`, `zsh`, `dash`, `ksh`, `fish`, PowerShell or `cmd`) is refused
  as `argv[0]`; spawning always uses `spawn(argv[0], argv.slice(1), { shell: false, ... })`;
- `timeoutMs` is a positive safe integer; optional `resumeWithinMs` is the same and defaults to
  30 minutes;
- every declared repo is an absolute path, and egress is exactly `"none"` or `"internet"`.

`machine` is operator-authored policy metadata for the later staff surface. The configured
executable or sandbox wrapper remains the enforcement boundary; this slice must not pretend a
JSON label confines a process.

The supervisor substitutes one internally-built prompt for `{prompt}` and exports the existing
`ZETTEL_RECORDID`, `ZETTEL_RECORD`, `ZETTEL_SEAT`, `ZETTEL_FILE`, and `ZETTEL_SEQ` values plus
`ZETTEL_THREAD`. The prompt names the exact record, transaction file, seat, and thread; requires
the session to read the addressed work; requires its result to be written with `zettel post`;
and requires its notebook handoff before exit. stdout is evidence and diagnostics, never the
answer channel.

The measured runner emits JSONL with a top-level `session_id`. The supervisor tees stdout to the
run log while recognizing that one field. A valid id is cached in memory by
`(recordId-or-local-record, seat, thread)` until `resumeWithinMs`; absent/malformed output simply
means the next start is cold. No provider interface or durable session registry is added in this
slice. A butler restart therefore cools every session, which is safe because resume is only a
latency optimization.

## Task 1 — Replace webhook configuration with exact runner entries

**Files:**

- Modify `tools/zettel-cli/src/runners-config.ts`
- Modify `tools/zettel-cli/test/runners-config.test.ts`
- Modify `tools/zettel-cli/src/dispatch.ts`
- Modify `tools/zettel-cli/test/dispatch.test.ts`

1. Red first: pin the schema above, duplicate-seat refusal, absolute argv, `{prompt}` cardinality,
   shell refusal, time bounds, repo paths, and egress enum.
2. Replace prefix matching with exact-seat lookup. `decideDispatch` continues to call the existing
   `mentionedSeats`; it returns `{runner,wake}` rather than `{url,wake}`.
3. Keep author-skip. On signed records, require a live record grant independently of runner
   lookup. Unsigned records have no grant ledger and use the runner entry alone.
4. Keep G17 over real record-scoped and anchored reply transactions. Add the negative arm: a
   mention outside any thread is not spawnable because there is no conversation to resume or
   timeout receipt to address.
5. Run:

   ```sh
   cd tools/zettel-cli
   node --import tsx --test test/runners-config.test.ts test/dispatch.test.ts
   ```

## Task 2 — Extract the existing wake-file-to-thread reader

**Files:**

- Create `tools/zettel-cli/src/wake-context.ts`
- Create `tools/zettel-cli/test/wake-context.test.ts`
- Modify `tools/zettel-cli/src/index.ts`

1. Move `wakeContextFromFile` out of the CLI script without changing its result. Both `answer`
   and the supervisor must use this one reader; do not add a second transaction-shape parser.
2. Gate an anchored reply, a record-scoped reply, a missing/malformed file, and an insertion in a
   non-thread island. Only real threads return `{thread,reply}`.
3. Re-run the existing `answer` and record-scoped-thread gates to prove the extraction is
   behaviour-neutral.

## Task 3 — Build the butler-owned supervisor

**Files:**

- Create `tools/butler/src/agent-supervisor.ts`
- Create `tools/butler/test/agent-supervisor.test.ts`

The module takes validated entries, a state directory, a clock/id source, a spawn function, and
an `onTimeout(wake)` callback. It imports Node built-ins only.

1. Red first: a cold summon records exactly one argv-array spawn with `{prompt}` replaced and no
   shell; its pid occupies the seat until `close`.
2. Add the pid table and a FIFO pending map per seat. Duplicate files coalesce. Further files in
   the same pending thread replace that thread's pending wake; different threads remain distinct.
   After `close`, drain the oldest pending thread. This preserves one process per seat without
   losing a mention in another record.
3. Tee stdout and stderr into private (`0700` directory, `0600` files) per-run logs. Parse
   top-level `session_id` values from complete stdout lines without making malformed output fatal.
4. Cache the last session id per record/seat/thread. Gate resumed same-thread argv, cold other
   thread, cold expired entry, and cold when stdout supplied no usable id. Resume is implemented
   only by inserting `--resume <id>` immediately before `{prompt}`.
5. Arm the entry timeout after a successful spawn. On expiry, send one `SIGTERM`, call
   `onTimeout` once, and wait for the real `close`; no `SIGKILL` escalation is invented here.
6. On `close` or spawn error, clear timers, close logs, release the pid row, and append exactly one
   JSONL ledger row containing run id, seat, record, thread, temperature, pid, started, exited,
   code, signal, durationMs, timedOut, sessionId when known, and log directory. A spawn error gets
   the same honest row with no fabricated exit code.
7. `stop()` sends `SIGTERM` to every live child and prevents pending work from starting during
   shutdown. Gate that no child is orphaned by ordinary server shutdown.
8. Run the complete butler suite; the zero-dependency gate must stay green.

## Task 4 — Wire supervisor dispatch into `onLanded`

**Files:**

- Modify `tools/zettel-cli/src/serve-verb.ts`
- Modify `tools/zettel-cli/test/serve-dispatch.test.ts`
- Modify `tools/zettel-cli/test/serve-verb.test.ts`

1. Construct one supervisor during `cmdServe` startup from the strict boot runner table and
   `opts.stateDir ?? defaultStateDir(env)`.
2. Keep the current microtask boundary: the door producer rings `onLanded` before its transaction
   file is visible, so dispatch must still wait until the synchronous write unwinds.
3. For every door- or sync-originated landed file, read the envelope, derive its thread with the
   shared wake-context reader, run `decideDispatch`, and call `supervisor.summon` for each result.
   Outbound sync remains door-only; process dispatch consumes both proven producers.
4. Replace webhook recorder fixtures with an injected recording spawn. Preserve gates for local
   landing, synced landing, author-skip, exact-seat mismatch, signed-record grant refusal, live
   config reload, malformed-live-config last-good fallback, and a record-scoped thread.
5. Add integration gates for one process per seat and queued follow-up after close. The record
   write that carried a mention must complete before any agent result; a spawn failure is logged
   and never rolls back that already-landed write.
6. Implement the timeout callback through the existing signed/unsigned record write door. It
   appends one fixed reply to the summoning thread, attributed to the runner seat, saying the run
   reached its configured timeout and received `SIGTERM`; if the seat has lost its grant, log the
   refusal locally rather than fabricating another identity or claiming a receipt landed.
7. Stop the supervisor as part of every `cmdServe` shutdown/adoption/error path.

## Task 5 — Retire the obsolete runner daemon and webhook surface

**Files:**

- Delete `tools/zettel-cli/src/runner-verb.ts`
- Delete `tools/zettel-cli/src/runner-wake.ts`
- Delete `tools/zettel-cli/src/wake-post.ts`
- Delete their dedicated tests
- Modify `tools/zettel-cli/src/index.ts`
- Modify `tools/zettel-cli/src/help.ts`
- Modify `tools/zettel-cli/test/help.test.ts`
- Modify `tools/zettel-cli/test/help-examples.test.ts`
- Modify `docs/task-board.md` row 89

Remove the `zettel runner` verb, `runner.json`, `POST /wake`, URL validation, webhook timeouts,
and host-never-spawns assertions. The new supervisor tests replace their still-valid guarantees:
hostile config refusal, argv-array spawn, one process per seat, and failure recovery. Mark task-board
row 89 superseded because its named files/branches no longer exist; do not spend work expanding
coverage for code being deleted.

## Task 6 — Version, verification, then the scratch-only live gate

**Files:**

- Modify `tools/zettel-cli/package.json`
- Modify `tools/zettel-cli/CHANGELOG.md`

1. Bump the next minor (`0.72.0` on this plan's base). Removing `zettel runner` and changing
   `runners.json` from webhook prefixes to exact-seat argv entries are both things help/config
   readers must learn or unlearn.
2. The changelog names: butler-owned supervision; exact-seat runner entries; cold/resumed starts;
   local logs and ledger; timeout receipts; old runner/webhook retirement; separate record and
   machine ledgers; presence never entering records; and the sealed-record internet rule as a
   forward invariant, not a shipped sealing feature.
3. Verify worktree-local package links before trusting tests:

   ```sh
   realpath tools/zettel-cli/node_modules/@zettel/marginalia
   realpath tools/zettel-cli/node_modules/@zettel/collaboration
   ```

   Both must resolve inside this worktree. Then run:

   ```sh
   cd tools/butler && npm test
   cd ../zettel-cli && npm test && npm run typecheck
   ```

4. No live agent process is started by Tasks 1–6. After advisor approval and Julian's word, create
   a purpose-built scratch record, configure only `cc/agent-supervisor`, and make the first live
   summon with `zettel post` in that scratch record. Never point this rehearsal at an existing
   document.
5. In the scratch record, verify one cold result lands through `zettel post`; reply in the same
   summoning thread with a second mention and verify the ledger reports `temperature:"resume"`;
   verify stdout/stderr exist only under XDG state; verify no presence transaction was minted;
   and inspect the exact argv/logs/refusals before allowing any non-scratch record.

## Out of scope

- Warm holds, stdin nudges, resident watchers, cloud runners, cross-host addressability claims,
  staff UI, compose/working-state UI, and sealed-record implementation.
- Provider adapters, generic session-id extractors, durable resume caches, automatic grants,
  session-minted seats, record-written presence, and any write under
  `tools/newsprint/web/.shell/`.
- Merging, pushing, granting a real record seat, or running a live agent before the advisor and
  Julian approve the plan and scratch rehearsal.

## Advisor review targets

1. Confirm exact-seat entries replace namespace prefixes; this is what makes runner-backed
   addressability an honest per-seat promise.
2. Confirm the proposed 30-minute default for `resumeWithinMs` and the decision to cool all sessions
   on butler restart.
3. Confirm timeout means one `SIGTERM` request plus an honest in-thread receipt, not a later
   `SIGKILL` or a false claim that the child exited.
4. Confirm `machine.repos`/`machine.egress` are declared for the later staff reading while the
   argv wrapper remains their enforcement boundary.
5. Confirm the spawned-session contract uses `zettel post` for answers, as directed, while the
   supervisor's timeout notice replies to the summoning thread.
