import { test, expect } from "vitest";
import { arrayStore } from "./array-store.js";
import { allRuns, allMarkOps } from "./whole-record.js";
import type { Doc } from "./doc.js";

const empty = (): Doc => ({ store: arrayStore([]), markOps: [] });

test("allRuns returns exactly what the raw door returns -- the wrapper renames, it does not filter", () => {
  const doc = empty();
  expect(allRuns(doc)).toEqual([...doc.store.runs()]);
});

test("allMarkOps returns the record's mark log", () => {
  const doc = empty();
  expect(allMarkOps(doc)).toEqual(doc.markOps);
});
