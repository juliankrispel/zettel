// @vitest-environment jsdom
// tools/newsprint/web/pane.test.ts
import { test, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { doc, marker, materialize, pid, text, serialize } from "@zettel/model";
import { registerCommentIsland } from "@zettel/island-comment";
import { Client } from "@zettel/collaboration";
import { classify, ORPHAN_SENTENCE } from "./threads.ts";
import { renderPane } from "./pane.ts";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { PaneThreadActions, type ThreadActionOpts } from "./pane-view.tsx";
import type { ThreadView } from "./threads.ts";

const css = readFileSync(resolve(process.cwd(), "tools/newsprint/web/newsprint.css"), "utf8");

test("the thread transcript keeps breathing room below the sticky header", () => {
  const bodyRule = /#pane-body\s*\{([^}]*)\}/u.exec(css)?.[1] ?? "";
  expect(bodyRule).toMatch(/padding-top:\s*[^;]+;/u);
});

// `resolve()` is a `setResolved` island-change op, dispatched through the global island
// registry (packages/model/src/island-registry.ts's `getIslandModel`). Unregistered, `apply`
// no-ops the change silently (resolved stays false, no error) -- same registration gate
// threads.test.ts and boot.ts both carry, and this file needs it for real: the third test
// below only means anything if `c.resolve()` actually flips the register.
registerCommentIsland();

const PROSE = "Zettel is a rich text editing framework that is different.";
const paneEl = (): HTMLElement => { const el = document.createElement("div"); document.body.append(el); return el; };

// ---- the passage, at the head of the thread ---------------------------------------------------
//
// THE OLDEST COMPLAINT AGAINST A MARGIN, in the owner's own words: "there is a bit of mental work
// to do in order to associate the highlighted passage with the talk." The underline in the prose
// and the thread in the dock are two columns apart, and once the reader has scrolled they are two
// columns apart with nothing in common. Naming the section was the first attempt and does not do
// it -- "§02 Approach" is true of every thread in that section.
// WHO IS IN IT. The drawings carry the speakers in the thread's head and the app did not, so the
// only way to learn whether an agent had been in a conversation was to read the whole of it.
test("the thread's head names everyone who has spoken in it", () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const human = new Client("julian", base);
  const agent = new Client("agent/atlas", base);
  const { handle, file } = human.comment(1, 7, "test", 1_785_000_000_000);
  const opened = human.replyMarkdown(handle, "Is this right?", "test", 1_785_000_000_001);
  agent.integrate([file, opened]);
  const answered = agent.replyMarkdown(handle, "It is.", "test", 1_785_000_000_002);
  human.integrate([answered]);
  // julian speaks twice; he must appear once.
  human.replyMarkdown(handle, "Then we are done.", "test", 1_785_000_000_003);
  // A WITHDRAWN TURN IS NOT A CONTRIBUTION. `cc/passing` speaks and retracts it; listing that
  // seat would tell a reader somebody is in a conversation they have left. Without this the
  // guard in `speakersOf` is a line no test can lose.
  // A WITHDRAWN TURN IS NOT A CONTRIBUTION: `cc/passing` speaks and takes it back, and must not
  // be listed as being in a conversation it has left.
  //
  // MEASURED, NOT ASSUMED: `classify` drops a retracted reply from `thread.replies` altogether --
  // this fixture's thread comes back holding one reply, julian's -- so the `deleted` guard inside
  // `speakersOf` is belt-and-braces for a path this view does not currently receive, and deleting
  // that guard leaves this test green. It is kept because `pane-view` filters on `deleted`
  // elsewhere for the same reason, and because the day `classify` starts passing them through is
  // the day this assertion starts earning its keep. What it pins TODAY is the reader's behaviour,
  // which is worth pinning on its own.
  const passing = new Client("cc/passing", base);
  passing.integrate(human.files());
  const withdrawn = passing.replyMarkdown(handle, "Never mind.", "test", 1_785_000_000_004);
  const target = classify(passing.doc).open
    .find((v) => v.thread.handle === handle)!.thread.replies.at(-1)!.handle;
  const retraction = passing.retractReply(handle, target, "test", 1_785_000_000_005);
  human.integrate([withdrawn, retraction]);

  const el = paneEl();
  const view = classify(human.doc).open.find((v) => v.thread.handle === handle)!;
  renderPane({ view, paneEl: el, agent: "julian", onResolve: () => {}, onReopen: () => {}, onClose: () => {} });

  const seats = el.querySelector<HTMLElement>(".pane-where-seats")!;
  expect(seats.textContent, "each speaker once, in the order they first spoke")
    .toBe("julian, agent/atlas");
  // FULL SEATS. The drawings shorten them ("atlas, julian") and that throws away the namespace,
  // which is the half telling `agent/atlas` apart from a person called Atlas.
  expect(seats.textContent).toContain("agent/");
  expect(seats.textContent, "a seat that withdrew is not in the room").not.toContain("cc/passing");
  // Under the cap, so nothing is folded and there is nothing for a tooltip to reveal.
  expect(seats.title).toBe("");
});

// THE DRAWINGS SHOW THREE SEATS AND A REAL RECORD HAS SIX. Measured on margin.zettel: the
// untrimmed list wrapped to a second line and buried the address and the count it sits beside.
test("a crowded thread names three seats and counts the rest", () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const human = new Client("julian", base);
  const { handle, file } = human.comment(1, 7, "test", 1_785_000_000_000);
  human.replyMarkdown(handle, "one", "test", 1_785_000_000_001);
  let time = 1_785_000_000_002;
  const others = ["agent/atlas", "advisor/claude", "cc/codex", "agent/session-a8c4"];
  for (const seat of others) {
    const client = new Client(seat, base);
    client.integrate(human.files());
    const spoken = client.replyMarkdown(handle, `from ${seat}`, "test", time += 1);
    human.integrate([spoken]);
  }

  const el = paneEl();
  const view = classify(human.doc).open.find((v) => v.thread.handle === handle)!;
  renderPane({ view, paneEl: el, agent: "julian", onResolve: () => {}, onReopen: () => {}, onClose: () => {} });

  const seats = el.querySelector<HTMLElement>(".pane-where-seats")!;
  expect(seats.textContent).toBe("julian, agent/atlas, advisor/claude +2");
  // FOLDED, NOT HIDDEN: the whole list is one hover away, which is what makes the trim honest.
  expect(seats.title).toBe("julian, agent/atlas, advisor/claude, cc/codex, agent/session-a8c4");
});

test("an opened thread leads with the passage it is about", () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const c = new Client("julian", base);
  const { handle } = c.comment(1, 7, "test", 1_785_000_000_000);
  c.replyMarkdown(handle, "Is this the strongest form?", "test", 1_785_000_000_001);
  const el = paneEl();
  const view = classify(c.doc).open.find((v) => v.thread.handle === handle)!;
  renderPane({ view, paneEl: el, agent: "julian", onResolve: () => {}, onReopen: () => {}, onClose: () => {} });

  const quote = el.querySelector<HTMLElement>(".pane-quote");
  expect(quote, "an anchored thread shows its anchor").not.toBeNull();
  expect(quote!.textContent).toContain(view.thread.anchorText);
  // julian opened it AND spoke last, so nothing here waits on him. Keyed on the opener these two
  // states would be indistinguishable, which is the whole reason `summariseThread` exists.
  expect(quote!.dataset["threadTurn"]).toBe("theirs");
});

test("a thread with no passage to show shows no empty quotation marks", () => {
  // Measured on a real record (thread 379.anVsaWFu, {from:1125,to:1125}): an anchor's text can be
  // empty. A pair of quote marks around nothing is worse than saying nothing.
  //
  // The empty anchor is IMPOSED rather than provoked, because `comment(1, 1, …)` -- the shape that
  // produced it on the record -- does not survive `classify` here at all. What is under test is
  // the view's response to an empty `anchorText`, and this states that condition directly instead
  // of hoping a fixture reproduces it.
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const c = new Client("julian", base);
  const { handle } = c.comment(1, 7, "test", 1_785_000_000_000);
  c.replyMarkdown(handle, "About the whole thing.", "test", 1_785_000_000_001);
  const el = paneEl();
  const found = classify(c.doc).open.find((v) => v.thread.handle === handle)!;
  const view = { ...found, thread: { ...found.thread, anchorText: "" } };
  renderPane({ view, paneEl: el, agent: "julian", onResolve: () => {}, onReopen: () => {}, onClose: () => {} });

  expect(el.querySelector(".pane-quote")).toBeNull();
  expect(el.textContent).toContain("About the whole thing.");
});

test("a thread's replies are readable in the pane, in order, with their authors", () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const c = new Client("julian", base);
  const { handle } = c.comment(1, 7, "test", 1_785_000_000_000);
  c.replyMarkdown(handle, "Is this the strongest form?", "test", 1_785_000_000_001);
  const el = paneEl();
  const view = classify(c.doc).open.find((v) => v.thread.handle === handle)!;
  renderPane({ view, paneEl: el, onResolve: () => {}, onReopen: () => {}, onClose: () => {} });
  expect(el.querySelector(".pane-excerpt")).toBeNull();
  expect(el.textContent).toContain("Is this the strongest form?");
  expect(el.textContent).toContain("julian");
  expect(el.querySelector(".turn")?.getAttribute("data-reply")).toBe(view.thread.replies[0]!.handle);
});

// THE PIN: an orphan's pane must say something TRUE about what its anchor pointed at. The
// record stores no excerpt (CommentProps is {resolved, resolvedBy, reactions}), so the
// sentence is not a fallback -- it is the only honest thing available, and it must never be
// silence and never an invented location.
test("an orphan's pane says what happened, and shows no location", () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const c = new Client("julian", base);
  const { handle } = c.comment(13, 17, "test", 1_785_000_000_000);
  c.replyMarkdown(handle, "this one outlives its text", "test", 1_785_000_000_001);
  c.deleteRange(13, 4, "test", 1_785_000_000_002);
  const view = classify(c.doc).group.find((v) => v.thread.handle === handle)!;
  expect(view.orphaned, "fixture first: the anchor really collapsed").toBe(true);
  const el = paneEl();
  renderPane({ view, paneEl: el, onResolve: () => {}, onReopen: () => {}, onClose: () => {} });
  expect(el.textContent).toContain(ORPHAN_SENTENCE);
  expect(el.textContent).toContain("this one outlives its text");
  expect(el.querySelector(".pane-excerpt")).toBeNull();
});

// THE THREAD'S CONTROLS MOVED INTO THE PANE'S ONE HEADER, as a slot.
//
// They used to be drawn by `PaneStickyView` into a `.pane-header` of its own -- with its own
// `<h2>Thread</h2>` and its own close -- beside the pane stack's `[back] Title [close]`. Two
// titles and two closes on one surface, and because `pane.ts` prepends its hosts, the stack's
// header rendered BELOW the thread body, reading as a footer above the composer.
//
// So these gates render `PaneThreadActions` directly. The controls, their labels, their icons and
// what they call are unchanged; where they are mounted is not this component's business any more.
// `Close thread` is gone entirely: leaving a thread is `back`, which the stack draws, and a
// control labelled "close" beside one labelled "close the pane" was the confusion this ended.
const actions = (view: ThreadView, opts: Partial<ThreadActionOpts> = {}) => {
  const host = document.createElement("div");
  document.body.append(host);
  render(h(PaneThreadActions, {
    view,
    opts: { onResolve: () => {}, onReopen: () => {}, ...opts },
  }), host);
  return host;
};

test("thread lifecycle controls are accessible icon buttons", () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const c = new Client("julian", base);
  const { handle } = c.comment(1, 7, "test", 1_785_000_000_000);
  c.replyMarkdown(handle, "x", "test", 1_785_000_000_001);

  const resolved: string[] = [];
  const openHost = actions(classify(c.doc).open[0]!, { onResolve: (t) => resolved.push(t) });
  const resolve = openHost.querySelector<HTMLButtonElement>(".pane-action")!;
  expect(resolve.textContent).toBe("");
  expect(resolve.getAttribute("aria-label")).toBe("Resolve thread");
  expect(resolve.title).toBe("Resolve thread");
  expect(resolve.querySelector("svg[aria-hidden='true']")).not.toBeNull();
  expect(resolve.parentElement?.querySelector("[role='tooltip']")?.textContent).toBe("Resolve thread");
  resolve.click();
  expect(resolved).toEqual([handle]);

  c.resolve(handle, "test", 1_785_000_000_002);
  const reopened: string[] = [];
  const resolvedHost = actions(classify(c.doc).group[0]!, { onReopen: (t) => reopened.push(t) });
  const reopen = resolvedHost.querySelector<HTMLButtonElement>(".pane-action")!;
  expect(reopen.getAttribute("aria-label")).toBe("Reopen thread");
  expect(reopen.querySelector("svg[aria-hidden='true']")).not.toBeNull();
  reopen.click();
  expect(reopened).toEqual([handle]);
});

test("the thread draws no header, and no close of its own", () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const c = new Client("julian", base);
  c.comment(1, 7, "test", 1_785_000_000_000);
  const el = paneEl();

  renderPane({ view: classify(c.doc).open[0]!, paneEl: el, onResolve: () => {}, onReopen: () => {}, onClose: () => {} });

  expect(el.querySelector(".pane-header"), "a root drawing its own header is the defect").toBeNull();
  expect(el.querySelector(".pane-title")).toBeNull();
  expect(el.querySelector(".pane-close")).toBeNull();
  expect(el.querySelector("#pane-sticky-header"), "the duplicate sticky content band retired with the quote").toBeNull();
});

test("the thread body does not repeat its anchored prose in a quoted band", () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const c = new Client("julian", base);
  c.comment(1, 7, "test", 1_785_000_000_000);
  const el = paneEl();

  renderPane({ view: classify(c.doc).open[0]!, paneEl: el, onResolve: () => {}, onReopen: () => {}, onClose: () => {} });

  expect(el.querySelector("#pane-sticky-header")).toBeNull();
  expect(el.querySelector(".pane-excerpt")).toBeNull();
});

test("the locate control reveals a live quote and revisits an orphan's collapse point", () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const c = new Client("julian", base);
  const { handle } = c.comment(1, 7, "test", 1_785_000_000_000);
  const located: string[] = [];

  const live = actions(classify(c.doc).open[0]!, { onGoToAnchor: (t) => located.push(t) });
  const locate = live.querySelector<HTMLButtonElement>(".pane-locate")!;
  expect(locate.disabled).toBe(false);
  expect(locate.title).toBe("Go to quoted text");
  expect(locate.querySelector("svg[aria-hidden='true']")).not.toBeNull();
  locate.click();
  expect(located).toEqual([handle]);

  c.deleteRange(1, 6, "test", 1_785_000_000_001);
  const orphan = actions(
    classify(c.doc).group.find((v) => v.thread.handle === handle)!,
    { onGoToAnchor: (t) => located.push(t) },
  );
  const orphanLocate = orphan.querySelector<HTMLButtonElement>(".pane-locate")!;
  expect(orphanLocate.disabled).toBe(false);
  expect(orphanLocate.title).toBe("Go to where the quoted text was removed");
  orphanLocate.click();
  expect(located).toEqual([handle, handle]);
});

// A retracted reply must not render. `readThreads` hides deleted THREADS by default, but a
// thread's individual replies carry their own `deleted` flag -- a reply retracted by its
// author (or anyone) must vanish from the pane while the thread itself, and its other
// replies, keep reading normally.
test("a retracted reply does not render, its live sibling still does", () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const c = new Client("julian", base);
  const { handle } = c.comment(1, 7, "test", 1_785_000_000_000);
  c.replyMarkdown(handle, "first, kept", "test", 1_785_000_000_001);
  c.replyMarkdown(handle, "second, retracted", "test", 1_785_000_000_002);
  const view = classify(c.doc).open.find((v) => v.thread.handle === handle)!;
  const retractHandle = view.thread.replies[1]!.handle;
  c.retractReply(handle, retractHandle, "test", 1_785_000_000_003);
  const el = paneEl();
  const freshView = classify(c.doc).open.find((v) => v.thread.handle === handle)!;
  renderPane({ view: freshView, paneEl: el, onResolve: () => {}, onReopen: () => {}, onClose: () => {} });
  expect(el.textContent).toContain("first, kept");
  expect(el.textContent).not.toContain("second, retracted");
  expect(el.querySelectorAll(".turn").length).toBe(1);
});

// MINOR 2 (round-1 review): `turn()` loops over `reply.blocks`, but nothing exercised a reply
// with more than one block. `Client.replyMarkdown` splits markdown into paragraphs on a BLANK line
// (client-core.ts's `parseMarkdownToParas`), so a two-paragraph reply is two blocks in the
// record -- proven below BEFORE the DOM assertion, so this is a real fixture and not an
// accidentally-single-block one.
test("a reply with two paragraphs renders one .turn-body per block, in order", () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const c = new Client("julian", base);
  const { handle } = c.comment(1, 7, "test", 1_785_000_000_000);
  c.replyMarkdown(handle, "first paragraph\n\nsecond paragraph", "test", 1_785_000_000_001);
  const view = classify(c.doc).open.find((v) => v.thread.handle === handle)!;
  expect(view.thread.replies[0]!.blocks.length, "fixture first: the record really holds 2 blocks").toBe(2);
  const el = paneEl();
  renderPane({ view, paneEl: el, onResolve: () => {}, onReopen: () => {}, onClose: () => {} });
  const bodies = [...el.querySelectorAll(".turn-body")];
  expect(bodies.length).toBe(2);
  expect(bodies.map((b) => b.textContent)).toEqual(["first paragraph", "second paragraph"]);
});

test("a minted mention renders as a mention chip while an unminted @token stays plain text", () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const c = new Client("julian", base);
  const { handle } = c.comment(1, 7, "test", 1_785_000_000_000);
  c.replyMarkdown(handle, "@codex can you look?", "test", 1_785_000_000_001, ["codex"]);
  c.replyMarkdown(handle, "@not-mintable should stay plain", "test", 1_785_000_000_002, ["codex"]);
  const view = classify(c.doc).open.find((v) => v.thread.handle === handle)!;
  const el = paneEl();
  renderPane({ view, paneEl: el, onResolve: () => {}, onReopen: () => {}, onClose: () => {} });

  const chips = [...el.querySelectorAll(".turn-body .mention")];
  expect(chips.map((x) => x.textContent)).toEqual(["@codex"]);
  expect(el.textContent).toContain("@not-mintable should stay plain");
});

test("rich reply markdown renders as typography in the pane", () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const c = new Client("julian", base);
  const { handle } = c.comment(1, 7, "test", 1_785_000_000_000);
  c.replyMarkdown(handle, "**bold** then *italic*, `code`, and [link](https://example.com)", "test", 1_785_000_000_001);
  const view = classify(c.doc).open.find((v) => v.thread.handle === handle)!;
  const el = paneEl();
  renderPane({ view, paneEl: el, onResolve: () => {}, onReopen: () => {}, onClose: () => {} });

  expect(el.querySelector(".turn-body strong")?.textContent).toBe("bold");
  expect(el.querySelector(".turn-body em")?.textContent).toBe("italic");
  expect(el.querySelector(".turn-body code")?.textContent).toBe("code");
  const link = el.querySelector<HTMLAnchorElement>(".turn-body a")!;
  expect(link.textContent).toBe("link");
  expect(link.getAttribute("href")).toBe("https://example.com");
});

// Task 10 (reply-branches slice): the "working" state's header AVATAR retires -- superseded by
// a spinner placed on the branch root's own turn row (reply-branches-pane.test.ts owns that row
// half). This gate keeps the RETIREMENT itself pinned: no `.pane-worker-avatar`, ever, for
// `state: "working"`, and the header falls back to a spinner of its own only in the one case a
// row spinner cannot be placed at all -- a claim with no branch (an older CLI).
test("working with no branch renders a header spinner, never a worker avatar (older-CLI compat)", () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const c = new Client("julian", base);
  const { handle } = c.comment(1, 7, "test", 1_785_000_000_000);
  const view = classify(c.doc).open.find((v) => v.thread.handle === handle)!;
  const el = paneEl();
  renderPane({
    view,
    paneEl: el,
    onResolve: () => {},
    onReopen: () => {},
    onClose: () => {},
  });

  expect(el.querySelector(".pane-agent-work"), "live work no longer consumes a full card").toBeNull();
  expect(el.querySelector(".pane-excerpt"), "the quoted anchor no longer repeats above the thread").toBeNull();

  const header = document.createElement("div");
  document.body.append(header);
  render(h(PaneThreadActions, {
    view,
    work: {
      state: "working",
      seats: ["cc/codex"],
      title: "cc/codex is working",
      detail: "Audit the collaboration states.",
      nextMove: "cc/codex has the next move.",
      action: "Steer",
      branch: null,
    },
    opts: {
      onResolve: () => {},
      onReopen: () => {},
    },
  }), header);

  expect(header.querySelector(".pane-worker-avatar"), "the WORKING NOW card is retired").toBeNull();
  const spinner = header.querySelector(".working-spinner");
  expect(spinner, "no branch to place a row spinner on -- the header still has to say SOMETHING").not.toBeNull();
  expect(spinner?.getAttribute("title")).toBe("cc/codex is working");
});

// The other half of the same retirement: once a branch IS known, the header renders nothing at
// all for "working" -- not the old avatar, not even the compat spinner -- because the row
// spinner (reply-branches-pane.test.ts) already speaks for that claim. A frame that drew BOTH
// would be exactly the two-signals-for-one-fact bug this task's binding constraint forbids.
test("working with a known branch renders no header indicator at all", () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const c = new Client("julian", base);
  const { handle } = c.comment(1, 7, "test", 1_785_000_000_000);
  const view = classify(c.doc).open.find((v) => v.thread.handle === handle)!;

  const header = document.createElement("div");
  document.body.append(header);
  render(h(PaneThreadActions, {
    view,
    work: {
      state: "working",
      seats: ["cc/codex"],
      title: "cc/codex is working",
      detail: "Audit the collaboration states.",
      nextMove: "cc/codex has the next move.",
      action: "Steer",
      branch: "999999.anVsaWFu",
    },
    opts: {
      onResolve: () => {},
      onReopen: () => {},
    },
  }), header);

  expect(header.querySelector(".pane-worker-avatar")).toBeNull();
  expect(header.querySelector(".working-spinner")).toBeNull();
});

test("waiting work is an actionable header avatar and never a thread-body card", () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const c = new Client("julian", base);
  const { handle } = c.comment(1, 7, "test", 1_785_000_000_000);
  const view = classify(c.doc).open.find((candidate) => candidate.thread.handle === handle)!;
  const el = paneEl();
  const addressed: string[] = [];
  const waitingWork = {
    state: "waiting" as const,
    seats: ["cc/codex"],
    title: "Waiting for cc/codex",
    detail: "Audit the collaboration states.",
    nextMove: "cc/codex has the next move.",
    action: "Follow up" as const,
    branch: null,
  };

  renderPane({
    view,
    paneEl: el,
    onResolve: () => {},
    onReopen: () => {},
    onClose: () => {},
  });

  expect(el.querySelector(".pane-agent-work"), "waiting must not consume a full workflow card").toBeNull();

  const header = document.createElement("div");
  document.body.append(header);
  render(h(PaneThreadActions, {
    view,
    work: waitingWork,
    opts: {
      onResolve: () => {},
      onReopen: () => {},
      onAgentWorkAction: (seat: string) => addressed.push(seat),
    },
  }), header);

  const avatar = header.querySelector<HTMLButtonElement>(".pane-worker-avatar");
  expect(avatar, "waiting belongs in the actual sticky thread header").not.toBeNull();
  expect(avatar?.getAttribute("data-state")).toBe("waiting");
  expect(avatar?.parentElement?.querySelector("[role='tooltip']")?.getAttribute("aria-label"))
    .toBe("Waiting for cc/codex to respond to “Audit the collaboration states.”");
  avatar?.click();
  expect(addressed).toEqual(["cc/codex"]);
});

test("needs-input work is also reduced to a header avatar", () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const c = new Client("julian", base);
  const { handle } = c.comment(1, 7, "test", 1_785_000_000_000);
  const view = classify(c.doc).open.find((candidate) => candidate.thread.handle === handle)!;
  const addressed: string[] = [];
  const host = document.createElement("div");
  document.body.append(host);

  render(h(PaneThreadActions, {
    view,
    work: {
      state: "needs-input",
      seats: ["julian"],
      title: "julian needs your input",
      detail: "Choose a direction.",
      nextMove: "You have the next move.",
      action: "Reply",
      branch: null,
    },
    opts: {
      onResolve: () => {},
      onReopen: () => {},
      onAgentWorkAction: (seat: string) => addressed.push(seat),
    },
  }), host);

  const avatar = host.querySelector<HTMLButtonElement>(".pane-worker-avatar");
  expect(avatar?.getAttribute("data-state")).toBe("needs-input");
  expect(avatar?.getAttribute("aria-label")).toBe("Reply julian");
  expect(avatar?.parentElement?.querySelector("[role='tooltip']")?.getAttribute("aria-label"))
    .toBe("julian is waiting for your response to “Choose a direction.”");
  avatar?.click();
  expect(addressed).toEqual(["julian"]);
});

// RULE 1 (owner ruling): the pane must NEVER own or rebuild the composer. A render landing
// mid-compose once ate a half-typed draft on this project's retired homepage surface — the gate
// against that regression here is cheap; in Task 7, wiring the real composer
// in, it becomes load-bearing. A pre-existing `#pane-composer` child must be the SAME NODE
// after any number of `renderPane` calls, including ones that toggle `view` between a real
// thread and `null`.
test("renderPane never rebuilds a pre-existing #pane-composer sibling", () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const c = new Client("julian", base);
  const { handle } = c.comment(1, 7, "test", 1_785_000_000_000);
  c.replyMarkdown(handle, "x", "test", 1_785_000_000_001);
  const el = paneEl();
  const composer = document.createElement("div");
  composer.id = "pane-composer";
  const marker1 = document.createTextNode("draft in progress");
  composer.append(marker1);
  el.append(composer);

  const view = classify(c.doc).open.find((v) => v.thread.handle === handle)!;
  renderPane({ view, paneEl: el, onResolve: () => {}, onReopen: () => {}, onClose: () => {} });
  expect(el.querySelector("#pane-composer")).toBe(composer);
  expect(composer.firstChild).toBe(marker1);
  expect(el.classList.contains("is-open"), "content rendering must not open the shell").toBe(false);

  // Toggling to `view: null` (closing the pane) must not touch the composer either.
  el.classList.add("is-open"); // pane-shell owns this chrome state
  renderPane({ view: null, paneEl: el, onResolve: () => {}, onReopen: () => {}, onClose: () => {} });
  expect(el.querySelector("#pane-composer")).toBe(composer);
  expect(composer.firstChild).toBe(marker1);
  expect(el.classList.contains("is-open"), "content clearing must not close the shell").toBe(true);
  expect(el.hidden).toBe(false);
});

// ---- turns are reconciled, not rebuilt ----------------------------------------------------
//
// `renderPane` used to call `body.replaceChildren()` on every doc change. That is fine for
// inert HTML and fatal for a turn that holds a mounted editor: the next peer arrival would
// replace the node the author is typing into. Not hypothetical -- composer.ts's own header
// records exactly this happening on the homepage surface on 2026-07-26, where a render landed
// mid-compose and the half-typed draft was simply gone.

const noop = { onResolve: () => {}, onReopen: () => {}, onClose: () => {} };

// A thread with `bodies.length` replies, and the handle to reach it by. In-memory Client only:
// no record directory is created, read, or written anywhere in this file.
const threadWith = (bodies: readonly string[]) => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const c = new Client("julian", base);
  const { handle } = c.comment(1, 7, "test", 1_785_000_000_000);
  bodies.forEach((b, i) => c.replyMarkdown(handle, b, "test", 1_785_000_000_001 + i));
  return {
    c,
    handle,
    view: () => classify(c.doc).open.find((v) => v.thread.handle === handle)!,
  };
};

test("a repaint with unchanged replies keeps the very same turn nodes", () => {
  const t = threadWith(["first", "second"]);
  const el = paneEl();
  renderPane({ view: t.view(), paneEl: el, ...noop });
  const before = [...el.querySelectorAll(".turn")];
  expect(before, "fixture: two turns").toHaveLength(2);

  renderPane({ view: t.view(), paneEl: el, ...noop });

  const after = [...el.querySelectorAll(".turn")];
  expect(after[0], "turn rebuilt on an identical repaint").toBe(before[0]);
  expect(after[1]).toBe(before[1]);
});

test("a peer's new reply is inserted without rebuilding the existing turns", () => {
  const t = threadWith(["first"]);
  const el = paneEl();
  renderPane({ view: t.view(), paneEl: el, ...noop });
  const first = el.querySelector(".turn")!;

  t.c.replyMarkdown(t.handle, "a peer's arrival", "test", 1_785_000_000_050);
  renderPane({ view: t.view(), paneEl: el, ...noop });

  const turns = [...el.querySelectorAll(".turn")];
  expect(turns).toHaveLength(2);
  expect(turns[0], "the existing turn must survive a peer arrival").toBe(first);
  expect(turns[1]!.textContent).toContain("a peer's arrival");
});

test("a newly posted reply receives the house arrival transition without replaying it on existing turns", () => {
  const t = threadWith(["already here"]);
  const el = paneEl();
  renderPane({ view: t.view(), paneEl: el, ...noop });
  const existing = el.querySelector<HTMLElement>(".turn")!;
  expect(existing.classList.contains("is-arriving"), "opening a thread is not a new-message event").toBe(false);

  t.c.replyMarkdown(t.handle, "just posted", "test", 1_785_000_000_050);
  renderPane({ view: t.view(), paneEl: el, ...noop });

  const turns = [...el.querySelectorAll<HTMLElement>(".turn")];
  expect(turns[0]).toBe(existing);
  expect(turns[0]!.classList.contains("is-arriving"), "old prose must remain visually still").toBe(false);
  expect(turns[1]!.classList.contains("is-arriving")).toBe(true);
});

test("reply arrival uses the house fade and removes it for reduced motion", () => {
  expect(css).toMatch(/\.turn\.is-arriving\s*\{[^}]*animation:\s*turn-arrival\s+160ms\s+ease-out/s);
  expect(css).toMatch(/@keyframes\s+turn-arrival\s*\{[\s\S]*?from\s*\{[^}]*opacity:\s*0[^}]*\}[\s\S]*?to\s*\{[^}]*opacity:\s*1/);
  expect(css).toMatch(/prefers-reduced-motion:\s*reduce[\s\S]*\.turn\.is-arriving\s*\{[^}]*animation:\s*none/s);
});

test("turns stay in reply order after an insertion", () => {
  const t = threadWith(["one", "two"]);
  const el = paneEl();
  renderPane({ view: t.view(), paneEl: el, ...noop });
  t.c.replyMarkdown(t.handle, "three", "test", 1_785_000_000_060);
  renderPane({ view: t.view(), paneEl: el, ...noop });
  expect([...el.querySelectorAll(".turn-body")].map((b) => b.textContent))
    .toEqual(["one", "two", "three"]);
});

// THE ONE THAT MATTERS: the homepage's 2026-07-26 defect, expressed for turns. Both halves are
// asserted -- the NODE must survive and the CARET inside it must survive. A reconcile that
// preserved identity but blew away the selection would still lose the author's place.
test("a peer reply arriving mid-edit leaves the edited turn's node and caret untouched", () => {
  const t = threadWith(["mine"]);
  const el = paneEl();
  renderPane({ view: t.view(), paneEl: el, ...noop, editingHandle: t.view().thread.replies[0]!.handle });

  const editingHandle = t.view().thread.replies[0]!.handle;
  const editing = el.querySelector<HTMLElement>(`[data-reply="${editingHandle}"]`)!;
  // The pane renders the EMPTY host; the caller mounts into it. Filling it here stands in for
  // that mounted editor's DOM, which is exactly what must survive a peer arrival.
  const host = editing.querySelector<HTMLElement>(".turn-edit-host")!;
  host.textContent = "half-typed edit";
  const caretNode = host.firstChild as Text;
  const range = document.createRange();
  range.setStart(caretNode, 5);
  range.collapse(true);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
  expect(sel.anchorNode, "fixture: the caret is inside the edited turn").toBe(caretNode);

  // TWO peer arrivals while the edit is open, and they are different hazards.
  //
  // A reply BESIDE the turn only needs the reconcile to leave untouched turns alone. A
  // reaction ON the edited turn is the sharper one: it changes that turn's own `revisionOf`,
  // so a reconcile that let staleness outrank the open-edit exemption would rebuild exactly
  // the node holding the caret -- the composer's 2026-07-26 defect with a friendlier trigger.
  // The exemption must win, and the repaint must defer until the editor closes (proven in the
  // test below this one).
  t.c.replyMarkdown(t.handle, "a peer, mid-edit", "test", 1_785_000_000_070);
  t.c.react(t.handle, editingHandle, "👍", true, "test", 1_785_000_000_071);
  expect(
    t.view().thread.replies.find((r) => r.handle === editingHandle)!.reactions,
    "fixture: the peer's reaction really landed on the EDITED reply",
  ).toHaveLength(1);

  renderPane({ view: t.view(), paneEl: el, ...noop, editingHandle });

  // SOFT, deliberately: these are four DISTINCT failure modes of one defect, and a hard
  // assertion on the first would hide the rest behind it. When this gate goes red it should
  // say whether the node was replaced, the editor's DOM was discarded, the caret's text node
  // died, or the selection merely moved -- not just the first of those to trip.
  expect.soft(el.querySelector(`[data-reply="${editingHandle}"]`), "the edited turn was rebuilt").toBe(editing);
  expect.soft(host.isConnected, "the open editor's DOM was thrown away").toBe(true);
  expect.soft(caretNode.isConnected, "the caret's text node was thrown away").toBe(true);
  expect.soft(window.getSelection()!.anchorNode, "the caret moved").toBe(caretNode);
  expect.soft(window.getSelection()!.anchorOffset, "the caret shifted within its node").toBe(5);
  // THE FIFTH MODE: the open-edit exemption outranks reaction staleness. If this one alone
  // fails, the reconcile is letting `revisionOf` win over `editingHandle`.
  expect.soft(
    el.querySelector<HTMLElement>(`[data-reply="${editingHandle}"]`)?.querySelector(".turn-edit-host"),
    "a peer REACTION on the edited turn rebuilt it",
  ).toBe(host);
  expect(el.querySelectorAll(".turn"), "the peer's turn still arrived").toHaveLength(2);
});

// The other half of the exemption, and the half that makes it a DEFERRAL rather than a
// swallowed update: the peer's reaction was withheld from the screen while the editor was
// open, and lands the moment it closes. An exemption that lost the update would be a
// different bug wearing the same fix.
test("a reaction withheld during an edit repaints as soon as the edit closes", () => {
  const t = threadWith(["mine"]);
  const el = paneEl();
  const editingHandle = t.view().thread.replies[0]!.handle;
  renderPane({ view: t.view(), paneEl: el, agent: "julian", onReact: () => {}, ...noop, editingHandle });

  t.c.react(t.handle, editingHandle, "👍", true, "test", 1_785_000_000_075);
  renderPane({ view: t.view(), paneEl: el, agent: "julian", onReact: () => {}, ...noop, editingHandle });
  expect(el.querySelector(".rx-row > .chip"), "the reaction must not repaint mid-edit").toBe(null);

  // The edit closes. Nothing else changed; the deferred repaint is owed and must now land.
  renderPane({ view: t.view(), paneEl: el, agent: "julian", onReact: () => {}, ...noop, editingHandle: null });
  expect(el.querySelector(".rx-row > .chip")!.textContent).toBe("👍 1");
});

// ---- the in-turn edit affordance ----------------------------------------------------------

const withAgent = (agent: string) => ({ agent, onReact: () => {}, ...noop });

test("my own reply offers edit and retract; someone else's offers neither", () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const mine = new Client("julian", base);
  const { handle } = mine.comment(1, 7, "test", 1_785_000_000_000);
  mine.replyMarkdown(handle, "mine", "test", 1_785_000_000_001);
  const el = paneEl();
  const view = classify(mine.doc).open.find((v) => v.thread.handle === handle)!;

  renderPane({ view, paneEl: el, ...withAgent("julian") });
  const own = el.querySelector(".turn")!;
  expect(own.querySelector("[aria-label='Edit reply']")).not.toBe(null);
  expect(own.querySelector("[aria-label='Retract reply']")).not.toBe(null);
  expect(own.querySelector("[aria-label='Edit reply']")?.textContent).toBe("");
  expect(own.querySelector("[aria-label='Retract reply']")?.textContent).toBe("");
  expect(own.querySelector("[aria-label='Edit reply'] svg")).not.toBe(null);
  expect(own.querySelector("[aria-label='Retract reply'] svg")).not.toBe(null);

  // The same reply, read by somebody else: authorship is the gate, not presence of the row.
  const otherEl = paneEl();
  renderPane({ view, paneEl: otherEl, ...withAgent("cc/reader") });
  const theirs = otherEl.querySelector(".turn")!;
  expect(theirs.querySelector("[aria-label='Edit reply']"), "only the author may edit").toBe(null);
  expect(theirs.querySelector("[aria-label='Retract reply']"), "only the author may retract").toBe(null);
  expect(theirs.querySelector(".rx-row"), "but anyone may react").not.toBe(null);
});

test("the edited turn hosts an editor and a save/cancel pair; the composer is untouched", () => {
  const t = threadWith(["mine"]);
  const el = paneEl();
  const composer = document.createElement("div");
  composer.id = "pane-composer";
  el.append(composer);
  const editingHandle = t.view().thread.replies[0]!.handle;

  renderPane({ view: t.view(), paneEl: el, ...withAgent("julian"), editingHandle });

  const editing = el.querySelector<HTMLElement>(`[data-reply="${editingHandle}"]`)!;
  expect(editing.querySelector(".turn-edit-host"), "nowhere to mount an editor").not.toBe(null);
  expect(editing.querySelector("[aria-label='Save reply']")).not.toBe(null);
  expect(editing.querySelector("[aria-label='Cancel edit']")).not.toBe(null);
  // The static rendering steps aside so the editor is the only writable copy on screen.
  expect(editing.querySelector(".turn-body"), "the static body must not sit beside the editor").toBe(null);
  expect(composer.isConnected, "the composer stays free for a NEW reply").toBe(true);
});

test("only the turn being edited grows an edit host", () => {
  const t = threadWith(["first", "second"]);
  const el = paneEl();
  const editingHandle = t.view().thread.replies[1]!.handle;
  renderPane({ view: t.view(), paneEl: el, ...withAgent("julian"), editingHandle });
  expect(el.querySelectorAll(".turn-edit-host")).toHaveLength(1);
  expect(el.querySelector(`[data-reply="${editingHandle}"] .turn-edit-host`)).not.toBe(null);
});

test("Edit, Save, Cancel and Retract each report the reply they belong to", () => {
  const t = threadWith(["mine"]);
  const el = paneEl();
  const calls: string[] = [];
  const replyHandle = t.view().thread.replies[0]!.handle;

  renderPane({
    view: t.view(), paneEl: el, ...withAgent("julian"),
    onEdit: (h) => calls.push(`edit:${h}`),
    onRetractReply: (h) => calls.push(`retract:${h}`),
  });
  el.querySelector<HTMLButtonElement>("[aria-label='Edit reply']")!.click();
  el.querySelector<HTMLButtonElement>("[aria-label='Retract reply']")!.click();

  renderPane({
    view: t.view(), paneEl: el, ...withAgent("julian"), editingHandle: replyHandle,
    onSaveEdit: (h) => calls.push(`save:${h}`),
    onCancelEdit: () => calls.push("cancel"),
  });
  el.querySelector<HTMLButtonElement>("[aria-label='Save reply']")!.click();
  el.querySelector<HTMLButtonElement>("[aria-label='Cancel edit']")!.click();

  expect(calls).toEqual([
    `edit:${replyHandle}`, `retract:${replyHandle}`, `save:${replyHandle}`, "cancel",
  ]);
});

// `onSaveEdit` carries the HANDLE and nothing else. The caller owns the mounted editor and is
// the only thing that can serialize it to markdown; a pane that read `textContent` back off
// the host would silently drop every mark the author applied.
test("the pane never tries to read the edit's text itself", () => {
  const t = threadWith(["mine"]);
  const el = paneEl();
  const replyHandle = t.view().thread.replies[0]!.handle;
  let sawArgs: unknown[] = [];
  renderPane({
    view: t.view(), paneEl: el, ...withAgent("julian"), editingHandle: replyHandle,
    onSaveEdit: (...args: unknown[]) => { sawArgs = args; },
  });
  el.querySelector<HTMLButtonElement>("[aria-label='Save reply']")!.click();
  expect(sawArgs).toEqual([replyHandle]);
});

// A rebuilt turn must REPLACE its stale node, not join it. Found by the fifth mode's
// red-first probe, which failed on turn COUNT rather than on the exemption it was probing:
// the reconcile inserted the fresh node and left the old one in the DOM beside it. Every
// other test in this file happened to survive it, because `querySelector` returns the first
// match and the fresh node was inserted first -- a duplicate that reads correctly is the
// worst kind, so it gets its own count assertion.
test("a turn whose content changed replaces its node rather than joining it", () => {
  const t = threadWith(["mine"]);
  const el = paneEl();
  const replaced: string[] = [];
  const onTurnReplaced = (handle: string) => replaced.push(handle);
  renderPane({ view: t.view(), paneEl: el, agent: "julian", onReact: () => {}, onTurnReplaced, ...noop });
  const replyHandle = t.view().thread.replies[0]!.handle;

  t.c.react(t.handle, replyHandle, "👍", true, "test", 1_785_000_000_095);
  renderPane({ view: t.view(), paneEl: el, agent: "julian", onReact: () => {}, onTurnReplaced, ...noop });

  expect(el.querySelectorAll(".turn"), "the stale node was left beside the fresh one").toHaveLength(1);
  expect(el.querySelectorAll(`[data-reply="${replyHandle}"]`)).toHaveLength(1);
  expect(el.querySelector(".rx-row > .chip")!.textContent).toBe("👍 1");
  expect(replaced).toEqual([replyHandle]);
});

test("a retracted reply's turn is removed", () => {
  const t = threadWith(["stays", "goes"]);
  const el = paneEl();
  renderPane({ view: t.view(), paneEl: el, ...noop });
  const goingHandle = t.view().thread.replies[1]!.handle;
  expect(el.querySelectorAll(".turn")).toHaveLength(2);

  t.c.retractReply(t.handle, goingHandle, "test", 1_785_000_000_080);
  renderPane({ view: t.view(), paneEl: el, ...noop });

  expect(el.querySelectorAll(".turn")).toHaveLength(1);
  expect(el.querySelector(`[data-reply="${goingHandle}"]`)).toBe(null);
});

// A turn whose CONTENT changed must repaint -- reconciliation is not an excuse to go stale.
// Reactions are content for this purpose: a peer's 👍 has to reach the screen.
test("a turn whose reactions changed is repainted", () => {
  const t = threadWith(["mine"]);
  const el = paneEl();
  renderPane({ view: t.view(), paneEl: el, agent: "julian", onReact: () => {}, ...noop });
  const replyHandle = t.view().thread.replies[0]!.handle;
  expect(el.querySelector(".rx-row .chip.mine"), "no reaction yet").toBe(null);

  t.c.react(t.handle, replyHandle, "👍", true, "test", 1_785_000_000_090);
  renderPane({ view: t.view(), paneEl: el, agent: "julian", onReact: () => {}, ...noop });

  expect(el.querySelector(".rx-row > .chip")!.textContent).toBe("👍 1");
});


// ---- the ceiling on a long thread -------------------------------------------------------------
//
// A thread you come back to after a week opens on its BEGINNING, and the turn actually waiting on
// you is the one furthest from where the pane starts. Fourteen turns is a wall with the answer at
// the bottom of it. Past a ceiling the older turns fold; the fold says how many it holds and opens
// them. Nothing is destroyed: the record is untouched and every turn is one click away.
const threadOf = (turns: number) => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const c = new Client("julian", base);
  const { handle } = c.comment(1, 7, "test", 1_785_000_000_000);
  for (let i = 0; i < turns; i += 1) {
    c.replyMarkdown(handle, `turn number ${i}`, "test", 1_785_000_000_001 + i);
  }
  return classify(c.doc).open.find((v) => v.thread.handle === handle)!;
};

test("a long thread folds its older turns and says how many it is holding", () => {
  const el = paneEl();
  renderPane({ view: threadOf(10), paneEl: el, onResolve: () => {}, onReopen: () => {}, onClose: () => {} });

  const turns = el.querySelectorAll(".turn[data-reply]");
  expect(turns.length).toBeLessThan(10);

  const fold = el.querySelector<HTMLElement>(".turns-earlier");
  expect(fold, "a folded thread needs a control that opens it").not.toBeNull();
  expect(fold!.textContent).toBe(`${10 - turns.length} earlier turns`);

  // The turns kept are the RECENT ones. Keeping the first three is the same arithmetic and
  // exactly the wrong end of the conversation.
  expect(el.textContent).toContain("turn number 9");
  expect(el.textContent).not.toContain("turn number 0");
});

// FOUR IN, THREE OUT. The ceiling was six, so a thread had to run past half a dozen turns before
// it folded anything and the common case -- five turns, one of them owed -- opened as a wall. The
// drawings show fourteen turns with two visible. Pinned at the boundary, which is the only place
// an off-by-one can hide.
test("five turns is where a thread starts folding", () => {
  const el = paneEl();
  renderPane({ view: threadOf(5), paneEl: el, onResolve: () => {}, onReopen: () => {}, onClose: () => {} });

  expect(el.querySelectorAll(".turn[data-reply]")).toHaveLength(3);
  expect(el.querySelector(".turns-earlier")?.textContent).toBe("2 earlier turns");
  // The turns kept are the RECENT ones -- the owed turn is the last one, which is the whole
  // reason the fold exists.
  expect(el.textContent).toContain("turn number 4");
  expect(el.textContent).not.toContain("turn number 0");
});

test("a short thread is not folded, and shows no control saying it was", () => {
  const el = paneEl();
  renderPane({ view: threadOf(4), paneEl: el, onResolve: () => {}, onReopen: () => {}, onClose: () => {} });

  expect(el.querySelectorAll(".turn[data-reply]")).toHaveLength(4);
  expect(el.querySelector(".turns-earlier")).toBeNull();
});

test("opening the fold shows every turn, and the control goes with it", () => {
  const el = paneEl();
  renderPane({ view: threadOf(10), paneEl: el, onResolve: () => {}, onReopen: () => {}, onClose: () => {} });

  // `act` rather than a timer: Preact flushes state changes on a microtask, and a test that
  // waited a few milliseconds instead would pass for a reason unrelated to the render.
  act(() => { el.querySelector<HTMLElement>(".turns-earlier")!.click(); });

  expect(el.querySelectorAll(".turn[data-reply]")).toHaveLength(10);
  expect(el.querySelector(".turns-earlier")).toBeNull();
  expect(el.textContent).toContain("turn number 0");
});

// ---- the head of an open thread ---------------------------------------------------------------
//
// NOT the quoted band. `.pane-excerpt` repeated the anchored prose and was deliberately removed --
// with the document beside the pane it duplicated words already on screen, and the test above
// still holds that line. This says what the prose cannot: which section the conversation is in,
// and how many turns it runs to, which matters most exactly when the fold has hidden most of them.
test("an open thread says which section it is in and how many turns it holds", () => {
  const el = paneEl();
  renderPane({
    view: threadOf(3), paneEl: el, onResolve: () => {}, onReopen: () => {}, onClose: () => {},
    section: { ordinal: 2, title: "Approach" },
  });

  const where = el.querySelector(".pane-where")!;
  expect(where.textContent).toContain("§02");
  expect(where.textContent).toContain("Approach");
  expect(where.textContent).toContain("3 turns");

  // The band that was removed on purpose stays removed.
  expect(el.querySelector(".pane-excerpt")).toBeNull();
});

test("a record with no headings says nothing about a section rather than inventing one", () => {
  const el = paneEl();
  renderPane({
    view: threadOf(3), paneEl: el, onResolve: () => {}, onReopen: () => {}, onClose: () => {},
    section: null,
  });

  const where = el.querySelector(".pane-where")!;
  expect(where.textContent).toContain("3 turns");
  expect(where.querySelector(".pane-where-section")).toBeNull();
  expect(where.textContent).not.toContain("Untitled");
});

test("a sub-section is named without a number, because only top-level headings have one", () => {
  const el = paneEl();
  renderPane({
    view: threadOf(1), paneEl: el, onResolve: () => {}, onReopen: () => {}, onClose: () => {},
    section: { title: "The first two weeks" },
  });

  const where = el.querySelector(".pane-where")!;
  expect(where.textContent).toContain("The first two weeks");
  expect(where.querySelector(".pane-where-ordinal")).toBeNull();
  expect(where.textContent).toContain("1 turn");
});

test("an empty thread says it once, not once in the head and again in the body", () => {
  // The list row says "no turns yet" because a row has no body to say it in. This pane has one,
  // two lines below — and a screen that says the same thing twice teaches a reader to read
  // neither. So the head carries a number when there is one and nothing when there is not.
  const el = paneEl();
  renderPane({
    view: threadOf(0), paneEl: el, onResolve: () => {}, onReopen: () => {}, onClose: () => {},
    section: { ordinal: 1, title: "What's next?" },
  });

  expect(el.querySelector(".pane-empty")?.textContent).toContain("No turns yet");
  expect(el.querySelector(".pane-where-turns")).toBeNull();
  expect(el.querySelector(".pane-where")?.textContent).toContain("What's next?");
  expect((el.textContent!.match(/[Nn]o turns yet/g) ?? []).length).toBe(1);
});

test("an open proposal's card shows the diff and Accept/Reject; a decided one shows the decision line (spec §5)", () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), "the quick brown fox")));
  const bot = new Client("cc/bot", base);
  const s = bot.suggest(1, 20, "the slow brown pug", "tighter", "suggest/mcp");
  const julian = new Client("julian", base, [s.file]);
  const view = classify(julian.doc).open.find((v) => v.thread.handle === s.handle)!;
  const el = paneEl();
  renderPane({ view, paneEl: el, onResolve: () => {}, onReopen: () => {}, onClose: () => {} });
  const header = el.querySelector("p.pane-proposal")!;
  expect(header.querySelectorAll("del").length).toBe(2);
  expect(header.querySelectorAll("ins").length).toBe(2);
  expect(header.textContent).toContain("quick"); expect(header.textContent).toContain("slow");
  // THE VERBATIM JOINING RULE: an adjacent delete+insert reads joined, with no separator between
  // them ("quick" struck directly against "slow" underlined); a hunk boundary (fox's delete does
  // not immediately follow slow's insert) gets the ellipsis. Pins the exact rendered text, not
  // just its parts.
  expect(header.textContent).toBe("quickslow … foxpug");

  const clicked: string[] = [];
  const opts: ThreadActionOpts = { onResolve: () => {}, onReopen: () => {}, onAccept: (h) => clicked.push(`accept:${h}`), onReject: (h) => clicked.push(`reject:${h}`) };
  const host = paneEl();
  act(() => { render(h(PaneThreadActions, { view, opts }), host); });
  (host.querySelector("[data-proposal-accept]") as HTMLButtonElement).click();
  (host.querySelector("[data-proposal-reject]") as HTMLButtonElement).click();
  expect(clicked).toEqual([`accept:${s.handle}`, `reject:${s.handle}`]);

  julian.acceptProposal(s.handle, "editor/accept");
  const decided = [...classify(julian.doc).open, ...classify(julian.doc).group].find((v) => v.thread.handle === s.handle)!;
  renderPane({ view: decided, paneEl: el, onResolve: () => {}, onReopen: () => {}, onClose: () => {} });
  expect(el.querySelector("p.pane-proposal")).toBeNull();
  expect(el.querySelector("p.pane-proposal-decided")?.textContent).toBe("accepted by julian");
  act(() => { render(h(PaneThreadActions, { view: decided, opts }), host); });
  expect(host.querySelector("[data-proposal-accept]")).toBeNull();
});

test("the card's decided line says so when the accepted text was since removed (spec §3.6, §5, finding H)", () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), "the quick brown fox")));
  const bot = new Client("cc/bot", base);
  const s = bot.suggest(1, 20, "the slow brown pug", undefined, "suggest/mcp");
  const julian = new Client("julian", base, [s.file]);
  julian.acceptProposal(s.handle, "editor/accept");
  // Both accepted words gone -- nothing `proposal.inserts` names is still live, so `survives`
  // flips to false (spec §3.6): the record now reads neither the old nor the proposed text.
  let at = materialize(julian.doc).indexOf("slow");
  julian.deleteRange(at, "slow".length, "test/edit");
  at = materialize(julian.doc).indexOf("pug");
  julian.deleteRange(at, "pug".length, "test/edit");

  const decided = [...classify(julian.doc).open, ...classify(julian.doc).group].find((v) => v.thread.handle === s.handle)!;
  const el = paneEl();
  renderPane({ view: decided, paneEl: el, onResolve: () => {}, onReopen: () => {}, onClose: () => {} });
  expect(el.querySelector("p.pane-proposal-decided")?.textContent)
    .toBe("accepted by julian, but the accepted text was since removed");
});

test("the card's decided line says so when the kept (rejected) text was since removed (spec §3.6, §5, finding H)", () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), "the quick brown fox")));
  const bot = new Client("cc/bot", base);
  const s = bot.suggest(1, 20, "the slow brown pug", undefined, "suggest/mcp");
  const julian = new Client("julian", base, [s.file]);
  julian.rejectProposal(s.handle, "editor/reject");
  // A reject keeps the ORIGINAL words ("quick", "fox"); delete both, so nothing
  // `proposal.removes` names is still live and `survives` flips to false.
  let at = materialize(julian.doc).indexOf("quick");
  julian.deleteRange(at, "quick".length, "test/edit");
  at = materialize(julian.doc).indexOf("fox");
  julian.deleteRange(at, "fox".length, "test/edit");

  const decided = [...classify(julian.doc).open, ...classify(julian.doc).group].find((v) => v.thread.handle === s.handle)!;
  const el = paneEl();
  renderPane({ view: decided, paneEl: el, onResolve: () => {}, onReopen: () => {}, onClose: () => {} });
  expect(el.querySelector("p.pane-proposal-decided")?.textContent)
    .toBe("rejected by julian, but the kept text was since removed");
});

test("a resolved-but-open proposal still shows its buttons (spec §3.7)", () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), "the quick brown fox")));
  const bot = new Client("cc/bot", base);
  const s = bot.suggest(1, 20, "the slow brown pug", undefined, "suggest/mcp");
  const julian = new Client("julian", base, [s.file]);
  julian.resolve(s.handle, "editor/resolve");
  const view = classify(julian.doc).group.find((v) => v.thread.handle === s.handle)!;
  const host = paneEl();
  act(() => { render(h(PaneThreadActions, { view, opts: { onResolve: () => {}, onReopen: () => {}, onAccept: () => {}, onReject: () => {} } }), host); });
  expect(host.querySelector("[data-proposal-accept]")).not.toBeNull();
});

test("G20: a record thread's pane has no quote, no locate control, no orphan note; an anchored one keeps all three states", () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const c = new Client("julian", base);
  const record = c.recordThread("post", 1_785_000_000_000).handle;
  c.replyMarkdown(record, "About the whole thing.", "post", 1_785_000_000_001);
  const view = classify(c.doc).open.find((v) => v.thread.handle === record)!;
  const el = paneEl();
  renderPane({ view, paneEl: el, agent: "julian", onResolve: () => {}, onReopen: () => {}, onClose: () => {} });
  expect(el.querySelector(".pane-quote")).toBeNull();
  expect(el.querySelector(".pane-note")).toBeNull();
  expect(el.textContent).toContain("About the whole thing.");
  const acts = actions(view, { onGoToAnchor: () => {} });
  expect(acts.querySelector(".pane-locate")).toBeNull();
  expect(acts.querySelector(".pane-action")).not.toBeNull(); // resolve is still there
  const anchored = c.comment(1, 7, "test", 1_785_000_000_002).handle;
  const aView = classify(c.doc).open.find((v) => v.thread.handle === anchored)!;
  expect(actions(aView, { onGoToAnchor: () => {} }).querySelector(".pane-locate")).not.toBeNull();
});

test("the classic margin renders a SECOND reply's headings and figure and reports missing bytes", () => {
  const base = serialize(doc(marker(pid("writer", 0), "paragraph"), text(pid("writer", 1), PROSE)));
  const client = new Client("writer", base);
  const { handle } = client.comment(1, 7, "test", 1);
  client.replyMarkdown(handle, "first", "test", 2);
  const asset = `assets/${"a".repeat(64)}.png`;
  client.replyMarkdown(handle, `# One\n\n## Two\n\n### Three\n\n![diagram](${asset})`, "test", 3);
  const host = paneEl();
  renderPane({ view: classify(client.doc).open[0]!, paneEl: host, agent: "writer", onResolve: () => {}, onReopen: () => {}, onClose: () => {} });
  expect([...host.querySelectorAll(".turn-bodies h1,.turn-bodies h2,.turn-bodies h3")].map(h => h.textContent)).toEqual(["One", "Two", "Three"]);
  const image = host.querySelector(".turn-bodies img")! as HTMLImageElement;
  expect(image.getAttribute("src")).toBe(asset);
  image.dispatchEvent(new Event("error"));
  expect(image.hidden).toBe(true);
  expect(host.querySelector<HTMLElement>(".reply-image-error")!.hidden).toBe(false);
});
