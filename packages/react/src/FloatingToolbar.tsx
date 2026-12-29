import { useEffect, useState, type CSSProperties, type MouseEvent, type ReactElement, type ReactNode } from "react";
import type { Editor } from "@zettel/editor";
import { shallowEqual, useEditorState, useSelectionRect } from "./hooks.ts";

export interface FloatingToolbarProps {
  readonly editor: Editor;
  /** Accessible label for the toolbar (default: `"Formatting toolbar"`). */
  readonly ariaLabel?: string | undefined;
  /** Vertical gap in pixels above the active selection (default: 8). */
  readonly offset?: number | undefined;
  readonly className?: string | undefined;
  readonly style?: CSSProperties | undefined;
  readonly children?: ReactNode | undefined;
}

/**
 * Floating selection toolbar positioned above any non-collapsed selection in `editor`.
 * Cancels `mousedown` so clicking formatting buttons never steals selection from the editor,
 * and dismisses on `Escape` until the selection changes.
 */
export const FloatingToolbar = ({
  editor,
  ariaLabel = "Formatting toolbar",
  offset = 8,
  className,
  style,
  children,
}: FloatingToolbarProps): ReactElement | null => {
  const rangeKey = useEditorState(
    editor,
    (e) => {
      const sel = e.selectionOffsets();
      return sel !== null && sel.from !== sel.to ? `${sel.from}:${sel.to}` : null;
    },
    shallowEqual,
  );
  const rect = useSelectionRect(editor);
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);

  useEffect(() => {
    if (rangeKey === null) setDismissedKey(null);
  }, [rangeKey]);

  const visible = rangeKey !== null && rect !== null && dismissedKey !== rangeKey;

  useEffect(() => {
    if (!visible) return;
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === "Escape") {
        e.preventDefault();
        setDismissedKey(rangeKey);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [visible, rangeKey]);

  if (!visible) return null;

  const preventFocusLoss = (e: MouseEvent<HTMLDivElement>): void => {
    e.preventDefault();
  };

  return (
    <div
      role="toolbar"
      aria-label={ariaLabel}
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
