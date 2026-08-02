// @vitest-environment jsdom
import { test, expect } from "vitest";
import { skipCollector, mountConversation } from "./boot.ts";
import { doc, marker, text, island, pid, tx, type IslandChange } from "@zettel/model";

test("the collector counts skips and keeps them broken down by code", () => {
  const c = skipCollector();
  expect(c.count()).toBe(0);

  c.sink({ code: "unregistered-island-type", detail: "comment/v1" });
  c.sink({ code: "unregistered-island-type", detail: "comment/v1" });
  c.sink({ code: "island-absent", detail: "julian@2" });

  expect(c.count()).toBe(3);
  expect(c.codes().get("unregistered-island-type")).toBe(2);
  expect(c.codes().get("island-absent")).toBe(1);
});

// The pin that makes the later UI line cheap: a surface can ask for the exact sentence without
// knowing how skips are stored.
test("the collector can render the line a surface will eventually show", () => {
  const c = skipCollector();
  c.sink({ code: "unregistered-island-type", detail: "comment/v1" });
  c.sink({ code: "unregistered-island-type", detail: "comment/v1" });
  expect(c.summary()).toBe("2 ops skipped: unregistered island type");
});

// Fix 5: `hook-threw` is not a model op the collector skipped -- it is a presentation hook that
// threw while the doc mutation above it already stood (ADR 021 §5's containment code). "1 ops
// skipped: hook threw" would describe something that did not happen; the sentence must say a
// repaint failed instead. The three model codes above keep the spec's literal sentence.
test("the collector renders hook-threw truthfully, not as an op skip", () => {
  const c = skipCollector();
  c.sink({ code: "hook-threw", detail: "restoreCaret threw" });
  expect(c.summary()).toBe("1 repaint failed: hook threw");

  const c2 = skipCollector();
  c2.sink({ code: "hook-threw", detail: "restoreCaret threw" });
  c2.sink({ code: "hook-threw", detail: "afterApply threw" });
  expect(c2.summary()).toBe("2 repaints failed: hook threw");
});

// SUPPLEMENT gate: newsprint has TWO integration paths into a live editor (Client/Store's
// replay, and this editor's own replay of every peer transaction folded in through
// `editor.applyExternal`) and both must feed the SAME collector. This proves the second path --
// `mountConversation` must forward its `onSkip` to `createEditor`, which threads it to view-dom
// `mount` -> `createTxnLoop` -> `apply`, the exact seam `editor.applyExternal` runs through
// (see packages/editor-core/src/txn-loop.skips.test.ts for the one-layer-down version of this
// same proof). Without this forwarding, one running application would report a peer's
// undecodable op on its Client side and stay silent for the identical op on its editor side --
// an asymmetry worse than uniform silence, because the surface would then look instrumented.
//
// A type name registered NOWHERE in this repo -- the island registry is module-global, so
// reusing another suite's name would make this test's result depend on file execution order.
// `registerCommentIsland()` (boot.ts's own module top level) registers only "comment/v1", so
// this fixture is unaffected by it.
const UNREGISTERED = "no-such-island-type/v1";

test("mountConversation forwards its onSkip to the editor, so a peer's applyExternal reports too", () => {
  const seed = doc(
    marker(pid("julian", 0), "paragraph"),
    text(pid("julian", 1), "hello"),
    island(pid("julian", 2), UNREGISTERED),
  );

  // Prove the fixture before the property: the seed doc really carries an island of the
  // unregistered type.
  const islandRun = [...seed.store.runs()].find((r) => r.kind === "island");
  expect(islandRun).toBeDefined();
  expect(islandRun!.kind === "island" && islandRun!.islandType).toBe(UNREGISTERED);

  const editorHost = document.createElement("div");
  const railEl = document.createElement("div");
  document.body.append(editorHost, railEl);

  const collector = skipCollector();
  const editor = mountConversation({
    agent: "julian",
    doc: seed,
    editorHost,
    railEl,
    onSkip: collector.sink,
  });

  try {
    const islandOp: IslandChange =
      { op: "island", islandId: pid("julian", 2), change: { kind: "irrelevant" } };
    editor.applyExternal(tx({ origin: "user", agent: "julian" }, islandOp));

    expect(collector.count()).toBe(1);
    expect(collector.codes().get("unregistered-island-type")).toBe(1);
  } finally {
    editor.destroy();
    editorHost.remove();
    railEl.remove();
  }
});

test("mountConversation highlights existing code blocks on first paint", () => {
  const seed = doc(
    marker(pid("julian", 0), "code"),
    text(pid("julian", 1), "const x = 1"),
  );
  const editorHost = document.createElement("div");
  const railEl = document.createElement("div");
  document.body.append(editorHost, railEl);
  const editor = mountConversation({ agent: "julian", doc: seed, editorHost, railEl });

  try {
    expect(editorHost.querySelector("pre .zcode-keyword")?.textContent).toBe("const");
    expect(editorHost.querySelector("pre .zcode-number")?.textContent).toBe("1");
  } finally {
    editor.destroy();
    editorHost.remove();
    railEl.remove();
  }
});
