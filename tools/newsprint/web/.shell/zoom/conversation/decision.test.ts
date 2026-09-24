// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { createEditor } from "@zettel/editor";
import { applyOp, createAllocator, doc, marker, materialize, pid, text, spliceAt } from "@zettel/model";
import { buildComment, buildReplyRich, buildSuggestion, readThreads } from "@zettel/marginalia";
import { registerCommentIsland } from "@zettel/island-comment";
import { mountPassageHeader } from "../passage-header.ts";
import { mountConversationPage } from "./mount.ts";
import { decorationsFor } from "../../../threads.ts";
import { suggestionDecorations } from "../suggestion-marks.ts";
import type { EditorMountSession } from "../../../editor-mount.ts";
import { withZoomPage } from "../mount.ts";

registerCommentIsland();
const cleanup: (() => void)[] = [];
afterEach(() => { cleanup.splice(0).forEach((fn) => fn()); document.body.replaceChildren(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const setup = (stamped = false, grouped = false, legacy = false) => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify([]))));
  const alloc = createAllocator(stamped ? "cc/decider" : "julian", 100);
  let base = doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), "old wording"),
    ...(grouped ? [marker(pid("julian", 12), "paragraph"), text(pid("julian", 13), "another block")] : []));
  if (stamped) {
    const ids = Array.from({ length: 11 }, (_, i) => pid("julian", i + 1));
    base = applyOp(applyOp(base, { op: "splice", deleteIds: ids, livenessId: pid("julian", 50) }),
      { op: "splice", deleteIds: [], reviveIds: ids, livenessId: pid("julian", 51) });
  }
  const editorHost = document.body.appendChild(document.createElement("div"));
  const editor = createEditor({ agent: alloc.agent, alloc, doc: base,
    decorations: doc => [...decorationsFor(doc), ...suggestionDecorations(doc)] }).mount(editorHost);
  let conversation: { thread: string; attach?: string } | undefined;
  if (grouped) {
    const thread = buildComment(editor.doc, editor.agent, alloc, 1, 12);
    editor.dispatchRoot(thread.txn.ops);
    if (!legacy) editor.dispatchRoot(buildReplyRich(editor.doc, editor.agent, alloc, thread.handle, [{ text: "One considered answer", spans: [] }]).ops);
    conversation = { thread: thread.handle, ...(legacy ? {} : { attach: readThreads(editor.doc)[0]!.replies[0]!.handle }) };
  }
  const suggestion = buildSuggestion(editor.doc, editor.agent, alloc, 1, 12, "new wording", legacy ? "First note" : undefined, conversation);
  editor.dispatchRoot(suggestion.txn.ops);
  if (grouped) {
    const at = materialize(editor.doc).indexOf("another block");
    editor.dispatchRoot(buildSuggestion(editor.doc, editor.agent, alloc, at, at + 13, "another wording", legacy ? "Second note" : undefined, conversation).txn.ops);
  }
  const dispatch = vi.spyOn(editor, "dispatchRoot");
  const host = document.body.appendChild(document.createElement("div"));
  const header = mountPassageHeader(document.body.appendChild(document.createElement("div")));
  const element = () => document.body.appendChild(document.createElement("div"));
  element().id = "zoom-sidebar";
  // The page's chrome hosts, as `zoom/index.html` carries them: withZoomPage dereferences both by
  // id and refuses rather than inventing one, so a fixture that mounts the page provides both.
  element().id = "zoom-find";
  const onRefusal = vi.fn();
  const go = vi.fn();
  const createMount = vi.fn((_session: EditorMountSession) => () => editor);
  const zoom = withZoomPage(createMount, {
    topbarHost: element(), footHost: element(), composerHost: element(), backHost: element(), footRowHost: element(),
    seat: editor.agent, go, up: () => {}, openTrail: () => {},
    onCommit: () => page.refresh(),
  });
  const page = mountConversationPage({ host, header, doc: () => editor.doc, files: () => [], self: editor.agent,
    open: () => {}, answered: () => {}, decide: (handle, verb) => zoom.decide(handle, verb),
  });
  zoom.mount({ agent: editor.agent, alloc, shelf: () => null,
    extraDecorations: () => [{ from: 1, to: 2, className: "existing" }] })(editor.doc, editorHost,
    { onCommit: () => {}, onPassageArrival: () => {}, onRefusal });
  cleanup.push(() => { zoom.destroy(); page.destroy(); header.destroy(); editor.destroy(); });
  page.show(conversation?.thread ?? suggestion.handle);
  return { editor, editorHost, host, dispatch, onRefusal, go, suggestion, alloc, createMount, page, conversation, zoom };
};

test("pending wording has a quoted diff and Accept/Reject; Accept applies it and collapses the decision", () => {
  const { editor, host, dispatch } = setup();
  expect(document.querySelector('[role="region"]')?.getAttribute("aria-label")).toBe("old wording");
  // Two words is under the wall floor (suggestion-diff.ts), so this reads as an inline word diff.
  expect(host.querySelector("blockquote del")?.textContent).toBe("old");
  expect(host.querySelector("blockquote ins")?.textContent).toBe("new");
  expect(host.querySelector(".zoom-suggestion-before")).toBeNull();
  expect([...host.querySelectorAll(".zoom-decision button")].map((b) => b.textContent)).toEqual(["Accept", "Reject"]);
  host.querySelector<HTMLButtonElement>(".zoom-decision-accept")!.click();
  expect(dispatch).toHaveBeenCalledTimes(1);
  expect(materialize(editor.doc).slice(1)).toBe("new wording");
  expect(readThreads(editor.doc)[0]!.proposal?.status).toBe("accepted");
  expect(host.querySelector(".zoom-decision")?.textContent).toBe("suggested by julian · accepted by julian");
  expect(host.querySelector(".zoom-decision button")).toBeNull();
  expect(host.querySelector(".zoom-decision blockquote")).toBeNull();
});


test("Reject keeps the original and collapses to the deciding seat's faint line", () => {
  const { editor, host, dispatch } = setup();
  host.querySelector<HTMLButtonElement>(".zoom-decision-reject")!.click();
  expect(dispatch).toHaveBeenCalledTimes(1);
  expect(materialize(editor.doc).slice(1)).toBe("old wording");
  expect(host.querySelector(".zoom-decision")?.textContent).toBe("suggested by julian · rejected by julian");
  expect(host.querySelector(".zoom-decision button")).toBeNull();
});

test("a losing Accept surfaces the holder's refusal and writes no transaction", () => {
  const { editor, host, dispatch, onRefusal } = setup(true);
  const before = editor.doc;
  host.querySelector<HTMLButtonElement>(".zoom-decision-accept")!.click();
  expect(onRefusal).toHaveBeenCalledWith(expect.stringMatching(/held by julian.*Nothing was written/));
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("held by julian");
  expect(dispatch).toHaveBeenCalledTimes(0);
  expect(editor.doc).toBe(before);
  expect(readThreads(editor.doc)[0]!.proposal?.status).toBe("open");
  expect(host.querySelector(".zoom-decision-accept")).not.toBeNull();
});


test("the spine's second level previews on focus and hover, and one press opens the conversation", () => {
  const { editorHost, go, suggestion } = setup();
  const mark = document.querySelector<HTMLElement>(".zoom-suggestion-mark")!;
  const trigger = mark.querySelector<HTMLButtonElement>(".zoom-suggestion-trigger")!;
  const sheet = mark.querySelector<HTMLElement>(".zoom-suggestion-sheet")!;
  const link = sheet.querySelector<HTMLButtonElement>("button")!;
  expect(editorHost.contains(mark)).toBe(false);
  expect(sheet.hidden).toBe(true);
  expect(trigger.getAttribute("aria-label")).toBe("Suggested by julian · time unclaimed · changes wording. Open to accept or reject ›");
  trigger.focus();
  expect(sheet.hidden).toBe(false);
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  trigger.blur();
  expect(sheet.hidden).toBe(true);
  // FOCUS ARRIVES ON PURPOSE AND THE POINTER DOES NOT, so hover waits and focus does not. A 2px
  // target is easy to cross on the way somewhere else; the wait is what stops the sentence
  // flickering at a reader who never asked for it.
  vi.useFakeTimers();
  try {
    mark.dispatchEvent(new Event("pointerenter"));
    expect(sheet.hidden).toBe(true);
    vi.advanceTimersByTime(300);
    expect(sheet.hidden).toBe(false);
    mark.dispatchEvent(new Event("pointerleave"));
    vi.advanceTimersByTime(360);
    expect(sheet.hidden).toBe(true);
    // A POINTER THAT LEAVES BEFORE THE WAIT IS UP LEAVES NOTHING BEHIND — the abandoned wait
    // must not fire later over a paragraph the reader has moved on from.
    mark.dispatchEvent(new Event("pointerenter"));
    mark.dispatchEvent(new Event("pointerleave"));
    vi.advanceTimersByTime(200);
    expect(sheet.hidden).toBe(true);
  } finally { vi.useRealTimers(); }
  // ONE PRESS GOES (0.130.1). The sentence is a preview, not a gate: hover and focus reveal it,
  // and pressing the mark goes where it would have sent you. The sentence stays pressable — it is
  // the only door when a block carries several proposals and the press cannot choose.
  link.focus();
  expect(document.activeElement).toBe(link);
  trigger.click();
  expect(go).toHaveBeenCalledWith({ kind: "conversation", handle: suggestion.handle });
  go.mockClear();
  link.click();
  expect(go).toHaveBeenCalledWith({ kind: "conversation", handle: suggestion.handle });
});

test("several suggestions on a block share one spine, with a sentence opening each conversation", () => {
  const { editor, alloc, go, suggestion } = setup();
  const second = buildSuggestion(editor.doc, editor.agent, alloc, 1, 4, "ancient");
  editor.dispatchRoot(second.txn.ops);
  expect(document.querySelectorAll(".zoom-suggestion-mark")).toHaveLength(1);
  const trigger = document.querySelector<HTMLButtonElement>(".zoom-suggestion-trigger")!;
  expect(trigger.getAttribute("aria-label")).toBe("2 suggested edits");
  trigger.click();
  const links = document.querySelectorAll<HTMLButtonElement>(".zoom-suggestion-sheet button");
  expect(links).toHaveLength(2);
  links[0]!.click();
  expect(go).toHaveBeenLastCalledWith({ kind: "conversation", handle: suggestion.handle });
  links[1]!.click();
  expect(go).toHaveBeenLastCalledWith({ kind: "conversation", handle: second.handle });
});

test("an attached suggestion's sentence opens the conversation containing its answer and decision", () => {
  const { go, conversation } = setup(false, true);
  document.querySelector<HTMLButtonElement>(".zoom-suggestion-sheet button")!.click();
  expect(go).toHaveBeenCalledWith({ kind: "conversation", handle: conversation!.thread });
});

for (const verb of ["accept", "reject"]) test(`${verb} removes both suggestion spans and the block mark`, () => {
  const { editorHost, host } = setup();
  expect(document.querySelectorAll(".zoom-suggestion-mark")).toHaveLength(1);
  expect(editorHost.querySelectorAll(".zsuggest").length).toBeGreaterThan(0);
  host.querySelector<HTMLButtonElement>(`.zoom-decision-${verb}`)!.click();
  expect(editorHost.querySelectorAll(".zsuggest")).toHaveLength(0);
  expect(editorHost.querySelector("[data-open-suggestion]")).toBeNull();
  expect(document.querySelectorAll(".zoom-suggestion-mark")).toHaveLength(0);
});


test("human text inside an inherited insertion mark is never hidden with the proposed atoms", () => {
  const { editor, editorHost, alloc } = setup();
  const inserted = readThreads(editor.doc)[0]!.proposal!.inserts[0]!;
  editor.dispatchRoot([spliceAt(editor.doc, inserted.from + 1, 0, [text(alloc.alloc(1)[0]!, "X")])]);
  expect([...editorHost.querySelectorAll(".suggestion-pending-insert")].map(n => n.textContent).join("")).toBe("new");
  const walker = document.createTreeWalker(editorHost, NodeFilter.SHOW_TEXT);
  let human: Node | null = null;
  while (walker.nextNode()) if (walker.currentNode.textContent === "X") human = walker.currentNode;
  expect(human).not.toBeNull();
  expect(human!.parentElement?.closest(".suggestion-pending-insert")).toBeNull();
});


test("the zoom mount installs owned insertion hiding alongside existing decorations", () => {
  const { editor, createMount } = setup();
  expect(createMount.mock.calls[0]![0].extraDecorations!(editor.doc)).toEqual([
    { from: 1, to: 2, className: "existing" }, ...suggestionDecorations(editor.doc),
  ]);
  expect(suggestionDecorations(editor.doc)).not.toHaveLength(0);
});

test("two attached edits render one stable group with block labels and independent Accept/Reject", () => {
  const { editor, host, dispatch, page, conversation } = setup(false, true);
  const turn = host.querySelector(".zoom-turn")!;
  const body = turn.querySelector(".zoom-turn-body")!;
  const group = turn.querySelector(".zoom-suggestions")!;
  expect(host.querySelectorAll(".zoom-turn")).toHaveLength(1);
  expect(host.querySelectorAll(".zoom-suggestions")).toHaveLength(1);
  expect(group.querySelector("h3")?.textContent).toBe("2 suggested edits");
  const rows = [...group.querySelectorAll<HTMLElement>("[data-proposal]")];
  expect(rows).toHaveLength(2);
  expect(rows.map((row) => row.querySelector("h4")!.textContent)).toEqual(["old wording · open", "another block · open"]);
  const reject = rows[1]!.querySelector<HTMLButtonElement>(".zoom-decision-reject")!;
  reject.focus();
  page.refresh();
  expect(host.querySelector(".zoom-turn")).toBe(turn);
  expect(turn.querySelector(".zoom-turn-body")).toBe(body);
  expect(turn.querySelector(".zoom-suggestions")).toBe(group);
  expect(group.querySelectorAll("[data-proposal]")[1]).toBe(rows[1]);
  expect(document.activeElement).toBe(reject);
  rows[0]!.querySelector<HTMLButtonElement>(".zoom-decision-accept")!.click();
  expect(group.querySelectorAll("[data-proposal]")[1]).toBe(rows[1]);
  expect(document.activeElement).toBe(reject);
  expect(group.querySelector('[data-status="accepted"]')).not.toBeNull();
  reject.click();
  expect(group.querySelector('[data-status="rejected"]')).not.toBeNull();
  expect(dispatch).toHaveBeenCalledTimes(2);
  expect(materialize(editor.doc).slice(1)).toBe("new wording another block");
  const peer = createAllocator("archivist/claude");
  editor.dispatchRoot(buildReplyRich(editor.doc, peer.agent, peer, conversation!.thread, [{ text: "Landed", spans: [] }]).ops);
  page.refresh();
  expect(host.querySelector(".zoom-turn")).toBe(turn);
  expect(turn.querySelector(".zoom-suggestions")).toBe(group);
  expect(host.querySelectorAll(".zoom-turn")).toHaveLength(2);
  expect(host.querySelector('.zoom-turn[data-arrived]')?.textContent).toContain("Landed");
});


test("legacy suggestion notes each render their own one-row group", () => {
  const { host } = setup(false, true, true);
  expect(host.querySelectorAll(".zoom-turn")).toHaveLength(2);
  expect([...host.querySelectorAll(".zoom-suggestions h3")].map((title) => title.textContent)).toEqual(["1 suggested edit", "1 suggested edit"]);
  expect([...host.querySelectorAll(".zoom-suggestions")].map((group) => group.querySelectorAll("[data-proposal]").length)).toEqual([1, 1]);
});


// A LINK TO AN ANSWER still lands on that answer -- it is a turn on the thread's one list now,
// not the head of its own page (branches retired 2026-09-24). Its suggestion group comes with it,
// and can still be decided from where it sits.
test("an answer's suggestion group renders, and decides, where the answer sits", () => {
  const { host, page, conversation } = setup(false, true);
  page.showTurn(conversation!.attach!);
  const answer = host.querySelector<HTMLElement>(`.zoom-turn[data-handle="${conversation!.attach!}"]`);
  expect(answer, "the linked answer must be on the page").not.toBeNull();
  expect(answer!.querySelectorAll("[data-proposal]")).toHaveLength(2);
  // No second level to land on: the retired branch page was the only thing that drew a head.
  expect(host.querySelectorAll("[data-head]")).toHaveLength(0);
  host.querySelector<HTMLButtonElement>(".zoom-decision-accept")!.click();
  expect(answer!.querySelector('[data-status="accepted"]')).not.toBeNull();
});

test("suggestion marks disappear in every aperture and return at Level 0", async () => {
  const { editorHost } = setup();
  const mark = document.querySelector<HTMLElement>(".zoom-suggestion-mark")!;
  const block = editorHost.querySelector<HTMLElement>("[data-z]")!;
  vi.spyOn(block, "getBoundingClientRect").mockReturnValue(new DOMRect(100, 100, 300, 30));
  block.firstElementChild!.setAttribute("data-aperture-subject", "");
  vi.spyOn(block.firstElementChild!, "getBoundingClientRect").mockReturnValue(new DOMRect(100, 100, 300, 30));
  editorHost.setAttribute("data-aperture", "");
  await Promise.resolve();
  expect(mark.hidden).toBe(true);
  editorHost.removeAttribute("data-aperture");
  await Promise.resolve();
  expect(mark.hidden).toBe(false);
});

// Resolve moved into the composer's send menu (2026-09-21); the foot row below states the debt
// and carries no act. The navigation this asserts is the same one it always was.
test("resolving the mounted conversation navigates to the record", () => {
  const { go, suggestion, zoom, editor } = setup();
  zoom.setComposerTarget({ thread: suggestion.handle, replyTo: null, answering: null });
  document.querySelector<HTMLButtonElement>(".zoom-composer-more")!.click();
  document.querySelector<HTMLButtonElement>('.zoom-composer-menu [data-act="resolve"]')!.click();
  expect(readThreads(editor.doc)[0]!.resolved).toBe(true);
  expect(go).toHaveBeenCalledWith({ kind: "document" });
});

for (const legacy of [false, true]) test(`row 121: cards show the attached answer (note=${legacy})`, () => {
  const { host, page, suggestion } = setup(false, true, legacy);
  expect([...host.querySelectorAll(".zoom-suggestion-reason")].map(n => n.textContent))
    .toEqual(legacy ? ["First note", "Second note"] : ["One considered answer", "One considered answer"]);
  page.show(suggestion.handle);
  expect(host.querySelector(".zoom-decision .zoom-suggestion-reason")?.textContent)
    .toBe(legacy ? "First note" : "One considered answer");
});

test("row 121: no conversation leaves the card unchanged", () => {
  const { host } = setup();
  const card = host.querySelector(".zoom-decision")!;
  expect(card.querySelector(".zoom-suggestion-reason")).toBeNull();
  expect([...card.children].map(n => n.tagName)).toEqual(["P", "BLOCKQUOTE", "BUTTON", "BUTTON", "P"]);
  expect(card.textContent).toBe("suggested by julianoldnew wordingAcceptReject");
});

test("editing pending prose makes the card stale, Accept refuses verbatim without a write, and Reject remains available", () => {
  const { editor, editorHost, host, alloc, dispatch, onRefusal, page } = setup();
  editor.dispatchRoot([spliceAt(editor.doc, 2, 0, [text(alloc.alloc(1)[0]!, "X")])]);
  page.refresh();
  expect(editorHost.querySelector('[contenteditable="false"]')).toBeNull();
  expect(host.querySelector(".zoom-suggestion-stale")?.textContent)
    .toBe("Stale — the wording has changed since this was suggested. Reject it or request a new suggestion.");
  dispatch.mockClear();
  const before = editor.doc;
  host.querySelector<HTMLButtonElement>(".zoom-decision-accept")!.click();
  const refusal = "accept: this proposal is stale — the wording has changed since it was suggested. Reject it or request a new suggestion. Nothing was written.";
  expect(host.querySelector('[role="alert"]')?.textContent).toBe(refusal);
  expect(onRefusal).toHaveBeenLastCalledWith(refusal);
  expect(editor.doc).toBe(before);
  expect(dispatch).not.toHaveBeenCalled();
  host.querySelector<HTMLButtonElement>(".zoom-decision-reject")!.click();
  expect(materialize(editor.doc).slice(1)).toBe("oXld wording");
  expect(document.querySelector(".zoom-suggestion-mark")).toBeNull();
  expect(editorHost.querySelector("[data-open-suggestion]")).toBeNull();
});
