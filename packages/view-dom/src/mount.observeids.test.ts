// @vitest-environment jsdom
// ADR 023 amendment, refinement 1: the id clock learns at ARRIVAL, never at paint. `observeIds`
// is the `alloc.observe` half of applyExternal, split out -- because a render deferred to a
// flush-safe boundary must not defer clock correctness with it. tools/newsprint/web/writes.ts
// used to route Client-minted same-agent ids through applyExternal for exactly this effect.
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, text, pid, tx, spliceAt, createAllocator, type Doc } from "@zettel/model";
import { mount, type MountHandle } from "./mount.js";

const base: Doc = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "abc"));

let root: HTMLElement;
let handle: MountHandle | undefined;
beforeEach(() => { root = document.createElement("div"); document.body.appendChild(root); });
afterEach(() => { handle?.destroy(); handle = undefined; root.remove(); });

test("observeIds advances the id clock past same-agent ids without rendering or notifying", () => {
  const alloc = createAllocator("local");
  handle = mount(root, base, { agent: "local", alloc });
  let changes = 0, commits = 0;
  handle.subscribe(() => { changes++; });
  handle.onCommit(() => { commits++; });
  const domBefore = root.innerHTML;

  // A transaction minted elsewhere under OUR OWN agent (the two-allocators-one-seat case).
  const foreign = tx({ origin: "client", agent: "local" }, spliceAt(base, 1, 0, [text(pid("local", 500), "Z")]));
  handle.observeIds(foreign);

  expect(root.innerHTML, "observeIds must not render").toBe(domBefore);
  expect(changes, "observeIds must not notify").toBe(0);
  expect(commits, "observeIds must never echo").toBe(0);
  // The next locally-minted id must strictly outrank the observed one.
  expect(alloc.alloc(1)[0]!.counter).toBeGreaterThan(500);
});
