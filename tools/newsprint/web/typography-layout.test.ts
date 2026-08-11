// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, expect, test } from "vitest";

const css = readFileSync(resolve(process.cwd(), "tools/newsprint/web/newsprint.css"), "utf8");

afterEach(() => {
  document.head.replaceChildren();
  document.body.replaceChildren();
});

const headingMargins = (markup: string): number[] => {
  const style = document.createElement("style");
  style.textContent = css;
  document.head.append(style);

  const editor = document.createElement("div");
  editor.id = "editor";
  editor.innerHTML = markup;
  document.body.append(editor);

  const margins = [...editor.querySelectorAll("h1, h2, h3")]
    .map((heading) => Number.parseFloat(getComputedStyle(heading).marginTop));
  editor.remove();
  style.remove();
  return margins;
};

test("document headings have hierarchical top rhythm between blocks", () => {
  const [h1, h2, h3] = headingMargins(`
    <p>Lead-in</p><h1>Part</h1>
    <p>Lead-in</p><h2>Section</h2>
    <p>Lead-in</p><h3>Subsection</h3>
  `);

  expect(h1).toBeGreaterThan(h2!);
  expect(h2).toBeGreaterThan(h3!);
  expect(h3).toBeGreaterThan(0);
});

test("a heading at the start of the document adds no leading whitespace", () => {
  expect(headingMargins("<h1>Part</h1>")).toEqual([0]);
  expect(headingMargins("<h2>Section</h2>")).toEqual([0]);
  expect(headingMargins("<h3>Subsection</h3>")).toEqual([0]);
});
