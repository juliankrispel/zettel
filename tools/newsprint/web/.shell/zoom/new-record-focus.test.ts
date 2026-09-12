// @vitest-environment jsdom
import { expect, test } from "vitest";
import { focusEmptyHeadline } from "./new-record.ts";

test("a newborn headline receives the caret, while existing prose keeps its selection", () => {
  const host = document.body.appendChild(document.createElement("div"));
  host.contentEditable = "true";
  host.tabIndex = 0;
  try {
    host.innerHTML = "<h1><br></h1>";
    focusEmptyHeadline(host);
    expect(document.activeElement).toBe(host);
    expect(document.getSelection()!.anchorNode).toBe(host.firstElementChild);
    expect(document.getSelection()!.isCollapsed).toBe(true);
    host.innerHTML = "<p>Existing prose</p>";
    const selection = document.getSelection()!;
    selection.setPosition(host.firstElementChild!.firstChild, 3);
    focusEmptyHeadline(host);
    expect(selection.anchorOffset).toBe(3);
    expect(selection.anchorNode).toBe(host.firstElementChild!.firstChild);
  } finally { host.remove(); }
});
