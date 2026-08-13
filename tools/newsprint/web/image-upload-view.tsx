import type { PendingImage } from "./image-ingest.ts";

export const ImageUploadView = ({ uploads }: { readonly uploads: readonly PendingImage[] }) => <>
  {uploads.map((upload) => <figure
    className="image-upload-placeholder"
    data-upload-id={upload.id}
    role="status"
    key={upload.id}
  >
    {upload.previewSrc !== undefined && <img src={upload.previewSrc} alt="" />}
    <figcaption><strong>Uploading image</strong>{upload.alt === "" ? "…" : ` — ${upload.alt}`}</figcaption>
  </figure>)}
</>;
