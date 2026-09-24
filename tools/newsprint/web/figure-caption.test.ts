// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { createFigureCaptionDoors } from "./figure-caption.ts";
import { replyBlocksToDoc } from "./reply-doc.ts";
import { createReplyEditor } from "./reply-editor.ts";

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

test("an empty caption gets an overlay door without hover changing figure geometry", () => {
  const style = document.createElement("style");
  style.textContent = css;
  document.head.append(style);
  const { figure, caption } = figureWith("<p><br></p>");
  const frames: FrameRequestCallback[] = [];
  const doors = createFigureCaptionDoors({
    host: document.querySelector<HTMLElement>("#editor")!,
    requestFrame: (callback) => frames.push(callback) - 1,
  });
  doors.refresh();
  frames.shift()!(0);

  const door = figure.querySelector<HTMLButtonElement>(".figure-caption-door")!;
  expect(door).not.toBeNull();
  expect(door.getAttribute("aria-label")).toBe("Add figure caption");
  expect(getComputedStyle(door).position).toBe("absolute");
  expect(getComputedStyle(caption).display).toBe("none");
  expect(css).not.toMatch(/figure:hover\s*>\s*figcaption[^}]+display:\s*block/s);

  door.focus();
  expect(getComputedStyle(caption).display).toBe("none");
  door.click();
  expect(getComputedStyle(caption).display).toBe("block");
  expect(document.activeElement).toBe(caption);
});

test("a written caption remains visible while its figure is idle", () => {
  const style = document.createElement("style");
  style.textContent = css;
  document.head.append(style);
  const { caption } = figureWith("<p>A useful caption</p>");

  expect(getComputedStyle(caption).display).not.toBe("none");
});

test.each(["composer-input", "turn-edit-host"])("%s mounts a collapsed caption and its existing door", async (className) => {
  const style = document.createElement("style");
  style.textContent = css;
  document.head.append(style);
  const host = document.createElement("div");
  host.className = className;
  document.body.append(host);
  const editor = createReplyEditor(host, replyBlocksToDoc([
    { kind: "image", asset: `assets/${"a".repeat(64)}.png`, alt: "Diagram", text: "", marks: [] },
  ]));
  try {
    const figure = host.querySelector<HTMLElement>("figure")!;
    const caption = figure.querySelector<HTMLElement>("figcaption")!;
    expect.soft(getComputedStyle(caption).display).toBe("none");
    await vi.waitFor(() => expect(figure.querySelector(".figure-caption-door")).not.toBeNull());
    const door = figure.querySelector<HTMLButtonElement>(".figure-caption-door")!;
    expect(getComputedStyle(figure).position).toBe("relative");
    expect(getComputedStyle(door).position).toBe("absolute");
    expect(getComputedStyle(door).opacity).toBe("0");
    expect(getComputedStyle(door).pointerEvents).toBe("none");
    door.click();
    expect(getComputedStyle(caption).display).toBe("block");
    expect(document.activeElement).toBe(caption);
    caption.blur();
    await Promise.resolve();
    expect(getComputedStyle(caption).display).toBe("none");
  } finally { editor.destroy(); }
});
