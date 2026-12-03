import { createEditor, fromMarkdown, toHtml, toMarkdown, type Editor } from "@zettel/editor";

// An editor in `el`, starting from a document read from Markdown.
export const start = (el: HTMLElement): Editor =>
  createEditor({ doc: fromMarkdown("# Notes\n\nSome **bold** text.") }).mount(el);

// The document out, as HTML and as Markdown.
export const save = (editor: Editor): { html: string; markdown: string } => ({
  html: toHtml(editor.doc),
  markdown: toMarkdown(editor.doc),
});
