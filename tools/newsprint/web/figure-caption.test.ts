// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, expect, test } from "vitest";

const css = readFileSync(resolve(process.cwd(), "tools/newsprint/web/newsprint.css"), "utf8");

afterEach(() => {
  document.head.replaceChildren();
  document.body.replaceChildren();
});

const figureWith = (captionHtml: string): { figure: HTMLElement; caption: HTMLElement } => {
  const editor = document.createElement("main");
  editor.id = "editor";
  const figure = document.createElement("figure");
  figure.tabIndex = 0;
  const media = document.createElement("div");
  media.className = "fig-media";
  const caption = document.createElement("figcaption");
  caption.contentEditable = "true";
  caption.setAttribute("data-placeholder", "Add caption");
  caption.innerHTML = captionHtml;
  figure.append(media, caption);
  editor.append(figure);
  document.body.append(editor);
  return { figure, caption };
};

test("an empty optional caption occupies no space while its figure is idle", () => {
  const style = document.createElement("style");
  style.textContent = css;
  document.head.append(style);
  const { caption } = figureWith("<p><br></p>");

  expect(getComputedStyle(caption).display).toBe("none");
});

test("focusing an empty figure reveals its Add caption affordance", () => {
  const style = document.createElement("style");
  style.textContent = css;
  document.head.append(style);
  const { figure, caption } = figureWith("<p><br></p>");

  figure.focus();

  expect(document.activeElement).toBe(figure);
  expect(getComputedStyle(caption).display).toBe("block");
});

test("a written caption remains visible while its figure is idle", () => {
  const style = document.createElement("style");
  style.textContent = css;
  document.head.append(style);
  const { caption } = figureWith("<p>A useful caption</p>");

  expect(getComputedStyle(caption).display).not.toBe("none");
});
