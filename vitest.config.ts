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
  },
});
