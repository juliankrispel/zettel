/** @jsxImportSource preact */
import type { Allocator } from "@zettel/model";
import { orderedList } from "./input-rules-wiring.ts";
import { type Editor } from "@zettel/editor";
import {
  Bold as BoldIcon,
  ChevronDown,
  Ellipsis,
  Check,
  Code,
  Heading1,
  Heading2,
  Heading3,
  Italic as ItalicIcon,
  Link,
  Link2Off,
  List,
  ListCollapse,
  ListOrdered,
  MessageSquarePlus,
  Pencil,
  Pilcrow,
  Quote,
  Strikethrough as StrikethroughIcon,
  SquareCode,
  Underline as UnderlineIcon,
  X,
} from "lucide-preact";
import { render, type ComponentChildren } from "preact";
import { useEffect, useRef } from "preact/hooks";
import { Button } from "./ui.tsx";
import { SURFACE_ATTR, type SurfaceFeatures } from "./surfaces.ts";
import { bindToolbarShortcuts, keysFor, shortcutFor, type ShortcutId } from "./shortcuts.ts";
import { LAYOUT_CHANGE_EVENT } from "./layout-refresh.ts";

export interface FloatingToolbarOpts {
  readonly host: HTMLElement;
  readonly alloc: Allocator;
  /** What this surface may do — decides which buttons exist at all (surfaces.ts). */
  readonly features: SurfaceFeatures;
  // Stamped on the shell so `surfaceAt` can attribute focus that has legitimately left the
  // host. The buttons never take focus (IconButton preventDefaults on mousedown), but the
  // link form's input does, deliberately — and the shell is a SIBLING of the host, so a
  // containment walk from that input finds nothing. See SURFACE_ATTR's own doc comment.
  readonly surfaceId?: string;
  editor(): Editor | null;
  getSelection(): { from: number; to: number; commentable?: boolean } | null;
  /** Omitted on surfaces without `features.comment` — a draft has nothing to anchor to. */
  onComment?(from: number, to: number): void;
  /** A denser surface can keep its tools closer to the selected text. Defaults to 8px. */
  readonly gap?: number;
}

export const POPOVER_HOVER_DELAY_MS = 300;
export const POPOVER_LEAVE_GRACE_MS = 360;

export const FLOATING_TOOLBAR_CLASS = "floating-toolbar";

interface ModelRange {
  readonly from: number;
  readonly to: number;
  /** False for a nested-host range whose local offsets cannot anchor a root comment. */
  readonly commentable?: boolean;
}

interface Snapshot {
  readonly model: ModelRange | null;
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
  readonly linkPreview: boolean;
  readonly linkValue: string;
  readonly linkHref: string | null;
  readonly placement: Placement;
}

const GAP = 8;
const VIEWPORT_MARGIN = 8;
const FALLBACK_WIDTH = 280;
const FALLBACK_HEIGHT = 36;

const closedState = (): ToolbarState => ({
  open: false,
  linkOpen: false,
  linkPreview: false,
  linkValue: "",
  linkHref: null,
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
  try {
    const value = editor.activeMarks().link;
    return typeof value === "string" ? value : "";
  } catch {
    return "";
  }
};

export const placeToolbar = (anchor: DOMRect, toolbar: DOMRect, viewport: {
  readonly width: number;
  readonly height: number;
}, gap = GAP): Placement => {
  const width = toolbar.width > 0 ? toolbar.width : FALLBACK_WIDTH;
  const height = toolbar.height > 0 ? toolbar.height : FALLBACK_HEIGHT;
  const maxLeft = Math.max(VIEWPORT_MARGIN, viewport.width - width - VIEWPORT_MARGIN);
  const left = clamp(anchor.left + anchor.width / 2 - width / 2, VIEWPORT_MARGIN, maxLeft);
  const above = anchor.top - height - gap;
  if (above >= VIEWPORT_MARGIN) return { left, top: above, side: "above" };

  const below = anchor.bottom + gap;
  const maxTop = Math.max(VIEWPORT_MARGIN, viewport.height - height - VIEWPORT_MARGIN);
  return { left, top: clamp(below, VIEWPORT_MARGIN, maxTop), side: "below" };
};

interface IconButtonProps {
  readonly label: string;
  readonly children: ComponentChildren;
  readonly pressed?: boolean;
  /**
   * The registered shortcut this button performs, when one exists.
   *
   * SOURCED, not typed out beside the button. Every `aria-keyshortcuts` and every tooltip key
   * here used to be a hand-written string pair, and a button whose two strings disagreed -- or
   * whose keystroke had quietly changed -- was indistinguishable from one that did not. GATE 8
   * resolves `Shortcut.home` to this button and asserts its description names the key, so the
   * registry and the control cannot drift apart in either direction.
   */
  readonly shortcut?: ShortcutId;
  /** A key sequence that is NOT a registered shortcut: an input rule, like "- " + Space. */
  readonly hint?: string;
  onClick(): void;
}

const IconButton = ({ label, children, pressed, shortcut, hint, onClick }: IconButtonProps) => {
  const registered = shortcut === undefined ? null : shortcutFor(shortcut);
  // The platform's own spelling, never the canonical "Cmd/Ctrl+…" — half of that is always
  // wrong for the person reading it. `hint` is prose (an input rule) and stays as written.
  const keys = shortcut === undefined ? hint : keysFor(shortcut);
  return (
    <Button
      className="floating-toolbar-btn"
      aria-label={label}
      aria-pressed={pressed}
      aria-keyshortcuts={registered?.ariaKeyShortcuts}
      data-shortcut-home={shortcut}
      tooltip={keys === undefined ? label : `${label}\n${keys}`}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
    >
      {children}
      <span className="floating-toolbar-label">{label}</span>
      <span className="floating-toolbar-key" aria-hidden="true">{keys}</span>
    </Button>
  );
};

interface ToolbarProps extends ToolbarState {
  readonly readOnly?: boolean;
  readonly linkDetails?: ComponentChildren;
  readonly features: SurfaceFeatures;
  readonly active: ReturnType<Editor["activeMarks"]>;
  onFormat(type: "paragraph" | "heading" | "heading-2" | "heading-3" | "code" | "blockquote"): void;
  onTodoList(): void;
  onList(): void;
  onOrderedList(): void;
  onDetails(): void;
  onBold(): void;
  onItalic(): void;
  onUnderline(): void;
  onStrikethrough(): void;
  onInlineCode(): void;
  onComment(): void;
  onOpenLink(): void;
  onCloseLink(): void;
  onLinkValue(value: string): void;
  onApplyLink(): void;
  onRemoveLink(): void;
}

const iconProps = { size: 16, strokeWidth: 1.6, "aria-hidden": "true" } as const;

/** Native disclosures keep their buttons and shortcut targets mounted while closed. */
const ToolbarMenu = ({ label, caption, children }: {
  label: string; caption: ComponentChildren; children: ComponentChildren;
}) => {
  const root = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const details = root.current!;
    const doc = details.ownerDocument;
    const win = doc.defaultView!;
    const outside = (event: PointerEvent): void => {
      if (!details.contains(event.target as Node)) details.open = false;
    };
    const escape = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" || !details.open || details.closest("[hidden]")) return;
      // Close this disclosure before the selection toolbar or page spends the same Escape.
      event.preventDefault();
      event.stopPropagation();
      details.open = false;
      details.querySelector("summary")!.focus();
    };
    doc.addEventListener("pointerdown", outside, true);
    win.addEventListener("keydown", escape, true);
    return () => {
      doc.removeEventListener("pointerdown", outside, true);
      win.removeEventListener("keydown", escape, true);
    };
  }, []);
  return <details className="floating-toolbar-menu" ref={root} onToggle={() => {
    const details = root.current!;
    if (!details.open) return;
    for (const other of details.closest('[role="toolbar"]')!.querySelectorAll<HTMLDetailsElement>("details[open]")) {
      if (other !== details) other.open = false;
    }
    const panel = details.querySelector<HTMLElement>(".floating-toolbar-options")!;
    const anchor = details.getBoundingClientRect();
    const win = details.ownerDocument.defaultView!;
    const at = placeToolbar(anchor, panel.getBoundingClientRect(), { width: win.innerWidth, height: win.innerHeight }, 6);
    panel.style.left = `${at.left - anchor.left}px`;
    panel.style.top = `${at.top - anchor.top}px`;
  }}>
    <summary aria-label={label} title={label} onMouseDown={event => event.preventDefault()}>
      {caption}<ChevronDown {...iconProps} size={12} />
    </summary>
    <div className="floating-toolbar-options" role="group" aria-label={label}
      onClick={event => { if ((event.target as Element).closest("button")) root.current!.open = false; }}>
      {children}
    </div>
  </details>;
};

// Protect the full press, including selectionchange before compatibility mousedown.
const focusPreviewAction = (event: Event): void => {
  (event.target as Element).closest<HTMLElement>("a, button")?.focus({ preventScroll: true });
};
const bindPreviewPress = (node: HTMLDivElement | null): void => {
  node?.addEventListener("pointerdown", focusPreviewAction);
};

export const FloatingToolbar = (props: ToolbarProps) => {
  const inputRef = useRef<HTMLInputElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!props.open || props.linkOpen) {
      rootRef.current?.querySelectorAll<HTMLDetailsElement>("details[open]").forEach(menu => { menu.open = false; });
    }
  }, [props.open, props.linkOpen]);
  const styleLabel = ({ heading: "Heading 1", "heading-2": "Heading 2", "heading-3": "Heading 3",
    code: "Code block", "list-item": "List", "task-list-item": "Todo list", blockquote: "Quote", details: "Collapsed" } as Record<string, string>)[String(props.active.blockType)] ?? "Paragraph";

  useEffect(() => {
    if (props.open && props.linkOpen) inputRef.current?.focus();
  }, [props.open, props.linkOpen]);

  return (
    <div
      ref={rootRef}
      className={`${FLOATING_TOOLBAR_CLASS} ${props.open ? "is-open" : ""} ${props.linkPreview ? "is-link-preview" : ""} is-${props.placement.side}`}
      role="toolbar"
      aria-label="Selection tools"
      aria-keyshortcuts="Alt+F10"
      aria-hidden={props.open ? "false" : "true"}
    >
      {props.linkPreview ? (
        <div ref={bindPreviewPress} className="floating-link-preview" role="group" aria-label="Link preview">
          {props.linkHref !== null ? (
            <a
              className="floating-link-target"
              href={props.linkHref}
              target="_blank"
              rel="noopener noreferrer"
              aria-label="Open link in new tab"
              title={props.linkValue}
              onMouseDown={(event) => event.preventDefault()}
            >
              {props.linkValue}
            </a>
          ) : (
            <span className="floating-link-target" title={props.linkValue}>{props.linkValue}</span>
          )}
          {!props.readOnly && <IconButton label="Edit link" onClick={props.onOpenLink}><Pencil {...iconProps} /></IconButton>}
          <IconButton label="Close link preview" onClick={props.onCloseLink}><X {...iconProps} /></IconButton>
        </div>
      ) : props.linkOpen ? null : (
        <div className="floating-toolbar-buttons">
          {props.features.blocks.size > 0 ? (
            <ToolbarMenu label="Paragraph style" caption={styleLabel}>
              <IconButton label="Paragraph" pressed={props.active.blockType === undefined} shortcut="paragraph" onClick={() => props.onFormat("paragraph")}><Pilcrow {...iconProps} /></IconButton>
              {props.features.blocks.has("heading") ? (
                <IconButton label="Heading 1" pressed={props.active.blockType === "heading"} shortcut="heading-1" onClick={() => props.onFormat("heading")}><Heading1 {...iconProps} /></IconButton>
              ) : null}
              {props.features.blocks.has("heading-2") ? (
                <IconButton label="Heading 2" pressed={props.active.blockType === "heading-2"} shortcut="heading-2" onClick={() => props.onFormat("heading-2")}><Heading2 {...iconProps} /></IconButton>
              ) : null}
              {props.features.blocks.has("heading-3") ? (
                <IconButton label="Heading 3" pressed={props.active.blockType === "heading-3"} shortcut="heading-3" onClick={() => props.onFormat("heading-3")}><Heading3 {...iconProps} /></IconButton>
              ) : null}
              {props.features.blocks.has("code-block") ? (
                <IconButton label="Code block" pressed={props.active.blockType === "code"} hint="``` + Enter" onClick={() => props.onFormat("code")}><SquareCode {...iconProps} /></IconButton>
              ) : null}
              {props.features.blocks.has("list") ? (
                <IconButton label="Bulleted list" pressed={props.active.blockType === "list-item"} hint="- + Space" onClick={props.onList}><List {...iconProps} /></IconButton>
              ) : null}
              {props.features.blocks.has("ordered-list") ? (
                <IconButton label="Numbered list" hint="1. + Space" onClick={props.onOrderedList}><ListOrdered {...iconProps} /></IconButton>
              ) : null}
              {props.features.blocks.has("todo-list") ? (
                <IconButton label="Todo list" pressed={props.active.blockType === "task-list-item"} hint="[ ] + Space" onClick={props.onTodoList}><Check {...iconProps} /></IconButton>
              ) : null}
              {props.features.blocks.has("blockquote") ? (
                <IconButton label="Blockquote" pressed={props.active.blockType === "blockquote"} hint="> + Space" onClick={() => props.onFormat("blockquote")}><Quote {...iconProps} /></IconButton>
              ) : null}
            </ToolbarMenu>
          ) : null}
          {props.features.marks.has("bold") ? (
            <IconButton label="Bold" pressed={props.active.bold === true} shortcut="bold" onClick={props.onBold}><BoldIcon {...iconProps} /></IconButton>
          ) : null}
          {props.features.marks.has("italic") ? (
            <IconButton label="Italic" pressed={props.active.italic === true} shortcut="italic" onClick={props.onItalic}><ItalicIcon {...iconProps} /></IconButton>
          ) : null}
          {props.features.marks.has("link") ? (
            <IconButton label="Edit link" pressed={typeof props.active.link === "string"} shortcut="link" onClick={props.onOpenLink}><Link {...iconProps} /></IconButton>
          ) : null}
          {props.features.marks.has("underline") || props.features.marks.has("strikethrough") || props.features.marks.has("code") || props.features.blocks.has("details") ? (
            <ToolbarMenu label="More formatting" caption={<Ellipsis {...iconProps} />}>
              {props.features.marks.has("underline") ? (
                <IconButton label="Underline" pressed={props.active.underline === true} shortcut="underline" onClick={props.onUnderline}><UnderlineIcon {...iconProps} /></IconButton>
              ) : null}
              {props.features.marks.has("strikethrough") ? (
                <IconButton label="Strikethrough" pressed={props.active.strikethrough === true} shortcut="strikethrough" onClick={props.onStrikethrough}><StrikethroughIcon {...iconProps} /></IconButton>
              ) : null}
              {props.features.marks.has("code") ? (
                <IconButton label="Inline code" pressed={props.active.code === true} shortcut="inline-code" onClick={props.onInlineCode}><Code {...iconProps} /></IconButton>
              ) : null}
              {props.features.blocks.has("details") ? (
                <IconButton label="Collapse selection" shortcut="collapse" pressed={props.active.blockType === "details"} onClick={props.onDetails}><ListCollapse {...iconProps} /></IconButton>
              ) : null}
            </ToolbarMenu>
          ) : null}
          {props.features.comment ? (
            <IconButton
              label="Comment on selection"
              shortcut="comment"
              onClick={props.onComment}
            ><MessageSquarePlus {...iconProps} /></IconButton>
          ) : null}
        </div>
      )}
      {props.linkPreview ? props.linkDetails : null}
      {!props.linkPreview && props.linkOpen ? (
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
  // THE SHELL LIVES ON `document.body`, NOT beside its host, and that is a positioning
  // requirement rather than a preference.
  //
  // It is `position: fixed` and is given VIEWPORT coordinates. A `transform`, `filter` or
  // `will-change: transform` on ANY ancestor makes that ancestor the containing block for
  // fixed-position descendants (CSS Transforms §3), at which point those viewport coordinates
  // are silently reinterpreted as relative to the ancestor's box.
  //
  // `#pane` carries BOTH `transform: translate3d(...)` and `will-change: transform` for its
  // slide-in. Appending beside the composer's host -- inside `#pane` -- displaced the toolbar
  // by exactly `#pane`'s origin. Measured in real Chromium: the code set left/top
  // 786.28/209.41 and the box rendered at 1532.52/273.41, a difference of 746.2/64.0 against
  // a pane origin of 745.23/64.0. The placement maths was right the whole time; the
  // containing block was wrong.
  const container = host.ownerDocument.body;
  const shell = document.createElement("div");
  shell.className = "floating-toolbar-shell";
  if (opts.surfaceId !== undefined) shell.setAttribute(SURFACE_ATTR, opts.surfaceId);
  shell.style.position = "fixed";
  shell.style.setProperty("--floating-toolbar-gap", `${opts.gap ?? GAP}px`);
  shell.style.left = "0px";
  shell.style.top = "0px";
  container.append(shell);

  let state = closedState();
  let current: Snapshot | null = null;
  let disposed = false;
  // A click is an explicit request to keep the preview open. Chromium can deliver the collapsed
  // selectionchange caused by that click after the click handler has painted the preview; without
  // remembering the request, refresh() immediately dismisses what the click just opened. Hover
  // previews remain selection-neutral and are still transient.
  let clickedLinkPreview = false;
  // Native selection emits `selectionchange` throughout a pointer drag. The toolbar must not
  // enter hit-testing during that gesture: on a backward/upward selection it can otherwise
  // materialize directly under the moving pointer and steal the mouseup that finishes the
  // range. Only the document-level mouseup is a trustworthy "selection is complete" boundary.
  let selectingWithPointer = false;

  const applyPlacement = (anchor: DOMRect): void => {
    const placement = placeToolbar(anchor, shell.getBoundingClientRect(), {
      width: window.innerWidth || 1024,
      height: window.innerHeight || 768,
    }, opts.gap);
    shell.style.left = `${placement.left}px`;
    shell.style.top = `${placement.top}px`;
    state = { ...state, placement };
  };

  const runEditorCommand = (command: (editor: Editor) => void): void => {
    const returnFocus = document.activeElement !== null && shell.contains(document.activeElement);
    restoreSelection();
    const editor = opts.editor();
    if (editor !== null) command(editor);
    // Keyboard activation gives the button real focus. A block transform may then invalidate
    // the selection and remove that button with the toolbar, which would strand focus on body.
    // Pointer activation never enters the shell (mousedown is prevented), so its caret stays put.
    if (returnFocus) {
      try { host.focus({ preventScroll: true }); }
      catch { host.focus(); }
    }
    scheduleRefresh();
  };

  const paint = (): void => {
    const features = current?.model?.commentable === false && opts.features.comment
      ? { ...opts.features, comment: false }
      : opts.features;
    render(
      <FloatingToolbar
        {...state}
        active={(() => {
          try { return opts.editor()?.activeMarks() ?? {}; }
          catch { return {}; }
        })()}
        features={features}
        onFormat={(type) => {
          runEditorCommand((editor) => editor.setBlockType(type));
        }}
        onTodoList={() => {
          runEditorCommand((editor) => editor.todoList());
        }}
        onList={() => {
          runEditorCommand((editor) => editor.toggleList());
        }}
        onOrderedList={() => {
          runEditorCommand((editor) => orderedList(editor, opts.alloc));
        }}
        onDetails={() => {
          runEditorCommand((editor) => editor.details());
        }}
        onBold={() => {
          runEditorCommand((editor) => editor.bold());
        }}
        onItalic={() => {
          runEditorCommand((editor) => editor.italic());
        }}
        onUnderline={() => {
          runEditorCommand((editor) => editor.underline());
        }}
        onStrikethrough={() => {
          runEditorCommand((editor) => editor.strikethrough());
        }}
        onInlineCode={() => {
          runEditorCommand((editor) => editor.code());
        }}
        onComment={() => {
          const model = current?.model ?? activateCurrentSelection();
          if (!model || model.commentable === false) return;
          opts.onComment?.(model.from, model.to);
          // The range has now been consumed as the thread's durable anchor. Leaving the native
          // selection alive lets the document/pane repaint's later `selectionchange` call
          // `refresh()` and immediately reopen the toolbar that this action just dismissed.
          window.getSelection()?.removeAllRanges();
          hide();
        }}
        onOpenLink={() => {
          const model = current?.model ?? activateCurrentSelection();
          state = {
            ...state,
            linkOpen: true,
            linkPreview: false,
            linkValue: linkAtSelection(opts.editor(), model) || state.linkValue,
            linkHref: null,
          };
          paint();
          if (current) applyPlacement(current.anchor);
        }}
        onCloseLink={() => {
          if (state.linkPreview) { hide(); return; }
          state = { ...state, linkOpen: false, linkPreview: false, linkValue: "", linkHref: null };
          paint();
          if (current) applyPlacement(current.anchor);
        }}
        onLinkValue={(value) => {
          state = { ...state, linkValue: value };
          paint();
        }}
        onApplyLink={() => {
          runEditorCommand((editor) => editor.link(state.linkValue.trim() || null));
          state = { ...state, linkOpen: false, linkPreview: false, linkValue: "", linkHref: null };
          paint();
        }}
        onRemoveLink={() => {
          runEditorCommand((editor) => editor.link(null));
          state = { ...state, linkOpen: false, linkPreview: false, linkValue: "", linkHref: null };
          paint();
        }}
      />,
      shell,
    );
  };

  const hide = (): void => {
    window.clearTimeout(linkShowTimer);
    cancelLinkHide();
    clickedLinkPreview = false;
    hoveredLink = null;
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

  // Hover can describe a link without moving the author's caret. Editing is the moment the
  // whole link legitimately becomes the live selection; only then do we ask the editor to map
  // that DOM range into model offsets and retain it for Apply/Remove.
  const activateCurrentSelection = (): ModelRange | null => {
    if (!current?.domRange) return current?.model ?? null;
    restoreSelection();
    const model = opts.getSelection();
    if (!model || model.from === model.to) return null;
    current = { ...current, model };
    return model;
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
    // WKWebView can change selection before pointerdown; preserve the hovered click target.
    if (state.linkPreview && shell.matches(":hover")) return;
    if (document.activeElement && shell.contains(document.activeElement)) return;

    const next = readSnapshot();
    if (!next || next.model === null) {
      if (state.linkPreview && clickedLinkPreview) return;
      hide();
      return;
    }
    clickedLinkPreview = false;
    // Focusing the real URL input can race a trailing selectionchange from the click that
    // opened it. The selected model range is the authority: if it is unchanged, repainting may
    // move the toolbar but must not throw away either link mode (the preview or its editor).
    const preservesLinkUi = (state.linkPreview || state.linkOpen)
      && current?.model?.from === next.model.from
      && current.model.to === next.model.to;
    current = next;
    state = preservesLinkUi
      ? { ...state, open: true }
      : { ...state, open: true, linkOpen: false, linkPreview: false, linkValue: "", linkHref: null };
    paint();
    applyPlacement(next.anchor);
    paint();
  };

  const scheduleRefresh = (): void => {
    queueMicrotask(refresh);
  };

  const onMouseDown = (event: MouseEvent): void => {
    if (event.button !== 0) return;
    selectingWithPointer = true;
    // A prior selection may already have a toolbar. Remove it from the path before this new
    // gesture moves; waiting for selectionchange leaves one frame where it can still intercept.
    hide();
  };
  const onMouseUp = (event: MouseEvent): void => {
    if (!selectingWithPointer) {
      if (event.target instanceof Node && shell.contains(event.target)) return;
      if (!(event.target instanceof Node) || !host.contains(event.target)) return;
    }
    selectingWithPointer = false;
    refresh();
  };
  const linkFrom = (target: EventTarget | null): HTMLAnchorElement | null => {
    if (!opts.features.marks.has("link")) return null;
    const start = target instanceof Element
      ? target
      : target instanceof Node ? target.parentElement : null;
    const link = start?.closest<HTMLAnchorElement>("a");
    return link && host.contains(link) ? link : null;
  };

  let hoveredLink: HTMLAnchorElement | null = null;
  let linkShowTimer: number | undefined;
  let linkHideTimer: number | null = null;
  const cancelLinkHide = (): void => {
    if (linkHideTimer === null) return;
    window.clearTimeout(linkHideTimer);
    linkHideTimer = null;
  };
  const scheduleLinkHide = (): void => {
    cancelLinkHide();
    linkHideTimer = window.setTimeout(() => {
      linkHideTimer = null;
      if (state.linkPreview) hide();
    }, POPOVER_LEAVE_GRACE_MS);
  };
  const hoverAnchor = (event: MouseEvent, link: HTMLAnchorElement): DOMRect => {
    const measured = link.getBoundingClientRect();
    const fallback = measured.width > 0 || measured.height > 0 ? measured : host.getBoundingClientRect();
    const x = event.clientX > 0 ? clamp(event.clientX, fallback.left, fallback.right) : fallback.left + fallback.width / 2;
    return {
      left: x,
      right: x,
      top: fallback.top,
      bottom: fallback.bottom,
      x,
      y: fallback.y,
      width: 0,
      height: fallback.height,
      toJSON: () => ({}),
    } as DOMRect;
  };
  const showLinkPreview = (event: MouseEvent, link: HTMLAnchorElement): void => {
    window.clearTimeout(linkShowTimer);
    cancelLinkHide();
    clickedLinkPreview = event.type === "click";
    hoveredLink = link;
    const domRange = document.createRange();
    domRange.selectNodeContents(link);
    const anchor = hoverAnchor(event, link);
    const href = link.getAttribute("href");
    current = { model: null, domRange, anchor };
    state = {
      ...state,
      open: true,
      linkOpen: false,
      linkPreview: true,
      linkValue: href ?? link.textContent ?? "Link",
      linkHref: href,
    };
    paint();
    applyPlacement(anchor);
    paint();
  };
  const onLinkMouseOver = (event: MouseEvent): void => {
    const link = linkFrom(event.target);
    if (link === null || event.buttons !== 0) return;
    cancelLinkHide();
    window.clearTimeout(linkShowTimer);
    if (link === hoveredLink) return;
    linkShowTimer = window.setTimeout(() => showLinkPreview(event, link), POPOVER_HOVER_DELAY_MS);
  };
  const onLinkMouseOut = (event: MouseEvent): void => {
    window.clearTimeout(linkShowTimer);
    const link = linkFrom(event.target);
    if (link === null || link !== hoveredLink) return;
    if (event.relatedTarget instanceof Node && link.contains(event.relatedTarget)) return;
    scheduleLinkHide();
  };
  const onLinkClick = (event: MouseEvent): void => {
    const link = linkFrom(event.target);
    if (link === null || event.button !== 0) return;

    const href = link.getAttribute("href");
    event.preventDefault();
    if (href !== null) {
      showLinkPreview(event, link);
      return;
    }

    // A blocked scheme has deliberately rendered without href, so it cannot be opened. Keep its
    // editing path available: activation selects the valued mark and reveals its raw stored URL.
    const domRange = document.createRange();
    domRange.selectNodeContents(link);
    const selection = window.getSelection();
    if (!selection) return;
    selection.removeAllRanges();
    selection.addRange(domRange);

    const model = opts.getSelection();
    if (!model || model.from === model.to) return;
    const measured = link.getBoundingClientRect();
    const anchor = measured.width > 0 || measured.height > 0 ? measured : host.getBoundingClientRect();
    current = { model, domRange: domRange.cloneRange(), anchor };
    state = {
      ...state,
      open: true,
      linkOpen: false,
      linkPreview: true,
      linkValue: linkAtSelection(opts.editor(), model) || link.getAttribute("href") || "",
      // The renderer omits href for a blocked scheme. Keeping that distinction here means an
      // unsafe valued mark can still be edited, but never turns its preview text into a link.
      linkHref: link.getAttribute("href"),
    };
    paint();
    applyPlacement(anchor);
    paint();
  };
  // A drag can end outside the page (browser chrome, another app) without delivering mouseup.
  // Clear the gesture guard at the platform cancellation boundaries or every later
  // selectionchange would be ignored until another complete in-page drag happened.
  const resetPointerSelection = (): void => {
    selectingWithPointer = false;
  };
  const onSelectionChange = (): void => {
    if (selectingWithPointer) return;
    if (document.activeElement && shell.contains(document.activeElement)) return;
    refresh();
  };
  // Re-measure the anchor from the LIVE range rather than trusting the rect captured when the
  // selection was made. A cached rect is a claim about where the text was at snapshot time, and
  // scrolling is precisely the event that makes it false.
  //
  // `#pane` is `overflow-y: auto`, so a scroll INSIDE it moves the composer's text under a
  // toolbar that was re-placed at the old coordinates -- the toolbar sits where the selection
  // used to be. The same applies to the document surface and the window scroll.
  //
  // A range whose rects have all gone (its text removed, or collapsed to nothing paintable)
  // returns null, and the caller dismisses: a toolbar that neither follows its selection nor
  // gets out of the way is wrong twice.
  const liveAnchor = (): DOMRect | null => {
    const range = current?.domRange;
    if (!range) return current?.anchor ?? null;
    const rect = range.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return null;
    return rect;
  };

  const onReposition = (): void => {
    if (!current || !state.open) return;
    const anchor = liveAnchor();
    if (anchor === null) { hide(); return; }
    current = { ...current, anchor };
    applyPlacement(anchor);
    paint();
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "Escape") hide();
  };

  const detachShortcuts = bindToolbarShortcuts(host, shell, refresh, () => opts.editor()?.isComposing() === true);
  host.addEventListener("mousedown", onMouseDown);
  host.addEventListener("mouseover", onLinkMouseOver);
  host.addEventListener("mouseout", onLinkMouseOut);
  host.addEventListener("click", onLinkClick);
  shell.addEventListener("mouseenter", cancelLinkHide);
  shell.addEventListener("mouseleave", scheduleLinkHide);
  document.addEventListener("mouseup", onMouseUp);
  document.addEventListener("pointercancel", resetPointerSelection);
  window.addEventListener("blur", resetPointerSelection);
  host.addEventListener("keyup", scheduleRefresh);
  document.addEventListener("selectionchange", onSelectionChange);
  document.addEventListener("keydown", onKeyDown);
  window.addEventListener("resize", onReposition);
  window.addEventListener("scroll", onReposition, true);
  window.addEventListener(LAYOUT_CHANGE_EVENT, onReposition);

  paint();

  return () => {
    window.clearTimeout(linkShowTimer);
    disposed = true;
    detachShortcuts();
    host.removeEventListener("mousedown", onMouseDown);
    host.removeEventListener("mouseover", onLinkMouseOver);
    host.removeEventListener("mouseout", onLinkMouseOut);
    host.removeEventListener("click", onLinkClick);
    shell.removeEventListener("mouseenter", cancelLinkHide);
    shell.removeEventListener("mouseleave", scheduleLinkHide);
    cancelLinkHide();
    document.removeEventListener("mouseup", onMouseUp);
    document.removeEventListener("pointercancel", resetPointerSelection);
    window.removeEventListener("blur", resetPointerSelection);
    host.removeEventListener("keyup", scheduleRefresh);
    document.removeEventListener("selectionchange", onSelectionChange);
    document.removeEventListener("keydown", onKeyDown);
    window.removeEventListener("resize", onReposition);
    window.removeEventListener("scroll", onReposition, true);
    window.removeEventListener(LAYOUT_CHANGE_EVENT, onReposition);
    render(null, shell);
    shell.remove();
  };
};
