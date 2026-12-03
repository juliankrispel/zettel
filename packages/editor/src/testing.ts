// For a host's tests: build a starting document, and read one back as text.
import { project, type ChildNode } from "@zettel/projection";
import type { Editor } from "./editor.js";

export { doc, marker, text, island, inlineObject, pid } from "@zettel/model";

/** The editor's document as it is read, one line per block as `type[attr=value] "text"`, children
 *  indented. A container the reading supplies for a block stored where it may not sit is `(type)`. */
export const outline = (editor: Editor): string => {
  const lines: string[] = [];
  const walk = (b: ChildNode, depth: number): void => {
    const attrs = b.kind === "block" ? Object.entries(b.attrs ?? {}).map(([k, v]) => `${k}=${String(v)}`).join(",") : "";
    const own = b.kind === "block" ? b.inline.map((n) => n.kind === "text" ? n.text : `{${n.kind === "island" ? n.islandType : n.objectType}}`).join("") : "";
    lines.push(`${"  ".repeat(depth)}${b.kind === "shadow" ? `(${b.blockType})` : b.blockType}${attrs && `[${attrs}]`}${own && ` "${own}"`}`);
    for (const c of b.children) walk(c, depth + 1);
  };
  for (const c of project(editor.doc, undefined, { schema: editor.schema }).children) walk(c, 0);
  return lines.join("\n");
};
