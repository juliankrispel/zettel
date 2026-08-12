// @vitest-environment jsdom
import { afterEach, expect, test } from "vitest";
import { installImageZoom } from "./image-zoom.ts";

afterEach(() => {
  document.body.replaceChildren();
  document.body.className = "";
});

const fixture = (): { host: HTMLElement; figure: HTMLElement; image: HTMLImageElement } => {
  const host = document.createElement("main");
  const figure = document.createElement("figure");
  figure.tabIndex = 0;
  const media = document.createElement("div");
  media.className = "fig-media";
  const image = document.createElement("img");
  image.src = "/assets/example.png";
  image.alt = "Architecture map";
  const caption = document.createElement("figcaption");
  caption.textContent = "How the pieces connect";
  media.append(image);
  figure.append(media, caption);
  host.append(figure);
  document.body.append(host);
  return { host, figure, image };
};

test("clicking figure media leaves its atomic selection visible", () => {
  const { host, figure, image } = fixture();
  const zoom = installImageZoom(host);
  const media = image.closest<HTMLElement>(".fig-media")!;
  media.addEventListener("pointerdown", (event) => {
    event.preventDefault();
    figure.focus();
  });

  image.dispatchEvent(new MouseEvent("pointerdown", { button: 0, bubbles: true, cancelable: true }));
  image.click();

  expect(document.activeElement).toBe(figure);
  expect(zoom.dialog.open).toBe(false);
  expect(document.body.classList.contains("is-image-zoom-open")).toBe(false);
  zoom.destroy();
});

test("the figure's explicit magnify control opens a labelled viewer with real zoom controls", () => {
  const { host, figure, image } = fixture();
  const zoom = installImageZoom(host);

  expect(image.dataset["imageZoom"]).toBe("available");
  expect(image.title).toBe("");
  const open = figure.querySelector<HTMLButtonElement>(".image-zoom-door")!;
  expect(open).not.toBeNull();
  expect(open.getAttribute("aria-label")).toBe("Open image viewer");
  open.click();

  expect(zoom.dialog.open).toBe(true);
  expect(document.body.classList.contains("is-image-zoom-open")).toBe(true);
  expect(zoom.dialog.getAttribute("aria-label")).toBe("Architecture map image viewer");
  expect(zoom.dialog.querySelector<HTMLImageElement>(".image-zoom-image")?.src).toBe(image.src);
  expect(zoom.dialog.querySelector(".image-zoom-caption")?.textContent).toBe("How the pieces connect");
  expect(zoom.dialog.querySelector(".image-zoom-reset")?.textContent).toBe("100%");

  zoom.dialog.querySelector<HTMLButtonElement>(".image-zoom-in")?.click();
  expect(zoom.dialog.dataset["scale"]).toBe("1.5");
  expect(zoom.dialog.querySelector(".image-zoom-reset")?.textContent).toBe("150%");
  zoom.dialog.querySelector<HTMLButtonElement>(".image-zoom-reset")?.click();
  expect(zoom.dialog.dataset["scale"]).toBe("1");

  zoom.dialog.querySelector<HTMLButtonElement>(".image-zoom-close")?.click();
  expect(zoom.dialog.open).toBe(false);
  expect(document.body.classList.contains("is-image-zoom-open")).toBe(false);
  zoom.destroy();
});

test("a focused figure opens by keyboard and Escape closes back to it", () => {
  const { host, figure } = fixture();
  const zoom = installImageZoom(host);
  figure.focus();
  figure.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));

  expect(zoom.dialog.open).toBe(true);
  expect(figure.getAttribute("aria-keyshortcuts")).toBe("Enter");
  zoom.dialog.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  expect(zoom.dialog.open).toBe(false);
  expect(document.activeElement).toBe(figure);
  zoom.destroy();
});

test("enhancement is idempotent and destroy removes its figure controls", () => {
  const { host, figure } = fixture();
  const zoom = installImageZoom(host);
  host.append(document.createTextNode("trigger observer"));

  expect(figure.querySelectorAll(".image-zoom-door")).toHaveLength(1);
  zoom.destroy();
  expect(figure.querySelector(".image-zoom-door")).toBeNull();
});
