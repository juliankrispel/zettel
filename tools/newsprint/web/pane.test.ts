// @vitest-environment jsdom
// tools/newsprint/web/pane.test.ts
import { test, expect } from "vitest";
import { doc, marker, pid, text, serialize } from "@zettel/model";
import { registerCommentIsland } from "@zettel/island-comment";
import { Client } from "../../collab-proto/src/client-core.ts";
import { classify, ORPHAN_SENTENCE } from "./threads.ts";
import { renderPane } from "./pane.ts";

// `resolve()` is a `setResolved` island-change op, dispatched through the global island
// registry (packages/model/src/island-registry.ts's `getIslandModel`). Unregistered, `apply`
// no-ops the change silently (resolved stays false, no error) -- same registration gate
// threads.test.ts and boot.ts both carry, and this file needs it for real: the third test
// below only means anything if `c.resolve()` actually flips the register.
registerCommentIsland();

const PROSE = "Zettel is a rich text editing framework that is different.";
const paneEl = (): HTMLElement => { const el = document.createElement("div"); document.body.append(el); return el; };

test("a thread's replies are readable in the pane, in order, with their authors", () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const c = new Client("julian", base);
  const { handle } = c.comment(1, 7, 1_785_000_000_000);
  c.reply(handle, "Is this the strongest form?", 1_785_000_000_001);
  const el = paneEl();
  const view = classify(c.doc).open.find((v) => v.thread.handle === handle)!;
  renderPane({ view, paneEl: el, onResolve: () => {}, onReopen: () => {}, onClose: () => {} });
  expect(el.querySelector(".pane-excerpt")!.textContent).toBe("“Zettel”");
  expect(el.textContent).toContain("Is this the strongest form?");
  expect(el.textContent).toContain("julian");
});

// THE PIN: an orphan's pane must say something TRUE about what its anchor pointed at. The
// record stores no excerpt (CommentProps is {resolved, resolvedBy, reactions}), so the
// sentence is not a fallback -- it is the only honest thing available, and it must never be
// silence and never an invented location.
test("an orphan's pane says what happened, and shows no location", () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const c = new Client("julian", base);
  const { handle } = c.comment(13, 17, 1_785_000_000_000);
  c.reply(handle, "this one outlives its text", 1_785_000_000_001);
  c.deleteRange(13, 4, 1_785_000_000_002);
  const view = classify(c.doc).group.find((v) => v.thread.handle === handle)!;
  expect(view.orphaned, "fixture first: the anchor really collapsed").toBe(true);
  const el = paneEl();
  renderPane({ view, paneEl: el, onResolve: () => {}, onReopen: () => {}, onClose: () => {} });
  expect(el.textContent).toContain(ORPHAN_SENTENCE);
  expect(el.textContent).toContain("this one outlives its text");
  expect(el.querySelector(".pane-excerpt")!.textContent).toBe("");
});

test("a resolved thread offers Reopen, an open one offers Resolve", () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const c = new Client("julian", base);
  const { handle } = c.comment(1, 7, 1_785_000_000_000);
  c.reply(handle, "x", 1_785_000_000_001);
  const openEl = paneEl();
  renderPane({ view: classify(c.doc).open[0]!, paneEl: openEl, onResolve: () => {}, onReopen: () => {}, onClose: () => {} });
  expect(openEl.textContent).toContain("Resolve");
  expect(openEl.textContent).not.toContain("Reopen");

  c.resolve(handle, 1_785_000_000_002);
  const resolvedEl = paneEl();
  renderPane({ view: classify(c.doc).group[0]!, paneEl: resolvedEl, onResolve: () => {}, onReopen: () => {}, onClose: () => {} });
  expect(resolvedEl.textContent).toContain("Reopen");
});

// A retracted reply must not render. `readThreads` hides deleted THREADS by default, but a
// thread's individual replies carry their own `deleted` flag -- a reply retracted by its
// author (or anyone) must vanish from the pane while the thread itself, and its other
// replies, keep reading normally.
test("a retracted reply does not render, its live sibling still does", () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const c = new Client("julian", base);
  const { handle } = c.comment(1, 7, 1_785_000_000_000);
  c.reply(handle, "first, kept", 1_785_000_000_001);
  c.reply(handle, "second, retracted", 1_785_000_000_002);
  const view = classify(c.doc).open.find((v) => v.thread.handle === handle)!;
  const retractHandle = view.thread.replies[1]!.handle;
  c.retractReply(handle, retractHandle, 1_785_000_000_003);
  const el = paneEl();
  const freshView = classify(c.doc).open.find((v) => v.thread.handle === handle)!;
  renderPane({ view: freshView, paneEl: el, onResolve: () => {}, onReopen: () => {}, onClose: () => {} });
  expect(el.textContent).toContain("first, kept");
  expect(el.textContent).not.toContain("second, retracted");
  expect(el.querySelectorAll(".turn").length).toBe(1);
});

// MINOR 2 (round-1 review): `turn()` loops over `reply.blocks`, but nothing exercised a reply
// with more than one block. `Client.reply` splits markdown into paragraphs on a BLANK line
// (client-core.ts's `parseMarkdownToParas`), so a two-paragraph reply is two blocks in the
// record -- proven below BEFORE the DOM assertion, so this is a real fixture and not an
// accidentally-single-block one.
test("a reply with two paragraphs renders one .turn-body per block, in order", () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const c = new Client("julian", base);
  const { handle } = c.comment(1, 7, 1_785_000_000_000);
  c.reply(handle, "first paragraph\n\nsecond paragraph", 1_785_000_000_001);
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
  const { handle } = c.comment(1, 7, 1_785_000_000_000);
  c.reply(handle, "@codex can you look?", 1_785_000_000_001, ["codex"]);
  c.reply(handle, "@not-mintable should stay plain", 1_785_000_000_002, ["codex"]);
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
  const { handle } = c.comment(1, 7, 1_785_000_000_000);
  c.reply(handle, "**bold** then *italic*, `code`, and [link](https://example.com)", 1_785_000_000_001);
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

test("a working agent claim is shown as ephemeral pane status", () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const c = new Client("julian", base);
  const { handle } = c.comment(1, 7, 1_785_000_000_000);
  const view = classify(c.doc).open.find((v) => v.thread.handle === handle)!;
  const el = paneEl();
  renderPane({
    view,
    paneEl: el,
    workingSeats: ["cc/codex"],
    onResolve: () => {},
    onReopen: () => {},
    onClose: () => {},
  });

  expect(el.querySelector(".pane-working")?.textContent).toBe("cc/codex working");
});

// RULE 1 (owner ruling): the pane must NEVER own or rebuild the composer. A render landing
// mid-compose once ate a half-typed draft on this project's other surface (tools/homepage/
// web) -- the gate against that regression here is cheap; in Task 7, wiring the real composer
// in, it becomes load-bearing. A pre-existing `#pane-composer` child must be the SAME NODE
// after any number of `renderPane` calls, including ones that toggle `view` between a real
// thread and `null`.
test("renderPane never rebuilds a pre-existing #pane-composer sibling", () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const c = new Client("julian", base);
  const { handle } = c.comment(1, 7, 1_785_000_000_000);
  c.reply(handle, "x", 1_785_000_000_001);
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

  // Toggling to `view: null` (closing the pane) must not touch the composer either.
  renderPane({ view: null, paneEl: el, onResolve: () => {}, onReopen: () => {}, onClose: () => {} });
  expect(el.querySelector("#pane-composer")).toBe(composer);
  expect(composer.firstChild).toBe(marker1);
  expect(el.classList.contains("is-open")).toBe(false);
  expect(el.hidden).toBe(false);
});
