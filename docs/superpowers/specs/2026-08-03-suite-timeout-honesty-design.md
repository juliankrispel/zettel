# Suite-timeout honesty — one timeout, at the root, that is not a perf gate

- **Status:** approved by Julian 2026-08-03; implemented in this slice.
- **Problem:** a red full suite did not mean a broken diff. Tests failed intermittently with
  `Error: Test timed out in 5000ms` — never an assertion — so anyone seeing red blamed themselves.

## What was actually wrong

Three tests were reported (`keypress-scaling`, `keypress-replay`, `delivery-order`). Measuring
first changed the diagnosis three times, and each correction matters:

1. **The reported tests are not slow.** In isolation they run 2.0–2.7s, comfortably under the
   5000ms default. The full-suite figures (17.1s / 8.8s / 6.3s) are contention amplification, not
   intrinsic cost. "A keypress gate takes >5s" was a false premise: nothing here does >5s of work.

2. **None of these tests measure wall time,** and that is deliberate. They spy on counters —
   `p.recomputes()`, `p.forestVisits()`, `replayOpsDuringPaint === 0`, `processed === draws.length`.
   [ADR 022 §Enforcement](../../decisions/022-keypress-derived-state-locality.md) *mandates* it:
   "Perf gates for derived read-side state must spy on calls, not wall time… impossible to hide
   behind a fast machine." **The 5000ms bar is therefore no part of any gate.** Raising it masks
   nothing the gates protect. What it was measuring was how busy the laptop was.

3. **The failure set is larger than the three reported, and 30s does not cover it.** Under a
   controlled contention repro, `projection-differential.test.ts`'s bounded-dirty property failed
   too — and it *already carried* a 30000ms timeout. It runs **14.36s idle**, the slowest test in
   the repo. So the pre-existing house pattern (`vi.setConfig({ testTimeout: 30_000 })`, 12 files)
   was already insufficient for the worst offender.

Measured amplification, 12 CPU hogs on 16 cores:

| test | idle | loaded | factor |
|---|---|---|---|
| keypress-scaling KNOWN GAP | 2454ms | 6590ms | 2.7× |
| keypress-replay paint seam | 4055ms | 6937ms | 1.7× |
| projection-differential bounded-dirty | 14360ms | >30000ms (cap) | >2.1× |

## The rule this is measured against

[war-stories.md §2](../../war-stories.md): *"a flaky gate is a mis-aimed gate. Ask what the layer
owns before you ask for more milliseconds."* That rule reads at first like a prohibition on raising
the number. Applied honestly it is the opposite. Ask what the layer owns: these layers own **call
counts**. The timeout aims at **wall clock**. The mis-aiming *is* the ambient default, and the fix
is to stop aiming it — not to buy the assertion more milliseconds, because the assertion never
wanted milliseconds in the first place.

The rule does still bite in one place, and it is worth naming: if projection got 10× slower per
keystroke while holding its call counts constant, nothing here goes red. That is true today too —
a load-dependent, non-reproducible tripwire cannot tell that apart from a busy machine. A real
wall-clock signal belongs in the bench harness (`pnpm bench`, `bench:projection`), which is
uncontended and already exists. This slice does not add one; it stops pretending a test timeout was
one.

## Design

**One number, one place.** `vitest.config.ts` sets `testTimeout: 60_000`, carrying the reasoning in
a comment so the next reader does not re-litigate it or re-bump it file by file.

Why 60s and not 30s: worst idle test 14.4s × ~3× observed amplification ≈ 45s, rounded up for
margin. It stays a hang detector — the full suite is ~21s idle, so a genuine hang is still obvious.

**Sweep the per-file timeouts** — 12 × `vi.setConfig({ testTimeout: 30_000 })` and 2 inline
`}, 30_000)` / `}, 30000)` suffixes. This is required, not tidying: left in place they are *tighter*
than the new default and would reintroduce the exact flake for the slowest test in the repo. Their
comments ("exceed vitest's 5s default") also become false statements.

No test logic and no assertion changes.

## Verification

A flake that only appears "sometimes" cannot be proven fixed. `scripts/loaded-suite-repro.sh`
saturates the cores and runs the full suite, turning the intermittent failure into an on-demand
one.

**Note that a green idle run proves nothing here** — the idle suite was *already* green before the
change (188 files, 1344 tests, 20.76s). The evidence that counts is the loaded repro, plus proof
that the config knob is honored at all.

| step | result |
|---|---|
| loaded repro, 12 hogs, **before** the fix | **red** — 3 failed: `keypress-scaling` KNOWN GAP, `keypress-replay`, `projection-differential` bounded-dirty. 0 assertion failures; every failure a timeout. |
| knob wired? `testTimeout: 1` in the config | **red as predicted** — `Test timed out in 1ms` on *both* keypress-scaling tests, which also confirms the inline `}, 30_000)` removal took (had it survived, test 1 would have overridden the config and passed). Config restored byte-identical. |
| `tsc -b` | clean (the sweep drops a now-unused `vi` import in all 12 files) |
| loaded repro, 12 hogs, **after** | **green** — 188 files / 1344 tests, exit 0. Worst test 24.3s. |
| loaded repro, 15 hogs (harder) | **green** — exit 0. Worst test 24.6s, i.e. 41% of the 60s bar. |
| clean idle run | **green** — 188 files / 1344 tests, 18.71s. |

The repro script had its own version of this bug on first write: it assigned `status=$?`, which is
read-only in zsh, so it exited non-zero on a green suite. Fixed to `rc` and both directions
verified (exit 0 on green, exit 1 on red). A gate whose exit code lies is the disease, not the cure.

## Cost already paid

[dx-probe-editor-facade-verdict.md](../../dx-probe-editor-facade-verdict.md) excludes
`packages/fuzz` from its measured result for "pre-existing 5s-timeout flakiness" — a verdict that
had to narrow its own evidence because the suite could not be trusted.
