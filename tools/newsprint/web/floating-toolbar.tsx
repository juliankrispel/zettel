/** @jsxImportSource preact */
import { type Editor } from "@zettel/editor";
import { attributesAt } from "@zettel/model";
import {
  Check,
  Code,
  Heading1,
  Heading2,
  Heading3,
  Link,
  Link2Off,
  MessageSquarePlus,
  Pilcrow,
  SquareCode,
  X,
} from "lucide-preact";
import { render, type ComponentChildren } from "preact";
import { useEffect, useRef } from "preact/hooks";
import { Button } from "./ui.tsx";

export interface FloatingToolbarOpts {
  readonly host: HTMLElement;
  editor(): Editor | null;
  getSelection(): { from: number; to: number } | null;
  onComment(from: number, to: number): void;
}

export const FLOATING_TOOLBAR_CLASS = "floating-toolbar";

interface ModelRange {
  readonly from: number;
  readonly to: number;
}

interface Snapshot {
  readonly model: ModelRange;
  readonly domRange: Range | null;
  readonly anchor: DOMRect;
}

interface Placement {
  readonly left: number;
  readonly top: number;
  readonly side: "above" | "below";
}

interface ToolbarState {
  readonly open: boolean;
  readonly linkOpen: boolean;
  readonly linkValue: string;
  readonly placement: Placement;
}

const GAP = 8;
const VIEWPORT_MARGIN = 8;
const FALLBACK_WIDTH = 320;
const FALLBACK_HEIGHT = 42;

const closedState = (): ToolbarState => ({
  open: false,
  linkOpen: false,
  linkValue: "",
  placement: { left: 0, top: 0, side: "above" },
});

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

const nodeInside = (host: HTMLElement, node: Node): boolean => {
  const candidate = node.nodeType === Node.TEXT_NODE ? node.parentNode : node;
  return candidate !== null && host.contains(candidate);
};

const selectionAnchor = (host: HTMLElement): { rect: DOMRect; range: Range | null } | null => {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
  const range = sel.getRangeAt(0);
  if (!nodeInside(host, range.commonAncestorContainer)) return null;
  const rect = typeof range.getBoundingClientRect === "function" ? range.getBoundingClientRect() : null;
  const usableRect = rect && (rect.width > 0 || rect.height > 0) ? rect : host.getBoundingClientRect();
  return { rect: usableRect, range: range.cloneRange() };
};

const linkAtSelection = (editor: Editor | null, range: ModelRange | null): string => {
  if (!editor || !range) return "";
  const offset = Math.max(0, Math.min(range.from, range.to - 1));
  try {
    const value = attributesAt(editor.doc, offset)["link"];
    return typeof value === "string" ? value : "";
  } catch {
    return "";
  }
};

export const placeToolbar = (anchor: DOMRect, toolbar: DOMRect, viewport: {
  readonly width: number;
  readonly height: number;
}): Placement => {
  const width = toolbar.width > 0 ? toolbar.width : FALLBACK_WIDTH;
  const height = toolbar.height > 0 ? toolbar.height : FALLBACK_HEIGHT;
  const maxLeft = Math.max(VIEWPORT_MARGIN, viewport.width - width - VIEWPORT_MARGIN);
  const left = clamp(anchor.left + anchor.width / 2 - width / 2, VIEWPORT_MARGIN, maxLeft);
  const above = anchor.top - height - GAP;
  if (above >= VIEWPORT_MARGIN) return { left, top: above, side: "above" };

  const below = anchor.bottom + GAP;
  const maxTop = Math.max(VIEWPORT_MARGIN, viewport.height - height - VIEWPORT_MARGIN);
  return { left, top: clamp(below, VIEWPORT_MARGIN, maxTop), side: "below" };
};

interface IconButtonProps {
  readonly label: string;
  readonly children: ComponentChildren;
  onClick(): void;
}

const IconButton = ({ label, children, onClick }: IconButtonProps) => (
  <Button
    className="floating-toolbar-btn"
    aria-label={label}
    tooltip={label}
    onMouseDown={(event) => event.preventDefault()}
    onClick={onClick}
  >
    {children}
  </Button>
);

interface ToolbarProps extends ToolbarState {
  onFormat(type: "paragraph" | "heading" | "heading-2" | "heading-3" | "code"): void;
  onTodoList(): void;
  onInlineCode(): void;
  onComment(): void;
  onOpenLink(): void;
  onCloseLink(): void;
  onLinkValue(value: string): void;
  onApplyLink(): void;
  onRemoveLink(): void;
}

const iconProps = { size: 17, strokeWidth: 1.9, "aria-hidden": "true" } as const;

const FloatingToolbar = (props: ToolbarProps) => {
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (props.open && props.linkOpen) inputRef.current?.focus();
  }, [props.open, props.linkOpen]);

  return (
    <div
      className={`${FLOATING_TOOLBAR_CLASS} ${props.open ? "is-open" : ""} is-${props.placement.side}`}
      role="toolbar"
      aria-label="Selection tools"
      aria-hidden={props.open ? "false" : "true"}
    >
      <div className="floating-toolbar-buttons">
        <IconButton label="Paragraph" onClick={() => props.onFormat("paragraph")}><Pilcrow {...iconProps} /></IconButton>
        <IconButton label="Heading 1" onClick={() => props.onFormat("heading")}><Heading1 {...iconProps} /></IconButton>
        <IconButton label="Heading 2" onClick={() => props.onFormat("heading-2")}><Heading2 {...iconProps} /></IconButton>
        <IconButton label="Heading 3" onClick={() => props.onFormat("heading-3")}><Heading3 {...iconProps} /></IconButton>
        <IconButton label="Code block" onClick={() => props.onFormat("code")}><SquareCode {...iconProps} /></IconButton>
        <IconButton label="Todo list" onClick={props.onTodoList}><Check {...iconProps} /></IconButton>
        <IconButton label="Inline code" onClick={props.onInlineCode}><Code {...iconProps} /></IconButton>
        <span className="floating-toolbar-separator" aria-hidden="true" />
        <IconButton label="Edit link" onClick={props.onOpenLink}><Link {...iconProps} /></IconButton>
        <IconButton label="Comment on selection" onClick={props.onComment}><MessageSquarePlus {...iconProps} /></IconButton>
      </div>
      {props.linkOpen ? (
        <form
          className="floating-link-form"
          aria-label="Edit link"
          onSubmit={(event) => {
            event.preventDefault();
            props.onApplyLink();
          }}
        >
          <input
            ref={inputRef}
            className="floating-link-input"
            value={props.linkValue}
            placeholder="https://..."
            aria-label="Link URL"
            onInput={(event) => props.onLinkValue(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                props.onCloseLink();
              }
            }}
          />
          <IconButton label="Apply link" onClick={props.onApplyLink}><Check {...iconProps} /></IconButton>
          <IconButton label="Remove link" onClick={props.onRemoveLink}><Link2Off {...iconProps} /></IconButton>
          <IconButton label="Close link editor" onClick={props.onCloseLink}><X {...iconProps} /></IconButton>
        </form>
      ) : null}
    </div>
  );
};

export const attachFloatingToolbar = (opts: FloatingToolbarOpts): (() => void) => {
  const { host } = opts;
  const container = host.parentElement ?? document.body;
  const shell = document.createElement("div");
  shell.className = "floating-toolbar-shell";
  shell.style.position = "fixed";
  shell.style.left = "0px";
  shell.style.top = "0px";
  container.append(shell);

  let state = closedState();
  let current: Snapshot | null = null;
  let disposed = false;

  const applyPlacement = (anchor: DOMRect): void => {
    const placement = placeToolbar(anchor, shell.getBoundingClientRect(), {
      width: window.innerWidth || 1024,
      height: window.innerHeight || 768,
    });
    shell.style.left = `${placement.left}px`;
    shell.style.top = `${placement.top}px`;
    state = { ...state, placement };
  };

  const paint = (): void => {
    render(
      <FloatingToolbar
        {...state}
        onFormat={(type) => {
          restoreSelection();
          opts.editor()?.setBlockType(type);
          scheduleRefresh();
        }}
        onTodoList={() => {
          restoreSelection();
          opts.editor()?.todoList();
          scheduleRefresh();
        }}
        onInlineCode={() => {
          restoreSelection();
          opts.editor()?.code();
          scheduleRefresh();
        }}
        onComment={() => {
          const model = current?.model;
          if (!model) return;
          opts.onComment(model.from, model.to);
          hide();
        }}
        onOpenLink={() => {
          state = { ...state, linkOpen: true, linkValue: linkAtSelection(opts.editor(), current?.model ?? null) };
          paint();
          if (current) applyPlacement(current.anchor);
        }}
        onCloseLink={() => {
          state = { ...state, linkOpen: false, linkValue: "" };
          paint();
          if (current) applyPlacement(current.anchor);
        }}
        onLinkValue={(value) => {
          state = { ...state, linkValue: value };
          paint();
        }}
        onApplyLink={() => {
          restoreSelection();
          opts.editor()?.link(state.linkValue.trim() || null);
          state = { ...state, linkOpen: false, linkValue: "" };
          paint();
          scheduleRefresh();
        }}
        onRemoveLink={() => {
          restoreSelection();
          opts.editor()?.link(null);
          state = { ...state, linkOpen: false, linkValue: "" };
          paint();
          scheduleRefresh();
        }}
      />,
      shell,
    );
  };

  const hide = (): void => {
    current = null;
    state = closedState();
    paint();
  };

  const restoreSelection = (): void => {
    if (!current?.domRange) return;
    const sel = window.getSelection();
    if (!sel) return;
    sel.removeAllRanges();
    sel.addRange(current.domRange.cloneRange());
  };

  const readSnapshot = (): Snapshot | null => {
    const model = opts.getSelection();
    if (!model || model.from === model.to) return null;
    const anchor = selectionAnchor(host);
    if (!anchor) return null;
    return { model, domRange: anchor.range, anchor: anchor.rect };
  };

  const refresh = (): void => {
    if (disposed) return;
    if (document.activeElement && shell.contains(document.activeElement)) return;

    const next = readSnapshot();
    if (!next) {
      hide();
      return;
    }
    current = next;
    state = { ...state, open: true, linkOpen: false, linkValue: "" };
    paint();
    applyPlacement(next.anchor);
    paint();
  };

  const scheduleRefresh = (): void => {
    queueMicrotask(refresh);
  };

  const onMouseUp = (event: MouseEvent): void => {
    if (shell.contains(event.target as Node)) return;
    refresh();
  };
  const onSelectionChange = (): void => {
    if (document.activeElement && shell.contains(document.activeElement)) return;
    refresh();
  };
  const onReposition = (): void => {
    if (!current || !state.open) return;
    applyPlacement(current.anchor);
    paint();
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "Escape") hide();
  };

  host.addEventListener("mouseup", onMouseUp);
  host.addEventListener("keyup", scheduleRefresh);
  document.addEventListener("selectionchange", onSelectionChange);
  document.addEventListener("keydown", onKeyDown);
  window.addEventListener("resize", onReposition);
  window.addEventListener("scroll", onReposition, true);

  paint();

  return () => {
    disposed = true;
    host.removeEventListener("mouseup", onMouseUp);
    host.removeEventListener("keyup", scheduleRefresh);
    document.removeEventListener("selectionchange", onSelectionChange);
    document.removeEventListener("keydown", onKeyDown);
    window.removeEventListener("resize", onReposition);
    window.removeEventListener("scroll", onReposition, true);
    render(null, shell);
    shell.remove();
  };
};
