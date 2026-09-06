# Thread exits

Branch `cc/thread-exit`, worktree `.worktrees/thread-exit`, from `main` at `a06ad56f`.
Plan → report commit → implement → report commit and receipts → await ruling. No merge.

## Contract and sources

Read W9 in `2026-09-02-quiet-chrome-audit.md`: keep the existing reply door,
draft retention, mention-menu dismissal and focus-return contract.
Paper file `01M1H5JTKT3YEC5R8T89RARZ4D`, board `RG-0`, card `RN-0`:
`1GQ-0` is a column with 2px top padding and 8px gap; owed line `1GR-0`
has baseline alignment and 6px gap; row `1GU-0` centres its children 12px apart.
Reply uses paper-soft, 7px/11px padding and 12.5px/16px type. Resolve uses
12.5px/16px identity ink, with no border or fill. Owed copy is 11px/14px.

## Implementation

1. Move the sole Resolve text action from the card header to the end of the card,
   alongside the existing flexible reply door/composer. Keep resolved cards' footer path.
   Show “● waiting on you — reply below, or resolve if this settles it” above this
   row only when the existing viewer-specific owed set contains the thread.
2. Make the row's owed label a separate keyboard-accessible text action beside the
   row toggle (no nested interactive controls). It opens the thread and composer,
   focusing the textarea. Use the same arrival path for the existing minimap owed
   tick/hover label; keep ordinary navigation and clustered ticks intact.
3. Fix `unansweredFor` once: a decided proposal with only its own opening turn last
   is settled. Compare the reply identity, not just its author: a later reply by
   the proposer is a new turn and can be owed again. Leave parent replies alone.
   All shelf, minimap, margin, CLI and agent-notice callers keep this derivation.
4. Resolve through `animateMarginChange`; after successful dispatch focus the next
   anchored row below (including a clustered row), or the footer summary when none.
   Preserve state/focus on refusal. The resolved footer count derives from the record.
5. Add focused view/integration and CSS-contract checks, and an unanswered regression
   covering acceptance/rejection, renewed proposer replies and parent independence.
   Bump CLI patch version with its changelog entry under the repository release rule.

## Verification and receipts

- Install local worktree dependencies and verify workspace package realpaths before tests.
- Reproduce the owed defect with a failing test, then run unanswered and its direct
  consumer suites, margin/minimap/suggestion/W9 tests, CSS contracts and relevant build checks.
- Run this worktree's literal shell with an isolated copy of the peptide-hormone record.
  Capture the running shell, the owed card/exit row, the post-Resolve state and focus/count,
  and a card owed by another seat with no owed line. Do not resolve a live human thread
  merely to produce a screenshot.
- Report hashes, runnable checks, screenshots and any limitation. Wait for the ruling;
  merging requires an explicit question and approval.
