// @vitest-environment jsdom
import { expect, test } from "vitest";
import { createImageUploadPresenter } from "./image-upload-ui.ts";

test("an uploading image has a visible preview placeholder until that upload settles", () => {
  const host = document.createElement("div");
  host.hidden = true;
  const uploads = createImageUploadPresenter(host);

  uploads.pending({ id: "upload-1", alt: "Architecture map", previewSrc: "blob:preview" });
  expect(host.hidden).toBe(false);
  expect(host.querySelector("[role=status]")?.textContent).toContain("Uploading image — Architecture map");
  expect(host.querySelector("img")?.getAttribute("src")).toBe("blob:preview");

  uploads.settled("upload-1");
  expect(host.hidden).toBe(true);
  expect(host.childElementCount).toBe(0);
});
