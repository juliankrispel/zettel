// @vitest-environment jsdom
import { test, expect } from "vitest";
import { doc, marker, text, pid } from "@zettel/model";
import { mount } from "./mount.js";
import { blockTag } from "./render.js";

test("G-C1: heading -> h1 renders as <h1> (regression guard for the existing mapping)", () => {
  const d = doc(marker(pid("a", 0), "heading"), text(pid("a", 1), "Title"));
  const root = document.createElement("div");
  document.body.appendChild(root);
  const h = mount(root, d, { agent: "v" });
  try {
    expect(root.querySelectorAll("h1").length).toBe(1);
    expect(root.querySelector("h1")!.textContent).toBe("Title");
  } finally {
    h.destroy();
    root.remove();
  }
});

test("G-C2: heading-2 -> h2 renders as <h2>; blockTag('heading-2') returns 'h2'", () => {
  expect(blockTag("heading-2")).toBe("h2"); // the tight pin: the mapping itself
  const d = doc(marker(pid("a", 0), "heading-2"), text(pid("a", 1), "Sub"));
  const root = document.createElement("div");
  document.body.appendChild(root);
  const h = mount(root, d, { agent: "v" });
  try {
    // <h2>, not the <p> fallback. Assert the TAG.
    expect(root.querySelectorAll("h2").length).toBe(1);
    expect(root.querySelectorAll("p").length).toBe(0);
    expect(root.querySelector("h2")!.textContent).toBe("Sub");
  } finally {
    h.destroy();
    root.remove();
  }
});

test("heading-3 -> h3 renders as <h3>; blockTag('heading-3') returns 'h3'", () => {
  expect(blockTag("heading-3")).toBe("h3");
  const d = doc(marker(pid("a", 0), "heading-3"), text(pid("a", 1), "Minor"));
  const root = document.createElement("div");
  document.body.appendChild(root);
  const h = mount(root, d, { agent: "v" });
  try {
    expect(root.querySelectorAll("h3").length).toBe(1);
    expect(root.querySelectorAll("p").length).toBe(0);
    expect(root.querySelector("h3")!.textContent).toBe("Minor");
  } finally {
    h.destroy();
    root.remove();
  }
});

test("G-C2 fallback proof: blockTag returns 'p' for any unmapped type (mutation reference)", () => {
  // If the "heading-2": "h2" entry is deleted from TAGS, blockTag('heading-2')
  // returns 'p' (the fallback), causing G-C2 to fail because <h2> is missing
  // and the block silently renders as <p>. This test documents that fallback.
  expect(blockTag("some-unknown-type")).toBe("p");
});
