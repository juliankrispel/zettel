import { h, render } from "preact";
import type { PendingImage } from "./image-ingest.ts";
import { ImageUploadView } from "./image-upload-view.tsx";

/** View-local upload state, rendered outside the editor-owned DOM. */
export const createImageUploadPresenter = (host: HTMLElement): {
  pending(image: PendingImage): void;
  settled(id: string): void;
} => {
  const uploads = new Map<string, PendingImage>();
  const paint = (): void => {
    render(h(ImageUploadView, { uploads: [...uploads.values()] }), host);
    host.hidden = uploads.size === 0;
  };
  return {
    pending(upload) {
      uploads.set(upload.id, upload);
      paint();
    },
    settled(id) {
      uploads.delete(id);
      paint();
    },
  };
};
