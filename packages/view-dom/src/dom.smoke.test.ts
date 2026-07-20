// @vitest-environment jsdom
import { test, expect } from "vitest";
import { VIEW_DOM } from "./index.js";
test("view-dom package resolves and jsdom document exists", () => {
  expect(VIEW_DOM).toBe("0.0.0");
  const el = document.createElement("div"); el.textContent = "x";
  expect(el.textContent).toBe("x");
});
