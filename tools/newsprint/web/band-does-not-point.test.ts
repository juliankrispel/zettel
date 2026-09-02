// @vitest-environment jsdom
// REPRO for "scrolling to the top of the shelf jumps back to the middle".
import { describe, expect, test } from "vitest";
import { documentsPaneHost, renderDocumentsPane, type DocumentsPaneState } from "./documents-pane.tsx";
import type { ShelfDocument } from "./documents.ts";

const docs: readonly ShelfDocument[] = Array.from({ length: 20 }, (_, i) => ({
  name: `rec-${String(i).padStart(2, "0")}`, path: `/r/rec-${i}.zettel`, root: "/r",
}));
// rec-12 is owed, so it appears BOTH in the band (top) and in the list (middle).
const states = [{ record: "rec-12", waiting: true,
  reason: { rule: "owed", count: 1, counterpart: "advisor/claude", others: 0 } }];

describe("the band must not drive the list's scroll", () => {
  test("hovering the BAND's copy does not scroll the LIST's copy into view", async () => {
    const scrolled: string[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      const row = this as HTMLElement;
      scrolled.push(`${row.dataset["documentName"]}${row.closest(".documents-band") ? "(band)" : "(list)"}`);
    } as never;

    const left = document.createElement("div"); left.id = "contents"; document.body.append(left);
    const host = documentsPaneHost(left);
    const state: DocumentsPaneState = {
      docs, current: null, loading: false, groups: [], unreadable: [], states,
    } as DocumentsPaneState;
    renderDocumentsPane(host, state);
    await new Promise((r) => setTimeout(r, 50)); // let the mount effect fully settle
    // THE BAND FOLDS (spec 2026-09-02 §2.3): its rows are drawn only once the fold is opened.
    host.querySelector<HTMLButtonElement>(".documents-band-fold")!.click();
    await new Promise((r) => setTimeout(r, 50));
    scrolled.length = 0;

    const bandRow = host.querySelector<HTMLElement>('.documents-band .documents-row[data-document-name="rec-12"]');
    expect(bandRow, "the band should hold rec-12").not.toBeNull();

    // Scrolling to the top drags the cursor across the band: mouseenter on a band row.
    bandRow!.dispatchEvent(new MouseEvent("mouseenter", { bubbles: false }));
    await new Promise((r) => setTimeout(r, 50));

    console.log("SCROLLED AFTER HOVERING THE BAND:", JSON.stringify(scrolled));
    // Pointing at a row that is ALREADY at the top must not yank the list to that record's
    // position in the middle. That is the reported bug.
    expect(scrolled).toEqual([]);
  });

  // THE CONTROL. The fix must not deaden the listbox's own hover model — a list row still
  // points, which is what keeps mouse and keyboard agreeing about the caret.
  test("hovering a LIST row still moves the caret", async () => {
    const left = document.createElement("div"); left.id = "contents"; document.body.append(left);
    const host = documentsPaneHost(left);
    renderDocumentsPane(host, { docs, current: null, loading: false, groups: [], unreadable: [], states } as DocumentsPaneState);
    await new Promise((r) => setTimeout(r, 50));
    const listRow = host.querySelector<HTMLElement>('#documents-results .documents-row[data-document-name="rec-07"]');
    expect(listRow).not.toBeNull();
    listRow!.dispatchEvent(new MouseEvent("mouseenter", { bubbles: false }));
    await new Promise((r) => setTimeout(r, 50));
    const active = host.querySelectorAll("#documents-results .documents-row.is-active");
    expect(active).toHaveLength(1);
    expect((active[0] as HTMLElement).dataset["documentName"]).toBe("rec-07");
  });
});
