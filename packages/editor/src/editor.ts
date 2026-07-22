import { marker, sumTree, type Doc } from "@zettel/model";
import { mount, type MountHandle } from "@zettel/view-dom";

export interface Editor {
  readonly agent: string;
  readonly doc: Doc;
  mount(el: HTMLElement): Editor;
  type(text: string): void;
  bold(): void;
  italic(): void;
  link(url: string | null): void;
  toggleList(): void;
  selectAll(): void;
  undo(): void;
  redo(): void;
  subscribe(listener: () => void): () => void;
  destroy(): void;
}

const genAgent = (): string =>
  (typeof crypto !== "undefined" && "randomUUID" in crypto) ? crypto.randomUUID() : `agent-${Math.random().toString(36).slice(2)}`;

const emptyDocFor = (agent: string): Doc => ({ store: sumTree([marker({ agent, counter: 0 }, "paragraph")]), markOps: [] });

export const createEditor = (opts?: { agent?: string; doc?: Doc }): Editor => {
  const agent = opts?.agent ?? genAgent();
  const seed: Doc = opts?.doc ?? emptyDocFor(agent);
  let handle: MountHandle | null = null;
  let rootEl: HTMLElement | null = null;

  const need = (): MountHandle => {
    if (handle === null) throw new Error("@zettel/editor: call editor.mount(el) before editing");
    return handle;
  };

  const editor: Editor = {
    get agent() { return agent; },
    get doc() { return handle ? handle.getDoc() : seed; },
    mount(el) { handle = mount(el, seed, { agent }); rootEl = el; return editor; },
    type(text) { need().insertText(text); },
    bold() { need().toggleMark("bold"); },
    italic() { need().toggleMark("italic"); },
    link(url) { need().link(url); },
    toggleList() { need().toggleList(); },
    selectAll() {
      need();
      const el = rootEl!;
      // A container-addressed range (selectNodeContents(el) -> (el,0)..(el,N))
      // does not reliably resolve through mount's domPointToOffset in jsdom:
      // it silently no-ops (resolveRange sees hi<=lo) instead of covering the
      // full content, so a subsequent toggleMark() is a no-op too -- and a
      // FOLLOWING undo() then walks back to the wrong undo unit (see Probe 1:
      // it deleted "hello" instead of un-bolding it). Walking to the first and
      // last TEXT nodes and anchoring the range at their edges is what
      // mount's own selection handling resolves correctly, so build the range
      // that way instead of trusting selectNodeContents on the container.
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let first: Text | null = null;
      let last: Text | null = null;
      for (let n = walker.nextNode(); n !== null; n = walker.nextNode()) {
        const t = n as Text;
        if (first === null) first = t;
        last = t;
      }
      const range = document.createRange();
      if (first === null || last === null) {
        range.selectNodeContents(el);
      } else {
        range.setStart(first, 0);
        range.setEnd(last, last.length);
      }
      const sel = window.getSelection();
      if (!sel) throw new Error("@zettel/editor: no window Selection available");
      sel.removeAllRanges();
      sel.addRange(range);
    },
    undo() { need().undo(); },
    redo() { need().redo(); },
    subscribe(listener) { return need().subscribe(listener); },
    destroy() { handle?.destroy(); handle = null; },
  };
  return editor;
};
