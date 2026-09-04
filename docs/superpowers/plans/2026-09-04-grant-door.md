# Grant door — the false promise becomes the door

**Status:** plan only; paused for `advisor/claude`. Branch `cc/grant-door`, worktree
`.worktrees/grant-door`. No product code, Paper mutation, version bump, or merge begins before
advisor review. Merge remains Julian's word; versioning waits for merge preparation.

**Sources:** the binding Paper board **Granting — at the moment of need** in *Colophon quiet*,
including every caption; the landed Track-S menu in `.shell/margin.ts` and its chosen-range
mention fold; the staff page's records column; `createStaffRecordReader`; the signed identity
fold; and the existing `zettel_grant` / `zettel_revoke` signed-write acts behind the mounted MCP
door.

## Binding surface

The menu has exactly three promises:

- runner + unsigned record: `answers in minutes`;
- runner + signed record + live grant: `answers in minutes`;
- runner + signed record + no grant + viewer may grant it: `not yet granted on this document`.

The third phrase is exact. A runner with no grant is omitted when the viewer cannot grant that
seat. Historical agent-shaped ghosts remain omitted. In-document humans keep `sees it next time
they read`; unsigned behavior stays byte-identical.

Choosing the third row does not edit the textarea. It opens one confirm card:

> Grant `<seat>` on this document?
>
> The grant is a signed act in this record, written under your seat. `<seat>` can then read this
> document and answer here. You can revoke it later from the staff page.

The actions are `Cancel` and `Grant and summon`. Cancel returns focus and restores value,
selection, chosen mention ranges, and record bytes exactly. Confirm lands the grant first, then
turns the active `@query` into the existing structural mention and submits the existing Compose or
Reply form. A grant refusal goes through `onRefusal`, leaves the draft byte-identical, and creates
no mention transaction.

The staff records column becomes one row per visible record. Unsigned wording stays unchanged.
An actionable missing signed grant says `not granted` and opens the same grant confirmation.
A live grant says `granted`; when the viewer may revoke it, `Revoke` opens the same confirmation
manner with the sentence inverted. No settings page, mode, or durable UI state is added.

## Existing acts and one transport

The revocation stop condition does not fire: signed envelopes already carry `revoke`, the fold
already derives `revoked`, and `revokeAtDoor` / `zettel_revoke` already enforce founder, rank,
self-revoke, frontier, and no-regrant rules.

Use the already-mounted `POST /.well-known/zettel/mcp` endpoint for both `zettel_grant` and
`zettel_revoke`. The browser sends an ordinary `tools/call` JSON-RPC request and treats
`result.isError` as the refusal sentence. This adds no endpoint, capability, transaction shape,
or server-side rule. Mentions continue through the shell's existing `POST /txn` path. Do not add
an HTTP revoke route, duplicate either identity rule ladder in JavaScript, or POST to the staff
reader.

## Blocking projection gap — advisor ruling required

The stated four-surface fence cannot currently satisfy the fold gates after revocation.
`createStaffRecordReader` publishes `granted: [...cls.authorized.keys()]`, but the identity fold
deliberately leaves historically authorized keys in `authorized` after a revoke and reports the
live retirement separately in `cls.revoked`. The staff response also omits `cls.founder`. Therefore
`margin.ts` and `staff.js` cannot tell any of these apart from the existing response:

- a live grant versus a retired grant;
- the founder, who may grant/revoke any seat, versus an ordinary member bound by string rank;
- an ungranted seat that may be admitted versus a revoked seat name that may never be re-granted.

Scanning raw `/doc` transactions in the browser is rejected: it would be an unverified second
identity fold and violate the record-reading rule. Remembering successful actions in page memory
is also rejected because reload would lie.

**Recommendation:** grant the smallest fence exception: add `founder` and sorted `revoked` seat
names to signed rows in `tools/zettel-cli/src/staff-records.ts`, with its focused test. Preserve
the existing `granted` field as the fold's historical authorized-key reading, then derive in both
surfaces:

```text
viewerLive = granted has viewer AND revoked lacks viewer
targetLive = granted has target AND revoked lacks target
mayAct     = viewerLive AND (viewer == founder OR target < viewer)
```

A revoked target renders `not granted` without a Grant door, because the fold forbids re-granting
that seat name. This is the only honest fourth state; relabelling it actionable would guarantee a
refusal. If the board intends different revoked copy, the advisor should rule the words while
keeping the no-door result.

Without that two-field read projection, stop after this plan. Do not implement a membership-only
approximation: it would dangle founder-only rank actions to ordinary members and keep showing
`granted · Revoke` after a successful revoke and reload.

## Margin implementation, after the ruling

Keep the change inside `margin.ts` plus its existing tests and dedicated e2e:

1. Widen the current staff trust-boundary parser only to the runner seats and current record's
   signed identity row. Match the current record with the existing pathname/name convention;
   malformed or absent identity data makes no signed-runner promise.
2. Extend the local menu row with one state: ordinary runner, human reader, or grant-needed
   runner. Reuse `matchingMentionSeats`; do not change its public type or add another matcher.
3. For a grant-needed row, capture the textarea value, selection, active query, and chosen ranges,
   close the listbox, and render one native accessible confirmation card. Cancel reinstates that
   captured state exactly.
4. On confirm, call existing `zettel_grant` with current record, viewer seat, and runner seat. Do
   not call `setRangeText`, allocate reply ids, or submit until the result is successful.
5. The grant carrier consumes one counter under the viewer's seat while the browser allocator is
   still on the pre-grant ledger. Before minting the mention, GET the existing record `/txns`
   reading, feed its names through `nextCounterFor`, and `alloc.observe` the viewer's highest
   claimed counter. This prevents overlap without changing boot or the server. If that readback
   fails, report through `onRefusal`; the grant may have landed, but the untouched draft still has
   no mention and a fresh menu read will show the live grant.
6. Apply the already-landed chosen-range replacement, then `form.requestSubmit()`. Compose still
   builds `buildRecordThread` + `buildReplyRich`; Reply still builds `buildReplyRich`; the existing
   dispatch and poster mint the mention transaction.

No modal framework, shared state service, local storage, optimistic grant, new parser, or new CSS
file is warranted. Reuse the margin's card/action/token classes unless the real board comparison
shows one missing declaration.

## Staff implementation, after the ruling

Keep one small confirmation controller in `staff.js` and styles in `staff.css`:

1. Validate `founder` and `revoked` on every signed staff record at the existing trust boundary.
   Derive live/actionable state with the three-line fold above.
2. Replace the records sentence with aligned per-record rows. Preserve unsigned and malformed
   readings. Show ungranted signed rows only when useful: actionable `not granted`, existing live
   `granted`, and the non-actionable revoked state described above.
3. `Grant` calls existing `zettel_grant`; `Revoke` calls existing `zettel_revoke`. Both confirmations
   name the runner and record, state that the act is signed under the viewer's seat, and use Cancel
   plus one affirmative action. The revoke body also says reading is not revoked, matching the
   existing act's receipt rather than promising eviction.
4. On success, immediately run the existing staff GET refresh; the five-second poll remains the
   fallback. On refusal, keep the card and action intact and show the existing alert. Confirmation
   opening/cancel and every staff read write nothing.

No shared frontend module is added for two tiny static entry points. The common law remains in the
server act and fold, not duplicated client code.

## Red-first gates

### `margin.test.ts`

1. Pin all three arms: unsigned runner, signed/live-granted runner, and
   signed/ungranted/actionable runner. Pin the exact third phrase and reject synonyms.
2. Pin both negative arms: ungranted viewer and rank-ineligible non-founder omit the runner; a
   revoked target is never offered a grant door.
3. Exercise Compose and Reply: choosing the third row opens confirmation without changing the
   draft; Cancel restores value and selection exactly; successful grant happens before structural
   mention dispatch and auto-submit.
4. Return an MCP `isError` grant refusal and prove `onRefusal` receives its sentence, draft and
   chosen ranges survive, and no editor commit exists.
5. Pin counter readback before mention allocation and the existing no-write behavior for menu
   reads/navigation/dismissal.

### `staff.test.ts`

1. Render unsigned, malformed, live-granted, actionable-not-granted, omitted-ungrantable, and
   revoked signed rows from one transposed snapshot.
2. Pin `not granted`, `Revoke`, confirm copy, accessible focus, Cancel, and token-only CSS.
3. Prove grant and revoke call only the existing MCP endpoint with the exact tool arguments, then
   GET-refresh. Refusals change no record-facing state and stay retryable.
4. Preserve the existing GET/ETag/hidden-page gates and the hostile-text `textContent` boundary.

### Dedicated e2e

Extend the two owning files rather than creating a broad suite:

- `shell-mention-menu.e2e.ts`: birth a signed record, configure a runner without a grant, and
  prove the exact third phrase; Cancel is byte-identical; Confirm lands a chain-valid grant then a
  structural mention in canonical transaction order; reload shows both and dispatch runs once.
  Race a conflicting grant after the menu read to force a real door refusal, then prove the draft
  survives and no mention transaction lands.
- `shell-staff.e2e.ts`: show `not granted`, grant through one confirm, reload to `granted · Revoke`,
  revoke through the inverted confirm, and reload to the honest non-actionable retired state.
  Compare transaction bytes around every read and cancel.

The e2e reads envelopes and sorts by the existing canonical key (`seq`, `agent`, range start) to
prove grant precedes mention; DOM timing alone is not evidence of record order.

## Verification and landing stop

Before trusting tests, verify Newsprint workspace package links resolve inside
`.worktrees/grant-door`. Run the two focused unit files, both owning e2e files, Newsprint typecheck
and full unit suite, then the CLI staff-record focused test and package/install closure if the
advisor grants the projection exception. Report counts.

Before requesting merge, capture the real signed-record menu, confirmation, and staff record rows
at the board scale and place the screenshot beside **Granting — at the moment of need**. Compare
spacing, typography, contrast, alignment, focus, clipping, exact phrases, and both confirmation
states; make targeted fixes only and finish the Paper edit.

At Julian's explicit merge word, apply the smallest novelty-based version bump and changelog entry
in the landing commit. Do not merge, push, or touch the primary checkout's record transactions.

## Advisor review targets

1. Grant the narrow `staff-records.ts` + focused-test fence exception, or name an existing folded
   reading that already exposes founder and revocation state.
2. Confirm MCP `tools/call` is the intended existing signed-write transport for both identity acts;
   no HTTP revoke route will be added.
3. Confirm a revoked runner reads `not granted` without a Grant door, because the seat name cannot
   be re-granted under the existing fold.
4. Confirm the post-grant `/txns` readback is the correct in-fence way to advance the browser's
   separate allocator before auto-submitting the mention.
5. Rule the final inverted revoke sentence before implementation; all grant copy and the third
   promise are already exact from Paper.

After this plan commit, stop for `advisor/claude`.
