// @vitest-environment jsdom
// The id clock learns at ARRIVAL, never at paint. `observeIds`
// is the `alloc.observe` half of applyExternal, split out -- because a render deferred to a
// flush-safe boundary must not defer clock correctness with it. A host used to
// route client-minted same-peer ids through applyExternal for exactly this effect.
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, text, pid, tx, spliceAt, createAllocator, type Doc } from "@zettel/model";
import type { MountHandle } from "./mount.js";
import { mount } from "@zettel/test-islands/bound";

const base: Doc = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "abc"));

let root: HTMLElement;
let handle: MountHandle | undefined;
beforeEach(() => { root = document.createElement("div"); document.body.appendChild(root); });
afterEach(() => { handle?.destroy(); handle = undefined; root.remove(); });

test("observeIds advances the id clock past same-peer ids without rendering or notifying", () => {
  const alloc = createAllocator("local");
  handle = mount(root, base, { peer: "local", alloc });
  let changes = 0, commits = 0;
  handle.subscribe(() => { changes++; });
  handle.onCommit(() => { commits++; });
  const domBefore = root.innerHTML;

  // A transaction minted elsewhere under OUR OWN peer (the two-allocators-one-peer case).
  const foreign = tx({ origin: "client", peer: "local" }, spliceAt(base, 1, 0, [text(pid("local", 500), "Z")]));
  handle.observeIds(foreign);

  expect(root.innerHTML, "observeIds must not render").toBe(domBefore);
  expect(changes, "observeIds must not notify").toBe(0);
  expect(commits, "observeIds must never echo").toBe(0);
  // The next locally-minted id must strictly outrank the observed one.
  expect(alloc.alloc(1)[0]!.counter).toBeGreaterThan(500);
});
