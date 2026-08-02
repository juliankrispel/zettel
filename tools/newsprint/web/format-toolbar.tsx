/** @jsxImportSource preact */
import { type Editor } from "@zettel/editor";
import { render } from "preact";
import { Button } from "./ui.tsx";

export interface FormatToolbarOptions {
  readonly editor: () => Editor | undefined;
}

interface FormatAction {
  readonly label: string;
  readonly title: string;
  readonly run: (editor: Editor) => void;
}

export const formatActions = (): readonly FormatAction[] => [
  { label: "P", title: "Paragraph (⌘⌥0 / Ctrl+Alt+0)", run: (e) => e.setBlockType("paragraph") },
  { label: "H1", title: "Heading 1 — type # and space, or ⌘⌥1 / Ctrl+Alt+1", run: (e) => e.setBlockType("heading") },
  { label: "H2", title: "Heading 2 — type ## and space, or ⌘⌥2 / Ctrl+Alt+2", run: (e) => e.setBlockType("heading-2") },
  { label: "Code", title: "Code block — type ``` then Enter", run: (e) => e.setBlockType("code") },
  { label: "`", title: "Inline code (⌘E / Ctrl+E)", run: (e) => e.code() },
];

const FormatToolbar = ({ opts }: { readonly opts: FormatToolbarOptions }) => (
  <div className="format-toolbar" role="toolbar" aria-label="Block formatting">
    {formatActions().map((action) => (
      <Button
        key={action.label}
        className="format-toolbar-btn"
        aria-label={action.title}
        tooltip={action.title}
        onMouseDown={(event) => {
          // Keep the caret in the editor; a button click would otherwise blur it first.
          event.preventDefault();
          const ed = opts.editor();
          if (ed !== undefined) action.run(ed);
        }}
      >
        {action.label}
      </Button>
    ))}
  </div>
);

export const renderFormatToolbar = (host: HTMLElement, opts: FormatToolbarOptions): void => {
  render(<FormatToolbar opts={opts} />, host);
};
