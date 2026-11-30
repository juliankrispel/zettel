// GATE: an island's slot subtree must not be re-projected when the slot doc did not change.
//
// The incremental projector's whole contract stops at the island boundary: `projector.ts`
// hands each island facet the NON-incremental `projectPure`, so any chunk that goes dirty
// re-projects every island in it from scratch. On a long-lived record that is pure
// waste — setting one island's attribute changes nothing in any body, while all 30 island
// body slot docs stay REFERENCE-IDENTICAL (measured 2026-08-13). The
// re-projection of those untouched bodies cost 124-886 ms per click.
//
// Slot docs are immutable values, so reference identity is a sound reuse key: same Doc object
// in, same projected subtree out.
//
// This gate does not use a projector counter, on purpose. It watches the SLOT DOC'S OWN STORE
// and asserts nobody touched it — which is the fact that matters ("the body was not walked
// again"), independent of how the projector chooses to report its work.
import { expect, test, beforeAll } from "vitest";
import {
  pid, text, marker, doc, addMark, tx, apply, type Doc, type RunStore,
} from "@zettel/model";
import { registerProbeIsland, probeIsland, setFlag, testSchema } from "@zettel/test-islands";
import { projector } from "./projector.js";

beforeAll(() => registerProbeIsland());

// Same spread-clone technique as segment-scaling.test.ts — the store is frozen, so a Proxy
// trips its non-configurable-member invariant.
const counting = (d: Doc): { doc: Doc; runs: () => number } => {
  let n = 0;
  const inner = d.store.runs.bind(d.store);
  const store: RunStore = { ...d.store, runs: () => { n++; return inner(); } };
  return { doc: { ...d, store }, runs: () => n };
};

const bodyWithMarks = (): Doc => {
  let b = doc(marker(pid("bm", 0), "paragraph"), text(pid("bt", 0), "a long island body".repeat(20)));
  for (let i = 0; i < 8; i++) {
    b = apply(b, tx({ origin: "t", peer: "a" }, addMark(b, 1 + i, 40 + i, `m${i}`, pid("bmk", i), true)));
  }
  return b;
};

test("setting an island's flag does NOT re-project the untouched island body", () => {
  const { doc: body, runs } = counting(bodyWithMarks());
  const d = doc(
    marker(pid("m", 0), "paragraph"),
    text(pid("t", 0), "the article text"),
    probeIsland(pid("c", 0), body),
  );

  const p = projector(testSchema);
  p.project(d); // cold start — the body IS projected here; that is not the pass under test
  const afterCold = runs();
  expect(afterCold, "sanity: the cold pass must actually walk the body").toBeGreaterThan(0);

  // The user action: set `flag` on the island. It is an attribute mark on the island — the body
  // slot doc comes through `apply` reference-identical.
  const next = apply(d, tx({ origin: "flag", peer: "a" }, setFlag(pid("c", 0), pid("a", 99), true)));
  const island = [...next.store.runs()].find((r) => r.kind === "island");
  expect(island && (island as { slots: Record<string, Doc> }).slots["body"], "premise: the body slot doc must survive an attribute change unchanged")
    .toBe(body);

  const tree = p.project(next);
  expect(JSON.stringify(tree), "premise: the flag reaches the projected island").toContain("\"flag\":true");

  expect(runs() - afterCold, "an island attribute change must not walk the body's runs again").toBe(0);
});

// The other half of the contract, and the one a naive "always reuse the island subtree" would
// break: a body that genuinely changed must project its NEW content, never the cached subtree.
// Asserted on the projected OUTPUT rather than on a call count — staleness is the failure that
// matters here, and an output assertion cannot be satisfied by a cache that merely looks busy.
test("an island whose body DID change projects the new content, not the cached subtree", () => {
  const body = bodyWithMarks();
  const p = projector();
  p.project(doc(marker(pid("m", 0), "paragraph"), probeIsland(pid("c", 0), body)));

  const changedBody = apply(body, tx({ origin: "edit", peer: "a" }, addMark(body, 0, 5, "freshmark", pid("bmk", 99), true)));
  expect(changedBody, "premise: a real body edit yields a new Doc object").not.toBe(body);

  const tree = p.project(doc(marker(pid("m", 0), "paragraph"), probeIsland(pid("c", 0), changedBody)));
  expect(JSON.stringify(tree), "the new body mark must reach the projected tree").toContain("freshmark");
});
