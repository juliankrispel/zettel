// ADR 023 amendment (clarified 2026-08-03): composition state is readable in many places and
// writable in exactly one. Task 8 fix round 1 deleted `main.ts`'s own `let composing` boolean
// (a second tracker of "is the browser composing right now", duplicating mount's own private
// composition gate) rather than bridging it -- the ruling was explicit: "Delete it, do not
// bridge it." This is the structural gate that keeps it deleted: a crude grep, sufficient for
// its job.
//
// `commit-scheduler.ts`'s own `let composing` is NOT an offender: it answers a different
// question ("should THIS scheduler treat a flush as a no-op right now"), driven externally by
// explicit `setComposing()` calls whose value ultimately traces back to the one real source
// (mount's gate, via `editor.isComposing()`), not an independent poll of the browser. It is the
// one file this gate exempts by name.
import { test, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

// A boolean local named/typed `composing`, declared with `let` -- the exact shape main.ts's
// deleted flag had. Deliberately crude (a name-based regex, not an AST walk): the brief that
// created this gate calls that fine and sufficient for the job.
const declaresOwnComposingFlag = (source: string): boolean => /\blet\s+composing\b/.test(source);

test("composing state has exactly one authority in tools/newsprint/web", () => {
  const files = readdirSync(here).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"));
  const exempt = new Set(["commit-scheduler.ts"]);
  const offenders = files.filter((f) => !exempt.has(f) && declaresOwnComposingFlag(readFileSync(join(here, f), "utf8")));
  expect(
    offenders,
    `these files declare their own \`composing\` flag instead of reading it through Editor.isComposing(): ${offenders.join(", ")}`,
  ).toEqual([]);
});

// Fixture check: the gate itself must be able to SEE an offender, or it is vacuous. Proves the
// regex actually matches the exact shape the deleted flag had, against a string, not a file.
test("fixture check: the detector matches a plain `let composing` declaration", () => {
  expect(declaresOwnComposingFlag("let composing = false;")).toBe(true);
  expect(declaresOwnComposingFlag("readonly composing: () => boolean;")).toBe(false);
  expect(declaresOwnComposingFlag("composing: () => editor.isComposing(),")).toBe(false);
});
