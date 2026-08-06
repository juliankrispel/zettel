// @vitest-environment jsdom
import { test, expect } from "vitest";
import { doc, marker, pid, text } from "@zettel/model";
import { mountConversation } from "./boot.ts";
import { remoteSelectionDecorations, selectionFrame, type RemoteSelection } from "./selection-presence.ts";

test("mountConversation repaints remote selection decorations on editor.refresh without a txn", () => {
  const editorHost = document.createElement("div");
  const railEl = document.createElement("aside");
  document.body.append(editorHost, railEl);
  const d = doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), "hello"));
  let selections: readonly RemoteSelection[] = [];
  const ed = mountConversation({
    agent: "julian",
    doc: d,
    editorHost,
    railEl,
    extraDecorations: (doc) => remoteSelectionDecorations(doc, selections, "julian"),
  });

  try {
    expect(editorHost.querySelector(".remote-selection")).toBeNull();
    let commits = 0;
    ed.onCommit(() => { commits++; });

    selections = [{ seat: "cc/peer", ...selectionFrame(d, 2, 5), since: 1 }];
    ed.refresh();

    expect(editorHost.querySelector(".remote-selection")?.textContent).toBe("ell");
    expect(commits, "presence repaint must not produce a local transaction").toBe(0);
  } finally {
    ed.destroy();
    editorHost.remove();
    railEl.remove();
  }
});
