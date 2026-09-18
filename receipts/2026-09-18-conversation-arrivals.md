# Conversations and updates — Jev UX pass

Owner priority: conversations and updates. Based on main `409aa521`; CLI 0.163.0.

## Delivered

One “↓ N new replies” control for eligible replies arriving below the open conversation's viewport.
Activating it reveals the first arrival. It disappears when arrivals come into view, without marking
them read. An active review sequence keeps its frozen order and takes precedence in the same slot.
The slot reserves its space throughout the conversation, so changing controls never moves the passage.
The draft, focus and reading position stay unchanged when replies arrive.

[Before catch-up](conversation-arrivals/conversation-new-replies.png) ·
[After catch-up, draft preserved](conversation-arrivals/conversation-caught-up.png)

## Jev's contribution

`jev-1.13.0` evaluated six evidence-backed candidates for impact and design fit in one request,
then eight interaction scenarios in a second request: 20 judgments in total. Requests took 0.72s
and 0.66s; 3,754 input and 641 output tokens. Credentials stayed in memory. No runtime dependency.

Impact uses a 0–3 scale: cosmetic, easier to understand, removes repeated work/missed activity,
then unblocks an essential action or prevents lost work. These are model opinions, not user measurements.
Scores 1.99 and 1.98 are effectively tied; the existing spec's new-reply pill made arrivals the narrower first slice.

| Candidate | Impact / 3 | Confidence | Design fit |
|---|---:|---:|---|
| arrival | 1.99 | 0.92 | fits |
| last_read | 1.98 | 0.96 | fits |
| drafts | 1.96 | 0.00 | tension |
| pill_shift | 0.68 | 0.32 | fits |
| reply_copy | 0.96 | 0.85 | fits |
| hover_read | 1.46 | 0.45 | opposes |

The eight scenario checks covered arrival, already-visible replies, another conversation, frozen review,
explicit catch-up, leaving, wording and stable layout. Jev classified each proposed behavior as consistent;
this checks interpretation of the supplied rules, not implementation correctness. Browser tests found the
actual integration gap: arriving turns animate from zero height and need measuring again when animation ends.

## Verification

- 158 focused tests: review, page mount, conversation mount and composer.
- Shell TypeScript check; 15 CLI version/changelog tests; whitespace check.
- Four browser checks: existing review and new live-arrival scenarios in Chromium and WebKit.
- Live-arrival checks assert exact scroll and earlier-turn position, focused draft and its contents,
  batched arrival count, focus on the first reply after clicking, unchanged read count and no visit transaction.
- Workspace package paths resolve inside the feature worktree. All browser records are scratch records.

Next candidate: final short replies that cannot scroll past the sticky passage still need Mark read.
Hidden drafts need a navigation design; hiding Mark read needs accessibility consideration. Neither changed.
