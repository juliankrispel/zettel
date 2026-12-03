import { createEditor, fromMarkdown, type Editor } from "@zettel/editor";

// Two editors on one document: each applies what the other commits.
export const pair = (left: HTMLElement, right: HTMLElement): [Editor, Editor] => {
  const doc = fromMarkdown("One document.");
  const a = createEditor({ peer: "a", doc }).mount(left);
  const b = createEditor({ peer: "b", doc }).mount(right);
  a.onCommit((txn) => b.applyExternal(txn));
  b.onCommit((txn) => a.applyExternal(txn));
  return [a, b];
};
