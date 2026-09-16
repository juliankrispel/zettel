# Nik demo: editing and collaboration follow-up

Based on the demo build at `5f72ff36`; fixes are on `codex/demo-hardening`, CLI 0.151.2.
The real Nik demo record was not changed during diagnosis.

## Reproduced and fixed

- **Typing waited for a pause.** The commit scheduler reset a 500 ms timer on every
  edit. Continuous typing had no delivery deadline. It now batches for at most
  100 ms from the first pending edit. Local undo grouping and composition guards
  remain independent of the network cadence.
- **Relay work multiplied while requests were slow.** Three local writes started
  three simultaneous manifest reconciliations. One reconciliation now runs per
  record, with a trailing round for edits received during it. Multiple SSE events
  already present in a received chunk request one reconciliation.
- **Every sync boundary reread the shelf.** A read-only measurement of this Mac's
  71-record shelf (6,987 transaction files) took 256–295 ms per identity check,
  plus 75–89 ms to scan the roots once warm. Unchanged identity checks now take
  26–28 ms; the root scan still costs about 79 ms. Cold checks still load records.
  The cache checks file names, inode, size, modification and change timestamps,
  including namespaced transaction directories. Duplicate detection and transaction
  authorization remain active. These are local timings, not a measured WAN latency
  guarantee.
- **Rich paste lost the quote.** Pasting a headline into an empty leaf quote
  replaced the quote marker. In populated quotes, rich blocks were created at the
  record root. HTML and Markdown paste now inherit the quote parent, preserve the
  wrapper, and keep text before and after the selection in its own blocks. Nested
  clipboard structure and inline marks survive. Undo/redo restores the operation.
- **Enter after a quoted heading escaped the quote.** Headings now get a paragraph
  sibling in the same quote, matching quoted paragraphs.

## Verification

- 1,014 focused tests pass across view-dom, editor, marginalia, commit scheduling
  and live sync.
- 15 sync tests pass, including two-host relay convergence, restart/catch-up,
  collision behavior, path aliases, and writes arriving during a blocked request.
- 15 version checks pass.
- 68 new Chromium/WebKit cases pass: quotes with direct text or child paragraphs,
  copy/paste within the same editor, Backspace/Delete on both sides of quotes,
  empty/nonempty paragraph, heading and code boundaries, undo/redo, and continued typing.
- 20 main-record browser checks pass across Chromium/WebKit: saved headline paste,
  transmission during continuous typing, reload, backspacing to an empty document,
  and modified Backspace.
- Type checks pass for view-dom/newsprint, CLI, and newsprint e2e.

The broader newsprint suite still has 11 assertion failures. All reproduce on the
unchanged demo commit: mention-brief (1), skip-collector (1), shell block-menu (1),
toolbar (1), zoom fence (2), zoom marks (1), zoom motion tokens (1), CSS contract (1),
desktop-host (2). Browser tests must run outside the filesystem sandbox; blocked
browser launches initially added unrelated failures to that count.

## Still open

The reported **unintended Backspace deletion in the main Nik record** has not been
reproduced. The boundary matrix preserves text and undo history, but this does not
establish that the demo's exact gesture is fixed. Next useful evidence is the two
adjacent elements and caret/selection immediately before the destructive keypress;
add that exact sequence to the browser matrix before changing deletion semantics.

## Run again

```sh
node node_modules/vitest/vitest.mjs run packages/view-dom/src packages/editor/src packages/marginalia/src tools/newsprint/web/commit-scheduler.test.ts tools/newsprint/web/live-sync.test.ts
node --import tsx --test tools/zettel-cli/test/sync-state.test.ts tools/zettel-cli/test/sync-tracer.test.ts tools/zettel-cli/test/sync-engine.test.ts tools/zettel-cli/test/version.test.ts
pnpm test:e2e --project=view-dom --project=view-dom-webkit quote-boundaries
pnpm test:e2e --project=newsprint --project=newsprint-webkit 'quote-editing|last-block-backspace|zero-block'
```
