// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { mountDesktopRename, moveReaderNames } from "./desktop-host.ts";
import { createLevelRouter } from "./zoom/levels.ts";

const cleanup: (() => void)[] = [];
afterEach(() => {
  cleanup.splice(0).forEach((fn) => fn());
  localStorage.clear(); sessionStorage.clear();
  delete document.documentElement.dataset["host"];
  document.body.inert = false;
  history.replaceState(null, "", "/");
});

test("native rename saves the current offset, migrates all levels and last selection, then opens the new address", () => {
  document.documentElement.dataset["host"] = "desktop";
  history.replaceState(null, "", "/insulin/zoom/#c/thread");
  localStorage.setItem("newsprint:last-record", "insulin");
  sessionStorage.setItem("zoom:offset:/insulin/zoom/ #", "50");
  sessionStorage.setItem("zoom:offset:/other/zoom/ #", "99");
  const router = createLevelRouter({ win: window, render: () => {}, scrollTop: () => 321, scrollTo: () => {} });
  cleanup.push(() => router.destroy());
  const navigate = vi.fn();
  cleanup.push(mountDesktopRename(window, () => true, navigate));
  const detail = { ready: false };
  window.dispatchEvent(new CustomEvent("colophon:prepare-rename", { detail, cancelable: true }));
  expect(detail.ready).toBe(true);
  expect(document.body.inert).toBe(true);
  window.dispatchEvent(new CustomEvent("colophon:renamed", { detail: { changes: [["insulin", "insulin study"]], url: "/insulin%20study/zoom/#c/thread" } }));
  expect(navigate).toHaveBeenCalledWith("/insulin%20study/zoom/#c/thread");
  expect(localStorage.getItem("newsprint:last-record")).toBe("insulin study");
  expect(sessionStorage.getItem("zoom:offset:/insulin%20study/zoom/ #c/thread")).toBe("321");
  expect(sessionStorage.getItem("zoom:offset:/insulin%20study/zoom/ #")).toBe("50");
  expect(sessionStorage.getItem("zoom:offset:/insulin/zoom/ #c/thread")).toBeNull();
  expect(sessionStorage.getItem("zoom:offset:/other/zoom/ #")).toBe("99");
});

test("pending edits, draft vetoes, and a browser page cannot acknowledge a native departure", () => {
  const detail = { ready: false };
  const ask = () => window.dispatchEvent(new CustomEvent("colophon:prepare-rename", { detail, cancelable: true }));
  cleanup.push(mountDesktopRename(window, () => true));
  ask(); expect(detail.ready).toBe(false);
  document.documentElement.dataset["host"] = "desktop";
  let ready = false;
  const veto = (event: Event) => event.preventDefault();
  window.addEventListener("colophon:prepare-rename", veto);
  cleanup.push(() => window.removeEventListener("colophon:prepare-rename", veto));
  cleanup.push(mountDesktopRename(window, () => ready));
  ask(); expect(detail.ready).toBe(false);
  ready = true;
  ask(); expect(detail.ready).toBe(false);
  expect(document.body.inert).toBe(false);
});

test("state moves read all old keys first and tolerate unavailable storage", () => {
  sessionStorage.setItem("zoom:offset:/a/zoom/ #", "1");
  sessionStorage.setItem("zoom:offset:/b/zoom/ #", "2");
  moveReaderNames(localStorage, sessionStorage, [["a", "b"], ["b", "c"]]);
  expect(sessionStorage.getItem("zoom:offset:/b/zoom/ #")).toBe("1");
  expect(sessionStorage.getItem("zoom:offset:/c/zoom/ #")).toBe("2");
  const refused = new Proxy({} as Storage, { get() { throw new Error("storage unavailable"); } });
  expect(() => moveReaderNames(refused, refused, [["a", "b"]])).not.toThrow();
});
