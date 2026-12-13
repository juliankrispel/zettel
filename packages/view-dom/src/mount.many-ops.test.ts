// @vitest-environment jsdom
import { test, expect, afterEach } from "vitest";
import { createAllocator, marker, pid, positionCount, sumTree, text, type Op, type Run } from "@zettel/model";
import { testSchema } from "@zettel/test-islands";
import { mount } from "@zettel/test-islands/bound";
import { kit } from "@zettel/kit";
import { figure } from "@zettel/island-figure";
import { claimed } from "./clipboard-html.js";
import type { MountHandle } from "./mount.js";

// An edit of more ops than a call can take as arguments (about 10^5) commits as one transaction.
// Its ops are 120,000 one-character inserts, each after the one before, so the whole edit is one
// paragraph of one text node: the DOM it draws is small, and only the op count is large. (Each
// insert re-indexes its store leaf, about 40µs, so this is as few ops as clear the limit.)

let root: HTMLElement | undefined;
let handle: MountHandle | undefined;
afterEach(() => { handle?.destroy(); handle = undefined; root?.remove(); });

test.fails("an edit of 120,000 ops commits through the mount", () => {
  const N = 120_000;
  const P = pid("p", 0);
  const runs: Run[] = [marker(P, "paragraph"), text(pid("p", 1), "a")];
  root = document.createElement("div");
  document.body.appendChild(root);
  handle = mount(root, { store: sumTree(runs), markOps: [] });
  handle.select({ anchor: { block: P, offset: 1 } });
  const ops: Op[] = [];
  for (let i = 0; i < N; i++) {
    ops.push({ op: "splice", deleteIds: [], insert: { after: i === 0 ? pid("p", 1) : pid("x", i - 1), content: [text(pid("x", i), "b")] } });
  }
  expect(handle.run(() => ({ ops }))).toBe(true);
  expect(root.textContent).toHaveLength(N + 1);
}, 30_000);

// A pasted figure whose caption holds 60,000 paragraphs: the caption slot is built from 120,000 runs.
test.fails("a pasted figure's caption of 60,000 paragraphs is read into its slot", () => {
  const N = 60_000;
  const fig = document.createElement("figure");
  const img = document.createElement("img");
  img.setAttribute("src", "a.png");
  const caption = document.createElement("figcaption");
  for (let i = 0; i < N; i++) { const p = document.createElement("p"); p.textContent = "c"; caption.appendChild(p); }
  fig.append(img, caption);
  const claim = claimed(fig, [...kit.views, figure], createAllocator("paste"), testSchema);
  expect(positionCount(claim!.run.slots["caption"]!)).toBe(2 * N);
}, 30_000);
