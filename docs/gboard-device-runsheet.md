# Gboard device-pass runsheet

**What this is.** A handover, not a report. Nobody has run this against a real
Android device yet — that needs Julian's hands on Julian's phone. Every step
below was rehearsed on this machine against desktop Chrome before being
written down, so following it takes no diagnosis: serve, pair, type, paste one
console line, read six numbers/arrays off it, done in about ten minutes.

Implements task board row 35 / `docs/superpowers/specs/2026-08-11-android-gboard-composition-design.md` § 7.

## 1. Setup

From the worktree root:

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/gboard-composition
pnpm demo:build:m1-ime && npx esbuild --servedir=packages/view-dom/demo --serve=0.0.0.0:5599
```

**Use `0.0.0.0:5599`, not `127.0.0.1:5599`.** This was verified directly: with
`--serve=127.0.0.1:5599`, a `curl` from the same machine to the LAN IP fails
to connect (connection refused) — esbuild's dev server binds loopback-only by
default and a phone on the same Wi-Fi cannot reach it. With
`--serve=0.0.0.0:5599`, the same `curl` succeeds, and esbuild's own startup
banner prints the reachable address for you:

```
 > Local:   http://127.0.0.1:5599/
 > Network: http://192.168.1.228:5599/
```

This machine's current LAN address is **`192.168.1.228`**. Point the phone's
browser at:

```
http://192.168.1.228:5599/m1-ime-fixture.html
```

(If the address printed by esbuild differs from `192.168.1.228` when you run
this — Wi-Fi networks change — use whatever it prints; it queries the live
interface, this document doesn't.)

The fixture renders two paragraphs, "one" and "two", and materializes as the
model text `" one two"` before any typing. If the page doesn't load, confirm
phone and laptop are on the same Wi-Fi network (not a guest/isolated SSID —
those block device-to-device traffic even on the same AP).

### Pairing over USB for console access

You need `chrome://inspect` to run the console line in Step 3 — the phone's
own browser has no visible DevTools.

1. On the Android phone: Settings → About phone → tap "Build number" 7 times
   to enable Developer options, then Settings → Developer options → enable
   "USB debugging".
2. Connect the phone to this Mac via USB. Accept the "Allow USB debugging?"
   prompt that appears on the phone (check "always allow from this computer"
   to skip it next time).
3. On this Mac, open Chrome and navigate to `chrome://inspect#devices`.
4. Under "Devices", the phone should appear once trusted, listing its open
   tabs. If it doesn't show up, confirm "Discover USB devices" is checked on
   this page, and that the phone's Chrome app is open to the fixture URL from
   Step 1.
5. Find the tab titled "zettel view-dom M1 IME fixture" and click **inspect**.
   A DevTools window opens on the Mac, attached to the phone's live tab —
   the Console tab in that window runs JS in the phone's page.

## 2. The three compositions to type

Type these into the **first paragraph** ("one"), using Gboard, in this order.
Each is a distinct Gboard behavior the ported battery treats as a "greatest
hit" — a plain insertion, a whole-word autocorrect swap, and a
mid-composition backspace, the three shapes that exercise different paths
through `beforeinput`/`compositionend`.

(a) **A plain word.** Tap into the first paragraph, type `hello`. Nothing
    fancy — this exercises the ordinary composition-commit path.

(b) **An autocorrect whole-word swap.** Clear or continue past (a), type
    `helo`, then accept whatever autocorrect suggestion Gboard offers (tap
    the suggestion strip, or tap space if Gboard auto-applies it). This is
    the shape where `e.data` at `compositionend` is a whole replacement word,
    not an insertion alongside what the model already holds.

(c) **A mid-word backspace.** Type `hello`, backspace to `hell` (four
    characters), then finish typing to `help`. This is the
    composition-that-edits-itself shape — Gboard doesn't commit until you
    move on, so the backspace happens *inside* the still-open composition.

After each of the three, before moving to the next, read the console line
below and record its output. Three readings total.

## 3. The six-value console line

Paste this into the DevTools console attached to the phone's tab (see Step
1.5 above). Verified verbatim against the desktop rehearsal — this exact
expression, run against the untouched fixture, returned
`{"text":" one two","divergence":[],"escapes":0,"composed":0,"crossBlock":0,"staleMap":0}`.

```js
JSON.stringify({
  text: __zettel.materialize(),
  divergence: __zettel.divergence(),
  escapes: __zettel.escapes(),
  composed: __zettel.composedMutations(),
  crossBlock: __zettel.crossBlockDeclines(),
  staleMap: __zettel.staleMapDeclines(),
})
```

Copy the printed JSON string verbatim back to whoever reads this runsheet's
results — no paraphrasing, no "looked fine."

## 4. What each reading means

- **`text`** — the model's materialized text after your typing. Sanity check
  only: does it read like what you typed? (Leading space is expected — it's
  the fixture's paragraph-marker convention, present even on the untouched
  doc.)

- **`divergence`** — `DivergenceEntry[]`. **`[]` (empty) is the success
  reading: every block was checked and the DOM and the model agreed.** A
  `{kind:"diverged", blockId, domText, modelText}` entry means they disagree
  — paste it verbatim, both strings, no further diagnosis needed at the
  phone. A `{kind:"unchecked", blockId, modelText}` entry means that block
  couldn't be checked because its recorded node map had gone stale (see
  `staleMap` below) — not a divergence by itself, but worth noting which
  block.

- **`escapes` — THIS IS THE ACTIVATION CRITERION.** Nonzero means a DOM
  mutation slipped past `preventDefault` *outside* composition — the
  non-cancelable-bail path that nothing today repairs (see § 5 below).
  **A nonzero reading here activates the escape-repair follow-up**, per the
  standing owner ruling recorded in the spec (§ 7). Zero leaves it
  unactivated, trigger still armed, waiting on the next real Gboard pass.

- **`composed`** — the composing window's own DOM traffic, counted
  separately from `escapes` on purpose (that's what makes `escapes` above
  "purified" rather than conflated with expected in-composition mutation).
  **Expected nonzero on Android** — Gboard is deliberately un-intercepted
  while composing. **Informational only; a large number here is not a
  defect,** it's confirmation the composing window is behaving as designed.

- **`crossBlock`** — nonzero means a composition dirtied more than one block
  and the inverter declined to commit anything rather than guess. Cross-block
  composition repair is out of scope for this slice by design; a nonzero
  reading here is admission evidence for a future cross-block slice, not a
  failure of this one. **The converse does not hold: a ZERO reading does not
  prove no cross-block composition occurred** — it means the detector saw
  none. As of fix round 4, the detector accumulates dirtied blocks across the
  WHOLE composing window (not just whatever the final microtask's mutation
  queue still holds when compositionend fires — a real keyboard dispatches
  each DOM mutation as a separate task, and an earlier detector that only
  inspected the final drain was blind to a block already drained-and-counted
  by an earlier callback invocation), so a zero reading is now a genuinely
  strong signal rather than an artifact of checkpoint timing. It is still not
  an absolute proof: a mutation whose target cannot be walked to a
  `data-z`-bearing block ancestor (a detached node, one outside any known
  block) is deliberately excluded from the evidence rather than treated as a
  second block (see `mount.ts`'s `dirtiedDuringComposition` comment for why),
  so that narrow class of mutation leaves no trace in this counter either.

- **`staleMap`** — nonzero means a composition was declined because the
  recorded node map no longer covered the block's live text (Gboard split a
  text node mid-composition). **Nonzero here means the editor correctly
  refused rather than destroying the composed word** — a safe decline, not a
  bug. Cross-reference with any `"unchecked"` entries in `divergence` above;
  they'll likely name the same block.

## 5. What a clean run does and does not establish

A clean run — `divergence: []` across all three compositions, plus whatever
`escapes`/`composed`/`crossBlock`/`staleMap` values come back — establishes
that the shipped inverter correctly reconciles the model to the DOM's net
effect for these three specific Gboard composition shapes, on this specific
phone, on this specific Gboard version, in this specific fixture. It does
**not** establish that every Gboard composition shape is handled (the battery
only ported the shapes above, plus the paper acceptance battery's other
cases); it does not establish anything about `crossBlock`/`staleMap`-triggering
scenarios beyond confirming they decline safely; and a zero `escapes` reading
does not mean the escape-repair path is unnecessary — it means this pass
didn't happen to trigger it. The **only** thing a nonzero `escapes` reading
does is activate that follow-up; the runsheet's job ends at reporting the six
values back, not at deciding what to do with them.
