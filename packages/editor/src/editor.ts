import { marker, sumTree, serializePositionId, parsePositionId, resolveBlock, type Doc } from "@zettel/model";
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
  // A URL-safe handle for the block whose marker most closely precedes
  // `offset` (the nearest STRICTLY preceding marker -- see @zettel/model's
  // store.blockAt). `offset` sits AT the implicit head block when no marker
  // precedes it (e.g. offset 0, always -- nothing is ever strictly before
  // the very first position): that block is unlinkable, so this returns
  // null rather than a handle. Use `resolveBlockHandle` to turn the handle
  // back into a live position later.
  blockHandleAt(offset: number): string | null;
  // Resolve a block handle minted by `blockHandleAt` against the CURRENT
  // doc. {exact:true} -> the block is still live, `position` is its offset
  // now. {exact:false} -> the block existed and died (merge/delete);
  // `position` is the collapse point. null -> this id was never in the doc.
  // A MALFORMED token (fails `parsePositionId`, e.g. bad base64 or a
  // non-canonical counter) THROWS rather than returning null -- callers
  // handling untrusted/foreign tokens must guard for that separately.
  resolveBlockHandle(token: string): { position: number; exact: boolean } | null;
}

const genAgent = (): string =>
  (typeof crypto !== "undefined" && "randomUUID" in crypto) ? crypto.randomUUID() : `agent-${Math.random().toString(36).slice(2)}`;

const emptyDocFor = (agent: string): Doc => ({ store: sumTree([marker({ agent, counter: 0 }, "paragraph")]), markOps: [] });

// Create an editor. `opts.agent` defaults to a fresh opaque id (so two editors,
// and a reloaded editor over a saved doc, never collide ids). WARNING: when
// loading a saved doc via `opts.doc`, do NOT also pass an `opts.agent` equal to
// that doc's own authoring agent -- the new session's allocator starts at
// counter 1 under `agent` and would collide with the loaded doc's existing
// counters. The default (omit `opts.agent` on reload -> fresh id) is always
// safe; only explicit reuse of the loaded doc's agent is the footgun.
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
    blockHandleAt(offset) {
      const d = need().getDoc();
      const m = d.store.blockAt(offset);
      return m === null ? null : serializePositionId(m);
    },
    resolveBlockHandle(token) {
      return resolveBlock(need().getDoc(), parsePositionId(token));
    },
    destroy() { handle?.destroy(); handle = null; },
  };
  return editor;
};
