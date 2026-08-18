// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { contentsEntries, createTableOfContents } from "./table-of-contents.ts";

afterEach(() => {
  document.body.replaceChildren();
});

const heading = (tag: "h1" | "h2" | "h3", key: string, text: string): HTMLElement => {
  const el = document.createElement(tag);
  el.dataset["z"] = key;
  el.id = key;
  el.textContent = text;
  return el;
};

test("contentsEntries derives all three heading levels in document order", () => {
  const editor = document.createElement("div");
  editor.append(
    heading("h1", "a:1", "  A document  "),
    document.createElement("p"),
    heading("h3", "a:3", "A   detail\nwith spacing"),
    heading("h2", "a:2", ""),
  );

  expect(contentsEntries(editor)).toEqual([
    { key: "a:1", level: 1, title: "A document" },
    { key: "a:3", level: 3, title: "A detail with spacing" },
    { key: "a:2", level: 2, title: "Untitled heading" },
  ]);
});

test("the apparatus stays absent without headings and renders a navigable outline with them", () => {
  const editor = document.createElement("div");
  const host = document.createElement("nav");
  const frames: FrameRequestCallback[] = [];
  const onNavigate = vi.fn();
  document.body.append(host, editor);

  const contents = createTableOfContents({
    editorHost: editor,
    host,
    requestFrame: (callback) => frames.push(callback) - 1,
    onNavigate,
  });

  contents.refresh();
  frames.shift()!(0);
  expect(host.hidden).toBe(true);

  const title = heading("h1", "writer:4", "Working title");
  const section = heading("h2", "writer:9", "First section");
  editor.append(title, section);
  contents.refresh();
  frames.shift()!(1);

  expect(host.hidden).toBe(false);
  expect(host.children).toHaveLength(3);
  expect(host.firstElementChild?.classList.contains("contents-heading")).toBe(true);
  expect(host.firstElementChild?.textContent).toBe("In this document");
  expect(host.children[1]?.tagName).toBe("OL");
  expect(host.querySelector("summary, details, .contents-count")).toBeNull();
  expect([...host.querySelectorAll(".contents-link")].map((el) => el.textContent))
    .toEqual(["Working title", "First section"]);
  expect([...host.querySelectorAll(".contents-item")].map((el) => (el as HTMLElement).dataset["level"]))
    .toEqual(["1", "2"]);

  (host.querySelectorAll<HTMLAnchorElement>(".contents-link")[1]!).click();
  expect(onNavigate).toHaveBeenCalledWith(section);
});

test("an overflowing outline exposes paging controls instead of looking clipped", async () => {
  const editor = document.createElement("div");
  const host = document.createElement("nav");
  const frames: FrameRequestCallback[] = [];
  editor.append(...Array.from({ length: 12 }, (_, index) =>
    heading("h2", `writer:${index}`, `Section ${index + 1}`),
  ));
  document.body.append(host, editor);

  const contents = createTableOfContents({
    editorHost: editor,
    host,
    requestFrame: (callback) => frames.push(callback) - 1,
  });
  const list = host.querySelector<HTMLOListElement>(".contents-list")!;
  Object.defineProperties(list, {
    clientHeight: { configurable: true, value: 100 },
    scrollHeight: { configurable: true, value: 300 },
    scrollTop: { configurable: true, value: 0, writable: true },
  });
  Object.defineProperty(list, "scrollBy", {
    configurable: true,
    value: (options?: ScrollToOptions): void => {
      list.scrollTop = Math.min(200, Math.max(0, list.scrollTop + Number(options?.top ?? 0)));
      list.dispatchEvent(new Event("scroll"));
    },
  });

  contents.refresh();
  frames.shift()!(0);

  const earlier = host.querySelector<HTMLButtonElement>(".contents-scroll-cue-earlier")!;
  const later = host.querySelector<HTMLButtonElement>(".contents-scroll-cue-later")!;
  expect(earlier.hidden).toBe(true);
  await vi.waitFor(() => expect(later.hidden).toBe(false));

  later.click();
  await vi.waitFor(() => expect(earlier.hidden).toBe(false));
  later.click();
  later.click();
  await vi.waitFor(() => expect(later.hidden).toBe(true));
});

test("every entry carries one visible title for expanded and compact presentations", () => {
  const editor = document.createElement("div");
  const host = document.createElement("nav");
  const frames: FrameRequestCallback[] = [];
  const section = heading("h2", "writer:9", "First section");
  editor.append(section);
  document.body.append(host, editor);

  const onNavigate = vi.fn();
  const contents = createTableOfContents({
    editorHost: editor,
    host,
    requestFrame: (callback) => frames.push(callback) - 1,
    onNavigate,
  });
  contents.refresh();
  frames.shift()!(0);

  const link = host.querySelector<HTMLAnchorElement>(".contents-link")!;
  expect(link.querySelectorAll(".contents-link-label")).toHaveLength(1);
  expect(link.textContent).toBe("First section");
  link.click();
  expect(onNavigate).toHaveBeenCalledWith(section);
});

test("section navigation is a native hash link and still reports a deliberate arrival", () => {
  const editor = document.createElement("div");
  const host = document.createElement("nav");
  const frames: FrameRequestCallback[] = [];
  const section = heading("h2", "writer:9", "First section");
  section.id = "9.d3JpdGVy";
  editor.append(section);
  document.body.append(host, editor);

  const onNavigate = vi.fn();
  const contents = createTableOfContents({
    editorHost: editor,
    host,
    requestFrame: (callback) => frames.push(callback) - 1,
    onNavigate,
  });
  contents.refresh();
  frames.shift()!(0);

  const link = host.querySelector<HTMLAnchorElement>(".contents-link")!;
  expect(link.tagName).toBe("A");
  expect(link.getAttribute("href")).toBe("#9.d3JpdGVy");

  const click = new MouseEvent("click", { bubbles: true, cancelable: true });
  link.dispatchEvent(click);
  expect(click.defaultPrevented, "Newsprint owns the scroll; the anchor must not jump first").toBe(true);
  expect(onNavigate).toHaveBeenCalledWith(section);
});

test("a contents hash remains a native fallback when no navigation controller is mounted", () => {
  const editor = document.createElement("div");
  const host = document.createElement("nav");
  const frames: FrameRequestCallback[] = [];
  editor.append(heading("h2", "writer:9", "First section"));

  const contents = createTableOfContents({
    editorHost: editor,
    host,
    requestFrame: (callback) => frames.push(callback) - 1,
  });
  contents.refresh();
  frames.shift()!(0);

  const click = new MouseEvent("click", { bubbles: true, cancelable: true });
  host.querySelector<HTMLAnchorElement>(".contents-link")!.dispatchEvent(click);
  expect(click.defaultPrevented).toBe(false);
});

test("refresh coalesces a burst and preserves the list shell when a title changes", () => {
  const editor = document.createElement("div");
  const host = document.createElement("nav");
  const frames: FrameRequestCallback[] = [];
  const title = heading("h1", "a:1", "Before");
  editor.append(title);

  const contents = createTableOfContents({
    editorHost: editor,
    host,
    requestFrame: (callback) => frames.push(callback) - 1,
  });
  contents.refresh();
  contents.refresh();
  contents.refresh();
  expect(frames).toHaveLength(1);
  frames.shift()!(0);

  const list = host.querySelector(".contents-list");
  title.textContent = "After";
  contents.refresh();
  frames.shift()!(1);

  expect(host.querySelector(".contents-list")).toBe(list);
  expect(host.querySelector(".contents-link")?.textContent).toBe("After");
});
