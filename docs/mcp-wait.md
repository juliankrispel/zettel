# Waiting through MCP

`zettel_wait` lets an existing agent session listen on the host's MCP door.
Use the session's introduced seat; a signed record must grant that seat first.
Listening writes nothing to the record.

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

This is row 149's first slice. Remaining: last-listening history and the
**away / nobody holds this seat** explanation under an unanswered turn, its
seat-page staffing doors, and a receipt through the external rehearsal tunnel.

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
