import { test, expect } from "vitest";
import { globSync, readFileSync } from "node:fs";
import { resolve, relative, dirname } from "node:path";
import { fileURLToPath } from "node:url";

// A TEST FILE'S EXISTENCE DOES NOT IMPLY IT RUNS.
//
// This gate exists because that gap has now been found three times on one branch, each time by
// a human reading a script rather than by anything automatic:
//
//   1. tools/newsprint/e2e/*.e2e.ts     — in their own Playwright config; `pnpm test:e2e` ran
//                                          everything except the only two tests that drove a
//                                          real browser against a live record.
//   2. tools/collab-proto/test/seat-grammar.test.ts — the package's `test:model` was an explicit
//                                          FILE LIST, and the new file was never added to it.
//                                          Eight tests, including the only proof that the seat
//                                          grammar admits every seat the live record has minted.
//   3. tools/homepage/web/*.test.ts     — found BY THIS GATE on its first run: 114 passing tests
//                                          of the former homepage editing surface, reached by no
//                                          script at all. That tool retired in 2026; the incident
//                                          remains why this repository-wide gate exists.
//
// Each of those is worse than having no test, because the suite READS like it has the coverage.
// A count in a report ("87 passing") is not evidence when the command a person actually types
// prints a different number.
//
// THE RULE: every *.test.ts / *.e2e.ts file under packages/, tools/ or scripts/ must be reached
// by at least one declared runner. "Declared" means one of exactly three things, all read from
// the real configuration rather than assumed:
//
//   * vitest.config.ts's `include` globs;
//   * playwright.config.ts's projects (testDir x testMatch);
//   * a `*.test.ts`/`*.e2e.ts` path or glob appearing in any package.json script.
//
// Patterns are EXPANDED (globSync against the filesystem) rather than matched, so this file
// contains no glob matcher of its own to get subtly wrong. It reads configuration; it does not
// re-implement it.
//
// The only right way to satisfy this gate is to make the file run. There is deliberately no
// allowlist: an exceptions list is how a gate stops being one, and this gate ships with zero
// entries precisely so that adding the first one has to be an argued decision.

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const abs = (p: string, cwd: string = ROOT): string => resolve(cwd, p);

// Build outputs and vendored code are not ours to run. `.papertest.ts` files are COMPILE-ONLY by
// design (typechecked by `tsc -b`, never executed) and vitest already excludes them.
const IGNORED = /(^|\/)(node_modules|dist|\.git)(\/|$)/;

const expand = (patterns: string | readonly string[], cwd: string): string[] =>
  globSync(patterns as string | string[], { cwd })
    .map((p) => abs(p, cwd))
    .filter((p) => !IGNORED.test(relative(ROOT, p)));

interface VitestConfig { test?: { include?: string[] } }
interface PlaywrightProject { testDir?: string; testMatch?: string | string[] }
interface PlaywrightConfig { testDir?: string; testMatch?: string | string[]; projects?: PlaywrightProject[] }

test("every test file is reached by a command someone actually runs", async () => {
  const candidates = expand(
    [
      "packages/**/*.test.ts", "tools/**/*.test.ts", "scripts/**/*.test.ts",
      "packages/**/*.e2e.ts", "tools/**/*.e2e.ts",
    ],
    ROOT,
  ).filter((p) => !p.endsWith(".papertest.ts"));

  // Sanity: if the walk ever finds nothing, this gate would pass vacuously — the one failure
  // mode a reachability check must not have.
  expect(candidates.length, "the repo has test files; if this is 0 the gate is broken").toBeGreaterThan(100);

  const reachable = new Set<string>();

  // 1. vitest — `pnpm test`
  const vitest = ((await import(`${ROOT}/vitest.config.ts`)) as { default: VitestConfig }).default;
  for (const p of expand(vitest.test?.include ?? [], ROOT)) reachable.add(p);

  // 2. playwright — `pnpm test:e2e`. Projects may override testDir/testMatch; both fall back to
  //    the top-level value, exactly as Playwright resolves them.
  const pw = ((await import(`${ROOT}/playwright.config.ts`)) as { default: PlaywrightConfig }).default;
  for (const proj of pw.projects ?? [{}]) {
    const dir = abs(proj.testDir ?? pw.testDir ?? ".");
    for (const p of expand(proj.testMatch ?? pw.testMatch ?? "**/*.spec.ts", dir)) reachable.add(p);
  }

  // 3. package.json scripts — `npm test --prefix <pkg>` and friends. Any token that names a test
  //    file or a glob of them counts, whether the script uses `node --test`, vitest, or anything
  //    else: the question is only whether the path is mentioned somewhere a runner will see it.
  for (const rel of globSync(["package.json", "packages/*/package.json", "tools/*/package.json"], { cwd: ROOT })) {
    const dir = dirname(abs(rel, ROOT));
    const scripts = (JSON.parse(readFileSync(abs(rel, ROOT), "utf8")) as { scripts?: Record<string, string> }).scripts ?? {};
    for (const cmd of Object.values(scripts)) {
      for (const token of cmd.split(/\s+/)) {
        if (!/\.(test|e2e)\.ts$/.test(token)) continue;
        for (const p of expand(token, dir)) reachable.add(p);
      }
    }
  }

  const orphans = candidates.filter((p) => !reachable.has(p)).map((p) => relative(ROOT, p)).sort();
  expect(
    orphans,
    `${orphans.length} test file(s) are reached by no runner, so they pass only when named by hand:\n` +
    orphans.map((o) => `  - ${o}`).join("\n") +
    "\n\nFix by making them RUN — widen the owning package.json's test glob, add them to " +
    "vitest.config.ts's include, or give them a playwright project. Do not add an allowlist here.",
  ).toEqual([]);
});
