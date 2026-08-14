// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, expect, test } from "vitest";

const css = readFileSync(resolve(process.cwd(), "tools/newsprint/web/newsprint.css"), "utf8");
const html = readFileSync(resolve(process.cwd(), "tools/newsprint/web/index.html"), "utf8");

afterEach(() => {
  document.head.replaceChildren();
  document.body.replaceChildren();
});

const zIndexOf = (element: Element): number => Number(getComputedStyle(element).zIndex);

test("masthead flyouts paint above the open study pane", () => {
  const style = document.createElement("style");
  style.textContent = css;
  const masthead = document.createElement("header");
  masthead.id = "masthead";
  const pane = document.createElement("aside");
  pane.id = "pane";
  document.head.append(style);
  document.body.append(masthead, pane);

  expect(zIndexOf(masthead)).toBeGreaterThan(zIndexOf(pane));
});

test("the shipped pane markup has no pointer-blocking scrim or modal role", () => {
  expect(html).not.toContain('id="pane-scrim"');
  expect(html).not.toContain('role="dialog"');
  expect(html).not.toContain("aria-modal");
});

// A test stood here for the leftmost tooltip opening inward, against a
// `.record-summary .ui-tooltip { left: 0 }` rule. Both retired into `ui.tsx`'s `placeTooltip`,
// which measures the control against the window instead of naming the places where the default
// is wrong -- see `ui.test.ts`, where the left edge, the right edge, the top edge, both corners
// and a viewport shorter than the tooltip are each a named case. The old rule was not merely
// redundant: it would have overridden the measurement, forcing a left alignment on a control that
// stops being leftmost the moment the documents pane pushes it inward.

