import { attachBlockMenu } from "./block-menu.tsx";
import type { SurfaceFeatures } from "./surfaces.ts";
import { matchShortcut, shortcutFor, shortcutTooltip } from "./shortcuts.ts";
import { blockKeyAt, boundaryAfterBlock, type Editor } from "@zettel/editor";
import { isFileProps, type FileProps } from "@zettel/island-figure";
import { bodyEndOffset } from "@zettel/marginalia";
import { island, marker, spliceAt, serializePositionId, type Allocator } from "@zettel/model";

export const uploadFile = async (base: string, file: File): Promise<FileProps> => {
  if (file.size > 25 * 1024 * 1024) throw new Error("Files must be 25 MiB or smaller.");
  // Paths are never supplied by the client. The original name lives only in the record.
  const name = file.name.replace(/[\x00-\x1f\x7f/\\]/g, "_").slice(0, 255) || "file";
  const response = await fetch(`${base.replace(/\/$/, "")}/file`, {
    method: "POST", headers: { "content-type": "application/octet-stream" }, body: file,
  });
  const value = await response.json();
  if (!response.ok) throw new Error(typeof value.error === "string" ? value.error : `Upload failed (${response.status}).`);
  const stored = { asset: value.path, name, bytes: value.bytes };
  if (!isFileProps(stored) || stored.bytes !== file.size) throw new Error("The server returned an invalid file receipt.");
  return stored;
};

/** One picker for every mounted record or draft. Uses the editor's commit and undo loop. */
export const installFileIngest = (host: HTMLElement, editor: Editor, alloc: Allocator, menuFeatures?: SurfaceFeatures): (() => void) => {
  const doc = host.ownerDocument;
  const controls = doc.createElement("div");
  controls.className = "file-upload-controls";
  const button = doc.createElement("button");
  button.type = "button";
  button.textContent = "Attach file";
  button.className = "file-upload-button";
  button.dataset.shortcutHome = "attach-file";
  button.title = shortcutTooltip("attach-file", "Attach file");
  button.setAttribute("aria-keyshortcuts", shortcutFor("attach-file").ariaKeyShortcuts);
  const input = doc.createElement("input");
  input.type = "file";
  input.multiple = true;
  input.hidden = true;
  input.setAttribute("aria-label", "Attach files");
  const status = doc.createElement("span");
  status.setAttribute("role", "status");
  if (!menuFeatures) controls.append(button);
  controls.append(input, status);
  host.after(controls);
  const syncVisibility = () => { controls.hidden = !!host.closest("[hidden], [inert], [contenteditable=false]") || (!!menuFeatures && !status.textContent); };
  const visibility = new MutationObserver(syncVisibility);
  visibility.observe(host, { attributes: true, attributeFilter: ["hidden", "inert", "contenteditable"] });
  syncVisibility();
  let destroyed = false;
  let anchor: string | undefined;
  const currentAnchor = (): string | undefined => {
    const range = editor.selectionOffsets();
    return range === null ? undefined : blockKeyAt(editor.doc, range.to) ?? undefined;
  };
  // Preserve the caret while the native picker owns focus.
  button.addEventListener("mousedown", e => { e.preventDefault(); });
  const open = () => {
    if (destroyed || pending > 0 || host.closest("[hidden], [inert], [contenteditable=false]") || editor.isComposing()) return;
    anchor = currentAnchor(); input.click();
  };
  button.addEventListener("click", open);
  const onKey = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || !matchShortcut("attach-file", event)) return;
    event.preventDefault(); open();
  };
  host.addEventListener("keydown", onKey);
  const detachMenu = menuFeatures && attachBlockMenu({
    host, editor: () => editor, alloc, features: menuFeatures, preferBelow: true, commands: { attachFile: open },
    onError: error => { status.textContent = error instanceof Error ? error.message : String(error); status.setAttribute("role", "alert"); syncVisibility(); },
  });
  input.addEventListener("change", () => { void addFiles([...input.files ?? []], anchor); input.value = ""; });

  let queue = Promise.resolve();
  let pending = 0;
  const beforeDeparture = (event: Event): void => { if (pending > 0) event.preventDefault(); };
  doc.defaultView?.addEventListener("colophon:prepare-rename", beforeDeparture);
  const addFiles = (files: readonly File[], initialAnchor: string | undefined): Promise<void> => {
    const recordUrl = doc.location.pathname;
    const base = `${doc.location.origin}${recordUrl.replace(/\/+$/, "")}`;
    pending++;
    queue = queue.then(async () => {
      let after = initialAnchor;
      for (const file of files) {
        if (destroyed) return;
        button.disabled = true;
        status.setAttribute("role", "status");
        status.textContent = `Uploading ${file.name}…`;
        syncVisibility();
        try {
          const stored = await uploadFile(base, file);
          if (destroyed || doc.location.pathname !== recordUrl) throw new Error("The editor changed during upload; file not added.");
          const at = after === undefined ? bodyEndOffset(editor.doc) : boundaryAfterBlock(editor.doc, after);
          if (at === null) throw new Error("The insertion block was removed; file not added.");
          const block = alloc.alloc(1)[0]!;
          editor.dispatchRoot(spliceAt(editor.doc, at, 0, [
            marker(block, "paragraph"), island(alloc.alloc(1)[0]!, "file", { ...stored }, {}),
            marker(alloc.alloc(1)[0]!, "paragraph"),
          ]), { select: { lo: at + 3, hi: at + 3 } });
          after = serializePositionId(block);
          host.dispatchEvent(new Event("input", { bubbles: true }));
          status.textContent = "";
        } catch (error) {
          if (!destroyed) { status.textContent = error instanceof Error ? error.message : String(error); status.setAttribute("role", "alert"); }
          break;
        } finally { button.disabled = false; syncVisibility(); }
      }
    }).finally(() => { pending--; });
    return queue;
  };
  return () => { doc.defaultView?.removeEventListener("colophon:prepare-rename", beforeDeparture); destroyed = true; detachMenu?.(); host.removeEventListener("keydown", onKey); visibility.disconnect(); controls.remove(); };
};
