// @vitest-environment jsdom
import { expect, test } from "vitest";
import { doc, island, marker, pid, text } from "@zettel/model";
import { project } from "@zettel/projection";
import { figureView, registerFigureIsland } from "@zettel/island-figure";
import { render } from "./render.js";
import { reconcile } from "./reconcile.js";

registerFigureIsland();
const views = { figure: figureView };

const ASSET = `assets/${"a1b2c3d4".repeat(8)}.png`;

// COMBINED CONTENT: a block with its own inline content AND block children.
//
// reconcileBlockInto ends such a block by walking every child and calling
// `insertBefore(node, firstBlockChildEl)` on each non-block-child, to put inline content ahead of
// the child blocks. Its comment claims this "only ever relocates BRAND-NEW nodes ... so it costs
// nothing selection-wise". That is not true of an island shell: partitionChildren deliberately
// keeps it attached and reused, so it reaches this loop as an EXISTING node and is moved -- a
// remove-then-insert per the DOM insert algorithm.
//
// A bare text node cannot prove this, because the stale-inline sweep legitimately detaches text
// before captureInline reuses it; the removal would show up either way. An island can, because
// nothing else in the pass is entitled to detach it.
test("reconciling a combined-content block never detaches an unchanged island", async () => {
  const list = pid("a", 0), item = pid("a", 1), body = pid("a", 2), fig = pid("a", 3);
  const sub = pid("a", 10), subItem = pid("a", 11), subBody = pid("a", 12);
  const build = (label: string) => doc(
    marker(list, "list"),
    marker(item, "list-item", {}, list), text(body, label), island(fig, "figure", { asset: ASSET, alt: "a" }, {}),
    marker(sub, "list", {}, item),
    marker(subItem, "list-item", {}, sub), text(subBody, "sub"),
  );

  const before = build("item");
  const { root } = render(before, project(before), { views });

  const shell = root.querySelector("[data-z-island]") as HTMLElement;
  const img = root.querySelector("img");
  expect(shell, "the fixture must produce an island shell").not.toBeNull();
  expect(img, "the fixture must produce an <img>").not.toBeNull();
  // The shape under test: this list-item really does have its own inline content AND a child block.
  const itemEl = root.querySelector('[data-z="a:1"]') as HTMLElement;
  expect(itemEl.querySelector('[data-z="a:10"]'), "nested list is a block child of the item").not.toBeNull();

  const detached: Node[] = [];
  const observer = new MutationObserver(records => {
    for (const r of records) for (const n of Array.from(r.removedNodes)) detached.push(n);
  });
  observer.observe(root, { childList: true, subtree: true });

  const after = build("item edited");
  reconcile(root, project(after), undefined, undefined, { views });

  await Promise.resolve();
  for (const r of observer.takeRecords()) for (const n of Array.from(r.removedNodes)) detached.push(n);
  observer.disconnect();

  // Booleans, never nodes: a DOM node handed to a matcher kills vitest's diff serializer.
  expect(root.querySelector("img") === img, "the same <img> instance survives").toBe(true);
  expect(detached.includes(shell), "the island shell was detached and re-attached").toBe(false);
  expect(detached.includes(img!), "the image was detached and re-attached").toBe(false);
  // Order still has to be right: inline content precedes the child block.
  const kids = Array.from(itemEl.childNodes);
  const islandAt = kids.indexOf(shell);
  const childBlockAt = kids.findIndex(n => n.nodeType === Node.ELEMENT_NODE && (n as Element).getAttribute("data-z") === "a:10");
  expect(islandAt, "island is present as a direct child").toBeGreaterThanOrEqual(0);
  expect(islandAt < childBlockAt, "inline content precedes the child block").toBe(true);
});
