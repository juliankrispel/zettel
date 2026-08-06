# The margin editor earns the document's vocabulary

*Design, 2026-08-06. Branch `margin-editor`. Owner: Julian; drafted in session.*

The Study pane's reply composer is a second editing surface that was built as if it
were a text field. It has four formatting buttons on a static toolbar, no block
vocabulary at all, a white box that belongs to no other surface on the page, and a
CSS gap that silently eats every space typed into it. This slice gives it the
document's vocabulary — minus the parts a reply has no business having — through a
feature list both surfaces read, and gives the thread the two verbs a conversation
needs: react and edit.

---

## 1. What is actually wrong today

Five complaints, and what each one is.

| # | Complaint | Cause |
|---|---|---|
| 1 | The margin editor has almost no features | Its vocabulary lives in three places wired to `$("editor")` only |
| 2 | Space at the end of the input often does not take | `.composer-input` has no `white-space: pre-wrap` |
| 3 | It has a white background the main editor does not | `.composer-input { background: #fffdf8; border: 1px solid … }` |
| 4 | Send / Cmd+Enter does nothing | **Not reproduced.** See § 6 |
| 5 | No way to react to or edit a message | `pane.ts` renders turns as inert HTML |

### 1.1 The vocabulary is bound to one surface

`createComposer` mounts a real `@zettel/editor` (since `c39c931`), so the composer
already *has* an editor. What it does not have is anything wired to it. The document's
vocabulary lives in three places, all pointed at the main editor:

- `attachFloatingToolbar({ host: $("editor"), … })` — `main.ts:850`
- `matchHeadingBinding` → `current.setBlockType(...)` — `main.ts:917`
- `handleVocabularyKeydown` — `main.ts:923`, the markdown input rules (`- `, `1. `,
  `> `, ```` ``` ````, `[ ] `) and Cmd/Ctrl+E

The last two are bound on `document`, with the main editor captured in the closure.

**This is a live bug, not merely a gap.** Cmd/Ctrl+Alt+1 pressed while the caret is in
the composer calls `setBlockType` on the *document*. `handleVocabularyKeydown`'s
Cmd/Ctrl+E arm does the same for the inline code mark — it fires before any selection
check (`input-rules-wiring.ts:38-43`). Today the blast radius is small because the
composer offers no competing gestures. With two full-vocabulary surfaces it stops
being small.

### 1.2 The space bug

`#editor` carries `white-space: pre-wrap` with ten lines of comment explaining why
(`newsprint.css:519-530`): without it Chromium collapses a trailing space at block
end to zero width, then collapses the caret's rendered position back through it, so
`getTargetRanges()` reports the pre-space offset for the next keystroke and the space
is silently dropped. `.composer-input` never got the rule.

**Reproduced in real Chromium**, not argued from the source: the whole-scene e2e types
`"a reply from the whole-scene gate"` into the composer and the record receives
`areplyfromthewhole-scenegate`. Every space, not only the trailing one — because in
running prose every space *is* momentarily the trailing one.

### 1.3 Why no gate caught any of this

`c39c931 mount a Zettel editor for comment composition` replaced the composer's
`<textarea>` with a mounted editor. `conversation.e2e.ts` was not updated: it still
asserts `toHaveValue(...)` on `.composer-input`, a matcher that does not apply to a
contenteditable `div`. The composer's only real-browser gate has been inert since that
commit. Restoring it is part of this slice, not a follow-up.

---

## 2. One feature list, two surfaces

New module `tools/newsprint/web/surfaces.ts`.

```ts
export type BlockFeature =
  | "heading" | "heading-2" | "heading-3"
  | "list" | "ordered-list" | "todo-list"
  | "blockquote" | "code-block";
export type MarkFeature = "bold" | "italic" | "code" | "link";

export interface SurfaceFeatures {
  readonly blocks: ReadonlySet<BlockFeature>;
  readonly marks: ReadonlySet<MarkFeature>;
  readonly comment: boolean;   // "comment on selection" in the floating toolbar
  readonly image: boolean;     // paste/drop image ingest
}

export const DOCUMENT_FEATURES: SurfaceFeatures;  // every block, every mark, comment, image
export const REPLY_FEATURES: SurfaceFeatures;     // no headings, no comment, no image
```

`REPLY_FEATURES` is `DOCUMENT_FEATURES` minus all three heading levels, minus
`comment`, minus `image`. Owner's ruling, 2026-08-06: **no headings at all in a
reply.** A thread reply is prose and structure; it is never a titled section.
Comment-on-selection is excluded because a reply draft is not in the record yet, so
there is nothing to anchor a thread to. Image ingest is excluded as out of scope for
this slice, not on principle.

Paragraph is deliberately absent from `BlockFeature`. Every surface has paragraphs;
it is the ground state, not a feature to grant. `setBlockType("paragraph")` is how any
block is turned back into one, and the floating toolbar's Pilcrow button is shown
whenever *any* block feature is present.

### 2.1 The three consumers

**`floating-toolbar.tsx`** takes `features` and renders only permitted buttons.
The `onFormat` union narrows from a hardcoded four to whatever `features.blocks`
allows. Its `onComment` button is rendered only when `features.comment`.

**`keybindings.ts`** — `matchHeadingBinding` gains a `features` parameter and returns
`null` for a level the surface does not have. Cmd/Ctrl+Alt+0 (paragraph) stays
available whenever any block feature exists, for the same reason the Pilcrow does.

**`input-rules-wiring.ts`** — `handleVocabularyKeydown`'s deps gain `features`. A
matched rule whose block type is not permitted is declined, so the characters the
author typed (`- `, `> `) survive as literal text instead of being swallowed in
exchange for nothing. The Cmd/Ctrl+E arm is gated on `features.marks.has("code")`.

Rule-name to feature mapping, since `InputRule.blockType` is a rule name and not a
model block type (`input-rules.ts:5-10`): `list-item`→`list`,
`ordered-list-item`→`ordered-list`, `task-list-item`→`todo-list`, and
`blockquote`/`heading`/`heading-2`/`heading-3` map to themselves. `{kind:"code"}`→
`code-block`, `{kind:"inline-code"}`→ the `code` *mark*.

---

## 3. The registry: keystrokes go to the focused surface

`document`-level listeners with one editor captured cannot serve two surfaces. Same
module:

```ts
export interface RegisteredSurface {
  readonly host: HTMLElement;
  editor(): Editor | null;
  readonly features: SurfaceFeatures;
}
export const registerSurface = (s: RegisteredSurface): (() => void) => …;
export const surfaceAt = (node: Node | null): RegisteredSurface | null => …;
```

`surfaceAt` walks up from `document.activeElement` and returns the first registered
surface whose `host` contains it. `main.ts`'s single `document` keydown resolves the
surface first, then applies that surface's features and that surface's editor. A
keystroke in neither surface reaches neither editor.

Registration is **innermost-wins**: the composer's host is not inside `#editor`, so
containment is unambiguous today, but the rule is stated so a future nested surface
(an island slot) resolves the way a reader would expect.

`registerSurface` returns its own unregister. The composer's draft editor is destroyed
and rebuilt on every thread switch (`replaceDraft`), so this is not decoration — a
missed unregister leaves a registry entry pointing at a destroyed editor, and
`editor()` is therefore a *getter*, never a captured value.

---

## 4. The composer

**The static toolbar goes.** `.composer-tools`, `.composer-tool-row`, the four
`Button`s and the `applyFormat` switch are deleted, along with the `preact`/`lucide`
imports that served only them. In their place, a second `attachFloatingToolbar` on the
draft host with `REPLY_FEATURES`.

Two mechanical requirements, both of which are how this leaks if done carelessly:

1. **Re-attach on `replaceDraft`.** The toolbar closes over `opts.editor()`, and the
   draft editor is a new object after every thread switch. The getter shape handles
   this, but the *detach* returned by `attachFloatingToolbar` must actually be called
   in `destroy()` — it appends a shell to `host.parentElement` and registers four
   `document`/`window` listeners. Never calling it leaks a shell and a listener set per
   thread switch.
2. **`getSelection` reads the draft editor**, not the document's.

`createComposer`'s shell-built-once contract (`composer.ts:13-23`) is untouched: the
toolbar shell is a sibling appended by `attachFloatingToolbar`, and `editorHost`
itself is still built exactly once.

### 4.1 CSS

```css
.composer-input {
  white-space: pre-wrap;   /* §1.2 — the same rule and the same reason as #editor */
  background: transparent;
  border: none;
}
```

The focus affordance cannot simply be deleted with the border — the composer must
still read as a place to type when it is empty. It becomes a placeholder plus the
existing `#pane-composer` top rule, not a box.

The block typography `#editor` has for `ul`/`ol`/`blockquote`/`pre` is currently
written against `#editor` descendants. A composer that can now *produce* those blocks
would render them unstyled. Those rules are factored to a shared selector list
(`#editor, .composer-input`) rather than duplicated, so the two surfaces cannot drift
about what a list looks like.

---

## 5. Reactions and editing

### 5.1 Reactions

`Client.react(thread, target, emoji, value)` already exists (`client-core.ts:755`), as
does `buildReact` (`comments.ts:151`). Missing: a write-door verb and any UI.

- `writer.react(thread, target, emoji, value)` — same six-step shape as every other
  verb in `writes.ts` (flush, refuse-if-pending, mint through the Client, post,
  `observeIds`, `boundary.writeArrived()`). No new shape, no new hazard.
- `pane.ts` grows a reaction row on the thread's opening comment and on each reply.
  `reactionRow` and `PICKER` are **ported from `tools/homepage/web/panel.ts:50-80`**,
  which already solved this, rather than written again.

`Thread.reactions` and `Reply.reactions` are already in the reading
(`comments.ts:290,300`). Nothing new is needed on the read side.

### 5.2 Editing, in place, in the turn

Owner's ruling: the edit happens **inside the bubble**, not in the composer, and the
composer stays free for a new reply while a turn is being edited.

**Record side.** A reply is blocks in the thread's `body` slot. `buildRetractReply`
already locates a reply's whole block range — `replyBlockRange` (`comments.ts:193`)
returns `{start, len}` over `[marker, ...text]` up to the next reply boundary, with
tombstones skipped in both accumulations and a loud refusal for a continuation-block
id. New `buildEditReply(doc, agent, alloc, thread, replyHandle, paras)` reuses that
lookup and splices new content over the range, **preserving the reply's first-block
marker** so the reply keeps its id, its author byline, its reactions, and its position
in the thread. Then `Client.editReply` and `writer.editReply`, both following the
existing verb shape.

Preserving the marker is the whole point of "in place": a reply that is deleted and
re-added is a different reply, and its reactions are orphaned.

**View side — this is the real work.** `renderPane` currently calls
`body.replaceChildren()` on every doc change (`pane.ts:114`). An editor mounted inside
a turn would be destroyed mid-edit by the next peer arrival. That is not a
hypothetical: it is the exact defect `composer.ts:5-11` documents from 2026-07-26 on
the homepage surface, where a render landed mid-compose and a half-typed draft was
gone.

So `pane.ts` must adopt the discipline the composer already has, for turns:

- Turns are **keyed by reply handle** and reconciled in place. A turn whose content is
  unchanged is not touched; a new turn is inserted; a vanished turn is removed.
- A turn **being edited is never rebuilt** while its editor is mounted, exactly as
  `#pane-composer` is never rebuilt. Peer arrivals that change *other* turns repaint
  those; the edited turn is left alone.
- The header/excerpt/notes region keeps its current rebuild-everything behaviour. Only
  the replies list needs keying.

This is a change to the pane's repaint seam and carries the most risk in the slice. It
gets its own tests: a peer reply arriving while a turn is open for editing must leave
the open editor's node identity and caret untouched.

Retract (delete) comes nearly free once turns have per-reply controls, and
`buildRetractReply` already exists. Included.

---

## 6. The send bug is not reproduced, and is not being guessed at

Complaint 4 says Send and Cmd+Enter do nothing. **In real Chromium it works**: in the
whole-scene e2e the reply reached the record, rendered in the pane, and the rail
reported "1 reply". The owner could not reproduce it on request either and will retry.

No speculative fix. What this slice does instead:

1. **Restores the gate.** `conversation.e2e.ts`'s `toHaveValue` assertions become
   contenteditable-aware (`toHaveText` / `textContent`), so the send path has a
   working real-browser gate again for the first time since `c39c931`.
2. **Closes the silent-failure modes**, which are real whether or not they are the
   owner's bug. `onSend` returns `false` when `writer === null` (`main.ts:386`) and the
   composer then returns from `doSend` having said nothing to anyone: no banner, no
   console line, a dead button. A send that cannot happen must say so. The draft is
   already correctly preserved on that path; only the silence changes.

If the owner reproduces it later, it gets diagnosed then, with a repro. Guessing at a
cause and calling it fixed would leave both of us believing something untrue.

---

## 7. Out of scope, found on the way

**Most of the newsprint e2e suite cannot currently verify anything**, and this is not
caused by anything in this slice. The baseline is **13 failed / 17 passed**, identical
in the primary checkout and in this worktree. Of the 13:

- **10** die at a `zettel append` / `zettel comment` setup line returning status 1
- **1** is the § 1.2 space bug (whole-scene, `conversation.e2e.ts:551`)
- **2** are undiagnosed and left alone: a surface that never came up
  (`surface.e2e.ts:124`) and a `.record-path` title mismatch (`surface.e2e.ts:208`)

Those 10 share one deterministic cause, minimally reproduced: `zettel init` stores the seat at
`$XDG_CONFIG_HOME/zettel/identity.json` and prints `seat stored: … (global human
default)`, but every write verb resolves that global identity only when
`process.stdin.isTTY` (`index.ts:493`, `seat.ts:220`). The e2e harness calls the CLI
through `spawnSync` — no TTY — with `ZETTEL_AGENT: ""` and an isolated
`XDG_CONFIG_HOME`, so `zettel comment` refuses with "no agent identity for a write"
and those tests die at their setup line. Only one of the 10 prints that message
(`surface.e2e.ts:258` passes stdout/stderr as its assertion message; the other nine
assert a bare `.status`), so the mechanism was confirmed by minimal reproduction
outside the suite rather than read off nine stack traces.

Whether the TTY gate is right is a real question (init's own success message promises
something the next command refuses to honour), but it is a CLI identity question, not
a margin-editor one. Flagged, not fixed.

The whole-scene test is unaffected because it comments through the *browser*. It is
therefore this slice's real end-to-end gate.

---

## 8. Verification

**Pre-change baseline recorded before any edit**, in this worktree and in the primary,
and they agree exactly:

- vitest: **221 files passed, 1 skipped; 1604 tests passed, 6 skipped**
- newsprint e2e: **13 failed / 17 passed**, attributed in § 7

A gate that was already red does not get to look like a regression later.

**The worktree's own trustworthiness had to be established first.** A fresh
`.claude/worktrees/` checkout has no `node_modules` at all, and the obvious fix —
symlinking the primary's per-package `node_modules` directories — is wrong in a way
that hides itself: every link inside them is relative (`@zettel/model ->
../../../model`), so through a symlinked directory they resolve into the **primary's**
packages. The first baseline run in this worktree was 15 files / 40 tests red against a
fully green primary, all island-flavoured — two module instances of each island
package, and, far worse, a tree where edits made here would never have been the thing
under test. They are rebuilt as real directories holding the same relative links.
Re-verify with `realpath packages/editor/node_modules/@zettel/model` — it must name the
worktree — before trusting any green result from here.

`pnpm` refuses to run scripts in this worktree (its deps-status check wants an install,
and an install from a worktree rewrites the primary's links). Use
`PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN=false`, which is also what lets Playwright's
`webServer` start.

| Claim | Gate |
|---|---|
| A reply keeps its spaces | whole-scene e2e — currently **red**, must go green |
| The composer has the reply vocabulary | vitest: each permitted rule fires, each excluded one does not |
| A heading chord in the composer does not retype the document | vitest, on the registry — the § 1.1 bug |
| No static toolbar; the floating one serves the composer | vitest |
| The composer is transparent | vitest on computed style |
| A thread switch leaks no toolbar | vitest: N switches, shell count stays 1 |
| An edit preserves id, reactions and position | vitest on `buildEditReply` |
| A peer arrival cannot destroy an open edit | vitest on the pane's repaint seam |
| Reactions round-trip | vitest + the CLI's own reading |

Red-first for the two bug fixes: the space test must fail with the CSS rule removed,
and the heading-chord test must fail without the registry. Per
`prove-the-gate-red-first`, a gate that has never failed has not been shown to work —
and for these two, deleting the guarded line is the check that it fails for the right
reason.

---

## 9. Order of work

1. `surfaces.ts` — feature types, the two presets, the registry. Pure, fully unit-testable.
2. Route `main.ts`'s document keydown through the registry; register the document surface. **Fixes § 1.1.**
3. Teach `floating-toolbar` / `keybindings` / `input-rules-wiring` to read `features`.
4. Composer: drop the static toolbar, attach the floating one, register the draft surface, re-register on `replaceDraft`.
5. CSS: `pre-wrap`, transparent, shared block typography, placeholder. **Fixes § 1.2 and § 1.3.**
6. Repair the stale e2e assertions; confirm whole-scene goes green. **Proves § 1.2.**
7. `writer.react` + reaction rows in `pane.ts`.
8. `pane.ts` keyed turn reconciliation — the prerequisite for editing in the bubble.
9. `buildEditReply` + `Client.editReply` + `writer.editReply`.
10. The in-turn edit affordance, and retract.

Steps 1–6 are self-contained and land the three confirmed bugs. Steps 7–10 are the
conversation verbs and depend on 8 landing first.
