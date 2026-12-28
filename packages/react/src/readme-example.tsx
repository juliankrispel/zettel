import { markAt, toggleMark } from "@zettel/editor";
import { blocks, kit, marks, setBlockType } from "@zettel/kit";
import {
  FloatingToolbar, shallowEqual, SlashMenu, useEditorState, useZettelEditor, ZettelEditor,
  type SlashMenuItem,
} from "./index.ts";

const slashItems: readonly SlashMenuItem[] = [
  { id: "h1", label: "Heading 1", run: (e) => { e.run(setBlockType(blocks.heading)); } },
  { id: "quote", label: "Quote", run: (e) => { e.run(setBlockType(blocks.blockquote)); } },
];

export const ExampleApp = () => {
  const editor = useZettelEditor(() => ({ extensions: [kit] }));
  const { bold } = useEditorState(
    editor,
    (e) => ({ bold: e.state !== undefined && markAt(e.state, marks.bold) === true }),
    shallowEqual,
  );
  return (
    <>
      <FloatingToolbar editor={editor}>
        <button type="button" aria-pressed={bold} onClick={() => editor.run(toggleMark(marks.bold))}>
          Bold
        </button>
      </FloatingToolbar>
      <ZettelEditor editor={editor} />
      <SlashMenu editor={editor} items={slashItems} />
    </>
  );
};
