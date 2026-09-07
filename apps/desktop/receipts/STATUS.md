# Desktop verification — 2026-09-07

**Implementation is not cleared for merge: the two live process-count gates remain open.**

Fence grants: commit `53c156e5`, CLI 0.86.2, protocol unchanged at 5.
Desktop implementation: the commit containing this receipt (see `git log -1 -- apps/desktop`).
Paper: Colophon quiet, Desktop — tray and menu, `24S-0`, updated to the ruling.

## Passed automated checks

- 53 focused Node tests: identity route/handshake validation, shelf debt surviving presence,
  existing shelf-state route behaviour, butler dependency boundary, CLI version/changelog.
- 29 browser tests: the three pinned sentences and existing top-bar tooltip wiring.
- CLI and Butler TypeScript checks.
- 10 Rust tests (9 substantive checks plus the fake-process entrypoint), including real subprocess
  attached/owner/none cases, two simultaneous controllers yielding one spawned server, adopting
  launcher, protocol mismatch, foreign listener, exact argv/cwd/env, anonymous SSE URL, count and
  first-record URL handling, and a measured ten-second timeout without a duplicate spawn.
- Cargo Clippy with warnings denied, formatting, and an unsigned local dev-bundle build.
- Workspace package realpaths were checked: model and collaboration resolve inside this worktree.

Raw successful test output: `fence-tests.txt`, `browser-tests.txt`, `rust-tests.txt`.
Build and lint output: `dev-build.txt`, `clippy.txt`.

## Live observations (not the merge receipts)

The original discovery note named PID 31742 on port 9388. Its permitted identity request timed
out after 3 seconds. Later in the sitting, that listener disappeared. The note then named a
separate source host, PID 34860 on port 9390, whose identity answered in 80.927ms. It lacked
`version` and `seat`. A later host, PID 48511 on 9388, answered in 834.755ms and also lacked the
fields (build `0d9f5f37`). These are different hosts; they do not establish a latency regression
or prove that the original three-second timeout disappeared on the original process.

One dev app launch against the source host showed the expected native refusal:
“host has no valid seat field; restart with the desktop fence grants”. It did not spawn a host.
The CUA accessibility read saw that dialog. Subsequent screenshot/accessibility calls timed out;
a one-second native stack sample showed the ordinary AppKit event loop, with no blocked modal
or mutex on the main thread. Cmd-Q subsequently closed the app, verified by absence of its
PID 52679. This is a None/refusal observation, not a successful attached-window capture.

No macOS permission prompt was observed during this refusal launch. A successful owner launch
and held-directory access were **not exercised**, so this says nothing about their TCC prompts.
No permission was pre-granted or changed.

## Pending coordination and live gates

A question was sent to Julian before stopping the source host, because it was separate from the
idle launchd job and could belong to an active session. No answer had arrived when this receipt
was written. Other butler processes changed during this sitting; none was stopped or replaced
by this task. Installing a replacement CLI or changing the actual launch-agent recipe also has
not been done. Re-read current process/discovery state before resuming; these PIDs are evidence,
not future stop targets.

Required next steps, once the live window is coordinated:

1. Run the dev fence-grant build through launchd with a retained/restorable recipe. Launch the
   app, capture the loaded window and tray, enumerate actual zettel serve processes (exactly
   one), and prove attached Quit preserves that PID/epoch.
2. Temporarily unload the job without deleting its plist, launch the app, capture owner startup,
   exact child argv/cwd and environment keys, and enumerate exactly one zettel serve. Launch a
   second app instance and prove it attaches; its Quit must leave the owner alive.
3. Capture tray at zero and with the owed dot, using a disposable record/seat. Capture owner
   Quit cancellation, then confirmation and child exit/reaping; record actual TCC prompts.
4. Exercise the loaded-but-idle owner path: no staff warning, stop only the owned child.
5. Restore the original launchd setup, record the final process count, and report the capture
   paths and implementation hash. Do not merge without both process-count receipts.

No signing/notarisation, publication, deployment, merge, credential storage, or live-record edits.
