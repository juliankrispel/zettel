# New shell final slice — default Colophon plan

**Status:** proposed to `advisor/claude`. Branch `cc/shell-default`, worktree
`.worktrees/shell-default`. Plan commit only until the advisor rules; build may proceed after that,
but this branch merges **last**, after `cc/shell-instant` and `cc/changes-delta` are on `main` and
judged. Nothing merges without Julian saying so in so many words.

**Sources:** `docs/superpowers/specs/2026-09-03-new-shell-kickoff.md`, the complete parity spec
`docs/superpowers/specs/2026-09-02-quiet-chrome-audit.md`,
`tools/newsprint/web/.shell/boot.ts`, and the record/static routing in
`tools/butler/src/serve.ts`.

## Cut

- `/<record>/` serves the existing `.shell/` build.
- `/<record>/legacy/` serves the existing legacy build, including its record endpoints, record
  assets, and static files under the same relative paths it already requests.
- Any old `/<record>/.shell` or `/<record>/.shell/...` URL redirects permanently to the same URL
  with `/.shell` removed, preserving the query. No copy of either surface moves on disk.
- A seatless default page names the record and says: **“Reading as a seat is how Colophon works.
  Add `?as=<seat>` to this URL.”** It uses the neutral boot-status treatment, mounts nothing, opens
  no stream, and makes no fetch. Expected seatlessness is not rendered as an error.
- Shell-owned record links use `/<record>/?as=...`, never the retired `/.shell/` spelling.

No component behavior, model, reader, static-build shape, or protocol changes. The only production
files expected are `serve.ts`, shell boot/path plumbing, the shell shelf's URL builder, the kickoff
sentence, package version, and changelog.

## Task 1 — flip the router without moving files

**Modify:** `tools/butler/src/serve.ts` and its focused route tests.

Keep the existing `staticRoot`; change only how a resolved record's remainder maps into it:

1. `/` sends `.shell/index.html`; after record endpoints get first refusal, ordinary static
   fallthrough sends from `staticRoot/.shell`.
2. `/legacy` redirects to `/legacy/` with its query intact. `/legacy/` sends `index.html`; strip the
   `/legacy` prefix before handing relative `/doc`, `/txns`, `/txn`, `/events`, `/assets/...`, or a
   static path to the same existing record/static handlers. This one prefix mapping keeps the
   legacy application whole; do not enumerate its endpoints or assets.
3. `/.shell` and every `/.shell/...` suffix answer with one permanent redirect whose location is
   the suffix after `/.shell`, with `/` as the empty result and the query unchanged.
4. Keep record routes ahead of static files, so `/doc` cannot be shadowed by either build.

**Gates in `tools/butler/test/serves-the-page.test.ts`:**

- default HTML is byte-equal to `.shell/index.html`, and every relative shell reference answers
  with its browser MIME type;
- legacy HTML is byte-equal to `index.html`, its relative static references answer, and its
  relative `/doc` plus `/assets/...` aliases return the same record bytes as the unprefixed routes;
- slashless default and legacy redirects retain `?as=`;
- old `/.shell/` and `/.shell/staff.html` redirects are permanent, strip only that segment, and
  retain `?as=`;
- nested record names still resolve and `/doc` still wins over a same-named static file.

## Task 2 — teach shell boot its permanent address

**Modify:** `tools/newsprint/web/.shell/boot.ts` and `boot.test.ts`.

The page URL is already the record URL, so remove the terminal `/.shell/` check and subtraction.
Derive the routed name and display name before checking the seat. For a missing or blank `?as=`,
put the ruled sentence above in `#boot-status`, leave the record name visible, return `null`, and do
not call fetch, mount construction, storage, theme setup, or EventSource.

For seated boot, retain the existing transport, mount, refusal, and flush paths unchanged. The
record-hop marker should recognize a same-origin destination only when its decoded pathname names
one of the already-fetched shelf entries; this replaces the old `endsWith("/.shell/")` check without
guessing from an arbitrary path such as `/staff.html` or `/legacy/`.

**Gate:** the seatless unit scene asserts the exact record name and copy, neutral boot status,
zero fetches, zero mount construction, and zero EventSources. Existing mount/post/SSE/composition
tests move to default URLs and remain otherwise unchanged. The record-hop test uses two default
record URLs and proves Back still appears only for a real shell record hop.

## Task 3 — remove `/.shell/` from links and keep legacy gates on legacy

**Modify:** `tools/newsprint/web/.shell/shelf.ts`, its focused test, and Newsprint browser gates.

Delete the shelf's local shell-path parser and reuse `currentDocumentName`. Make its single
`shelfHref` builder return `/<encoded-record>/?as=<encoded-seat>`. Relative Staff and Summon links
need no code change: when their page is served at the default path, `./staff.html` and `./` already
resolve correctly.

Point shell-specific browser scenes at the default URL and update their URL assertions. Point the
shared legacy harness URL at `/<record>/legacy/?as=...`, so the existing legacy suite continues to
exercise that surface without per-test churn. Add one focused real-browser legacy scene only if the
route-level endpoint/static closure does not exercise a relative path the legacy boot actually
uses.

**Gate:** shelf rows and post-birth navigation expose no `/.shell/`; default route reaches an
editable shell; old `/.shell/` reaches that same page only through the permanent redirect; the
legacy harness reaches an editable legacy page at `/legacy/`.

## Task 4 — close the kickoff and announce Colophon

**Modify:** `docs/superpowers/specs/2026-09-03-new-shell-kickoff.md`,
`tools/zettel-cli/package.json`, and `tools/zettel-cli/CHANGELOG.md`.

Add this sentence to the kickoff in the implementation commit:

> With the default-flip commit, the standing transposed-gate ruling expires: screenshot judgment
> returns to literal pre-merge for every future shell slice.

After both dependency branches land and this branch is rebased onto their judged `main`, take the
next unused **minor** version: the meaning of an existing invocation changes, so the novelty rule
is decisive. The changelog says the new shell is now the default Colophon record surface, names
`/legacy/`, and records the permanent `/.shell/` redirect plus seatless ruled page.

## Verification and landing stop

Before trusting tests, replace missing or primary-pointing workspace package links so
`tools/newsprint/node_modules/@zettel/*` resolves inside `.worktrees/shell-default`.

Run the focused Butler page routes, shell boot/shelf/static tests, the shell browser files, one
representative legacy browser scene, Newsprint typecheck and full unit suite, CLI served-page,
version, package/build/install closure, then the full browser suite because its shared URL moves.
Report test counts and the exact two dependency commits used.

Build to a clean, committed branch and hold. Do not add a screenshot receipt under the expired
transposed ruling; literal pre-merge screenshot judgment applies to the next shell slice, not this
closing flip. Ask Julian explicitly before merging, and merge this branch only after
`cc/shell-instant` and `cc/changes-delta` are landed and judged.

## Advisor review targets

1. Confirm the `/legacy` prefix is stripped once and then fed to the existing record/static
   handlers, rather than copying endpoint and asset tables.
2. Confirm neutral `#boot-status` is the ruled seatless page and the exact copy above is final.
3. Confirm shelf URL plumbing is the only shell component file touched.
4. Confirm the next post-dependency minor version and literal-pre-merge sentence satisfy the
   closing ruling.

After this plan commit, stop for `advisor/claude`.
