// @vitest-environment jsdom
// M2.5 follow-up — the link door. Cmd/Ctrl+K is bound inside view-dom's mount
// (mount.ts's onKeyDown, beside Tab), so every surface that mounts an editor has
// inherited it since M1. That inheritance was ASSUMED here rather than shown, and
// an assumed door is how the marginalia brief's Finding 1 happened; these walk it.
import { test, expect, beforeEach, afterEach } from "vitest";
import { attributesAt } from "@zettel/model";
import { createEditor, type Editor } from "./editor.js";

let el: HTMLElement;
let editor: Editor | undefined;

beforeEach(() => { el = document.createElement("div"); document.body.append(el); });
afterEach(() => { editor?.destroy(); editor = undefined; el.remove(); });

const cmdK = () => {
  el.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true, cancelable: true, bubbles: true }));
};

test("Cmd+K over a selection links it — the door is real, not assumed", () => {
  const asked: (string | undefined)[] = [];
  editor = createEditor({ promptFor: (current) => { asked.push(current); return "https://example.com"; } });
  editor.mount(el);
  editor.type("hello");
  editor.selectAll();
  cmdK();
  expect(asked).toEqual([undefined]); // nothing linked yet, so nothing to prefill
  const a = el.querySelector("a");
  expect(a).not.toBeNull();
  expect(a!.getAttribute("href")).toBe("https://example.com");
  expect(attributesAt(editor.doc, 1)["link"]).toBe("https://example.com");
});

test("Cmd+K on an already-linked range PREFILLS it, and an empty answer unlinks", async () => {
  const asked: (string | undefined)[] = [];
  let answer = "https://example.com";
  editor = createEditor({ promptFor: (current) => { asked.push(current); return answer; } });
  editor.mount(el);
  editor.type("hello");
  editor.selectAll();
  cmdK();
  // The exactly-once guard that stops a keydown and its beforeinput double-applying
  // one gesture clears on a microtask, so a SECOND gesture in the same tick would be
  // suppressed. Real keystrokes are never in the same tick; the neighbouring mount
  // suites yield here for the same reason.
  await Promise.resolve();
  answer = "";
  editor.selectAll();
  cmdK();
  expect(asked).toEqual([undefined, "https://example.com"]); // the second call was prefilled
  expect(el.querySelector("a")).toBeNull();
});

test("a cancelled prompt changes nothing", () => {
  editor = createEditor({ promptFor: () => null });
  editor.mount(el);
  editor.type("hello");
  editor.selectAll();
  cmdK();
  expect(el.querySelector("a")).toBeNull();
  expect(el.textContent).toBe("hello");
});

test("a dangerous scheme never reaches the DOM as an href", () => {
  editor = createEditor({ promptFor: () => "javascript:alert(1)" });
  editor.mount(el);
  editor.type("hello");
  editor.selectAll();
  cmdK();
  // safeHref refuses it at render: the mark may be in the doc, but no <a href> is built.
  expect(el.querySelector("a[href]")).toBeNull();
});
