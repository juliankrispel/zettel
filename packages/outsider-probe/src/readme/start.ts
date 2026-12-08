import { createEditor, toHtml, type Editor } from "@zettel/editor";
import { fromMarkdown, kit, toMarkdown } from "@zettel/kit";

// An editor in `el` with the kit's blocks, marks and keys, starting from a document read from Markdown.
export const start = (el: HTMLElement): Editor =>
  createEditor({ ...kit, doc: fromMarkdown("# Notes\n\nSome **bold** text.") }).mount(el);

// The document out, as HTML and as Markdown.
export const save = (editor: Editor): { html: string; markdown: string } => ({
  html: toHtml(editor.doc, kit),
  markdown: toMarkdown(editor.doc),
});
