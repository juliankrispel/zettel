// tools/newsprint/web/record-links.ts
//
// Record-link decorations. The reading's ONLY output is a class name — Decoration carries
// {from, to, className} and nothing else — which is exactly why this cannot touch the record.
// Hover text and click behaviour are an imperative adapter keyed off these classes; see
// record-links-adapter.ts.
import type { Doc } from "@zettel/model";
import type { Decoration } from "@zettel/projection";
import { CLASS_FOR, linksIn, outcomeFor } from "../../zettel-cli/src/links.ts";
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
 */
export const recordLinkDecorations = (doc: Doc, shelf: Shelf | null): readonly Decoration[] => {
  if (shelf === null) return [];
  const out: Decoration[] = [];
  for (const link of linksIn(doc)) {
    // Only body blocks carry a record range — a reply site has none by construction, because
    // replies are rendered by the pane rather than by this provider.
    if (link.site.kind !== "block") continue;
    out.push({
      block: link.site.block,
      from: link.site.from,
      to: link.site.to,
      className: CLASS_FOR[outcomeFor(shelf, link.name).kind],
    });
  }
  return out;
};
