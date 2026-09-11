import { parsePositionId, type Doc } from "@zettel/model";
import { proposalInsertions, readProposalVersions, readThreads, type Thread } from "@zettel/marginalia";
import { selectorFor } from "../../thread-class.ts";
import type { ConversationLevel } from "./levels.ts";

// Hide only owned atoms: later human text can inherit an ins mark and must remain readable.
export const suggestionDecorations = (doc: Doc) => proposalInsertions(doc, readThreads(doc))
  .map(span => ({ ...span, className: "suggestion-pending-insert" }));

/** One margin control per block, outside the editor's reconciliation and clipboard. */
export const mountSuggestionMarks = (editor: HTMLElement, record: () => Doc, go: (level: ConversationLevel) => void) => {
  const page = editor.ownerDocument, win = page.defaultView!;
  const layer = page.body.appendChild(page.createElement("div"));
  layer.className = "zoom-suggestion-marks";
  let lastDoc: Doc | null = null;
  let marks: { block: HTMLElement; control: HTMLElement }[] = [];
  const position = () => {
    for (const { block, control } of marks) {
      const subject = block.querySelector<HTMLElement>("[data-aperture-subject]");
      const aperture = editor.hasAttribute("data-aperture");
      const rect = (aperture && subject ? subject : block).getBoundingClientRect();
      control.hidden = editor.hidden || (aperture && subject === null) || rect.height === 0;
      control.style.left = `${Math.max(0, block.getBoundingClientRect().left - (control.tagName === "SELECT" ? 40 : 28))}px`;
      control.style.top = `${rect.top}px`;
    }
  };
  const refresh = () => {
    const doc = record();
    if (doc === lastDoc && marks.every(m => m.block.isConnected)) { position(); return; }
    lastDoc = doc;
    const threads = readThreads(doc).filter(t => !t.deleted && t.proposal?.status === "open");
    const versions = readProposalVersions(doc, threads);
    const blocks = new Map<HTMLElement, Set<Thread>>();
    for (const thread of threads) {
      for (const span of editor.querySelectorAll<HTMLElement>(selectorFor(thread.handle))) {
        const block = span.closest<HTMLElement>("[data-z]");
        if (!block) continue;
        if (!blocks.has(block)) blocks.set(block, new Set());
        blocks.get(block)!.add(thread);
      }
    }
    for (const { block } of marks) block.removeAttribute("data-open-suggestion");
    marks = [...blocks].map(([block, set]) => {
      block.setAttribute("data-open-suggestion", "");
      const rows = [...set];
      let control: HTMLButtonElement | HTMLSelectElement;
      if (rows.length === 1) {
        const button = page.createElement("button");
        button.type = "button";
        button.textContent = "│";
        button.setAttribute("aria-label", "Suggested edit");
        button.onclick = () => go({ kind: "conversation", handle: rows[0]!.handle });
        control = button;
      } else {
        const select = page.createElement("select");
        select.setAttribute("aria-label", `${rows.length} suggested edits`);
        const prompt = page.createElement("option");
        prompt.value = "";
        prompt.textContent = String(rows.length);
        prompt.disabled = true;
        prompt.selected = true;
        select.append(prompt);
        rows.forEach((t, i) => {
          const option = page.createElement("option");
          option.value = t.handle;
          option.textContent = `${i + 1} · ${parsePositionId(t.handle).agent}: ${versions.get(t.handle)!.proposed.slice(0, 120)}`;
          select.append(option);
        });
        select.onchange = () => { go({ kind: "conversation", handle: select.value }); select.value = ""; };
        control = select;
      }
      control.className = "zoom-suggestion-mark";
      control.title = control.getAttribute("aria-label")!;
      return { block, control };
    });
    layer.replaceChildren(...marks.map(m => m.control));
    position();
  };
  // Pinning changes the editor's transform and subject without committing a record change.
  const observer = new MutationObserver(position);
  observer.observe(editor, { attributes: true, subtree: true,
    attributeFilter: ["style", "hidden", "data-aperture", "data-aperture-subject"] });
  const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(position);
  resize?.observe(editor);
  win.addEventListener("scroll", position, true);
  win.addEventListener("resize", position);
  return { refresh, destroy: () => {
    observer.disconnect(); resize?.disconnect();
    win.removeEventListener("scroll", position, true);
    win.removeEventListener("resize", position);
    for (const { block } of marks) block.removeAttribute("data-open-suggestion");
    layer.remove();
  } };
};
