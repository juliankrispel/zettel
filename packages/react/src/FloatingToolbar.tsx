import type { CSSProperties, MouseEvent, ReactElement, ReactNode } from "react";
import type { Editor } from "@zettel/editor";
import { useEditorState, useSelectionRect } from "./hooks.ts";

export interface FloatingToolbarProps {
  readonly editor: Editor;
  /** Vertical gap in pixels above the active selection (default: 8). */
  readonly offset?: number | undefined;
  readonly className?: string | undefined;
  readonly style?: CSSProperties | undefined;
  readonly children?: ReactNode | undefined;
}

/**
 * Floating selection toolbar positioned above any non-collapsed selection in `editor`.
 * Cancels `mousedown` so clicking formatting buttons never steals selection from the editor.
 */
export const FloatingToolbar = ({
  editor,
  offset = 8,
  className,
  style,
  children,
}: FloatingToolbarProps): ReactElement | null => {
  const hasRange = useEditorState(editor, (e) => {
    const sel = e.selectionOffsets();
    return sel !== null && sel.from !== sel.to;
  });
  const rect = useSelectionRect(editor);

  if (!hasRange || rect === null) return null;

  const preventFocusLoss = (e: MouseEvent<HTMLDivElement>): void => {
    e.preventDefault();
  };

  return (
    <div
      role="toolbar"
      className={className}
      onMouseDown={preventFocusLoss}
      style={{
        position: "fixed",
        left: `${rect.left + rect.width / 2}px`,
        top: `${Math.max(8, rect.top - offset)}px`,
        transform: "translate(-50%, -100%)",
        zIndex: 1000,
        ...style,
      }}
    >
      {children}
    </div>
  );
};
