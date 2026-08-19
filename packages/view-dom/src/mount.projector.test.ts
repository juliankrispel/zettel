// @vitest-environment jsdom
import { test, expect } from "vitest";
import { sumTree, marker, text, pid, materialize } from "@zettel/model";
import { mount } from "./mount.js";

// Smoke test (Task 1): the mount loop must work identically on a sumTree-backed
// doc, not just the arrayStore `doc(...)` fixture other view-dom tests use. This
// is the precondition for later incremental-view work — sumTree is what makes a
// forward-lineage projector() session meaningful (arrayStore has no chunk
// identity for it to key on).
test("mount renders a sumTree-backed doc and getDoc() materializes it back", () => {
  const start = {
    store: sumTree([
      marker(pid("base", 0), "paragraph"),
      text(pid("base", 1), "hello"),
      marker(pid("base", 2), "paragraph"),
      text(pid("base", 3), "world"),
    ]),
    markOps: [],
    unplaced: new Map(),
  };
  const root = document.createElement("div");
  const handle = mount(root, start);

  const ps = root.querySelectorAll("p");
  expect(ps.length).toBe(2);
  expect(ps[0]!.textContent).toBe("hello");
  expect(ps[1]!.textContent).toBe("world");

  // materialize() renders each marker as a literal space -- " hello world".
  expect(materialize(handle.getDoc())).toBe(" hello world");

  handle.destroy();
});
