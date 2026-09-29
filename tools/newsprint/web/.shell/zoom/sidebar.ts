import { renderLoading } from "./loading.ts";

// The sidebar: records, the current record’s nested outline, and the settings foot.
//
// FURNITURE, NOT A LEVEL. The page runs a two-party Escape handshake -- a selection float listens
// in the capture phase and calls preventDefault(), and a level router listens in the bubble phase
// and bails on defaultPrevented (select.ts:181-212). A third participant in THAT handshake would
// break it silently, the same way a listener-order bug did in Z1.
//
// SO THIS MODULE BINDS EXACTLY ONE KEY, AND IT IS NOT ESCAPE (2026-09-13, Julian: "I'd also
// really love a keyboard shortcut for opening / closing the side panel"). The rule that kept this
// file safe was never "no listener" -- it was "never a second opinion about Escape". A listener
// that matches only `nav-toggle` through the shared registry, and returns without touching the
// event for every other key, cannot enter that handshake at all. The pane still has no level and
// still consumes no Escape.
//
import { documentRows, renderDocuments, type DocumentRow } from "./documents-view.ts";
import { renderOutline } from "./outline-view.ts";
import { readSidebarOpen, writeSidebarOpen } from "./sidebar-state.ts";
import { discKindFor } from "./topbar.ts";
import { fetchArrangement, fetchDocuments, type ArchivedRecord, type ShelfDocument } from "../../documents.ts";
import type { Doc } from "@zettel/model";
import { titleOf } from "../../../../zettel-cli/src/shelf-state.ts";
import { birthRecord, untitledName } from "./new-record.ts";
import { fetchShelfState, type ShelfState } from "../../shelf-state.ts";
import type { ArrangedGroup } from "../../documents.ts";
import { acknowledgeRecord, baselineFresh, readSeenState, type SeenState } from "./record-marks.ts";
import { collapsed, sectionsFrom, setCollapsed } from "./sections.ts";
import { mountRowDetail } from "./row-detail.ts";
import { contentsEntries } from "../../table-of-contents.ts";
import { initialOf } from "../../mention-menu.ts";
import { keysFor, matchShortcut, shortcutFor, shortcutTooltip } from "../../shortcuts.ts";

export interface Sidebar {
  /** Refresh the current record’s title and outline from the live editor. */
  render(): void;
  /**
   * The record rows this pane last drew, in activity order.
   *
   * READ, NEVER RE-FETCHED. The quick finder needs exactly this list and nothing more; asking the
   * server again would put two answers to "what is on this host" on screen at once, one of them a
   * few hundred milliseconds staler than the pane behind the sheet.
   */
  rows(): readonly DocumentRow[];
  loadArchives(): Promise<void>;
  /** The shelf names of records somebody has put away — what the finder marks and de-lists. */
  archived(): ReadonlySet<string>;
  /** Ask for a record name — the pane's own door, so ⌘P spends it rather than copying it. */
  makeRecord(): void;
  /**
   * Put a record away, or take it back, and repaint.
   *
   * THE PANE OWNS THE DOOR, NOT THE CONTROL. The act itself lives in the record's menu in the top
   * bar now, but the claim is still the shelf's and the list that must be repainted is still this
   * one — so the call stays here and the menu spends it, rather than a second caller learning the
   * claim's shape.
   */
  /** Rejects a failed write; returns a refresh error when the write succeeded but the list did not refresh. */
  setArchived(name: string, archived: boolean): Promise<string | undefined>;
  setRecord(name: string | null): void;
  setEditor(host: HTMLElement | null): void;
  isOpen(): boolean;
  /** Re-project the shelf's marks from the attention ledger, without asking the server again. */
  refreshMarks(): void;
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
  /**
   * Open a record and walk the passages somebody else changed (change awareness, slice 2).
   *
   * Separate from `openRecord` because the two are different acts: opening reads, and this one
   * reads THROUGH a sequence. The host wires it; the shelf only says which record was asked for.
   */
  readonly showChanges?: (name: string) => void;
  readonly openFind?: () => void;
  readonly onRecordsChanged?: () => void;
  readonly fetch?: typeof fetch;
  readonly document?: () => Doc | null;
}

export const mountSidebar = (opts: MountSidebarOptions): Sidebar => {
  const { host, toggle: toggleButton, seat, origin, win, openRecord } = opts;
  const doFetch = opts.fetch ?? fetch;
  const doc = host.ownerDocument;

  let open = readSidebarOpen(win.localStorage);
  let rows: readonly DocumentRow[] = [];
  let archived: readonly ArchivedRecord[] = [];
  /** The arrangement's headings, when a root carries a `shelf.zettel`; empty means one flat list. */
  let groups: readonly ArrangedGroup[] = [];
  /** The last shelf-state answer, kept so a row act knows which files it is acknowledging. */
  let lastStates: readonly ShelfState[] = [];
  /** The last document list, so a marks-only repaint does not re-ask the server for it. */
  let lastDocs: readonly ShelfDocument[] = [];
  // Archive browsing is an explicit act in this page, never inherited startup work.
  let archivedOpen = false;
  let archivesRequested = false;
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

  const body = el("div", "zoom-sidebar-body");
  body.id = "zoom-sidebar-body";
  const loadStatus = el("p", "zoom-sidebar-status");
  loadStatus.hidden = true;

  // -- Foot: theme control, seat ------------------------------------------------------------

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

  // NO STAFF LINK HERE (change awareness, slice 1, decision 12). The shelf lists records; a door
  // to a different room was the one thing on it that was not one. The room itself is gone now
  // (board row 180 retired the staff page with the in-app runner), so there is nothing left for a
  // link to point at: who is in a record is the discs popover, and who this host has met is the
  // `@` menu's own list.
  foot.append(themeHost, seatEl);

  const search = el("button", "zoom-sidebar-search");
  search.type = "button";
  search.append(doc.createTextNode("Search…"));
  const searchKey = el("span");
  searchKey.textContent = keysFor("quick-find");
  searchKey.setAttribute("aria-hidden", "true");
  search.append(searchKey);
  search.title = shortcutTooltip("quick-find", "Search records, passages and conversations");
  search.setAttribute("aria-keyshortcuts", shortcutFor("quick-find").ariaKeyShortcuts);
  search.addEventListener("click", () => opts.openFind?.());
  host.replaceChildren(...(opts.openFind ? [search] : []), loadStatus, body, foot);

  // -- Toggle --------------------------------------------------------------------------------

  const applyOpen = (): void => {
    if (!open && host.contains(doc.activeElement)) toggleButton.focus();
    host.hidden = !open;
    host.inert = !open;
    host.setAttribute("aria-hidden", String(!open));
    toggleButton.setAttribute("aria-expanded", open ? "true" : "false");
  };

  toggleButton.setAttribute("aria-label", "Navigation");
  const onToggle = (): void => setOpen(!open);
  toggleButton.addEventListener("click", onToggle);
  /**
   * The pane's one key. Capture, so it works with the caret in the prose — the editor is where a
   * reader's focus lives, and a pane key that only worked outside the text would be a pane key
   * nobody could use. Every key but this one leaves without the event being touched, which is
   * what keeps this module out of the Escape handshake described at the top of the file.
   */
  const onNavKey = (event: KeyboardEvent): void => {
    if (event.defaultPrevented || !matchShortcut("nav-toggle", event)) return;
    event.preventDefault();
    setOpen(!open);
  };
  win.document.addEventListener("keydown", onNavKey, true);

  function setOpen(next: boolean): void {
    open = next;
    writeSidebarOpen(win.localStorage, open);
    applyOpen();
  }

  applyOpen();

  // -- Views -----------------------------------------------------------------------------------

  const outline = () => ({
    entries: editorHost === null ? [] : contentsEntries(editorHost).filter(entry => {
      const normalize = (text: string) => text.trim().replace(/\s+/g, " ").toLowerCase();
      const title = rows.find(row => row.name === record)?.title ?? record ?? "";
      return entry.level !== 1 || normalize(entry.title) !== normalize(title);
    }),
    onOpen: (key: string) => {
      editorHost?.querySelector<HTMLElement>(`[data-z="${key}"]`)?.scrollIntoView({ block: "start" });
    },
  });
  const paintOutline = (): void => {
    const nested = body.querySelector<HTMLElement>(".zoom-doc-outline");
    if (nested === null) return;
    const { entries, onOpen } = outline();
    renderOutline(nested, entries, null, onOpen);
  };
  /** The host writes the shelf claim; callers display the result of that write. */
  const askArchive = async (name: string, next: boolean): Promise<string | undefined> => {
    const response = await doFetch(new URL("/.shelf/archive", origin).toString(), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ record: name, archived: next, seat }),
    });
    if (!response.ok) {
      const receipt = await response.json().catch(() => null) as { error?: unknown } | null;
      throw new Error(typeof receipt?.error === "string" ? receipt.error : `The host refused the change (${response.status}).`);
    }
    return paintDocuments();
  };

  const archiveView = () => ({
    rows: archived
      .filter((row): row is ArchivedRecord & { name: string } => row.name !== null)
      .map((row) => ({ name: row.name, title: rows.find((doc) => doc.name === row.name)?.title ?? row.name })),
    open: archivedOpen,
    onToggle: () => {
      archivedOpen = !archivedOpen;
      paintRows();
      if (archivedOpen) void loadArchives().catch(() => {});
    },
  });

  /**
   * Ask against the shelf as it stands now, including records put away. The host still arbitrates
   * a concurrent birth; its refusal belongs beside the field, where the person can correct it.
   */
  const createRecord = async (typed: string): Promise<string | null> => {
    if (typed.includes("/") || typed.includes("\\") || typed === "." || typed === "..") {
      return "A record name must be a single shelf segment, without / or \\.";
    }
    await paintDocuments();
    if (destroyed) return null;
    const taken = rows.map((row) => row.name);
    const name = typed || untitledName(taken);
    if (taken.includes(name.replace(/\.zettel$/, ""))) return `A record named "${name}" is already on this shelf.`;
    const born = await birthRecord(origin, seat, name, doFetch);
    if (destroyed) return null;
    if (born.kind === "refused") return born.reason;
    await paintDocuments();
    if (!destroyed) openRecord(born.name);
    return null;
  };

  const liveTitle = (): void => {
    const reading = opts.document?.();
    if (reading == null || record === null) return;
    const title = titleOf(reading) ?? record;
    rows = rows.map((row) => row.name === record ? { ...row, title, current: true } : row);
  };

  const paintRows = (): void => {
    liveTitle();
    // AN ARCHIVED RECORD LEAVES THE LIST AND JOINS THE GROUP -- one place at a time, derived from
    // the arrangement rather than from a second flag the pane keeps for itself.
    const away = new Set(archived.map((row) => row.name));
    const visible = rows
      .filter((row) => !away.has(row.name))
      .map((row) => ({ ...row, current: row.name === record }));
    // NO ARRANGEMENT, NO SECTIONS. A shelf whose roots carry no `shelf.zettel` (or whose groups
    // named nothing on it) is one flat list, which is what it was before this existed.
    const arranged = groups.length === 0
      ? undefined
      : sectionsFrom(groups, visible.map((row) => row.name));
    renderDocuments(
      body,
      visible,
      openRecord,
      outline(),
      archiveView(),
      createRecord,
      arranged === undefined || arranged.sections.length === 0 ? undefined : {
        ...arranged,
        collapsed: collapsed(),
        onCollapse: (name, shut) => { setCollapsed(name, shut); paintRows(); },
      },
    );
  };

  // The float that speaks for a marked row, mounted once over the whole list rather than per row.
  const rowDetail = mountRowDetail(body, {
    onShowChanges: (name) => (opts.showChanges ?? openRecord)(name),
    // DISMISS READS NOTHING AND OPENS NOTHING. It acknowledges this record's current edits in the
    // attention ledger -- the same door reading uses -- so the row goes quiet without pretending
    // anybody looked. It never touches replies, and never clears what is owed.
    onDismiss: (name) => {
      const state = lastStates.find((row) => row.record === name);
      const files = (state?.activity?.edits ?? []).map((edit: { readonly file: string }) => edit.file);
      void acknowledgeRecord(name, seat, files).then(() => { if (!destroyed) void refreshMarks(); });
    },
  });

  /** Re-project the marks from the ledger and repaint, without asking the server again. */
  const refreshMarks = async (): Promise<void> => {
    const seen: SeenState | null = await readSeenState(seat);
    if (destroyed) return;
    rows = documentRows(lastDocs, lastStates, record, { seen, reader: seat });
    paintRows();
  };

  let paintGeneration = 0;
  const paintDocuments = async (): Promise<string | undefined> => {
    const generation = ++paintGeneration;
    loadStatus.removeAttribute("role");
    renderLoading(loadStatus, archivesRequested ? "Loading archived records"
      : rows.length === 0 ? "Loading records" : "Updating records");
    loadStatus.hidden = false;
    body.setAttribute("aria-busy", "true");
    // Status dots are a second, slower read. They must not hold back a usable document list.
    const documentsReading = Promise.all([
      fetchDocuments(origin, doFetch, archivesRequested),
      fetchArrangement(origin, doFetch),
    ]);
    const stateReading = fetchShelfState(origin, seat, doFetch, false);
    const [docsAnswer, arrangement] = await documentsReading;
    if (destroyed || generation !== paintGeneration) return;
    body.setAttribute("aria-busy", "false");
    const error = docsAnswer.error ?? arrangement.error;
    loadStatus.setAttribute("role", "status");
    loadStatus.textContent = error ?? "";
    loadStatus.hidden = error === undefined;
    // A failed refresh leaves the last good list usable, with the failure shown beside it.
    if (docsAnswer.error === undefined) rows = documentRows(docsAnswer.docs, [], record);
    if (arrangement.error === undefined) {
      archived = arrangement.archived;
      groups = arrangement.groups;
    }
    paintRows();
    opts.onRecordsChanged?.();
    // THE MARKS ARE THE LEDGER'S ANSWER, READ ONCE PER PAINT -- not once per row. `readSeenState`
    // makes one pass over the attention store; a per-row query would open the same database for
    // every record on the shelf.
    void stateReading.then(async (answer) => {
      if (destroyed || generation !== paintGeneration || docsAnswer.error !== undefined) return;
      lastStates = answer.states;
      lastDocs = docsAnswer.docs;
      // A device that has opened nothing yet starts quiet rather than ringing every row; this
      // writes through the ledger's own door and only when it is empty (see `baselineFresh`).
      await baselineFresh(answer.states, seat);
      const seen: SeenState | null = await readSeenState(seat);
      if (destroyed || generation !== paintGeneration) return;
      rows = documentRows(docsAnswer.docs, answer.states, record, { seen, reader: seat });
      paintRows();
    });
    return error;
  };

  const loadArchives = async (): Promise<void> => {
    archivesRequested = true;
    const error = await paintDocuments();
    if (error !== undefined) throw new Error(error);
  };

  void paintDocuments();

  return {
    refreshMarks: () => { void refreshMarks(); },
    loadArchives,
    rows: () => rows,
    archived: () => new Set(archived.flatMap((row) => (row.name === null ? [] : [row.name]))),
    setArchived: askArchive,
    makeRecord: () => {
      setOpen(true);
      body.querySelector<HTMLButtonElement>(".zoom-doc-new")?.click();
      body.querySelector<HTMLInputElement>(".zoom-doc-name")?.focus();
    },
    render: () => {
      if (destroyed) return;
      const before = rows.find((row) => row.name === record)?.title;
      liveTitle();
      if (before !== rows.find((row) => row.name === record)?.title) paintRows();
      else paintOutline();
    },
    setRecord: (name) => {
      record = name;
      if (!destroyed) { paintRows(); void paintDocuments(); }
    },
    setEditor: (nextHost) => {
      editorHost = nextHost;
      if (!destroyed) paintOutline();
    },
    isOpen: () => open,
    toggle: () => setOpen(!open),
    destroy: () => {
      destroyed = true;
      win.document.removeEventListener("keydown", onNavKey, true);
      toggleButton.removeEventListener("click", onToggle);
      // The float lives on `body`, outside this host: clearing children would leave it on screen.
      rowDetail.destroy();
      // NO theme?.destroy() HERE. This module never installs a controller of its own (see the
      // ADOPTED comment above) -- boot's is the only one, and boot owns its lifecycle, not a
      // sidebar that merely borrowed its node for layout.
      host.replaceChildren();
    },
  };
};
