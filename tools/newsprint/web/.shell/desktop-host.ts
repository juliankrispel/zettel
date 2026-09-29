import { showRenameDialog } from "./rename-dialog.ts";
import { mountFindInPage } from "./find-in-page.ts";
import { showTrashDialog } from "./trash-dialog.ts";

/** The native app supplies data-host before the page mounts; browsers have no desktop chrome. */
export const mountDesktopTitlebar = (topbar: HTMLElement, sidebar: HTMLElement): void => {
  const doc = topbar.ownerDocument;
  if (doc.documentElement.dataset["host"] !== "desktop") return;
  // Tauri's deep regions exclude buttons, links and other interactive descendants.
  topbar.setAttribute("data-tauri-drag-region", "deep");
  const band = doc.createElement("div");
  band.className = "zoom-sidebar-titlebar";
  band.setAttribute("data-tauri-drag-region", "deep");
  sidebar.prepend(band);
};

/** Reader state moves once, alongside the native folder move. These pairs are a receipt from
 * one shelf reading to the next, never an alias registry and never written into a record. */
export const moveReaderNames = (
  local: Storage, session: Storage, changes: readonly (readonly [string, string])[],
): void => {
  const path = (name: string): string => `/${name.split("/").filter(Boolean).map(encodeURIComponent).join("/")}/zoom/`;
  try {
    const previous = local.getItem("newsprint:last-record");
    const next = changes.find(([old]) => old === previous)?.[1];
    if (next !== undefined) local.setItem("newsprint:last-record", next);
  } catch { /* Reader conveniences have the same storage fallback as the level router. */ }
  try {
    // Read everything before writing: a collision becoming shorter can reuse another old key.
    const moves: { old: string; next: string; value: string }[] = [];
    for (let i = 0; i < session.length; i++) {
      const key = session.key(i)!;
      for (const [old, next] of changes) {
        const prefix = `zoom:offset:${path(old)} `;
        if (key.startsWith(prefix)) moves.push({ old: key, next: `zoom:offset:${path(next)} ${key.slice(prefix.length)}`, value: session.getItem(key)! });
      }
    }
    for (const move of moves) session.removeItem(move.old);
    for (const move of moves) session.setItem(move.next, move.value);
  } catch { /* A denied storage must not strand a successfully renamed record. */ }
};

/** Native-to-page notifications carry no filesystem authority. Only the native menu can move
 * a folder; this hook merely refuses departure while edits are unlanded and carries UI state. */
export const mountDesktopRename = (win: Window, ready: () => boolean, navigate = (url: string) => win.location.replace(url)): (() => void) => {
  if (win.document.documentElement.dataset["host"] !== "desktop") return () => {};
  const stopFind = mountFindInPage(win);
  const prepare = (event: Event): void => {
    const detail = (event as CustomEvent<{ ready: boolean }>).detail;
    detail.ready = !event.defaultPrevented && ready();
    if (detail.ready) win.document.body.inert = true;
  };
  const renamed = (event: Event): void => {
    const { changes, url } = (event as CustomEvent<{ changes: [string, string][]; url: string }>).detail;
    try { moveReaderNames(win.localStorage, win.sessionStorage, changes); } catch { /* Storage access itself can throw. */ }
    navigate(url);
    win.document.body.inert = false;
  };
  /**
   * A FROZEN PAGE SAYS WHY IT IS FROZEN.
   *
   * When a rename fails after the folder has moved, the native side deliberately leaves this page
   * inert: its queued writes would still name a retired address. That is right, and until
   * 2026-09-13 it was also INVISIBLE — the page simply stopped accepting input, and Julian
   * reported "I can't edit anything" with nothing on screen to tell him why or what to do. An app
   * that freezes without explanation is indistinguishable from a broken one.
   *
   * The banner is deliberately OUTSIDE `document.body`: body is what was made inert, and a notice
   * inside it would be unreadable by assistive technology and unclickable by anyone.
   */
  const frozen = (event: Event): void => {
    const { reason, remedy } = (event as CustomEvent<{ reason: string; remedy: string }>).detail;
    const page = win.document;
    page.getElementById("colophon-frozen")?.remove();
    const banner = page.createElement("div");
    banner.id = "colophon-frozen";
    banner.className = "colophon-frozen";
    banner.setAttribute("role", "alert");
    const said = page.createElement("p");
    said.className = "colophon-frozen-reason";
    said.textContent = reason;
    const next = page.createElement("p");
    next.className = "colophon-frozen-remedy";
    next.textContent = remedy;
    banner.append(said, next);
    page.documentElement.append(banner);
  };
  const showRename = () => desktopRename(win)?.();
  win.addEventListener("colophon:show-rename", showRename);
  win.addEventListener("colophon:prepare-rename", prepare);
  win.addEventListener("colophon:renamed", renamed);
  win.addEventListener("colophon:frozen", frozen);
  return () => {
    stopFind();
    win.removeEventListener("colophon:show-rename", showRename);
    win.removeEventListener("colophon:prepare-rename", prepare);
    win.removeEventListener("colophon:renamed", renamed);
    win.removeEventListener("colophon:frozen", frozen);
  };
};

/** The page collects a name; the native bridge keeps filesystem authority. */
export const desktopRename = (win: Window): (() => void) | null => {
  if (win.document.documentElement.dataset["host"] !== "desktop") return null;
  const bridge = (win as { __TAURI__?: { core?: { invoke?: (cmd: string, args: unknown) => Promise<unknown> } } }).__TAURI__;
  if (typeof bridge?.core?.invoke !== "function") return null;
  return () => showRenameDialog(win, (name, confirmed) => bridge.core!.invoke!("request_rename", { name, confirmed }));
};
export const desktopTrash = (win: Window): (() => void) | null => {
  if (win.document.documentElement.dataset["host"] !== "desktop") return null;
  const bridge = (win as { __TAURI__?: { core?: { invoke?: (cmd: string, args: unknown) => Promise<unknown> } } }).__TAURI__;
  if (typeof bridge?.core?.invoke !== "function") return null;
  return () => showTrashDialog(win, confirmed => bridge.core!.invoke!("request_trash", { confirmed }));
};
/*
 * `desktopHire` STOOD HERE UNTIL 2026-09-28 (board row 180). It asked the native shell for
 * `request_hire`, which wrote a runner entry so that a mention could spawn a process under it. The
 * runner is retired and the Tauri command went with it (`apps/desktop/src/main.rs`), so the bridge
 * call could only ever have answered "unknown command". Bringing an agent is now the `@` menu's own
 * door: it names a seat and hands the person instructions for a session of their own.
 */
