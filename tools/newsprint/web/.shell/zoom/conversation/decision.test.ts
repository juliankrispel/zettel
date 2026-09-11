// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { createEditor } from "@zettel/editor";
import { applyOp, createAllocator, doc, marker, materialize, pid, text, spliceAt } from "@zettel/model";
import { buildSuggestion, readThreads } from "@zettel/marginalia";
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
const setup = (stamped = false) => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify([]))));
  const alloc = createAllocator(stamped ? "cc/decider" : "julian", 100);
  let base = doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), "old wording"));
  if (stamped) {
    const ids = Array.from({ length: 11 }, (_, i) => pid("julian", i + 1));
    base = applyOp(applyOp(base, { op: "splice", deleteIds: ids, livenessId: pid("julian", 50) }),
      { op: "splice", deleteIds: [], reviveIds: ids, livenessId: pid("julian", 51) });
  }
  const editorHost = document.body.appendChild(document.createElement("div"));
  const editor = createEditor({ agent: alloc.agent, alloc, doc: base,
    decorations: doc => [...decorationsFor(doc), ...suggestionDecorations(doc)] }).mount(editorHost);
  const suggestion = buildSuggestion(editor.doc, editor.agent, alloc, 1, 12, "new wording");
  editor.dispatchRoot(suggestion.txn.ops);
  const dispatch = vi.spyOn(editor, "dispatchRoot");
  const host = document.body.appendChild(document.createElement("div"));
  const header = mountPassageHeader(document.body.appendChild(document.createElement("div")));
  const element = () => document.body.appendChild(document.createElement("div"));
  element().id = "zoom-sidebar";
  const onRefusal = vi.fn();
  const go = vi.fn();
  const createMount = vi.fn((_session: EditorMountSession) => () => editor);
  const zoom = withZoomPage(createMount, {
    topbarHost: element(), footHost: element(), composerHost: element(), backHost: element(), footRowHost: element(),
    seat: editor.agent, title: () => "Test", go, up: () => {}, openTrail: () => {},
    onCommit: () => page.refresh(),
  });
  const page = mountConversationPage({ host, header, doc: () => editor.doc, files: () => [], self: editor.agent,
    open: () => {}, answered: () => {}, decide: (handle, verb) => zoom.decide(handle, verb),
  });
  zoom.mount({ agent: editor.agent, alloc, shelf: () => null,
    extraDecorations: () => [{ from: 1, to: 2, className: "existing" }] })(editor.doc, editorHost,
    { onCommit: () => {}, onPassageArrival: () => {}, onRefusal });
  cleanup.push(() => { zoom.destroy(); page.destroy(); header.destroy(); editor.destroy(); });
  page.show(suggestion.handle);
  return { editor, editorHost, host, dispatch, onRefusal, go, suggestion, alloc, createMount };
};

test("pending wording has a quoted diff and Accept/Reject; Accept applies it and collapses the decision", () => {
  const { editor, host, dispatch } = setup();
  expect(document.querySelector('[role="region"]')?.getAttribute("aria-label")).toBe("old wording");
  expect(host.querySelector("blockquote del")?.textContent).toBe("old");
  expect(host.querySelector("blockquote ins")?.textContent).toBe("new");
  expect([...host.querySelectorAll(".zoom-decision button")].map((b) => b.textContent)).toEqual(["Accept", "Reject"]);
  host.querySelector<HTMLButtonElement>(".zoom-decision-accept")!.click();
  expect(dispatch).toHaveBeenCalledTimes(1);
  expect(materialize(editor.doc).slice(1)).toBe("new wording");
  expect(readThreads(editor.doc)[0]!.proposal?.status).toBe("accepted");
  expect(host.querySelector(".zoom-decision")?.textContent).toBe("suggested wording · accepted by julian");
  expect(host.querySelector(".zoom-decision button")).toBeNull();
  expect(host.querySelector(".zoom-decision blockquote")).toBeNull();
});


test("Reject keeps the original and collapses to the deciding seat's faint line", () => {
  const { editor, host, dispatch } = setup();
  host.querySelector<HTMLButtonElement>(".zoom-decision-reject")!.click();
  expect(dispatch).toHaveBeenCalledTimes(1);
  expect(materialize(editor.doc).slice(1)).toBe("old wording");
  expect(host.querySelector(".zoom-decision")?.textContent).toBe("suggested wording · rejected by julian");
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


test("one quiet suggestion mark per changed block routes to its decision outside the editable text", () => {
  const { editorHost, go, suggestion } = setup();
  const mark = document.querySelector<HTMLButtonElement>("button.zoom-suggestion-mark");
  expect(mark).not.toBeNull();
  expect(editorHost.contains(mark)).toBe(false);
  expect(mark?.getAttribute("aria-label")).toBe("Suggested edit");
  mark!.click();
  expect(go).toHaveBeenCalledWith({ kind: "conversation", handle: suggestion.handle });
});

test("several suggestions on a block have one native picker naming each wording", () => {
  const { editor, alloc, go, suggestion } = setup();
  const second = buildSuggestion(editor.doc, editor.agent, alloc, 1, 4, "ancient");
  editor.dispatchRoot(second.txn.ops);
  const picker = document.querySelector<HTMLSelectElement>("select.zoom-suggestion-mark");
  expect(document.querySelectorAll(".zoom-suggestion-mark")).toHaveLength(1);
  expect(picker).not.toBeNull();
  expect([...picker!.options].map(o => o.value)).toEqual(["", suggestion.handle, second.handle]);
  expect(picker!.options[1]!.textContent).toContain("new wording");
  picker!.value = second.handle;
  picker!.dispatchEvent(new Event("change"));
  expect(go).toHaveBeenCalledWith({ kind: "conversation", handle: second.handle });
});

for (const verb of ["accept", "reject"]) test(`${verb} removes both suggestion spans and the block mark`, () => {
  const { editorHost, host } = setup();
  expect(document.querySelectorAll(".zoom-suggestion-mark")).toHaveLength(1);
  expect(editorHost.querySelectorAll(".zsuggest").length).toBeGreaterThan(0);
  host.querySelector<HTMLButtonElement>(`.zoom-decision-${verb}`)!.click();
  expect(editorHost.querySelectorAll(".zsuggest")).toHaveLength(0);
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
