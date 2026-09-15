import type { Shelf } from "../../zettel-cli/src/shelf-names.ts";
import { mountConversation } from "./boot.ts";
import type { EditorMount } from "./editor-mount-contract.ts";

type ConversationOptions = Parameters<typeof mountConversation>[0];

export type EditorMountSession = Omit<
  ConversationOptions,
  "doc" | "editorHost" | "shelf"
> & { readonly founder?: string; readonly shelf: () => Shelf | null };

// Importing this module runs boot.ts's island registrations and nothing page-specific. DOM,
// network and listener work begins only when the returned mount is called.
export const createEditorMount = (session: EditorMountSession): EditorMount => {
  const { shelf, founder: _founder, ...options } = session;
  return (record, element, callbacks) => {
    const editor = mountConversation({
      ...options,
      doc: record,
      editorHost: element,
      shelf,
    });
    editor.onCommit(callbacks.onCommit);
    return editor;
  };
};
