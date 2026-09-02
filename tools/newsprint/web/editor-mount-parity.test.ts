// @vitest-environment jsdom
import { afterEach, expect, test } from "vitest";
import { apply, doc, marker, pid, positionCount, spliceAt, text, tx } from "@zettel/model";
import { createEditorMount } from "./editor-mount.ts";

afterEach(() => { document.body.replaceChildren(); });

const shapeOf = (element: HTMLElement) => ({
  attributes: [...element.attributes].map(({ name, value }) => [name, value]),
  innerHTML: element.innerHTML,
});

test("the legacy editor DOM stays byte-identical through mount, local edit and peer repaint", () => {
  const element = document.createElement("main");
  let commits = 0;
  document.body.append(element);
  const mountEditor = createEditorMount({
    agent: "julian",
    shelf: () => null,
  });
  const editor = mountEditor(
    doc(
      marker(pid("seed", 0), "heading"), text(pid("seed", 1), "Mount seam"),
      marker(pid("seed", 20), "paragraph"), text(pid("seed", 21), "Before"),
    ),
    element,
    {
      onCommit: () => { commits += 1; },
      onPassageArrival: () => {},
      onRefusal: () => {},
    },
  );

  const checkpoints = [shapeOf(element)];
  editor.dispatch(spliceAt(editor.doc, positionCount(editor.doc), 0, [text(pid("julian", 100), " local")]));
  checkpoints.push(shapeOf(element));
  expect(commits).toBe(1);
  editor.setDoc(apply(editor.doc, tx(
    { agent: "peer", origin: "peer" },
    spliceAt(editor.doc, positionCount(editor.doc), 0, [text(pid("peer", 100), " peer")]),
  )));
  checkpoints.push(shapeOf(element));
  expect(commits).toBe(1);

  expect(checkpoints).toEqual([
    {
      attributes: [["contenteditable", "true"], ["aria-label", "Record body"]],
      innerHTML: "<h1 data-z=\"seed:0\" id=\"0.c2VlZA\">Mount seam</h1><p data-z=\"seed:20\" id=\"20.c2VlZA\">Before</p>",
    },
    {
      attributes: [["contenteditable", "true"], ["aria-label", "Record body"]],
      innerHTML: "<h1 data-z=\"seed:0\" id=\"0.c2VlZA\">Mount seam</h1><p data-z=\"seed:20\" id=\"20.c2VlZA\">Before local</p>",
    },
    {
      attributes: [["contenteditable", "true"], ["aria-label", "Record body"]],
      innerHTML: "<h1 data-z=\"seed:0\" id=\"0.c2VlZA\">Mount seam</h1><p data-z=\"seed:20\" id=\"20.c2VlZA\">Before local peer</p>",
    },
  ]);
  editor.destroy();
});
