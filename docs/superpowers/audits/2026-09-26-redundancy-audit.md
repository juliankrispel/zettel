# Redundancy audit — Colophon / zettel, 2026-09-26

Advisor (`advisor/claude`), at Julian's request, measured against the working tree at `74a8a39a` on
the primary checkout. Numbers are counts from the tree, not estimates; each finding names the paths it
was read from. Nothing here is a change — every retirement below is a row for the board and a merge for
Julian.

## The two premises, and what each one implies

**1. Records are app-held, not folders in a git repo.** File-backed custody, roots, the `*.zettel`
folders committed under `docs/` and `site/`, the records-in-git rules, and the unsigned regime that only
`zettel init` produces are all downstream of the old premise.

**2. The CLI is only used inside our shell.** The desktop app invokes exactly one verb — `zettel serve
--no-browser` (`apps/desktop/src/butler.rs:178, 436`). Agents act through the MCP door, which imports the
act modules directly (`mcp-tools.ts`, `mcp-edits.ts`, `mcp-blocks.ts`) and never spawns a verb. So the
human/agent CLI surface — argument parsing, printed output, help, the characterization goldens of that
output — has no caller left except tests of itself. `CLAUDE.md` still declares the verb set "frozen as
the stable automation API"; premise 2 supersedes that sentence and the sentence needs Julian's edit.

## Size of the tree

| area | src lines | test lines |
|---|---:|---:|
| `tools/newsprint` (web: classic + shell + zoom + e2e) | 39,052 | 63,766 |
| `tools/zettel-cli` | 22,740 | 41,991 |
| `packages/view-dom` | 8,673 | 22,181 |
| `packages/model` | 4,814 | 5,969 |
| `tools/butler` | 4,406 | 7,361 |
| `packages/collaboration` | 4,334 | 6,181 |
| `packages/fuzz` | 3,594 | 6,562 |
| `packages/marginalia` | 3,204 | 4,673 |
| `packages/projection` | 2,802 | 2,923 |
| `apps/desktop` (Rust) | 4,205 | (in `tests.rs`, 1,212) |
| `docs/` | 3,326 files, 31 MB — of which ~2,800 files are `*.zettel` transaction folders |

There is no CI: `.github/workflows` does not exist. Every number below is verified by hand or not at all
(row 176).

## Findings, largest first

### A. Three reading surfaces are served; the app uses one

`tools/butler/src/serve.ts:1763` chooses between `index.html` (classic, at `/<r>/legacy/`),
`.shell/index.html` (the pre-zoom shell, at `/<r>/`), and `.shell/zoom/index.html` (zoom, at
`/<r>/zoom/`). The app's front door links only to zoom (`tools/butler/src/front-door.ts:63`,
`READING_PAGE = "/zoom/"`); the desktop host's rename migration assumes zoom paths
(`.shell/desktop-host.ts:22`). Nothing a person can click reaches the other two.

Import reachability from the three entry points (`web/build.mjs:20-22`), computed over the tree:

| surface | modules reachable only from it | src lines | unit-test lines | e2e files (lines) |
|---|---:|---:|---:|---:|
| classic `web/main.ts` | 33 (`pane*`, `attention-panel`, `changes-pane`, `composer*`, `left-pane-shell`, `question-other`, `reactions*`, `table-*`, `turn-editor`, `image-*`, …) | 10,177 | ~12,193 | 28 (6,871) — `harness.ts:401` makes `s.url` the **legacy** page; 116 `goto(s.url)` calls |
| `.shell/main.ts` (non-zoom) | 8 (`block-menu`, `changes`, `margin`, `margin/view`, `minimap`, `suggestions`, `toolbar`, `main`) | 3,348 | ~3,669 | 17 (2,545) |
| zoom | current | — | — | 18 (6,991) |
| shared `web/*` used by shell/zoom | 70 modules | 12,994 | stays | — |

**What it means:** roughly 13,500 source lines and 25,000 test lines — nearly half of newsprint's e2e
coverage — exercise pages nobody opens. The flip (row 112: "close the walk before the flip") has
happened in practice and not on paper.

**Action:** land the flip as a ruling (row 112 closes or is re-scoped), then one slice: delete the
classic and non-zoom entries, their 41 modules and unit tests; move every e2e scene that covers behaviour
zoom still has (editor mount, islands, images, lists, quotes — `packages/view-dom/e2e` is untouched, it
runs on `playground.html`) to zoom URLs, and delete scenes that test chrome zoom does not have (panes,
attention panel, navigator). The receipt lists each e2e file as *moved* or *retired* with a reason.
Nothing in `packages/` changes.

### B. The staff view is already retired by ruling and still shipped

`.shell/staff.html`, `staff.ts`, `staff-model.ts`, `staff.css`, served at `/.staff/`
(`serve.ts:1406-1411`), linked from the old shelf (`.shell/shelf.ts:73`). Rows 158 and 159 retired the
separate staff view (discs popover; hiring by addressing; "agents" as the word); row 114 ("staff pages in
the zoom shell") is unlanded and is itself superseded by 159. Retire with A.

### C. Two doors for agents: the runner-dispatch machinery and `zettel_wait`

`tools/zettel-cli/src/watch/*`, `attend.ts`, `dispatch.ts`, `runners-config.ts`, `staff-hire.ts`,
`staff-records.ts`, `staff-verb.ts`, `notebooks.ts`, `mention-hire.ts`, `wake-context.ts`,
`codex-app-server.ts`: **3,009 src lines, 4,140 test lines.** This is the in-app runner: a mention wakes
a spawned session under a runner's argv. `zettel_wait` (row 149) plus BYO agents (row 160) is the other
door, and the seats popover (row 159, amended: no default runner) is the only hiring surface.

**Decided 2026-09-26 (row 180): in-app runners, staff and notebooks go; BYO agents only.** The paragraph below is kept as the reasoning that preceded the decision. If in-app runners remain an option beside BYO, this stays and
is renamed staff→agents in code as well as UI. If BYO is the direction, most of this shrinks to
`zettel_wait` plus "introduce", and `dispatch.ts`'s refusal vocabulary (`no runner`, `no grant`,
`listening`) moves to the wait door. Either way `staff-verb.ts` (the CLI verb) goes under D.

### D. The CLI's human surface has no caller

`index.ts` (2,238 lines), `help.ts` (876), `args.ts` (264): **3,378 lines** of verb parsing and printed
output. Verbs dispatched today: answer append archive attend bootstrap comment edit find image init links
mark post react read relay remove reply resolve retract revise roots rule seat serve sessions settle
staff stat unarchive watch (+ mcp). Row 162 ruled: acts through MCP only; the CLI keeps run / maintain /
bootstrap / read.

Tests of that surface — `char-*` characterization goldens (12 files), `characterization-harness`,
`help*`, `cli`, `args`, `init*`, `seat-verb`, `sessions-verb`, `roots*`, `bootstrap`, `serve-install`,
`discovery`, `paths`, `staff-verb`, `links-verb`, `archive-verb`, `mark-verb`: **5,555 lines.** 76 of
209 CLI test files spawn the binary; 124 call modules.

**Action:** keep `serve`, `mcp`, `read`, `relay`, `bootstrap`, `version`; retire the act verbs and their
goldens; tests that spawned an act verb call the module or the MCP tool in-process (the door-provenance
and doors-converge tests already do this). The law's sentence changes from "Store or CLI" to "Store or
the MCP door", and `CLAUDE.md`'s "frozen verb set" paragraph is rewritten by Julian, not deleted by an
operator. The act modules themselves (`append.ts`, `edit.ts`, …) stay — they are what MCP imports.

### E. The unsigned regime exists to serve records the app no longer makes

Only `zettel init` writes `tv: 0` (row 172). Fifty branches in `packages/*/src` and `tools/*/src` test
for the unsigned kind. Every `*.zettel` folder in this repo is unsigned: `docs/roadmap.zettel` (408 txns),
`docs/margin.zettel` (474), `docs/replying-to-alex.zettel` (993 files), `docs/newsprint-lifetime.zettel`
(605), `site/homepage.zettel` (196), root `shelf.zettel` (68), and a dozen smaller ones — ~2,800 files,
~25 MB of the 31 MB `docs/`.

They are not dead: `packages/fuzz/src/op-corpus.ts`, `keypress-scaling.test.ts`,
`projector-fallback.test.ts`, `scripts/docat-equivalence.test.ts` and several newsprint tests read them
as real editing traces (the same role the crdt-benchmarks traces play elsewhere), and
`homepage-frozen.test.ts` pins the site record.

**Action, in two steps.** First, move the records that are corpora into `packages/fuzz/fixtures/corpora/`
(or a top-level `corpora/`) as frozen inputs, and either import the rest into the app as held, signed
records or delete them — Julian's call per record; `site/homepage.zettel` stays where the site build
expects it until the site has another source. Second, once `init` is gone with D, the unsigned reader
path is reachable only by fixtures; keep it exactly as long as a corpus needs it, then retire the fifty
branches in one slice with the corpora re-signed through the custody door.

### F. Host lifecycle: two ways to keep a server alive, two ways to find it

`serve-install.ts` installs `zettel serve` under launchd (`serve-install.ts:10-16`); row 156 makes the
app the host — Login Item, host outlives the window. Retire `serve-install` with the menu-bar slice.
`ensure-server.ts` / `discovery.ts` / `server-address.ts` let a CLI verb find or start a server; the
`zettel mcp` stdio shim (row 156) still needs *discovery* (which port the app is on) and never
*ensure* (it must not start a second host). Keep discovery, retire ensure-server when D lands.

`tools/homepage/` contains only `web/dist` and `node_modules` — no source. `site/index.html` is the
site. Delete the package.

### G. Leftovers in the tree

`_to_delete/` (30 files, 2.0 MB — already named for it); `prototypes/` (7 files); `evals/` (4);
`runs/` (empty); `e2e-triage-report.md` and `HANDOVER.md` at the root (move under `docs/` or delete);
`vitest.config.d.ts` and `vitest.config.js` committed beside `vitest.config.ts` (compiler output);
`packages/island-gloss` (empty); `packages/test-islands` (37 lines) and `packages/text-diff` (97 lines)
as packages of their own — fold into `projection`; `tools/newsprint/web/.shell/zoom/SUGGEST-REPORT.md`
(a report inside a source directory). One sweep, one commit, nothing to judge.

### H. Compatibility paths for records that no longer exist

`zettel_read format:"text"` is described in its own tool text as "the legacy presentation" (row 165 made
JSON canonical); `char-revise-legacy`, `reading-token-upgrade`, `reply-branches-compat`,
`older-build-quarantine` test compat with older record shapes. With records app-held and the user count
what it is, set a floor: records older than the floor are re-read once through the current build, and
compat below it is deleted. A row, with the floor named by Julian.

### I. Roots and file-backed custody

`roots.ts` ("where your documents are"), the `roots` verb, `seats.json`, and file-backed custody remain
the developer's door to records on disk (the operators' worktree seats, receipts, this repo's own
records). Premise 1 says "mostly": keep file-backed custody, but it is no longer the default anything —
`custody.ts` already keys the app's records under `held/` (`custody.ts:74`). Nothing to remove yet;
noted so nobody builds new features on the file-backed path.

## What not to touch

`packages/fuzz` (the convergence oracle and benches), `packages/view-dom` and its e2e (the editor
itself, on `playground.html`), `packages/collaboration`, `packages/model`, the relay and sync code
(`relay-*`, `sync-*`), `tools/butler` beyond the two dead routes in A and B, and the desktop app.

## Order

1. A + B — the flip on paper, then one slice retiring classic, non-zoom shell and staff view, with the
   e2e migration receipt. Largest, and the lowest risk once the flip is a ruling.
2. G — the sweep. An afternoon.
3. D — CLI act verbs and their goldens; law sentence; `CLAUDE.md` edit (Julian).
4. E step one — corpora moved, records imported or deleted (Julian decides per record).
5. F — with row 156.
6. C — the runner decision, which is a design question and gates nothing above.
7. E step two and H — when the floor is named.

## Numbers in one place

| retire | src lines | test lines |
|---|---:|---:|
| A classic page | 10,177 | ~12,193 unit + 6,871 e2e |
| A non-zoom shell | 3,348 | ~3,669 unit + 2,545 e2e |
| B staff view | (in the above) | — |
| D CLI verb surface | 3,378 | 5,555 |
| C runner machinery (decision) | 3,009 | 4,140 |
| F/G homepage pkg, leftovers, tiny packages | small | — |
| E `*.zettel` folders in git | ~2,800 files, ~25 MB | corpora kept |
| **total if all land** | **~20,000** | **~35,000** |

Against 128,000 source and 165,000 test lines in the tree, that is about a sixth of the code and a
fifth of the tests, none of it on the path a person or an agent uses today.

## Amendment, 2026-09-27 — two corrections to §G, and a stale ordering

Verified against `f21b9ab7` while picking up the first slice. The findings above hold; the **order**
and **§G's framing** do not.

**The order is stale.** §C was filed at position 6 as "a decision, not a deletion" — and was decided
the same day by board row 180 (BYO agents; no in-app runners, staff or notebooks), which names every
file. §A's gate was never row 112 (landed 2026-09-11) but the flip *sentence*, ruled by Julian
2026-09-27 as board row 181. Measured working order today: **C → A → G → D → E₁ → F → E₂/H.** C is
first because it is the only item both decided and collision-free: of 28 unmerged branches, **zero**
touch any of §C's paths, while §A collides with four (`cc/butler-legibility`,
`cc/staff-record-aggregates`, `codex/ponytail-audit-cleanup`, `reply-block-types`).

**§G is smaller than it reads.** Six of its thirteen targets cost nothing to remove and reduce the
repository by nothing, because they are not in it: `_to_delete/` (30 files), `vitest.config.d.ts`,
`vitest.config.js`, `packages/island-gloss`, `tools/homepage` (2 files) are **untracked**, and `runs/`
is **empty**. That is an `rm`, not a commit. Tracked and genuinely a sweep: `prototypes/` (7),
`evals/` (4), `e2e-triage-report.md`, `SUGGEST-REPORT.md`. `HANDOVER.md` is **not** a sweep item —
`CLAUDE.md` opens by pointing at it for architecture, so moving or deleting it is Julian's edit.

**`text-diff` and `test-islands` are not §G items at all.** §G calls itself "one sweep, one commit,
nothing to judge," but folding these two into `projection` changes the dependency graph of three
packages **this audit's own "What not to touch" section names**. Importers counted in-tree:
`text-diff` is imported by `packages/collaboration` (`client-core.ts`), `packages/marginalia`
(`rewrite.ts`, `proposals.ts`), `packages/view-dom` (`invert.ts`), `tools/newsprint`
(`changes.ts`, `suggestion-diff.ts`) and `tools/zettel-cli` (`mcp-edits.ts`, `structured-writes.ts`);
`test-islands` is imported across ~12 `view-dom` test files plus `packages/model`,
`packages/island-figure` and `packages/markdown`. Either fold is a refactor with a review and its own
row, not an afternoon's tidying. Filed here so the sweep does not smuggle one in.

**"What not to touch → the desktop app" is amended: the hiring door in `apps/desktop` goes with §C.**
Ruled by Julian on 2026-09-27, asked while Task 4 of the retire-runners plan was in hand. The two
lines could not both hold: §C retires `zettel staff`, and `apps/desktop/src/main.rs:495` shelled out
to `zettel staff hire`. **Nothing would have caught that** — the sub-command was a string in a
`Vec<&str>`, so the app compiles, ships, and fails only when somebody presses Hire. A retired verb
behind a live button is worse than touching the desktop app, so `request_hire`, `run_hire`,
`request_mention_hire` and `open_hire` were removed with Task 4, together with their `invoke_handler`
and `build.rs` registrations, their two autogenerated permission files, the `allow-request-hire` /
`allow-request-mention-hire` grants in `capabilities/desktop-titlebar.json`, and the `hiring`
AtomicBool that nothing could set any more (its only reader was the update guard in `updates.rs`).
The rest of the section stands: nothing else in the desktop app is this slice's business. The
newsprint callers (`desktop-host.ts:136`, `zoom/conversation/hire.ts:107` and their two tests, plus
`e2e/shell-zoom-staff.e2e.ts:151`) are Task 6's and were deliberately left alone.
