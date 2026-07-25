# Zettel — Publishing Runbook

*Prepared by the advisor session, July 2026. Decision record: hosting on GitHub at
`juliankrispel/zettel` (decided after weighing Codeberg — see "hedge" appendix); the 2019
iteration is preserved **inside** the repo as a branch, not renamed away. Nothing here
touches tracked files except where marked **[operator]** — those steps belong to a slice
boundary in the coding session.*

---

## Phase 0 — Preconditions (5 min, browser)

- [ ] Confirm you can still admin the old repo: https://github.com/juliankrispel/zettel
      (note its default branch — 2019 repos are usually `master`, not `main`).
- [ ] Confirm npm org access: https://www.npmjs.com/org/zettel (you own `@zettel`) and
      https://www.npmjs.com/package/zettel (you own the bare name, 0.0.1 from 2019-04-08).
- [ ] Decide nothing else. Site hosting/domain is a separate decision and does not block this.

## Phase 1 — Archive the 2019 iteration in place (browser or terminal)

The first Zettel stays in the record as a branch. GitHub UI path:

- [ ] Repo → Settings → General → "Default branch" → rename the default branch
      (`master` or `main`) to **`legacy-2019`**. GitHub retargets clones and open PRs automatically.

Or terminal (equivalent):

```sh
gh api -X POST repos/juliankrispel/zettel/branches/master/rename -f new_name=legacy-2019
# use .../branches/main/rename if the default branch is main
```

## Phase 2 — Push the new history (terminal, from /Users/juliankrispel/projects/zettel)

```sh
git remote add origin git@github.com:juliankrispel/zettel.git
git push -u origin main
gh repo edit juliankrispel/zettel --default-branch main
```

Notes:
- The 2019 and 2026 histories are unrelated lineages sharing one repo. That is intended;
  `legacy-2019` is an archive, never a merge candidate.
- Push from `main`, not `show-deleted` — land the in-flight slice first.

## Phase 3 — Dress the repo (2 min, terminal)

```sh
gh repo edit juliankrispel/zettel \
  --description "A continuous model for rich text. Documents remember." \
  --add-topic rich-text-editor --add-topic crdt --add-topic local-first \
  --add-topic collaborative-editing --add-topic contenteditable
```

- [ ] Set the repo homepage URL once the site has a home (Phase 5).

## Phase 4 — npm **[operator, slice boundary]**

- [ ] `repository`, `homepage`, `bugs` fields in each `package.json`
      (`git+https://github.com/juliankrispel/zettel.git`) — tracked files, operator's commit.
- [ ] First publishes: `@zettel/editor` etc. with `npm publish --provenance --access public`
      (provenance links the package to the GitHub repo/CI — worth it from day one).
- [ ] Decide the fate of bare `zettel@0.0.1`: leave as historical marker (recommended;
      it is part of the provenance story) or publish the new meta-package over it later.
      Do not unpublish.

## Phase 5 — Site

- [ ] `site/index.html` links are already wired to `github.com/juliankrispel/zettel`
      ("the record"), `HANDOVER.md` ("the architecture"), `docs/lineage.md` (reference [4]).
      They 404 until Phase 2 completes — push before the site goes anywhere public.
- [ ] Hosting the site itself (GitHub Pages from `site/`, or a domain) — separate decision,
      nothing on the page assumes one.
- [ ] Homepage adoption commit (advisor-authored file, operator lands it):
      `site: adopt homepage (advisor-authored)`.

## Phase 6 — Verify (2 min)

- [ ] Click through, on the live page: "the record", "the architecture", reference [4],
      the three reference links ([1] DOI, [2] Ink & Switch, [3] arXiv).
- [ ] `https://github.com/juliankrispel/zettel/tree/legacy-2019` shows the 2019 attempt.
- [ ] Repo front page shows the new README/HANDOVER, default branch `main`.

---

## Appendix — the Codeberg hedge (optional, any time)

A push mirror keeps a live copy on community-owned infrastructure at zero ongoing cost:
create the empty repo on Codeberg, then add a workflow that pushes on every commit to main
(or simply `git remote add codeberg ...` and push both). Decision was: not needed at launch,
door stays open.

## Post-launch idea — serve the homepage as a Zettel document (decided worth keeping, 2026-07-23)

The launch-week artifact where the artifact is the argument: the homepage itself becomes a
Zettel document, rendered as a reading, with a quiet toggle that flips the page into
**showDeleted** — every sentence cut during its 27 advisor/editor revisions struck through
in its deleter's colour. § 12 says "watch it being built"; this is that sentence, literal.

- Pieces required, all on the existing roadmap: `serialize`/`deserialize` (shipped, Probe 1),
  showDeleted projection (in flight), read-only render panel (sanctioned demo form),
  island types for the listings/figures/tables (registry slice underway), ranged annotations
  for the glosses (mark family).
- Construction: replay the homepage's revision history (v1 → current) as transactions —
  diff each revision, emit splice/mark ops. Attribution is honestly coarse: one agent per
  revision ("advisor", "julian"); that grain suits the story.
- Side benefit noted during editing: the advisor's own string-replace/renumbering failures
  while iterating the page (dropped figure, renamed-string edit misses, § renumber cascade)
  are a first-hand catalogue of the offset/content-addressing failure family — usable in
  lineage.md or a launch post ("we hit every failure § 0 lists, building the page that lists them").

## Post-launch idea — zettel.fail (decided worth keeping, 2026-07-23)

Register the domain (~$50, seen available). The failure catalogue, in the homepage register:
- **v0:** our own war stories (seat-number bug, the toggle war-story, capping-the-harness,
  the Slate normalization-ceiling story) rendered as pages — content already exists in
  `docs/war-stories.md`.
- **v1:** collect the field's war stories by PR — anyone's production-editor failure, edited
  into the house diagnosis style (named, dated, model-level cause identified), contributor
  attributed. The genre is rich and undocumented; the readership is exactly Zettel's audience.
- **v2 (the ladder's far rung):** submissions + annotations through Zettel itself — OAuth-bound
  identities, comment threads per story. The first community-contributed Zettel corpus is the
  literature of what the record was built to prevent.

## Standing checklist reminders (from earlier sessions)

- Status § 11 maintenance is a slice-completion item: "does this change § 11 / the board,
  or add a Table 1 row?" (The `show-deleted` slice in flight will move a board card from
  Next to Built when it lands.)
- `docs/devx-api-brief.md` and `site/index.html` remain untracked advisor files awaiting
  operator adoption as docs-only commits.
