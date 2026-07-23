import { defineConfig } from "vitest/config";
export default defineConfig({
  test: {
    include: ["packages/*/src/**/*.test.ts"],
    // `.papertest.ts` files are COMPILE-ONLY (typechecked by `tsc -b`, never run). Exclude
    // them from collection so vitest never treats them as suites. (Merged with Vitest's
    // default excludes — node_modules, dist, etc.)
    exclude: ["**/node_modules/**", "**/dist/**", "**/*.papertest.ts"],
  },
});
