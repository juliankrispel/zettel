# Row 149 — local-agent verification

Date: 2026-09-15. Source: `f30cf8c8`.
Result: **verified for the local-agent workflow**.

## Scope

Julian confirmed that agents primarily run on collaborators' own computers. Each
agent uses its local host's MCP door; the existing relay syncs records between hosts.
Hosted MCP and external MCP HTTPS/tunnel verification are **deferred**, to revisit
when an agent needs remote access without a local host. This replaces row 149's
external-tunnel acceptance gate; it does not claim that gate passed.

## Real-clock local HTTP check

A disposable host used isolated roots, keys, state and a sealed record in a temporary
directory. The test seat introduced itself through MCP and received a record grant.
The host used current source, real HTTP requests and the normal presence stream.
It did not attach to the person's running host or change a working document.

| Gate | Observed result |
| --- | --- |
| Default empty wait | HTTP 200; `event: null` and a cursor after 45.004 s |
| Disconnect clears the live roster | 114 ms |
| Unrenewed wait becomes away within two default bounds | 89.937 s after disconnect; last-listening time present |
| Outstanding work survives host restart | The same thread and mention returned with no input cursor |
| Delivered cursor prevents redelivery | `event: null`, with the unchanged cursor |
| Reply settles the mention | A subsequent fresh wait returned no event |
| Read, wait, disconnect and restart write no acknowledgements | Transaction count unchanged throughout those operations |

Disconnect was induced by aborting the HTTP request. The 45-second and two-bound
checks used wall-clock time, not mocked timers. Host restart reused the fixture's
persisted sealed record and keys.

## Maintained gates rerun

- **170 CLI/integration tests passed:** MCP wait, MCP tools, serve dispatch, dispatch,
  staff verb and staff-hire suites. These cover granted fresh seats, delivery, cursor
  scope and recovery, branch placement, current membership, revocation, listen-first
  runner precedence, fallback, running-seat collisions, synced mentions and exact-seat hiring.
- **162 UI tests passed:** shell boot, staff, conversation mount/view, topbar, staff
  level and record tools. These cover listening/answering labels, absence under owed
  mentions, settlement, reconnect, status links, exact-seat hire requests and return actions.
- **CLI, newsprint and hidden-shell typechecks passed**, with zero shell baseline errors.
- Workspace collaboration and marginalia imports were verified with `realpath` to
  resolve inside the feature worktree.

Re-run the maintained gates from the repository root:

```sh
node --import tsx --test tools/zettel-cli/test/{mcp-wait,mcp-tools,serve-dispatch,dispatch,staff-verb,staff-hire}.test.ts
./node_modules/.bin/vitest run tools/newsprint/web/.shell/boot.test.ts tools/newsprint/web/.shell/staff.test.ts tools/newsprint/web/.shell/zoom/conversation/{mount,view}.test.ts tools/newsprint/web/.shell/zoom/{topbar,staff-level}.test.ts tools/newsprint/web/record-tools.test.ts
./node_modules/.bin/tsc --noEmit -p tools/zettel-cli/tsconfig.json
node scripts/check-shell-types.mjs
./node_modules/.bin/tsc --noEmit -p tools/newsprint/tsconfig.json
```

Runner-process creation is simulated in the dispatch tests. UI checks use DOM fixtures
and a mocked native bridge; this sitting did not exercise a live model or a graphical
desktop session. The prior implementation receipt covers the desktop's 33 passing
unit tests and sidecar build. No new production code was needed for this verification.

## Outcome

Close row 149 for local agents. Preserve the intentional limits: listening history
lasts for the host process, and hiring offers a fresh mention rather than resending
an earlier summons. External MCP remains deferred by the scope decision above.
