# Mention grant at Send implementation plan

> **For agentic workers:** Use superpowers:executing-plans to execute this single shared-composer slice. Steps use checkboxes. Report the plan commit before implementation; report implementation and screenshot receipts afterward. Do not merge without Julian's explicit ruling.

**Goal:** Selecting a mention only inserts text; Send grants the selected seats before posting, and a bare @ has no active suggestion.

**Architecture:** Keep `mentionOptions` as the sole authority for grant eligibility. The existing shared `attachMentionMenu` owns mention ranges, a cached options fold, pending grants, and the submit sequence; the shared Preact Composer renders the resulting note and action state. Keep ordinary thread/reply builders unchanged.

**Tech stack:** TypeScript, Preact, existing Vitest/jsdom and Playwright harnesses; no dependencies.

**Spec:** Julian's 2026-09-05 ruling in the task; `docs/superpowers/specs/2026-09-02-quiet-chrome-audit.md` (W1–W9); `docs/superpowers/specs/2026-09-03-shell-design-tokens.md`; Paper “Colophon quiet”, “Granting — at the moment of need”, right column.

## Global constraints and design reading

- Worktree `.worktrees/mention-grant-at-send`, branch `cc/mention-grant-at-send`, base `0198592b`. Primary remains on main. Stage explicit files only.
- Paper `get_jsx` and `get_computed_styles` read on 2026-09-05: note 11px/14px, Inter 400; action padding 7px block / 16px inline, 5px radius, #2E6152 fill; child text 12.5px/16px, #F2EFE7. Use the existing corresponding tokens.
- Paper currently gives the note #4A4137 (`--ink-soft`), whereas the task explicitly rules `--ink-muted`. A clarification is pending; default to the explicit task ruling unless Julian corrects it. No token registry changes.
- Copy uses the actual seat names, as Paper does: `archivist/claude is not yet granted on this document. Sending grants them — a signed act under your seat, revocable from the staff page.` Multiple names join with `and` (commas before the last for three or more), with `are`.
- Preserve mention promise strings, listbox placement (`menuPlacement`, `is-below`), existing `.margin-mention-*` dress, and `bindDismissible`.
- No new transient or dismissal path. Escape/Cancel preserve prose and chosen ranges; refusal never dismisses. No mention selection signs or sends anything.
- The staff page's “Grant and summon” confirmation remains untouched. Its later slice must make it a transient anchored to its row (Paper TR-0).
- Unsigned or non-granting viewers get no grant state by `mentionOptions`' existing rule. Keep the dispatcher's refusal backstop.
- Characterization tests remain unchanged. Focused behavioral and CSS gates change only where this ruling changes the contract.
- CLI patch version and changelog accompany the visible fix (0.85.1 → 0.85.2 on this branch); no merge.

## Task 1: Shared mention and submit contract

**Files:**
- Modify `tools/newsprint/web/.shell/margin.ts`: `attachMentionMenu`, `attachComposer`, view props.
- Modify `tools/newsprint/web/.shell/margin/view.tsx`: shared Composer presentation/attachment.
- Modify `tools/newsprint/web/.shell/margin.css`: pending-grant dress and note.
- Test `tools/newsprint/web/.shell/margin.test.ts`, `tools/newsprint/web/.shell/css-contract.test.ts`.

**Interfaces:** Extend the internal composer attachment with a presentation callback taking `{ pendingGrants: readonly string[], sending: boolean }`. The shared attachment installs/removes one native form submit listener and receives the existing ordinary send callback. No public/core interface changes.

- [x] Verify worktree package resolution with `realpath tools/newsprint/node_modules/@zettel/model` and run the focused baseline using `pnpm vitest run tools/newsprint/web/.shell/margin.test.ts tools/newsprint/web/.shell/css-contract.test.ts`.
- [x] Replace grant-confirm tests with both-composer tests for bare @ and submit-time grants. Representative keyboard check:

```ts
input(field, "@");
expect(margin.querySelector('[aria-selected="true"]')).toBeNull();
expect(field.hasAttribute("aria-activedescendant")).toBe(false);
const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
field.dispatchEvent(enter);
expect(enter.defaultPrevented).toBe(false);
expect(field.value).toBe("@");
// Repeat for Tab; ArrowDown then Enter inserts first; ArrowUp starts at last.
```

- [x] Assert selection inserts `@runner/needed `, shows the exact note, and sends nothing. Assert grant POST, staff GET, counter GET, then ordinary dispatch in order; allocator observes the grant counter first. Cover multiple grants in mention order, deletion via shifted ranges, unsigned/non-granting state, duplicate-submit suppression, refusal retaining text, and cancel/reopen retaining chosen ranges.
- [x] Run the changed tests and confirm the expected failures against the current implementation.
- [x] Implement the selection rules:

```ts
active = found.query === "" ? -1 : 0;
// Arrow key branch:
active = active < 0 ? (event.key === "ArrowDown" ? 0 : visible.length - 1)
  : (active + (event.key === "ArrowDown" ? 1 : visible.length - 1)) % visible.length;
// Only set aria-activedescendant when active >= 0.
// choose always calls insertMention; delete confirmGrant entirely.
```

- [x] Derive options once each composer paint (initial mount, input/selection, staff update), cache for menu rendering, and derive `pendingGrants = mentions.filter(m => options.grantNeeded.has(m.seat))`. Render the note between field/actions; render `.has-pending-grant` only while the list is nonempty, and `Grant and send` only in that state. Ordinary Send/Send reply remain quiet. A repeated seat needs only one grant call, preserving first mention order.
- [x] Route both composers through one guarded submit handler. Ordinary no-grant sends stay synchronous. For pending seats:

```ts
for (const grantee of new Set(pendingGrants.map(m => m.seat))) {
  await callMcpTool("zettel_grant", { record: recordName, seat: editor.agent, grantee });
}
await staff.refresh();
await observeRecordCounters(recordPath, editor.agent, alloc);
submit();
```

  Disable repeat submission during awaits; catch with `callbacks.onRefusal(messageOf(error))`; re-enable in `finally`. Preserve draft/ranges on all failed paths. A grant that lands before a counter-read failure still requires a successful counter read before retrying the ordinary send; retain that requirement for the mounted composer.
- [x] Replace the old grant-confirm CSS rule with state-scoped 7px/16px, token fill/ink/radius, 12.5px/16px. Add `.margin-grant-note` 11px/14px in the ruled ink. Check resolved styles in Chromium for quiet/pending compose and reply states, and reversal after removing state.
- [x] Investigate the reported duplicate “No turns yet” using a real new-thread scene. Current source has one renderer per empty thread, no such line inside the document Composer. Preserve distinct existing threads and their handles; fix a reproduced duplicate presentation, never suppress separate threads to hide it. Ask Julian for the affected record if the source/fixture does not reproduce it, and report the evidence explicitly.
- [x] Run the focused behavioral/CSS gates plus existing transient and mention characterization checks.

## Task 2: Signed browser proof, receipts, and handoff

**Files:** Modify the signed-grant case in `tools/newsprint/e2e/shell-mention-menu.e2e.ts`; update `tools/zettel-cli/package.json` and `tools/zettel-cli/CHANGELOG.md`. Add screenshot receipts under `docs/superpowers/receipts/mention-grant-at-send/`.

- [x] Update the existing isolated signed-record browser case to select first and click `Grant and send` explicitly. Keep canonical transaction assertions proving grant precedes mention. Update the raced-grant refusal to assert the inserted draft survives and Send re-enables, with no dialog.
- [x] Capture three literal application screenshots in light mode at a desktop viewport, from that real signed fixture:

```ts
await page.screenshot({ path: "docs/superpowers/receipts/mention-grant-at-send/01-bare-at.png" });
await page.screenshot({ path: "docs/superpowers/receipts/mention-grant-at-send/02-pending-grant.png" });
await page.screenshot({ path: "docs/superpowers/receipts/mention-grant-at-send/03-granted-and-sent.png" });
```

  First: bare @ listbox without active row. Second: inserted mention, note, filled Grant and send. Third: posted mention after the signed grant lands. Inspect all screenshots; attach canonical grant/mention ordering as the nonvisual proof.
- [x] Run `pnpm exec playwright test tools/newsprint/e2e/shell-mention-menu.e2e.ts --workers=1`; build with `pnpm --filter @zettel-tools/newsprint build`; run the CLI version gate after bump/changelog.
- [x] Self-review the final diff, retain all characterization files unchanged, stage explicit paths, commit implementation. Report test counts, screenshot paths, plan and implementation hashes, and any unresolved duplicate-line evidence to Julian. Wait for the ruling; merging requires a question in so many words.


## Implementation receipt — 2026-09-06

Plan committed and reported before code: `54274e182e091ee51d667caf4635a5f68833e659`.

The shared composer now renders the pending-grant fold and submits through one attachment.
Selection inserts only; empty queries remain inactive, including when the caret moves back to @.
An arriving document author refreshes the cached menu fold. Grant refusals retain the draft;
a failed counter read remains required across composer dismissal/reopening before any later send.
The existing listbox placement/dismissal and staff confirmation remain intact.

Verification on the implementation tree:

- Focused margin/CSS/transient/mention gates: **61 passed** (33 margin, 17 CSS, 11 other).
- Existing signed/unsigned mention browser file: **2 passed**. The signed case verifies exactly
  two added transactions: canonical grant for `cc/grant-runner`, then the structural mention.
  Its raced-key case verifies refusal, retained inserted draft, enabled retry, and no sent mention.
- CLI version/changelog gate: **15 passed**; branch version **0.85.2**.
- Newsprint TypeScript check, both browser builds, and `git diff --check`: passed.
- Focused independent review found caret-only and document-update cache gaps; both were fixed,
  covered by runnable checks, and the scoped re-review found no further issue.

Literal screenshots, visually inspected after animations settled:

- `docs/superpowers/receipts/mention-grant-at-send/01-bare-at.png`
- `docs/superpowers/receipts/mention-grant-at-send/02-pending-grant.png`
- `docs/superpowers/receipts/mention-grant-at-send/03-granted-and-sent.png`

**Ruling:** use the task's explicit `--ink-muted` for the note, despite Paper currently resolving
that note to `--ink-soft`. The pending clarification can change this one token reference; the
registry remains unchanged.

**Unresolved reproduction:** the reported duplicate “No turns yet” did not reproduce. The current
shell has one literal renderer, once per empty record thread, and none in the document Composer.
A focused scene opening the new composer with one existing empty thread confirms exactly one
visible line and one row for its handle. No rendering change is claimed for this item; Julian's
affected record/URL is still needed to explain the screenshot. Distinct empty threads have not
been collapsed or removed to make their separate testimony look like one.

The branch is held for Julian's ruling; nothing has been merged or pushed.
