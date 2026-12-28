export { ZettelEditor, type ZettelEditorProps } from "./ZettelEditor.tsx";
export {
  useZettelEditor, useEditorState, useSelectionRect, useDecorations, shallowEqual,
} from "./hooks.ts";
export {
  createPortalStore, usePortalStore, ZettelPortals, reactBlockView, reactIslandView,
  type PortalEntry, type PortalStore, type ReactBlockViewProps, type ReactBlockViewOptions,
  type ReactIslandViewProps, type ReactIslandViewOptions,
} from "./portals.tsx";
