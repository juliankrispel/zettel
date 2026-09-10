// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { createEditor } from "@zettel/editor";
import { applyOp, createAllocator, doc, marker, materialize, pid, text } from "@zettel/model";
import { buildSuggestion, readThreads } from "@zettel/marginalia";
import { registerCommentIsland } from "@zettel/island-comment";
import { mountPassageHeader } from "../passage-header.ts";
import { mountConversationPage } from "./mount.ts";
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
  const editor = createEditor({ agent: alloc.agent, alloc, doc: base }).mount(editorHost);
  const suggestion = buildSuggestion(editor.doc, editor.agent, alloc, 1, 12, "new wording");
  editor.dispatchRoot(suggestion.txn.ops);
  const dispatch = vi.spyOn(editor, "dispatchRoot");
  const host = document.body.appendChild(document.createElement("div"));
  const header = mountPassageHeader(document.body.appendChild(document.createElement("div")));
  const element = () => document.body.appendChild(document.createElement("div"));
  element().id = "zoom-sidebar";
  const onRefusal = vi.fn();
  const zoom = withZoomPage(() => () => editor, {
    topbarHost: element(), footHost: element(), composerHost: element(), backHost: element(), footRowHost: element(),
    seat: editor.agent, title: () => "Test", go: () => {}, up: () => {}, openTrail: () => {},
    onCommit: () => page.refresh(),
  });
  const page = mountConversationPage({ host, header, doc: () => editor.doc, files: () => [], self: editor.agent,
    open: () => {}, answered: () => {}, decide: (handle, verb) => zoom.decide(handle, verb),
  });
  zoom.mount({ agent: editor.agent, alloc, shelf: () => null })(editor.doc, editorHost,
    { onCommit: () => {}, onPassageArrival: () => {}, onRefusal });
  cleanup.push(() => { zoom.destroy(); page.destroy(); header.destroy(); editor.destroy(); });
  page.show(suggestion.handle);
  return { editor, host, dispatch, onRefusal };
};

test("pending wording has a quoted diff and Accept/Reject; Accept applies it and collapses the decision", () => {
  const { editor, host, dispatch } = setup();
  expect(document.querySelector('[role="region"]')?.getAttribute("aria-label")).toBe("old wording");
  expect(host.querySelector("blockquote del")?.textContent).toBe("old wording");
  expect(host.querySelector("blockquote ins")?.textContent).toBe("new wording");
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
