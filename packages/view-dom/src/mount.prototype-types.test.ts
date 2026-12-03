// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test } from "vitest";
import { doc, marker, pid, text } from "@zettel/model";
import { mount, project } from "@zettel/test-islands/bound";
import type { MountHandle } from "./mount.js";
import { render } from "./render.js";

// A block type comes from the doc, so a peer can write one named like an Object.prototype key.
// The renderer must treat it as any other type it has no view for, not read the prototype.

const TYPES = ["constructor", "toString", "__proto__"] as const;

let root: HTMLElement;
let handle: MountHandle | undefined;
beforeEach(() => { root = document.createElement("div"); document.body.appendChild(root); });
afterEach(() => { handle?.destroy(); handle = undefined; root.remove(); });

test("blocks typed like prototype keys mount, each with the fallback tag", () => {
  const d = doc(
    marker(pid("p", 0), "paragraph"), text(pid("p", 1), "ok"),
    ...TYPES.flatMap((t, i) => [marker(pid(`b${i}`, 0), t), text(pid(`b${i}`, 1), t)]),
  );
  expect(() => { handle = mount(root, d); }).not.toThrow();
  for (const [i, t] of TYPES.entries()) {
    const el = root.querySelector(`[data-z="b${i}:0"]`);
    expect(el?.outerHTML.startsWith(`<div data-block-type="${t}"`), t).toBe(true);
    expect(el?.textContent, t).toBe(t);
  }
});

test("a block typed like a prototype key finds no view and renders as the fallback; heading finds its own", () => {
  const types = [...TYPES, "hasOwnProperty", "valueOf", "heading"];
  const d = doc(...types.flatMap((t, i) => [marker(pid(`b${i}`, 0), t), text(pid(`b${i}`, 1), t)]));
  const tags = Array.from(render(project(d)).root.children, (el) => el.tagName.toLowerCase());
  expect(tags).toEqual([...types.slice(0, -1).map(() => "div"), "h1"]);
});
