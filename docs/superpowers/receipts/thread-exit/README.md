# Thread exits — implementation report

Plan: `77512d88f272a735e75f2e3619dad8ef844ec5de`.
Branch: `cc/thread-exit`, worktree `.worktrees/thread-exit`, based on `a06ad56f`.
Receipt CLI version: **0.85.4**. Originally submitted for ruling without merging.

Merge authorized on 2026-09-07. Integrated `main` at `4519cdb9`, preserving its
0.86.0 changelog and assigning this fix **0.86.1**. Merge checks: 71 UI tests passed,
24 CLI tests passed, and the newsprint typecheck passed. The sole failing test is
the documented block-menu first-cell caret regression at `block-menu.test.ts:280`;
it also fails on unmodified `main` at `4519cdb9`.

The open card has one Resolve text action, beside its existing reply door/composer.
The viewer's owed set controls the line above it. The passage-row owed label and
the existing minimap owed tick/hover label open and focus the composer. Escape
retains the draft and returns focus to its opener; ordinary reply dismissal and
mention-menu behavior retain W9's contract.

Resolve uses the existing motion function, focuses the next anchored row (fanning
its cluster when necessary), or the footer summary when there is none. The footer
count carries a state motion key. Resolved cards retain their footer reading.

`unansweredFor` now excludes a decided proposal whose last live reply is its own
opening turn. Reply identity, including tombstoned boundaries, distinguishes a
later proposer reply. Acceptance and rejection do not become turns or alter the
parent's owed state. The existing callers continue to use this one derivation.

## Literal shell receipts

Paper source: `01M1H5JTKT3YEC5R8T89RARZ4D`, board `RG-0`, card `RN-0`,
exit `1GQ-0`, owed `1GR-0`, composer row `1GU-0`.

Captured in Chromium at 1440 × 1100 from this worktree's built shell. These are
screenshots of the real editor over an immutable copy of the signed Insulin record,
not a reconstructed card. The server's roots, state and held directory are isolated
under `/private/tmp/thread-exit-receipts`; only the copied record was resolved.

| Receipt | What it shows |
| --- | --- |
| [Running shell](running-shell.png) | Insulin, the anchored peptide-hormone row, and its viewer-specific owed door. |
| [Peptide-hormone card](peptide-card.png) | Thread `87.anVsaWFu` as Julian: owed line, reply field, and exactly one Resolve at the foot. |
| [Owed card in the shell](peptide-owed.png) | The same open conversation in its literal document lane. |
| [After Resolve](after-resolve.png) | The card leaves the anchored lane; the footer reads **2 resolved**, up from 1. |
| [Owed by someone else](owed-by-someone-else.png) | The same thread viewed as `archivist/claude`: it is owed by Julian, so this viewer has no owed line. |

Resolve returned **HTTP 201**, naming `julian.120.json`. The footer summary was
`document.activeElement`; its count used **180ms** state motion and the footer
used **220ms** reflow. Reload retained **2 resolved**. CLI verification of the copy
reported `nothing unanswered for julian`. The original Insulin record still reports
one owed thread, `87.anVsaWFu`. [Recorded motion](resolved.json).

[Computed styles](styles.json) verify the 12px row gap; reply padding 7px/11px,
paper-soft background and 12.5px/16px type; Resolve's identity ink, 12.5px/16px type,
zero border and transparent fill; and the 11px/14px owed line. No page errors were
reported. Both full-card captures were visually inspected.

The receipt server was launched with:

```sh
XDG_CONFIG_HOME=/private/tmp/thread-exit-receipts/config \
XDG_STATE_HOME=/private/tmp/thread-exit-receipts/state \
XDG_DATA_HOME=/private/tmp/thread-exit-receipts/data \
ZETTEL_NO_BROWSER=1 \
node --import tsx tools/zettel-cli/src/index.ts serve --port 0
```

It served the final capture at `http://127.0.0.1:64749/Insulin-receipt/?as=julian`.
The isolated signing setup used the existing locally granted key; the first attempt
without that key was refused and is not represented as a successful receipt.

## Verification

- Workspace package realpaths resolve into `.worktrees/thread-exit/packages/`,
  including model, marginalia and editor.
- **71 focused tests passed**: margin, minimap, CSS contract, suggestions and transient.
  After adding footer motion keys, the affected margin/CSS suites passed again: **54**.
- **45 CLI tests passed**: unanswered, owed notice, shelf state and version.
  The final unanswered regression also checks that retracting the opening note cannot
  turn a later reply into the proposal's own turn; it passed for acceptance and rejection.
- The regression fails against the original derivation and passes with the fix.
  [Original failure](truth-before.txt).
- **6 browser tests passed** across `shell-margin-in-place.e2e.ts`,
  `shell-margin.e2e.ts` and `shell-mention-menu.e2e.ts`.
- Newsprint and CLI typechecks, both web bundles, and `git diff --check` passed.

Focused commands, from the worktree root:

```sh
node_modules/.bin/vitest run tools/newsprint/web/.shell/{margin,minimap,css-contract,suggestions,transient}.test.ts
node --import tsx --test tools/zettel-cli/test/{unanswered,owed-notice,shelf-state,version}.test.ts
node_modules/.bin/playwright test --project=newsprint tools/newsprint/e2e/{shell-margin-in-place,shell-margin,shell-mention-menu}.e2e.ts
node_modules/.bin/tsc --noEmit -p tools/newsprint/tsconfig.json
node_modules/.bin/tsc --noEmit -p tools/zettel-cli/tsconfig.json
```

Resolve undo is outside this change. The original receipt run performed no merge
or push; the subsequent local merge authorization is recorded above.
