// Standalone probe, run as its own subprocess by gloss-island.test.ts.
//
// Why this exists: the CLI (src/index.ts) is a script — its top level parses
// process.argv and calls a verb handler (or `usage()` + `process.exit(1)` if argv
// doesn't look like a real invocation). That makes it unsafe to `import()` from
// inside the test's own process: a bad argv would kill the test runner. So this
// probe runs in an isolated `node` subprocess, sets argv to a harmless `stat <dir>`
// call, imports the CLI for its module-level `registerGlossIsland()` side effect,
// then asks @zettel/projection's registry directly whether "gloss" ended up
// registered. Prints "yes" or "no" — the one signal that actually distinguishes
// "the CLI registered the gloss island facet" from "it didn't", independent of
// whether project()'s generic per-island fallback happens to look the same either
// way (see gloss-island.test.ts for why that fallback is a red herring here).
import { getIslandProjection } from "@zettel/projection";

const dir = process.argv[2];
process.argv = ["node", "index.ts", "stat", dir];
await import(new URL("../src/index.ts", import.meta.url));
console.log(getIslandProjection("gloss") ? "yes" : "no");
