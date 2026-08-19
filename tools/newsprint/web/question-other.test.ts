// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { openQuestionOtherForm } from "./question-other.tsx";

afterEach(() => {
  document.body.replaceChildren();
});

test("Other expands and submits inline without navigating to the comments pane", () => {
  const slot = document.createElement("div");
  document.body.append(slot);
  const submit = vi.fn();

  openQuestionOtherForm(slot, { onSubmit: submit });
  const input = slot.querySelector<HTMLInputElement>('[aria-label="Other answer"]')!;
  expect(input).toBe(document.activeElement);
  expect(slot.querySelector<HTMLButtonElement>('button[type="submit"]')?.textContent).toBe("Add & choose");
  input.value = "Try later";
  input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: "Try later" }));
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true, cancelable: true }));
  expect(submit).not.toHaveBeenCalled();
  expect(slot.querySelector("form")).not.toBeNull();
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));

  expect(submit).toHaveBeenCalledWith("Try later");
  expect(slot.querySelector("form")).toBeNull();
  expect(document.querySelector(".composer-input")).toBeNull();
});

test("an empty Other answer cannot mint anything", () => {
  const slot = document.createElement("div");
  document.body.append(slot);
  const submit = vi.fn();

  openQuestionOtherForm(slot, { onSubmit: submit });
  const button = slot.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  expect(button.disabled).toBe(true);
  button.click();
  expect(submit).not.toHaveBeenCalled();
});
