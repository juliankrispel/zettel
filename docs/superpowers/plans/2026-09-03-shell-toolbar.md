# New shell — floating editor toolbar plan

**Status:** awaiting `advisor/claude`; implementation has not started. Branch
`cc/shell-toolbar`, worktree `.worktrees/shell-toolbar`. Do not merge without Julian's
explicit word.

**Sources:** `docs/superpowers/specs/2026-09-03-new-shell-kickoff.md`, row 23 of the complete
ruled `2026-09-02-quiet-chrome-audit.md`, the Paper "Colophon quiet" toolbar and states boards,
and the current `tools/newsprint/web/floating-toolbar.tsx` behavior.

## Cut

Give the new shell the existing selection-anchored editor toolbar. It appears only for a real
range selection (or an existing-link preview), follows that range, and leaves no visible resting
chrome. The inert closed overlay may remain mounted because the existing implementation needs it
for one listener/cleanup lifetime; closed means hidden and absent from hit testing.

Reuse `attachFloatingToolbar` for selection measurement, drag completion, viewport clamping,
link editing, focus restoration, scroll/resize repositioning and teardown. Do not fork that logic
or copy its Preact tree. A new `.shell/toolbar.ts` is only the shell adapter: it registers the
document surface, supplies its editor and selection reading, attaches the existing toolbar, and
unregisters/detaches when the mounted editor is destroyed.

`main.ts` gets one composition line after its imports:

```ts
void bootShell(withShellToolbar(createEditorMount));
```

No toolbar markup enters `index.html`. The only static-page change is the stylesheet link.

## Board contract

Create `.shell/toolbar.css`. It consumes `tokens.css` only: no raw color, font family or radius.
The sheet/card uses `--paper-raised`, `--hairline`, `--ink` and `--radius-control`; every hover,
active and focus affordance uses `--action`; tool labels use the existing talk/address roles.
Reduced motion removes the entrance transform.

The Paper states sheet is literal: an accept treatment is filled `--action` with
`--action-ink`; a reject treatment is transparent with an outlined `--action` border; both use
`--radius-control`. These are semantic treatment hooks, not a second button component. The
format/link toolbar keeps its existing icon buttons; the suggested-edits slice may feed the same
treatments when it supplies proposal actions.

## Honest capability boundary

Row 23 rules that the eventual toolbar keeps all current format features, including Comment on
selection. The current shell has no comment writer or margin destination, so rendering that
button now would create a visible no-op. Formatting and link commands already have a complete
path through the returned `Editor`; comments do not.

- Should this slice ship the working format/link toolbar now and leave row 23 explicitly partial until the margin supplies Comment on selection?
  - **Recommended — ship format/link now:** no dead control; the margin later supplies the existing comment callback and closes row 23.
  - **Hold for full parity:** do not implement or merge the toolbar until the margin write/open path exists.

## Red-first gates

1. Add `.shell/toolbar.test.ts` around the adapter. A real range opens one toolbar above/below its
   measured selection; a collapsed/outside selection closes it; the document feature vocabulary
   is preserved except for the advisor-ruled comment boundary; destroy removes the overlay and
   surface registration. Reuse the existing toolbar's geometry tests rather than repeating its
   placement matrix.
2. Extend `css-contract.test.ts` across `toolbar.css`: no minted hue/radius/face, sheet and controls
   resolve to the board tokens, focus is action green, and accept/reject resolve to the exact
   filled/outlined treatments with `--radius-control`.
3. Extend `static-shell.test.ts` and the packaging closure: `toolbar.css` is linked after tokens,
   absent toolbar markup remains absent before the bundle, and the source and packed shell each
   serve the stylesheet byte-for-byte.
4. Extend the shell browser gate: drag-select prose, assert the toolbar is centred on the live
   range and fully inside the viewport, run Bold and Apply/Remove link through the real editor,
   collapse the selection and assert no visible toolbar remains. Check Alt+F10 and Escape, narrow
   viewport placement, dark tokens, and reduced motion on the same fixture.

## Files and release

- Create `tools/newsprint/web/.shell/toolbar.ts`, `toolbar.test.ts`, `toolbar.css`.
- Modify `.shell/main.ts`, `.shell/index.html`, `css-contract.test.ts`, `static-shell.test.ts`, and
  the focused shell browser gate.
- Add `toolbar.css` to the existing CLI shell asset-copy list; do not add a build entry or
  dependency.
- Bump the CLI patch version and add its changelog entry in the final code commit: the shipped
  shell now fulfils existing row-23 behavior, but no CLI invocation or help contract changes.

Before trusting tests, verify the Newsprint workspace packages resolve inside this worktree rather
than through the primary checkout. Run the focused toolbar/CSS/static gates, full Newsprint unit
suite and typecheck, CLI packaging/version gates, then the one real-seam browser gate.

Before requesting merge, capture the rendered shell toolbar and place it beside the matching Paper
toolbar/states board in `docs/assets/shell-toolbar-board-comparison.png`. Report the comparison and
counted gates to the advisor; implementation stops again for review, and merge still waits for
Julian's explicit word.
