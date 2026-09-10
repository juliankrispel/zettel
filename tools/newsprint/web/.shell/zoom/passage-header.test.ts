// @vitest-environment jsdom
//
// The two tests at the top MOVED HERE from conversation/view.test.ts (:30 and, in part, :207):
// the head is no longer something `renderConversation` builds, so its assertions belong to the
// component that does build it.
import { afterEach, expect, test } from "vitest";
import { mountPassageHeader } from "./passage-header.ts";

let host: HTMLElement;
afterEach(() => { document.body.replaceChildren(); });

const setup = () => {
  host = document.body.appendChild(document.createElement("div"));
  host.id = "zoom-passage";
  return mountPassageHeader(host);
};

const CONTEXT = {
  before: "Glucose production by the liver is ",
  passage: "strongly inhibited",
  after: " in the blood.",
};

test("the head is an empty aperture slot, with an accessible passage name", () => {
  const header = setup();
  header.render(CONTEXT);
  expect(host.hidden).toBe(false);
  expect(host.querySelector(".zoom-convo-head")!.textContent).toBe("");
  expect(host.querySelector(".zoom-convo-passage")).toBeNull();
  expect(host.getAttribute("aria-label")).toBe(CONTEXT.passage);
});

test("the hairline rule is part of the header, so it pins with the passage", () => {
  const header = setup();
  header.render(CONTEXT);
  expect(host.querySelector("hr.zoom-convo-rule")).not.toBeNull();
  // And it is INSIDE the header host -- not a sibling that scrolls away underneath it.
  expect(host.querySelector("hr.zoom-convo-rule")!.parentElement).toBe(host);
});

test("render(null) hides the header and empties it", () => {
  const header = setup();
  header.render(CONTEXT);
  header.render(null);
  expect(host.hidden).toBe(true);
  expect(host.children).toHaveLength(0);
});

test("a passage without context still leaves a visual slot", () => {
  const header = setup();
  header.render({ before: "", passage: "the whole record", after: "" });
  expect(host.querySelector(".zoom-convo-head")!.getAttribute("aria-hidden")).toBe("true");
});

test("re-rendering replaces the head rather than appending a second one", () => {
  const header = setup();
  header.render(CONTEXT);
  header.render({ before: "", passage: "something else", after: "" });
  expect(host.querySelectorAll(".zoom-convo-head")).toHaveLength(1);
  expect(host.getAttribute("aria-label")).toBe("something else");
});

test("destroy empties the host", () => {
  const header = setup();
  header.render(CONTEXT);
  header.destroy();
  expect(host.children).toHaveLength(0);
});
