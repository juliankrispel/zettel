// tools/newsprint/web/backlinks-view.tsx
//
// A quiet foot under the document. READING FURNITURE, NOT A FOURTH PANE — the three-pane law
// (docs/superpowers/specs/2026-08-13-three-pane-chrome-design.md) stands, and backlinks are a
// reading of the corpus rather than a surface of their own.

import { hrefFor } from "./documents-pane.tsx";

export interface BacklinkRow {
  readonly record: string;
  readonly handle: string;
  readonly snippet: string;
}

/**
 * `search` IS NOT OPTIONAL, and that is the fix rather than an accident of typing.
 *
 * This foot shipped with `` href={`/${row.record}/`} `` — verbatim the template `hrefFor`'s own
 * doc comment forbids, in the branch that exported `hrefFor` so that every link on this surface
 * would agree by construction. Three things were wrong with it at once, and `hrefFor` closes all
 * three: it dropped `location.search`, so every "Referenced by" link landed on this page's own
 * `missing ?as= parameter` refusal; it never escaped a name; and a record named by its absolute
 * path (`candidatesFor`'s last-resort candidate) produced `//Users/j/margin/` — a protocol-
 * relative URL naming `Users` as the HOST, i.e. a link off this machine entirely.
 *
 * Required rather than defaulted because a defaulted `""` would restore exactly the first of
 * those, silently, at whichever call site forgot.
 */
export const BacklinksFoot = ({ backlinks, search }: { backlinks: readonly BacklinkRow[]; search: string }) => {
  // Nothing to say, so nothing is said. An empty "Referenced by" heading is a claim that the
  // question was asked and answered emptily, which reads as absence of citations rather than
  // absence of display.
  if (backlinks.length === 0) return null;
  return (
    <footer class="backlinks-foot">
      <h2 class="backlinks-foot-title">Referenced by</h2>
      <ul>
        {backlinks.map((row) => (
          <li key={`${row.record}:${row.handle}`}>
            <a href={hrefFor(row.record, search)}>{row.record}</a>
            <span class="backlinks-foot-snippet">{row.snippet}</span>
          </li>
        ))}
      </ul>
    </footer>
  );
};
