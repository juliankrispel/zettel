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
  win.addEventListener("colophon:prepare-rename", prepare);
  win.addEventListener("colophon:renamed", renamed);
  win.addEventListener("colophon:frozen", frozen);
  return () => {
    stopFind();
    win.removeEventListener("colophon:prepare-rename", prepare);
    win.removeEventListener("colophon:renamed", renamed);
    win.removeEventListener("colophon:frozen", frozen);
  };
};

/**
 * Ask the desktop app to open its native rename sheet, or `null` where there is no app to ask.
 *
 * NULL RATHER THAN A NO-OP. A browser has no native door and no honest way to move a folder, so
 * the caller gets to SAY so — the record menu draws the act disabled and explains why. A function
 * that silently did nothing would leave a control that looks live and is not.
 *
 * The native process validates the command and staffs the named seat. An explicit seat
 * preserves an existing identity; omitting it retains ordinary name-based hiring.
 */
export const desktopRename = (win: Window): (() => void) | null => desktopRecordAct(win, "request_rename");
export const desktopTrash = (win: Window): (() => void) | null => {
  if (win.document.documentElement.dataset["host"] !== "desktop") return null;
  const bridge = (win as { __TAURI__?: { core?: { invoke?: (cmd: string, args: unknown) => Promise<unknown> } } }).__TAURI__;
  if (typeof bridge?.core?.invoke !== "function") return null;
  return () => showTrashDialog(win, confirmed => bridge.core!.invoke!("request_trash", { confirmed }));
};
const desktopRecordAct = (win: Window, command: string): (() => void) | null => {
  if (win.document.documentElement.dataset["host"] !== "desktop") return null;
  const bridge = (win as { __TAURI__?: { core?: { invoke?: (cmd: string) => unknown } } }).__TAURI__;
  const invoke = bridge?.core?.invoke;
  if (typeof invoke !== "function") return null;
  return () => { void invoke.call(bridge!.core, command); };
};

/**
 * The native hire door, or null in a browser.
 *
 * NULL RATHER THAN A NO-OP, for the same reason `desktopRename` answers null: a browser has no
 * trusted door, and a control that looks live and does nothing is worse than one that says why it
 * cannot act. The staff page draws the act disabled and points to the app.
 *
 * WHAT CROSSES THE BRIDGE: the name and the runner — the ASKING, never the act. That is row 147's
 * ruling applied to hiring: "the sheet is required only for the MOVE, never for the ASKING", after
 * the owner asked for controls "entirely in app" that "don't feel disjointed". It does not weaken
 * row 130's law, which is about EXECUTING a command line against a person's files: the command
 * line a hired staff runs is composed by the CLI from a fixed template and is never passed in
 * from here. Naming a colleague is not naming an executable.
 */
export const desktopHire = (win: Window): ((name: string, runner: string, command?: string, seat?: string) => void) | null => {
  if (win.document.documentElement.dataset["host"] !== "desktop") return null;
  const bridge = (win as { __TAURI__?: { core?: { invoke?: (cmd: string, args?: unknown) => unknown } } }).__TAURI__;
  const invoke = bridge?.core?.invoke;
  if (typeof invoke !== "function") return null;
  // The CLI validates the supplied command name before creating the runner.
  return (name: string, runner: string, command?: string, seat?: string) => {
    void invoke.call(bridge!.core, "request_hire", { name, runner, ...(command === undefined ? {} : { command }), ...(seat === undefined ? {} : { seat }) });
  };
};
