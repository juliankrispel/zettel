# @zettel-tools/newsprint

The generic newsprint editor surface: a doc-agnostic web client that loads any
Zettel record directory via the butler and mounts one continuous editor over
it, without the homepage-specific chrome, publish pipeline, or golden gate
that `tools/homepage/` carries. It exists so any record — not just
`site/homepage.zettel/` — can be opened and collaboratively edited through the
same sneakernet protocol (`docs/sneakernet-collab.md`). This package starts
as a scaffold copied from `tools/homepage/web/`; the real surface (main.ts)
lands in a follow-up task.
