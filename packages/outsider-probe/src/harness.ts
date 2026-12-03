// Test helpers built from the public surface only.

export const input = (on: Element, inputType: string, data: string | null = null): InputEvent => {
  const e = new InputEvent("beforeinput", { inputType, data, cancelable: true, bubbles: true });
  on.dispatchEvent(e);
  return e;
};
export const type = (on: Element, s: string): void => { for (const ch of s) input(on, "insertText", ch); };

// A key as a browser sends it: keydown, then (for Enter and Backspace, when nothing claimed the
// keydown) the beforeinput the browser would follow it with. Async: FINDING -- a keydown a command
// claims makes the mount swallow (preventDefault, no edit) the next claimable gesture until a
// microtask has run, so a second key fired in the same synchronous test is silently dropped.
// (insertText after a claimed `text: ` rule is not affected.)
export const press = async (on: Element, key: string, mods: { mod?: boolean; shift?: boolean; alt?: boolean } = {}): Promise<void> => {
  const e = new KeyboardEvent("keydown", { key, metaKey: mods.mod === true, shiftKey: mods.shift === true, altKey: mods.alt === true, cancelable: true, bubbles: true });
  on.dispatchEvent(e);
  if (!e.defaultPrevented && key === "Enter") input(on, "insertParagraph");
  if (!e.defaultPrevented && key === "Backspace") input(on, "deleteContentBackward");
  await Promise.resolve();
};

export const firePaste = (on: Element, plain: string, html = ""): void => {
  const event = new InputEvent("beforeinput", { inputType: "insertFromPaste", cancelable: true, bubbles: true });
  Object.defineProperty(event, "dataTransfer", {
    value: { getData: (t: string) => t === "text/plain" ? plain : t === "text/html" ? html : "" },
  });
  on.dispatchEvent(event);
};

// The text node holding character `at` of `host`'s text, and the offset in it.
const pointIn = (host: Element, at: number): [Node, number] => {
  const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
  let left = at;
  for (let n = walker.nextNode(); n !== null; n = walker.nextNode()) {
    const len = (n as Text).data.length;
    if (left <= len) return [n, left];
    left -= len;
  }
  return [host, 0];
};
export const caret = (host: Element, at: number): void => {
  const [n, o] = pointIn(host, at);
  window.getSelection()!.setBaseAndExtent(n, o, n, o);
};
export const select = (host: Element, from: number, to: number): void => {
  const [a, ao] = pointIn(host, from);
  const [b, bo] = pointIn(host, to);
  window.getSelection()!.setBaseAndExtent(a, ao, b, bo);
};

// The drawn HTML without the mount's bookkeeping attributes.
export const drawn = (el: Element): string => {
  const copy = el.cloneNode(true) as Element;
  for (const node of copy.querySelectorAll("*")) {
    for (const name of [...node.getAttributeNames()]) if (name.startsWith("data-z") || name === "contenteditable" || name === "id") node.removeAttribute(name);
  }
  return copy.innerHTML;
};

export { outline as shape } from "@zettel/editor/testing";
