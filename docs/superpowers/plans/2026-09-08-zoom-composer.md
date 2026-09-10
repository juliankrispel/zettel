# Z2b — the composer — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development
> (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use
> checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a composer to the conversation page (`#c/<thread>`, Level 2) so a reader can reply
without leaving it. Today (Z2a, `docs/superpowers/plans/2026-09-08-zoom-conversation.md`) that page
is read-only — a passage, a rule, and turns. This slice adds the fourth and last kind of thing spec
§5 names for Level 2: a field to answer in, and the "waiting on you" label the spec ties to it.

**Architecture:** Two new pure/DOM modules under `.shell/zoom/conversation/` (`compose.ts`,
`composer.ts`), wired into the two files that already own the seams a composer needs:
`editor.dispatchRoot`/`session.alloc` (only reachable inside `zoom/mount.ts`'s per-editor-mount
closure — the same seam `select.ts`'s selection float already uses for `buildComment`) and the
open thread's handle (only known to `zoom/main.ts`'s level router). The composer's own host element
is a **permanent sibling** of the turns list, not a child of it — `conversation/mount.ts`'s
`renderConversation` fully replaces its host's children on every commit (its own header comment:
"OWNS NOTHING BUT PAINT"), and a draft sitting inside that host would be destroyed by a peer's
reply landing mid-keystroke. Splitting the host is the one structural change this slice makes to
`main.ts`'s DOM; `conversation/mount.ts` itself needs no internal change beyond one new method.

**Tech Stack:** TypeScript, plain DOM (no Preact — see Task 2's own reasoning), vitest + jsdom,
Playwright, esbuild.

**Spec:** `docs/superpowers/specs/2026-09-07-zoom-shell.md` §5, "The composer": *"Reply…"
(paper-soft, 7/11) flexed, and — only when the last turn names you — **● waiting on you** beside
it, with the reason ("nik named you 2h ago") as its second level. No Resolve.* Design source: Paper
board **1PH-0** ("Focused — the same passage, one level at a time"), right column, bottom row —
node `1S7-0` (the row) containing `1S8-0` (the field, wrapping text node `1S9-0`, "Reply…") and
`1SA-0` (the label, "● waiting on you"). Numbers below came from `get_jsx`/`get_node_info` against
those nodes directly (this plan's own research pass, 2026-09-08), not carried over by description.

## A note on timing

Two other sessions are landing Z2a on this same branch/worktree as this plan is written —
`view.ts`, `mount.ts`, `topbar.ts`, `main.ts` and `zoom.css` all have very recent mtimes, and the
conversation-plan's own ledger (`.superpowers/sdd/2026-09-08-zoom-conversation/progress.md`) shows
fix rounds still being folded in. Every file:line citation, interface shape, and test count below
is what this worktree read as of 2026-09-08 (baseline confirmed by direct run: `npx vitest run
tools/newsprint/web/.shell` → **240 tests, 239 pass, 1 fail** — the pinned `block-menu.test.ts:280`
— and `node --import tsx --test tools/zettel-cli/test/version.test.ts` → **15 pass**). Z2a must be
fully merged before Task 1 begins, and **Task 1's own first step is re-reading every file this plan
cites** (`conversation/view.ts`, `conversation/mount.ts`, `conversation/turns.ts`,
`conversation/times.ts`, `zoom/mount.ts`, `zoom/main.ts`, `zoom/fence.test.ts`) against whatever
Z2a actually merged, before trusting a single line number here.

---

## Global Constraints

- **Branch** off `main` once Z2a is merged, in its own worktree (never `main` itself — see
  `AGENTS.md`'s worktree rules).
- **Baseline red, pinned:** `block-menu.test.ts:280` is the only red on `main`, before and after
  this slice. **Measured on `main` at `e6d07e65`, after Z2a, the gap sweep and the .shell
  typecheck all merged: `npx vitest run tools/newsprint/web/.shell` reads `1 failed | 257 passed
  (258)`.** That is your baseline, plus every test this slice adds. A second red is yours.
- **`.shell/**` is typechecked now — this is new since this plan was drafted.** `node
  scripts/typecheck-all.mjs` runs `tools/newsprint/tsconfig.shell.json` through a ratchet
  (`scripts/check-shell-types.mjs`) and must stay green: it fails on ANY new error, including in a
  file with no baseline entry. Run it before every commit. Two traps it will catch and the older
  workflow would not: a required-but-`undefined` property spread away by a `Partial<T>` (this
  exact bug landed once already, in `view.test.ts`'s `turn()` helper), and any `.js`/extensionless
  import that resolves to nothing.
- **`session.alloc` is optional, and the float already shows the house answer.**
  `zoom/mount.ts:178` reads `session.alloc === undefined ? null : mountSelectionFloat({…})` — it
  declines to mount rather than passing an absent allocator onward. The composer sits in the same
  closure and must do the same: no composer without an allocator, never a composer holding
  `undefined`. (`AGENTS.md`'s absence-refuses law; `withShellMargin` throws for the same reason.)
- **Never run any `pnpm` verb in this worktree** — its dep check deletes `node_modules`. Use
  `npx vitest`, `npx tsc`, `npx playwright`, `node --import tsx`.
- **`cd` is nvm-wrapped and exits 1 here.** Absolute paths only, never `cd X && …`.
- **All CSS in `tools/newsprint/web/.shell/zoom.css`** — inside `css-contract.test.ts`'s
  `ruledCss`, which forbids a literal hue, `rgb()/hsl()`, literal `border-radius` and literal
  `font-family` anywhere in it. Use tokens or `color-mix(in srgb, var(--token) N%, transparent)`.
  **No new token** — `tokens.css`'s `:root` is asserted `toEqual` a fixed contract
  (`css-contract.test.ts:39-78`).
- **The fence stands, and this slice adds to it, it does not loosen it.** No import of
  `.shell/margin.ts`, `.shell/margin/view.tsx`, `.shell/minimap.ts`, `.shell/changes.ts`,
  `.shell/toolbar.ts`, `.shell/suggestions.ts`, `documents-pane.tsx`, `left-pane-shell.ts`, or
  `createTableOfContents` (`zoom/fence.test.ts`'s `FORBIDDEN` list). Task 3 adds one more
  self-imposed pin: the composer must never import `web/composer.ts`, `web/composer-view.tsx`,
  `web/composer-layout.ts`, `web/reply-editor.ts`, or `web/reply-doc.ts` — see Task 2's rationale
  for why, and Task 3 Step 2 for the gate.

  **CORRECTED 2026-09-08, twice, and both corrections keep the fence honest rather than louder.**
  This paragraph originally also named `web/floating-toolbar.tsx` and `web/mention-menu.ts`.
  Neither may go in `FORBIDDEN`, because both are legitimately reachable and the list is absolute:
  `select.ts` imports `placeToolbar` from the toolbar (its one pinned, allowed edge), and
  `topbar.ts:8` and `sidebar.ts:25` both import `initialOf` from the mention menu. Listing either
  would fail the fence on correct, pre-existing code. The toolbar keeps its own dedicated rule
  instead — which Task 4 widens from zoom-only files to the whole walked graph, while narrowing
  the pattern to a module specifier in its three written forms, because
  `web/keyboard-navigation.ts:90,137` query `.floating-toolbar.is-open` as a **CSS class**, and a
  DOM selector is not an import edge.
- **W9, the dismissible contract, and the existing Escape handshake.** `select.ts`'s selection
  float listens on `document` in the **capture** phase (because it is `position:fixed` on
  `document.body`, outside the editor's own ancestor chain) and calls `preventDefault()`;
  `main.ts`'s level router listens in **bubble** phase and bails on `event.defaultPrevented`. The
  composer is a **third participant**, and a plain bubble-phase `keydown` listener on the textarea
  is enough — but **not for the reason an earlier draft of this plan gave, and the difference is
  the whole risk of this slice.** Corrected 2026-09-08 against the source. Task 2 states it in
  full; the short version: the textarea's bubble listener beats `document`'s BUBBLE listener (the
  router) by tree position, but it does **not** beat `document`'s CAPTURE listener (the float),
  because capture runs root-to-target and therefore reaches `document` FIRST. The composer is safe
  only because the float's handler is a no-op while the float is closed (`select.ts:198-199`:
  it returns early unless `hide()` reports the float was actually open), and the float cannot be
  open at Level 2 because it opens only on a measurable selection inside the editor, which is
  hidden there. That is a behavioural invariant, not a DOM-ordering guarantee — so it must be
  GATED, not assumed.
- **W9 clause 3, the draft.** An unsent draft is authored prose. It survives dismissal (blur, or
  navigating away and back) in page memory — never the record — and returns with the caret at the
  end. The composer's resting appearance must never carry an indicator ("1 unsent draft", an
  `--obligation`-styled dot) tied to *draft presence* — only `unansweredFor`'s "waiting on you" (a
  record fact) may wear that hue. Task 2 gates this as a DOM assertion.
- **The baseline red `block-menu.test.ts:280` stays the only red**, through every task.
- **Every gate proven red first, with the mutation asserted by `grep -c` before the failure is
  trusted, and the real command output pasted** — not a description of what the output would say.
- **`registerCommentIsland()` before any `readThreads`/`buildRecordThread`/`buildReplyRich`+read
  round-trip in a test**, or every thread reads back with `replies: []` and the assertions pass
  while measuring nothing (the same trap the conversation plan names in its own constraints).

---

## What this slice does NOT build

- **The rich composer.** No bold/italic/link, no floating toolbar, no live `@`-autocomplete
  dropdown. Board 1PH-0 shows exactly a field and a label — nothing else — and Task 2 argues in
  detail why a plain `<textarea>` plus `parseMentions` is the right first slice, not
  `web/composer.ts`'s Preact chrome. A typed `@seat` still resolves to a real mention (via
  `parseMentions`'s own typed-token detection) at send time; there is simply no dropdown while
  typing it.
- **Auto-growing height.** The field ships fixed at one row (`rows="1"`), matching board 1PH-0's
  own 30px-tall row (7px padding + 16px line-height + 7px, confirmed by `get_node_info` on
  `1S7-0`). A longer draft scrolls inside the field rather than growing it. Multi-line auto-resize
  is a real future polish item, not required by anything the spec text or the board shows.
  a
- **Replying inside a branch (Level 3+).** Level 3 is unbuilt (Z2a's own deferral, spec §10 — a
  reply-to-a-turn needs a marginalia ruling on what a branch's anchor even is). This composer only
  ever answers the open thread at Level 2 — every call to `buildReplyRich` omits `replyTo`. Spec
  §5's "sending in a branch never mentions anyone by itself" is a Level-3 sentence and out of
  scope here for the same reason.
- **Granting a mentioned staff seat.** `web/margin.ts`'s own composer (`attachComposer`,
  `margin.ts:912` onward) proactively calls `zettel_grant` over MCP for any mentioned seat that
  needs one, before sending. This composer does not: a typed `@staff/seat` mints a real mention
  (the record is honest about who was named), but this slice does no grant-flow work at all. Named
  here because it is exactly the kind of gap that reads as an oversight if it is not.
- **A Send button.** The board shows none, and the field's own Enter-to-send (Task 2) is the whole
  submission mechanism — Shift+Enter is not wired to a newline either, since a single-row field
  has nowhere to put one; typing over multiple visual lines happens only via paste or a future
  auto-grow slice, not a keyboard newline.
- **`edited` under the passage, and rich content in a turn's body.** Both remain exactly as Z2a's
  own "does NOT build" section left them — this slice touches neither.

---

## File Structure

| File | Responsibility |
|---|---|
| `.shell/zoom/conversation/compose.ts` (new) | Pure: text → structured reply blocks (`blocksFromText`), and whether the open thread waits on this seat (`composerOwed`). No DOM. |
| `.shell/zoom/conversation/composer.ts` (new) | The DOM component: the field, the owed label, Enter-to-send, Escape-to-blur, per-thread draft memory. |
| `.shell/zoom/conversation/mount.ts` (modify) | `ConversationPage` gains `scrollToLast()`, read by the composer's `onSent` callback after a successful reply. |
| `.shell/zoom/mount.ts` (modify) | Build the composer inside the per-editor-mount closure (where `session.alloc`/`editor`/`callbacks.onRefusal` live, same seam as `mountSelectionFloat`); `ZoomPage` gains `setComposerThread(handle)`; `opened(name, client)` finally uses `client` instead of discarding it. |
| `.shell/zoom/main.ts` (modify) | Split `#zoom-conversation` into a permanent `#zoom-convo-body` (turns, as before) and a permanent `#zoom-composer` sibling; thread `composerHost`/`onReplySent` through `withZoomPage`; call `page.setComposerThread(...)` everywhere `page.setConversation(...)` is already called. |
| `.shell/zoom.css` (modify) | The composer's dress. |
| `.shell/zoom/fence.test.ts` (modify) | Pin the "plain field, not the rich composer" decision as a gate. |
| `tools/newsprint/e2e/shell-zoom-page.e2e.ts` (modify) | One new browser scene: type a reply, send it, see it appear; see the owed label when named; prove the Escape handshake with a focused, non-empty composer. |

**Reused, never edited:** `@zettel/marginalia`'s `buildReplyRich`, `parseMentions`, `seatsInDoc`,
`readThreads`; `@zettel/editor`'s `Editor`; `@zettel/model`'s `Allocator`/`Doc`;
`tools/zettel-cli/src/unanswered.ts`'s `unansweredFor` (already reached from zoom via
`zoom/page.ts:6` — this slice is a second, legitimate caller, not a new edge to gate);
`conversation/view.ts`'s `displayFormOf`; `conversation/times.ts`'s `shortTime`/`createTimeLookup`.

---

## Task 1: `compose.ts` — text to blocks, and whether this thread owes you

**Files:**
- Create: `tools/newsprint/web/.shell/zoom/conversation/compose.ts`
- Test: `tools/newsprint/web/.shell/zoom/conversation/compose.test.ts`

**Interfaces:**
```ts
export const blocksFromText = (
  raw: string, seats: readonly string[],
): readonly ReplyInputBlock[];

export interface ComposerOwed { readonly reason: string }

export const composerOwed = (
  doc: Doc, self: string, handle: string,
  timeOf: (replyHandle: string) => number | undefined, now?: number,
): ComposerOwed | null;
```

**`blocksFromText` is not a full reimplementation of `margin.ts`'s private `plainBlock`**
(`margin.ts:469`, banned by the fence). That function trims, then remaps `PickedMention` ranges
— offsets chosen through the rich `@`-menu dropdown — into structured `objects` *before* calling
`parseMentions`. That remap step exists solely to serve the autocomplete dropdown. This composer
has none (Task 2's own reasoning), so `parseMentions`'s own typed-token detection
(`packages/marginalia/src/mentions.ts:112`'s `editsFor`, matched by longest literal seat prefix)
is the *entire* mechanism a plain textarea needs:

```ts
export const blocksFromText = (raw: string, seats: readonly string[]): readonly ReplyInputBlock[] => {
  const text = raw.trim();
  return parseMentions([{ kind: "paragraph", text, spans: [] }], seats);
};
```

**`composerOwed` reads exactly one field of `OwedThread`** (`tools/zettel-cli/src/unanswered.ts:16-27`):
`.mentioned`, which `mentionsIn(last, seat)` (`unanswered.ts:47-49`) already computes against the
thread's **last live reply alone**. Spec §5 says the label shows "only when the last turn names
you" — that is `.mentioned`, verbatim, never `unansweredFor`'s broader `involved` gate (a reply in
the thread OR a mention anywhere in it, `unanswered.ts:59`), which decides *list membership* for
the topbar's owed count, not this label. `page.ts:12-15`'s own comment says `involved` is "about
to change" (cc/thread-exit's mention-only amendment) — `composerOwed` is already insulated from
that, because it never reads `involved` at all, only the per-row `.mentioned` flag. **Tests below
must not construct a fixture that relies on the participation clause** — every "should NOT be
owed" test uses a thread the seat never replied in, so a mention-only future `unansweredFor` still
agrees.

```ts
import type { Doc } from "@zettel/model";
import { parseMentions, type ReplyInputBlock } from "@zettel/marginalia";
import { unansweredFor } from "../../../../../zettel-cli/src/unanswered.ts";
import { displayFormOf } from "./view.ts";
import { shortTime } from "./times.ts";

export const blocksFromText = (raw: string, seats: readonly string[]): readonly ReplyInputBlock[] => {
  const text = raw.trim();
  return parseMentions([{ kind: "paragraph", text, spans: [] }], seats);
};

export interface ComposerOwed {
  readonly reason: string;
}

export const composerOwed = (
  doc: Doc,
  self: string,
  handle: string,
  timeOf: (replyHandle: string) => number | undefined,
  now: number = Date.now(),
): ComposerOwed | null => {
  const row = unansweredFor(doc, self).find((r) => r.thread === handle);
  if (row === undefined || !row.mentioned) return null;
  return { reason: `${displayFormOf(row.lastAuthor)} named you ${shortTime(timeOf(row.lastReply), now)}` };
};
```

- [ ] **Step 1: Write the failing test**

```ts
import { expect, test } from "vitest";
import { apply, createAllocator, doc, marker, pid, text } from "@zettel/model";
import { buildRecordThread, buildReplyRich, readThreads } from "@zettel/marginalia";
import { registerCommentIsland } from "@zettel/island-comment";
import { blocksFromText, composerOwed } from "./compose.ts";

registerCommentIsland();

test("blocksFromText trims and wraps the draft as one paragraph block", () => {
  expect(blocksFromText("  hello there  ", []))
    .toEqual([{ kind: "paragraph", text: "hello there", spans: [] }]);
});

test("blocksFromText turns a known seat's @token into a mention object", () => {
  const [block] = blocksFromText("ping @nik please", ["nik"]);
  expect(block!.text).toBe("ping  please");
  expect(block!.objects).toEqual([{ offset: 5, seat: "nik" }]);
});

test("blocksFromText leaves an unlisted @token as plain text", () => {
  const [block] = blocksFromText("email julian@example.com", ["nik"]);
  expect(block!.objects ?? []).toHaveLength(0);
});

test("composerOwed is null before anyone has spoken", () => {
  const nik = createAllocator("nik", 100);
  let current = doc(marker(pid("seed", 0), "paragraph"), text(pid("seed", 1), "old wording"));
  const opened = buildRecordThread(current, nik.agent, nik);
  current = apply(current, opened.txn);
  expect(composerOwed(current, "julian", opened.handle, () => undefined)).toBeNull();
});

// THE PARTICIPATION TRAP. `julian` never replies in this thread at all -- only nik does, twice --
// so a future mention-only `unansweredFor` (page.ts:12-15) agrees with this test unchanged. The
// point is the SECOND reply: the last turn names nobody, even though the first one did.
test("composerOwed is null when the LAST turn does not mention self, even if an earlier one did", () => {
  const nik = createAllocator("nik", 100);
  let current = doc(marker(pid("seed", 0), "paragraph"), text(pid("seed", 1), "old wording"));
  const opened = buildRecordThread(current, nik.agent, nik);
  current = apply(current, opened.txn);
  current = apply(current, buildReplyRich(current, nik.agent, nik, opened.handle,
    [{ text: "@julian a question for you", spans: [] }]));
  current = apply(current, buildReplyRich(current, nik.agent, nik, opened.handle,
    [{ text: "never mind, answered myself", spans: [] }]));
  expect(composerOwed(current, "julian", opened.handle, () => undefined)).toBeNull();
});

test("composerOwed carries the reason sentence when the last turn names self", () => {
  const nik = createAllocator("nik", 100);
  let current = doc(marker(pid("seed", 0), "paragraph"), text(pid("seed", 1), "old wording"));
  const opened = buildRecordThread(current, nik.agent, nik);
  current = apply(current, opened.txn);
  current = apply(current, buildReplyRich(current, nik.agent, nik, opened.handle,
    [{ text: "@julian what do you think?", spans: [] }]));
  const lastHandle = readThreads(current).find((t) => t.handle === opened.handle)!.replies.at(-1)!.handle;
  const now = 1_785_000_300_000;
  const owed = composerOwed(
    current, "julian", opened.handle,
    (h) => (h === lastHandle ? now - 2 * 60 * 60 * 1000 : undefined),
    now,
  );
  expect(owed).toEqual({ reason: "nik named you 2h ago" });
});

test("composerOwed is null for a thread that resolves to no row (unknown handle)", () => {
  const nik = createAllocator("nik", 100);
  let current = doc(marker(pid("seed", 0), "paragraph"), text(pid("seed", 1), "old wording"));
  const opened = buildRecordThread(current, nik.agent, nik);
  current = apply(current, opened.txn);
  current = apply(current, buildReplyRich(current, nik.agent, nik, opened.handle,
    [{ text: "@julian ping", spans: [] }]));
  expect(composerOwed(current, "julian", "999.bm9ib2R5", () => undefined)).toBeNull();
});
```

- [ ] **Step 2: Run it and watch it fail**

Run: `npx vitest run tools/newsprint/web/.shell/zoom/conversation/compose.test.ts`
Expected: FAIL — cannot resolve `./compose.ts`.

- [ ] **Step 3: Write the implementation** (the code block above, verbatim).

- [ ] **Step 4: Run it and watch it pass** — 7 tests.

- [ ] **Step 5: Prove two rules red**

```bash
F=tools/newsprint/web/.shell/zoom/conversation/compose.ts
cp $F /tmp/compose.bak
# (a) the participation trap: owed on ANY row, not just a mentioning last turn
perl -0pi -e 's/if \(row === undefined \|\| !row\.mentioned\) return null;/if (row === undefined) return null;/' $F
grep -c 'if (row === undefined) return null;' $F   # MUST print 1
npx vitest run tools/newsprint/web/.shell/zoom/conversation/compose.test.ts   # MUST fail
cp /tmp/compose.bak $F
# (b) skip the trim
perl -0pi -e 's/const text = raw\.trim\(\);/const text = raw;/' $F
grep -c 'const text = raw;' $F                     # MUST print 1
npx vitest run tools/newsprint/web/.shell/zoom/conversation/compose.test.ts   # MUST fail
cp /tmp/compose.bak $F
npx vitest run tools/newsprint/web/.shell/zoom/conversation/compose.test.ts   # green
```

- [ ] **Step 6: Commit**

```bash
git add tools/newsprint/web/.shell/zoom/conversation/compose.ts tools/newsprint/web/.shell/zoom/conversation/compose.test.ts
git commit -m "feat(zoom): text-to-blocks and owed derivation for the composer"
```

---

## Task 2: `composer.ts` — the field

**Files:**
- Create: `tools/newsprint/web/.shell/zoom/conversation/composer.ts`
- Test: `tools/newsprint/web/.shell/zoom/conversation/composer.test.ts`

**Interfaces:**
```ts
export interface Composer {
  setThread(
    handle: string | null, doc: Doc,
    timeOf: (replyHandle: string) => number | undefined,
  ): void;
  destroy(): void;
}

export interface ComposerOptions {
  readonly host: HTMLElement;
  readonly editor: () => Editor | null;
  readonly alloc: Allocator;
  readonly self: string;
  readonly onRefusal: (reason?: string) => void;
  readonly onSent?: () => void;
}

export const mountComposer = (opts: ComposerOptions) => Composer;
```

**Why a plain `<textarea>`, not `web/composer.ts`'s rich composer.** `web/composer.ts` (382
lines) pairs Preact chrome (`composer-view.tsx`) with `reply-editor.ts`'s opaque rich editor,
`composer-layout.ts`'s geometry, `mention-menu.ts`'s `@`-autocomplete dropdown, and
`floating-toolbar.tsx` for its own formatting bar. Board 1PH-0 shows none of that: one field, one
label, nothing else. Reusing it would drag in Preact chrome, a block vocabulary, and a grant-flow this composer
explicitly does not build (see "What this slice does NOT build").

**And the fence would NOT catch it — corrected 2026-09-08, verified against the test rather than
argued from it.** An earlier draft of this paragraph claimed reusing `web/composer.ts` would "fail
`fence.test.ts` outright". It would not, and the difference matters. That test's floating-toolbar
rule (`fence.test.ts:223-232`) has two halves: it pins `select.ts` to exactly one imported name
(`placeToolbar`), and it then greps every OTHER file for `/floating-toolbar/` — but that loop is
filtered to `f.includes("/.shell/zoom/")`, so it only ever reads zoom's own modules.
`web/composer.ts` lives outside that directory, and its `import { attachFloatingToolbar } from
"./floating-toolbar.tsx"` (`composer.ts:13`) sits in a file the loop never opens. The `FORBIDDEN`
list (`fence.test.ts:128`) is name-equality over the walked graph and lists neither
`composer.ts` nor `floating-toolbar.tsx`. So an indirect edge from a zoom module into the classic
toolbar would land **silently** — which is a stronger argument for the plain field than the false
one it replaces, and the reason Task 4 Step 2's new pin is load-bearing rather than decorative:
today nothing stops this. A textarea plus
`parseMentions` (Task 1) is the *whole* of what board 1PH-0 shows and the *whole* of what
`buildReplyRich` needs — nothing is being cut to save time, it is what the design asks for.

**Seats for `parseMentions`: `seatsInDoc`, not `seatsFromEnvelopes`, and only at send time.**
`seatsFromEnvelopes` (`mentions.ts:204`) is O(1) per txn and is the right choice on a **hot path**
— `web/main.ts:1289`'s classic surface calls it because it recomputes the mentionable set on
*every keystroke* for live autocomplete. This composer has no autocomplete (above) and calls
`seatsInDoc` exactly once, only when the reader presses Enter — a cold, rare call is exactly what
`seatsInDoc`'s own doc comment (`mentions.ts:213-217`) says it is for.

**The Escape handshake, precisely — and this paragraph was WRONG in an earlier draft, so read it
rather than skimming it.** There are three parties to Escape on this page, and they do not sit in
one ordering.

Against `main.ts`'s **router**, the composer wins by tree position and nothing else is needed:
the router listens on `document` in the BUBBLE phase, bubbling runs target-to-root, so a
bubble-phase `keydown` listener attached directly to the textarea fires first and can call
`preventDefault()` before the event reaches `document` — regardless of when either listener was
registered. That much the earlier draft had right.

Against `select.ts`'s **float**, the composer does **not** win, and the earlier draft's claim that
the composer "fires before the event ever reaches `document`" is false as stated. The float
listens on `document` in the **CAPTURE** phase (`select.ts:212`,
`page.addEventListener("keydown", onKeyDown, true)`), and capture runs root-to-target — so
`document` sees the key BEFORE the textarea does, whatever the textarea has attached. If the float
consumed Escape there, it would consume it out from under a focused composer, and no listener the
composer adds could prevent that.

It does not, today, and here is the actual reason — a behavioural invariant, not a structural one:
`onKeyDown` returns early unless the float was genuinely open (`select.ts:198-199` —
`if (event.key !== "Escape" || event.defaultPrevented) return; if (hide()) event.preventDefault();`,
and `hide()` reports `true` only when it actually closed an open float). The float cannot be open
at Level 2, because it opens only on a measurable selection **inside the editor**, and the editor
is hidden at every level above 0.

**Because that is an invariant rather than a guarantee, Task 5's browser gate must prove it, not
assume it** — a scene that opens a conversation, focuses the composer with a non-empty draft, and
presses Escape, asserting the field blurs and the level does NOT climb. If a future slice ever
lets the float open above Level 0, that gate is what turns a silent stolen keystroke into a red
test. Do not replace it with a unit test: jsdom will happily agree with whichever ordering the
test itself sets up, which is precisely how this got stated backwards in the first place.

First Escape blurs the textarea (a free, lossless dismissal — the draft stays in the `drafts` map
regardless of focus); a second Escape, with the composer no longer focused, reaches `main.ts`'s
router unimpeded and climbs a level exactly as it does today.

**The rest state must never signal a draft exists.** `owed`'s visibility is driven **only** by
`composerOwed`'s return value — never by whether `input.value` is non-empty. The draft's own
presence is only ever visible as the field's literal contents, never as a badge, dot, or
`--obligation`-styled treatment layered on top of it.

```ts
import type { Editor } from "@zettel/editor";
import type { Allocator, Doc } from "@zettel/model";
import { buildReplyRich, seatsInDoc } from "@zettel/marginalia";
import { blocksFromText, composerOwed } from "./compose.ts";

export interface Composer {
  setThread(handle: string | null, doc: Doc, timeOf: (replyHandle: string) => number | undefined): void;
  destroy(): void;
}

export interface ComposerOptions {
  readonly host: HTMLElement;
  readonly editor: () => Editor | null;
  readonly alloc: Allocator;
  readonly self: string;
  readonly onRefusal: (reason?: string) => void;
  readonly onSent?: () => void;
}

export const mountComposer = (opts: ComposerOptions): Composer => {
  const { host } = opts;
  const doc = host.ownerDocument;

  const row = doc.createElement("div");
  row.className = "zoom-composer";
  const input = doc.createElement("textarea");
  input.className = "zoom-composer-input";
  input.rows = 1;
  input.placeholder = "Reply…";
  input.setAttribute("aria-label", "Reply to this conversation");
  const owed = doc.createElement("span");
  owed.className = "zoom-composer-owed";
  owed.hidden = true;
  row.append(input, owed);
  host.append(row);
  host.hidden = true;

  let handle: string | null = null;
  const drafts = new Map<string, string>();

  const send = (): void => {
    const ed = opts.editor();
    if (ed === null || handle === null) return;
    const draft = input.value;
    if (draft.trim() === "") return;
    try {
      const blocks = blocksFromText(draft, seatsInDoc(ed.doc));
      const txn = buildReplyRich(ed.doc, ed.agent, opts.alloc, handle, blocks);
      ed.dispatchRoot(txn.ops);
      opts.onRefusal();
      drafts.delete(handle);
      input.value = "";
      opts.onSent?.();
    } catch (error) {
      opts.onRefusal(error instanceof Error ? error.message : String(error));
    }
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "Enter" && !event.shiftKey && !event.metaKey && !event.ctrlKey
      && !event.altKey && !event.isComposing) {
      event.preventDefault();
      send();
      return;
    }
    if (event.key === "Escape" && !event.defaultPrevented && !event.isComposing) {
      event.preventDefault();
      input.blur();
    }
  };
  input.addEventListener("keydown", onKeyDown);

  return {
    setThread: (nextHandle, currentDoc, timeOf) => {
      if (nextHandle !== handle) {
        // A THREAD CHANGE, NOT A PEER'S COMMIT. Every commit repaints (main.ts's onCommit chain),
        // which calls setThread with the SAME handle -- only here, on an actual switch, may the
        // textarea's live value change. Touching it on every call would clobber the caret mid-
        // keystroke whenever a peer's reply lands while this seat is composing.
        if (handle !== null) drafts.set(handle, input.value);
        handle = nextHandle;
        host.hidden = handle === null;
        if (handle !== null) {
          input.value = drafts.get(handle) ?? "";
          input.setSelectionRange(input.value.length, input.value.length);
        }
      }
      if (handle === null) return;
      // Recomputed on every call, thread change or not: a peer's reply landing right now may be
      // the one that first names this seat, and the label must catch up without a refocus.
      const state = composerOwed(currentDoc, opts.self, handle, timeOf);
      owed.hidden = state === null;
      if (state !== null) {
        owed.textContent = "● waiting on you";
        owed.title = state.reason;
        owed.setAttribute("aria-label", state.reason);
      }
    },
    destroy: () => {
      input.removeEventListener("keydown", onKeyDown);
      host.replaceChildren();
    },
  };
};
```

- [ ] **Step 1: Write the failing test**

```ts
// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import type { Editor } from "@zettel/editor";
import { apply, createAllocator, doc, marker, pid, text } from "@zettel/model";
import { buildRecordThread } from "@zettel/marginalia";
import { registerCommentIsland } from "@zettel/island-comment";
import { mountComposer } from "./composer.ts";

registerCommentIsland();

const seeded = () => {
  const seat = createAllocator("julian", 1);
  let current = doc(marker(pid("seed", 0), "paragraph"), text(pid("seed", 1), "old wording"));
  const opened = buildRecordThread(current, seat.agent, seat);
  current = apply(current, opened.txn);
  return { alloc: seat, thread: opened.handle, current };
};

const fakeEditor = (getDoc: () => ReturnType<typeof seeded>["current"], dispatch: (ops: unknown) => void) =>
  ({ get doc() { return getDoc(); }, agent: "julian", dispatchRoot: dispatch }) as unknown as Editor;

let host: HTMLElement;
afterEach(() => { host?.remove(); });

const setup = () => {
  host = document.body.appendChild(document.createElement("div"));
  const { alloc, thread, current } = seeded();
  let doc = current;
  const dispatch = vi.fn((ops: unknown) => { /* real ops applied per test, see below */ });
  const onRefusal = vi.fn();
  const onSent = vi.fn();
  const composer = mountComposer({
    host, editor: () => fakeEditor(() => doc, dispatch), alloc, self: "julian", onRefusal, onSent,
  });
  return { composer, thread, dispatch, onRefusal, onSent, getDoc: () => doc, setDoc: (d: typeof doc) => { doc = d; } };
};

test("hidden with no thread, shown once one is set", () => {
  const { composer, thread } = setup();
  expect(host.hidden).toBe(true);
  composer.setThread(thread, seeded().current, () => undefined);
  expect(host.hidden).toBe(false);
});

test("Enter sends: dispatchRoot is called, the field clears, onSent fires", () => {
  const { composer, thread, dispatch, onSent } = setup();
  composer.setThread(thread, seeded().current, () => undefined);
  const input = host.querySelector<HTMLTextAreaElement>(".zoom-composer-input")!;
  input.value = "a real reply";
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  expect(dispatch).toHaveBeenCalledTimes(1);
  expect(input.value).toBe("");
  expect(onSent).toHaveBeenCalledTimes(1);
});

test("Shift+Enter does not send", () => {
  const { composer, thread, dispatch } = setup();
  composer.setThread(thread, seeded().current, () => undefined);
  const input = host.querySelector<HTMLTextAreaElement>(".zoom-composer-input")!;
  input.value = "still drafting";
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, bubbles: true, cancelable: true }));
  expect(dispatch).not.toHaveBeenCalled();
  expect(input.value).toBe("still drafting");
});

test("an empty or whitespace-only draft does not send", () => {
  const { composer, thread, dispatch } = setup();
  composer.setThread(thread, seeded().current, () => undefined);
  const input = host.querySelector<HTMLTextAreaElement>(".zoom-composer-input")!;
  input.value = "   ";
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  expect(dispatch).not.toHaveBeenCalled();
});

// THE CORE DRAFT-SAFETY GATE. A repaint calling setThread with the SAME handle (a peer's commit,
// not a navigation) must not touch what the reader is mid-typing.
// CORRECTED 2026-09-08, after this test as first drafted was PROVEN DECORATIVE. The value-only
// version below (without the caret lines) stayed GREEN against the very bug it names: mutate
// `if (nextHandle !== handle)` to `if (true)` and the broken path saves `input.value` into the
// drafts map and immediately restores it, so a value assertion round-trips unchanged and 9/9
// pass. What the guard actually protects is the CARET -- `setSelectionRange(len, len)` firing on
// every peer commit and throwing the reader to the end of their own sentence mid-word. Measured:
// with the caret assertion, the same mutation fails `expected 32 to be 6`.
test("a same-thread setThread call (a peer's commit) does not clobber an in-progress draft", () => {
  const { composer, thread } = setup();
  composer.setThread(thread, seeded().current, () => undefined);
  const input = host.querySelector<HTMLTextAreaElement>(".zoom-composer-input")!;
  input.value = "typing when a peer's reply lands";
  input.setSelectionRange(6, 6); // mid-word, where a reader's caret actually sits
  composer.setThread(thread, seeded().current, () => undefined); // same handle, simulated repaint
  expect(input.value).toBe("typing when a peer's reply lands");
  expect(input.selectionStart).toBe(6);
});

test("switching threads saves the outgoing draft and restores the incoming one, caret at the end", () => {
  const { composer, thread: threadA } = setup();
  // `seeded(500)`, NOT `seeded()`. CORRECTED 2026-09-08: `seeded()` hardcodes
  // `createAllocator("julian", 1)` over a fixed seed doc, so `buildRecordThread` mints the SAME
  // handle every call -- measured `A: 1.anVsaWFu  B: 1.anVsaWFu  C: 500.anVsaWFu`. With
  // `seeded()` here, threadB === threadA, `nextHandle !== handle` is false, and this test's whole
  // subject -- the thread-switch path -- never executes. The helper takes the allocator counter:
  // `const seeded = (counter = 1) => …createAllocator("julian", counter)…`, so every other call
  // site is unchanged.
  const { thread: threadB } = seeded(500);
  composer.setThread(threadA, seeded().current, () => undefined);
  const input = host.querySelector<HTMLTextAreaElement>(".zoom-composer-input")!;
  input.value = "draft for A";
  composer.setThread(threadB, seeded().current, () => undefined);
  expect(input.value).toBe("");
  composer.setThread(threadA, seeded().current, () => undefined);
  expect(input.value).toBe("draft for A");
  expect(input.selectionStart).toBe("draft for A".length);
});

test("Escape blurs the field, does not clear the draft, and marks the event handled", () => {
  const { composer, thread } = setup();
  composer.setThread(thread, seeded().current, () => undefined);
  const input = host.querySelector<HTMLTextAreaElement>(".zoom-composer-input")!;
  input.value = "an unsent draft";
  input.focus();
  const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  input.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
  expect(document.activeElement).not.toBe(input);
  expect(input.value).toBe("an unsent draft");
});

test("the owed label is invisible with no draft in the field, and vice versa -- draft presence never drives it", () => {
  const { composer, thread } = setup();
  composer.setThread(thread, seeded().current, () => undefined); // no mention: label hidden
  const owed = host.querySelector<HTMLElement>(".zoom-composer-owed")!;
  expect(owed.hidden).toBe(true);
  const input = host.querySelector<HTMLTextAreaElement>(".zoom-composer-input")!;
  input.value = "typing something long";
  composer.setThread(thread, seeded().current, () => undefined); // still no mention, non-empty draft
  expect(owed.hidden).toBe(true);
});

test("destroy empties the host and stops listening", () => {
  const { composer, thread, dispatch } = setup();
  composer.setThread(thread, seeded().current, () => undefined);
  composer.destroy();
  expect(host.children).toHaveLength(0);
});
```

- [ ] **Step 2: Run it and watch it fail** — cannot resolve `./composer.ts`.

- [ ] **Step 3: Write the implementation** (the code block above, verbatim).

- [ ] **Step 4: Run it and watch it pass** — 9 tests.

- [ ] **Step 5: Prove three gates red**

```bash
F=tools/newsprint/web/.shell/zoom/conversation/composer.ts
cp $F /tmp/composer.bak
# (a) draft clobbered on every setThread call, not just a thread change
perl -0pi -e 's/if \(nextHandle !== handle\) \{/if (true) {/' $F
grep -c 'if (true) {' $F                                     # MUST print 1
npx vitest run tools/newsprint/web/.shell/zoom/conversation/composer.test.ts   # MUST fail
cp /tmp/composer.bak $F
# (b) Escape no longer consumed
perl -0pi -e 's/event\.preventDefault\(\);\n      input\.blur\(\);/input.blur();/' $F
grep -c 'input.blur();' $F                                    # MUST print 1 (the preventDefault line is gone)
npx vitest run tools/newsprint/web/.shell/zoom/conversation/composer.test.ts   # MUST fail
cp /tmp/composer.bak $F
# (c) owed shown whenever the field is non-empty, ignoring composerOwed entirely
perl -0pi -e 's/owed\.hidden = state === null;/owed.hidden = currentDoc === undefined;/' $F
grep -c 'owed.hidden = currentDoc === undefined;' $F          # MUST print 1
npx vitest run tools/newsprint/web/.shell/zoom/conversation/composer.test.ts   # MUST fail
cp /tmp/composer.bak $F
npx vitest run tools/newsprint/web/.shell/zoom/conversation/composer.test.ts   # green
```

- [ ] **Step 6: Commit**

```bash
git add tools/newsprint/web/.shell/zoom/conversation/composer.ts tools/newsprint/web/.shell/zoom/conversation/composer.test.ts
git commit -m "feat(zoom): the composer field -- send, draft memory, the Escape handshake"
```

---

## Task 3: Wire it onto the page

**Files:**
- Modify: `tools/newsprint/web/.shell/zoom/conversation/mount.ts`
- Modify: `tools/newsprint/web/.shell/zoom/mount.ts`
- Modify: `tools/newsprint/web/.shell/zoom/main.ts`
- Test: extend `tools/newsprint/web/.shell/zoom/conversation/mount.test.ts`, `tools/newsprint/web/.shell/zoom/mount.test.ts`

**Three wiring facts the implementer will otherwise have to rediscover:**

1. **`session.alloc` and `editor` are only reachable inside `zoom/mount.ts`'s `mount:
   CreateEditorMount` closure** — the exact seam `mountSelectionFloat` already uses
   (`zoom/mount.ts:178-184`, guarded `session.alloc === undefined ? null : …`). The composer must
   be built there too, not in `conversation/mount.ts` (which is constructed once in `main.ts`,
   independent of any editor session) and not in `main.ts` itself (which has neither `alloc` nor
   `editor`).
2. **The open thread's handle is only known to `main.ts`'s level router**
   (`level.handle` inside `paint()`'s `level.kind === "conversation"` branch). `ZoomPage` needs a
   new door for `main.ts` to hand that handle down to the composer built one file away, exactly
   parallel to the door FIX 4b already added for the crumb's label
   (`ZoomPage.setConversation`, `zoom/mount.ts:73`).
3. **`ZoomPage.opened(name, client)` already receives the `Client`** but discards it
   (`zoom/mount.ts:221`: `opened: (record, _client) => …`) — this is I8 from the conversation
   plan's own ledger, "dead residue of the plan's original architecture." This task is what
   finally uses it: the composer's owed label needs `client.files()` to resolve a reply's claimed
   time (`createTimeLookup`, `conversation/times.ts:7`), exactly as `conversation/mount.ts`
   already does for the turns themselves (`conversation/mount.ts:67`, `times.refresh(opts.files())`).
   This slice keeps its *own* `createTimeLookup()` instance rather than threading
   `conversation/mount.ts`'s private one across files — a small, deliberate duplication (each
   instance re-derives the attribution index once per real new commit, memoized by txn-file count,
   `attribution.ts:82-89`) traded for keeping the two modules' ownership boundaries clean.

**Does the page already refresh enough on its own? Mostly — two things still need doing.**
`made.subscribe(repaint)` (`zoom/mount.ts:193`) already fires on every commit the editor sees, and
`repaint()`'s last line (`opts.onCommit?.()`, wired in `main.ts` to `() => conversation.refresh()`)
already re-reads `readThreads(doc)` and repaints every turn — including a reply this seat itself
just sent via `editor.dispatchRoot`, since that dispatch **is** a commit `made.subscribe` sees. So
**rendering the new reply needs nothing new.** Two things the page does *not* do on its own,
which this task adds:
- **Clearing the draft.** `renderConversation`'s repaint touches only the turns list — it has no
  idea a composer exists, let alone that it just sent something. `composer.ts`'s own `send()`
  clears it (Task 2).
- **Scrolling to it.** A conversation with enough turns to scroll means a reply the reader just
  sent lands below the fold, unseen, unless something scrolls. This task adds
  `ConversationPage.scrollToLast()` and wires the composer's `onSent` callback to it.

```ts
// conversation/mount.ts -- add to the returned object (ConversationPage), one new method:
interface ConversationPage {
  // ...show/hide/refresh/destroy/label unchanged...
  /** After a reply lands, bring the newest turn into view. A no-op with nothing rendered yet. */
  scrollToLast(): void;
}
```

```ts
// Inside mountConversationPage's returned object:
scrollToLast: () => {
  const turns = opts.host.querySelectorAll<HTMLElement>(".zoom-turn");
  turns[turns.length - 1]?.scrollIntoView({ block: "nearest" });
},
```

```ts
// zoom/mount.ts -- ZoomPageOptions gains two fields, ZoomPage gains one method:
export interface ZoomPageOptions {
  // ...topbarHost, footHost, seat, go, title, onCommit unchanged...
  readonly composerHost: HTMLElement;
  /** The composer sent a reply; main.ts wires this to `() => conversation.scrollToLast()`. */
  readonly onReplySent?: () => void;
}

export interface ZoomPage {
  // ...mount, setPresence, opened, closed, setConversation, destroy unchanged...
  /** Which thread the composer answers. `null` hides it -- every level but conversation, or
   * before a client exists. Mirrors `setConversation`'s own null convention exactly. */
  setComposerThread(handle: string | null): void;
}
```

```ts
// zoom/mount.ts -- inside withZoomPage, alongside the existing `editor`/`host`/`conversationLabel`
// outer state:
import { mountComposer, type Composer } from "./conversation/composer.ts";
import { createTimeLookup } from "./conversation/times.ts";

let composer: Composer | null = null;
let composerHandle: string | null = null;
let currentClient: Client | null = null;
const composerTimes = createTimeLookup();

// Inside repaint(), after the existing paintOwedAnchors(...) call and before opts.onCommit?.():
if (currentClient !== null) composerTimes.refresh(currentClient.files());
composer?.setThread(composerHandle, doc, composerTimes.of);

// Inside `mount`'s returned function, right after `marks` is built:
const composerInstance = session.alloc === undefined ? null : mountComposer({
  host: opts.composerHost,
  editor: () => editor,
  alloc: session.alloc,
  self: opts.seat,
  onRefusal: callbacks.onRefusal,
  onSent: () => opts.onReplySent?.(),
});
composer = composerInstance;

// Inside made.destroy's override, alongside float?.destroy():
composerInstance?.destroy();
// ...and inside the `finally` block, alongside `editor = null; host = null;`:
composer = null;

// opened/setComposerThread, replacing the old `opened`:
opened: (record, client) => { name = record; currentClient = client; sidebar.setRecord(record); repaint(); },
setComposerThread: (handle) => { composerHandle = handle; repaint(); },
```

```ts
// zoom/main.ts -- split the conversation host, thread the two new options, drive setComposerThread
// everywhere setConversation is already driven:

const conversationHost = pageHost.appendChild(document.createElement("div"));
conversationHost.id = "zoom-conversation";
conversationHost.hidden = true;
const convoBodyHost = conversationHost.appendChild(document.createElement("div"));
convoBodyHost.id = "zoom-convo-body";
const composerHost = conversationHost.appendChild(document.createElement("div"));
composerHost.id = "zoom-composer";

// mountConversationPage's `host` option changes from `conversationHost` to `convoBodyHost` --
// nothing else about that call changes.
const conversation = mountConversationPage({
  host: convoBodyHost,
  doc: () => client!.doc,
  files: () => client!.files(),
  self: seat,
});

const page = withZoomPage(createEditorMount, {
  topbarHost, footHost, seat,
  composerHost,
  go: (level) => router.go(level),
  title: () => document.title,
  onCommit: () => conversation.refresh(),
  onReplySent: () => conversation.scrollToLast(),
});

// paint()'s conversation branch gains one call each side:
if (level.kind === "conversation") {
  existing?.remove();
  if (client === null) { conversation.hide(); page.setConversation(null); page.setComposerThread(null); return; }
  conversation.show(level.handle);
  page.setConversation(conversation.label());
  page.setComposerThread(level.handle);
  return;
}
conversation.hide();
page.setConversation(null);
page.setComposerThread(null);

// onRecordClosed gains one call:
onRecordClosed: () => {
  client = null;
  conversation.hide();
  page.closed();
  page.setComposerThread(null);
},
```

- [ ] **Step 1: Write the failing tests.**
  - `conversation/mount.test.ts`: `scrollToLast()` with no turns rendered is a no-op (no throw);
    with turns rendered, it calls `scrollIntoView` on the last `.zoom-turn` (stub
    `Element.prototype.scrollIntoView` with `vi.fn()`, assert it was called on the correct node,
    not merely called).
  - `zoom/mount.test.ts`: `setComposerThread(handle)` before any editor mount is a no-op (no
    throw — `composer` is still `null`); after a real mount with `session.alloc` present, calling
    `page.setComposerThread(handle)` shows the composer host (`composerHost.hidden === false`) and
    it hides again on `setComposerThread(null)`; `opened(name, client)` followed by a reply that
    mentions `seat` makes `composerTimes`/`composerOwed` reachable (assert indirectly: the owed
    label element inside `composerHost` is not hidden after a commit that mentions the seat, using
    a real `Client` with `replyMarkdown` the way `zoom/mount.test.ts`'s existing tests already
    build fixtures — see its top-of-file `Client`/`registerCommentIsland` imports).
  - A `session.alloc === undefined` session (mirroring `mountSelectionFloat`'s own existing test
    coverage of that guard, if any — check `mount.test.ts`/`select.ts`'s own tests for the
    established pattern before writing a new one) never constructs a composer; `setComposerThread`
    against such a session does not throw.

- [ ] **Step 2–4:** red, implement (the code blocks above), green.

- [ ] **Step 5: Prove two gates red**
  - Mutate `zoom/mount.ts`'s `opened` back to `(record, _client) => …` (drop the assignment to
    `currentClient`) — assert the mutation with `grep -c`, watch the owed-label test from Step 1
    fail (the composer can no longer resolve a reply's claimed time, so `shortTime` reads "time
    unclaimed" and the label's `title` no longer matches — assert on the label's presence AND its
    exact reason text, not just `hidden`, so this mutation is actually caught).
  - Mutate `main.ts`'s conversation branch to drop the `page.setComposerThread(level.handle)`
    call — assert with `grep -c`, watch the composer-visibility test from Step 1 fail.

- [ ] **Step 6: Commit**

```bash
git add tools/newsprint/web/.shell/zoom/conversation/mount.ts tools/newsprint/web/.shell/zoom/conversation/mount.test.ts \
        tools/newsprint/web/.shell/zoom/mount.ts tools/newsprint/web/.shell/zoom/mount.test.ts \
        tools/newsprint/web/.shell/zoom/main.ts
git commit -m "feat(zoom): wire the composer into the conversation page"
```

---

## Task 4: Dress it

**Files:** Modify `tools/newsprint/web/.shell/zoom.css`; extend `tools/newsprint/web/.shell/zoom/fence.test.ts`.

**Numbers, verified directly against board 1PH-0** (Paper file `01M1H5JTKT3YEC5R8T89RARZ4D`,
node `1S7-0` the row, `1S8-0` the field, `1SA-0` the label — `get_jsx`/`get_node_info`, this
plan's own research pass):

| | |
|---|---|
| the row | `display: flex; align-items: center; gap: 12px;` |
| gap above the row | `18px` (last turn's frame bottom edge at y=561 — `1SX-0`, y=410 + height=151 — the composer row at y=579; `579 − 561 = 18`) |
| the field | `background: #F7F3E9` (= `--paper-soft`), `border-radius: 3px` (= `--radius-sheet`), `padding-block: 7px; padding-inline: 11px`, `flex: 1 1 0%` |
| placeholder / typed text | Inter **12.5px/16px**; placeholder `#8D867A` (= `--ink-muted`), typed text `--ink` |
| the owed label | Inter **11px/14px**, `#9E4A0F` (= `--obligation`), text is literally `● waiting on you` (one text node, not a `::before` glyph plus separate text — confirmed by `get_node_info` on `1SA-0`) |

- [ ] **Step 1: The dress**

```css
/* ---- The composer (spec §5's fourth kind of thing). Numbers verified against board 1PH-0
 * (get_jsx/get_node_info, nodes 1S7-0/1S8-0/1SA-0). Lives inside #zoom-conversation, so it
 * inherits that element's own padding: 32px 56px 36px (task 3's brief table) for free -- no
 * horizontal inset of its own. */
.zoom-composer {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: 18px;
}

.zoom-composer-input {
  flex: 1 1 0%;
  box-sizing: border-box;
  border: 0;
  border-radius: var(--radius-sheet);
  padding: 7px 11px;
  background: var(--paper-soft);
  color: var(--ink);
  font: 12.5px/16px var(--font-talk);
  resize: none;
}

.zoom-composer-input::placeholder {
  color: var(--ink-muted);
  opacity: 1;
}

.zoom-composer-input:focus-visible {
  outline: 2px solid var(--action);
  outline-offset: 2px;
}

/* --obligation, never tied to whether a draft exists (composer.ts's own header comment, W9
 * clause 3) -- only unansweredFor's "last turn names you" may wear this hue here. */
.zoom-composer-owed {
  flex: 0 0 auto;
  color: var(--obligation);
  font: 11px/14px var(--font-talk);
  white-space: nowrap;
}
```

- [ ] **Step 2: Pin the "plain field" decision as a gate**, in `fence.test.ts`:

**Add these six names to the existing `FORBIDDEN` list (`fence.test.ts:128`), do not write a
second single-file gate.** `FORBIDDEN` is name-equality over the WALKED GRAPH
(`fence.test.ts:173`), which is what makes it catch a *transitive* edge — a zoom module importing
some new helper that itself imports `composer-view.tsx` is caught, where a text grep of
`composer.ts` alone is not. This is the correction the "Why a plain `<textarea>`" section above
explains: the graph walk is the only half of this fence with real reach, and the classic rich
composer is not on its list today.

```ts
const FORBIDDEN = [
  // …the existing entries, unchanged…

  // TASK 4 STEP 2 (composer plan). THE CLASSIC RICH COMPOSER AND ITS PARTS. Board 1PH-0 draws one
  // field and one label; `web/composer.ts` is 382 lines of Preact chrome, an opaque rich editor,
  // its own formatting bar and an `@`-menu. Pinned HERE rather than as a grep of
  // `conversation/composer.ts`, because only the graph walk sees a transitive edge -- and because
  // `floating-toolbar.tsx`'s own rule below is filtered to files under `.shell/zoom/`, so an
  // import of it from OUTSIDE that directory (which is exactly what `web/composer.ts:13` is) is
  // invisible to that rule. Until this list names them, nothing stops that edge.
  "composer.ts",
  "composer-view.tsx",
  "composer-layout.ts",
  "reply-editor.ts",
  "reply-doc.ts",
];
```

**`floating-toolbar.tsx` is deliberately NOT on that list, and adding it would turn the fence red
on code that is already correct.** `select.ts` imports `placeToolbar` from it legitimately, so the
module is genuinely in the walked graph; `FORBIDDEN` is absolute and would score that existing,
allowed edge as an offence. Its gap is the OTHER half of its own rule — the loop at
`fence.test.ts:229` that greps "every other module" is filtered to `f.includes("/.shell/zoom/")`,
so a file outside that directory can import the classic toolbar unseen. Close that instead, by
widening the loop to the whole walked graph while keeping `select.ts` as its one exemption:

```ts
  // WIDENED (composer plan, Task 4). Was filtered to `f.includes("/.shell/zoom/")`, which meant
  // this loop only ever read zoom's OWN modules -- so an edge from a non-zoom file already in the
  // graph (e.g. `web/composer.ts:13`) was invisible to the rule written to forbid exactly that.
  for (const file of [...graph().keys()].filter((f) => !f.endsWith("select.ts"))) {
```

**All five were checked against the tree on 2026-09-08 and none is reachable from zoom today**, so
adding them lands green. The chain that could have made one reachable, traced and ruled out: only
`web/main.ts` (the CLASSIC entry, outside this walk), `web/composer.ts` itself, and
`web/turn-editor.ts` import the composer family; `turn-editor.ts` is reached only from
`web/surfaces.ts`; and the sole `.shell` importer of `surfaces.ts` is `.shell/toolbar.ts`, which
`FORBIDDEN` already blocks (`fence.test.ts:133`). Re-run that check rather than trusting this
paragraph — the tree moves — but expect it to hold. A name that turns out to BE reachable is a
finding to report, not a line to quietly delete.

Prove this gate red before green, and prove the MUTATION LANDED before believing the red: add a
throwaway `import { attachComposerLayout } from "../../composer-layout.ts";` to
`conversation/composer.ts`, `grep -c attachComposerLayout` that file to confirm the line is
actually there, run `fence.test.ts` and watch it fail NAMING `composer-layout.ts`, then remove it
and re-run green. A mutation that silently fails to apply leaves a green gate proving nothing;
this repo has been caught by that exact failure before.

- [ ] **Step 3: Verify**
  - `npx vitest run tools/newsprint/web/.shell` → the same single pinned failure, no others.
  - `npx vitest run tools/newsprint/web/.shell/css-contract.test.ts` → all passing (this task adds
    no new token, no literal hue/radius/font-family — the contract test's blanket `not.toMatch`
    assertions over `ruledCss`, `css-contract.test.ts:596`, cover `zoom.css` automatically).
  - The zoom typecheck, out of band exactly as the conversation plan's own Final Verification runs
    it:
    ```bash
    printf '{ "extends": "./tsconfig.json", "include": ["web/.shell/zoom/**/*.ts"] }\n' > tools/newsprint/tsconfig.zoomprobe.json
    # NEVER `tsc ... | grep ... || echo "0 errors"`: a pipe reports the LAST command's status, so a
    # tsc that crashed outright prints the success line. Capture, then count.
    out=$(npx tsc --noEmit -p tools/newsprint/tsconfig.zoomprobe.json 2>&1)
    echo "errors under zoom/: $(printf '%s\n' "$out" | grep -c 'zoom/.*error TS')"
    printf '%s\n' "$out" | grep 'zoom/.*error TS'
    rm tools/newsprint/tsconfig.zoomprobe.json
    ```
  - `buildWeb` (however the conversation plan's own final verification invoked it) still succeeds.

- [ ] **Step 4: Commit**

```bash
git add tools/newsprint/web/.shell/zoom.css tools/newsprint/web/.shell/zoom/fence.test.ts
git commit -m "feat(zoom): dress the composer, and pin it as a plain field"
```

---

## Task 5: The browser gate

**Files:** Modify `tools/newsprint/e2e/shell-zoom-page.e2e.ts`.

- [ ] **Step 1:** Add one scene, building on the conversation plan's own Task 6 scene (seed a
  record, add a comment and a reply via the CLI, open the page, click the mark):
  - Seed a thread where the last reply mentions the reading seat (`zettel comment` then
    `zettel reply --as <other-seat> "@<reading-seat> a question"`), open the conversation, and
    assert the owed label reads `● waiting on you` and its `title` contains "named you".
  - Type a reply into the composer field and press Enter (Playwright: `locator.fill(...)` then
    `locator.press("Enter")`). Assert: the new turn's text appears in the DOM; the field is empty
    again; the owed label is gone (the seat's own reply is now the thread's last turn, and it
    names nobody).
  - **The Escape handshake, end to end.** Type a draft (do not send it), focus the field, press
    Escape once: assert the field is no longer focused (`expect(locator).not.toBeFocused()`) *and*
    the page is still on the conversation level (the passage/head is still visible — same
    assertion style the conversation plan's own Task 6 scene already uses for its own Escape
    check). Press Escape a second time: assert the level actually climbs (the conversation head is
    gone, matching whatever the conversation plan's Escape scene already asserts for a level
    change). Refocus the field via one more `#c/<handle>` navigation and assert the draft text is
    still there, caret at the end (`locator.evaluate((el) => el.selectionStart)` equals the
    draft's length).
- [ ] **Step 2:** All tests in the file pass — the conversation plan's own **nine**, plus this
  scene, so **ten**.
- [ ] **Step 3: Commit.**

```bash
git add tools/newsprint/e2e/shell-zoom-page.e2e.ts
git commit -m "test(zoom): browser gate for the composer -- send, owed label, Escape handshake"
```

---

## Task 6: Spec, version, changelog

- [ ] **Step 1: Bump and write the entry.** Re-read `tools/zettel-cli/package.json` at execution
  time — this plan read `0.89.0` (Z2a's own bump, still landing as this plan was written); the
  next entry is one minor above whatever Z2a actually shipped as.

```markdown
## 0.90.0

- A conversation page can be answered. A field at the bottom of `#c/<thread>` sends a reply --
  Enter to send, Shift+Enter does nothing (the field is one row), and a typed `@name` mints a real
  mention the same way the rest of the record already does. When the thread's last turn names you,
  a "● waiting on you" label sits beside the field with the reason as its tooltip.
- An unsent draft survives leaving and returning to the same conversation, in this device's own
  memory -- Escape blurs the field without discarding it.
- Still to come in this surface: rich content in a turn's body, live `@`-autocomplete while
  typing, and accepting a suggestion.
```

- [ ] **Step 2:** `node --import tsx --test tools/zettel-cli/test/version.test.ts` → confirm all
  pass (this plan's own baseline run read **15 pass** before this task's entry existed; the count
  after adding one entry is unchanged, since the test asserts shape/freshness, not a fixed count —
  re-verify by running it, not by trusting this number).
- [ ] **Step 3: Commit.**

```bash
git add tools/zettel-cli/package.json tools/zettel-cli/CHANGELOG.md
git commit -m "release: the conversation composer, 0.90.0"
```

---

## Final verification

- [ ] `npx vitest run` → the one pinned failure (`block-menu.test.ts:280`), no others.
- [ ] `ZETTEL_NO_BROWSER=1 npx playwright test --project=newsprint tools/newsprint/e2e/shell-zoom-page.e2e.ts` → 10 pass.
- [ ] `node --import tsx --test tools/butler/test/*.test.ts` → unchanged from whatever Z2a's own
  final count was (this slice touches no butler code).
- [ ] Zoom typecheck out of band, same command as Task 4 Step 3 — `0 errors`.
- [ ] Receipts: a running-page screenshot of a real conversation with the composer visible,
  compared to board 1PH-0 by number — field padding 7/11, field/owed gap 12px, gap above the row
  18px, field text 12.5/16, owed text 11/14. A second screenshot of the owed state (a thread whose
  last turn names the reading seat) showing the label.
- [ ] **Merge is a named question.** Ask it in so many words.
