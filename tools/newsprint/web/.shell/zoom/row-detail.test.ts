// @vitest-environment jsdom
// The float a marked row speaks through. Owner ruling, 2026-09-22: it floats rather than expanding
// the row, because a list that grows under the pointer is a list that moves while it is read.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mountRowDetail } from "./row-detail.ts";
import { POPOVER_HOVER_DELAY_MS, POPOVER_LEAVE_GRACE_MS } from "../../floating-toolbar.tsx";

const shelf = () => {
  document.body.innerHTML = `<nav id="host">
    <button class="zoom-doc-row" data-record="release-notes" data-mark="changed">Release notes
      <span class="zoom-doc-said">alex changed this · 8m ago</span></button>
    <button class="zoom-doc-row" data-record="nik-demo" data-mark="new">Nik demo
      <span class="zoom-doc-said">nik created this · 2m ago</span></button>
    <button class="zoom-doc-row" data-record="quiet">Quiet record</button>
  </nav>`;
  return document.getElementById("host")!;
};
const float = () => document.querySelector<HTMLElement>(".zoom-row-detail")!;
const rowFor = (record: string) => document.querySelector<HTMLElement>(`[data-record="${record}"]`)!;
const reach = (record: string) => rowFor(record)
  .dispatchEvent(new FocusEvent("focusin", { bubbles: true }));

describe("the row's float", () => {
  beforeEach(() => { vi.useFakeTimers(); });

  it("says nothing until a row is reached", () => {
    mountRowDetail(shelf(), { onShowChanges: () => {}, onDismiss: () => {} });
    expect(float().hidden).toBe(true);
  });

  it("carries the row's own sentence, and both acts for a changed record", () => {
    mountRowDetail(shelf(), { onShowChanges: () => {}, onDismiss: () => {} });

    reach("release-notes");

    expect(float().hidden).toBe(false);
    expect(float().textContent).toContain("alex changed this · 8m ago");
    expect(float().querySelector<HTMLElement>(".zoom-doc-show-changes")!.hidden).toBe(false);
    expect(float().querySelector<HTMLElement>(".zoom-doc-dismiss")!.hidden).toBe(false);
  });

  it("offers no walk for a record that is merely new", () => {
    mountRowDetail(shelf(), { onShowChanges: () => {}, onDismiss: () => {} });

    reach("nik-demo");

    expect(float().querySelector<HTMLElement>(".zoom-doc-show-changes")!.hidden).toBe(true);
    expect(float().querySelector<HTMLElement>(".zoom-doc-dismiss")!.hidden).toBe(false);
  });

  it("stays silent on a row with nothing to say", () => {
    mountRowDetail(shelf(), { onShowChanges: () => {}, onDismiss: () => {} });

    reach("quiet");

    expect(float().hidden).toBe(true);
  });

  it("names the record it would act on, for a reader who cannot see which row is lit", () => {
    mountRowDetail(shelf(), { onShowChanges: () => {}, onDismiss: () => {} });

    reach("release-notes");

    expect(float().querySelector(".zoom-doc-dismiss")!.getAttribute("aria-label"))
      .toBe("Dismiss changes in release-notes");
  });

  it("acts on the row it is speaking for, and closes as it does", () => {
    const asked: string[] = [];
    mountRowDetail(shelf(), {
      onShowChanges: (name) => asked.push(`show:${name}`),
      onDismiss: (name) => asked.push(`dismiss:${name}`),
    });

    reach("release-notes");
    float().querySelector<HTMLButtonElement>(".zoom-doc-show-changes")!.click();
    reach("nik-demo");
    float().querySelector<HTMLButtonElement>(".zoom-doc-dismiss")!.click();

    expect(asked).toEqual(["show:release-notes", "dismiss:nik-demo"]);
    expect(float().hidden).toBe(true);
  });

  // A POINTER PASSING THROUGH IS NOT A READER STOPPING: dragging down the shelf must not fire a
  // float per row on the way past.
  it("waits for the pointer to rest before speaking", () => {
    const host = shelf();
    mountRowDetail(host, { onShowChanges: () => {}, onDismiss: () => {} });

    rowFor("release-notes").dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    vi.advanceTimersByTime(POPOVER_HOVER_DELAY_MS - 1);
    expect(float().hidden).toBe(true);

    vi.advanceTimersByTime(1);
    expect(float().hidden).toBe(false);
  });

  // THE DEFECT THE OWNER MET ON SCREEN (2026-09-22): the float went the instant the pointer left
  // the row, so the gap between shelf and float could not be crossed and its buttons could not be
  // clicked. The grace is the time that crossing takes.
  it("survives the pointer's trip from the row to the float", () => {
    const host = shelf();
    mountRowDetail(host, { onShowChanges: () => {}, onDismiss: () => {} });
    reach("release-notes");

    rowFor("release-notes").dispatchEvent(new MouseEvent("mouseout", { bubbles: true }));
    vi.advanceTimersByTime(POPOVER_LEAVE_GRACE_MS - 40);
    expect(float().hidden).toBe(false);

    float().dispatchEvent(new MouseEvent("mouseenter"));
    vi.advanceTimersByTime(5_000);
    expect(float().hidden).toBe(false);
  });

  it("goes once the pointer is gone for good", () => {
    const host = shelf();
    mountRowDetail(host, { onShowChanges: () => {}, onDismiss: () => {} });
    reach("release-notes");

    rowFor("release-notes").dispatchEvent(new MouseEvent("mouseout", { bubbles: true }));
    vi.advanceTimersByTime(POPOVER_LEAVE_GRACE_MS);

    expect(float().hidden).toBe(true);
  });

  it("goes away on Escape, and leaves the shelf where it was", () => {
    mountRowDetail(shelf(), { onShowChanges: () => {}, onDismiss: () => {} });
    reach("release-notes");

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));

    expect(float().hidden).toBe(true);
    expect(document.querySelectorAll(".zoom-doc-row")).toHaveLength(3);
  });

  it("takes its float with it when the shelf goes", () => {
    const detail = mountRowDetail(shelf(), { onShowChanges: () => {}, onDismiss: () => {} });

    detail.destroy();

    expect(document.querySelector(".zoom-row-detail")).toBeNull();
  });
});
