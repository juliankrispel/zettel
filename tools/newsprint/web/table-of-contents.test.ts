// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { contentsEntries, createTableOfContents, sectionOf } from "./table-of-contents.ts";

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

  // `ordinal` numbers the TOP-LEVEL headings only -- a number that reset under every parent would
  // name two different places the same thing. `threads`/`waiting` are the outline's half of the
  // anchor's chip: no anchors in this fixture, so zero and false rather than absent.
  expect(contentsEntries(editor)).toEqual([
    { key: "a:1", level: 1, title: "A document", ordinal: 1, threads: 0, waiting: false },
    { key: "a:3", level: 3, title: "A detail with spacing", threads: 0, waiting: false },
    { key: "a:2", level: 2, title: "Untitled heading", threads: 0, waiting: false },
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
  // NAMED, NOT COUNTED. This read `children.length === 2` and `firstElementChild === "OL"`, which
  // is a shape rather than a claim: it said nothing about WHICH two, so the only thing it could
  // report about a third was that there was one. What it was protecting is that the outline is a
  // list and nothing else -- no second widget, no disclosure, no count-of-counts -- and that
  // survives below. The band is a label on the list, drawn only when the outline is unfolded; the
  // key is drawn only when there is a dot to explain, which is why it is absent here.
  expect([...host.children].map((el) => el.className || el.tagName))
    .toEqual(["contents-band", "contents-list", "contents-scroll-cues"]);
  expect(host.querySelector(".contents-heading")).toBeNull();
  expect(host.querySelector("summary, details, .contents-count")).toBeNull();
  expect(host.querySelector(".contents-key"), "no key without a dot to key").toBeNull();
  // Read the LABEL, not the link: the link now also carries an `aria-hidden` section numeral and
  // an activity lane, and asserting on the whole link's text would make every future lane a
  // failing test rather than a passing one.
  expect([...host.querySelectorAll(".contents-link-label")].map((el) => el.textContent))
    .toEqual(["Working title", "First section"]);
  expect([...host.querySelectorAll(".contents-item")].map((el) => (el as HTMLElement).dataset["level"]))
    .toEqual(["1", "2"]);

  (host.querySelectorAll<HTMLAnchorElement>(".contents-link")[1]!).click();
  expect(onNavigate).toHaveBeenCalledWith(section);
});

// ---- what the dots mean ------------------------------------------------------------------------
//
// Two hues answering "is this mine?" are unreadable until something says so once. The design
// carries a key under the outline and the app carried none, so the copper and the verdigris were
// decoration to anybody who had not been told.
test("the outline keys its own dots, and only when it has some", () => {
  const editor = document.createElement("div");
  const host = document.createElement("nav");
  const frames: FrameRequestCallback[] = [];
  const quiet = heading("h2", "writer:1", "Nothing here");
  editor.append(quiet);
  document.body.append(host, editor);

  const contents = createTableOfContents({
    editorHost: editor,
    host,
    requestFrame: (callback) => frames.push(callback) - 1,
  });
  contents.refresh();
  frames.shift()?.(0);
  expect(host.querySelector(".contents-key"), "a key to nothing is an explanation of nothing")
    .toBeNull();

  // Give the heading a thread, the way a real anchor does: the outline rolls chip counts up.
  // The HANDLE is what makes it an anchor to `contentsEntries` -- it dedupes by handle, because
  // one thread's decoration can emit several ranges across a block. A bare `.zthread` with a
  // count is skipped, which is exactly what the first draft of this fixture did.
  const anchored = document.createElement("span");
  anchored.className = "zthread zthread-1.anVsaWFu";
  anchored.dataset["threadCount"] = "2";
  anchored.dataset["threadTurn"] = "yours";
  editor.append(anchored);
  contents.refresh();
  frames.shift()?.(1);

  const key = host.querySelector(".contents-key");
  expect(key, "a dot in the outline needs saying once").not.toBeNull();
  expect(key!.textContent).toContain("waiting on you");
  expect(key!.textContent).toContain("open, not yours");
  // The key uses the SAME marks the rows use, so it cannot drift from the thing it explains.
  expect(key!.querySelectorAll(".contents-link-turn")).toHaveLength(2);
});

test("a heading too long for its lane keeps the whole of itself on the link", () => {
  // The lane clamps to two lines; measured on a real record, one heading ran to five and turned a
  // list you scan into a paragraph you read. Truncation is only honest if nothing is lost.
  const editor = document.createElement("div");
  const host = document.createElement("nav");
  const frames: FrameRequestCallback[] = [];
  const long = "Branches - threads within threads, and the address they create";
  editor.append(heading("h2", "writer:1", long));
  document.body.append(host, editor);

  createTableOfContents({
    editorHost: editor,
    host,
    requestFrame: (callback) => frames.push(callback) - 1,
  }).refresh();
  frames.shift()?.(0);

  expect(host.querySelector<HTMLElement>(".contents-link")!.title).toBe(long);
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
  expect(host.querySelector(".contents-link-label")?.textContent).toBe("After");
});

// ---- the outline says where the WORK is -------------------------------------------------------
//
// It used to be structure alone: on a record with four open conversations it told you where the
// sections were and nothing about which of them was waiting on you. Anchors carry their own
// summary in the same DOM (thread-class.ts writes it), so one walk over headings and anchors
// together attributes each conversation to the heading above it -- no offsets, no measuring, and
// no second source of truth about where a thread sits.
const anchored = (handle: string, over: { turn?: string; count?: string } = {}) => {
  const el = document.createElement("span");
  el.className = `zthread zthread-${handle}`;
  el.dataset["threadCount"] = over.count ?? "2";
  el.dataset["threadTurn"] = over.turn ?? "theirs";
  return el;
};

test("a section counts the conversations anchored inside it", () => {
  const editor = document.createElement("div");
  editor.append(
    heading("h1", "s1", "Situation"),
    anchored("1.anVsaWFu"),
    anchored("2.anVsaWFu"),
    heading("h1", "s2", "Approach"),
  );

  const [first, second] = contentsEntries(editor);
  expect(first).toMatchObject({ title: "Situation", ordinal: 1, threads: 2 });
  expect(second).toMatchObject({ title: "Approach", ordinal: 2, threads: 0 });
});

test("a parent counts its children's conversations, so scanning top-level rows cannot miss work", () => {
  const editor = document.createElement("div");
  editor.append(
    heading("h1", "s1", "Approach"),
    anchored("1.anVsaWFu"),
    heading("h2", "s1a", "The first two weeks"),
    anchored("2.anVsaWFu"),
    anchored("3.anVsaWFu"),
    heading("h1", "s2", "Scope"),
    anchored("4.anVsaWFu"),
  );

  const entries = contentsEntries(editor);
  expect(entries[0]).toMatchObject({ title: "Approach", threads: 3 }); // its own, plus the child's
  expect(entries[1]).toMatchObject({ title: "The first two weeks", threads: 2 });
  expect(entries[2]).toMatchObject({ title: "Scope", threads: 1 });
});

test("one thread painted as several spans is one conversation, not several", () => {
  // `decorationsFor` emits one range per block for a thread that straddles a block boundary, so
  // the same handle can appear as more than one element. Counting elements would report a thread
  // that crosses a paragraph twice.
  const editor = document.createElement("div");
  editor.append(heading("h1", "s1", "Situation"), anchored("1.anVsaWFu"), anchored("1.anVsaWFu"));

  expect(contentsEntries(editor)[0]).toMatchObject({ threads: 1 });
});

test("a section waits on you if any conversation in it does, including in a sub-section", () => {
  const editor = document.createElement("div");
  editor.append(
    heading("h1", "s1", "Approach"),
    anchored("1.anVsaWFu", { turn: "theirs" }),
    heading("h2", "s1a", "The first two weeks"),
    anchored("2.anVsaWFu", { turn: "yours" }),
    heading("h1", "s2", "Scope"),
    anchored("3.anVsaWFu", { turn: "theirs" }),
  );

  const entries = contentsEntries(editor);
  expect(entries[0]).toMatchObject({ waiting: true });  // rolled up from its child
  expect(entries[1]).toMatchObject({ waiting: true });
  expect(entries[2]).toMatchObject({ waiting: false });
});

test("an anchor above the first heading belongs to no section rather than to the wrong one", () => {
  const editor = document.createElement("div");
  editor.append(anchored("1.anVsaWFu"), heading("h1", "s1", "Situation"));

  expect(contentsEntries(editor)[0]).toMatchObject({ title: "Situation", threads: 0 });
});

test("sectionOf places a thread in the section its anchor falls inside", () => {
  const editor = document.createElement("div");
  editor.append(
    heading("h1", "s1", "Situation"),
    anchored("1.anVsaWFu"),
    heading("h1", "s2", "Approach"),
    heading("h2", "s2a", "The first two weeks"),
    anchored("2.anVsaWFu"),
  );

  expect(sectionOf(editor, "1.anVsaWFu")).toEqual({ ordinal: 1, title: "Situation" });
  // The NEAREST heading wins, and a sub-heading carries no numeral of its own.
  expect(sectionOf(editor, "2.anVsaWFu")).toEqual({ title: "The first two weeks" });
});

test("sectionOf says nothing rather than guessing when there is nothing to say", () => {
  const editor = document.createElement("div");
  editor.append(anchored("1.anVsaWFu"), heading("h1", "s1", "Situation"));

  // Above the first heading, and in a record with no headings at all -- which is most short
  // records. `null` is the honest answer; "Untitled" would be a worse one.
  expect(sectionOf(editor, "1.anVsaWFu")).toBeNull();

  const bare = document.createElement("div");
  bare.append(anchored("9.anVsaWFu"));
  expect(sectionOf(bare, "9.anVsaWFu")).toBeNull();

  // A handle this record does not hold is also null, not the last section it happened to walk.
  expect(sectionOf(editor, "404.anVsaWFu")).toBeNull();
});
