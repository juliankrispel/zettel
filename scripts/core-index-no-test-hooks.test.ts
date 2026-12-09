// A core package's main index exports no test or benchmark hook. Those live behind its `./testing`
// subpath. The index is IMPORTED, not grepped: model's index is almost all `export *`, so its source
// names none of what it exports, and only the module itself can say what leaves it.
import { expect, test } from "vitest";
import * as model from "../packages/model/src/index.ts";
import * as projection from "../packages/projection/src/index.ts";

const HOOK = /^debug|ForTest$|^setProjPhases$|^resetProjPhases$|^projPhaseTimings$|^fallbackCollector$/;
const hooksOf = (mod: object): string[] => Object.keys(mod).filter((name) => HOOK.test(name)).sort();

test("@zettel/model's index exports no test or benchmark hook", () => {
  expect(hooksOf(model)).toEqual([]);
});

test("@zettel/projection's index exports no test or benchmark hook", () => {
  expect(hooksOf(projection)).toEqual([]);
});

test("the pattern names a hook and nothing else", () => {
  const names = ["debugBuildTreeCount", "hashKeyForTest", "setProjPhases", "projPhaseTimings", "fallbackCollector", "project", "debugger", "isDebugged", "projector"];
  expect(names.filter((name) => HOOK.test(name))).toEqual(["debugBuildTreeCount", "hashKeyForTest", "setProjPhases", "projPhaseTimings", "fallbackCollector", "debugger"]);
});
