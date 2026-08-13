// Declarations for build.mjs, which is deliberately plain JavaScript: it is the thing that runs
// BEFORE any compile step, so it cannot depend on one. Hand-written rather than generated, and
// short enough to stay honest — it exists so `build.mjs` can be unit-tested (test/version.test.ts
// drives `buildSha` against throwaway repositories) without the test file implicitly typing the
// whole module as `any`.

/** Paths a build is made of. A change outside these cannot make a build stale. */
export declare const BUILD_SCOPE: readonly string[];

/** Short HEAD sha, suffixed `-dirty` when anything under BUILD_SCOPE is modified. */
export declare const buildSha: (cwd?: string) => string;

/** Bundle the CLI, butler and the browser surface into dist/. */
export declare const build: () => Promise<void>;
