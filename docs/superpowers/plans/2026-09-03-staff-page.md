# Staff page — read-only slice-one plan

**Status:** for `advisor/claude` review before implementation. Branch `cc/staff-page`, worktree
`.worktrees/staff-page`. Do not merge without Julian's explicit word; version only in merge prep.

**Sources:** the Paper file **Colophon agents**, boards **The staff page**, **A run, live**, and the
binding fence **Staff — what slice one renders**; the merged supervisor and runner-config paths;
`docs/superpowers/specs/2026-09-03-agents-kickoff.md`; the shell token contract; and the unmerged
`cc/runner-resume-adapter` plan. The implementation must rebase after that adapter lands. Without
`RunnerEntry.resumeArgv`, the promised temperature cannot be derived honestly, so code stops.

## Cut and fence

Add one read-only staff snapshot and one static shell page. The page stores no roster and performs
no write: every refresh re-reads validated runner configuration, the supervisor's in-memory active
table, the append-only run ledger, and each record's identity fold.

The implementation is confined to:

- new `tools/newsprint/web/.shell/staff.html`, `staff.js`, `staff.css`, and `staff.test.ts`;
- new `tools/newsprint/e2e/shell-staff.e2e.ts`;
- the staff GET route and focused tests in Butler/CLI serve code, including the supervisor's
  existing `running()` projection;
- one `Staff` anchor beside `Activity` in the shelf overflow;
- the usual static-copy and CSS/package gate lines.

No POST, stop action, runner editor, new-agent control, grant control, brief/notebook column,
storage, service worker, dependency, new token, raw argv, or second roster. Owed state is omitted:
the current shelf-state wire answer is record/viewer-scoped and cannot name every agent owed
without inventing a second fold. If a later slice adds it, its only phrase is `waiting on you`,
with the existing synonym ban.

## One GET snapshot

Add `GET /.well-known/zettel/staff`. Every other method returns 405 before capability checks. A
generic Butler started without the injected reader answers 503, never an empty staff claim.

The wire shape is one snapshot so the client cannot join observations from different requests:

```json
{
  "runners": [
    {
      "seat": "cc/example",
      "machine": { "repos": ["/workspace/zettel"], "egress": "none" },
      "hasResumeArgv": true
    }
  ],
  "running": [
    {
      "seat": "cc/example",
      "pid": 123,
      "record": "notes",
      "started": "2026-09-03T12:00:00.000Z"
    }
  ],
  "runs": [],
  "records": [
    { "name": "notes", "signed": true, "granted": ["cc/example"] },
    { "name": "scratch", "signed": false }
  ]
}
```

- `runners` comes from a fresh `readRunnersChecked`, not the dispatch path's last-good cache.
  Expose only seat, declared machine policy, and `resumeArgv !== undefined`; never cold or resume
  argv.
- Extend the supervisor's existing `running()` reading with record and ISO start time. PID remains
  a reading, never a handle. The browser derives elapsed time from `started`.
- `runs` is the final 100 non-blank `agent-runs.jsonl` lines, parsed and returned in file order
  without renaming, formatting, or dropping fields. An absent ledger means no runs; an unreadable
  or malformed ledger refuses the snapshot instead of claiming an empty history.
- `records` uses the router's freshly walked shelf and the existing `classifyRecord` fold. Signed
  records expose sorted authorized seat names; unsigned records carry no synthetic grants. A
  malformed signed chain carries its fold reason instead of `granted: []`.

`serve.ts` owns only method/routing and passes its fresh shelf entries to one injected reader.
`serve-verb.ts` owns config paths, ledger bytes, supervisor memory, and the identity fold. No new
reader module or cache is warranted for this small local snapshot.

## Static staff surface

Serve the page at `/<current-record>/.shell/staff.html?as=<viewer>`. Keeping the current record in
the URL gives the otherwise-global page one honest Summon destination and lets the shelf add a
single relative `Staff` anchor beside `Activity`. Blank or absent `?as=` renders a refusal and
starts no fetch.

`staff.js` uses browser APIs only, validates the whole response at the trust boundary, writes data
with `textContent`, and refreshes the GET snapshot every five seconds while mounted. It renders one
card per runner entry:

- exact seat as the card name and address; no friendly alias exists in slice one's sources;
- `answers in minutes` iff `hasResumeArgv`, otherwise `fresh mind each time`;
- declared repo paths and egress exactly;
- current record and elapsed time when the supervisor names an active run;
- signed record grants, plus `unsigned — runner entry alone governs` for unsigned records;
- latest run and a native `<details>` history, preserving each row's `temperature`, `durationMs`,
  `code`, `signal`, `timedOut`, and `logDir` values verbatim.

`Summon` is a normal anchor back to `./?as=<viewer>#margin`. It navigates to the current record's
existing margin landmark, whose first record-scoped action is the existing compose door. It does
not prefill a mention, post, grant, or create another summon UI.

The board supplies layout, spacing, and hierarchy. `staff.css` uses existing `tokens.css` roles
only; interactive copy uses `--action` even where the older board paints brown, because the token
law reserves `--identity` for names. No raw hue, font family, font size/line-height token value, or
radius appears in the component stylesheet.

## Red-first gates

1. `tools/butler/test/agent-supervisor.test.ts` proves `running()` reports seat, PID, record, and
   start time while active and becomes empty on close.
2. A focused Butler staff-route test proves GET-only routing, method-before-capability 405, 503
   without a reader, fresh shelf entries passed to the reader, exact JSON pass-through, and no
   record bytes changed.
3. `tools/zettel-cli/test/serve-dispatch.test.ts` injects a fake child and redirected XDG state,
   then proves the real route hides argv, reports declared resume capability, active record/start,
   verbatim completed rows, signed grants, and the unsigned distinction. It also proves a bad
   runner config or ledger refuses rather than becoming empty.
4. `staff.test.ts` covers `?as=` refusal, hostile-data-safe rendering, promise derivation, machine
   declarations, active elapsed state, record grant wording, exact ledger fields/history, Summon's
   record-context URL, five-second refresh, and no fetch using a mutating method. Its source gate
   rejects New agent, Stop, brief, notebook, raw colors/faces/radii, obligation synonyms, and any
   storage API.
5. `shell-staff.e2e.ts` opens the real static page from the shelf overflow, renders unsigned and
   signed grant readings plus seeded ledger history, follows Summon to `#margin`, and compares
   runner config, ledger, and record transaction bytes before/after repeated reads. Focused CLI
   coverage owns the transient active-process case so the browser gate never leaks a child.
6. Extend the package/static manifest gate from `index.html` files to every shipped HTML file, and
   add `staff.html`, `staff.js`, and `staff.css` to the existing static-copy list. Extend the CSS
   contract with the token-only staff stylesheet and its synonym/absent-control bans.

Run the focused staff/supervisor/serve tests, the staff Playwright file, Newsprint and CLI
typechecks, affected full suites, and pack/install closure. Before trusting results, verify the
workspace package symlinks resolve inside `.worktrees/staff-page`.

## Visual receipt, version, and merge

Before merge, capture the implemented page at 1440×900 and place the dated screenshot immediately
beside Paper's **The staff page** board under the standing transposed-gate ruling. Compare spacing,
typography, contrast, repeated-card lanes, clipping, exact copy, live/idle/history states, and the
absence of New agent, Stop, brief, and notebook; make targeted fixes and finish the Paper edit.

After Julian gives the merge word, bump the then-current CLI version by one minor and add the
changelog entry in the same implementation commit, naming the new GET shape and staff page. Merge
only after that commit and the visual receipt are complete.

## Advisor review targets

1. Confirm the implementation waits for the declarative resume adapter rather than inferring a
   promise from today's implicit provider-specific resume.
2. Confirm exact seat text is the only sourced slice-one name; friendly titles wait for a real
   brief/profile record.
3. Confirm the record-context staff URL and `#margin` Summon anchor satisfy “opens the existing
   door” without adding a deep-link protocol to `margin.ts` outside the fence.
4. Confirm one atomic GET snapshot and a final-100 ledger window are the intended read surface.
