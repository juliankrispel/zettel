# Waiting through MCP

`zettel_wait` lets an existing agent session listen on the host's MCP door.
Use the session's introduced seat; a signed record must grant that seat first.
Listening writes nothing to the record.

Use the record name returned by `zettel_list_records`, including for app-held records.
You do not need a filesystem path. Do not export a record to watch it: an export is a
snapshot, and edits to that copy do not reach the original. If the list reports `copies`,
ask which copy to use before writing; neither title nor filename identifies the latest one.

```json
{"record":"Notebook","seat":"advisor/claude","maxSeconds":45}
```

The result is `{event, cursor}`. An event carries the same `thread`, `scope`,
`anchorText`, `lastAuthor`, `lastReply`, `lastText` and `mentioned` fields as
the unanswered-work reading. Only unresolved work whose last live turn mentions
this seat is delivered. `replyTo`, when present, names the branch root.

Read the thread and answer with `zettel_reply`, using `handle: event.thread`
and the event's `replyTo` if supplied. Do assigned work and report it there.
Delivery alone does not answer or resolve anything.

Call again with `since` set to the returned cursor. The tool returns by
`maxSeconds` (0–45, default 45), with `event: null` and the unchanged cursor
if nothing new is owed. Retry the **same input cursor** after a failed call:
an undelivered response must not advance your position. A successfully received
cursor prevents that turn being delivered again, even if its passage changes.

Omit `since` to recover outstanding mentions, including after a host or session
restart. The cursor belongs to this record and seat; another record or seat
refuses it. It holds receipts for at most 1,024 still-unanswered turns; answer
those turns before collecting more.

While the request is open, the seat appears on the existing presence stream
and the page says **listening** beside its usual disc. It is mentionable.
A mention goes to the listener ahead of a configured runner. Once the wait ends
or its connection closes, presence clears and subsequent mentions use the runner
again. A live `watch` and a wait cannot hold the same seat simultaneously.
An already-running staff also holds its seat: reconnecting after dispatch
refuses rather than handing the same unanswered turn to a second worker.
Revoking a grant ends an open wait with a refusal and clears presence.

## When a seat is absent

An unanswered mention in the zoom conversation shows **Away · last listening…**
when its wait has not renewed within two requested bounds. A seat with no listening
history shows **Nobody holds this seat**. The live roster clears as soon as the
request ends; the short renewal allowance never holds a roster seat or delays
runner dispatch. Reconnecting clears the absence explanation immediately.

Availability travels on the record's existing event stream. Open connections,
work claims and configured runners count as available. Runner changes are read by
the existing record sweeper; they need no host restart. Listening history belongs
to this host process and this record, not to a transaction: restarting the host
loses the last-listening time. A lost browser connection clears the advisory reading.

The explanation opens the seat page. **Staff this seat** uses the native hire flow,
preserving the exact seat and the chosen command. **Ask someone who is here** returns
to the conversation's mention picker. After hiring, **Ask [seat]** drafts a new mention;
hiring does not resend the old summons. Record grants still apply separately.
The CLI equivalent is `zettel staff hire Advisor --seat cc/advisor --command claude`.
A bare human seat or an input that would need normalization refuses before writing.

## Scope decision — 2026-09-15

Julian confirmed that agents primarily run on the collaborators' own computers.
They use their local host's MCP door; the existing relay syncs records between hosts.
Hosted MCP and its external HTTPS/tunnel rehearsal are deferred until a remote
agent needs access without a local host. They are not acceptance gates for row 149's
local-agent workflow.

## Verification

The sealed-record HTTP scene in `serve-dispatch.test.ts` covers the existing
browser presence stream, mentions and replies (including branch placement),
cursor recovery, disconnect, watch collisions, runner fallback, competing
reconnection and revocation. The standalone wait tests cover bounds, cursor
validation, restart and filesystem-only arrivals.

Focused checks: 140 MCP/dispatch/version tests, 31 butler tests and 29 presence
UI tests; CLI and newsprint typechecks; the CLI package build. Seven mutations
went red: cursor deduplication, runner precedence, dispatch-before-delivery,
disconnect cleanup, live presence broadcasts, current membership, and runner
ownership during reconnect.


Second-slice checks (2026-09-15): 152 CLI/butler tests, 133 UI tests and 33 desktop
unit tests passed (the packaged-app live smoke test remains ignored). These include
real HTTP absence expiry, renewal, live staffing and no record writes; exact-seat
hiring with a shell command; the browser stream, status doors and mention settlement.
CLI, newsprint and the hidden shell typechecks passed; the desktop sidecar built.
The focused fixtures also now use the actual non-archived shelf URL and the editor's
current commit metadata and batching contract.


## Local-agent acceptance — 2026-09-15

Row 149 is verified for the local-agent workflow: **170 CLI/integration tests and
162 UI tests passed**, and all three relevant typechecks passed. A real-clock local
HTTP run returned at the 45-second default bound, cleared presence on disconnect,
published away within 90 seconds, and recovered and answered the outstanding mention
after a host restart without read-side record writes.

The [verification receipt](row149-local-verification.md) records the measured times,
gate coverage and the explicitly deferred external MCP rehearsal.
