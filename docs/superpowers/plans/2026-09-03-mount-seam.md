# New shell slice 1 — editor mount extraction plan

**Status:** for `advisor/claude` review before extraction code. Branch `cc/mount-seam`,
worktree `.worktrees/mount-seam`. Do not merge without Julian's explicit word.

**Contract already landed first:** `c4635334` adds the types-only
`tools/newsprint/web/editor-mount-contract.ts`. Its public shape is fixed for this slice:

```ts
type EditorMount = (
  record: Doc,
  element: HTMLElement,
  callbacks: {
    onCommit: Parameters<Editor["onCommit"]>[0];
    onPassageArrival(handle: string, source: PassageArrivalSource): void;
    onRefusal(reason?: string): void;
  },
) => Editor;
```

There is no fourth callback. In particular, transport, repaint, thread opening, presence,
selection, menus, uploads, skip collection and lifecycle do not leak into this contract.

## Boundary rule

`EditorMount` is the host-facing callable, not permission to call `createEditor({ doc: record })`
bare. Newsprint must keep binding the current `AGENT`, ledger-seeded `alloc`, single skip sink,
shelf and live decoration provider around the existing `mountConversation` assembly. Omitting
that binding would mint under a fresh seat or restart a reused seat at counter 1.

The extraction therefore normalizes the existing legacy adapter to `EditorMount`; it does not
invent a second editor assembly. The legacy and new-shell boots each consume the same public
type, while their host adapter supplies record-session state that is deliberately outside it.
The returned `Editor` remains the one command/read handle used by chrome.

### Advisor pin — the adapter is importable

The bound adapter lives in `tools/newsprint/web/editor-mount.ts`, never inside `main.ts`. It
exports:

```ts
type EditorMountSession = Omit<
  Parameters<typeof mountConversation>[0],
  "doc" | "editorHost" | "shelf"
> & { readonly shelf: () => Shelf | null };

function createEditorMount(session: EditorMountSession): EditorMount;
```

`createEditorMount` returns the closure that calls the existing `mountConversation` with the
call-time `record` and `element`, the host-bound session state, and the exact three callbacks.
The shelf is a getter so a page-lifetime adapter follows record swaps rather than pinning the
first record's answer.

Importing `editor-mount.ts` may perform only the existing comment/figure island registrations;
it performs no DOM lookup, fetch, listener registration, mount or other legacy-page side effect.
It imports `mountConversation` from `boot.ts`, whose module-level island registrations therefore
run before either boot can first evaluate `client.doc`. Neither `main.ts` nor the new shell may
duplicate those registrations. `main.ts` constructs and consumes this exported adapter exactly
as the new-shell boot will; it is not the adapter's home.

## Complete wire ledger for `tools/newsprint/web/main.ts`

“Keep in contract” means one of the three arguments, the return value, or one of the three named
callbacks above. “Stays in chrome” means the existing legacy adapter or page/session code keeps
owning the wire; it is not copied into the shared contract.

### Mount call and editor-owned events

| Current wire | Direction | Disposition | Extraction rule |
|---|---|---|---|
| `client!.doc` passed as `mountConversation.doc` | chrome → mount | **KEEP IN CONTRACT: `record`** | Pass the already-materialized `Doc` unchanged. Never replay or clone it. |
| `$("editor")` passed as `editorHost` | chrome → mount | **KEEP IN CONTRACT: `element`** | The same existing node is mounted once; the seam creates no wrapper. |
| returned `Editor` assigned to module `editor` | mount → chrome | **KEEP IN CONTRACT: return** | Preserve the live handle and its current method surface; do not proxy it. |
| `editor.onCommit((txn, meta) => …)` | mount → chrome | **KEEP IN CONTRACT: `onCommit`** | Preserve exact transaction/meta identity and post-render timing. The legacy callback keeps `passageArrival.clearIfAffected(footprintOf(editor.doc, [txn]))` before `scheduler.onCommit(txn, meta)`. |
| editor-owned deliberate passage navigation | mount → chrome | **KEEP IN CONTRACT: `onPassageArrival`** | Forward the stable handle and existing `PassageArrivalSource` to the host's one `PassageArrivalController`; the mount does no scrolling, history mutation or removed-passage rendering. |
| understood editor gesture refusal | mount → chrome | **KEEP IN CONTRACT: `onRefusal`** | Forward `undefined` for the curated IME/editor-state sentence and the existing message for record-state refusal. Unexpected errors still throw. |

### Inputs currently passed to `mountConversation`

| Current wire | Disposition | Extraction rule |
|---|---|---|
| `AGENT` | **STAYS IN CHROME** | The host adapter binds the real seat before satisfying `EditorMount`; do not infer identity from the document. |
| `alloc` / per-record `recordAlloc` | **STAYS IN CHROME** | Keep the stable page facade and ledger-seeded per-record allocator. The seam receives no allocator callback. |
| `skips.sink` | **STAYS IN CHROME** | Keep one collector shared by `Client` replay and local editor hooks. It remains diagnostic-only, including its current `console.warn`; do not turn it into a new visible refusal during a parity extraction. |
| `shelf` | **STAYS IN CHROME** | Keep the existing `GET /` result and `null` refusal semantics. The host adapter supplies it to `mountConversation`; the public mount contract does not learn shelf navigation. |
| `extraDecorations: remoteSelectionDecorations(...)` | **STAYS IN CHROME** | Preserve the live getter over `remoteSelections` and `AGENT`; presence remains a page/session concern. |
| `registerOpenThread` → `openThreadInMount` | **STAYS IN CHROME** | Preserve the one thread-opening path and teardown on record close. Do not add a thread callback to `EditorMount`. |
| `registerCloseThread` → `closeThreadInMount` | **STAYS IN CHROME** | Same: legacy pane state owns it and clears it with the record. |
| `onOpen` → `showThread`, mention recompute, unread dwell | **STAYS IN CHROME** | This is margin/attention behavior. Keep its request-animation-frame ordering unchanged. |
| `onRepaint: paintSurface` | **STAYS IN CHROME** | Keep `mountConversation`'s one subscription and one repaint fan-out. Do not add a second `editor.subscribe` or a repaint callback to the public seam. |
| `onOptionTap` | **STAYS IN CHROME** | Existing question cards remain writable only on the legacy route. Keep `writer.rule` and the current `MintRefusedError`/`RulingRefusedError` split, surfacing understood failures through the seam's `onRefusal`. |
| `onQuestionOther` | **STAYS IN CHROME** | Keep the legacy form, `writer.answerOther`, selection restoration and refusal split. The new shell's born-under rule renders existing questions read-only. |

### Behavior already inside `mountConversation` / `boot.ts`

| Current wire | Disposition | Extraction rule |
|---|---|---|
| top-level comment and figure island registration | **STAYS IN IMPORTABLE ADAPTER MODULE** | `editor-mount.ts` imports the one registration-owning `boot.ts` module before either boot can read `client.doc`; neither boot duplicates registration. |
| `createEditor` with agent/doc/alloc/onSkip | **STAYS IN CHROME ADAPTER** | This remains the one underlying editor construction. `EditorMount` names its host boundary; it does not replace the tested assembly. |
| `showBlock: isBodyBlock` | **STAYS IN CHROME ADAPTER** | Preserve hidden comment-region blocks and identical model offsets. |
| `decorationsFor`, `recordLinkDecorations`, remote decorations | **STAYS IN CHROME ADAPTER** | Preserve concatenation order and the exact current provider. No derivation is copied. |
| `editor.decorate("code", tokenizeCode)` | **STAYS IN CHROME ADAPTER** | Preserve the existing tokenizer and timing before first mount. |
| `editor.mount(element)` and `aria-label="Record body"` | **KEEP IN CONTRACT: `element` behavior** | Mount the supplied node directly and preserve the attribute byte-for-byte. |
| active-thread decoration, chips and anchor click listener | **STAYS IN CHROME ADAPTER** | Preserve `paint()` cadence, one subscription and destroy-time listener removal. These are legacy margin chrome, not new callbacks. |

### Per-mount objects built immediately after mounting

| Current wire | Disposition | Extraction rule |
|---|---|---|
| `attachAnchorPreview` / `detachAnchorPreview` | **STAYS IN CHROME** | Same external host, preview lookup, open path and per-record teardown. |
| `installRecordLinks` / `detachRecordLinks` | **STAYS IN CHROME** | Same live shelf getter, navigator and create-offer presenter; no record navigation enters the mount seam. |
| `createLiveSync({ editor, client, scheduler })` | **STAYS IN CHROME** | Transport/render coordination remains record-session code. Keep one boundary per mount. |
| `peerBoundary = liveSync.boundary` | **STAYS IN CHROME** | Peer/write/presence arrival coalescing and composition deferral remain shared by the current chrome owners. |
| `createWriter({ client, editor, scheduler, boundary, … })` | **STAYS IN CHROME** | Preserve the one write door, allocator observation and post-write arrival-marker clearing. Writer verbs do not become mount callbacks. |

### Consumers of the returned `Editor` elsewhere in `main.ts`

| Current consumer | Disposition | Extraction rule |
|---|---|---|
| `previewFor`, `viewFor`, pane/comments/changes states and masthead summaries reading `editor.doc` | **STAYS IN CHROME** | Continue reading the returned live doc; never replace it with `client.doc` on a keypress/repaint path. |
| `resolvePassage`, `elementAtCollapsePoint` using block-handle methods | **STAYS IN CHROME** | Passage resolution remains host navigation logic; resolved intent alone crosses as `onPassageArrival`. |
| `revealThreadAnchor`, attention and Changes passage requests | **STAYS IN CHROME** | Keep the single controller and its current sources/range highlight. No second arrival implementation. |
| selection publication via `selectionOffsets` + `selectionFrame(editor.doc, …)` | **STAYS IN CHROME** | Presence transport stays outside the editor contract. |
| `refresh()` peer path: `client.integrate`, `editor.observeIds`, `peerBoundary.peerArrived` | **STAYS IN CHROME** | Store remains the only materializer; preserve causal sort, immediate id observation and deferred render. |
| record close: scheduler drain, per-mount detaches, `editor.destroy`, boundary/doors clear | **STAYS IN CHROME** | Keep inverse acquisition order and destroy exactly once. The seam gains no second lifecycle object. |
| attribution painter `doc: () => editor?.doc` | **STAYS IN CHROME** | Preserve nullability during failed boot/record swap and frame-coalesced paint. |
| `registerSurface({ editor: () => editor })` and `aria-keyshortcuts` | **STAYS IN CHROME** | Keyboard-region routing and accessibility chrome remain page lifetime. |
| image ingest anchor lookup and post-insert scroll | **STAYS IN CHROME** | Keep record-generation guard and writer door. Uploads are not editor mount behavior. |
| floating toolbar and `commentOnSelection` | **STAYS IN CHROME** | Keep selection reads, formatting commands and comment write/refusal path unchanged. |
| block, question and table tools | **STAYS IN CHROME** | Keep their existing installers, allocator and writer commands. No menus or question capability enter this slice. |
| compositionstart/end → scheduler/boundary | **STAYS IN CHROME** | Preserve same-element listener order after mount and mount's `isComposing()` as sole authority. |
| document blur → scheduler flush | **STAYS IN CHROME** | Remains a page-lifetime transport concern. |
| selectionchange → attribution + presence | **STAYS IN CHROME** | Remains one page listener; no mount callback. |
| document keydown → `surfaceAt`, heading and vocabulary commands | **STAYS IN CHROME** | Preserve focus routing across document and turn editors; do not capture the document editor. |
| passage hash coordinator, history, TOC and removed-passage presenter | **STAYS IN CHROME** | The host owns URL/history/scroll and loud absence DOM; only the arrival intent is in the callback set. |
| reliable poster, EventSource, record navigation, shelf/backlinks, pane/masthead, theme, boot and page-exit flush | **STAYS IN CHROME** | None is part of editor mounting; no movement or styling in this slice. |

## Extraction sequence after advisor approval

1. Add a characterization gate before moving behavior: mount a fixed document through the
   current `mountConversation` path and freeze raw `#editor.innerHTML` plus its attributes at
   initial mount, after one local edit and after one `setDoc` peer repaint.
2. Add safe-to-import `editor-mount.ts` with the exported `EditorMountSession` and
   `createEditorMount` factory above. Normalize the legacy call site to consume that host-bound
   adapter. Pass only `client.doc`, the existing `#editor`, and the three callbacks at mount time;
   keep every **STAYS IN CHROME** wire in its current owner. Do not alter `index.html`, CSS,
   routes or visible wording.
3. Move no derivation. Continue calling `mountConversation`, `createLiveSync`, `createWriter`,
   `createPassageArrivalController`, `reportRefusal` and all existing helpers. The extraction is
   wiring only.
4. Re-run the DOM characterization after each move. Any changed byte is an extraction defect;
   correct the move instead of updating the expected DOM.
5. Run the complete gate below and report results to the advisor. Stop there. No shell/chrome
   work and no merge request until the advisor has reviewed the plan and Julian has explicitly
   approved a later merge.

## Parity gate

The extraction is acceptable only when all four arms hold on the same commit:

1. **Existing suites green**
   - `./node_modules/.bin/tsc --noEmit -p tools/newsprint/tsconfig.json`
   - `./node_modules/.bin/vitest run tools/newsprint`
   - `./node_modules/.bin/playwright test --project=newsprint`
   - Before trusting them, `realpath tools/newsprint/node_modules/@zettel/editor` and the editor's
     `@zettel/view-dom` link must resolve inside this worktree.
2. **No editor DOM-shape change**
   - The characterization test compares raw, unnormalized `#editor.innerHTML` and root
     attributes against the pre-extraction fixture at mount/local-edit/peer-repaint checkpoints.
   - `git diff --exit-code main -- tools/newsprint/web/index.html tools/newsprint/web/newsprint.css`
     must be empty. No snapshot is re-blessed in this slice.
3. **Reading never writes**
   - Run the existing `changes-pane.e2e.ts` **GATE 9** full
     open/scroll/scope/select/mark-read cycle. Its before/after transaction filename set and
     SHA-256 digest must remain byte-identical.
   - Also keep `pane-geometry.e2e.ts` **GATE 6** green: pane resize/fold is another read-only
     cycle over the same invariant.
4. **Contract fence**
   - A type-only fixture uses `satisfies EditorMount` and supplies exactly the three callbacks.
     Excess callback keys must fail compilation; commit preserves exact txn/meta types; passage
     arrival preserves `PassageArrivalSource`; refusal preserves the optional reason.

No test deletion, skip, expected-DOM update, chrome source change or record re-blessing is an
acceptable way to make this gate green.
