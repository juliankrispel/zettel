// tools/newsprint/web/turn-editor.ts
//
// The in-turn reply editor: a real @zettel/editor mounted INSIDE a `.turn`, so an edit happens
// where the reply is rather than in a field somewhere else.
//
// It is the surface registry's THIRD member and its first CHURNING one. The document surface
// and the composer are each registered once for the page's life; this one opens and closes on
// every edit, which makes its teardown load-bearing rather than tidy. A missed unregister
// leaves an entry pointing at a destroyed editor and every chord routed to it hits a dead
// object -- silently, because nothing on screen looks wrong. Hence `destroy()` releases the
// registration and the toolbar together, and the leak gate in turn-editor.test.ts runs eight
// open/close cycles ending alternately in Save and Cancel.
//
// WHY IT LIVES HERE rather than inline in main.ts: main.ts runs fetch/EventSource/
// location.search at module top level and cannot be imported by a test, so anything that only
// exists there is ungated by construction. The same reason composer.ts, writes.ts and
// floating-toolbar.tsx are siblings rather than inhabitants of main.ts.
import { createAllocator } from "@zettel/model";
import type { Editor } from "@zettel/editor";
import type { ReplyBlock, ReplyInputBlock } from "@zettel/marginalia";
import { attachFloatingToolbar } from "./floating-toolbar.tsx";
import { REPLY_FEATURES, registerSurface } from "./surfaces.ts";
import { createReplyEditor } from "./reply-editor.ts";
import { replyBlocksFromDoc, replyBlocksToDoc } from "./reply-doc.ts";
import { matchShortcut } from "./shortcuts.ts";

export interface TurnEditor {
  /** The reply being edited. */
  readonly handle: string;
  /** The live editor -- a GETTER's worth of value, exposed for the registry's routing gates. */
  readonly editor: Editor;
  /** The current draft as structured reply blocks. */
  blocks(): readonly ReplyInputBlock[];
  focus(): void;
  /** Report the edit. Does NOT tear down -- the caller decides what a save means. */
  save(): void;
  /** Abandon the edit. Does NOT tear down, for the same reason. */
  cancel(): void;
  destroy(): void;
}

export const mountTurnEditor = (opts: {
  readonly host: HTMLElement;
  readonly handle: string;
  readonly blocks: readonly ReplyBlock[];
  onSave(handle: string, blocks: readonly ReplyInputBlock[]): void;
  onCancel(): void;
}): TurnEditor => {
  opts.host.replaceChildren();

  // Through `createReplyEditor`, never `createEditor` directly. This surface is exactly why that
  // module exists: it mounted its own editor with no capabilities, so Tab nested a `- one
  // - two` reply opened for edit and `writer.editReplyBlocks` then refused the save ("replies take
  // flat lists today"). Unlike the composer -- whose block vocabulary is still empty, making its
  // guard inert until Task 10 -- this surface seeds from a SAVED reply, so the door was open on
  // real content the day it was written. See reply-editor.ts.
  const alloc = createAllocator(crypto.randomUUID(), 1);
  const editor = createReplyEditor(opts.host, replyBlocksToDoc(opts.blocks, "edit/local"), alloc);

  const surface = registerSurface({
    host: opts.host,
    editor: () => editor,
    features: REPLY_FEATURES,
  });

  const detachToolbar = attachFloatingToolbar({
    alloc,
    host: opts.host,
    features: REPLY_FEATURES,
    surfaceId: surface.id,
    editor: () => editor,
    getSelection: () => editor.selectionOffsets(),
  });

  const blocks = (): readonly ReplyInputBlock[] => replyBlocksFromDoc(editor.doc);
  const save = (): void => { opts.onSave(opts.handle, blocks()); };
  const cancel = (): void => { opts.onCancel(); };

  // Cmd/Ctrl+Enter saves THIS edit. The listener is on this host, so a keystroke here can
  // never reach the composer's own Cmd/Ctrl+Enter listener on ITS host -- which is the point:
  // with two draft editors live on one pane, a chord meant for one must not file the other.
  // Escape abandons, matching the mention menu's own dismissal.
  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.key === "Escape") { e.preventDefault(); cancel(); return; }
    if (!matchShortcut("send", e)) return;
    e.preventDefault();
    save();
  };
  opts.host.addEventListener("keydown", onKeyDown);

  return {
    handle: opts.handle,
    editor,
    blocks,
    focus: () => { opts.host.focus(); },
    save,
    cancel,
    destroy() {
      opts.host.removeEventListener("keydown", onKeyDown);
      detachToolbar();
      surface.unregister();
      editor.destroy();
    },
  };
};
