# Updates in context — row 164

Implemented on `codex/updates-in-context`, based on main `6487b3f7`; CLI 0.162.0.

The update button opens the first unread reply in its full conversation. The floating line counts
individual replies and keeps its sequence when new replies arrive. Next ends at the final reply.
Earlier turns remain readable above the divider. Navigation writes neither read markers nor transactions.
Wheel, touch and reading keys acknowledge a reply after its beginning was visible and it scrolls past
the sticky passage. Explicit Mark read and successful replies retain their per-response behavior.

## Verification

- 179 focused tests across review, top bar, page mount, conversation mount and composer; shell typecheck.
- 15 CLI version/changelog checks; diff whitespace check.
- Scratch-record end-to-end flow passes in Chromium and WebKit after rebasing onto current main.
  It checks direct navigation, individual counts, last-item exit, no navigation read/write side effects,
  actual wheel acknowledgement, sent reply visibility, later arrivals, reload persistence and narrow pill bounds.
- Browser testing caught passive wheel delivery after compositor scrolling; measuring before scrolling fixes it.
  Focus and pointer actions cancel the gesture window before UI-driven scrolling.

[Reading](updates-in-context/updates-reading.png) · [Reply sent](updates-in-context/updates-replied.png) ·
[390px](updates-in-context/updates-narrow.png)

## Jev as a development tool

Three batches, 45 classifications, model `jev-1.13.0`: requirement/test audit, concrete source scenarios,
and focused final checks. [Questions and responses](updates-in-context/jev-review.json) retain the evidence;
no credential or source snapshot is stored there. Jev is not a product dependency.

The useful pattern is batch classification of small, independent claims, followed by source inspection and
executable checks. The broad audit incorrectly certified individual-reply counting and last-item exit in
the old code. A later pass incorrectly questioned frozen arrivals, which a regression test proves.
Its listener-cleanup doubt was checked against every window/document add/remove pair. These scores are
review leads, not gates. Jev did not find the browser event-ordering failure; the browser test did.

## Known limits

- Scrollbar-only movement still uses explicit Mark read; gesture intent expires after 1.5 seconds.
- 390px screenshot records existing passage clipping; this slice checks the review line fits, not that
  the phone shell is ready. Phone layout remains separate work.
- Renaming still changes the local read-marker namespace; migration of those markers is a follow-up.
- No release, app restart or live-record edits.
