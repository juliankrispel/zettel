import { markAt, toggleMark, type Command, type Editor, type EditorState } from "@zettel/editor";
import { marks } from "@zettel/kit";
import { highlightDef } from "../definitions.js";

// Each tool: its label, the command it runs, and whether it shows as on at a selection.
const tools: [label: string, command: Command, on: (state: EditorState) => boolean][] = [
  ["Bold", toggleMark(marks.bold), (s) => markAt(s, marks.bold)],
  ["Highlight", toggleMark(highlightDef, "yellow"), (s) => markAt(s, highlightDef) !== undefined],
];

// Adds a button per tool to `into`. Returns what stops it following the selection.
export const toolbar = (editor: Editor, into: HTMLElement): (() => void) => {
  const buttons = tools.map(([label, command, on]) => {
    const button = into.appendChild(document.createElement("button"));
    button.type = "button";
    button.textContent = label;
    // Without this, pressing the button takes the selection out of the editor.
    button.addEventListener("mousedown", (e) => e.preventDefault());
    button.addEventListener("click", () => { editor.run(command); refresh(); });
    return { button, on };
  });
  const refresh = (): void => {
    const state = editor.state;
    for (const { button, on } of buttons) button.setAttribute("aria-pressed", String(state !== undefined && on(state)));
  };
  document.addEventListener("selectionchange", refresh);
  return () => document.removeEventListener("selectionchange", refresh);
};
