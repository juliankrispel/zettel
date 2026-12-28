import { createEditor, type Editor, type Extension } from "@zettel/editor";
import { kit } from "@zettel/kit";
import { callout, calloutKeys, highlight } from "../index.js";

// An extension is plain frozen data: views, definitions, keys, paste, decorations and/or setup.
export const calloutExtension: Extension = Object.freeze({
  views: [callout, highlight],
  keys: [calloutKeys],
  setup(editor: Editor) {
    const stop = editor.onSelectionChange(() => {
      // Viewport coordinates of the live selection (null when headless or blurred).
      const _rect = editor.selectionRect();
      void _rect;
    });
    return stop;
  },
});

// Later extensions override earlier ones for views, textBlock, key priority and paste priority.
export const makeExtendedEditor = (el: HTMLElement): Editor =>
  createEditor({ extensions: [kit, calloutExtension] }).mount(el);
