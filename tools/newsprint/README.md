# @zettel-tools/newsprint

The generic newsprint editor surface: a doc-agnostic web client that loads any
Zettel record directory via the butler and mounts one continuous editor over
it, without the homepage-specific chrome, publish pipeline, or golden gate
that `tools/homepage/` carries. It exists so any record — not just
`site/homepage.zettel/` — can be opened and collaboratively edited through the
same sneakernet protocol (`docs/sneakernet-collab.md`). This package starts
as a scaffold copied from `tools/homepage/web/`; the real surface (main.ts)
lands in a follow-up task.

## Running it

**There is no `pnpm dev` here, and the absence is the design.** This package
used to ship `web/serve.mjs`: a static server that bundled the page once and
then served `web/` forever, spawned per document by `zettel edit` alongside a
per-document butler. It held no connection to anything, so it could never
learn that its document had been closed or that its butler had died — it just
kept listening. Measured on one laptop before this was deleted: **55 orphaned
surface processes, the oldest ten days old.**

The page is now served by the same process that holds the records. One
`zettel serve` per person serves every `*.zettel` under the configured roots at
`/<name>/` — the editor page included, built from this package's own
`web/build.mjs` on the way up (see `tools/zettel-cli/src/serve-verb.ts`). So
the surface can no longer outlive its record server: they are the same process.

    zettel roots add <the folder your records live in>
    zettel serve                  # or: zettel edit <record>, which finds or starts one

`pnpm build` still exists and still does exactly what it says — it writes
`web/dist/bundle.js` by hand, which is useful when you want the bundle without
a server. `pnpm test` is the vitest suite; the browser gates are Playwright,
under `e2e/`, and they drive a real `zettel serve`.

`pnpm dev` is kept as a **refusal that names its replacement** rather than
removed outright: `npm ERR! Missing script: dev` teaches nothing to the reader
whose fingers already know that command.
