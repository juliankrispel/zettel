// The sidebar shell: the toggle, the two tabs, the two views, and the settings foot.
//
// FURNITURE, NOT A LEVEL. The page already runs a two-party Escape handshake -- a selection
// float listens in the capture phase and calls preventDefault(), and a level router listens in
// the bubble phase and bails on defaultPrevented (select.ts:181-212). A third keydown listener
// here would break that silently, the same way a listener-order bug did in Z1. Collapse is
// reached by clicking the toggle button, full stop -- THIS MODULE BINDS NO KEYDOWN LISTENER.
//
// ONE BODY, ONE ACTIVE VIEW. The prose spec calls for a single `.zoom-sidebar-body` holding
// "the active view", not two containers toggled by visibility -- so switching tabs repaints the
// body in place, synchronously for the outline (contentsEntries is a DOM walk, not a fetch) and
// asynchronously for documents (which waits on the network, and must still never render an error
// sentence -- both fetches carry an `error` field rather than throwing, and this module never
// reads it).

import { documentRows, renderDocuments } from "./documents-view.ts";
import { renderOutline } from "./outline-view.ts";
import {
  readSidebarOpen, readSidebarTab, type SidebarTab, writeSidebarOpen, writeSidebarTab,
} from "./sidebar-state.ts";
import { discKindFor } from "./topbar.ts";
import { fetchDocuments } from "../../documents.ts";
import { fetchShelfState } from "../../shelf-state.ts";
import { contentsEntries } from "../../table-of-contents.ts";
import { installThemeControl } from "../../theme.ts";
import { initialOf } from "../../mention-menu.ts";

export interface Sidebar {
  /**
   * Repaint the ACTIVE view from current data -- not both. The inactive view has nothing that
   * can go stale: the outline is derived synchronously from the live editor at paint time
   * (never cached), and the documents list is re-fetched on its own next activation, so there is
   * no snapshot sitting in an inactive tab for this call to refresh.
   */
  render(): void;
  setRecord(name: string | null): void;
  setEditor(host: HTMLElement | null): void;
  isOpen(): boolean;
  toggle(): void;
  destroy(): void;
}

export interface MountSidebarOptions {
  readonly host: HTMLElement;
  readonly toggle: HTMLButtonElement;
  readonly seat: string;
  readonly origin: string;
  readonly win: Window;
  readonly openRecord: (name: string) => void;
  readonly fetch?: typeof fetch;
}

export const mountSidebar = (opts: MountSidebarOptions): Sidebar => {
  const { host, toggle: toggleButton, seat, origin, win, openRecord } = opts;
  const doFetch = opts.fetch ?? fetch;
  const doc = host.ownerDocument;

  let open = readSidebarOpen(win.localStorage, win.innerWidth);
  let tab: SidebarTab = readSidebarTab(win.localStorage);
  let record: string | null = null;
  // THE APP'S OWN CONVENTION, NOT A GUESS. index.html and main.ts both dereference `#editor` by
  // this fixed id (main.ts:29); it is the one editor host this page ever mounts. `setEditor`
  // exists for the moment a record swap tears that element down and mounts a fresh one (the same
  // seam mount.ts rebinds through) -- this is only the sensible default before that call arrives.
  let editorHost: HTMLElement | null = win.document.getElementById("editor");
  let destroyed = false;

  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className?: string): HTMLElementTagNameMap[K] => {
    const node = doc.createElement(tag);
    if (className !== undefined) node.className = className;
    return node;
  };

  // -- Tabs --------------------------------------------------------------------------------

  const tablist = el("div", "zoom-sidebar-tabs");
  tablist.setAttribute("role", "tablist");

  const docsTab = el("button", "zoom-sidebar-tab");
  docsTab.type = "button";
  docsTab.setAttribute("role", "tab");
  docsTab.textContent = "Documents";

  const outlineTab = el("button", "zoom-sidebar-tab");
  outlineTab.type = "button";
  outlineTab.setAttribute("role", "tab");
  outlineTab.textContent = "Outline";

  tablist.append(docsTab, outlineTab);

  const body = el("div", "zoom-sidebar-body");

  const applyTabSelection = (): void => {
    docsTab.setAttribute("aria-selected", tab === "documents" ? "true" : "false");
    outlineTab.setAttribute("aria-selected", tab === "outline" ? "true" : "false");
  };

  // -- Foot: theme control, seat, Staff -----------------------------------------------------

  const foot = el("footer", "zoom-sidebar-foot");

  // ADOPTED, NOT CREATED. `bootShell` mounts the real theme controller into the page's own
  // #theme-control-host (boot.ts:224) with a non-null assertion, so that element must keep
  // existing and must stay unique -- creating a second one here would leave two elements
  // sharing one id and two live controllers both driving `newsprint:theme`. `append()` MOVES a
  // node rather than copying it, so relocating it into the foot keeps the controller bootShell
  // already installed working from its new home. The `??` fallback only fires when the page
  // never had one -- this module's own unit test builds its DOM without it, and adoption must
  // degrade to creation there rather than throwing.
  const themeHost = doc.getElementById("theme-control-host") ?? el("div");
  themeHost.id = "theme-control-host";

  const seatEl = el("span", "zoom-seat");
  // Same dress as topbar.ts's discs (1JL-0/1JN-0): a self seat is always "you".
  const kind = discKindFor(seat, seat);
  const disc = el("span", `zoom-disc zoom-disc-${kind}`);
  disc.textContent = initialOf(seat);
  disc.title = seat;
  disc.setAttribute("aria-label", `You, ${seat}`);
  const seatName = el("span", "zoom-seat-name");
  seatName.textContent = seat;
  seatEl.append(disc, seatName);

  const staff = el("a", "zoom-staff");
  staff.setAttribute("href", "./staff.html");
  staff.textContent = "Staff";

  foot.append(themeHost, seatEl, staff);

  host.replaceChildren(tablist, body, foot);

  // GUARDED THE WAY boot.ts:224 ALREADY GUARDS IT. jsdom (this test's own environment, and any
  // environment without a real browser) has no `matchMedia`, and `installThemeControl` calls it
  // unconditionally when no `media` override is given -- so a page or a test that got here
  // without one must not call it at all rather than pass a fake and paper over the absence.
  const theme = typeof win.matchMedia === "function" ? installThemeControl(themeHost, { win }) : null;

  // -- Toggle --------------------------------------------------------------------------------

  const applyOpen = (): void => {
    host.hidden = !open;
    toggleButton.setAttribute("aria-expanded", open ? "true" : "false");
  };

  toggleButton.setAttribute("aria-label", "Navigation");
  const onToggle = (): void => setOpen(!open);
  toggleButton.addEventListener("click", onToggle);

  function setOpen(next: boolean): void {
    open = next;
    writeSidebarOpen(win.localStorage, open);
    applyOpen();
  }

  applyOpen();

  // -- Views -----------------------------------------------------------------------------------

  const paintOutline = (): void => {
    // SPEC §8: re-derived on every call, never snapshotted -- `contentsEntries` walks the live
    // editor DOM each time, so a heading typed between two `render()` calls is picked up here.
    const entries = editorHost === null ? [] : contentsEntries(editorHost);
    renderOutline(body, entries, null, (key) => {
      editorHost?.querySelector<HTMLElement>(`[data-z="${key}"]`)?.scrollIntoView({ block: "start" });
    });
  };

  const paintDocuments = async (): Promise<void> => {
    // BOTH FETCHES TOLERATE FAILURE. `fetchDocuments`/`fetchShelfState` never throw -- each
    // returns an `error` field instead -- and this renders whatever list came back, empty or
    // not, and never the sentence. A rejected poll must not take the pane's render down with it.
    const [docsAnswer, statesAnswer] = await Promise.all([
      fetchDocuments(origin, doFetch),
      fetchShelfState(origin, seat, doFetch),
    ]);
    if (destroyed || tab !== "documents") return;
    const rows = documentRows(docsAnswer.docs, statesAnswer.states, record);
    renderDocuments(body, rows, openRecord);
  };

  const paintActive = (): void => {
    if (tab === "documents") void paintDocuments();
    else paintOutline();
  };

  const selectTab = (next: SidebarTab): void => {
    if (tab === next) return;
    tab = next;
    writeSidebarTab(win.localStorage, tab);
    applyTabSelection();
    paintActive();
  };
  const onDocsTab = (): void => selectTab("documents");
  const onOutlineTab = (): void => selectTab("outline");
  docsTab.addEventListener("click", onDocsTab);
  outlineTab.addEventListener("click", onOutlineTab);

  applyTabSelection();
  paintActive();

  return {
    render: () => { if (!destroyed) paintActive(); },
    setRecord: (name) => {
      record = name;
      if (!destroyed) paintActive();
    },
    setEditor: (nextHost) => {
      editorHost = nextHost;
      if (!destroyed) paintActive();
    },
    isOpen: () => open,
    toggle: () => setOpen(!open),
    destroy: () => {
      destroyed = true;
      toggleButton.removeEventListener("click", onToggle);
      docsTab.removeEventListener("click", onDocsTab);
      outlineTab.removeEventListener("click", onOutlineTab);
      theme?.destroy();
      host.replaceChildren();
    },
  };
};
