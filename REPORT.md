# Row 95 — blocked at fresh-profile readiness

The sidecar implementation is prepared, but **row 95 is not complete**. The real bundled Node
starts the bundled CLI, which exits 1 before readiness when no folders are configured. I stopped
implementation at this product fork as instructed. I did not choose a folder or change the CLI.

## Decision needed

- Should a profile with no configured folders be able to start the butler and reach a front door?
  - **Recommended:** let the butler serve its front door with zero roots and offer the existing or
    separately designed folder-selection flow; do not implicitly grant access to a directory.
  - Require first-run folder selection in the desktop app before it starts the butler.
  - Explicitly narrow row 95's receipt to a preconfigured library, and track empty-profile startup
    separately (that does not satisfy the current fresh-profile reading of the receipt).

The failing command is `cd apps/desktop && cargo test bundled_sidecar_reaches_front_door --
--ignored --nocapture`. Its log is `apps/desktop/receipts/row95/real-sidecar.txt`. The failure is:

> zettel: serve: no folders are configured, so there is nothing to serve.

## Commits and workspace

**No new commits landed.** Base is `25ae2f80`, branch `codex/butler-sidecar`.
Both explicit-path `git add` and `git commit` were denied by the managed filesystem:

```
fatal: Unable to create '/Users/juliankrispel/projects/zettel/.git/worktrees/butler-sidecar/index.lock': Operation not permitted
```

The index is outside this worktree's writable root. No permission bypass or other checkout was
used. The coordinator must stage and commit the prepared changes; the working tree is therefore
not clean. Intended implementation message: `feat(desktop): carry Node and the butler as a bundled
sidecar`; record this report/receipts in a following commit. Stage explicit paths only.

## Prepared changes

- Desktop 0.2.0 in Cargo manifest/lock, Tauri config and dev plist, with changelog entry.
- Replace plist Recipe with explicit bundled Node/JS paths; configured loopback port first,
  discovery then one spawn on absence; Attached/Owner/None and retained-child shutdown preserved.
- Tauri resource resolution plus executable-adjacent sidecar, absolute debug-only checkout
  override, no PATH fallback, named missing-file refusal. Cwd `/`; existing platform-derived
  HOME/PATH/USER/TMPDIR baseline only. Logs go to `~/Library/Logs/Colophon/butler.log`.
- Remove launchd recipe/job reads; Owner Quit always confirms. CLI installation verbs unchanged.
- `sidecar/build.sh` builds and copies complete dist (including hidden shell assets and both
  sweeper children), copies official dev Node 22.22.2 after version/architecture/dylib checks,
  prints its SHA256, adds explicit ESM marker. Generated runtime/dist are ignored.
- Dev `.app` assembly includes Node and resources. Only `externalBin` and `resources` added to
  Tauri's bundle section; **active remains false**. No entitlements or packaging changes.
- Existing process gates migrated to a fake sidecar; missing-path and exact bundled-argv gates
  proved red first. Optional real-bundle gate preserves the fresh-profile failure.
- README, PLAN and dated STATUS document the new build/runtime contract and this blocker.

## Verification actually run

Working directory is `apps/desktop` unless marked root. Raw logs are in
`apps/desktop/receipts/row95/`.

| Command | Pass / fail / ignored |
|---|---|
| `cargo test --manifest-path apps/desktop/Cargo.toml sidecar -- --nocapture` (root, red) | 0 / 1 / 0 |
| `cargo test --manifest-path apps/desktop/Cargo.toml spawned_argv_is_the_bundled_pair -- --nocapture` (root, red) | 0 / 1 / 0 |
| `./apps/desktop/sidecar/build.sh` (root) | 1 build / 0 |
| `cargo test --manifest-path apps/desktop/Cargo.toml` (root, migration run 1) | 11 / 1 / 0 |
| Same command (migration run 2) | 11 / 1 / 1 |
| `cargo test` (final) | **12 / 0 / 1** |
| `cargo build --locked` | 1 build / 0 |
| `cargo clippy --all-targets -- -D warnings` | 1 check / 0; 0 warnings |
| `cargo fmt --check` | 1 check / 0 |
| `./apps/desktop/dev-build.sh` (root; runs `cargo build --locked`) | 1 build / 0 |
| `cargo test bundled_sidecar_reaches_front_door -- --ignored --nocapture` | **0 / 1 / 0** |
| `git diff --check` (root) | 1 check / 0 |

The two migration failures were only the fake shell's SHLVL entry, corrected by explicitly
removing PWD/SHLVL before exec. The final ordinary suite retains all existing gates. The ignored
integration gate was explicitly run and **is failing**; the ordinary green count does not conceal it.
The sidecar builder ran the unchanged CLI `node build.mjs` using the pinned absolute Node.
Workspace @zettel links used by that build resolved inside this worktree; no pnpm verb ran.

`lsof -nP -iTCP:9388 -sTCP:LISTEN` found PID 37271 before and after. No signals were sent to it.
`ps -p 37271 -o pid=,ppid=,command=` failed with `operation not permitted: ps` (exit 127).
The real-bundle gate failed before its ps step: **no ps evidence is claimed**. Its spawn log
names the bundle's Node and JS; the exited child was reaped. No test records were created.

## Not done, and coordinator follow-up

- Resolve the initial-library question before calling row 95 complete. The optional real-bundle
  test should become green without concealing missing configuration behind a seeded root.
- No owned GUI launch: Julian's live host occupies 9388 and the app has no isolated account/home
  runtime override. Used the explicitly allowed Rust-gate fallback, without changing his config.
- No second-machine receipt. After resolving startup, verify on a Mac with no Node/zettel PATH:
  front door, actual child `ps` path, owner confirmation/cancel/quit/reaping, attached second Quit.
- No Tauri CLI build was run; the dev bundle and locked Rust build were run. Tauri v2 build recipe
  is documented. The globally installed v1 CLI was not used.
- No signing, notarisation, DMG, entitlement or bundle-active changes; rows 101/102 remain separate.
- No tracked files under tools/zettel-cli changed, so no CLI version bump or CLI test suite.
  Only its ignored generated dist was built. No Newsprint source/assets were edited; the existing
  CLI build read them into its ignored dist as required to carry the complete butler.
- No task-board edits, record directories, primary/other-worktree changes, merges or pushes.
- Commit the uncommitted implementation and report from a session allowed to write the worktree's
  Git metadata. Generated Node/dist and target/Colophon.app must remain untracked/ignored.

## Coordinator resolution (2026-09-10, cc/dispatch-95)

Option 3, refined: row 95's receipt is the runtime travelling; the truly fresh profile is
row 96's receipt, because that row's native sheet writes the seat and the folder BEFORE the
spawn, and the app must never grant a folder by itself. The ignored real-bundle gate now seeds
an empty library into its isolated home's `roots.json`, births one record through the bundled
CLI under the child's own baseline, and asserts the front door AND that record's served shell
bundle. It went red for the wrong URL first (`/.shell/dist/bundle.js` is not a route; a record's
page loads `./dist/bundle.js`), then green: ps line, front door 200, bundle 200, child reaped.
