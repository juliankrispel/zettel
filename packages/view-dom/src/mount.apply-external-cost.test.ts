// @vitest-environment jsdom
import { afterEach, expect, test } from "vitest";
import { probe } from "./testing.js";
import { marker, materialize, pid, sumTree, text, tx, type Run } from "@zettel/model";
import type { MountHandle } from "./mount.js";
import { mount } from "@zettel/test-islands/bound";

let handle: MountHandle | undefined;
afterEach(() => { handle?.destroy(); handle = undefined; document.body.innerHTML = ""; });

const BLOCKS = 10;
const LEAF = 64; // a marker and 63 characters fill one sumTree leaf, so each block owns its chunk

// A peer deletes one character: an insert would overflow the full leaf and split it, which
// dirties two chunks for reasons outside the render path.
test("one peer character through applyExternal reconciles exactly one block", () => {
  const runs: Run[] = [];
  for (let i = 0; i < BLOCKS; i++) runs.push(marker(pid("base", i * LEAF), "paragraph"), text(pid("base", i * LEAF + 1), "x".repeat(LEAF - 1)));
  const root = document.body.appendChild(document.createElement("div"));
  handle = mount(root, { store: sumTree(runs), markOps: [] }, { peer: "u" });
  const elsBefore = Array.from(root.children);

  handle.applyExternal(tx({ origin: "z", peer: "z" }, { op: "splice", deleteIds: [pid("base", 4 * LEAF + 10)], livenessId: pid("z", 10_000) }));

  expect(materialize(handle.getDoc()).length).toBe(BLOCKS * LEAF - 1);
  expect(probe(handle).touched()).toBe(1);
  expect(probe(handle).removed()).toBe(0);
  for (let i = 0; i < BLOCKS; i++) if (i !== 4) expect(root.children[i]).toBe(elsBefore[i]);
});
