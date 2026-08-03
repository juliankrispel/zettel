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
    // the keypress locality gates take 2-14s of honest work each, and under full-suite CPU
    // contention that inflates ~2-3x. The suite then failed with `Test timed out in 5000ms` —
    // never an assertion — on a machine that happened to be busy, so whoever saw red blamed
    // their own diff. (It also cost real evidence: docs/dx-probe-editor-facade-verdict.md had
    // to exclude packages/fuzz from its measured result over exactly this.)
    //
    // No perf gate in this repo is enforced by wall time, and that is deliberate — ADR 022's
    // enforcement clause (docs/decisions/022-keypress-derived-state-locality.md) requires the
    // locality gates to spy on CALL COUNTS precisely so a bound "cannot hide behind a fast
    // machine". A timeout can only observe how loaded the box was, so raising it masks nothing
    // those gates protect. If you want a wall-clock regression signal, it belongs in the bench
    // harness (`pnpm bench`, `pnpm bench:projection`) which nothing else is competing with.
    //
    // Why 60s: the slowest single test in the repo (projection-differential's bounded-dirty
    // property) is 14.4s idle, and measured contention amplification tops out near 3x — so ~45s
    // is the floor and 60s is that with margin. A genuine hang still stands out against a ~21s
    // idle full-suite wall time. Keep this the ONLY timeout number in the repo: a per-file
    // override that is tighter than this silently reintroduces the flake it was copied to fix.
    testTimeout: 60_000,
  },
});
