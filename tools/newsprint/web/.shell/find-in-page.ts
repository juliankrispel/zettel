import { highlightApi } from "../passage-marker.ts";

/** Desktop WebKit has text search but no browser chrome to open it. */
export const mountFindInPage = (win: Window): (() => void) => {
  if (win.document.documentElement.dataset["host"] !== "desktop") return () => {};
  const doc = win.document;
  const highlight = highlightApi(doc);
  let match: Range | null = null;
  let bar: HTMLDivElement | null = null, input: HTMLInputElement, status: HTMLSpanElement;
  let opener: HTMLElement | null = null, query = "";
  const close = () => {
    highlight?.registry.delete("page-find"); match = null;
    bar?.remove(); bar = null;
    if (opener?.isConnected) opener.focus({ preventScroll: true });
  };
  const search = (backwards: boolean, changed = false) => {
    if (!bar) return;
    query = input.value;
    if (!query) { status.textContent = ""; highlight?.registry.delete("page-find"); match = null; return; }
    // Keep the Find field and status out of the browser's searchable text.
    const start = input.selectionStart, end = input.selectionEnd;
    bar.hidden = true;
    const selection = win.getSelection();
    if (match?.startContainer.isConnected && selection) {
      selection.removeAllRanges(); selection.addRange(match.cloneRange());
    }
    if (changed && selection?.rangeCount) selection.collapseToStart();
    const found = (win as Window & { find: (text: string, caseSensitive: boolean, backwards: boolean, wrap: boolean) => boolean })
      .find(query, false, backwards, true);
    match = found && selection?.rangeCount ? selection.getRangeAt(0).cloneRange() : null;
    highlight?.registry.delete("page-find");
    if (match && highlight) highlight.registry.set("page-find", new highlight.Highlight(match));
    selection?.removeAllRanges();
    bar.hidden = false;
    status.textContent = found ? "" : "No matches";
    input.focus({ preventScroll: true });
    input.setSelectionRange(start, end);
  };
  const open = () => {
    if (doc.querySelector("dialog[open]")) return;
    if (!bar) {
      opener = doc.activeElement as HTMLElement | null;
      bar = doc.createElement("div"); bar.className = "zoom-find"; bar.setAttribute("role", "search"); bar.setAttribute("aria-label", "Find in page");
      input = doc.createElement("input"); input.type = "search"; input.placeholder = "Find in page"; input.setAttribute("aria-label", "Find in page"); input.value = query;
      status = doc.createElement("span"); status.setAttribute("role", "status");
      const button = (text: string, label: string, action: () => void) => {
        const b = doc.createElement("button"); b.type = "button"; b.textContent = text; b.title = label; b.setAttribute("aria-label", label); b.addEventListener("click", action); return b;
      };
      bar.append(input, status, button("↑", "Previous match", () => search(true)), button("↓", "Next match", () => search(false)), button("×", "Close Find", close));
      input.addEventListener("input", () => search(false, true));
      input.addEventListener("keydown", event => { if (event.key === "Enter") { event.preventDefault(); event.stopPropagation(); search(event.shiftKey); } });
      doc.body.append(bar);
    }
    input.focus({ preventScroll: true }); input.select();
  };
  const native = (event: Event) => {
    if (doc.querySelector("dialog[open]")) return;
    open();
    const action = (event as CustomEvent<string>).detail;
    if (action === "find-next" || action === "find-previous") search(action === "find-previous");
  };
  const key = (event: KeyboardEvent) => {
    if (doc.querySelector("dialog[open]")) return;
    if (bar && event.key === "Escape" && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
      event.preventDefault(); event.stopPropagation(); close(); return;
    }
    if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== "f") return;
    event.preventDefault(); event.stopPropagation(); open();
  };
  win.addEventListener("colophon:find", native);
  doc.addEventListener("keydown", key, true);
  return () => { close(); win.removeEventListener("colophon:find", native); doc.removeEventListener("keydown", key, true); };
};
