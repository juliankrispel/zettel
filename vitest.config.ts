import { defineConfig } from "vitest/config";
export default defineConfig({
  test: {
    // tools/newsprint's mount tests need vitest's jsdom env (other tools/* use node:test
    // instead, so they never needed collecting here) -- Task 22.
    // `scripts/` carries the repo-level gates that belong to no single package -- currently
    // test-files-are-reachable.test.ts, which fails if any *.test.ts / *.e2e.ts file is reached
    // by no runner. It lives here, in the command everyone types, because a gate against
    // orphaned tests that is itself orphaned would be a joke with a long fuse.
    include: ["packages/*/src/**/*.test.ts", "tools/newsprint/web/**/*.test.ts", "scripts/**/*.test.ts"],
    // `.papertest.ts` files are COMPILE-ONLY (typechecked by `tsc -b`, never run). Exclude
    // them from collection so vitest never treats them as suites. (Merged with Vitest's
    // default excludes — node_modules, dist, etc.)
    exclude: ["**/node_modules/**", "**/dist/**", "**/*.papertest.ts"],
    // THIS IS A HANG DETECTOR, NOT A PERF GATE. Read that twice before lowering it.
    //
    // Vitest's 5s default made a red full suite meaningless: the heavy fuzz/property files and
    // the keypress locality gates take seconds of honest work each, and a competing job inflates
    // that several-fold. The suite then failed with `Test timed out`, never an assertion, on a
    // machine that happened to be busy — so whoever saw red blamed their own diff. (It also cost
    // real evidence: docs/dx-probe-editor-facade-verdict.md had to exclude packages/fuzz over
    // exactly this.)
    //
    // No perf gate in this repo is enforced by wall time, and that is deliberate — ADR 022's
    // enforcement clause (docs/decisions/022-keypress-derived-state-locality.md) requires the
    // locality gates to spy on CALL COUNTS precisely so a bound "cannot hide behind a fast
    // machine". A timeout can only observe how loaded the box was, so raising it masks nothing
    // those gates protect. If you want a wall-clock regression signal, it belongs in the bench
    // harness (`pnpm bench`, `pnpm bench:projection`) which nothing else is competing with.
    //
    // WHY 90s — re-derived 2026-08-28 on a 16-core M-series machine. Every number in the
    // previous derivation had gone stale, which is how the margin quietly disappeared:
    //
    //   |                        | derivation as written | measured 2026-08-28 |
    //   | slowest single test    | projection-differential's bounded-dirty, 14.4s | differential's "bit-identical on LARGE docs", 20.3s (bounded-dirty is now 2.4s) |
    //   | full-suite wall time   | ~21s                  | ~123s (356 files)   |
    //
    // Amplification, measured on that same test rather than assumed — and the shape of it is
    // the part worth keeping:
    //
    //   `--no-file-parallelism` (serial)                20.06s
    //   full `vitest run` (all 16 cores)                20.34s   -> ~1.0x, NOT 3x
    //   full run + tools/zettel-cli's node:test suite   53.37s   -> 2.6x
    //
    // Inside a single `vitest run` there is essentially no amplification. The multiplier only
    // appears when something ELSE competes for the box — a second suite, a profiler, a build —
    // and that is the case this number exists to survive. At 53.4s that case was using 89% of
    // the old 60s budget, which is not a margin, it is a coin flip: it went red on 2026-08-28
    // running the two suites together, and green on the retry. 90s puts the same case at 59%.
    //
    // The formula is unchanged — floor = slowest x worst-case amplification, then margin —
    // only its inputs had drifted. Design against 3x (measured 2.6x, rounded up: nothing says
    // a second competing job is the worst one): 20.3s x 3 = ~61s floor, +40% margin = ~85s,
    // rounded to 90s. The old 60s sat BELOW that floor, which is the whole defect.
    //
    // TO RE-DERIVE (do this, do not guess, when the suite grows or a heavy test lands). One
    // solo run is enough — it measures the ~1.0x column, and the 3x is applied on top:
    //   node_modules/.bin/vitest run packages tools --reporter=verbose 2>&1 \
    //     | grep -oE '[0-9]{4,}ms' | sort -rn | head -3
    // Take the slowest, multiply by 3, add ~40% margin. Keep this the ONLY timeout number in
    // the repo: a per-file override that is tighter silently reintroduces the flake it was
    // copied to fix, and one that is looser hides the staleness this table exists to expose.
    testTimeout: 90_000,
  },
});
