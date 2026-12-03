// @vitest-environment jsdom
import { test, expect } from "vitest";
import { doc, marker, text, pid } from "@zettel/model";
import { mount } from "@zettel/test-islands/bound";

test("G-C1: heading -> h1 renders as <h1> (regression guard for the existing mapping)", () => {
  const d = doc(marker(pid("a", 0), "heading"), text(pid("a", 1), "Title"));
  const root = document.createElement("div");
  document.body.appendChild(root);
  const h = mount(root, d, { peer: "v" });
  try {
    expect(root.querySelectorAll("h1").length).toBe(1);
    expect(root.querySelector("h1")!.textContent).toBe("Title");
  } finally {
    h.destroy();
    root.remove();
  }
});

test("G-C2: heading-2 -> h2 renders as <h2>", () => {
  const d = doc(marker(pid("a", 0), "heading-2"), text(pid("a", 1), "Sub"));
  const root = document.createElement("div");
  document.body.appendChild(root);
  const h = mount(root, d, { peer: "v" });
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

test("heading-3 -> h3 renders as <h3>", () => {
  const d = doc(marker(pid("a", 0), "heading-3"), text(pid("a", 1), "Minor"));
  const root = document.createElement("div");
  document.body.appendChild(root);
  const h = mount(root, d, { peer: "v" });
  try {
    expect(root.querySelectorAll("h3").length).toBe(1);
    expect(root.querySelectorAll("p").length).toBe(0);
    expect(root.querySelector("h3")!.textContent).toBe("Minor");
  } finally {
    h.destroy();
    root.remove();
  }
});
