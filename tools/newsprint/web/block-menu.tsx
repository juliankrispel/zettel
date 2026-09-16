/** @jsxImportSource preact */
import { boundaryAfterBlock, type Editor } from "@zettel/editor";
import { cellKey } from "@zettel/island-table";
import { applyOp, docAtPath, marker, offsetOf, positionCount, readingOf, spliceAt, text, type Allocator, type PositionId } from "@zettel/model";
import { canContain } from "@zettel/projection";
import {
  CheckSquare,
  CircleHelp,
  ListCollapse,
  Heading1,
  Heading2,
  Heading3,
  List,
  ListOrdered,
  Paperclip,
  Pilcrow,
  Plus,
  Quote,
  SquareCode,
  Table2,
} from "lucide-preact";
import { render, type ComponentChildren } from "preact";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { orderedList } from "./input-rules-wiring.ts";
import type { InsertedTable, Writer } from "./writes.ts";
import type { QuestionStructureCommands } from "./question-commands.ts";
import { DOCUMENT_FEATURES, type BlockFeature, type SurfaceFeatures } from "./surfaces.ts";
import { keysFor, shortcutFor, shortcutTooltip, type ShortcutId } from "./shortcuts.ts";

export interface BlockMenuCommands extends Partial<Pick<Writer, "insertTable"> & QuestionStructureCommands> {
  attachFile?(): void;
}

export interface BlockMenuOpts {
  readonly host: HTMLElement;
  editor(): Editor | null;
  readonly alloc: Allocator;
  readonly commands: BlockMenuCommands;
  readonly features?: SurfaceFeatures;
  /** The reading page reserves the space above the caret for its conversation door. */
  readonly preferBelow?: boolean;
  onError?(error: unknown): void;
  /** Test seam; production defaults to requestAnimationFrame. */
  schedule?(run: () => void): void;
  /** Test seam; production leaves the caret still for this long before revealing the pin. */
  idleDelayMs?: number;
}

interface MenuItem {
  readonly id: string;
  readonly label: string;
  readonly keywords: string;
  readonly icon: ComponentChildren;
  readonly shortcut?: ShortcutId;
  run(): void;
}

const iconProps = { size: 16, strokeWidth: 1.8, "aria-hidden": "true" } as const;
const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

const elementFrom = (target: EventTarget | Node | null): Element | null =>
  target instanceof Element ? target : target instanceof Node ? target.parentElement : null;

const leafBlockFrom = (host: HTMLElement, node: EventTarget | Node | null): HTMLElement | null => {
  const block = elementFrom(node)?.closest<HTMLElement>("[data-z]") ?? null;
  return block !== null && host.contains(block) ? block : null;
};

/** The root-level owner used by Writer.insertTable; nested list prose inserts after its container. */
const insertionOwner = (host: HTMLElement, leaf: HTMLElement): HTMLElement | null => {
  if (leaf.closest("table[data-z-island]") !== null) return null;
  let block = leaf;
  for (;;) {
    const parent = block.parentElement?.closest<HTMLElement>("[data-z]") ?? null;
    if (parent === null || parent === block || !host.contains(parent)) return block;
    if (parent.closest("table[data-z-island]") !== null) return null;
    block = parent;
  }
};

const placeCaret = (block: HTMLElement, atEnd: boolean): Range => {
  const range = block.ownerDocument.createRange();
  range.selectNodeContents(block);
  range.collapse(!atEnd);
  const selection = block.ownerDocument.defaultView?.getSelection() ?? null;
  selection?.removeAllRanges();
  selection?.addRange(range);
  return range.cloneRange();
};

const Menu = ({ items, onClose }: { readonly items: readonly MenuItem[]; onClose(): void }) => {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return needle === "" ? items : items.filter((item) => `${item.label} ${item.keywords}`.toLowerCase().includes(needle));
  }, [items, query]);
  useLayoutEffect(() => { input.current?.focus({ preventScroll: true }); }, []);
  useEffect(() => { if (active >= visible.length) setActive(Math.max(0, visible.length - 1)); }, [active, visible.length]);
  return (
    <div className="block-menu is-open" role="dialog" aria-label="Insert or transform block">
      <input
        ref={input}
        className="block-menu-search"
        aria-label="Search blocks"
        placeholder="Type to filter…"
        value={query}
        onInput={(event) => { setQuery(event.currentTarget.value); setActive(0); }}
        onKeyDown={(event) => {
          if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onClose(); return; }
          if (event.key === "ArrowDown") { event.preventDefault(); setActive((active + 1) % Math.max(1, visible.length)); return; }
          if (event.key === "ArrowUp") { event.preventDefault(); setActive((active - 1 + Math.max(1, visible.length)) % Math.max(1, visible.length)); return; }
          if (event.key === "Enter" && visible[active] !== undefined) { event.preventDefault(); visible[active]!.run(); }
        }}
      />
      <div className="block-menu-items" role="menu">
        {visible.map((item, index) => (
          <button
            type="button"
            role="menuitem"
            data-shortcut-home={item.shortcut}
            aria-keyshortcuts={item.shortcut && shortcutFor(item.shortcut).ariaKeyShortcuts}
            title={item.shortcut && shortcutTooltip(item.shortcut, item.label)}
            className={`block-menu-item${index === active ? " is-active" : ""}`}
            onMouseEnter={() => setActive(index)}
            onMouseDown={(event) => event.preventDefault()}
            onClick={item.run}
          >
            {item.icon}<span>{item.label}</span>
            {item.shortcut && <small className="block-menu-key">{keysFor(item.shortcut)}</small>}
          </button>
        ))}
        {visible.length === 0 ? <div className="block-menu-empty">No matching blocks</div> : null}
      </div>
    </div>
  );
};

export const attachBlockMenu = (opts: BlockMenuOpts): (() => void) => {
  const doc = opts.host.ownerDocument;
  const shell = doc.createElement("div");
  shell.className = "block-menu-shell";
  shell.style.position = "fixed";
  doc.body.append(shell);
  const schedule = opts.schedule ?? ((run: () => void) => requestAnimationFrame(run));
  const idleDelayMs = opts.idleDelayMs ?? 600;
  let activeBlock: HTMLElement | null = null;
  let savedRange: Range | null = null;
  let afterBlock: string | null = null;
  let afterLeaf: string | null = null;
  let inCell = false;
  let menuOpen = false;
  let caretUpdateScheduled = false;
  let revealTimer: number | null = null;
  let trackPinOnViewport = false;

  const fail = (error: unknown): void => {
    if (opts.onError !== undefined) opts.onError(error);
    else throw error;
  };
  const restore = (): void => {
    if (savedRange === null) return;
    const selection = doc.defaultView?.getSelection() ?? null;
    selection?.removeAllRanges();
    selection?.addRange(savedRange.cloneRange());
  };
  const clearRevealTimer = (): void => {
    if (revealTimer === null) return;
    doc.defaultView?.clearTimeout(revealTimer);
    revealTimer = null;
  };
  const hidePlus = (keepViewportTracking = false): void => {
    trackPinOnViewport = keepViewportTracking;
    render(null, shell);
    shell.classList.remove("is-open", "shows-plus", "is-caret-pin", "is-below-caret");
    shell.style.removeProperty("--caret-pin-x");
  };
  const hide = (): void => {
    menuOpen = false;
    clearRevealTimer();
    hidePlus();
  };
  const run = (command: (editor: Editor) => void): void => {
    try {
      opts.host.focus({ preventScroll: true });
      restore();
      const editor = opts.editor();
      if (editor !== null) command(editor);
      hide();
    } catch (error) { fail(error); }
  };
  const focusInserted = (inserted: InsertedTable): void => {
    schedule(() => {
      const slot = `${inserted.island.agent}:${inserted.island.counter}|${cellKey(inserted.rows[0]!, inserted.columns[0]!)}`;
      const cell = [...opts.host.querySelectorAll<HTMLTableCellElement>("td[data-z-table-cell]")]
        .find((candidate) => candidate.getAttribute("data-z-table-cell") === slot) ?? null;
      cell?.focus({ preventScroll: true });
      if (cell !== null) savedRange = placeCaret(cell, false);
    });
  };
  const detailsBlock = (editor: Editor): void => {
    const selection = editor.activeSelection();
    if (selection === null) return;
    const activeDoc = docAtPath(editor.doc, selection.path);
    const reading = readingOf(activeDoc);
    const at = afterLeaf === null
      ? positionCount(activeDoc)
      : boundaryAfterBlock(activeDoc, afterLeaf) ?? positionCount(activeDoc);
    const leaf = reading.blockAt(selection.from);
    const leafParent = leaf === null ? undefined : reading.blockInfo(leaf)?.parent;
    const parent = leafParent === undefined || leafParent === "root" || !canContain(reading.blockInfo(leafParent)?.type ?? "", "details")
      ? undefined
      : leafParent;
    const summary = "Details";
    const detailsId = opts.alloc.alloc(1)[0]!;
    const summaryId = opts.alloc.alloc(summary.length)[0]!;
    const bodyId = opts.alloc.alloc(1)[0]!;
    const insert = spliceAt(activeDoc, at, 0, [
      marker(detailsId, "details", {}, parent), text(summaryId, summary), marker(bodyId, "paragraph", {}, detailsId),
    ]);
    const inserted = applyOp(activeDoc, insert);
    const summaryOffset = offsetOf(inserted, detailsId);
    if (summaryOffset === null) return;
    editor.dispatch([insert], { select: { lo: summaryOffset + 1, hi: summaryOffset + 1 + summary.length } });
  };
  const items = (): readonly MenuItem[] => {
    const editor = opts.editor();
    const features = opts.features ?? DOCUMENT_FEATURES;
    const base: MenuItem[] = [
      { id: "paragraph", label: "Paragraph", keywords: "text prose", icon: <Pilcrow {...iconProps} />, run: () => run((e) => e.setBlockType("paragraph")) },
      { id: "heading", label: "Heading 1", keywords: "h1 title", icon: <Heading1 {...iconProps} />, run: () => run((e) => e.setBlockType("heading")) },
      { id: "heading-2", label: "Heading 2", keywords: "h2 subtitle", icon: <Heading2 {...iconProps} />, run: () => run((e) => e.setBlockType("heading-2")) },
      { id: "heading-3", label: "Heading 3", keywords: "h3", icon: <Heading3 {...iconProps} />, run: () => run((e) => e.setBlockType("heading-3")) },
      { id: "list", label: "Bulleted list", keywords: "unordered bullet", icon: <List {...iconProps} />, run: () => run((e) => e.toggleList()) },
      { id: "ordered-list", label: "Numbered list", keywords: "ordered number", icon: <ListOrdered {...iconProps} />, run: () => run((editor) => orderedList(editor, opts.alloc)) },
      { id: "todo-list", label: "Todo list", keywords: "task checkbox", icon: <CheckSquare {...iconProps} />, run: () => run((e) => e.todoList()) },
      { id: "blockquote", label: "Blockquote", keywords: "quote", icon: <Quote {...iconProps} />, run: () => run((e) => e.setBlockType("blockquote")) },
      { id: "code", label: "Code block", keywords: "fence pre", icon: <SquareCode {...iconProps} />, run: () => run((e) => e.setBlockType("code")) },
      { id: "details", label: "Details", keywords: "collapse disclosure summary", icon: <ListCollapse {...iconProps} />, run: () => run(detailsBlock) },
    ];
    const available = base.filter(item => item.id === "paragraph" || features.blocks.has((item.id === "code" ? "code-block" : item.id) as BlockFeature));
    if (opts.commands.attachFile) available.unshift({
      id: "file", label: "Attach file", keywords: "upload attachment document",
      icon: <Paperclip {...iconProps} />, shortcut: "attach-file",
      run: () => run(() => opts.commands.attachFile!()),
    });
    if (opts.commands.insertQuestion) available.push({
      id: "question",
      label: "Question",
      keywords: "decision poll options ask",
      icon: <CircleHelp {...iconProps} />,
      run: () => run(() => opts.commands.insertQuestion!(afterLeaf ?? undefined)),
    });
    if (!inCell && afterBlock !== null && editor !== null && opts.commands.insertTable) {
      available.push({
        id: "table",
        label: "Table",
        keywords: "grid rows columns",
        icon: <Table2 {...iconProps} />,
        run: () => run(() => focusInserted(opts.commands.insertTable!(3, 3, afterBlock ?? undefined))),
      });
    }
    return available;
  };
  const position = (x: number, y: number, width = 280, height = 390): { readonly left: number; readonly top: number } => {
    const view = doc.defaultView;
    const left = clamp(x, 8, (view?.innerWidth || 1024) - width - 8);
    const top = clamp(y, 8, (view?.innerHeight || 768) - height - 8);
    shell.style.left = `${left}px`;
    shell.style.top = `${top}px`;
    return { left, top };
  };
  const openMenu = (x: number, y: number): void => {
    clearRevealTimer();
    trackPinOnViewport = false;
    menuOpen = true;
    shell.classList.add("is-open");
    shell.classList.remove("shows-plus", "is-caret-pin", "is-below-caret");
    shell.style.removeProperty("--caret-pin-x");
    position(x, y);
    render(<Menu items={items()} onClose={() => { hide(); opts.host.focus({ preventScroll: true }); restore(); }} />, shell);
  };
  const showPlus = (block: HTMLElement, range: Range, insideCell: boolean): void => {
    if (menuOpen) return;
    activeBlock = block;
    savedRange = range.cloneRange();
    inCell = insideCell;
    afterLeaf = block.id || null;
    afterBlock = insideCell ? null : insertionOwner(opts.host, block)?.id || null;
    const fallback = block.getBoundingClientRect();
    const measured = typeof range.getBoundingClientRect === "function"
      ? range.getBoundingClientRect()
      : fallback;
    const caretLeft = measured.left || fallback.left;
    const caretTop = measured.top || fallback.top;
    const caretRight = measured.right || caretLeft;
    const caretBottom = measured.bottom || fallback.bottom || caretTop;
    const viewportWidth = doc.defaultView?.innerWidth || 1024;
    const viewportHeight = doc.defaultView?.innerHeight || 768;
    if (caretBottom < 0 || caretTop > viewportHeight || caretRight < 0 || caretLeft > viewportWidth) {
      hidePlus(true);
      return;
    }
    // Stay attached to the typing caret, flipping when the preferred side has no room.
    const belowCaret = caretTop < 46 || (opts.preferBelow === true && caretBottom + 46 <= viewportHeight);
    const desiredTop = belowCaret ? caretBottom + 8 : caretTop - 38;
    shell.classList.toggle("is-below-caret", belowCaret);
    shell.classList.add("is-open", "shows-plus", "is-caret-pin");
    trackPinOnViewport = true;
    const placed = position(caretLeft - 15, desiredTop, 30, 30);
    shell.style.setProperty("--caret-pin-x", `${clamp(caretLeft - placed.left, 5, 25)}px`);
    render(
      <button
        type="button"
        className="block-menu-plus"
        aria-label="Open block menu"
        title="Add or transform block"
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          if (activeBlock === null || savedRange === null) return;
          const rect = shell.getBoundingClientRect();
          openMenu(rect.left, rect.bottom + 6);
        }}
      ><Plus {...iconProps} /></button>,
      shell,
    );
  };
  const caretContext = (): {
    readonly native: Selection;
    readonly anchorNode: Node;
    readonly range: Range;
    readonly block: HTMLElement;
    readonly cell: HTMLTableCellElement | null;
  } | null => {
    if (!opts.host.contains(doc.activeElement) || opts.host.closest("[hidden], [inert], [contenteditable=false]") || opts.editor()?.isComposing()) return null;
    const native = doc.defaultView?.getSelection() ?? null;
    const anchorNode = native?.anchorNode ?? null;
    if (native === null || !native.isCollapsed || native.rangeCount === 0 || anchorNode === null
      || !opts.host.contains(anchorNode)) return null;
    const anchorElement = elementFrom(anchorNode);
    const cell = anchorElement?.closest<HTMLTableCellElement>("td[data-z-table-cell]") ?? null;
    const closestBlock = anchorElement?.closest<HTMLElement>("[data-z]") ?? null;
    const block = cell !== null
      ? (closestBlock !== null && cell.contains(closestBlock) ? closestBlock : cell.querySelector<HTMLElement>("[data-z]") ?? cell)
      : leafBlockFrom(opts.host, anchorNode);
    return block === null ? null : { native, anchorNode, range: native.getRangeAt(0), block, cell };
  };
  const updateFromCaret = (): void => {
    caretUpdateScheduled = false;
    if (menuOpen) return;
    const context = caretContext();
    if (context === null) { hidePlus(); return; }
    showPlus(context.block, context.range, context.cell !== null);
  };
  const scheduleCaretUpdate = (): void => {
    if (menuOpen || caretUpdateScheduled) return;
    caretUpdateScheduled = true;
    schedule(updateFromCaret);
  };
  const armCaretReveal = (): void => {
    if (menuOpen) return;
    clearRevealTimer();
    hidePlus();
    if (caretContext() === null) return;
    const view = doc.defaultView;
    if (view === null) return;
    revealTimer = view.setTimeout(() => {
      revealTimer = null;
      scheduleCaretUpdate();
    }, idleDelayMs);
  };
  const onViewportChange = (): void => {
    // Fixed positioning is viewport-relative: a visible pin must remeasure the live Range after
    // every scroll/resize. Do not make a hidden pin appear merely because the viewport moved.
    if (trackPinOnViewport) scheduleCaretUpdate();
  };
  const onSlash = (event: KeyboardEvent): void => {
    if (event.defaultPrevented || event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey || event.isComposing) return;
    if (event.target instanceof Element && event.target.closest("[data-z-card-part]") !== null) return;
    const editor = opts.editor();
    const context = caretContext();
    if (editor === null || context === null) return;
    const { native, anchorNode, block, cell: cellHost } = context;
    const selection = editor.activeSelection();
    let modelResolved = false;
    if (selection !== null) {
      if (selection.from !== selection.to) return;
      const activeDoc = docAtPath(editor.doc, selection.path);
      const span = readingOf(activeDoc).blockSpanAt(selection.from);
      if (span !== null) {
        if (!/^\s*$/.test(span.text.slice(0, selection.from - span.contentStart))) return;
        modelResolved = true;
      }
    }
    if (!modelResolved) {
      // A freshly materialised empty island slot can spend one native click with a valid DOM
      // caret before its new binding's offset map is observable through the public seam. The DOM
      // can still answer the only policy question here: is everything before the caret blank?
      const before = doc.createRange();
      before.selectNodeContents(block);
      try { before.setEnd(anchorNode, native.anchorOffset); }
      catch { return; }
      if (!/^\s*$/.test(before.toString())) return;
    }
    event.preventDefault();
    // Chromium can leave the first caret in an implicit empty cell addressed as `(td, 0)`.
    // Native typing normalises that point before beforeinput; a programmatic block command does
    // not get that browser service. Put this exceptional caret on the rendered cell block so the
    // nested binding can resolve the command through exactly the same map as later typing.
    savedRange = cellHost !== null && (anchorNode === cellHost || !modelResolved)
      ? placeCaret(block, false)
      : native.getRangeAt(0).cloneRange();
    activeBlock = block;
    afterLeaf = block.id || null;
    inCell = selection?.path.length
      ? true
      : cellHost !== null;
    afterBlock = insertionOwner(opts.host, block)?.id || null;
    const fallback = block.getBoundingClientRect();
    const measured = typeof savedRange.getBoundingClientRect === "function"
      ? savedRange.getBoundingClientRect()
      : fallback;
    openMenu(measured.left || fallback.left, (measured.bottom || fallback.bottom) + 6);
  };
  const onDocumentPointerDown = (event: PointerEvent): void => {
    if (event.target instanceof Node && shell.contains(event.target)) return;
    if (menuOpen || (event.target instanceof Node && !opts.host.contains(event.target))) hide();
  };
  const onFocusIn = (event: FocusEvent): void => {
    if (event.target instanceof Node && shell.contains(event.target)) return;
    if (event.target instanceof Node && opts.host.contains(event.target)) {
      armCaretReveal();
      return;
    }
    hide();
  };
  const onEscape = (event: KeyboardEvent): void => {
    if (event.key === "Escape" && menuOpen) {
      event.preventDefault(); event.stopPropagation(); hide();
      opts.host.focus({ preventScroll: true }); restore();
    }
  };

  doc.addEventListener("selectionchange", armCaretReveal);
  opts.host.addEventListener("keyup", armCaretReveal);
  opts.host.addEventListener("pointerdown", armCaretReveal);
  opts.host.addEventListener("pointerup", armCaretReveal);
  doc.addEventListener("focusin", onFocusIn);
  doc.addEventListener("scroll", onViewportChange, true);
  doc.defaultView?.addEventListener("resize", onViewportChange);
  doc.addEventListener("keydown", onSlash, true);
  doc.addEventListener("keydown", onEscape, true);
  doc.addEventListener("pointerdown", onDocumentPointerDown);
  const visibility = new MutationObserver(() => {
    if (opts.host.closest("[hidden], [inert], [contenteditable=false]")) hide();
  });
  visibility.observe(opts.host, { attributes: true, attributeFilter: ["hidden", "inert", "contenteditable"] });
  opts.host.addEventListener("compositionstart", hide);
  const unsubscribe = opts.editor()?.subscribe(armCaretReveal) ?? (() => {});

  return () => {
    unsubscribe();
    visibility.disconnect();
    opts.host.removeEventListener("compositionstart", hide);
    clearRevealTimer();
    doc.removeEventListener("selectionchange", armCaretReveal);
    opts.host.removeEventListener("keyup", armCaretReveal);
    opts.host.removeEventListener("pointerdown", armCaretReveal);
    opts.host.removeEventListener("pointerup", armCaretReveal);
    doc.removeEventListener("focusin", onFocusIn);
    doc.removeEventListener("scroll", onViewportChange, true);
    doc.defaultView?.removeEventListener("resize", onViewportChange);
    doc.removeEventListener("keydown", onSlash, true);
    doc.removeEventListener("keydown", onEscape, true);
    doc.removeEventListener("pointerdown", onDocumentPointerDown);
    render(null, shell);
    shell.remove();
  };
};
