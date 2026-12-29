import { useEffect, useId, useState, type CSSProperties, type MouseEvent, type ReactElement } from "react";
import { deleteText, type Editor, type PositionId } from "@zettel/editor";
import { shallowEqual, useEditorState, useSelectionRect } from "./hooks.ts";

export interface SlashMenuItem {
  readonly id: string;
  readonly label: string;
  readonly keywords?: readonly string[] | undefined;
  readonly run: (editor: Editor) => void;
}

export interface SlashMenuProps {
  readonly editor: Editor;
  readonly items: readonly SlashMenuItem[];
  /** Accessible label for the command listbox (default: `"Insert commands"`). */
  readonly ariaLabel?: string | undefined;
  /** Character that opens the menu at block start or after whitespace (default: `"/"`). */
  readonly trigger?: string | undefined;
  /** Vertical gap in pixels below the caret (default: 6). */
  readonly offset?: number | undefined;
  readonly className?: string | undefined;
  readonly style?: CSSProperties | undefined;
}

interface SlashMatch {
  readonly block: PositionId;
  readonly start: number;
  readonly end: number;
  readonly query: string;
}

const findSlashMatch = (editor: Editor, trigger: string): SlashMatch | null => {
  const state = editor.state;
  if (state === undefined || state.selection.kind !== "cursor") return null;
  const { block, offset } = state.selection;
  const before = block.text.slice(0, offset);
  const idx = before.lastIndexOf(trigger);
  if (idx === -1) return null;
  if (idx > 0 && !/\s/.test(before[idx - 1]!)) return null;
  const query = before.slice(idx + trigger.length);
  if (/\s/.test(query)) return null;
  return { block: block.id, start: idx, end: offset, query };
};

const matchesQuery = (item: SlashMenuItem, query: string): boolean => {
  if (query.length === 0) return true;
  const q = query.toLowerCase();
  if (item.label.toLowerCase().includes(q)) return true;
  return item.keywords?.some((kw) => kw.toLowerCase().includes(q)) ?? false;
};

/**
 * Accessible keyboard- and pointer-driven slash command menu anchored to `editor`'s caret via
 * `useSelectionRect`. Reflects `aria-expanded`, `aria-controls`, and `aria-activedescendant`
 * onto the active editor element while open. Selecting an item removes the `/query` trigger text
 * as an undoable edit before running `item.run(editor)`.
 */
export const SlashMenu = ({
  editor,
  items,
  ariaLabel = "Insert commands",
  trigger = "/",
  offset = 6,
  className,
  style,
}: SlashMenuProps): ReactElement | null => {
  const listId = useId();
  const match = useEditorState(editor, (e) => findSlashMatch(e, trigger), shallowEqual);
  const rect = useSelectionRect(editor);
  const [activeIndex, setActiveIndex] = useState(0);
  const [dismissedAt, setDismissedAt] = useState<string | null>(null);

  const matchKey = match === null ? null : `${match.block.peer}:${match.block.counter}:${match.start}`;
  const open = match !== null && rect !== null && dismissedAt !== matchKey;
  const filtered = open ? items.filter((item) => matchesQuery(item, match.query)) : [];
  const clampedIndex = filtered.length === 0 ? 0 : Math.min(activeIndex, filtered.length - 1);
  const activeOption = filtered[clampedIndex];
  const activeOptionId = activeOption !== undefined ? `${listId}-opt-${activeOption.id}` : undefined;

  useEffect(() => {
    setActiveIndex(0);
  }, [match?.query, matchKey]);

  useEffect(() => {
    if (matchKey === null) setDismissedAt(null);
  }, [matchKey]);

  // Wire ARIA combobox/listbox attributes onto the active editor element while the menu is open.
  useEffect(() => {
    if (!open || filtered.length === 0) return;
    const sel = typeof window !== "undefined" ? window.getSelection() : null;
    const anchor = sel?.anchorNode ?? null;
    const el = (anchor instanceof Element ? anchor : anchor?.parentElement)?.closest<HTMLElement>('[contenteditable="true"]') ?? null;
    if (el === null) return;
    el.setAttribute("aria-expanded", "true");
    el.setAttribute("aria-controls", listId);
    if (activeOptionId !== undefined) el.setAttribute("aria-activedescendant", activeOptionId);
    return () => {
      el.removeAttribute("aria-expanded");
      el.removeAttribute("aria-controls");
      el.removeAttribute("aria-activedescendant");
    };
  }, [open, filtered.length, listId, activeOptionId]);

  const execute = (item: SlashMenuItem): void => {
    if (match === null) return;
    editor.run((s) => {
      const blk = s.block(match.block);
      return blk === undefined ? null : deleteText(s, blk, match.start, match.end);
    });
    item.run(editor);
  };

  useEffect(() => {
    if (!open || filtered.length === 0) return;
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        e.stopPropagation();
        setActiveIndex((i) => (i + 1) % filtered.length);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        e.stopPropagation();
        setActiveIndex((i) => (i - 1 + filtered.length) % filtered.length);
      } else if (e.key === "Home") {
        e.preventDefault();
        e.stopPropagation();
        setActiveIndex(0);
      } else if (e.key === "End") {
        e.preventDefault();
        e.stopPropagation();
        setActiveIndex(filtered.length - 1);
      } else if (e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        const chosen = filtered[clampedIndex];
        if (chosen !== undefined) execute(chosen);
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setDismissedAt(matchKey);
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [open, filtered, clampedIndex, matchKey, match]);

  if (!open || filtered.length === 0) return null;

  const preventFocusLoss = (e: MouseEvent<HTMLDivElement>): void => {
    e.preventDefault();
  };

  return (
    <div
      id={listId}
      role="listbox"
      aria-label={ariaLabel}
      aria-activedescendant={activeOptionId}
      className={className}
      onMouseDown={preventFocusLoss}
      style={{
        position: "fixed",
        left: `${rect.left}px`,
        top: `${rect.bottom + offset}px`,
        zIndex: 1000,
        ...style,
      }}
    >
      {filtered.map((item, i) => (
        <button
          key={item.id}
          id={`${listId}-opt-${item.id}`}
          type="button"
          role="option"
          aria-selected={i === clampedIndex}
          onMouseEnter={() => setActiveIndex(i)}
          onClick={() => execute(item)}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
};
