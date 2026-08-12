// @vitest-environment jsdom
// tools/newsprint/web/marginalia-group-persists.test.ts
//
// FINDING 1 (final whole-branch review, M2). `renderMarginalia` (marginalia.ts) did
// `railEl.replaceChildren()` on every paint and built a fresh `<details>` that was never
// `open` -- so a reader who expanded the resolved/orphaned group and then clicked one of
// its own entries (which calls `onOpen` -> `paint()`, boot.ts) watched the group snap shut
// behind them, and a peer's txn arriving through `applyExternal` (which also repaints) did
// the same. The owner ruled the group EXPANDS precisely because a count that cannot be
// opened is dishonest; a group that collapses under the reader's OWN click is that same
// door swinging shut. This file proves both trigger cases stay open across a repaint.
import { test, expect } from "vitest";
import { doc, marker, pid, text, serialize } from "@zettel/model";
import { Client } from "../../collab-proto/src/client-core.ts";
import { txnFromJson, txnOf } from "../../collab-proto/src/txn-io.ts";
import { mountConversation } from "./boot.ts";
import { renderMarginalia } from "./marginalia.ts";

const PROSE = "Zettel is a rich text editing framework that is different.";

// Two threads, BOTH behind the group line -- resolved (so a click inside the group is
// meaningful) plus a second thread whose own resolve is the "peer txn" for the other case.
const twoResolved = () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const c = new Client("julian", base);
  const first = c.comment(1 + PROSE.indexOf("rich"), 1 + PROSE.indexOf("rich") + 4, 1_785_000_000_000).handle;
  c.resolve(first, 1_785_000_000_001);
  const second = c.comment(1, 7, 1_785_000_000_002).handle;
  c.resolve(second, 1_785_000_000_003);
  return { c, first, second };
};

const mountedPair = (): { editorHost: HTMLElement; railEl: HTMLElement } => {
  const editorHost = document.createElement("div");
  const railEl = document.createElement("aside");
  document.body.append(editorHost, railEl);
  return { editorHost, railEl };
};

test("the group stays expanded after the reader clicks an entry inside it", () => {
  const { c, first } = twoResolved();
  const { editorHost, railEl } = mountedPair();
  const opened: string[] = [];
  const ed = mountConversation({ agent: "julian", doc: c.doc, editorHost, railEl, onOpen: (h) => opened.push(h) });
  try {
    const details = railEl.querySelector("details.rail-group") as HTMLDetailsElement;
    expect(details, "the group renders").toBeTruthy();
    details.open = true;

    (details.querySelector(".rail-card") as HTMLElement).click();

    expect(opened, "the click reached onOpen").toEqual([first]);
    const afterClick = railEl.querySelector("details.rail-group") as HTMLDetailsElement;
    expect(afterClick.open, "the group stays expanded after a reader clicks an entry in it").toBe(true);
  } finally {
    ed.destroy();
    editorHost.remove();
    railEl.remove();
  }
});

test("the group stays expanded across a peer's txn arriving mid-open", () => {
  const { c, second } = twoResolved();
  const { editorHost, railEl } = mountedPair();
  const ed = mountConversation({ agent: "julian", doc: c.doc, editorHost, railEl });
  try {
    const details = railEl.querySelector("details.rail-group") as HTMLDetailsElement;
    details.open = true;

    // A peer's own reply lands through applyExternal, exactly as main.ts's refresh() applies
    // one -- this repaints the rail (boot.ts's editor.subscribe(paint)) with no reader action.
    const replyFile = c.replyMarkdown(second, "a reply from a peer", 1_785_000_000_004);
    ed.applyExternal(txnOf(txnFromJson(replyFile.json)));

    const afterPeerTxn = railEl.querySelector("details.rail-group") as HTMLDetailsElement;
    expect(afterPeerTxn.open, "the group stays expanded across a peer transaction").toBe(true);
  } finally {
    ed.destroy();
    editorHost.remove();
    railEl.remove();
  }
});

test("body typing does not rebuild the resolved/orphaned group list", () => {
  const { c } = twoResolved();
  const { editorHost, railEl } = mountedPair();
  const opened: string[] = [];
  renderMarginalia({ doc: c.doc, railEl, editorEl: editorHost, activeHandle: null, onOpen: () => { opened.push("before"); } });
  const details = railEl.querySelector("details.rail-group") as HTMLDetailsElement;
  details.open = true;
  const firstEntry = details.querySelector(".rail-card");

  c.insertText(c.positionCount() - 1, "!", 1_785_000_000_004);
  renderMarginalia({ doc: c.doc, railEl, editorEl: editorHost, activeHandle: null, onOpen: () => { opened.push("after"); } });

  const afterTyping = railEl.querySelector("details.rail-group") as HTMLDetailsElement;
  expect(afterTyping).toBe(details);
  expect(afterTyping.querySelector(".rail-card")).toBe(firstEntry);
  expect(afterTyping.open).toBe(true);
  (afterTyping.querySelector(".rail-card") as HTMLElement).click();
  expect(opened).toEqual(["after"]);
  editorHost.remove();
  railEl.remove();
});
