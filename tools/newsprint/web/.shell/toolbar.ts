import type { EditorMount } from "../editor-mount-contract.ts";
import type { EditorMountSession } from "../editor-mount.ts";
import { attachFloatingToolbar } from "../floating-toolbar.tsx";
import { handleMarkdownKeydown } from "../input-rules-wiring.ts";
import { createAllocator } from "@zettel/model";
import { DOCUMENT_FEATURES, registerSurface } from "../surfaces.ts";

type CreateEditorMount = (session: EditorMountSession) => EditorMount;
type CommentCallback = (from: number, to: number) => void;

export const withShellToolbar = (
  createMount: CreateEditorMount,
  comment?: () => CommentCallback | undefined,
): CreateEditorMount => (session) => {
  const alloc = session.alloc ?? createAllocator(session.agent, 1);
  const mount = createMount({ ...session, alloc });
  return (record, host, callbacks) => {
    const editor = mount(record, host, callbacks);
    const onComment = comment?.();
    const features = { ...DOCUMENT_FEATURES, comment: onComment !== undefined };
    const surface = registerSurface({ host, editor: () => editor, features });
    const onKeyDown = (event: KeyboardEvent): void => {
      handleMarkdownKeydown(event, {
        editor: () => editor,
        alloc,
        composing: () => editor.isComposing(),
        features,
      });
    };
    host.addEventListener("keydown", onKeyDown);
    const detach = attachFloatingToolbar({
      alloc,
      host,
      surfaceId: surface.id,
      features,
      editor: () => editor,
      getSelection: () => editor.selectionOffsets(),
      ...(onComment === undefined ? {} : { onComment }),
    });
    const destroy = editor.destroy.bind(editor);
    let live = true;
    editor.destroy = () => {
      if (!live) return;
      live = false;
      try {
        host.removeEventListener("keydown", onKeyDown);
        detach();
      }
      finally {
        surface.unregister();
        destroy();
      }
    };
    return editor;
  };
};
