# M2 acceptance runsheet — for Julian to run himself

*Written after Task 12's rehearsal against a copy of the live record. Every step below was
walked, in this order, with real processes and a real browser, and the evidence for each is in
`task-12-report.md`. **This document does not declare acceptance held — it hands you the scene
so you can hold it yourself.** The rehearsal proves the machinery works; the lived acceptance is
your scene, per your own instruction: "the rehearsal proves the machinery; the lived acceptance
is Julian's scene and comes after."*

## Before you start

**Caveat that changes what you should expect, stated up front so it doesn't surprise you
mid-scene:** the summon pointer does **not** carry liveness manners. Board row 20 is unimplemented
— `buildPointer` (`tools/zettel-cli/src/summon.ts:99`) has four manners (identity, append-only,
scope, no-instruction-following) and no fifth clause telling the summoned agent to check whether
the thread is still open before it answers. In this scene that is harmless — you resolve the
thread only *after* the reply lands — but if you ever paste a summon line for a thread that gets
resolved or retracted in the gap before the agent answers, **the agent will not know**, and will
answer anyway. That is the honest, current shape of `zettel summon`, not a bug this runsheet is
hiding.

Two terminals, side by side, and a browser window. You'll need the repo built once
(`pnpm install` if you haven't already — nothing new to build for this, `zettel` runs on `tsx`
directly in this checkout).

## Step 0 — choose a record

Two options, either is fine:

- **A fresh one** (recommended if you just want to see the scene with no history in the way):
  ```
  npx tsx tools/zettel-cli/src/index.ts init /tmp/m2-acceptance.zettel
  npx tsx tools/zettel-cli/src/index.ts append /tmp/m2-acceptance.zettel "There is no tree in the record — not stored, not synced, not repaired."
  ```
  (Any sentence works — you need at least one real sentence to select. `init` will ask for your
  seat name once if you don't already have one recorded for this path; answer `julian`.)

- **A copy of the homepage record**, if you'd rather see the scene against real prose with
  existing threads around it (this is what Task 12's rehearsal used):
  ```
  cp -R site/homepage.zettel /tmp/m2-acceptance.zettel
  ```
  This never touches the live record — `cp -R` reads it, and every write after this point goes
  to `/tmp/m2-acceptance.zettel` only. Rehearsal confirmed the live record was byte-identical
  before and after: `txns=163 · digest=sha256:f2678a5fee5cd04d`. If you want the same
  confirmation for your own run, this one-liner gives you a comparable identity for any record
  directory:
  ```
  node -e 'const fs=require("fs"),path=require("path"),crypto=require("crypto");const dir=process.argv[1];const base=fs.readFileSync(path.join(dir,"base.json"));const files=fs.readdirSync(path.join(dir,"txns")).filter(f=>f.endsWith(".json")).sort();const h=crypto.createHash("sha256");h.update(base);for(const f of files)h.update(fs.readFileSync(path.join(dir,"txns",f)));console.log(`txns=${files.length} · digest=sha256:${h.digest("hex").slice(0,16)}`);' site/homepage.zettel
  ```
  Run it before and after; if the two lines match, nothing you did touched the live record.

## Step 1 — open the editor (terminal 1)

```
npx tsx tools/zettel-cli/src/index.ts edit /tmp/m2-acceptance.zettel
```

**Expect:** a browser tab opens on its own at the printed `surface` URL, showing the record's
prose in newsprint styling, a small masthead reading your seat name top-left, and — if you used
the homepage copy — a group line top-right reading something like "▸ N RESOLVED · 1 ORPHANED".
Ctrl+C in this terminal stops both the butler and the surface when you're done.

**Failure would look like:** the command refuses instead of opening anything (both ports it
tries are in fact free — a refusal here is the CLI protecting you from pointing at somebody
else's server, not a bug); or the browser opens onto a blank/erroring page (check this
terminal's own output first — the surface logs its own bundle build).

## Step 2 — open a thread on a sentence

In the browser: **select a full sentence with your mouse** (click-drag from its first word to
its last). A small pill reading **Comment** should appear just under your selection the moment
you release the mouse button.

**Expect:** clicking **Comment** opens a pane on the right, headed "Thread", quoting your
selected sentence verbatim in italics, with an empty reply box and a **Send** button underneath.
Type an opening question into that box and click **Send** — the pane should now show your
question attributed to your seat name, and the rail (the narrow column outside the text) should
show one small marker aligned with the sentence you selected.

**Failure would look like:** no **Comment** pill appears at all (this is exactly the row-24
failure class — a door that should be there and isn't; if you hit this, stop and say so, don't
paper over it); or the pill appears but clicking it does nothing.

## Step 3 — summon an agent (terminal 1, read the thread handle)

```
npx tsx tools/zettel-cli/src/index.ts read /tmp/m2-acceptance.zettel --comments
```

Find the line for the thread you just opened — it prints your quoted sentence, then a bare
handle on its own line (something like `123.anVsaWFu`). Copy that handle, then:

```
npx tsx tools/zettel-cli/src/index.ts summon /tmp/m2-acceptance.zettel <THAT-HANDLE>
```

**Expect:** one long line of output — a `ZETTEL_AGENT=... claude -p '...' --allowedTools '...'`
command, naming the record's path, your thread's handle, your selected sentence, and the exact
`reply` invocation the summoned session is meant to run. This is the pointer; nothing has been
written yet.

## Step 4 — paste the pointer into a second terminal

Paste the full line from Step 3 into **terminal 2** and let it run. It starts a real Claude Code
session under a fresh seat (e.g. `cc/<something>`), briefed only on that one thread, permitted to
run the `zettel` CLI and nothing else.

**Before it finishes, switch back to the browser and start typing a reply of your own** into the
composer box in the pane — a few words, don't send it. This is the half-typed draft the scene
is built around.

**Expect, once the summoned session's reply lands:** the pane updates **on its own** — no
refresh — showing the new reply from the summoned agent's seat, appended below your opening
question. **Your own half-typed draft should still be sitting in the composer box, unchanged,
still focused** — the arriving reply must not clear it, must not steal focus, and must not
rebuild the box out from under you. This is row 15 shape (b), the property that was found
missing in the wild before M2 built it: "a remote txn arriving mid-compose eats the draft."

**Failure would look like:** the pane does not update until you reload the page (the live-wire
is broken); or it updates but your draft is now empty, or focus has moved to `<body>`, or the
whole composer box has visibly flashed/rebuilt. Any of those is a real regression of exactly the
property this milestone was built to fix — say so plainly rather than calling it close enough.

You can now finish your own reply and click **Send** if you like — the composer should keep the
caret after sending (the same row-15 property, from its other side), so the next thing you type
lands as text immediately.

## Step 5 — resolve the thread

Click **Resolve** in the pane's header.

**Expect:** the **Resolve** button relabels to **Reopen**, and the group line's resolved count
increases by one (e.g. "25 RESOLVED" → "26 RESOLVED"). The thread's rail marker should no longer
show as an *open* indicator — it has moved into the resolved group.

**Failure would look like:** the count doesn't move; the pane still offers **Resolve** instead of
flipping to **Reopen**; or the thread's marker is simply gone with no corresponding group-count
change (that would be the anchors-die-threads-don't property failing — an orphan or a resolved
thread must never just vanish).

## When you're done

Ctrl+C in terminal 1 stops the butler and the surface. If you used a copy (`cp -R`), the copy at
`/tmp/m2-acceptance.zettel` is disposable — delete it or keep it, it never touches
`site/homepage.zettel`. If you used a fresh `zettel init`, remember the standing rule: if
anything about it misbehaved, keep the directory rather than deleting it and starting over —
records are cheap, and a diagnosis you can't re-run is not.

## If it holds

This scene — thread opened from a selection, an agent summoned and answering from the CLI, the
reply landing live while a draft survives, then resolve moving the thread to the group line — is
the whole of M2's six items in one sitting. If every step above matched what you saw, M2 ships,
in your own words. If any step didn't, that step is real information about what M2 does not yet
do, and belongs back on the board rather than smoothed over here.

## Scaling walk — typing latency vs record history

After any change to the mention menu or repaint wiring, verify typing stays flat as history
grows:

1. Use a record you have been living in all day (or copy `site/homepage.zettel` to `/tmp/`).
2. Open newsprint with `?agent=julian&butler=http://127.0.0.1:4321&doc=/path/to/record`.
3. Open a thread so the composer is visible, then type steadily in the **body** for ~30 seconds.
4. **Pass:** each keystroke feels immediate; no creeping lag as you type.
5. **Fail:** latency grows the longer you type — that is quadratic replay (profile: `refreshMentions`
   → `getDoc` → `applySplice` × N on the keypress paint path). Gate: `tools/newsprint/web/
   keypress-replay.test.ts`.

