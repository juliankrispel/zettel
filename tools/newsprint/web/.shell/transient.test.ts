// @vitest-environment jsdom
import { expect, test, vi } from "vitest";
import { bindDismissible } from "./transient.js";

test("Escape dismisses one nested layer and returns exact focus", () => {
  document.body.innerHTML = `<button id="outer-open">Outer</button><section id="outer">
    <button id="inner-open">Inner</button><section id="inner"><input></section></section>`;
  const outer = document.getElementById("outer")!;
  const inner = document.getElementById("inner")!;
  const outerOpen = document.getElementById("outer-open") as HTMLButtonElement;
  const innerOpen = document.getElementById("inner-open") as HTMLButtonElement;
  const input = inner.querySelector("input")!;
  const closed: string[] = [];
  const outerBinding = bindDismissible(outer, () => closed.push("outer"), () => outerOpen.focus());
  const innerBinding = bindDismissible(inner, () => closed.push("inner"), () => innerOpen.focus());

  input.focus();
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  expect(closed).toEqual(["inner"]);
  expect(document.activeElement).toBe(innerOpen);

  innerOpen.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  expect(closed).toEqual(["inner", "outer"]);
  expect(document.activeElement).toBe(outerOpen);

  innerBinding.destroy();
  outerBinding.destroy();
});

test("Cancel and light-dismiss share focus return, and teardown removes Escape", () => {
  document.body.innerHTML = `<button>Open</button><section tabindex="-1"></section>`;
  const opener = document.querySelector("button")!;
  const surface = document.querySelector("section")!;
  const close = vi.fn();
  const binding = bindDismissible(surface, close, () => opener.focus());

  binding.dismiss();
  expect(close).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(opener);

  binding.destroy();
  surface.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  expect(close).toHaveBeenCalledOnce();
});
