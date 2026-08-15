// tools/newsprint/web/backlinks-view.tsx
//
// A quiet foot under the document. READING FURNITURE, NOT A FOURTH PANE — the three-pane law
// (docs/superpowers/specs/2026-08-13-three-pane-chrome-design.md) stands, and backlinks are a
// reading of the corpus rather than a surface of their own.

export interface BacklinkRow {
  readonly record: string;
  readonly handle: string;
  readonly snippet: string;
}

export const BacklinksFoot = ({ backlinks }: { backlinks: readonly BacklinkRow[] }) => {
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
            <a href={`/${row.record}/`}>{row.record}</a>
            <span class="backlinks-foot-snippet">{row.snippet}</span>
          </li>
        ))}
      </ul>
    </footer>
  );
};
