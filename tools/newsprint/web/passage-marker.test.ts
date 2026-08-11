// @vitest-environment jsdom
import { afterEach, expect, test } from "vitest";
import { createPassageMarker } from "./passage-marker.ts";

afterEach(() => {
  document.body.replaceChildren();
});

test("marking a second passage removes the first passage's mark", () => {
  const firstTarget = document.createElement("p");
  firstTarget.textContent = "First passage";
  const secondTarget = document.createElement("p");
  secondTarget.textContent = "Second passage";
  document.body.append(firstTarget, secondTarget);

  const originalGetClientRects = Range.prototype.getClientRects;
  Range.prototype.getClientRects = () => [new DOMRect(24, 40, 120, 24)] as unknown as DOMRectList;
  try {
    const marker = createPassageMarker();

    marker.mark(firstTarget);
    const firstMark = document.querySelector<HTMLElement>("[data-passage-marker-line]");
    expect(firstMark).not.toBeNull();

    marker.mark(secondTarget);

    expect(firstMark?.isConnected).toBe(false);
    expect(document.querySelectorAll("[data-passage-marker-line]")).toHaveLength(1);
    marker.destroy();
  } finally {
    Range.prototype.getClientRects = originalGetClientRects;
  }
});
