// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { Client } from "@zettel/collaboration";
import { readThreads } from "@zettel/marginalia";
import { registerCommentIsland } from "@zettel/island-comment";
import { doc, marker, pid, serialize, text } from "@zettel/model";
import { mountPassageHeader, type PassageHeader } from "../passage-header.ts";
import { mountConversationPage, type ConversationPage, type ConversationPageOptions } from "./mount.ts";
import { mountShelfIndex } from "../shelf-index.ts";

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
const setup = (over: Partial<ConversationPageOptions> = {}) => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const client = new Client("julian", base);
  const a = client.comment(1, 8, "julian", T0).handle;   // "Insulin"
  const b = client.comment(14, 21, "julian", T0 + 1).handle; // "peptide"
  client.replyMarkdown(a, "about the first thread", "julian", T0 + 2);
  client.replyMarkdown(b, "about the second thread", "julian", T0 + 3);
  const host = document.createElement("div");
  const { headerHost, header } = mountHeader();
  const opened: string[] = [];
  // WHAT THE PAGE SAID WHEN IT ANNOUNCED THE CHANGE, not merely that it announced one: `answered`
  // is a notification and the target is read back through `composerTarget()`, so a page that fired
  // the callback before repainting would hand `../main.ts` the target it was about to replace.
  const answers: (ReturnType<ConversationPage["composerTarget"]>)[] = [];
  const page: ConversationPage = mountConversationPage({
    host,
    header,
    doc: () => client.doc,
    files: () => client.files(),
    self: "julian",
    open: (turn) => opened.push(turn),
    answered: () => answers.push(page.composerTarget()),
    ...over,
  });
  return { base, client, page, host, headerHost, a, b, opened, answers };
};

const pages: ConversationPage[] = [];
afterEach(() => {
  pages.splice(0).forEach((p) => p.destroy());
  headers.splice(0).forEach((h) => h.destroy());
  document.body.replaceChildren();
});

test("the served shelf updates reply mentions in the thread and branch without writing", async () => {
  let paths = ["/a/other.zettel"];
  const index = mountShelfIndex({ origin: "http://localhost", fetch: vi.fn(async () =>
    new Response(JSON.stringify(paths.map(path => ({ name: path.slice(3, -7), path, root: "/", seat: null, active: null })))),
  ) });
  const openRecord = vi.fn();
  const { page, host, client, a } = setup({ records: index, openRecord, deepThreads: true });
  pages.push(page);
  client.replyMarkdown(a, "See [[other]].", "julian", T0 + 4);
  const root = readThreads(client.doc).find(thread => thread.handle === a)!.replies.at(-1)!.handle;
  client.replyMarkdown(a, "And [[other]].", "julian", T0 + 5, [], root);
  const files = client.files();
  page.show(a);
  expect(host.textContent).toContain("[[other]]");
  expect(host.querySelector(".record-link-dangling")).toBeNull();
  await index.refresh();
  expect(host.querySelector(".record-link")?.textContent).toBe("other");
  page.showTurn(root);
  expect(host.querySelectorAll(".record-link")).toHaveLength(2);
  host.querySelector<HTMLButtonElement>("[data-head] .record-link")!.click();
  expect(openRecord).toHaveBeenCalledExactlyOnceWith("other");
  paths = ["/a/other.zettel", "/b/other.zettel"];
  await index.refresh();
  expect(host.querySelectorAll(".record-link")).toHaveLength(0);
  expect(host.querySelectorAll(".record-link-ambiguous")).toHaveLength(2);
  expect(client.files()).toEqual(files);
  page.destroy();
  paths = ["/a/other.zettel"];
  await index.refresh();
  expect(host.childNodes).toHaveLength(0);
  index.destroy();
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

// The frame exposes the passage to assistive technology; its visible text stays in the editor.
test("the head names the live passage without rendering a second sentence", () => {
  const { page, headerHost, a } = setup();
  pages.push(page);
  page.show(a);
  const head = headerHost.querySelector(".zoom-convo-head")!;
  expect(headerHost.getAttribute("aria-label")).toBe("Insulin");
  expect(head.textContent).toBe("");
});

// FIX 4b's crumb segment reads this -- proving it here, alongside the context wiring it shares a
// root cause with, rather than only in topbar.test.ts's mock.
// `label()` BECAME `trail()` with Level 3: the crumb carries one segment per level, so the page
// hands back a list. Level 2 is one deep, so the list is one long -- and that is exactly what makes
// Level 3's two-segment trail a visible difference rather than a longer string.
test("trail() names the open conversation's passage, and is empty when none is open", () => {
  const { page, a } = setup();
  pages.push(page);
  expect(page.trail()).toEqual([]);
  page.show(a);
  expect(page.trail()).toEqual(["Insulin"]);
  page.hide();
  expect(page.trail()).toEqual([]);
});

// FIX 2 (2026-09-08 owner findings): a thread anchored to a WHOLE BLOCK -- what
// `zettel comment <block-handle>` produces, and so what most CLI-written threads carry -- makes
// `sentenceAround`'s passage the entire paragraph. Measured live at 253 characters in a crumb's
// textContent. `trail()` must hand the crumb a capped name while the HEAD still shows the full
// passage -- `crumbLabelOf` itself is unit-tested in context.test.ts; this proves it is wired.
test("trail() caps a whole-paragraph passage for the crumb, while the head keeps the full text", () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const client = new Client("julian", base);
  const whole = client.comment(1, 1 + PROSE.length, "julian", T0).handle;
  client.replyMarkdown(whole, "a whole-block comment", "julian", T0 + 1);
  const host = document.createElement("div");
  const { headerHost, header } = mountHeader();
  const page = mountConversationPage({
    host, header, doc: () => client.doc, files: () => client.files(), self: "julian", open: () => {}, answered: () => {},
  });
  pages.push(page);
  page.show(whole);
  expect(headerHost.getAttribute("aria-label")).toBe(PROSE);
  expect(PROSE.length).toBeGreaterThan(60);
  expect(page.trail()[0]!.length).toBeLessThanOrEqual(61);
  expect(PROSE.startsWith(page.trail()[0]!.replace(/…$/, ""))).toBe(true);
});

test("a record-scoped thread (no anchor) falls back to the bare passage, not a crash", () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const client = new Client("julian", base);
  const record = client.recordThread("julian", T0);
  client.replyMarkdown(record.handle, "about the record itself", "julian", T0 + 1);
  const host = document.createElement("div");
  const { headerHost, header } = mountHeader();
  const page = mountConversationPage({
    host, header, doc: () => client.doc, files: () => client.files(), self: "julian", open: () => {}, answered: () => {},
  });
  pages.push(page);
  expect(() => page.show(record.handle)).not.toThrow();
  expect(headerHost.getAttribute("aria-label")).toBe("");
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
    open: () => {},
    answered: () => {},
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

// ---- Level 3: the same page, rendered at a turn (board 22W-0) ----

/**
 * A thread whose replies really BRANCH. Asserted before anything is asserted about it: a fixture
 * where every reply is top-level makes each Level 3 assertion below vacuously true -- the branch
 * would be empty, the head would have no children, and a page that ignored `showTurn` entirely
 * would still pass the "Level 2 hides the members" half.
 */
const branchedSetup = (deepThreads = true) => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const client = new Client("julian", base);
  const thread = client.comment(1, 8, "julian", T0).handle;
  client.replyMarkdown(thread, "the opening question", "julian", T0 + 1);
  const read = () => readThreads(client.doc).find((t) => t.handle === thread)!;
  const root = read().replies.find((r) => r.text.includes("the opening question"))!.handle;
  client.replyMarkdown(thread, "the branch answer", "julian", T0 + 2, [], root);
  client.replyMarkdown(thread, "another top-level point", "julian", T0 + 3);
  expect(
    read().replies.filter((r) => r.inReplyTo !== undefined),
    "the fixture must really carry a reply answering a named turn",
  ).toHaveLength(1);

  const host = document.createElement("div");
  const { headerHost, header } = mountHeader();
  const opened: string[] = [];
  const page = mountConversationPage({
    host, header, doc: () => client.doc, files: () => client.files(), self: "julian",
    open: (turn) => opened.push(turn),
    answered: () => {},
    // THE SECOND LEVEL, ASKED FOR EXPLICITLY. `DEEP_THREADS` is off (2026-09-24), so these tests
    // opt in -- they are what keeps Level 3 a specified feature rather than a remembered one.
    deepThreads,
  });
  pages.push(page);
  return { base, client, page, host, headerHost, thread, root, opened };
};

test("Level 2 renders one turn per branch root, and a member moves one level down", () => {
  const { page, host, thread, root } = branchedSetup();
  page.show(thread);
  expect(host.textContent).toContain("the opening question");
  expect(host.textContent).toContain("another top-level point");
  expect(host.textContent, "a branch member belongs to Level 3, not here")
    .not.toContain("the branch answer");
  // Two turns, and the door under the answered one names it.
  expect(host.querySelectorAll(".zoom-turn")).toHaveLength(2);
  const door = host.querySelector<HTMLElement>(".zoom-turn-replies")!;
  expect(door.dataset["turn"]).toBe(root);
  expect(door.textContent).toBe("1 reply ›");
});

test("showTurn(handle) makes that turn the head and renders the turns answering it", () => {
  const { page, host, headerHost, root } = branchedSetup();
  page.showTurn(root);
  const head = host.querySelector<HTMLElement>(".zoom-turn[data-head]")!;
  expect(head, "the turn being answered is the head").not.toBeNull();
  expect(head.textContent).toContain("the opening question");
  expect(host.textContent).toContain("the branch answer");
  // NOTHING ABOVE IT BUT THE CRUMB: the passage header is Level 2's head and stands down here.
  expect(headerHost.hidden).toBe(true);
  // And the branch's own rule, carrying the count.
  expect(host.querySelector(".zoom-branch-rule")!.textContent).toContain("1 reply");
});

test("the crumb grows by one segment at Level 3, and shrinks again on the way back", () => {
  const { page, thread, root } = branchedSetup();
  page.show(thread);
  expect(page.trail()).toEqual(["Insulin"]);
  page.showTurn(root);
  const trail = page.trail();
  expect(trail).toHaveLength(2);
  expect(trail[0], "the passage stays, one segment out").toBe("Insulin");
  expect(trail[1], "and the branch's head names its author").toMatch(/^julian(,|$)/);
  page.show(thread);
  expect(page.trail()).toEqual(["Insulin"]);
});

// THE WHOLE WRITE OF LEVEL 3. A composer that kept answering the thread would put every branch
// reply back at the top level -- indistinguishable on screen from a correct one until you left the
// page and came back.
test("the composer target at Level 3 answers the head turn, and at Level 2 answers the thread", () => {
  const { page, thread, root } = branchedSetup();
  page.show(thread);
  expect(page.composerTarget()).toEqual({ thread, replyTo: null, answering: null });
  page.showTurn(root);
  expect(page.composerTarget()).toEqual({ thread, replyTo: root, answering: "julian" });
  page.hide();
  expect(page.composerTarget()).toBeNull();
});

test("a turn handle nobody recognises renders a line of its own, not the conversation's", () => {
  const { page, host, headerHost } = branchedSetup();
  expect(() => page.showTurn("999.bm9ib2R5")).not.toThrow();
  expect(host.textContent).toMatch(/this turn is gone/i);
  expect(host.textContent).not.toMatch(/this conversation is gone/i);
  expect(headerHost.hidden).toBe(true);
  expect(page.trail()).toEqual([]);
  expect(page.composerTarget()).toBeNull();
});

test("refresh() at Level 3 picks up a reply added to the branch after it opened", () => {
  const { client, page, host, thread, root } = branchedSetup();
  page.showTurn(root);
  expect(host.textContent).not.toContain("a later branch answer");
  client.replyMarkdown(thread, "a later branch answer", "julian", T0 + 6, [], root);
  page.refresh();
  expect(host.textContent).toContain("a later branch answer");
  expect(host.querySelector(".zoom-branch-rule")!.textContent).toContain("2 replies");
});

// ---- `Reply` on a turn: the gesture that makes a branch (board 2B8-0) ----

/** The Nth Reply control on screen, reached the way a click reaches it. */
const replyButton = (host: HTMLElement, index = 0): HTMLButtonElement =>
  [...host.querySelectorAll<HTMLButtonElement>(".zoom-turn-reply")][index]!;

/*
 * THE SURVIVAL CLAUSE IS THE WHOLE GATE.
 *
 * `paint()` recomputes `currentTarget` from the record on EVERY commit, and a peer's reply is a
 * commit. A target written once by the click would therefore be correct until the next thing
 * anybody wrote and then silently revert to the thread -- the reader's next message going
 * top-level with nothing on screen having changed. So the CHOICE is remembered and re-applied,
 * and this asserts the target across a `refresh()`.
 *
 * A WEAKER VERSION WOULD NOT CATCH IT. Asserting the target immediately after the click passes
 * under a write-once implementation, which is exactly the defect; the refresh is what tells the
 * two apart.
 */
test("Reply points the composer at that turn, and a peer's commit does not take it back", () => {
  // Branches are a LEVEL here: DEEP_THREADS is off by default (2026-09-24), so this asks for it.
  const { page, host, a, client, answers } = setup({ deepThreads: true });
  pages.push(page);
  page.show(a);
  expect(page.composerTarget()).toEqual({ thread: a, replyTo: null, answering: null });

  const turn = readThreads(client.doc).find((t) => t.handle === a)!.replies[0]!;
  replyButton(host).click();
  expect(page.composerTarget()).toEqual({ thread: a, replyTo: turn.handle, answering: "julian" });
  // The announcement carried the repainted state, not the one it replaced.
  expect(answers).toEqual([{ thread: a, replyTo: turn.handle, answering: "julian" }]);

  // A peer writes. The page repaints from the record; the choice must survive it.
  client.replyMarkdown(a, "somebody else, mid-thought", "nik", T0 + 9);
  page.refresh();
  expect(page.composerTarget(), "a commit must not silently untarget the turn")
    .toEqual({ thread: a, replyTo: turn.handle, answering: "julian" });
});

// A SENT REPLY FINISHES THE ACT. `../main.ts` calls this from `onReplySent`; without it every later
// message would be filed into a branch the reader chose once.
test("clearAnswering puts the composer back on the level's own default", () => {
  // Branches are a LEVEL here: DEEP_THREADS is off by default (2026-09-24), so this asks for it.
  const { page, host, a } = setup({ deepThreads: true });
  pages.push(page);
  page.show(a);
  replyButton(host).click();
  expect(page.composerTarget()!.replyTo).not.toBeNull();

  page.clearAnswering();
  expect(page.composerTarget()).toEqual({ thread: a, replyTo: null, answering: null });
});

// ...AND SO DOES LEAVING. A choice carried across a zoom would point the composer at a turn that
// may not be on the page at all.
test("opening another conversation does not carry the answered turn with it", () => {
  // Branches are a LEVEL here: DEEP_THREADS is off by default (2026-09-24), so this asks for it.
  const { page, host, a, b } = setup({ deepThreads: true });
  pages.push(page);
  page.show(a);
  replyButton(host).click();
  page.show(b);
  expect(page.composerTarget()).toEqual({ thread: b, replyTo: null, answering: null });
});

/*
 * A TURN RETRACTED WHILE IT IS BEING ANSWERED.
 *
 * The composer would otherwise be left pointed at a tombstone -- and `buildReplyRich` ACCEPTS a
 * `replyTo` naming a retracted boundary (comments.ts's `isReplyBoundaryEver` counts dead markers
 * deliberately), so nothing downstream would refuse it. The reply would land, correctly, under a
 * turn nobody can read. Dropping back to the level's default is the honest answer, and it is taken
 * on the next paint rather than at retraction time, because a retraction is a peer's commit.
 */
test("a turn retracted underneath the reader drops the composer back to the thread", () => {
  // Branches are a LEVEL here: DEEP_THREADS is off by default (2026-09-24), so this asks for it.
  const { page, host, a, client } = setup({ deepThreads: true });
  pages.push(page);
  page.show(a);
  const turn = readThreads(client.doc).find((t) => t.handle === a)!.replies[0]!;
  replyButton(host).click();
  expect(page.composerTarget()!.replyTo).toBe(turn.handle);

  client.retractReply(a, turn.handle, "julian", T0 + 10);
  page.refresh();
  expect(page.composerTarget()).toEqual({ thread: a, replyTo: null, answering: null });
});

// Real record writes establish what actually leaves; jsdom only supplies controllable clocks.
test("live retraction holds the original ink until departure finishes, then paints the latest commit", async () => {
  const { client, page, host, a } = setup();
  pages.push(page);
  document.body.append(host);
  page.show(a);
  const original = host.querySelector<HTMLElement>(".zoom-turn")!;
  const body = original.querySelector(".zoom-turn-body")!;
  const ink = body.firstChild;
  let finish!: () => void;
  const animation = { finished: new Promise<void>((done) => { finish = done; }), cancel: () => {} };
  Object.defineProperty(original, "getAnimations", { value: () => [animation] });
  client.retractReply(a, original.dataset["handle"]!, "julian", T0 + 4);
  page.refresh();
  expect(host.querySelector(".zoom-turn"), "departure must keep the original article").toBe(original);
  expect(original.querySelector(".zoom-turn-body")).toBe(body);
  expect(body.firstChild).toBe(ink);
  expect(original.dataset["leaving"]).toBe("");
  client.replyMarkdown(a, "landed during departure", "julian", T0 + 5);
  page.refresh();
  expect(host.querySelector(".zoom-turn")).toBe(original);
  finish();
  await vi.waitFor(() => expect(original.isConnected).toBe(false));
  expect(host.textContent).toContain("landed during departure");
  expect(host.textContent).not.toContain("about the first thread");
});

test.each(["thread", "head", "child"])("retracting an open %s holds its original turns, but disables the stale composer target immediately", async (kind) => {
  const { client, page, host, a } = setup();
  pages.push(page);
  document.body.append(host);
  const root = readThreads(client.doc).find((t) => t.handle === a)!.replies[0]!.handle;
  client.replyMarkdown(a, "branch child", "julian", T0 + 4, [], root);
  const child = readThreads(client.doc).find((t) => t.handle === a)!.replies[1]!.handle;
  if (kind === "thread") page.show(a); else page.showTurn(root);
  const original = host.querySelector<HTMLElement>(`[data-handle="${kind === "child" ? child : root}"]`)!;
  let finish!: () => void;
  Object.defineProperty(original, "getAnimations", { value: () => [{
    finished: new Promise<void>((done) => { finish = done; }), cancel: () => {},
  }] });
  if (kind === "thread") client.retractThread(a, "julian", T0 + 5);
  else client.retractReply(a, kind === "child" ? child : root, "julian", T0 + 5);
  page.refresh();
  expect(original.isConnected).toBe(true);
  expect(original.dataset["leaving"]).toBe("");
  if (kind !== "child") expect(page.composerTarget()).toBeNull();
  finish();
  await vi.waitFor(() => expect(original.isConnected).toBe(false));
  if (kind === "child") expect(host.textContent).toContain("about the first thread");
  else expect(host.textContent).toContain(kind === "thread" ? "This conversation is gone." : "This turn is gone.");
});

test("restoring a retracted parent moves its surfaced child back behind the door, keeping the original for departure", async () => {
  // Branches are a LEVEL here: DEEP_THREADS is off by default (2026-09-24), so this asks for it.
  const { client, page, host, a } = setup({ deepThreads: true });
  pages.push(page);
  document.body.append(host);
  const root = readThreads(client.doc).find((t) => t.handle === a)!.replies[0]!.handle;
  client.replyMarkdown(a, "surfaced child", "julian", T0 + 4, [], root);
  client.retractReply(a, root, "julian", T0 + 5);
  page.show(a);
  expect(host.textContent).toContain("surfaced child");
  expect(host.textContent).not.toContain("about the first thread");
  const original = host.querySelector<HTMLElement>(".zoom-turn")!;
  let finish!: () => void;
  Object.defineProperty(original, "getAnimations", { value: () => [{
    finished: new Promise<void>((done) => { finish = done; }), cancel: () => {},
  }] });
  client.undo("julian", T0 + 6);
  page.refresh();
  expect(original.isConnected).toBe(true);
  expect(original.dataset["leaving"]).toBe("");
  finish();
  await vi.waitFor(() => expect(original.isConnected).toBe(false));
  expect(host.textContent).not.toContain("surfaced child");
  expect(host.querySelector(".zoom-turn-replies")!.textContent).toBe("1 reply ›");
});

// The live refresh path, with a file from another seat's replica, at both depths.
test.each(["thread", "open branch", "closed branch"])("a peer reply preserves connected turns in %s", (where) => {
  const { base, client, page, host, thread, root } = branchedSetup();
  document.body.append(host);
  if (where === "open branch") page.showTurn(root);
  else page.show(thread);
  const turns = [...host.querySelectorAll(".zoom-turn")];
  const ink = turns.map((turn) => turn.querySelector(".zoom-turn-body")!.firstChild!.firstChild!);
  const selection = window.getSelection()!;
  selection.setBaseAndExtent(ink[0]!, 0, ink[0]!, 3);
  const observer = new MutationObserver(() => {});
  observer.observe(host, { subtree: true, childList: true });
  const peer = new Client("nik", base, client.files());
  const written = peer.replyMarkdown(thread, "a peer's new reply", "nik", T0 + 10, [], where === "thread" ? undefined : root);
  client.integrate([written]);
  page.refresh();
  const removals = observer.takeRecords().flatMap((record) => [...record.removedNodes]);
  observer.disconnect();
  expect(turns.every((turn, i) => turn.isConnected && turn.querySelector(".zoom-turn-body")!.firstChild!.firstChild === ink[i])).toBe(true);
  expect(removals.some((removed) => turns.includes(removed as Element) || ink.some((text) => removed.contains(text)))).toBe(false);
  expect(selection.toString()).toBe("the");
  if (where === "closed branch") {
    expect(host.querySelector(".zoom-turn-replies")!.textContent).toBe("2 replies ›");
    expect(host.textContent).not.toContain("a peer's new reply");
    expect(host.querySelectorAll("[data-arrived]")).toHaveLength(0);
  } else {
    expect(host.querySelectorAll("[data-arrived]")).toHaveLength(1);
    expect(host.querySelector("[data-arrived]")!.textContent).toContain("a peer's new reply");
  }
  if (where === "open branch") {
    expect(page.composerTarget()!.replyTo).toBe(root);
    expect(host.querySelector(".zoom-branch-rule")!.textContent).toContain("2 replies");
  }
});

test("working claims land at the main-list or branch end, name the closed branch, and clear", () => {
  const { client, a, b } = setup();
  const root = readThreads(client.doc).find((t) => t.handle === a)!.replies[0]!.handle;
  client.replyMarkdown(a, "Ask in this branch", "test", T0 + 4, [], root);
  const ask = readThreads(client.doc).find((t) => t.handle === a)!.replies[1]!.handle;
  let claims = [
    { seat: "archivist/claude", thread: a, file: "one.json", since: 1, reply: root, branch: root },
    { seat: "advisor/claude", thread: a, file: "two.json", since: 2, reply: root, branch: root },
    { seat: "reviewer/claude", thread: a, file: "three.json", since: 3, reply: ask, branch: root },
    { seat: "elsewhere/claude", thread: b, file: "four.json", since: 4, reply: root, branch: root },
  ];
  const host = document.body.appendChild(document.createElement("div"));
  const { header } = mountHeader();
  const page = mountConversationPage({ host, header, doc: () => client.doc, files: () => client.files(),
    self: "julian", open: () => {}, answered: () => {}, working: () => claims, deepThreads: true });
  pages.push(page);
  page.show(a);
  const original = host.querySelector(".zoom-turn");
  expect([...host.querySelectorAll(".zoom-working")].map((row) => row.textContent)).toEqual([
    "Aarchivist/claude is working on a reply…", "Aadvisor/claude is working on a reply…",
  ]);
  expect(host.lastElementChild?.className).toBe("zoom-working");
  expect(host.querySelector('.zoom-working .zoom-disc')?.getAttribute("aria-label")).toBe("archivist/claude");
  const door = host.querySelector<HTMLButtonElement>(".zoom-turn-replies")!;
  expect(door.textContent).toBe("1 reply · reviewer/claude is working on a reply… ›");
  page.refresh();
  expect(host.querySelector(".zoom-turn")).toBe(original);
  expect(host.querySelector(".zoom-turn-replies")).toBe(door);
  page.showTurn(root);
  expect(host.querySelectorAll(".zoom-working")).toHaveLength(1);
  expect(host.lastElementChild?.textContent).toBe("Rreviewer/claude is working on a reply…");
  expect(host.querySelector('[data-head] .zoom-turn-replies')).toBeNull();
  claims = [];
  page.refresh();
  expect(host.querySelector(".zoom-working")).toBeNull();
  page.show(a);
  expect(host.querySelector(".zoom-turn-replies")?.textContent).toBe("1 reply ›");
});

for (const branch of [false, true]) test(`walk 6: mounted level ${branch ? 3 : 2} uses one day/clock/run rule`, () => {
  const { client, page, host, thread, root } = branchedSetup();
  const at = Date.parse("2026-09-10T09:07:00Z");
  client.replyMarkdown(thread, "A new day.", "julian", at, [], branch ? root : undefined);
  client.replyMarkdown(thread, "Same run.", "julian", at + 60_000, [], branch ? root : undefined);
  if (branch) page.showTurn(root); else page.show(thread);
  const turns = [...host.querySelectorAll<HTMLElement>(".zoom-turn")];
  const today = turns.find(t => t.textContent?.includes("A new day."))!;
  const continuation = turns.find(t => t.textContent?.includes("Same run."))!;
  expect(today.previousElementSibling?.textContent).toBe("Thursday 10 September");
  expect(today.querySelector(".zoom-turn-time")?.textContent).toBe("09:07");
  expect(continuation.querySelector(".zoom-turn-time")).toBeNull();
  // The native tooltip was replaced on 2026-09-24 by a hover-revealed clock (zoom.css draws
  // `data-time` in the printed clock's grid cell). The PROPERTY this pinned -- a continuation's
  // time stays reachable -- is what is asserted now; the mechanism is deliberately different.
  expect(continuation.dataset["time"]).toBeTruthy();
  expect(continuation.title).toBe("");
  if (branch) expect(host.querySelector(".zoom-branch-rule")?.textContent).toMatch(/^3 replies · /);
  else expect(host.querySelector(".zoom-branch-rule")).toBeNull();
});


test("only unanswered mentions explain absence; reconnect, staffing, answers and resolution clear it", () => {
  const { base, client, a, page: unused } = setup();
  unused.destroy();
  const { header } = mountHeader();
  const host = document.createElement("div");
  let availability: { seat: string; available: boolean; lastListening?: number }[] | null = null;
  const staffSeat = vi.fn();
  const page = mountConversationPage({ host, header, doc: () => client.doc, files: () => client.files(),
    self: "julian", open: vi.fn(), answered: vi.fn(), availability: () => availability, staffSeat });
  pages.push(page);
  client.replyMarkdown(a, "@cc/perf please answer", "julian", T0 + 4);
  page.show(a);
  expect(host.querySelector(".zoom-turn-absence")).toBeNull(); // No host reading yet.
  availability = [];
  page.refresh();
  const missing = host.querySelector<HTMLButtonElement>(".zoom-turn-absence")!;
  expect(missing.textContent).toContain("cc/perf · Hasn't answered here yet");
  missing.click();
  expect(staffSeat).toHaveBeenCalledWith("cc/perf");
  availability = [{ seat: "cc/perf", available: false, lastListening: T0 }];
  page.refresh();
  expect(host.querySelector(".zoom-turn-absence")?.textContent).toContain("Away · last listening");
  availability[0]!.available = true; // A renewed wait or configured runner.
  page.refresh();
  expect(host.querySelector(".zoom-turn-absence")).toBeNull();
  availability[0]!.available = false;
  client.integrate([new Client("cc/perf", base, client.files()).replyMarkdown(a, "Here is the answer", "cc/perf", T0 + 5)]);
  page.refresh();
  expect(host.querySelector(".zoom-turn-absence")).toBeNull();
  client.replyMarkdown(a, "@cc/perf another question", "julian", T0 + 6);
  page.refresh();
  expect(host.querySelectorAll(".zoom-turn-absence")).toHaveLength(1);
  client.resolve(a, "julian", T0 + 7);
  page.refresh();
  expect(host.querySelector(".zoom-turn-absence")).toBeNull();
});

test("old deeper links open the root thread; replies quote a member without another door", () => {
  const { client, page, host, thread, root } = branchedSetup();
  const middle = readThreads(client.doc).find(t => t.handle === thread)!.replies.find(r => r.text === "the branch answer")!;
  client.replyMarkdown(thread, "answering that message", "test", T0 + 4, [], middle.handle);
  const last = readThreads(client.doc).find(t => t.handle === thread)!.replies.at(-1)!;
  page.showTurn(last.handle);
  expect(host.querySelector<HTMLElement>("[data-head]")?.dataset["handle"]).toBe(root);
  expect(host.querySelectorAll(".zoom-turn")).toHaveLength(3);
  expect(host.querySelectorAll(".zoom-turn-replies")).toHaveLength(0);
  expect(host.querySelector(".zoom-turn-reference")?.textContent).toContain("the branch answer");
  const member = host.querySelector<HTMLElement>(`[data-handle="${middle.handle}"]`)!;
  member.querySelector<HTMLButtonElement>(".zoom-turn-reply")!.click();
  expect(page.composerTarget()).toEqual({ thread, replyTo: root, answering: "julian",
    reference: { handle: middle.handle, author: "julian", text: middle.text } });
  page.clearAnswering();
  expect(page.composerTarget()).toEqual({ thread, replyTo: root, answering: "julian" });
});

test("a connected agent is here now; replies and repeat mentions use one honest status on the latest mention", () => {
  const { base, client, a, b, page: unused } = setup(); unused.destroy();
  const { header } = mountHeader(); const host = document.createElement("div");
  let present: { agent: string; since: number }[] = [{ agent: "cc/board", since: T0 }];
  const page = mountConversationPage({ host, header, doc: () => client.doc, files: () => client.files(),
    self: "julian", open: vi.fn(), answered: vi.fn(), availability: () => [], present: () => present, staffSeat: vi.fn() });
  pages.push(page);
  client.replyMarkdown(a, "@cc/board first question", "julian", T0 + 4);
  client.replyMarkdown(a, "@cc/board second question", "julian", T0 + 5);
  client.replyMarkdown(a, "An unrelated follow-up", "julian", T0 + 6);
  page.show(a);
  const status = () => host.querySelector(".zoom-turn-absence");
  expect(host.querySelectorAll(".zoom-turn-absence")).toHaveLength(1);
  expect(status()?.textContent).toContain("Here now");
  expect(status()?.closest(".zoom-turn")?.textContent).toContain("second question");
  present = [];
  // An answer anywhere in this record is evidence even without a wait or a connection.
  client.integrate([new Client("cc/board", base, client.files()).replyMarkdown(b, "I have answered on this record", "cc/board", T0 + 7)]);
  page.refresh();
  expect(status()?.textContent).toContain("Last answered");
  expect(status()?.textContent).not.toContain("Hasn't answered");
});

// THE DEFAULT THE READER ACTUALLY GETS. Everything above that opens a branch asks for
// `deepThreads: true`; these do not, so they read the page as shipped (DEEP_THREADS off).
test("flat: every turn is on the thread's one list, with no door and no per-turn Reply", () => {
  const { page, host, thread } = branchedSetup(false);
  page.show(thread);
  expect(host.textContent).toContain("the opening question");
  expect(host.textContent).toContain("another top-level point");
  // The branch member is HERE now, not one level down.
  expect(host.textContent, "a branch member belongs on the one list").toContain("the branch answer");
  expect(host.querySelectorAll(".zoom-turn-replies"), "no door: nothing is behind one").toHaveLength(0);
  expect(host.querySelectorAll(".zoom-turn-reply"), "no per-turn Reply: one composer per thread").toHaveLength(0);
});

test("flat: a turn answering another says so in words", () => {
  const { page, host, thread } = branchedSetup(false);
  page.show(thread);
  const labels = [...host.querySelectorAll(".zoom-turn-reference")].map((n) => n.textContent ?? "");
  expect(labels.length, "the answering turn must carry a reference label").toBeGreaterThan(0);
  expect(labels.some((l) => l.includes("the opening question")), labels.join(" | ")).toBe(true);
});

test("flat: an old link to a branch member opens the thread with that turn in view", () => {
  const { page, host, root, client, thread } = branchedSetup(false);
  const member = readThreads(client.doc).find((t) => t.handle === thread)!
    .replies.find((r) => r.text.includes("the branch answer"))!.handle;
  expect(member, "fixture must have a branch member to link to").not.toBe(root);
  page.showTurn(member);
  // The whole thread paints -- not a page whose head is the branch root.
  expect(host.textContent).toContain("another top-level point");
  expect(host.querySelectorAll("[data-head]"), "no branch head: that level is off").toHaveLength(0);
  expect(host.querySelector(`.zoom-turn[data-handle="${member}"]`), "the linked turn is on the page").not.toBeNull();
});
