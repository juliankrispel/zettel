# New shell slice 2 — implementation plan

**Status:** approved by `advisor/claude` with the amendments below. Branch
`cc/shell-skeleton`, worktree `.worktrees/shell-skeleton`. Do not merge without Julian's
explicit word.

**Sources:** `docs/superpowers/specs/2026-09-03-new-shell-kickoff.md`, the complete ruled
`2026-09-02-quiet-chrome-audit.md`, and `cc/mount-seam`'s
`tools/newsprint/web/editor-mount-contract.ts`.

**Dependency:** slice 1 currently defines this exact seam:

```ts
export interface EditorMountCallbacks {
  readonly onCommit: Parameters<Editor["onCommit"]>[0];
  readonly onPassageArrival: (handle: string, source: PassageArrivalSource) => void;
  readonly onRefusal: (reason?: string) => void;
}

export type EditorMount = (
  record: Doc,
  element: HTMLElement,
  callbacks: EditorMountCallbacks,
) => Editor;
```

That file is not on `main` yet. Do not vendor a copy: code for Tasks 2–6 starts only after the
one-file, types-only contract commit from `cc/mount-seam` merges to `main`. Once the type exists,
the shell consumes it by injection; production boot passes one typed stub which raises the
refusal surface and returns `never`, while tests pass a fake mount. When slice 1's extraction
implementation merges, one import replaces the stub. The shell does not grow a second contract
or editor assembly.

## Cut

The temporary route is `/<record>/.shell/`; legacy remains byte-for-byte at `/<record>/`.
`.shell` is dot-prefixed, so it is unconstructible as a record-name segment under the butler's
existing shelf rules. This avoids stealing a possible nested record such as `notes/new`.

The new static surface lives under `tools/newsprint/web/.shell/`. It reuses the current butler
protocol and existing record/session helpers; it does not import legacy `main.ts`, fork model
readings, or add a framework.

## The audit fence

Every visible shell root carries its ruled row in `data-audit-row`. The permitted initial set is
`1,2,3,6,10,12,13,14,15,21,28`; empty integration hosts for `4,7,8,9` occupy no pixels until
their existing derivation and a working destination are supplied. A gate rejects any other row.

| row | slice-2 treatment |
|---|---|
| 1 Documents | Plain anchor to `/`; works even when the bundle does not. |
| 2 Record name | First rendered H1 via the existing `contentsEntries` reading, with the routed name as fallback. Repaint from the editor's one shell subscription. |
| 3 Path | Native `details`; the absolute path from existing `fetchDocuments`, disclosed only from the name. A failed read says path unavailable rather than guessing. |
| 4 Presence | Hidden host only. The long-tail presence slice may render one action-green dot and a disclosure; no avatars or copied roster logic now. |
| 5 Invite agent | Absent: W3 retired it. |
| 6 Connection | One glyph beside the name; its native disclosure contains words. Boot/fetch/SSE failure updates this and the loud refusal. |
| 7 Changes | Hidden host only. Slice 3e supplies the unseen dot and overflow action from its existing ledger. |
| 8 Comments | Hidden host only. Slice 3c may show it when `readThreads` says threads exist and can open a real margin. |
| 9 Obligations | Hidden host only. Slice 3a supplies `unansweredFor`/shelf-state count plus a real WAITING-band destination; orange is reserved for this. |
| 10 Back | Native history button, hidden only when there is nowhere to go. |
| 11 New document | No masthead control: W2 assigns it to the shelf slice. |
| 12 Theme | Existing `installThemeControl`, inside a native settings disclosure. |
| 13 Region skip | Focus-only control plus F6/Shift+F6 over the masthead, document and visible notice regions. |
| 14 Seat | The exact `?as=` value; bare human seat marker is brown, namespaced agent marker is action green. Missing/blank seat refuses boot. |
| 15 Loud chrome | Independent, always-eligible hosts for refusal, birth receipt, record-link offer and named absences. No quiet/full rule may hide them. |
| 21 Editor | Static host has no `contenteditable`; only `EditorMount` may make it editable. |
| 28 Removed passage | Reuse `RemovedPassageView`/its sentence for a passage arrival whose target is gone. |

No shelf, minimap, margin, suggested-edit card, fresh-ink mark, question-writing control, agent
surface, notification pane, TOC or extra placeholder panel renders in this slice.

## Task 1 — add the route, and only the route

**Modify:** `tools/butler/src/serve.ts`

`serve.ts` gains exactly two cases inside its existing `staticRoot !== null` block, after record
resolution and before the existing legacy page case:

1. `hit.rest === "/.shell"` redirects to the slash form, preserving `url.search`.
2. `hit.rest === "/.shell/"` sends `.shell/index.html` from the existing `staticRoot`.

The generic static fallback already serves `/.shell/tokens.css`, `/.shell/shell.css` and
`/.shell/dist/bundle.js`; add no prefix router. The existing `hit.rest === "/"` legacy branch is
unchanged. Do not change `ServeOptions`, `staticDir`, `serve-verb.ts`, `paths.ts`, the front door,
the record router, or supervisor/lifecycle code.

**Gate:** extend `tools/butler/test/serves-the-page.test.ts` with:

- `/<record>/.shell` redirects to `/<record>/.shell/` with `?as=` intact;
- the shell page and every relative reference it declares return 200 with the right MIME type;
- nested record names work;
- `/<record>/` still equals the legacy `index.html`, and `/doc` still wins over static files.

## Task 2 — ship the second static entry

**Modify:** `tools/newsprint/web/build.mjs`, `tools/zettel-cli/build.mjs`, and focused packaging
tests. **Create:** `tools/newsprint/web/.shell/index.html`, `main.ts`, `boot.ts`, `tokens.css`,
`shell.css`.

- Add one browser build from `.shell/main.ts` to `.shell/dist/bundle.js`, using the same esbuild
  options and `node:crypto` stub as legacy.
- In the CLI package build, emit `newsprint-static/.shell/dist/bundle.js` and copy only the shell
  HTML/CSS beside it. Keep the legacy bundle and copied files unchanged.
- Amend the existing served-page/pack closure gates to discover references from both HTML files;
  do not maintain a second hand-written asset list.
- Because this is a new route/surface, take the next unused **minor** CLI version after dependency
  branches land and add the changelog entry in the same final code commit.

## Task 3 — `tokens.css` is the ruled design system

`tokens.css` owns all color, radius and face declarations. `shell.css` contains no raw color and
no radius literal.

- Copy shipped light/dark paper and ink values and the existing danger/warning values.
- Define `--action: #2E6152`, used by every interactive fill, border, underline and focus ring,
  and by agent-seat markers.
- Define human identity brown from the shipped brown (`#7A4A1F`) and obligation-only orange
  `#9E4A0F`. Neither appears for any other meaning. Do not use `agentColor` in the shell.
- Radius tokens are closed: paper `0`, sheet `3px`, controls/cards `5px`, pills `999px`. No other
  radius value is permitted.
- Declare the existing Literata, Inter and IBM Plex Mono files from `/.app/fonts/`; document,
  talk and address roles map to those three faces.
- Interactive text may remain ink for contrast, but its affordance/focus state must carry action
  green. The exact green does not get silently lightened into a second hue in dark mode.

**Gate:** a small CSS contract test asserts the literal token values, the closed radius set, the
font URLs, no raw hue in `shell.css`, and semantic selectors: human/agent/obligation/danger each
consume only their named token. This is the checked-against-Paper artifact; no generator or token
dependency is added for one static file.

## Task 4 — static shell and quiet masthead

`index.html` contains the audited masthead, loud hosts, boot sentence and editor host. Essential
doors use native HTML and inline `currentColor` SVG so Documents, Back and region skip remain
legible if the bundle fails. The saved-theme preflight runs before CSS, using the existing
`newsprint:theme` key.

`shell.css` lays out one quiet hairline masthead and the document measure. Native `details` owns
the row-3 and row-12 disclosures. Hidden/empty hosts truly occupy zero pixels. Focus styles,
accessible names, reduced-motion handling and the visible F6 path land here, not in a later polish
pass. The reused renderers bring structure and text, not legacy styling: the shell never loads
`newsprint.css`, and `shell.css` gives every loud host its pixels from `tokens.css` — the refusal
uses the named danger background/ink pair, the birth receipt uses the raised-sheet background,
the record-link offer and named absences use named paper/ink/action roles, and the receipt and
theme controls use action green for their affordance and focus states.

**Gate:** mount the static page in jsdom and assert the allowed `data-audit-row` set, row 5/11
absence, no `contenteditable` before mount, correct landmark/alert/status roles, and that every
button/link has an accessible name and action-green focus treatment. A CSS contract assertion
also pins each loud-host selector to those named tokens; importing a bare renderer without its
shell treatment must fail.

## Task 5 — boot through `EditorMount`

`main.ts` only selects the real-or-stub mount and calls importable `bootShell`; all behavior lives
in `boot.ts` so it can be exercised without importing a side-effectful page.

`bootShell`:

1. Parses `?as=` and strips the terminal `/.shell/` from the URL to obtain the record base; a bad
   route or seat raises row 15 and never mounts.
2. Fetches the existing shelf answer and `/<record>/doc` concurrently. Reuse `fetchDocuments` for
   path/error semantics and construct the existing `Client`; do not add a butler endpoint.
3. Calls the injected `EditorMount(client.doc, editorHost, callbacks)` exactly once. Its three
   callbacks wire to the existing commit scheduler/reliable poster, removed-passage arrival, and
   refusal banner respectively.
4. Reuses `createCommitScheduler`, `createReliablePoster` and `createLiveSync` for local batching,
   durable retry and composition-safe peer repaint. A single EventSource consumes existing txn
   frames; refresh uses the existing transaction ordering/Client integration rather than a new
   fold.
5. Flushes scheduler/poster and closes the stream on page exit. The boot sentence disappears only
   after the mount and write path are live.

The temporary `EditorMount` stub calls `onRefusal("the editor mount extraction has not landed")`
then throws; it never fabricates an `Editor`. Delete only that stub when slice 1's implementation
lands.

**Gate:** inject a fake `EditorMount` and fake network to prove the exact `Doc`/element/callback
shape, one mount, commit-to-poster wiring, composition-safe peer refresh, missing-seat refusal,
and no editable DOM after failed boot. Keep one end-to-end browser gate that types through the
real seam once slice 1 is merged.

## Task 6 — loud chrome and named absences

- Refusals reuse `renderStatusNotice`; no toast queue or second error channel.
- Birth receipt reads/dismisses the existing `newsprint:birth-receipt:<record>` localStorage
  entry. Dismissal is reader-local and writes no transaction.
- Passage arrival that cannot resolve reuses `RemovedPassageView` (`This passage was removed.`).
  Later suggested-edit cards feed their existing `since removed` reading into the same named-
  absence host; this slice does not derive proposal state again.
- The named-absence host ships now and stays audit-gated even when empty. Removed-passage feeds it
  in this slice. Sealed-to-others is unreachable and has no implementation or fixture here; the
  E2EE slice owns the sentence from its spec §4.6 and will feed the same host when that state exists.
- Loud hosts remain outside the editor-owned DOM and cannot be hidden by quiet chrome or theme.
- `shell.css`, not the reused renderers, makes them loud: refusal uses the danger background/ink
  pair, birth receipt uses the raised-sheet treatment, and their controls plus the theme control
  use action green.

**Gate:** fixtures cover refusal, persisted birth receipt and removed passage. For each, assert
visible text/role and that no editor or record write is minted by showing or dismissing it. The
named-absence host itself remains in the audit-fence gate. A browser style gate reads computed
styles to verify the refusal's danger background/ink token pair and alert role, the receipt's
raised-sheet treatment and status role, and action-token affordances on receipt/theme controls; it
resolves the named foreground and background token values and checks their contrast, so unstyled
body text cannot pass.

## Verification and handoff

Before trusting any result, verify `realpath tools/newsprint/node_modules/@zettel/editor` resolves
inside this worktree; mirror dependencies first if it points into the primary checkout.

Run focused butler route tests, shell vitest tests, Newsprint typecheck/full vitest, CLI packaging
and version gates, then the one real-seam browser gate. Report counted results on the advisor
thread. Commit the plan separately from later code; stage explicit paths only. Ask Julian in so
many words before any merge.
