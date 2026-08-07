# Backspace on an empty document deletes the last block, and typing after it is lost

- **Found:** 2026-08-06, reported by Julian against the margin editor; reproduced in real Chromium.
- **Severity: DATA LOSS**, not a quirk. Text the author typed and saw on screen is returned by
  `markdownOf` as `""` — typing that saves as nothing.
- **Owner:** the editor core (`packages/view-dom` / `packages/model`). **Not** the margin-editor
  slice, and not new to it. Its own slice, after that branch merges.

## The reproduction

Composer, empty, one Backspace:

```
before backspace: <p data-z="…:0"><br></p>     ← a real block
after  backspace: ""                            ← the only block marker is gone; zero blocks
after typing:     hello after backspace         ← raw text: no <p>, no data-z
after "- ":       - hello after backspace       ← no list; input rules have no block span
record:           (no reply at all)
```

**The main editor does the same thing** — this is the scoping result that fixes ownership:

```
select-all + backspace → <p …><br></p>   ← correct, one empty block
SECOND backspace       → ""              ← zero blocks
typing                 → "typed after"   ← raw text, not in the model
```

## One cause, three reported symptoms

Backspace at offset 0 of an empty document deletes the only block marker. Chromium then accepts
typing directly into the `contenteditable` host as raw text nodes **the model never sees**.
Everything downstream reads the model, so everything downstream is empty:

| Symptom as reported | Mechanism |
|---|---|
| "saving the comment just saves empty" | `markdownOf(draft.editor.doc)` → `""` |
| "can't add any more lists" | input rules call `blockSpanAt`, which finds no block |
| "can't add formatting" | `setBlockType` / `toggleList` have no block to act on |

A fourth report — "links seem to be stripped" — has the same origin: the floating toolbar's
`getSelection()` routes through `editor.selectionOffsets()`, and the model owns no range over
orphaned text, so **the toolbar never opens** and no mark is ever applied. Measured: toolbar
count over the orphaned selection was `0`, `innerHTML` unchanged after clicking through the link
form, and the Send produced no turn at all.

## The design anchor: ADR 023

Raw DOM text that the model never sees is **a second source of document truth** — precisely what
[ADR 023](decisions/023-editor-derives-from-store.md) ("the editor derives from the Store")
exists to forbid. This defect is not "the DOM got out of sync"; it is the DOM briefly becoming
an authority.

**State the invariant view-side, not model-side.** The tempting formulation — *"a document never
has zero blocks"* — is wrong, and wrong in a way that would break under collaboration: a peer can
legitimately tombstone the last block in an append-only record, and the model must be able to
represent that. The invariant that actually holds is:

> **A projection with zero body blocks renders as one empty paragraph backed by a minted block,
> so there is never a DOM position a keystroke can land in that the model does not own.**

Stated that way round, the multi-seat case comes for free: a peer emptying the document leaves
every other seat with a real, owned block to type into, rather than a hole.

## The gate, red-first, on both surfaces

The current behaviour is the red:

1. Backspace to empty (composer: once; document: select-all then twice).
2. Type.
3. Assert the typed text is **in the model** and round-trips — `markdownOf` / the record, not
   `textContent`. `textContent` sees the raw nodes and would pass while the defect stands, which
   makes it exactly the wrong observation (see
   `superpowers/audits/2026-08-06-review-instruments.md` on gates that cannot observe their own
   failure mode).
4. Assert a block feature still applies after the sequence — a list, say — since that is the
   second half of what the author lost.

## Why it surfaced now

The margin-editor slice did not create this defect and did not touch the code that causes it. It
removed the luck that hid it: a comment composer is **born empty**, so Backspace-on-empty is a
natural first keystroke. The main document usually has content standing in the way, which is why
years of use never hit it.

---

## Where the implementation belongs (established 2026-08-07, by attempting it)

**Not in `@zettel/editor`.** The repair must MINT a block. `MountHandle` exposes no allocator,
and `dispatch` takes caller-minted ops — so repairing from that layer means standing up a
**second allocator under one agent**, which is the exact collision hazard
`tools/newsprint/web/writes.ts` exists to prevent (it fails as a duplicate-id generator with a
latency fuse, not loudly). An attempt was made and reverted rather than shipped.

**It belongs where the session allocator already lives:** `createTxnLoop`
(`packages/editor-core/src/txn-loop.ts:252`), which owns `alloc`, or `mount`
(`packages/view-dom/src/mount.ts`), which owns the loop. The repair should run:

- at mount, since a seed can arrive blockless (a peer tombstoned the last block), and
- after every commit, since that is how the backspace produces the state.

It must be an ordinary transaction through the normal commit/history/render path — undoable,
and visible to every `onCommit` listener. Never a silent mutation.

## The red-first specification exists

`packages/editor/src/empty-document.test.ts` — five tests, currently `describe.skip` with the
reason attached, because they must eventually PASS (so `.fails` would assert the wrong thing).
They were confirmed RED before being quarantined: `expected [] to have a length of 1`.

**Note the instrument choice.** They mount a document that already has zero blocks rather than
driving a backspace, because **jsdom does not perform `deleteContentBackward`** — it dispatches
the event and changes nothing, so a backspace test there passes while the defect stands. The
GESTURE needs a real-Chromium gate; the INVARIANT is what these five hold. Un-skip them when the
implementation lands, and add the browser gate beside them.

---

## CORRECTION 2026-08-07: the trigger, established by driving the live surface

The sequence recorded earlier in this document was **wrong**. Confirmed by hand against
`test.zettel` at the running surface:

**Type content into the doc, select-all, then ONE Backspace.**

The *content* is the load-bearing part. A select-all over an already-empty doc covers nothing,
the marker survives, and the defect does not appear — which is how two earlier fixtures tested a
different thing and produced a "the block survives" reading. Neither "two backspaces" nor
"backspace on empty" is the trigger on the main editor.

Live DOM immediately after, with all four reported symptoms in one state:

```
innerHTML:    <div id="editor" contenteditable="true">- dwqdqw</div>
ownedBlocks:  0        (no element carries data-z)
bulletMade:   false    ("- " never converts -- input rules find no block span)
toolbarOpen:  false    (selection is real, "dwqd", but selectionOffsets owns no range)
```

Symptoms 2–4 are **consequences of the zero-block state**, not separate defects.

## Status of the attempted fix: INSUFFICIENT

`createTxnLoop` now repairs a blockless doc at construction, after every commit, and after
`setDoc` (see the loop's own doc comment). That holds the invariant at the **model** layer — five
unit gates green, confirmed red first.

**It does not fix either browser case.** The composer e2e fails identically with the repair
enabled and disabled. So the delete that empties the doc is not reaching `commit`, and the repair
never runs. The remaining question is narrow and checkable: **which seam does a select-all-range
delete take, and why does it bypass `commit`?** Candidates are mount's own backspace keydown
handler (`packages/view-dom/src/mount.ts:2342`) and the `beforeinput` range-delete path.

## Gate status

- `packages/editor/src/empty-document.test.ts` — 5 green, the invariant at the model layer.
- `tools/newsprint/e2e/empty-document.e2e.ts`, composer half — **RED**, and correctly so: a live
  defect with no fix.
- `tools/newsprint/e2e/empty-document.e2e.ts`, main-editor half — **does not discriminate**
  (passes with the repair disabled). Marked in the file. The gesture reproduces by hand but this
  fixture does not reach it; do not read its green as proof.

---

## The measurement that relocates the fix (2026-08-07, live surface)

In the broken state, with a real keystroke and the record read straight from the butler:

```
DOM:                - dwqdqwZZmarker     the text is on screen
recordHasZZmarker:  false                the record does not have it
txnCount:           28  (unchanged)      NO transaction was committed at all
```

**Typing in the broken state commits nothing.** Not a wrong transaction — *zero*. The input
pipeline bails before reaching `commit`, because `planEdit`/`resolveRange` cannot map a DOM point
to a model offset when no block owns that position.

### Why the attempted fix cannot work where it is

`createTxnLoop`'s repair runs *inside* `commit`, after `setDoc`, and at construction. In the
broken state none of those are reached again: the surface is past the last commit it will ever
make, and every subsequent keystroke dies upstream. A repair that waits for a commit waits
forever.

### Where it has to go instead

The repair must run at a point that does **not** depend on the input pipeline succeeding:

1. **At the moment the emptying delete commits** — the last instant the pipeline still works. The
   delete IS a real transaction, so `commit` does see it; the repair should fire on that
   transition (blocks > 0 → blocks == 0) rather than waiting for the next commit. **Check this
   first**: if the emptying delete reaches `commit`, the existing repair is one ordering fix away
   from working, not a wrong design.
2. **Or in the render seam**, where mount already holds the loop: a projection with zero body
   blocks asks the loop to mint one before reconciling. Mount owns the loop, so the allocator is
   in reach without standing up a second one.

Option 1 is the smaller change and the one to test first. The open question is whether the
select-all delete reaches `commit` at all — the same question the composer's still-red gate is
asking.
