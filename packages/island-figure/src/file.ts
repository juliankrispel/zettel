/// <reference lib="dom" />
import { bindFileStatus } from "./asset-status.js";
import { defineIsland } from "@zettel/model";
import { view } from "@zettel/view-dom/island-view";

/** What a file island holds: where its bytes are, and the name and size it shows. */
export interface FileProps {
  /** The file's path: `assets/` then its 64-hex-digit hash and `.bin`. */
  readonly asset: string;
  /** The name it downloads as: 1–255 characters, no control characters or slashes. */
  readonly name: string;
  /** Its size in bytes: a whole number, 0 or more. */
  readonly bytes: number;
}
/** Whether `value` is a valid `FileProps`, every rule its fields' docs give checked. */
export const isFileProps =(value: { asset?: unknown; name?: unknown; bytes?: unknown }): value is FileProps =>
  typeof value.asset === "string" && /^assets\/[a-f0-9]{64}\.bin$/.test(value.asset)
  && typeof value.name === "string" && value.name.length > 0 && value.name.length <= 255
  && !/[\x00-\x1f\x7f/\\]/.test(value.name)
  && typeof value.bytes === "number" && Number.isSafeInteger(value.bytes) && value.bytes >= 0;

const escape = (value: string): string => value.replace(/[&<>"']/g, c =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '\"': "&quot;", "'": "&#39;" })[c]!);

/** Shared by the editable island and saved replies; file bytes are always downloads. */
export const fileCardHtml = (props: { asset?: unknown; name?: unknown; bytes?: unknown }): string => {
  if (!isFileProps(props)) return '<span role="alert">File unavailable: invalid attachment</span>';
  const size = props.bytes < 1024 ? `${props.bytes} B`
    : props.bytes < 1024 * 1024 ? `${(props.bytes / 1024).toFixed(1)} KB`
    : `${(props.bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `<a class="file-download" href="${props.asset}" download="${escape(props.name)}" style="font:14px/1.4 var(--font-talk,system-ui);display:flex;align-items:center;gap:12px;padding:12px 16px;border:1px solid currentColor;border-radius:6px;color:inherit;text-decoration:none;max-width:100%;box-sizing:border-box"><span aria-hidden="true">↓</span><span style="min-width:0;overflow-wrap:anywhere"><strong>${escape(props.name)}</strong><small style="display:block;opacity:.7">${size} · Download</small></span></a>`;
};

/** The file card a host lists in `views` and its schema declares; without it listed the island
 *  is drawn as the `￼` placeholder, with no error. */
export const file = view(defineIsland("file"), (node, ctx) => {
  const card = document.createElement("div");
  card.className = "file-element";
  card.innerHTML = fileCardHtml(node.props);
  // As output, the download link alone: no status, no request, no listener.
  if (!ctx.editable) return card;
  card.tabIndex = 0;
  const link = card.querySelector<HTMLAnchorElement>("a.file-download");
  if (link) bindFileStatus(link);
  // Focusing the card selects its opaque position; the link retains native download behavior.
  card.addEventListener("focus", () => {
    const range = document.createRange();
    range.selectNode(card);
    const selection = document.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  });
  return card;
});
