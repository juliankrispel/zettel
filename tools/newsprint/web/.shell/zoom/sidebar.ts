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

  // ONE BODY, ONE PANEL. Both tabs `aria-controls` the same `.zoom-sidebar-body` -- the module
  // comment above explains why there is exactly one body element rather than two panels toggled
  // by visibility, and that is exactly what a screen reader needs told: `role="tab"` with no
  // `aria-controls` names a control that controls nothing a reader can find.
  const body = el("div", "zoom-sidebar-body");
  body.id = "zoom-sidebar-body";
  body.setAttribute("role", "tabpanel");

  const docsTab = el("button", "zoom-sidebar-tab");
  docsTab.type = "button";
  docsTab.setAttribute("role", "tab");
  docsTab.setAttribute("aria-controls", body.id);
  docsTab.textContent = "Documents";

  const outlineTab = el("button", "zoom-sidebar-tab");
  outlineTab.type = "button";
  outlineTab.setAttribute("role", "tab");
  outlineTab.setAttribute("aria-controls", body.id);
  outlineTab.textContent = "Outline";

  tablist.append(docsTab, outlineTab);

  const applyTabSelection = (): void => {
    docsTab.setAttribute("aria-selected", tab === "documents" ? "true" : "false");
    outlineTab.setAttribute("aria-selected", tab === "outline" ? "true" : "false");
  };

  // -- Foot: theme control, seat, Staff -----------------------------------------------------

  const foot = el("footer", "zoom-sidebar-foot");

  // ADOPTED, CONTROLLER INCLUDED -- NOT JUST THE NODE. `bootShell` mounts the real theme
  // controller into the page's own #theme-control-host with a non-null assertion (boot.ts:224-226)
  // -- LATER than this module runs (main.ts:79 constructs the sidebar before main.ts:100 calls
  // `bootShell`), which is the whole point of adopting rather than re-installing: this module must
  // not call `installThemeControl` itself, or the element ends up with two live controllers, two
  // `matchMedia` listeners, and one of them permanently stale. `append()` MOVES the node rather
  // than copying it, so relocating it into the foot costs nothing and boot's controller (installed
  // moments later, against the very node now sitting in this foot) is the only one that ever
  // exists. The `??` fallback only fires when the page never had one -- this module's own unit
  // test builds its DOM without it, and adoption must degrade to creation there rather than
  // throwing; no controller is installed against that fallback node either.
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
  // ONE LEVEL UP, NOT SIBLING. This page is served at `/<record>/zoom/`, so a bare `./staff.html`
  // resolves to `/<record>/zoom/staff.html` -- a 404, confirmed against the live server (200 at
  // `/<record>/staff.html`, 404 at `/<record>/zoom/staff.html`). `../staff.html` is what actually
  // reaches the door this page's own record serves.
  //
  // AND IT CARRIES THE SEAT. The bare `../staff.html` dropped `?as=`, and the staff page reads the
  // staff AS a seat: every click on Staff from this page landed on "Staff unavailable -- This page
  // needs a seat in ?as= before it can read the staff." `view=zoom` tells that page which surface
  // its way back returns to; without it, its "Colophon" link dropped a zoom reader onto the classic page.
  staff.setAttribute("href", `../staff.html?${new URLSearchParams({ as: seat, view: "zoom" })}`);
  staff.textContent = "Staff";

  foot.append(themeHost, seatEl, staff);

  host.replaceChildren(tablist, body, foot);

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
      // NO theme?.destroy() HERE. This module never installs a controller of its own (see the
      // ADOPTED comment above) -- boot's is the only one, and boot owns its lifecycle, not a
      // sidebar that merely borrowed its node for layout.
      host.replaceChildren();
    },
  };
};
