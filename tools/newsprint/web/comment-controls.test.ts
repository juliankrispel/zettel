// @vitest-environment jsdom
import { expect, test, vi } from "vitest";
import { renderCommentControls } from "./comment-controls.tsx";

test("comment controls render icon buttons for sidebar and resolved comments", () => {
  const host = document.createElement("div");
  const onToggleSidebar = vi.fn();
  const onToggleResolved = vi.fn();

  renderCommentControls(host, {
    sidebarVisible: true,
    resolvedOpen: false,
    resolvedCount: 2,
    orphanedCount: 1,
    hasResolvedGroup: true,
    onToggleSidebar,
    onToggleResolved,
  });

  const buttons = host.querySelectorAll<HTMLButtonElement>("button.comment-control-button");
  expect(buttons).toHaveLength(2);
  expect(buttons[0]?.textContent).toBe("");
  expect(buttons[0]?.getAttribute("aria-label")).toBe("Hide comments sidebar");
  expect(buttons[0]?.getAttribute("aria-pressed")).toBe("true");
  expect(buttons[1]?.getAttribute("aria-label")).toBe("Show resolved comments (2 resolved, 1 orphaned)");
  expect(buttons[1]?.getAttribute("aria-pressed")).toBe("false");
  expect(buttons[1]?.disabled).toBe(false);

  buttons[0]?.click();
  buttons[1]?.click();
  expect(onToggleSidebar).toHaveBeenCalledTimes(1);
  expect(onToggleResolved).toHaveBeenCalledTimes(1);
});

test("resolved comment control disables itself when there is no group", () => {
  const host = document.createElement("div");
  const onToggleResolved = vi.fn();

  renderCommentControls(host, {
    sidebarVisible: false,
    resolvedOpen: false,
    resolvedCount: 0,
    orphanedCount: 0,
    hasResolvedGroup: false,
    onToggleSidebar: () => {},
    onToggleResolved,
  });

  const resolved = host.querySelectorAll<HTMLButtonElement>("button.comment-control-button")[1]!;
  expect(resolved.disabled).toBe(true);
  expect(resolved.getAttribute("aria-label")).toBe("No resolved comments (0 resolved, 0 orphaned)");
  resolved.click();
  expect(onToggleResolved).not.toHaveBeenCalled();
});
