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

test("the head shows the passage washed, and its context dimmed around it", () => {
  const header = setup();
  header.render(CONTEXT);
  expect(host.hidden).toBe(false);
  const head = host.querySelector(".zoom-convo-head")!;
  expect(head.textContent).toBe(
    "Glucose production by the liver is strongly inhibited in the blood.",
  );
  const passage = head.querySelector(".zoom-convo-passage")!;
  expect(passage.tagName).toBe("MARK");
  expect(passage.textContent).toBe("strongly inhibited");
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

test("a passage with no sentence around it renders the passage alone", () => {
  const header = setup();
  header.render({ before: "", passage: "the whole record", after: "" });
  expect(host.querySelector(".zoom-convo-head")!.textContent).toBe("the whole record");
});

test("re-rendering replaces the head rather than appending a second one", () => {
  const header = setup();
  header.render(CONTEXT);
  header.render({ before: "", passage: "something else", after: "" });
  expect(host.querySelectorAll(".zoom-convo-head")).toHaveLength(1);
  expect(host.querySelector(".zoom-convo-passage")!.textContent).toBe("something else");
});

test("destroy empties the host", () => {
  const header = setup();
  header.render(CONTEXT);
  header.destroy();
  expect(host.children).toHaveLength(0);
});
