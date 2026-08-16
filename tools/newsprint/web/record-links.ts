// tools/newsprint/web/record-links.ts
//
// Record-link decorations. The reading's ONLY output is a class name — Decoration carries
// {from, to, className} and nothing else — which is exactly why this cannot touch the record.
// Hover text and click behaviour are an imperative adapter keyed off these classes; see
// record-links-adapter.ts.
import type { Doc } from "@zettel/model";
import type { Decoration } from "@zettel/projection";
import { CLASS_FOR, linksInBlock, outcomeFor } from "../../zettel-cli/src/links.ts";
import { bodyReadings } from "../../zettel-cli/src/reading.ts";
import { shelve, type Shelf } from "../../zettel-cli/src/shelf-names.ts";

/** Build a Shelf from what `GET /` ships: one entry per document, carrying its path. */
export const shelfFromEntries = (entries: readonly { readonly path: string }[]): Shelf =>
  shelve(entries.map((entry) => entry.path));

/**
 * A NULL SHELF YIELDS NO DECORATIONS, deliberately, and it is not a fallback.
 *
 * A process that cannot see a shelf cannot tell a dangling name from a resolvable one, and
 * rendering "no record by this name" there would assert something nobody checked. On the served
 * path this never happens — `zettel edit` spawns `zettel serve`, which is serveRoots and always
 * holds a shelf — so this arm exists to make the shelf-less case UNCONSTRUCTIBLE rather than
 * wrong. Absence refuses; it never substitutes.
 *
 * THE BLOCK ENTRY POINT, NOT THE WHOLE-DOCUMENT ONE, AND THAT IS A PERFORMANCE DECISION.
 *
 * This is a decoration provider: mount re-reads it on every projection, which is every keystroke.
 * It used to call `linksIn(doc)`, whose second arm reads the margin — `readThreads(doc)`, which is
 * NOT memoized and which calls `materialize(doc)` — and then threw every reply site away on the
 * very next line, because a reply has no record range to decorate. Measured on
 * `docs/newsprint-lifetime.zettel` (598 txns): 68.4 ms per call, of which 68.4 ms was the margin
 * read nobody used. Per keystroke, against a `project` of 22.3 ms.
 *
 * `bodyReadings` is memoized on `(store, markOps)`, so the steady-state cost of the loop below is
 * the scan alone.
 *
 * STILL ONE SCANNER. `linksInBlock` is the same scanner `linksIn` runs over body blocks — this
 * chooses the entry point that answers the question actually being asked, rather than asking a
 * bigger question and discarding the difference. The CLI's sweep keeps calling `linksIn`, because
 * a citation in the margin IS a citation and inbound links must see it; what a decoration provider
 * cannot do is paint one.
 */
export const recordLinkDecorations = (doc: Doc, shelf: Shelf | null): readonly Decoration[] => {
  if (shelf === null) return [];
  const out: Decoration[] = [];
  for (const block of bodyReadings(doc)) {
    for (const link of linksInBlock(block)) {
      // A block site always carries a record range; the union is what makes that checkable, and
      // `linksInBlock` only ever emits this arm. Narrowing rather than asserting.
      if (link.site.kind !== "block") continue;
      out.push({
        block: link.site.block,
        from: link.site.from,
        to: link.site.to,
        className: CLASS_FOR[outcomeFor(shelf, link.name).kind],
      });
    }
  }
  return out;
};
