// @vitest-environment jsdom
import { afterEach, expect, test } from "vitest";
import { Client } from "@zettel/collaboration";
import { registerCommentIsland } from "@zettel/island-comment";
import { doc, marker, pid, serialize, text } from "@zettel/model";
import { mountPassageHeader, type PassageHeader } from "../passage-header.ts";
import { mountConversationPage, type ConversationPage } from "./mount.ts";

// WITHOUT THIS EVERY ASSERTION BELOW PASSES WHILE MEASURING NOTHING. `readThreads` decodes
// comment-thread islands through a registry that is empty until this runs, and an unregistered
// read does not throw -- every thread comes back with `replies: []`.
registerCommentIsland();

const PROSE = "Insulin is a peptide hormone produced by the beta cells of the pancreas.";
const T0 = 1_785_000_000_000;

// THE PASSAGE IS NO LONGER IN `opts.host` (passage-door design §4). It is painted into a permanent
// sibling this page is merely handed, so every head assertion below reads `headerHost`, not
// `host` -- and that separation is the whole point of the move: `renderConversation` replaces
// `host`'s children on every commit and would take a pinned header with it.
const headers: PassageHeader[] = [];
const mountHeader = () => {
  const headerHost = document.body.appendChild(document.createElement("div"));
  const header = mountPassageHeader(headerHost);
  headers.push(header);
  return { headerHost, header };
};

/** A doc with two live comment threads, each with one reply of distinguishing text. */
const setup = () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const client = new Client("julian", base);
  const a = client.comment(1, 8, "julian", T0).handle;   // "Insulin"
  const b = client.comment(14, 21, "julian", T0 + 1).handle; // "peptide"
  client.replyMarkdown(a, "about the first thread", "julian", T0 + 2);
  client.replyMarkdown(b, "about the second thread", "julian", T0 + 3);
  const host = document.createElement("div");
  const { headerHost, header } = mountHeader();
  const page = mountConversationPage({
    host,
    header,
    doc: () => client.doc,
    files: () => client.files(),
    self: "julian",
  });
  return { client, page, host, headerHost, a, b };
};

const pages: ConversationPage[] = [];
afterEach(() => {
  pages.splice(0).forEach((p) => p.destroy());
  headers.splice(0).forEach((h) => h.destroy());
  document.body.replaceChildren();
});

test("show(handle) renders that thread's turns, not another's", () => {
  const { page, host, a, b } = setup();
  pages.push(page);
  page.show(a);
  expect(host.textContent).toContain("about the first thread");
  expect(host.textContent).not.toContain("about the second thread");

  // The important half: `b` is NOT `readThreads(doc)[0]` (that's `a`), so this is the assertion
  // that actually distinguishes "renders the named thread" from "renders the first thread".
  page.show(b);
  expect(host.textContent).toContain("about the second thread");
  expect(host.textContent).not.toContain("about the first thread");
});

test("an unknown handle renders a plain line instead of throwing", () => {
  const { page, host } = setup();
  pages.push(page);
  expect(() => page.show("nik.999")).not.toThrow();
  expect(host.textContent).toMatch(/this conversation is gone/i);
});

test("a retracted thread's handle renders the same gone line", () => {
  const { client, page, host, a } = setup();
  pages.push(page);
  client.retractThread(a, "julian", T0 + 4);
  page.show(a);
  expect(host.textContent).toMatch(/this conversation is gone/i);
});

test("refresh() picks up a reply added after mount", () => {
  const { client, page, host, a } = setup();
  pages.push(page);
  page.show(a);
  expect(host.textContent).not.toContain("added later");
  client.replyMarkdown(a, "added later", "julian", T0 + 5);
  page.refresh();
  expect(host.textContent).toContain("added later");
});

// FIX 1 (2026-09-08 owner findings): the head must show the sentence AROUND the passage, dimmed
// -- not the bare fragment `context: { before: "", passage: thread.anchorText, after: "" }` this
// used to pass. `sentenceAround` itself is unit-tested in context.test.ts; this proves it is
// actually WIRED, against a real materialized doc and a real resolved anchor, not just callable.
test("the head shows the passage's own sentence around it, materialized from the live doc", () => {
  const { page, headerHost, a } = setup();
  pages.push(page);
  page.show(a);
  const head = headerHost.querySelector(".zoom-convo-head")!;
  expect(head.querySelector(".zoom-convo-passage")!.textContent).toBe("Insulin");
  // "Insulin" opens the doc's one sentence -- nothing precedes it but the block marker's own
  // placeholder character in `materialize(doc)`'s output.
  expect(head.textContent).toContain("is a peptide hormone produced by the beta cells of the pancreas.");
});

// FIX 4b's crumb segment reads this -- proving it here, alongside the context wiring it shares a
// root cause with, rather than only in topbar.test.ts's mock.
test("label() names the open conversation's passage, and is null when none is open", () => {
  const { page, a } = setup();
  pages.push(page);
  expect(page.label()).toBeNull();
  page.show(a);
  expect(page.label()).toBe("Insulin");
  page.hide();
  expect(page.label()).toBeNull();
});

// FIX 2 (2026-09-08 owner findings): a thread anchored to a WHOLE BLOCK -- what
// `zettel comment <block-handle>` produces, and so what most CLI-written threads carry -- makes
// `sentenceAround`'s passage the entire paragraph. Measured live at 253 characters in a crumb's
// textContent. `label()` must hand the crumb a capped name while the HEAD still shows the full
// passage -- `crumbLabelOf` itself is unit-tested in context.test.ts; this proves it is wired.
test("label() caps a whole-paragraph passage for the crumb, while the head keeps the full text", () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const client = new Client("julian", base);
  const whole = client.comment(1, 1 + PROSE.length, "julian", T0).handle;
  client.replyMarkdown(whole, "a whole-block comment", "julian", T0 + 1);
  const host = document.createElement("div");
  const { headerHost, header } = mountHeader();
  const page = mountConversationPage({
    host, header, doc: () => client.doc, files: () => client.files(), self: "julian",
  });
  pages.push(page);
  page.show(whole);
  expect(headerHost.querySelector(".zoom-convo-passage")!.textContent).toBe(PROSE);
  expect(PROSE.length).toBeGreaterThan(60);
  expect(page.label()!.length).toBeLessThanOrEqual(61);
  expect(PROSE.startsWith(page.label()!.replace(/…$/, ""))).toBe(true);
});

test("a record-scoped thread (no anchor) falls back to the bare passage, not a crash", () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const client = new Client("julian", base);
  const record = client.recordThread("julian", T0);
  client.replyMarkdown(record.handle, "about the record itself", "julian", T0 + 1);
  const host = document.createElement("div");
  const { headerHost, header } = mountHeader();
  const page = mountConversationPage({
    host, header, doc: () => client.doc, files: () => client.files(), self: "julian",
  });
  pages.push(page);
  expect(() => page.show(record.handle)).not.toThrow();
  expect(headerHost.querySelector(".zoom-convo-passage")!.textContent).toBe("");
  expect(host.textContent).toContain("about the record itself");
});

test("destroy() empties the host", () => {
  const { page, host, a } = setup();
  page.show(a);
  expect(host.children.length).toBeGreaterThan(0);
  page.destroy();
  expect(host.children.length).toBe(0);
});

// C1 (final review of cc/zoom-conversation): `hide()` used to set only `opts.host.hidden`, never
// clearing the page's internal `handle` -- so `paint()`'s `if (handle === null) return` guard
// stayed false forever after the first `show()`, and every later `refresh()` (wired to every
// editor commit for the life of the page, per main.ts's `onCommit`) re-read the doc AND re-walked
// the txn files into a hidden host. Counting stubs, not rendered output: asserting on `host`
// would pass for the wrong reason, since the host is hidden either way regardless of whether
// `refresh()` did any work.
// THE POINT OF THIS TEST (times.ts's own trap, restated end-to-end). `setup()`'s replies carry
// REAL handles (`counter.base64(agent)`, from `readThreads` reading a real Client doc through
// `mount.ts`) -- unlike view.test.ts's `turn()` fixture, which fabricates a handle and hands the
// time straight to `Turn` without ever calling `times.of`. That means view.test.ts's suite would
// stay green even if the idKey bridge (times.ts: `idKey(parsePositionId(handle))`) were deleted
// and every lookup returned `undefined` -- this test is the one that would actually fail, because
// it runs a real reply's handle through the real attribution index this page wires together.
test("a turn's time actually resolves through the real handle, not just a fixture that assumes it", () => {
  const { page, host, a } = setup();
  pages.push(page);
  page.show(a);
  const time = host.querySelector(".zoom-turn-time")!;
  expect(time.textContent).not.toBe("");
  expect(time.textContent).not.toMatch(/time unclaimed/i);
});

test("hide() then refresh() does no work: doc() and files() are not called", () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const client = new Client("julian", base);
  const a = client.comment(1, 8, "julian", T0).handle;
  client.replyMarkdown(a, "about the first thread", "julian", T0 + 1);

  let docCalls = 0;
  let filesCalls = 0;
  const host = document.createElement("div");
  const { header } = mountHeader();
  const page = mountConversationPage({
    host,
    header,
    doc: () => { docCalls++; return client.doc; },
    files: () => { filesCalls++; return client.files(); },
    self: "julian",
  });
  pages.push(page);

  page.show(a);
  expect(docCalls).toBeGreaterThan(0);
  expect(filesCalls).toBeGreaterThan(0);

  page.hide();
  docCalls = 0;
  filesCalls = 0;
  page.refresh();
  expect(docCalls).toBe(0);
  expect(filesCalls).toBe(0);
});

// TASK 3 (composer plan). `scrollToLast()` exists because a reply the reader just sent lands
// below the fold in a conversation long enough to scroll, and nothing else on the page scrolls
// for it -- `renderConversation`'s repaint only replaces children.
//
// jsdom's `scrollIntoView` (present or absent depending on the version) is replaced wholesale so
// the assertion can be about WHICH node was scrolled, not merely that something was. A
// call-count-only assertion would stay green against a `turns[0]` regression, which is the exact
// defect this method could plausibly ship with.
const stubScrollIntoView = () => {
  const targets: Element[] = [];
  const original = Object.getOwnPropertyDescriptor(Element.prototype, "scrollIntoView");
  Object.defineProperty(Element.prototype, "scrollIntoView", {
    configurable: true,
    writable: true,
    value: function (this: Element): void { targets.push(this); },
  });
  return {
    targets,
    restore: (): void => {
      if (original === undefined) Reflect.deleteProperty(Element.prototype, "scrollIntoView");
      else Object.defineProperty(Element.prototype, "scrollIntoView", original);
    },
  };
};

test("scrollToLast() scrolls the NEWEST turn into view, not the first one rendered", () => {
  const { client, page, host, a } = setup();
  pages.push(page);
  client.replyMarkdown(a, "the newest thing said", "julian", T0 + 9);
  page.show(a);
  const turns = [...host.querySelectorAll<HTMLElement>(".zoom-turn")];
  expect(turns, "two turns, so first and last are distinguishable").toHaveLength(2);

  const scroll = stubScrollIntoView();
  try {
    page.scrollToLast();
    expect(scroll.targets).toEqual([turns[1]]);
    expect(scroll.targets[0]!.textContent).toContain("the newest thing said");
  } finally {
    scroll.restore();
  }
});

test("scrollToLast() with nothing rendered is a no-op, not a throw", () => {
  const { page } = setup();
  pages.push(page);
  const scroll = stubScrollIntoView();
  try {
    expect(() => page.scrollToLast()).not.toThrow();
    expect(scroll.targets).toEqual([]);
  } finally {
    scroll.restore();
  }
});
