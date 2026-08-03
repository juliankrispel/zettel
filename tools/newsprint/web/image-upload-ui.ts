import type { PendingImage } from "./image-ingest.ts";

/** View-local upload placeholders; deliberately outside the editor's model-owned DOM. */
export const createImageUploadPresenter = (host: HTMLElement): {
  pending(image: PendingImage): void;
  settled(id: string): void;
} => {
  const elements = new Map<string, HTMLElement>();
  return {
    pending(upload) {
      const figure = document.createElement("figure");
      figure.className = "image-upload-placeholder";
      figure.dataset["uploadId"] = upload.id;
      figure.setAttribute("role", "status");
      if (upload.previewSrc !== undefined) {
        const image = document.createElement("img");
        image.src = upload.previewSrc;
        image.alt = "";
        figure.append(image);
      }
      const label = document.createElement("figcaption");
      label.append(
        Object.assign(document.createElement("strong"), { textContent: "Uploading image" }),
        document.createTextNode(upload.alt === "" ? "…" : ` — ${upload.alt}`),
      );
      figure.append(label);
      elements.set(upload.id, figure);
      host.append(figure);
      host.hidden = false;
    },
    settled(id) {
      elements.get(id)?.remove();
      elements.delete(id);
      host.hidden = elements.size === 0;
    },
  };
};
