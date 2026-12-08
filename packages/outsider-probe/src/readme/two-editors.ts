import { createEditor, type Editor } from "@zettel/editor";
import { fromMarkdown, kit } from "@zettel/kit";

// Two editors on one document: each applies what the other commits.
export const pair = (left: HTMLElement, right: HTMLElement): [Editor, Editor] => {
  const doc = fromMarkdown("One document.");
  const a = createEditor({ ...kit, peer: "a", doc }).mount(left);
  const b = createEditor({ ...kit, peer: "b", doc }).mount(right);
  a.onCommit((txn) => b.applyExternal(txn));
  b.onCommit((txn) => a.applyExternal(txn));
  return [a, b];
};
