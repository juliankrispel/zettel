import { defineConfig } from "vitest/config";
export default defineConfig({
  test: {
    // tools/newsprint's mount tests need vitest's jsdom env (other tools/* use node:test
    // instead, so they never needed collecting here) -- Task 22.
    // `scripts/` carries the repo-level gates that belong to no single package -- currently
    // test-files-are-reachable.test.ts, which fails if any *.test.ts / *.e2e.ts file is reached
    // by no runner. It lives here, in the command everyone types, because a gate against
    // orphaned tests that is itself orphaned would be a joke with a long fuse.
    include: ["packages/*/src/**/*.test.ts", "packages/*/test/**/*.test.ts", "tools/newsprint/web/**/*.test.ts", "scripts/**/*.test.ts"],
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
    // WHY 120s — re-derived 2026-08-28 on a 16-core M-series machine, twice: once because
    // every input to the previous derivation had gone stale, and again because splitting
    // differential.test.ts in the same sitting changed the contention profile it measures.
    //
    //   |                       | as written | measured 2026-08-28 |
    //   | slowest single test   | projection-differential's bounded-dirty, 14.4s | differential's "bit-identical on LARGE docs", 22.5s (bounded-dirty is now 2.4s) |
    //   | full-suite wall time  | ~21s       | ~47s (359 files)    |
    //
    // Amplification, measured on that slowest test rather than assumed:
    //
    //   full `vitest run`, nothing else running          22.5s
    //   full run + tools/zettel-cli's node:test suite    76.3s   -> 3.4x
    //
    // There is almost no amplification from vitest's own parallelism (serial and full-run
    // measured 20.06s / 20.34s before the split). The multiplier is entirely about something
    // ELSE competing for the box — a second suite, a profiler, a build — which is the case
    // this number exists to survive, and the case that actually went red on 60s.
    //
    // THE COUNTERINTUITIVE PART, worth keeping: splitting differential.test.ts into
    // seams/spans/splits files cut suite wall time 123s -> 47s, but made the CONTENDED
    // per-test figure WORSE, 53.4s -> 76.3s. Before the split those heavy shapes ran
    // serially inside one file (so one worker), and a competitor stole from that one worker.
    // Now they run as four concurrent files that also compete with each other. Wall time is
    // what you feel on every run, so the split is the right trade — but the budget has to be
    // set from the contended number, not the pretty one.
    //
    // 76.3s worst case + ~40% margin = ~107s, rounded to 120s (64% utilisation). Yes, that is
    // longer than the whole suite now takes; a hang detector is sized by the worst legitimate
    // single test under load, not by the happy path.
    //
    // TO RE-DERIVE (do this, do not guess, when the suite grows, a heavy test lands, or the
    // file layout changes). Measure the CONTENDED case directly — run both at once:
    //   node_modules/.bin/vitest run packages tools --reporter=verbose 2>&1 \
    //     | grep -oE '[0-9]{4,}ms' | sort -rn | head -3        # while, in another shell:
    //   (cd tools/zettel-cli && node --import tsx --test test/*.test.ts)
    // Take the slowest, add ~40% margin. Keep this the ONLY timeout number in the repo: a
    // per-file override that is tighter silently reintroduces the flake it was copied to fix,
    // and one that is looser hides the staleness this table exists to expose.
    testTimeout: 120_000,
  },
});
