// @vitest-environment jsdom
/** @jsxImportSource preact */
import { h, render } from "preact";
import { afterEach, expect, test, vi } from "vitest";
import { Button, Tooltip } from "./ui.tsx";

afterEach(() => {
  render(null, document.body);
  document.body.replaceChildren();
});

test("tooltip hides when focus leaves the window", async () => {
  const host = document.createElement("div");
  document.body.append(host);

  render(
    h(Tooltip, {
      label: "Invite agent",
      children: (props) => h("button", { ...props, type: "button" }, "Invite"),
    }),
    host,
  );

  const root = host.querySelector<HTMLElement>(".ui-tooltip-root")!;
  const button = host.querySelector<HTMLButtonElement>("button")!;

  button.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
  await vi.waitFor(() => expect(root.classList.contains("is-visible")).toBe(true));

  window.dispatchEvent(new Event("blur"));
  await vi.waitFor(() => expect(root.classList.contains("is-visible")).toBe(false));
});

test("button tooltip hides after activating the button", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const onClick = vi.fn();

  render(h(Button, { tooltip: "Copy invite", onClick }, "Invite"), host);

  const root = host.querySelector<HTMLElement>(".ui-tooltip-root")!;
  const button = host.querySelector<HTMLButtonElement>("button")!;

  button.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
  await vi.waitFor(() => expect(root.classList.contains("is-visible")).toBe(true));

  button.click();
  expect(onClick).toHaveBeenCalledOnce();
  await vi.waitFor(() => expect(root.classList.contains("is-visible")).toBe(false));
});
