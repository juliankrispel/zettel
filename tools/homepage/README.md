# homepage — the homepage as a Zettel record

`site/index.html`'s **content** becomes a record; its **design** becomes a bespoke projection;
**publishing** becomes re-rendering. From adoption day, every edit to the homepage lives in the
record forever.

```sh
npm run extract           # site/index.html -> site/homepage.zettel/base.json + chrome.html
npm test                  # the golden gate + sub-gates + showDeleted + first-homepage-edit + publish
npm run publish-homepage  # integrate base+txns, render, write site/index.html (golden-gated)
```

## Pieces

- **`html.ts`** — zero-dep entity codec + the **golden normalizer** (protect `<pre>` interiors byte-exact, strip inter-tag whitespace, collapse runs, decode entities symmetrically). Each rule is a documented claim about which of the page's bytes are essential.
- **`inline.ts`** — the reusable heart: inline HTML ⇄ plain text + marks (gloss / xref-gloss / xref / cite / booklink / link / em / em.kind / fnref). Proven against **every paragraph** on the page.
- **`record.ts`** — the content blocks ⇄ a real ADR-015 `Doc` (markers + text + mark ops); figure/table-less by design (see the report).
- **`extract.ts`** — `index.html` → a record (content) + a chrome template (design, with content + derivation holes).
- **`render.ts`** — `renderHomepage(record, chrome, {showDeleted?})` → the page: fills content holes from the record, **derives** the section numbers + contents from the h2 blocks, and (with the flag) strikes tombstoned blocks with their deleter's agent.
- **`publish.ts`** — integrate `base.json` + `txns/**`, render, write `site/index.html`. Refuses to overwrite when the untouched extraction wouldn't reproduce the current file (never clobbers on a red gate).

## The golden gate

`renderHomepage(extract(index.html)) ≡ index.html` under the normalizer — the arbiter of done. Serve the record through the existing stack: `node ../butler/src/index.ts ../../site/homepage.zettel` + the web client / the CLI (they already take a directory).

See `docs/collab-proto-report.md` (Phase 3) for the content/chrome split, every normalization the gate needed, extraction stats, and what resisted the record (figure captions live in the drawing JS; tables have nested-HTML cells; §11's contents title diverges from its heading).
