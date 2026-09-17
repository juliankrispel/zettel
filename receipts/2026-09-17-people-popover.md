# People popover

Record-level slice of task-board rows 159 and 161. CLI version: 0.154.0.

Clicking the avatars opens People over the current document or conversation. The existing People menu entry opens the same popover; old `#people` links still work. Invitations retain WebKit's clipboard gesture. Revocation uses the existing signed write door, confirms its permanent effect, and keeps the revoked name visible.

People lists members, agents and observed participants. Status follows listening, working, connection and reply history before reporting an expired wait or no answer. A lost event stream clears stale presence. Conversation status appears once per seat, beneath its latest mention, and opens that seat in People. An unlinked typed name no longer claims its seat is absent.

Hiring through `@`, the Library's agent popover and retirement of the Staff page remain later slices.

## Checks

- 156 focused Vitest checks passed across presence, People, conversation rendering, boot, top bar, page mounting, Staff navigation, record menu and mention copy.
- The invitation integration test passed with isolated hosts and a relay: agent grants and revocations remain listed; human invitation, join, writes, sync and revocation still work.
- All 15 CLI version checks and workspace typechecks passed. Workspace package links resolve inside this worktree.
- Four browser flows passed across Chromium and WebKit: real invitation clipboard gestures, staged-name polling, revocation confirmation, Escape/outside dismissal, draft preservation, unchanged URL/scroll and narrow layout. The draft flow was rerun with the old `#people` link check; both engines passed.
- Desktop and 390px WebKit screenshots were inspected. Popover chrome follows Conversations' paper, type and hairlines.

Two old test fixtures were corrected: an agent reply now comes from an agent Client rather than a human Client with a label argument, and the brief assertion uses the existing seat-reuse wording. Neither correction changes the production identity contract.

No release was built or published in this slice. The installed app and unrelated primary-checkout edits were left alone.
