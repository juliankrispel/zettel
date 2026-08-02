// @vitest-environment jsdom
import { test, expect, beforeEach, afterEach } from "vitest";
import { createEditor, type Editor } from "@zettel/editor";
import { renderFormatToolbar } from "./format-toolbar.tsx";

let host: HTMLElement;
let root: HTMLElement;
let editor: Editor | undefined;

beforeEach(() => {
  host = document.createElement("div");
  root = document.createElement("div");
  document.body.append(host, root);
});

afterEach(() => {
  editor?.destroy();
  editor = undefined;
  host.remove();
  root.remove();
});

const mount = (): void => {
  editor = createEditor({ agent: "seat" });
  editor.mount(root);
  editor.type("hello");
  editor.selectAll();
  renderFormatToolbar(host, { editor: () => editor });
};

const click = (label: string): void => {
  const btn = [...host.querySelectorAll<HTMLButtonElement>(".format-toolbar-btn")]
    .find((b) => b.textContent === label);
  if (!btn) throw new Error(`button ${label}`);
  btn.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
};

test("format toolbar renders one button per action", () => {
  mount();
  expect(host.querySelectorAll(".format-toolbar-btn").length).toBe(5);
  const first = host.querySelector<HTMLElement>(".format-toolbar-btn")!;
  expect(first.getAttribute("aria-describedby")).toMatch(/^newsprint-tooltip-/);
  expect(host.querySelector(`#${first.getAttribute("aria-describedby")}`)?.getAttribute("role")).toBe("tooltip");
});

test("H1 turns the paragraph into an h1", () => {
  mount();
  click("H1");
  expect(root.querySelector("h1")).not.toBeNull();
  expect(root.querySelector("p")).toBeNull();
});

test("H2 turns the paragraph into an h2", () => {
  mount();
  click("H2");
  expect(root.querySelector("h2")).not.toBeNull();
});

test("Code turns the paragraph into a pre", () => {
  mount();
  click("Code");
  expect(root.querySelector("pre")).not.toBeNull();
});

test("inline code wraps the selection in code", () => {
  mount();
  click("`");
  expect(root.querySelector("code")?.textContent).toBe("hello");
});
