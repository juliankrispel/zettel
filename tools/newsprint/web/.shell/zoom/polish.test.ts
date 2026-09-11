// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { installThemeControl } from "../../theme.ts";
import { owedSentence } from "./topbar.ts";
const css = readFileSync("tools/newsprint/web/.shell/zoom.css", "utf8");
const rule = (selector: string) => {
  const start = css.indexOf(selector + " {");
  expect(start, selector).toBeGreaterThanOrEqual(0);
  return css.slice(start, css.indexOf("}", start));
};
test("polish: title clipping and muted disambiguation CSS", () => {
  expect(rule(".zoom-doc-title")).toMatch(/white-space: nowrap/);
  expect(rule(".zoom-doc-title")).toMatch(/text-overflow: ellipsis/);
  expect(rule(".zoom-doc-title")).toMatch(/overflow: hidden/);
  expect(rule(".zoom-doc-source")).toContain("color: var(--ink-muted)");
});
test("polish: document type and spacing contract (browser scene checks computed styles)", () => {
  const editor = rule("#zoom-page #editor");
  for (const value of ["--size-title: 26px", "--size-h2: 19px", "--size-body: 17px", "--leading-body: 162%", "font-weight: 400"]) expect(editor).toContain(value);
  expect(rule("#zoom-page #editor h1")).toContain("line-height: 32px");
  expect(rule("#zoom-page #editor h2")).toContain("line-height: 26px");
  expect(rule("#zoom-page #editor h3")).toContain("font-size: var(--size-body)");
  expect(rule("#zoom-page #editor > * + *")).toContain("margin-top: 18px");
  expect(rule("#zoom-page #editor > * + h2")).toContain("margin-top: 24px");
});
test("polish: suggestion blocks reduce conversation grounds even with an open door", () => {
  const reduced = rule("#editor [data-open-suggestion] .zthread[data-conversation]");
  expect(reduced).toContain("background: transparent");
  expect(reduced).toContain("text-decoration-style: dotted");
});
test("polish: document markers use text ink", () => {
  expect(rule("#zoom-page #editor li::marker")).toContain("color: var(--ink)");
});
test("polish: theme name and tooltip say current mode and next action through a full cycle", () => {
  const host = document.body.appendChild(document.createElement("div"));
  const control = installThemeControl(host, { storage: null, media: { matches: false } });
  try {
    for (const [mode, next] of [["system (light)", "light"], ["light", "dark"], ["dark", "system"]]) {
      const button = host.querySelector<HTMLButtonElement>("button")!;
      expect(button.getAttribute("aria-label")).toBe(`Theme: ${mode}. Activate for ${next} theme`);
      expect(button.title).toBe(button.getAttribute("aria-label"));
      button.click();
    }
  } finally { control.destroy(); host.remove(); }
});
test("polish: attention dot names its destination and has hover, focus and pointer affordances", () => {
  expect(owedSentence(2)).toBe("2 waiting on you · Open the first waiting conversation");
  expect(rule(".zoom-state-dot")).toContain("cursor: pointer");
  expect(rule(".zoom-state-dot:hover")).toContain("outline:");
  expect(rule(".zoom-state-dot:focus-visible")).toContain("outline:");
});


test("walk 7: the same chip dress on turns, drafts and menu names", () => {
  const chip = rule(".zoom-mention-name");
  expect(chip).toContain("padding: 3px 5px");
  expect(chip).toContain("border-radius: var(--radius-sheet)");
  expect(chip).toContain("color-mix(in srgb, var(--identity) 10%, transparent)");
});
test("walk 8: Reply is disclosed by hover and keyboard focus", () => {
  expect(rule(".zoom-turn-reply")).toContain("opacity: 0");
  expect(css).toContain(".zoom-turn:focus-within .zoom-turn-reply");
});
test("walk 16: back control starts at the reading column, within its bounds", () => {
  expect(rule("#zoom-back")).toContain("right: 100%");
  expect(rule("#zoom-back")).toContain("width: 76px");
  expect(rule("#zoom-page")).toContain("margin-left: max(76px,");
});
