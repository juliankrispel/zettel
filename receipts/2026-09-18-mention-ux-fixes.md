# Mention UX fixes — 18 September 2026

Implemented the seven findings from the Jev-assisted mention audit, based on `c26b834e`.

- Failed people lookup keeps the draft. Send retries; a successful lookup still distinguishes a known ungranted name from intentional unknown-name prose. Email addresses and existing mentions remain sendable. Concurrent reads are shared, and stale responses cannot send a changed draft.
- Escape dismisses both choices and explanatory states without losing focus. Keyup and delayed lookup responses respect dismissal; editing the query opens suggestions again.
- Composition keys bypass mention completion.
- The multiline reply textbox controls the suggestion list and identifies the active option. Options have stable IDs, stay out of the Tab sequence, and support assistive activation. Loading, failure, and unknown-name messages are described separately from selectable options. This follows the textbox/controlled-listbox relationship in [WAI-ARIA 1.2](https://www.w3.org/TR/wai-aria-1.2/#aria-activedescendant); the rich reply remains a multiline textbox.
- Hire uses the existing two-line grant-row layout, keeping the action and name readable.
- Failed lookup no longer claims an agent is unknown. A genuinely unknown name gives a next step.
- Present people sort first within equally relevant name matches.

Browser verification exposed a related issue: the generic refusal callback writes into hidden classic-shell furniture. Composer refusals now also appear beside the reply, including grant and hire failures. Sending closes the picker so the same failure is not shown twice. Other shell action notices were not changed.

## Verification

- 380 tests passed across 19 focused suites, including the conversation modules and the shared matching helper's classic composer/margin callers.
- Shell and e2e TypeScript checks passed.
- 15 CLI version checks passed; patch version **0.163.1**, with a short changelog entry.
- 12 browser cases passed across Chromium and WebKit: deleting and retyping mentions, menu placement, compact long descriptions, dismissal/accessibility wiring, readable Hire labels, and failed lookup/retry. The four new cases were rerun after closing the picker on Send and all passed.
- Workspace package realpaths resolved inside the dedicated worktree.
- Screenshots inspected: [picker](mention-ux-fixes/picker-webkit.png), [failed send](mention-ux-fixes/lookup-failed-webkit.png).

The new regression checks failed before the fixes. Two older browser fixtures were updated: the picker now includes Hire, and `zettel_introduce` no longer accepts a record argument.

Real VoiceOver output and native IME sessions have not been exercised; composition handling was checked with composing keyboard events, and accessibility relationships with DOM assertions. Browsers used scratch records. No live records, app restart, deployment, or release.
