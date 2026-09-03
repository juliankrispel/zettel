import type { EditorMount } from "../editor-mount-contract.ts";
import type { EditorMountSession } from "../editor-mount.ts";
import { attachFloatingToolbar } from "../floating-toolbar.tsx";
import { DOCUMENT_FEATURES, registerSurface } from "../surfaces.ts";

type CreateEditorMount = (session: EditorMountSession) => EditorMount;

const features = { ...DOCUMENT_FEATURES, comment: false };

export const withShellToolbar = (createMount: CreateEditorMount): CreateEditorMount => (session) => {
  const mount = createMount(session);
  return (record, host, callbacks) => {
    const editor = mount(record, host, callbacks);
    const surface = registerSurface({ host, editor: () => editor, features });
    const detach = attachFloatingToolbar({
      host,
      surfaceId: surface.id,
      features,
      editor: () => editor,
      getSelection: () => editor.selectionOffsets(),
    });
    const destroy = editor.destroy.bind(editor);
    let live = true;
    editor.destroy = () => {
      if (!live) return;
      live = false;
      try { detach(); }
      finally {
        surface.unregister();
        destroy();
      }
    };
    return editor;
  };
};
