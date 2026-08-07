// tools/newsprint/web/turn-editor.ts
//
// The in-turn reply editor: a real @zettel/editor mounted INSIDE a `.turn`, so an edit happens
// where the reply is rather than in a field somewhere else.
//
// It is the surface registry's THIRD member and its first CHURNING one. The document surface
// and the composer are each registered once for the page's life; this one opens and closes on
// every edit, which makes its teardown load-bearing rather than tidy. A missed unregister
// leaves an entry pointing at a destroyed editor and every chord routed to it hits a dead
// object -- silently, because nothing on screen looks wrong. Hence `destroy()` releases the
// registration and the toolbar together, and the leak gate in turn-editor.test.ts runs eight
// open/close cycles ending alternately in Save and Cancel.
//
// WHY IT LIVES HERE rather than inline in main.ts: main.ts runs fetch/EventSource/
// location.search at module top level and cannot be imported by a test, so anything that only
// exists there is ungated by construction. The same reason composer.ts, writes.ts and
// floating-toolbar.tsx are siblings rather than inhabitants of main.ts.
import { createEditor, type Editor } from "@zettel/editor";
import { fromDoc, serialize } from "@zettel/markdown";
import { deserialize } from "@zettel/model";
import { replyToMarkdown as replyBlocksToMarkdown, type ReplyBlock } from "@zettel/marginalia";
import { importMarkdown } from "../../md-import/src/import.ts";
import { attachFloatingToolbar } from "./floating-toolbar.tsx";
import { REPLY_FEATURES, registerSurface } from "./surfaces.ts";

// The block-spelling logic itself now lives in ONE place, `@zettel/marginalia`'s
// `reply-markdown.ts` -- moved there so the CLI's thread renderer (Task 8) reads a saved
// reply's block kinds through the SAME function rather than growing a second copy. Two
// implementations of one fact is exactly the bug class this slice exists to remove: this
// file's own local copy used to hardcode every block to `kind: "paragraph"`, so opening a list
// reply for edit and saving it UNCHANGED silently retyped every block to a paragraph.
//
// `ReplyBlock.kind` (comments.ts) is REQUIRED precisely so a *reader* can no longer make that
// mistake -- but this file's own pre-existing test fixtures (turn-editor.test.ts) predate that
// field and pass plain `{text, marks}` literals with no `kind` at all. `ReplyBlockLike` is the
// lenient shape those call sites already rely on; an absent `kind` here means "paragraph",
// exactly as `@zettel/marginalia`'s WRITE side already treats an absent `InlinePara.kind`
// (comments.ts). This is a default-fill adapter, not a second copy of the spelling switch.
export interface ReplyBlockLike extends Omit<ReplyBlock, "kind"> {
  readonly kind?: ReplyBlock["kind"];
}

export const replyToMarkdown = (blocks: readonly ReplyBlockLike[]): string =>
  replyBlocksToMarkdown(blocks.map((b) => ({ kind: "paragraph" as const, ...b })));

export interface TurnEditor {
  /** The reply being edited. */
  readonly handle: string;
  /** The live editor -- a GETTER's worth of value, exposed for the registry's routing gates. */
  readonly editor: Editor;
  /** The current draft, as markdown. */
  markdown(): string;
  focus(): void;
  /** Report the edit. Does NOT tear down -- the caller decides what a save means. */
  save(): void;
  /** Abandon the edit. Does NOT tear down, for the same reason. */
  cancel(): void;
  destroy(): void;
}

// The draft doc is LOCAL-ONLY, exactly like the composer's: it never reaches the record. Only
// the markdown `save()` reports does, and `writer.editReply` re-mints every id under the real
// seat. So the importer's own agent id ("edit/local") is free to be a placeholder -- it names
// ids that die when this editor does.
const seedDoc = (markdown: string) => deserialize(importMarkdown(markdown, "edit/local"));

export const mountTurnEditor = (opts: {
  readonly host: HTMLElement;
  readonly handle: string;
  readonly markdown: string;
  onSave(handle: string, markdown: string): void;
  onCancel(): void;
}): TurnEditor => {
  opts.host.replaceChildren();

  // Seeded from the reply's MARKDOWN, through the importer -- not by typing the source as
  // plain text. Typing it would show the author `**bold**` as four literal characters they
  // then have to clean up, which is an edit surface that punishes you for having formatted
  // anything.
  const editor = createEditor({
    doc: seedDoc(opts.markdown),
    registerBuiltinIslands: false,
    promptFor: (current) => current ?? "https://",
  }).mount(opts.host);

  const surface = registerSurface({
    host: opts.host,
    editor: () => editor,
    features: REPLY_FEATURES,
  });

  const detachToolbar = attachFloatingToolbar({
    host: opts.host,
    features: REPLY_FEATURES,
    surfaceId: surface.id,
    editor: () => editor,
    getSelection: () => editor.selectionOffsets(),
  });

  const markdown = (): string => serialize(fromDoc(editor.doc)).trimEnd();
  const save = (): void => { opts.onSave(opts.handle, markdown()); };
  const cancel = (): void => { opts.onCancel(); };

  // Cmd/Ctrl+Enter saves THIS edit. The listener is on this host, so a keystroke here can
  // never reach the composer's own Cmd/Ctrl+Enter listener on ITS host -- which is the point:
  // with two draft editors live on one pane, a chord meant for one must not file the other.
  // Escape abandons, matching the mention menu's own dismissal.
  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.key === "Escape") { e.preventDefault(); cancel(); return; }
    if (e.key !== "Enter" || (!e.metaKey && !e.ctrlKey)) return;
    e.preventDefault();
    save();
  };
  opts.host.addEventListener("keydown", onKeyDown);

  return {
    handle: opts.handle,
    editor,
    markdown,
    focus: () => { opts.host.focus(); },
    save,
    cancel,
    destroy() {
      opts.host.removeEventListener("keydown", onKeyDown);
      detachToolbar();
      surface.unregister();
      editor.destroy();
    },
  };
};
