# A multi-paragraph blockquote loses its paragraph break on export

**Found:** 2026-08-07, during the reply-block-types slice.
**Status:** filed, NOT fixed. Owner's ruling — this gets its own slice with its own red-first
gates, rather than riding in mid-slice on another ticket.
**Surface affected:** the DOCUMENT surface, not just replies. `fromDoc` is the path behind
`zettel read --markdown` and the homepage publish pipeline.

## The defect

A blockquote containing two paragraphs exports as one merged line. The paragraph break is
destroyed and the two paragraphs are joined with a double space.

```
INPUT   "> quoted\n>\n> more\n"
OUTPUT  "> quoted  more\n"
```

## Repro

Measured with this probe, run from the repo root. It is written as a deliberately-failing
assertion so the round-tripped value is printed rather than swallowed:

```ts
// packages/markdown/src/fromdoc-probe.test.ts  (temporary — delete after running)
import { test, expect } from "vitest";
import { fromDoc } from "./from-doc.js";
import { serialize } from "./serialize.js";
import { importMarkdown } from "../../../tools/md-import/src/import.ts";
import { deserialize } from "@zettel/model";

test("PROBE: multi-paragraph blockquote round trip", () => {
  const md = "> quoted\n>\n> more\n";
  const out = serialize(fromDoc(deserialize(importMarkdown(md, "probe"))));
  expect(JSON.stringify(out), "ROUND TRIP OUTPUT").toBe("__SHOW_ME__");
});
```

```
npx vitest run packages/markdown/src/fromdoc-probe.test.ts
AssertionError: ROUND TRIP OUTPUT: expected '"> quoted  more\n"' to be '__SHOW_ME__'
```

Note the probe must use **relative** imports (`./from-doc.js`), not `@zettel/markdown` — a
package cannot resolve itself by name, and the self-import fails with
`Cannot find package '@zettel/markdown'` before any assertion runs.

## A second, more severe shape — reported but NOT independently reproduced

The Task 9 implementer reported that the doc shape produced by the *editor's* Enter-split
block-context fold (`mount.ts:~2752`, which normalises a leaf quote into
`blockquote > paragraph, paragraph`) serialises as:

```
"> \n\nquoted\n\nmore\n"
```

— an **empty** blockquote followed by two orphaned paragraphs, with the quoted text having
fallen out of the quote entirely. That is materially worse than the merge above: the merge
loses a break, this loses the containment.

**This shape was not reproduced by the controller.** The probe above builds its doc through
`importMarkdown`, which evidently produces a different shape from the editor's split. Anyone
picking this up should construct the doc through the editor path before trusting either
number — the two shapes may have two different causes.

### REPRODUCED — and the two shapes are ONE cause seen from two sides (2026-08-07, Task 9b)

Task 9b built the doc through the editor path, as this section asked. Both numbers hold. The first
version of this section said "two causes, two packages" and named `tools/md-import`; **both claims
were wrong and are corrected below** — `tools/md-import/src/import.ts:97-100` is a pass-through
that faithfully emits whatever `parseMarkdown` hands it, and the two symptoms share a single root.

One probe, run in jsdom against a real mounted editor with no `capabilities` (today's fold):

| what | value |
|---|---|
| seed: `importMarkdown("> quoted")` | `blockquote "quoted"` — a LEAF quote |
| after Enter + typing "more" (the editor's fold) | `blockquote > paragraph "quoted", paragraph "more"` |
| `serialize(fromDoc(...))` of that | `"> \n\nquoted\n\nmore\n"` |
| reparsing that markdown | `blockquote` (empty), `paragraph "quoted"`, `paragraph "more"` — containment gone |
| `importMarkdown("> quoted\n>\n> more\n")` | `blockquote "quoted  more"` — **a LEAF quote, already merged** |
| `serialize(fromDoc(...))` of THAT | `"> quoted  more\n"` |

**THE ONE CAUSE: `Block`'s blockquote is leaf-only.** `packages/markdown/src/blocks.ts:15`
declares it `{ kind: "blockquote"; inline: Inline }` — no `children`. The markdown block
vocabulary simply **cannot represent a blockquote containing blocks**, so neither leg of the round
trip can carry one, and each leg loses it in its own way:

1. **On the way IN — the merge.** `packages/markdown/src/parse.ts:335-339` consumes every
   consecutive `>` line and joins them with `parts.join(" ").trim()` (`:338`) into ONE inline.
   That join is the double space. It is not a choice about whitespace; it is the only thing a
   leaf-only type permits. `tools/md-import/src/import.ts:97-100` is downstream of it and
   blameless — it calls `parseMarkdown` and faithfully emits the leaf it is handed. An earlier
   version of this section told a fix slice to gate md-import; that instruction was wrong.
2. **On the way OUT — the containment loss.** `from-doc.ts:140` emits the blockquote's OWN
   inline — empty, for a container quote, and unlike the `paragraph` case at `:129-138` there is
   no empty-drop, so it still writes `"> "` — and `:153` then pushes the quote's children
   through `blocksOf` as TOP-LEVEL blocks. That is exactly the reported
   `"> \n\nquoted\n\nmore\n"`: the container had nowhere to go.

So the severe shape is confirmed and the milder one is real, but they are ONE hole seen from two
sides. **Widening `Block`'s blockquote to carry `children` is the prerequisite for both fixes**:
gating either leg on its own cannot succeed, because there is no type in which a correct answer
could be expressed.

Neither is touched by Task 9b: the mount gate stops a REPLY surface building the container
shape, and changes nothing about either leg.

## Why it was not fixed when found

The reply-block-types slice was granting `blockquote` to the reply vocabulary, which made the
Enter-split fold reachable and surfaced this. Fixing `fromDoc` there would have meant a
shared-package change, mid-slice, to a defect that predates the slice and that affects a
surface the slice does not otherwise touch — landing without gates of its own on a path the
homepage publish pipeline depends on.

The slice instead closed the door (gating the fold's blockquote branches), which is sufficient
for replies and leaves this defect exactly where it already was.

## What a fix slice needs

- Red-first, at the record and at the serialiser: a `blockquote` holding two paragraphs must
  export as `> quoted\n>\n> more`, and must survive `md → record → md` unchanged.
- **First, the type**: widen `packages/markdown/src/blocks.ts`'s `blockquote` to carry `children`.
  Both symptoms are downstream of its leaf-only shape (see the reproduction above), and neither
  leg can be gated before there is a type for the right answer.
- Then both legs, in the ONE package: the merge at `packages/markdown/src/parse.ts:338`
  (`parts.join(" ")`) on the way IN, and the containment loss at `from-doc.ts:140`/`:153` on the
  way OUT. `tools/md-import` is a pass-through and needs no change.
- The homepage golden gate (`renderHomepage(extract(html)) ≡ html`) is the blast-radius check —
  `site/homepage.zettel/` is frozen and must not be re-serialised, so verify against a copy.
- Check whether `fromDoc`'s `onSkip` should have been reporting this all along. It already
  reports `island-not-exportable` and `no-markdown-spelling`; silent lossy export of a
  representable structure is arguably a third case, and a silent boundary is what ADR 021
  exists to forbid.
