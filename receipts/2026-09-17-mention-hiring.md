# Hiring from @

New bare names offer Hire in the conversation composer. The person chooses a found Claude Code
runner or a session of their own; the first hire has no default, and later hires remember the
choice on this device. A bare @ also offers Hire an agent.

Send prepares the signed notebook and record grant, catches up the sender’s counters, and posts
the mention. A Mac runner requires native confirmation. Browser requests cannot create runner
entries. Cancelled or refused setup keeps the draft; a changed draft or conversation is never
sent by an earlier pending setup. Retrying setup does not duplicate its briefing.

The session option includes connection instructions, also available in People. A first
`zettel_wait` without `since` includes the seat’s granted notebook. Existing listener precedence
is preserved. Hiring choices, grants and execution remain deterministic; no model runs in the app.

A development-only TypeSafe call (Jev 1.13.0, 611 input / 87 output tokens) compared dialog labels.
It preferred “Connect an existing agent session” (0.75 confidence). Its briefing-timing judgment
was uncertain (0.32 confidence); the copy now states explicitly that sending saves the briefing.
These are wording judgments, not evidence of implementation correctness.

## Verification

- 121 focused frontend checks passed, including native cancellation, retries and counter catch-up.
- Chromium and WebKit passed the hiring flow, Escape, remembered choice and narrow layout.
- 120 CLI/MCP/version checks passed; wait and notebook checks also passed.
- The signed integration check delivered a real posted mention, returned the notebook on first
  wait, retried without duplicate writes, and prepared a notebook made by native hiring.
- Desktop: 37 passed, 2 existing release-resource checks ignored.
- All four TypeScript projects passed; workspace packages resolve into this worktree.

Three existing `zoom/fence.test.ts` assertions fail identically on baseline `ce327e6a`:
shared toolbar imports, the moved suggestion builder, and the expanded working callback.
The import-graph boundary checks pass. The baseline was rerun in the unchanged People worktree.

No hired agent session was started. This branch is source work; no app release was published.
Library-wide agent management, retiring the Staff route, and the stdio MCP shim remain later slices.
