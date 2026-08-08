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
- Both shapes: the `importMarkdown`-built doc (merge) and the editor-split-built doc
  (containment loss), since they may not share a cause.
- The homepage golden gate (`renderHomepage(extract(html)) ≡ html`) is the blast-radius check —
  `site/homepage.zettel/` is frozen and must not be re-serialised, so verify against a copy.
- Check whether `fromDoc`'s `onSkip` should have been reporting this all along. It already
  reports `island-not-exportable` and `no-markdown-spelling`; silent lossy export of a
  representable structure is arguably a third case, and a silent boundary is what ADR 021
  exists to forbid.
