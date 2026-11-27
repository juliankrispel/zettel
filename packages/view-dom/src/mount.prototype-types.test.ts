// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test } from "vitest";
import { doc, marker, pid, text } from "@zettel/model";
import { mount, type MountHandle } from "./mount.js";
import { blockTag } from "./render.js";

// A block type comes from the doc, so a peer can write one named like an Object.prototype key.
// The renderer must treat it as any other type it has no tag for, not read the prototype.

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
    expect(el?.tagName.toLowerCase(), t).toBe("p");
    expect(el?.textContent, t).toBe(t);
  }
});

test("blockTag answers the fallback for prototype keys", () => {
  for (const t of [...TYPES, "hasOwnProperty", "valueOf"]) expect(blockTag(t), t).toBe("p");
  expect(blockTag("heading")).toBe("h1");
});
