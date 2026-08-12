# `zettel image` cannot place a picture, and eats the flag that would

**Found:** 2026-08-12, while writing `docs/newsprint-lifetime.zettel` — the three figures in
that document sit collected at the bottom under a "The pictures" heading, referenced by number,
because there was no way to put them beside the paragraphs they explain.
**Status:** filed, NOT fixed. Measured against `main` at `86137e9`.
**Files:** `tools/zettel-cli/src/image.ts:15`, `tools/zettel-cli/src/index.ts:1209`

Filed here so it stops living in a decision record about newsprint's lifetime, where the writer
happened to be standing when they hit it.

## The defect, in three parts

All three are in the same fifteen lines, and all three are the same species: **the CLI knows
something about grain that it never tells the person typing.**

### 1. `image` can only append to the end

`cmdAppend` already takes placement — `{ before, after, message }` — and `image` calls it with
placement omitted:

```ts
// tools/zettel-cli/src/image.ts:15
cmdAppend(dir, `![${alt || basename(source)}](${relative})`, seat, { message });
```

So a figure can only ever land at the end of the document. The capability is one argument away
from the call that already happens.

### 2. It prints the block handle but never the asset path

`relative` is computed on the line above and thrown away:

```ts
const relative = `assets/${hash}${ext}`;
```

Nothing prints it. `append --after` *does* accept a markdown image, so a figure **can** be placed
— but only by someone who already knows the hash, and `image` is the only thing that knows it.

That is why placing one figure in the newsprint record took four steps: import with `image`, read
the hash back out of `assets/` by hand, re-add with `append --after`, then `remove` the first
block. It also explains the orphaned PNG now sitting in that record's `assets/` — content-addressed
assets are not collected, so the abandoned first block's bytes stay on disk forever.

### 3. `--after` is not refused. It is silently written into the alt text.

This is the part worth the filing. There **is** a guard:

```ts
// tools/zettel-cli/src/index.ts:1057
if ((APPEND_BEFORE !== null || APPEND_AFTER !== null) && verb !== "append") {
  throw new Error(`zettel: --before/--after belong to append, not ${verb ?? "this command"}`);
}
```

It fires only while the flag is still parsed as a flag. Once the file path is consumed, the rest
of the line is alt text *verbatim* — `text(1)` is `rest.slice(1).join(" ")` — so the flag becomes
prose and the guard never sees it. Position decides whether you get an error or a corrupted record:

```
$ zettel image --after 1.cHJvYmU r.zettel dot.png "A diagram"
zettel: zettel: --before/--after belong to append, not image     # refused, rc=1

$ zettel image r.zettel --after 1.cHJvYmU dot.png "A diagram"
zettel: zettel: --before/--after belong to append, not image     # refused, rc=1

$ zettel image r.zettel dot.png --after 1.cHJvYmU "A diagram"    # the natural spelling
appended 1 block as probe  txn=probe.18-20.json
  block=18.cHJvYmU                                               # rc=0
```

(The doubled `zettel: zettel:` is real, and its own small defect: the thrown message already
carries the prefix and the top-level handler adds a second.)

What that last one wrote:

```
![--after 1.cHJvYmU A diagram](assets/ebf4f635…9d2a.png)
```

The flag is now the picture's alt text — the accessible description, the thing that carries the
argument for a reader who cannot see the image — and the command reported success.

The verbatim tail is **correct** for a prose verb, and this house has closed this exact class once
already. `revise --help` says it out loud: *"an option immediately after the handle refuses instead
of becoming replacement prose."* `image` never learned it.

## Repro

From any directory, with a real PNG at `dot.png`:

```
zettel init r.zettel --agent probe
zettel --agent probe append r.zettel "Alpha paragraph."
zettel --agent probe image r.zettel dot.png --after 1.cHJvYmU "A diagram"; echo "rc=$?"
zettel read r.zettel --markdown
```

Expected: a refusal naming the verb that takes placement. Actual: `rc=0` and a figure at the end
of the document whose alt text is `--after 1.cHJvYmU A diagram`.

## The fix, in the order I would take it

1. **Refuse the eaten flag.** Cheapest, and it is the one that currently corrupts a record while
   reporting success. Same shape as the guard `revise` already carries.
2. **Print the asset path** in `image`'s receipt alongside the block handle. One line, and it turns
   the four-step placement dance into two steps that a person can actually discover.
3. **Pass placement through.** `image --before/--after`, forwarded to the `cmdAppend` options that
   are already there, and drop `image` from the exclusion at `index.ts:1057`. This is the real fix;
   1 and 2 are worth having even if it lands, because 1 guards the *next* flag `image` lacks.

## Not in scope, and why

Two neighbouring claims travelled with this one in the newsprint record and are **not** filed here,
because both were re-measured on 2026-08-12 and neither survived:

- *"`revise` refuses list items outright."* Closed by the containment fix the same day. A contained
  list item now revises in place when the replacement is passed as plain text, and the refusal names
  that spelling. Owned by `docs/revise-containment.zettel`.
- *"A figure sharing a block with anything else vanishes from `read --markdown`, silently."* Does not
  reproduce. The record has 3 live figures and exports 3; the skip report accurately names the 2
  comment threads and 7 unrepresentable marks it drops. The 4-assets-to-3-figures gap that looked
  like a silent drop is the orphan from part 2 above, not lost content.
