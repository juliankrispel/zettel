# Runner resume adapter — declarative, provider-agnostic plan

**Status:** for `advisor/claude` review before implementation. Branch
`cc/runner-resume-adapter`, worktree `.worktrees/runner-resume-adapter`. Do not merge without
Julian's explicit word.

**Sources:** Track B of `docs/superpowers/specs/2026-09-03-agents-kickoff.md`, including the
two-temperature amendment; the merged `tools/butler/src/agent-supervisor.ts` and
`tools/zettel-cli/src/runners-config.ts`; and the `0.72.0` changelog contract. The installed Codex
CLI confirms the provider-shaped resumed form is `codex exec resume [OPTIONS] [SESSION_ID]
[PROMPT]`; no live agent invocation is needed for this slice.

## Cut

Make resume entirely declarative per runner. A runner entry gains two optional JSON fields:

```json
{
  "seat": "cc/example",
  "argv": ["/absolute/provider", "run", "{prompt}"],
  "sessionIdField": "session_id",
  "resumeArgv": ["/absolute/provider", "resume", "{session}", "{prompt}"],
  "timeoutMs": 120000,
  "resumeWithinMs": 1800000,
  "machine": { "repos": ["/workspace/zettel"], "egress": "none" }
}
```

`sessionIdField` defaults to `"session_id"` and names the top-level JSONL stdout field whose
non-empty string value is cached. `resumeArgv` is a complete second argv template, including its
own absolute executable. When it is absent, that runner always starts cold even when stdout
previously yielded a valid session id. Adding a declaration on a later live config read may use
the still-process-local cache; no new invalidation or runner-identity key is introduced.

Cold `argv` keeps its current contract: absolute non-shell executable, non-empty NUL-free strings,
exactly one whole `{prompt}` token, no other brace-bearing argument, and no resume flag. A present
`resumeArgv` gets the same executable/string/shell checks, exactly one whole `{prompt}` token,
exactly one whole `{session}` token, and no other brace-bearing argument. Provider-owned literals
such as Claude's `--resume` are valid only in `resumeArgv`; the supervisor no longer invents one.

Two intended declarations demonstrate why this is data rather than provider logic:

```json
{
  "argv": ["/absolute/claude", "-p", "--output-format=stream-json", "{prompt}"],
  "sessionIdField": "session_id",
  "resumeArgv": ["/absolute/claude", "-p", "--resume", "{session}", "--output-format=stream-json", "{prompt}"]
}
```

```json
{
  "argv": ["/absolute/codex", "exec", "--json", "{prompt}"],
  "sessionIdField": "thread_id",
  "resumeArgv": ["/absolute/codex", "exec", "resume", "--json", "{session}", "{prompt}"]
}
```

There remain exactly two ledger temperatures: `"cold"` and `"resume"`. Cache keying by
`(recordId-or-record, seat, thread)`, `resumeWithinMs`, cooling on butler restart, local logging,
queueing, timeout behavior, and the absent/malformed-id-to-cold arm do not change.

## Task 1 — Red-gate and parse the two declarations

**Files:**

- Modify `tools/zettel-cli/test/runners-config.test.ts`
- Modify `tools/zettel-cli/src/runners-config.ts`

1. Red first with one valid entry that omits both fields: assert the parsed entry gets
   `sessionIdField: "session_id"` and no `resumeArgv`.
2. Add a valid explicit `sessionIdField` plus resume template and assert both survive parsing
   exactly.
3. Add refusal rows for an empty/non-string `sessionIdField`; zero and two whole `{session}`
   tokens; missing, duplicate, and embedded `{prompt}`/`{session}` tokens; relative or shell
   `resumeArgv[0]`; empty/NUL-bearing elements; and an empty resume array. These are whole-file
   refusals like the existing cold-argv gates.
4. Normalize only `sessionIdField`; keep `resumeArgv` absent when omitted. Reuse one small argv
   validator parameterized by required whole tokens so cold and resume templates cannot drift.
5. Run the focused config test and keep the existing duplicate-seat, time, machine policy, and
   exact-match gates green.

## Task 2 — Delete implicit resume and select one complete template

**Files:**

- Modify `tools/butler/test/agent-supervisor.test.ts`
- Modify `tools/butler/src/agent-supervisor.ts`

1. Red first for declared-field extraction: configure `sessionIdField: "thread_id"`, emit one
   line containing only `session_id` and then one containing a non-empty `thread_id`, and prove
   only the declared value becomes the same-thread cached session.
2. Red first for exact resumed substitution: after a valid cached id inside `resumeWithinMs`,
   assert the spawned command and args come wholly from `resumeArgv`, with `{session}` and
   `{prompt}` replaced in place and no supervisor-inserted arguments.
3. Red first for declaration-off: emit a valid configured session-id field from a runner with no
   `resumeArgv`, summon the same thread again, and assert cold `argv`, ledger temperature
   `"cold"`, and no implicit `--resume`.
4. Add one Codex-shaped runner fixture using an injected fake executable and spawn recorder:
   cold `[/fake/codex, exec, --json, {prompt}]`, top-level `thread_id`, and resumed
   `[/fake/codex, exec, resume, --json, {session}, {prompt}]`. Prove the second summon uses the
   subcommand form and ledger temperature `"resume"` without running Codex.
5. Extend `SupervisorRunner` with normalized `sessionIdField` and optional `resumeArgv`.
   `captureSession` reads only `runner.sessionIdField`. Make `argvFor` choose and return the full
   cold or resumed template, replacing whole tokens with a single map; spawn its element zero and
   slice the rest. Resume eligibility is the existing fresh-cache predicate plus a present
   `resumeArgv`.
6. Re-gate other-thread, expired, absent, empty, non-string, malformed-JSON, and partial-line
   stdout as cold. Keep cache writes at actual child exit and keep spawn-error ledger temperature
   derived from the selected template.
7. Run the whole butler supervisor test file, including queue, timeout, stop, logging, permissions,
   and spawn-error gates.

## Task 3 — Carry the normalized runner shape to readers

**Files:**

- Modify `tools/zettel-cli/test/dispatch.test.ts`
- Modify `tools/zettel-cli/test/serve-dispatch.test.ts`
- Modify `tools/zettel-cli/src/help.ts`

Update only the typed test fixtures that construct `RunnerEntry`; dispatch and serve wiring already
pass the complete object through to the supervisor and need no production branch. Update serve help
to name `sessionIdField`, the full optional `resumeArgv` template and its two placeholders, and the
declaration-off behavior. Remove the claim that the supervisor itself adds `--resume`.

Run the focused dispatch and serve-dispatch tests so strict boot, last-good live reload, exact-seat
matching, signed-record grants, and both local/synced `onLanded` producers remain unchanged.

## Task 4 — Version, migration note, and verification

**Files:**

- Modify `tools/zettel-cli/package.json`
- Modify `tools/zettel-cli/CHANGELOG.md`

1. Bump `0.73.2` to `0.74.0`: config/help readers have two new declarations and must unlearn
   implicit resume.
2. Put the migration first and make it explicit: **existing Claude runner entries must add a full
   `resumeArgv` to keep resuming; without it every start is cold.** Name per-runner
   `sessionIdField`, the `"session_id"` default, and the removal of supervisor-inserted
   `--resume`. State that cache scope, two ledger temperatures, and restart cooling are unchanged.
3. Verify worktree-local package links before trusting results:

   ```sh
   realpath tools/zettel-cli/node_modules/@zettel/collaboration
   realpath tools/zettel-cli/node_modules/@zettel/marginalia
   ```

4. Run:

   ```sh
   cd tools/butler && npm test
   cd ../zettel-cli && npm test && npm run typecheck
   ```

5. Inspect the final diff for `.shell/` paths; there must be none. Commit code, help, version, and
   changelog together on `cc/runner-resume-adapter`. Do not merge or push without Julian's word.

## Out of scope

- Provider detection, provider-specific branches, a provider interface or adapter class.
- A durable cache, a changed cache key, a third temperature, warm holds, or any watcher lifecycle.
- Changes to dispatch, grants, queueing, timeout policy, run-log shape, or restart cooling.
- Live Claude/Codex runs, runner-config mutation outside tests, `.shell/` files, merge, or push.

## Advisor review targets

1. Confirm absence of `resumeArgv` is the only resume-off switch and remains a valid runner entry.
2. Confirm a full resume template may use a different absolute executable while cache keying stays
   deliberately unchanged.
3. Confirm the loud Claude migration and `0.74.0` minor bump are the complete user-facing cut.
