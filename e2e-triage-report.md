# The seven newsprint e2e failures, triaged

Branch `fix/newsprint-e2e`, off `main` at `fe6e530`. Baseline reproduced before any change:
`7 failed, 57 passed` — the same seven, by name.

**Verdict: six test defects, one product defect.** Nothing in the six was a regression in the
surface. Julian is right that the app looks normal, and the reason is worth stating plainly: five
of the six stale gates went stale because a *deliberate* product decision landed with its own
tests — a jsdom pin, or a new e2e — and nobody re-ran the older browser gate that had encoded the
superseded behaviour. One of those six (`surface.e2e.ts:124`) is a test that never named its seat,
in a CLI that now refuses seatless writes; another is a selector that a new element grew into.

The one real defect is in the link preview, and it is only reachable in a real browser: the
jsdom test that covers the same click passes, because jsdom never fires the `selectionchange` that
destroys it.

## How each verdict was reached

Playwright's final error line was wrong about *where* three of these fail. `docked-margin.e2e.ts`
reports a missing `[data-passage-marker-line]`, and the missing marker is at line **221**, not the
line 109 assertion of the same selector — which passes. `links.e2e.ts` reports a missing
`.floating-link-preview`, and it is missing at line **36**, not line 20 — the hover preview it is
named for works. Every verdict below rests on a run, a DOM dump, or `git log -L` on the line that
changed, never on the message.

---

## 1. `conversation.e2e.ts:202` — clicking a text anchor · **TEST DEFECT**

**First failing step:** line 223, `expect(page.locator("#pane")).toBeVisible()`, after clicking
`[class~="zthread-<handle>"]`. Everything before it passes: one `.rail-card`, no duplicated quote
in it, a truthy `data-thread`, the CLI comment at exit 0.

**What the app does.** Probed directly: after the click the pane stays `aria-hidden="true"` and the
anchor gains `zthread-active`. That is not a miss — it is the documented split:

- `boot.ts` has two paths, `openThread` (marks active **and** calls `opts.onOpen`, which summons
  the Margin) and `selectThread` (marks active, nothing else). `onAnchorClick` calls the second.
- The comment above them says so: *"Inline anchors use the lighter `selectThread` path below: they
  mark the text as active but do not summon the pane just because a reader clicked commented
  prose."*
- `git log -L` puts that carve-out in **7f38d97, 2026-08-02** — one day **after** this gate was
  written (a7c03a7, 2026-08-01) — and `marginalia-visible.test.ts:166`, *"clicking the anchored
  text selects its thread without opening the pane"*, pins the new behaviour in jsdom.

**Repaired to:** the anchor click asserts `zthread-active` **and** `#pane[aria-hidden="true"]` (the
Margin was not summoned), then the rail card — the affordance that owns opening — is clicked and
the `.pane-excerpt` assertion runs unchanged. Both original properties survive: the rail holds no
duplicate quote, and the pane holds the sentence. The title, which claimed the anchor "opens its
comment thread", was corrected to match.

This is worth keeping in Chromium rather than deferring to the jsdom pin: a real click also moves
the caret, and `onAnchorClick` returns early on a non-collapsed selection, so jsdom's
`element.click()` cannot distinguish "declined to open the pane" from "the handler never ran".

**Red-proof:** with `onAnchorClick` reverted to `openThread(handle)` in `boot.ts`, the new
assertion fails with `#pane … aria-hidden="false"` — the gate fails for its own reason. Product
change reverted immediately after.

---

## 2. `conversation.e2e.ts:366` — the resolved group is never absolutely positioned · **TEST DEFECT**

Nine days old (task board, 2026-08-02: "24/25, `.rail-group` remains hidden after resolve").

**First failing step:** line 382, `expect(page.locator(".rail-group")).toBeVisible()`. The
`<details id="rail-resolved-group">` **is** in the DOM; measured live it is
`{open: false, box: {w: 287.9, h: 0}}`.

**Why zero-height.** Commit **5ba9957 (2026-08-02, "add fixed header comment controls")** moved the
group's count line into the fixed masthead — `comment-controls.tsx` renders a button with
`aria-controls="rail-resolved-group"` — and in the same commit made the `<details>`'s own
`<summary>` screen-reader-only (`.rail-group summary` is the 1px clip in `newsprint.css:1480`).
A collapsed `<details>` whose only in-flow child is absolutely positioned therefore has an empty
box, and Playwright calls an empty box hidden. The group was never missing and the geometry this
gate exists to check was never wrong — nothing in the test ever expanded it.

**Repaired to:** assert the group exists (`toHaveCount(1)`), click the affordance a reader actually
has — `getByRole("button", {name: /^Show resolved comments/})` — then `toBeVisible()`, then the
unchanged `style.top === ""` / `position !== absolute` / last-child-of-`#rail` assertions. Measured
after the toggle: `{open: true, h: 65.6, styleTop: "", position: "static"}`. The gate now also
proves the group can be reached at all, which is strictly more than it asserted before.

---

## 3. `docked-margin.e2e.ts:78` — the wide Margin · **TEST DEFECT**

**First failing step:** line **221**, not 109. Line 109 (`.pane-locate` click → marker visible)
passes; the marker is drawn, exactly as `passage-arrival.e2e.ts` sees it. The failure is at

```
await page.waitForTimeout(4_700);
await expect(page.locator("[data-passage-marker-line]").first()).toBeVisible();
```

under the comment *"The chosen marker does not fade: it remains until a later arrival or a target
mutation. Pin that product rule."*

**A semantic merge conflict, not a regression.** Two commits, both on `main`, neither an ancestor
of the other:

| commit | time (2026-08-11) | what it did |
|---|---|---|
| `c9a7fa2` | 15:25 | wrote this assertion, against the plan's line *"The marker never fades."* |
| `fe9ab3a` | 16:39 | **amended that plan sentence** to the fade, implemented `linger`/`exitDuration` in `passage-marker.ts`, and added 42 lines of unit gate for it |

`passage-marker.ts` now removes the cue after `entranceEnd + 1800ms linger + 420ms exit` (~2.5s), so
a check at 4.7s can only fail. The plan document — `docs/superpowers/plans/2026-08-11-passage-arrival-cue.md`
— is the authority, and it was edited by the later commit to say the marker leaves.

**Repaired to:** `expect(page.locator("[data-passage-marker-line]")).toHaveCount(0, {timeout: 10_000})`
— the same place in the scene now pins the *current* contract (the marker exits on its own), which
is also what the line did before c9a7fa2 ("capture the settled reading hierarchy, not the
short-lived arrival affordance"). The arbitrary 4.7s wait is gone; the poll replaces it. Not
vacuous: line 109 in the same test has already proved this arrival drew a marker.

**Red-proof:** with `linger` set to 600_000ms in `passage-marker.ts`, the new assertion fails
(`Expected: 0, Received: 1`). Reverted.

---

## 4. `keyboard-navigation.e2e.ts:7` — the keyboard-only journey · **TEST DEFECT**

**First failing step:** line 49, `expect(page.locator(".rail-card").first()).toBeFocused()`, one F6
after the comment chord.

**What actually has focus.** Probed: immediately after `Ctrl/Cmd+Shift+M`, `document.activeElement`
is `DIV.composer-input#pane-reply-input` — the caret is in the fresh reply editor, inside the pane.
`main.ts`'s `commentOnSelection` focuses it on the next frame, added by **b487122 (2026-08-11,
"tighten link and reply affordances" — *"focus new-comment replies"*)**, and gated by a **passing**
e2e in the same commit: `composer-toolbar.e2e.ts`, *"a new comment pins and focuses an unobstructed
reply editor at the bottom"*.

The F6 region order is unchanged (masthead → document → rail → pane → separator; probed as
`pane-resize, .record-path, #editor, .rail-card, .pane-locate, pane-resize`). Only the *starting
point* moved: the walk now begins inside the pane, so one forward F6 lands on the separator.

**Repaired to:** assert the landing the product now guarantees (`.composer-input` is focused), then
step **back** one region with `Shift+F6` to reach the thread index. Every later assertion — pane
header actions under local Tab, the resize separator, `Shift+Tab` into the composer, the reply, the
Escape restore, the task checkbox — is untouched and still passes. Using `Shift+F6` rather than four
forward presses keeps the test saying where it thinks it is standing.

---

## 5. `links.e2e.ts:6` — the link preview · **PRODUCT DEFECT (left red)**

**First failing step:** line **36**, not 20. The hover preview works; opening the URL in a new tab
works; the popup closes; and then `linked.click()` fails to leave a preview on screen.

**Instrumented in the page** (event + MutationObserver trace across the click):

```
411 mousedown  preview=1
412 mutate     preview=0      <- onMouseDown -> hide()
413 click      preview=0
413 mutate     preview=1      <- onLinkClick -> showLinkPreview()  (correct)
418 selectionchange preview=1
419 mutate     preview=0      <- refresh() -> hide()               (the defect)
```

**What the app does.** `floating-toolbar.tsx`'s `onLinkClick` (~L549) is written to do exactly what
the test expects: `event.preventDefault()` so the click never navigates, then `showLinkPreview`. It
runs, and it works. ~5ms later the click's trailing `selectionchange` reaches `onSelectionChange` →
`refresh()` (~L437). `refresh` calls `readSnapshot()`, which returns `null` for a collapsed
selection, and takes the `hide()` branch. The `preservesLinkUi` guard just above cannot save it: a
hover/click preview has `current.model === null`, and the guard requires a model range that equals
the next one.

**What it should do.** A preview raised by a link *activation* should survive a selection change
that the same click caused. (Shape of a fix, for whoever owns it: let `refresh()` keep
`state.linkPreview` when the preview is anchored to a hovered/clicked link rather than to a model
range — i.e. extend `preservesLinkUi` to the `current.model === null` case, or make the click path
set a model range for the link it activated. **Not applied here** — it is product code.)

**Why no unit test caught it:** `floating-toolbar.test.ts` covers the same click in jsdom, which
never dispatches `selectionchange` for a synthetic click, so the preview survives there. This is a
defect only a real browser can see, which is what this gate is for. Left failing.

---

## 6. `surface.e2e.ts:124` — `zettel edit` opens a surface that writes · **TEST DEFECT**

**Not load-dependent.** Fails 3/3 with `--workers=1 --repeat-each=3` in isolation, so the
`nothing came up at …/index.html` deadline is not a port race or a slow cold start.

**Run by hand, exactly as the test spawns it,** `zettel edit` prints and exits:

```
zettel: no agent identity for a write; a script, CI step, or test passes --agent <name> or sets
ZETTEL_AGENT instead. … such a default is read back only when stdin is a terminal …
```

Neither server is ever spawned, so nothing can come up at either port. The test sets
`ZETTEL_AGENT: ""` and passes no `--agent`, and `zettel init --agent` deliberately does **not**
store the seat ("cannot be confirmed as a human's choice when stdin is not a terminal"), so there is
nothing for `edit` to read back.

This is the same cause as two failures already fixed in this file by **dbc59df (2026-08-11, "name
the seat in surface e2e writes")**, whose own message says the surface-not-starting failure was
"untouched and still fail[s] with the same cause" — it was left behind because its symptom looked
like a hung server rather than a refusal. It is not a hung server.

**Repaired to:** `--agent julian-krispel` on the `edit` argv, before the verb, exactly as the CLI's
refusal instructs. Verified by hand before editing the test: surface `200`, butler `/doc` `200`,
`POST /txn` `201`, and `surface : …&agent=julian-krispel&doc=…`. Every assertion the test was
written for — the printed URL, the seat baked into it, the record server accepting a write from that
seat — now actually runs, for the first time since the seat door landed.

---

## 7. `surface.e2e.ts:209` — `.record-command button` · **TEST DEFECT**

Strict-mode violation: the selector resolves to two buttons. `record-tools.tsx:234` gives
`KeyboardHelp`'s root `className="record-command keyboard-help"` so it inherits the
`.record-command button` styling at `newsprint.css:392`, and the class is no longer one-command-per-
element.

**Repaired to:** `.record-command button[aria-label="Invite agent"]`, with `toHaveText("Invite
agent")` unchanged — the property (that command shows its own label) is identical; only the way the
element is named is now one a neighbour cannot capture. That e2e line was the only dependent on the
old selector.

---

## Result

```
before:  7 failed, 57 passed
after:   1 failed, 63 passed        (the failure is #5, the link-preview product defect)
```

The six repaired gates were also run at `--repeat-each=2` across all four touched files (46/46) to
check they are not merely passing on a lucky schedule. No product code was changed: the two
temporary mutations used for the red-proofs in #1 and #3 were reverted, and `git status` is clean of
`tools/newsprint/web/`.

### Still red, and why

- **`links.e2e.ts:6`** — product defect #5. A link click raises its preview and a trailing
  `selectionchange` tears it down ~5ms later. Owner's call: the fix is in
  `floating-toolbar.tsx`'s `refresh()`.
