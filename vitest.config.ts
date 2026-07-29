import { defineConfig } from "vitest/config";
export default defineConfig({
  test: {
    // tools/newsprint's mount tests need vitest's jsdom env (other tools/* use node:test
    // instead, so they never needed collecting here) -- Task 22.
    include: ["packages/*/src/**/*.test.ts", "tools/newsprint/web/**/*.test.ts"],
    // `.papertest.ts` files are COMPILE-ONLY (typechecked by `tsc -b`, never run). Exclude
    // them from collection so vitest never treats them as suites. (Merged with Vitest's
    // default excludes — node_modules, dist, etc.)
    exclude: ["**/node_modules/**", "**/dist/**", "**/*.papertest.ts"],
  },
});
