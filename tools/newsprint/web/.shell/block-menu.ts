import { blockInsertionOps, inputRuleOps, insertionSiteAt, type Editor, type InsertionKind, type InsertionSite } from "@zettel/editor";
import { bindDismissible } from "./transient.js";

const ITEMS: readonly [InsertionKind, string][] = [
  ["paragraph", "Paragraph"], ["heading", "Heading 1"], ["heading-2", "Heading 2"],
  ["heading-3", "Heading 3"], ["list", "Bulleted list"], ["ordered-list", "Numbered list"],
  ["todo-list", "Todo list"], ["blockquote", "Blockquote"], ["code", "Code block"],
  ["table", "Table"], ["details", "Details"],
];

export const withShellBlockMenu = <
  Session extends { readonly alloc?: Parameters<typeof blockInsertionOps>[1] },
  Callbacks extends { readonly onRefusal: (reason?: string) => void },
>(createMount: (session: Session) => (
  record: Parameters<typeof insertionSiteAt>[0], host: HTMLElement, callbacks: Callbacks,
) => Editor) => (session: Session) => {
  const alloc = session.alloc;
  if (alloc === undefined) throw new Error("Block insertion requires the shared session allocator");
  const mount = createMount(session);
  return (record: Parameters<typeof insertionSiteAt>[0], host: HTMLElement, callbacks: Callbacks): Editor => {
    const editor = mount(record, host, callbacks);
    const doc = host.ownerDocument;
    const win = doc.defaultView!;
    const style = doc.createElement("link");
    style.rel = "stylesheet";
    style.href = "./block-menu.css";
    doc.head.append(style);
    const plus = doc.createElement("button");
    plus.type = "button";
    plus.className = "shell-block-plus";
    plus.textContent = "+";
    plus.setAttribute("aria-label", "Open block menu");
    plus.setAttribute("aria-keyshortcuts", "/");
    plus.setAttribute("aria-haspopup", "dialog");
    plus.hidden = true;
    const menu = doc.createElement("div");
    menu.className = "shell-block-menu";
    menu.setAttribute("role", "dialog");
    menu.setAttribute("aria-label", "Insert block");
    menu.hidden = true;
    doc.body.append(plus, menu);
    let live = true;
    let frame = 0;
    let focusFrame = 0;
    let opening: InsertionSite | null = null;
    let pin: InsertionSite | null = null;
    let search: HTMLInputElement | null = null;
    let list: HTMLElement | null = null;
    let options: HTMLButtonElement[] = [];
    let active = 0;
    let suppressed: string | null = null;

    const elementFor = (key: string): HTMLElement | null => {
      const el = doc.getElementById(key);
      return el !== null && host.contains(el) ? el : null;
    };
    const focusBlock = (key: string): boolean => {
      host.focus({ preventScroll: true });
      const block = elementFor(key);
      if (block === null) return false;
      const range = doc.createRange();
      range.selectNodeContents(block);
      range.collapse(true);
      const selection = win.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      return true;
    };
    const siteNow = (): InsertionSite | null => {
      if (!host.contains(doc.activeElement) || editor.isComposing()) return null;
      return insertionSiteAt(editor.doc, editor.activeSelection());
    };
    // Published cell handle only: courtesy focus never constructs an address or writes content.
    const focusCell = (slot: string): boolean => {
      const cell = host.querySelector<HTMLElement>(`[data-z-table-cell="${win.CSS.escape(slot)}"]`);
      if (cell === null) return false;
      cell.focus({ preventScroll: true });
      const range = doc.createRange();
      range.selectNodeContents(cell.firstElementChild ?? cell);
      range.collapse(true);
      const selection = win.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      return true;
    };
    const position = (site: InsertionSite): boolean => {
      const block = elementFor(site.block);
      if (block === null) return false;
      const box = block.getBoundingClientRect();
      const lane = host.getBoundingClientRect();
      const left = Math.max(8, lane.left);
      const right = Math.min(win.innerWidth - 8, lane.right);
      const top = Math.max(8, doc.getElementById("masthead")?.getBoundingClientRect().bottom ?? 0) + 8;
      if (box.bottom < top || box.top > win.innerHeight - 8 || right - left < 28) return false;
      if (menu.hidden) {
        plus.style.left = `${Math.min(right - 28, Math.max(left, box.left + 8))}px`;
        plus.style.top = `${Math.max(top, box.top)}px`;
      } else {
        const width = Math.min(264, right - left);
        menu.style.width = `${width}px`;
        menu.style.maxHeight = `${win.innerHeight - top - 8}px`;
        menu.style.left = `${Math.min(right - width, Math.max(left, box.left))}px`;
        const height = menu.getBoundingClientRect().height;
        const below = box.bottom + 6;
        menu.style.top = `${Math.max(top, below + height <= win.innerHeight - 8 ? below : box.top - height - 6)}px`;
      }
      return true;
    };
    const update = (): void => {
      frame = 0;
      if (!live) return;
      if (opening !== null) { position(opening); return; }
      if (doc.activeElement === plus) return;
      pin = siteNow();
      if (pin?.block !== suppressed) suppressed = null;
      plus.hidden = pin === null || pin.block === suppressed || !position(pin);
    };
    const schedule = (): void => {
      if (live && frame === 0) frame = win.requestAnimationFrame(update);
    };
    let returnBlock: string | null = null;
    const close = (): void => {
      returnBlock = opening?.block ?? null;
      suppressed = returnBlock;
      opening = null;
      pin = null;
      search = null;
      list = null;
      options = [];
      active = 0;
      menu.replaceChildren();
      menu.hidden = true;
      plus.hidden = true;
      menu.removeAttribute("style");
    };
    const dismissal = bindDismissible(menu, close, () => {
      if (returnBlock !== null) focusBlock(returnBlock);
      returnBlock = null;
    });
    const highlight = (): void => {
      options.forEach((button, index) => button.setAttribute("aria-selected", String(index === active)));
      const button = options[active];
      if (button === undefined) search?.removeAttribute("aria-activedescendant");
      else {
        search?.setAttribute("aria-activedescendant", button.id);
        button.scrollIntoView?.({ block: "nearest" });
      }
    };
    const choose = (kind: InsertionKind): void => {
      if (opening === null) return;
      const previousFocus = doc.activeElement as HTMLElement | null;
      let cellSlot: string | undefined;
      try {
        const key = opening.block;
        if (!focusBlock(key)) throw new Error("That insertion block is no longer available");
        const site = siteNow();
        if (site === null || site.block !== key || !site.kinds.includes(kind)) {
          throw new Error("A block can only be inserted at an eligible empty line");
        }
        if (kind === "table" || kind === "details") {
          const built = blockInsertionOps(editor.doc, alloc, kind, site);
          if (built === null) throw new Error("That block cannot be inserted here now");
          editor.dispatchRoot(built.ops, { select: built.select });
          cellSlot = built.focus?.slot;
        } else if (kind === "ordered-list") {
          const built = inputRuleOps(editor.doc, alloc,
            { kind: "block", blockType: "ordered-list-item", consume: 0, start: 1 }, site.offset);
          if (built === null) throw new Error("A numbered list cannot be inserted here now");
          editor.dispatchRoot(built.ops, { select: built.select });
        } else if (kind === "list") editor.toggleList();
        else if (kind === "todo-list") editor.todoList();
        else editor.setBlockType(kind);
        close();
        callbacks.onRefusal();
      } catch (error) {
        previousFocus?.focus({ preventScroll: true });
        callbacks.onRefusal(error instanceof Error ? error.message : String(error));
        return;
      }
      if (cellSlot !== undefined && !focusCell(cellSlot)) {
        focusFrame = win.requestAnimationFrame(() => {
          focusFrame = 0;
          if (live) focusCell(cellSlot);
        });
      }
    };
    const filter = (): void => {
      if (opening === null || search === null || list === null) return;
      const query = search.value.trim().toLowerCase();
      list.replaceChildren();
      options = [];
      for (const [kind, label] of ITEMS) {
        if (!label.toLowerCase().includes(query)) continue;
        const button = doc.createElement("button");
        button.type = "button";
        button.tabIndex = -1;
        button.id = `shell-block-${kind}`;
        button.setAttribute("role", "option");
        button.textContent = label;
        button.disabled = !opening.kinds.includes(kind);
        button.addEventListener("click", () => choose(kind));
        button.addEventListener("pointermove", () => {
          if (button.disabled) return;
          active = options.indexOf(button);
          highlight();
        });
        options.push(button);
        list.append(button);
      }
      active = options.findIndex((button) => !button.disabled);
      list.scrollTop = 0;
      if (options.length === 0) {
        const empty = doc.createElement("div");
        empty.className = "shell-block-empty";
        empty.textContent = "No matching blocks";
        list.append(empty);
      }
      highlight();
      position(opening);
    };
    const open = (): boolean => {
      const site = siteNow();
      if (site === null || !position(site)) return false;
      opening = site;
      plus.hidden = true;
      menu.hidden = false;
      search = doc.createElement("input");
      search.placeholder = "Search blocks…";
      search.setAttribute("aria-label", "Search blocks");
      search.setAttribute("role", "combobox");
      search.setAttribute("aria-autocomplete", "list");
      search.setAttribute("aria-expanded", "true");
      search.setAttribute("aria-controls", "shell-block-options");
      search.addEventListener("input", filter);
      list = doc.createElement("div");
      list.id = "shell-block-options";
      list.className = "shell-block-menu-items";
      list.setAttribute("role", "listbox");
      list.setAttribute("aria-label", "Block types");
      const cancel = doc.createElement("button");
      cancel.type = "button";
      cancel.className = "shell-block-cancel";
      const cancelLabel = doc.createElement("span");
      cancelLabel.textContent = "Cancel";
      const escapeHint = doc.createElement("span");
      escapeHint.className = "shell-block-escape";
      escapeHint.textContent = "Esc";
      escapeHint.setAttribute("aria-hidden", "true");
      cancel.append(cancelLabel, escapeHint);
      cancel.addEventListener("click", dismissal.dismiss);
      menu.append(search, list, cancel);
      filter();
      search.focus({ preventScroll: true });
      return true;
    };
    const onKey = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.key !== "/" || event.altKey || event.ctrlKey
        || event.metaKey || event.shiftKey || event.isComposing || editor.isComposing()) return;
      if (open()) { event.preventDefault(); event.stopPropagation(); }
    };
    const onMenuKey = (event: KeyboardEvent): void => {
      if (event.key === "Enter" && event.target === search) {
        event.preventDefault();
        options[active]?.click();
      } else if ((event.key === "ArrowDown" || event.key === "ArrowUp") && event.target === search) {
        event.preventDefault();
        const enabled = options.flatMap((button, index) => button.disabled ? [] : [index]);
        if (enabled.length === 0) return;
        const at = enabled.indexOf(active);
        active = enabled[(at + (event.key === "ArrowDown" ? 1 : -1) + enabled.length) % enabled.length]!;
        highlight();
      }
    };
    const onPointer = (event: PointerEvent): void => {
      if (opening === null || menu.contains(event.target as Node) || plus.contains(event.target as Node)) return;
      event.preventDefault();
      dismissal.dismiss();
    };
    const onFocus = (): void => {
      if (opening !== null && !menu.contains(doc.activeElement) && !host.contains(doc.activeElement)) dismissal.dismiss();
      schedule();
    };
    plus.addEventListener("pointerdown", (event) => event.preventDefault());
    plus.addEventListener("click", () => { if (pin !== null && focusBlock(pin.block)) open(); });
    host.addEventListener("keydown", onKey, true);
    menu.addEventListener("keydown", onMenuKey);
    doc.addEventListener("selectionchange", schedule);
    doc.addEventListener("focusin", onFocus);
    doc.addEventListener("pointerdown", onPointer, true);
    host.addEventListener("compositionstart", schedule);
    host.addEventListener("compositionend", schedule);
    win.addEventListener("scroll", schedule, true);
    win.addEventListener("resize", schedule);
    const unsubscribe = editor.subscribe(schedule);
    const resize = new win.ResizeObserver(schedule);
    resize.observe(host);
    const destroy = editor.destroy.bind(editor);
    editor.destroy = () => {
      if (!live) return;
      live = false;
      if (frame !== 0) win.cancelAnimationFrame(frame);
      if (focusFrame !== 0) win.cancelAnimationFrame(focusFrame);
      unsubscribe();
      resize.disconnect();
      dismissal.destroy();
      host.removeEventListener("keydown", onKey, true);
      doc.removeEventListener("selectionchange", schedule);
      doc.removeEventListener("focusin", onFocus);
      doc.removeEventListener("pointerdown", onPointer, true);
      host.removeEventListener("compositionstart", schedule);
      host.removeEventListener("compositionend", schedule);
      win.removeEventListener("scroll", schedule, true);
      win.removeEventListener("resize", schedule);
      plus.remove();
      menu.remove();
      style.remove();
      destroy();
    };
    return editor;
  };
};
