// tools/newsprint/web/reply-editor.ts
//
// ONE PLACE A REPLY SURFACE IS BORN.
//
// Two surfaces carry `REPLY_FEATURES`: the composer (a new reply) and the in-turn editor (an
// existing one, opened for edit). They mounted their editors with byte-identical options and no
// shared constructor, which is how the first cut of "bound every door" gated one of them and not
// the other -- and it gated the INERT one. The composer cannot type a list until Task 10 opens
// its block vocabulary; the in-turn editor seeds directly from saved reply blocks, so a list
// arrives as a real list and Tab could otherwise nest it into a shape the builder refuses.
//
// The lesson was not "check the other file". A checklist would have to be re-run every time a
// fourth reply surface is written. So this is the house law instead: DELEGATE SO ABSENCE IS
// UNCONSTRUCTIBLE, DON'T GUARD. A reply editor that has not been told what it may build can no
// longer be constructed, because there is nowhere left to construct one.
//
// It stays out of `surfaces.ts` on purpose: that module is PURE (it builds no DOM, constructs no
// editor, registers no listener), and that purity is what makes it cheap to gate. This module is
// the impure counterpart -- it constructs -- and it registers nothing, because who registers,
// with which host, and for how long is still each surface's own business (the composer registers
// once for the page's life; the in-turn editor churns per edit).
import { installFileIngest } from "./file-ingest.ts";
import { boundaryAfterBlock, blockKeyAt, createEditor, type Editor } from "@zettel/editor";
import { createAllocator, doc as makeDoc, island, marker, positionCount, serializePositionId, spliceAt, type Allocator, type Doc } from "@zettel/model";
import { installImageIngest } from "./image-ingest.ts";
import { createFigureCaptionDoors } from "./figure-caption.ts";
import { REPLY_FEATURES, capabilitiesFor } from "./surfaces.ts";

/**
 * Mount a draft editor for a reply, into `host`.
 *
 * `doc` seeds it (the in-turn editor's structured local clone, or a composer draft restored on a
 * thread switch); omitted, the editor starts on its own empty paragraph.
 *
 * The draft doc is LOCAL-ONLY on both surfaces. Its ids are temporary source ids; the durable
 * builder clone-and-remints every run. A caller supplying structural commands shares a fresh
 * local allocator with the editor and keeps it alive across draft restores.
 */
export const createReplyEditor = (host: HTMLElement, doc?: Doc, alloc?: Allocator): Editor => {
  alloc ??= createAllocator(`reply/draft-${crypto.randomUUID()}`, 1);
  const editor = createEditor({
    ...(alloc === undefined ? {} : { agent: alloc.agent, alloc }),
    ...(doc === undefined ? {} : { doc }),
    // Reply images are the same figure islands the document editor mounts.
    registerBuiltinIslands: true,
    // No native `window.prompt` on a page that has no other browser chrome.
    promptFor: (current) => current ?? "https://",
    // WHAT THIS SURFACE MAY BUILD, derived from what a reply may HOLD. The toolbar and the input
    // rules already read `REPLY_FEATURES`; the three gestures `mount` owns itself -- Tab, paste's
    // block-context inheritance, and Enter's quote fold -- could not, because view-dom has no
    // feature table and must not gain one. `capabilitiesFor` is the translation, and this is the
    // only call site of it in the reply half of the app.
    capabilities: capabilitiesFor(REPLY_FEATURES),
  }).mount(host);
  const captionDoors = createFigureCaptionDoors({ host });
  captionDoors.refresh();
  const detachCaptionDoors = editor.onCommit(captionDoors.refresh);
  // This draft belongs to the record in its URL and dies on a thread/record switch. An upload
  // may finish afterwards; its bytes may stay, but it must never insert into a replacement draft.
  const recordUrl = host.ownerDocument.location.pathname;
  const base = `${host.ownerDocument.location.origin}${recordUrl.replace(/\/+$/, "")}`;
  let destroyed = false;
  let notice: HTMLElement | undefined;
  const ingest = installImageIngest({
    host, butler: () => base,
    getInsertionAnchor: () => {
      const selection = editor.selectionOffsets();
      return selection === null ? undefined : blockKeyAt(editor.doc, selection.to) ?? undefined;
    },
    onInsert: (image, alt, afterBlock) => {
      if (destroyed || host.ownerDocument.location.pathname !== recordUrl) {
        throw new Error("the draft changed while this image was uploading; image not added");
      }
      const at = afterBlock === undefined ? positionCount(editor.doc) : boundaryAfterBlock(editor.doc, afterBlock);
      if (at === null) throw new Error("the image insertion block is gone; image not added");
      const alloc = createAllocator(`reply/image-${crypto.randomUUID()}`);
      const block = alloc.alloc(1)[0]!;
      const content = [
        marker(block, "paragraph"),
        island(alloc.alloc(1)[0]!, "figure", { asset: image.path, alt }, {
          caption: makeDoc(marker(alloc.alloc(1)[0]!, "paragraph")),
        }),
        marker(alloc.alloc(1)[0]!, "paragraph"),
      ];
      editor.dispatchRoot(spliceAt(editor.doc, at, 0, content), { select: { lo: at + 3, hi: at + 3 } });
      host.dispatchEvent(new Event("input", { bubbles: true }));
      notice?.remove();
      return serializePositionId(block);
    },
    onError: (error) => {
      if (destroyed) return;
      notice ??= host.ownerDocument.createElement("p");
      notice.setAttribute("role", "alert");
      notice.textContent = error.message;
      host.after(notice);
    },
  });
  const detachFiles = installFileIngest(host, editor, alloc, REPLY_FEATURES);
  const destroy = editor.destroy;
  editor.destroy = () => { destroyed = true; detachCaptionDoors(); detachFiles(); ingest.destroy(); notice?.remove(); destroy(); };
  return editor;
};
