// @vitest-environment jsdom
import { expect, test } from "vitest";
import { apply, doc, island, marker, pid, setIslandAttr, spliceAt, text, tx } from "@zettel/model";
import { project } from "@zettel/projection";
import { figureView, registerFigureIsland } from "@zettel/island-figure";
import { testSchema } from "@zettel/test-islands";
import { render } from "./render.js";
import { reconcile } from "./reconcile.js";

registerFigureIsland();
const views = { figure: figureView };

const ASSET = `assets/${"a1b2c3d4".repeat(8)}.png`;

// A reused island shell must not be DETACHED on the way to being "reused".
//
// captureInline decides correctly that an unchanged figure can keep its shell, then calls
// `el.appendChild(islandEl)` on both the reuse and the rebuild path. Its comment calls that "a
// no-op move when it's already there", but per the DOM insert algorithm appending an
// already-attached node is a REMOVE followed by an insert. A browser acts on that removal: an
// `<img loading="lazy">` re-arms its deferred load when re-inserted, which is why an image that
// is already on screen reloads while you type near it, and why an image still loading restarts
// and makes every block below it jump.
//
// Asserted through a MutationObserver rather than by spying on appendChild, because the removal
// is what a browser reacts to -- the call that produced it is an implementation detail.
test("reconciling a block around an unchanged figure never detaches the image", async () => {
  const para = pid("a", 0), body = pid("a", 1), fig = pid("a", 2);
  const before = doc(marker(para, "paragraph"), text(body, "hi"), island(fig, "figure", { asset: ASSET, alt: "a" }, {}));
  const { root } = render(before, project(before), { views });

  const img = root.querySelector("img");
  expect(img, "the fixture must actually produce an <img>").not.toBeNull();
  const shell = root.querySelector("[data-z-island]") as HTMLElement;
  expect(shell).not.toBeNull();
  expect(shell.contains(img!)).toBe(true);

  const detached: Node[] = [];
  const observer = new MutationObserver(records => {
    for (const r of records) for (const n of Array.from(r.removedNodes)) detached.push(n);
  });
  observer.observe(root, { childList: true, subtree: true });

  // The paragraph's own text changes; the figure island's props do NOT. This is the ordinary
  // "typing next to an image" case, and the shell is expected to be reused verbatim.
  const after = doc(marker(para, "paragraph"), text(body, "hi there"), island(fig, "figure", { asset: ASSET, alt: "a" }, {}));
  reconcile(root, project(after), undefined, undefined, { views });

  await Promise.resolve();
  for (const r of observer.takeRecords()) for (const n of Array.from(r.removedNodes)) detached.push(n);
  observer.disconnect();

  // Compared as booleans, never as nodes: handing a DOM node to a matcher makes vitest try to
  // serialize it for the diff, and the reporter dies before it can print the failure.
  expect(root.querySelector("img") === img, "the same <img> instance survives").toBe(true);
  expect(detached.includes(shell), "the island shell was detached and re-attached").toBe(false);
  expect(detached.includes(img!), "the image was detached and re-attached").toBe(false);
});

test("a width mark alone rebuilds the figure's element; an unrelated edit in the same block keeps it", () => {
  const para = pid("a", 0), body = pid("b", 0), fig = pid("f", 0);
  const before = doc(marker(para, "paragraph"), text(body, "hi"), island(fig, "figure", { asset: ASSET, alt: "a" }, {}));
  const { root } = render(before, project(before, undefined, { schema: testSchema }), { views });
  const shell = root.querySelector("[data-z-island]");
  expect(root.querySelector("img")!.style.width).toBe("");

  const typed = apply(before, tx({ peer: "a", origin: "test" }, spliceAt(before, 2, 0, [text(pid("a", 9), "!")])));
  reconcile(root, project(typed, undefined, { schema: testSchema }), undefined, undefined, { views });
  expect(root.querySelector("[data-z-island]") === shell, "unrelated edit keeps the shell").toBe(true);

  const wide = apply(typed, tx({ peer: "a", origin: "test" }, setIslandAttr(fig, "width", 240, pid("a", 10))));
  reconcile(root, project(wide, undefined, { schema: testSchema }), undefined, undefined, { views });
  expect(root.querySelector("[data-z-island]") === shell, "the width mark rebuilds the shell").toBe(false);
  expect(root.querySelector("img")!.style.width).toBe("240px");
});
