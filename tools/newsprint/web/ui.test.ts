// @vitest-environment jsdom
/** @jsxImportSource preact */
import { h, render } from "preact";
import { afterEach, expect, test, vi } from "vitest";
import { Button, Tooltip, placeTooltip } from "./ui.tsx";

afterEach(() => {
  render(null, document.body);
  document.body.replaceChildren();
});

test("tooltip hides when focus leaves the window", async () => {
  const host = document.createElement("div");
  document.body.append(host);

  render(
    h(Tooltip, {
      label: "Invite agent",
      children: (props) => h("button", { ...props, type: "button" }, "Invite"),
    }),
    host,
  );

  const root = host.querySelector<HTMLElement>(".ui-tooltip-root")!;
  const button = host.querySelector<HTMLButtonElement>("button")!;

  button.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
  await vi.waitFor(() => expect(root.classList.contains("is-visible")).toBe(true));

  window.dispatchEvent(new Event("blur"));
  await vi.waitFor(() => expect(root.classList.contains("is-visible")).toBe(false));
});

test("button tooltip hides after activating the button", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const onClick = vi.fn();

  render(h(Button, { tooltip: "Copy invite", onClick }, "Invite"), host);

  const root = host.querySelector<HTMLElement>(".ui-tooltip-root")!;
  const button = host.querySelector<HTMLButtonElement>("button")!;

  button.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
  await vi.waitFor(() => expect(root.classList.contains("is-visible")).toBe(true));

  button.click();
  expect(onClick).toHaveBeenCalledOnce();
  await vi.waitFor(() => expect(root.classList.contains("is-visible")).toBe(false));
});

// ---------------------------------------------------------------------------------------------
// WHERE A TOOLTIP GOES. Measured, not declared.
//
// jsdom does no layout, so the component cannot be gated by rendering it and reading positions --
// which is exactly why the arithmetic is a pure function taking rectangles. Same reason
// `placeToolbar` is one, and the same shape of test.
//
// What this replaced was a list of PLACES in the stylesheet -- the masthead, the pane buttons, the
// pane's sticky header -- each pinning one location's tooltip. That list is unfinishable: every
// new control somewhere new needs another line, and the line nobody writes is the one a reader
// points at. It also produced a decorative gate: a CSS-text assertion for
// `header#masthead .ui-tooltip` went on passing when the selector was renamed to
// `.ui-tooltip-DISABLED`, because the old string is a prefix of the new one. Behaviour, not text.
// ---------------------------------------------------------------------------------------------
const VIEWPORT = { width: 1000, height: 800 };
const TIP = { width: 200, height: 40 };
const anchorAt = (left: number, top: number, width = 30, height = 30) =>
  ({ left, top, width, bottom: top + height });

test("a tooltip opens above when there is room -- between the pointer and the control", () => {
  expect(placeTooltip(anchorAt(500, 400), TIP, VIEWPORT).side).toBe("above");
});

test("against the TOP edge it opens downward instead of off-screen", () => {
  // The masthead IS the top edge. Every one of its tooltips was clipped to a sliver, on a header
  // whose controls are glyphs -- the one place a label is the only naming there is.
  expect(placeTooltip(anchorAt(500, 8), TIP, VIEWPORT).side).toBe("below");
  expect(placeTooltip(anchorAt(500, 0), TIP, VIEWPORT).side).toBe("below");
});

test("against the RIGHT edge it aligns to the control rather than centring over the edge", () => {
  // Measured at 1920px before the fix: a right edge of 2024.
  expect(placeTooltip(anchorAt(970, 400), TIP, VIEWPORT).align).toBe("end");
  expect(placeTooltip(anchorAt(500, 400), TIP, VIEWPORT).align).toBe("center");
});

test("against the LEFT edge it aligns the other way", () => {
  expect(placeTooltip(anchorAt(0, 400), TIP, VIEWPORT).align).toBe("start");
});

test("a corner is both at once", () => {
  // The menu glyph in the top-left is exactly this, and a fix that handled one axis would have
  // left it clipped on the other.
  expect(placeTooltip(anchorAt(2, 2), TIP, VIEWPORT)).toEqual({ side: "below", align: "start" });
  expect(placeTooltip(anchorAt(975, 2), TIP, VIEWPORT)).toEqual({ side: "below", align: "end" });
});

test("with room on neither side it picks the roomier one rather than defaulting", () => {
  // A viewport shorter than the tooltip itself. Defaulting would clip the label whole at one end;
  // choosing the larger gap clips it at one edge and leaves the rest readable.
  const shallow = { width: 1000, height: 60 };
  expect(placeTooltip(anchorAt(500, 40, 30, 15), TIP, shallow).side).toBe("above");
  expect(placeTooltip(anchorAt(500, 5, 30, 15), TIP, shallow).side).toBe("below");
});

test("a tooltip wider than the window still resolves to one edge, never to nothing", () => {
  const wide = { width: 120, height: 40 };
  expect(["start", "end"]).toContain(placeTooltip(anchorAt(60, 400), { width: 300, height: 40 }, wide).align);
});
