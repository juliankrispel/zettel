import { retryAttachments } from "@zettel/island-figure";
import { parseAvailability, type SeatAvailability } from "./seat-availability.ts";
import { mountDesktopRename } from "./desktop-host.ts";
import { paintSealedAbsences } from "../sealed-reading.ts";
import {
  Client,
  clearEnvelopeOf,
  nextCounterFor,
  parseAnyTxn,
  rangeStart,
  txnOf,
  type TxnFile, type BlockedDelete,
} from "@zettel/collaboration";
import type { Editor } from "@zettel/editor";
import type { Allocator, Doc } from "@zettel/model";
import { parseWorkingClaims, type AgentWorkClaim } from "../agent-work.ts";
import { waitingSentence } from "../shelf-state.ts";
import { skipCollector } from "../boot.ts";
import type { PresenceSeat } from "../record-tools.tsx";
import { timestampedCommitLocal } from "../attribution.ts";
import { createCommitScheduler } from "../commit-scheduler.ts";
import type { EditorMount } from "../editor-mount-contract.ts";
import type { EditorMountSession } from "../editor-mount.ts";
import { focusNextRegion, installKeyboardNavigation } from "../keyboard-navigation.ts";
import { createLiveSync } from "../live-sync.ts";
import { createRecordNavigator, type RecordDirection } from "../navigator.ts";
import { createPassageHashCoordinator } from "../passage-hash.ts";
import { createReliablePoster } from "../reliable-post.ts";
import { shelfFromEntries } from "../record-links.ts";
import { createRemovedPassagePresenter } from "../removed-passage.ts";
import { renderStatusNotice } from "../status-notice.tsx";
import { installThemeControl } from "../theme.ts";
import { rememberLastRecord } from "../last-record.ts";
import { displayTitle, shellNameFromPath, shellPathFor, type IndexAnswer, type ShelfMount } from "./shelf.ts";
import { mountShellLinks, type ShellLinks } from "./links.ts";
import { bindSeatAvatars } from "../seat-avatars.ts";

export interface ShellEventSource {
  addEventListener(type: string, listener: EventListener): void;
  close(): void;
}

export interface ShellBootOptions {
  /** Completed initial-load milestones; later record navigation does not replay launch. */
  readonly onLoadStage?: (stage: "fetching" | "received" | "replayed" | "mounted") => void;
  readonly onWorking?: (claims: readonly AgentWorkClaim[]) => void;
  readonly document?: Document;
  readonly url?: URL;
  /**
   * THE RECORD'S OWN PATH, FROM THE PATH THE BROWSER IS STANDING ON -- for a surface served from
   * somewhere OTHER than the record's route.
   *
   * `opts.url` already lets such a page say where the record is fetched from, and the zoom shell
   * uses it: it is served from `/<record>/zoom/` and hands this function the parent. But the
   * RECORD NAVIGATOR reads the live `location.pathname` on every popstate, and it read
   * `/<record>/zoom/` as a record called `<record>/zoom` -- a name no shelf holds. Every Escape
   * climb and every browser Back therefore looked like a swap to a different record, and the page
   * tore the editor down and re-mounted it under the wrong name. Found 2026-09-10 by the way
   * back's own gate, which is the first thing on this page ever to print that name after a
   * history move.
   *
   * Identity by default, so the classic shell -- served from the record's own route -- is
   * untouched.
   */
  readonly routePath?: (pathname: string) => string;
  readonly pathForRecord?: (name: string) => string;
  readonly recordTravel?: {
    leave(name: string, direction: RecordDirection): Promise<void>;
    arrive(): void;
    fail(reason: string): void;
    destroy(): void;
  };
  readonly fetch?: typeof fetch;
  readonly openEventSource?: (url: string) => ShellEventSource;
  readonly shelf?: ShelfMount | null;
  readonly onRecordClosed?: () => void;
  readonly onRecordRenamed?: (name: string) => void;
  readonly onRecordMounted?: (record: { readonly name: string; readonly client: Client }) => void;
  readonly openThread?: (handle: string) => void;
  /**
   * Who else is in this record right now, as the butler's roster reports it.
   *
   * Read from the stream this boot already owns; a presence consumer needs no second claim.
   */
  readonly onAvailability?: (seats: readonly SeatAvailability[] | null) => void;
  readonly onPresence?: (seats: readonly PresenceSeat[]) => void;
  /**
   * The seats the open record has GRANTED, as `/doc` reports them (2026-09-14) -- the `@` menu's
   * record-derived half that presence cannot supply. `[]` for an unsigned record and on close.
   */
  readonly onGranted?: (seats: readonly string[]) => void;
  /**
   * READ-ONLY UP FRONT (2026-09-14). The open record is signed and this seat holds no grant in
   * it, so the editor was mounted held: no editing host, writing controls inert. `members` are the
   * seats that could grant this one. Called with `null` when a grant for this seat lands and the
   * record becomes writable. Never called for an unsigned record, which has no grants to hold.
   */
  readonly onReadOnly?: (state: { readonly members: readonly string[] } | null) => void;
  /**
   * A write the door refused, in the door's own words, with how many edits are not in the record.
   * Fires on every failing round; `onWriteHealthy` fires once when the next round lands.
   */
  readonly onWriteFailure?: (reason: string, pending: number) => void;
  readonly onWriteHealthy?: () => void;
  /**
   * ROW 145. A local delete that did not take -- the record's liveness kept the text under a
   * higher-sorting seat's stamp -- announced by the client after the edit landed. `null` when the
   * region is repaired: a later write from a holder arrives. Wiring, not detection.
   */
  readonly onLostDeletes?: (lost: readonly BlockedDelete[] | null, doc: Doc) => void;
  /**
   * Whether to attach the classic-shell anchor hovercard. Threaded straight through to
   * `mountShellLinks`'s `anchorPreview` (links.ts), which documents the default and the reason
   * for the opt-out. Defaults to `true` (undefined is treated the same as `true`) so every
   * existing caller -- the classic page among them -- is unaffected by construction.
   */
  readonly anchorPreview?: boolean;
  /**
   * Whether a clicked thread anchor is washed with `--highlight` in the prose. Threaded straight
   * through to `mountConversation`'s own `activeAnchor` (boot.ts), which documents the default and
   * the reason for the opt-out. Defaults to `true` (undefined is treated the same as `true`) so
   * every existing caller -- the classic page among them -- is unaffected by construction.
   */
  readonly activeAnchor?: boolean;
}

const asFiles = (txns: readonly { readonly name: string; readonly content: unknown }[]): TxnFile[] =>
  txns.map(({ name, content }) => ({ name, json: JSON.stringify(content) }));

/** Does this signed file carry a grant naming `seat`? Read from the envelope field, never guessed. */
const grantsSeat = (file: TxnFile, seat: string): boolean => {
  try {
    const parsed = JSON.parse(file.json) as { grant?: { seat?: unknown } } | null;
    return parsed?.grant?.seat === seat;
  } catch { return false; }
};

const compareOrder = (a: TxnFile, b: TxnFile): number => {
  const ea = parseAnyTxn(a.json), eb = parseAnyTxn(b.json);
  return ea.seq !== eb.seq ? ea.seq - eb.seq
    : ea.agent < eb.agent ? -1 : ea.agent > eb.agent ? 1
      : rangeStart(ea.range) - rangeStart(eb.range);
};

const seatAllocator = (agent: string, names: readonly string[]): Allocator => {
  let next = nextCounterFor(names, agent);
  return {
    agent,
    alloc: (count) => Array.from({ length: count }, () => ({ agent, counter: next++ })),
    observe: (id) => { if (id.agent === agent && id.counter >= next) next = id.counter + 1; },
  };
};

const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error);

const readRecord = async (base: string, doFetch: typeof fetch): Promise<{
  readonly regime?: "sealed" | "clear";
  readonly granted?: readonly string[];
  readonly founder?: string;
  readonly base: unknown;
  readonly txns: readonly { readonly name: string; readonly content: unknown }[];
}> => {
  const response = await doFetch(`${base}/doc`);
  if (!response.ok) throw new Error(`${base}/doc answered ${response.status}`);
  const body = await response.json() as unknown;
  if (typeof body !== "object" || body === null || !("base" in body) || !("txns" in body)
    || ("founder" in body && typeof body.founder !== "string")
    || !Array.isArray(body.txns)
    || !body.txns.every((txn) => typeof txn === "object" && txn !== null
      && typeof (txn as { name?: unknown }).name === "string" && "content" in txn)) {
    throw new Error(`${base}/doc did not return a record`);
  }
  return body as {
    readonly regime?: "sealed" | "clear";
    readonly granted?: readonly string[];
    readonly founder?: string;
    readonly base: unknown;
    readonly txns: readonly { readonly name: string; readonly content: unknown }[];
  };
};

export interface ShellBoot {
  readonly client: Client;
  navigate(event: MouseEvent, name: string): boolean;
  follow(name: string): void;
  destroy(): void;
}

export const bootShell = async (
  createMount: (session: EditorMountSession) => EditorMount,
  opts: ShellBootOptions = {},
): Promise<ShellBoot | null> => {
  const page = opts.document ?? document;
  const url = opts.url ?? new URL(page.defaultView?.location.href ?? location.href);
  const win = page.defaultView;
  const doFetch = opts.fetch ?? fetch;
  const refusal = page.getElementById("refusal")!;
  const connection = page.getElementById("connection")!;
  const connectionState = page.getElementById("connection-state")!;
  const connectionText = page.getElementById("connection-text")!;
  const editorHost = page.getElementById("editor")!;
  const bootStatus = page.getElementById("boot-status")!;
  let noticeOwner: "connection" | "write" | "action" | "stale" | null = null;
  let stale = false;

  const setConnection = (state: "connecting" | "connected" | "degraded", words: string): void => {
    connection.dataset["state"] = state;
    connectionState.textContent = state === "connecting" ? "Connecting" : state === "degraded" ? "Degraded" : "";
    connection.querySelector("summary")!.setAttribute(
      "aria-label",
      state === "connecting" ? "Connecting to the record"
        : state === "degraded" ? "Record connection degraded" : "Record connected",
    );
    connectionText.textContent = words;
  };
  const showNotice = (reason: string, label: string, owner: typeof noticeOwner): void => {
    if (stale && owner !== "stale") return;
    renderStatusNotice(refusal, { label, detail: reason });
    noticeOwner = owner;
  };
  const refuse = (reason: string, label = "Could not open record"): void => {
    showNotice(reason, label, "connection");
    setConnection("degraded", reason);
  };

  // ONE RULE FOR "WHICH RECORD IS THIS PAGE SHOWING", used by the first mount and by every later
  // history move alike (`nameFromPath` below). Two rules is what the defect was.
  const routePath = opts.routePath ?? ((pathname: string) => pathname);
  const nameFromRoute = (pathname: string): string | null => shellNameFromPath(routePath(pathname));
  const firstName = shellNameFromPath(url.pathname);
  if (firstName === null) {
    refuse("The record name cannot be read from this route.");
    return null;
  }
  let routeName = firstName;
  let mountedName: string | null = null;
  let currentRegime: "sealed" | "clear" | undefined;
  let shelfIndex: IndexAnswer | null = opts.shelf?.currentIndex() ?? null;
  let currentEditor: Editor | null = null;
  let linksShelfChanged = (): void => {};
  const paintIdentity = (): void => {
    const record = shelfIndex?.error === undefined
      ? shelfIndex?.docs.find((candidate) => candidate.name === routeName)
      : undefined;
    const shown = record === undefined ? routeName : displayTitle(record);
    page.getElementById("record-name")!.textContent = shown;
    page.querySelector<HTMLElement>("#record-path-disclosure > summary")!
      .setAttribute("aria-label", `Show path for ${shown}`);
    page.getElementById("record-path")!.textContent = record?.path ?? "Path unavailable.";
    let regime = page.getElementById("record-regime");
    if (regime === null) {
      regime = page.createElement("span");
      regime.id = "record-regime";
      if (opts.shelf === undefined) editorHost.before(regime);
      else page.getElementById("record-name")!.after(regime);
    }
    regime.textContent = currentRegime === "sealed" ? "sealed" : "";
    regime.title = "Only members with a key can read this record";
    regime.hidden = currentRegime !== "sealed";
  };
  // Route identity is local information: paint it before either the shelf or the record answers.
  paintIdentity();
  const seat = url.searchParams.get("as")?.trim() ?? "";
  if (seat === "") {
    connection.hidden = true;
    bootStatus.textContent = "Reading as a seat is how Colophon works. Add ?as=<seat> to this URL.";
    return null;
  }
  if (win === null) {
    refuse("The record name cannot be read from this route.");
    return null;
  }

  page.getElementById("seat-value")!.textContent = Array.from(seat)[0]?.toLocaleUpperCase() ?? "?";
  page.getElementById("seat")!.setAttribute("aria-label", `Seat: ${seat}`);
  page.getElementById("seat")!.setAttribute("title", seat);
  setConnection("connecting", "Connecting to the record.");

  const stopShelf = opts.shelf?.onIndex((index) => {
    shelfIndex = index;
    paintIdentity();
    if (currentEditor === null) return;
    linksShelfChanged();
  }) ?? (() => {});
  const obligations = page.getElementById("obligations-host")!;
  const stopWaiting = opts.shelf?.onWaiting((count) => {
    obligations.title = waitingSentence(count);
    obligations.replaceChildren();
    obligations.hidden = count === 0;
    if (count === 0) return;
    const button = page.createElement("button");
    button.className = "masthead-obligations";
    button.type = "button";
    button.title = waitingSentence(count);
    button.setAttribute("aria-label", count === null ? "Open Documents — Colophon isn't reachable" : `Open ${count} waiting on you in Documents`);
    button.innerHTML = '<span aria-hidden="true">●</span><span></span>';
    button.lastElementChild!.textContent = waitingSentence(count);
    button.addEventListener("click", () => opts.shelf?.openWaiting());
    obligations.append(button);
  }) ?? (() => {});
  void opts.shelf?.refresh();
  const skips = skipCollector();
  const receipt = page.getElementById("birth-receipt")!;
  let receiptRecord = firstName;
  const receiptKey = (): string => `newsprint:birth-receipt:${receiptRecord}`;
  try {
    const note = win.localStorage.getItem(receiptKey());
    if (note !== null) {
      page.getElementById("birth-receipt-text")!.textContent = note;
      receipt.hidden = false;
    }
  } catch {}
  const showBirthReceipt = (record: string, note: string | null): void => {
    receiptRecord = record;
    if (note === null) {
      receipt.hidden = true;
      return;
    }
    try { win.localStorage.setItem(receiptKey(), note); } catch {}
    page.getElementById("birth-receipt-text")!.textContent = note;
    receipt.hidden = false;
  };
  const dismissReceipt = (): void => {
    try { win.localStorage.removeItem(receiptKey()); } catch {}
    receipt.hidden = true;
  };
  page.getElementById("birth-receipt-dismiss")!.addEventListener("click", dismissReceipt);
  const theme = typeof win.matchMedia === "function"
    ? installThemeControl(page.getElementById("theme-control-host")!, { win })
    : null;
  const removeKeyboardNavigation = installKeyboardNavigation(page);
  const regionSkip = page.getElementById("region-skip")!;
  const onRegionSkip = (event: Event): void => { focusNextRegion(page, (event as MouseEvent).shiftKey); };
  regionSkip.addEventListener("click", onRegionSkip);

  interface RecordSession {
    readonly client: Client;
    readonly editor: Editor;
    readonly links: ShellLinks;
    flush(): void;
    freeze(): void;
    readyToRename(): boolean;
    renamed(name: string): void;
    close(): void;
  }
  let session: RecordSession | null = null;
  const removedPassage = createRemovedPassagePresenter({
    host: page.getElementById("named-absences")!,
    locate: (position) => {
      if (currentEditor === null) return null;
      for (const offset of [position, Math.max(0, position - 1), position + 1]) {
        try {
          const handle = currentEditor.blockHandleAt(offset);
          const element = handle === null ? null : page.getElementById(handle);
          if (element !== null) return element;
        } catch {}
      }
      return typeof editorHost.scrollIntoView === "function" ? editorHost : null;
    },
  });
  const showPassage = (handle: string): void => {
    try {
      const target = currentEditor?.resolveBlockHandle(handle) ?? null;
      if (target !== null && !target.exact) removedPassage.show(target.position);
      else {
        removedPassage.clear();
        if (target?.exact === true) page.getElementById(handle)?.scrollIntoView({ block: "center" });
      }
    } catch { removedPassage.clear(); }
    session?.links.syncPassage();
  };
  const passageHash = createPassageHashCoordinator({
    browser: win,
    arrive: showPassage,
    restore: showPassage,
  });
  passageHash.start();

  let generation = 0;
  const recordBaseFor = (name: string): string =>
    new URL(shellPathFor(name), url.origin).toString().replace(/\/$/, "");
  const openEventSource = opts.openEventSource
    ?? ((href: string): ShellEventSource => new EventSource(href));
  let activeRecordBase = recordBaseFor(firstName);
  let writeFailure = false;
  const poster = createReliablePoster({
    butler: () => activeRecordBase,
    fetch: doFetch,
    ...(win.navigator.sendBeacon === undefined
      ? {}
      : { sendBeacon: win.navigator.sendBeacon.bind(win.navigator) }),
    onFailing: (reason, pending) => {
      writeFailure = true;
      opts.onWriteFailure?.(reason, pending);
      showNotice(
        `${reason}. ${pending} edit${pending === 1 ? " is" : "s are"} not in the record.`,
        "Not saving",
        "write",
      );
      setConnection("degraded", reason);
    },
    onStale: () => {
      stale = true;
      session?.freeze();
      showNotice(
        `Another tab (or the CLI) wrote as ${seat} first. The last burst typed here was not saved. Reload to keep writing.`,
        "This tab fell behind",
        "stale",
      );
    },
    onHealthy: () => {
      if (!writeFailure) return;
      writeFailure = false;
      opts.onWriteHealthy?.();
      if (noticeOwner === "write") {
        renderStatusNotice(refusal, null);
        noticeOwner = null;
      }
      setConnection("connected", "Connected to the record.");
    },
  });

  const openRecord = (name: string, mine: number, record: Awaited<ReturnType<typeof readRecord>>): RecordSession | null => {
    let recordBase = recordBaseFor(name);
    if (mine !== generation) return null;
    currentRegime = record.regime;
    opts.onGranted?.(record.granted ?? []);
    paintIdentity();
    activeRecordBase = recordBase;
    const files = asFiles(record.txns);
    const client = new Client(seat, JSON.stringify(record.base), files, skips.sink);
    bindSeatAvatars(() => client.files());
    // Who holds the stamps this seat's deletes lost against, until one of them writes again.
    const lostHolders = new Set<string>();
    client.onLostDeletes((lost) => {
      for (const b of lost) lostHolders.add(b.heldBy);
      opts.onLostDeletes?.(lost, client.doc);
    });
    if (mine === 1) opts.onLoadStage?.("replayed");
    paintSealedAbsences(editorHost, files);
    let held = false;
    // READ-ONLY UP FRONT (2026-09-14). A signed record names who may write; a seat not among them
    // gets 403 on every burst. Before this the page let the seat type and reported the refusal
    // nowhere the reader looks -- "none of my changes seem to save (even though I am able to
    // edit)". So the hold that already exists for catching up and for a stale tab is applied
    // here too, before the first keystroke, and released only when a grant for this seat lands.
    let grantedSeats: readonly string[] = record.granted ?? [];
    let ungranted = Array.isArray(record.granted) && !grantedSeats.includes(seat);
    const membersOf = (seats: readonly string[]): readonly string[] => seats.filter((s) => s !== seat);
    const scheduler = createCommitScheduler({
      commitLocal: timestampedCommitLocal((txn, door, time) => client.commitLocal(txn, door, time)),
      post: poster.post,
    });
    const alloc = seatAllocator(seat, files.map((file) => file.name));
    const mount = createMount({
      agent: seat,
      founder: record.founder,
      alloc,
      activeAnchor: opts.activeAnchor,
      shelf: () => shelfIndex?.error === undefined ? shelfFromEntries(shelfIndex?.docs ?? []) : null,
      onSkip: skips.sink,
    });
    let editor: Editor;
    try {
      editor = mount(client.doc, editorHost, {
        onCommit: (txn, meta) => { if (!held && !stale) scheduler.onCommit(txn, meta); },
        onPassageArrival: (handle, source) => {
          if (source === "in-page-link") passageHash.followLink(handle);
          else showPassage(handle);
        },
        onRefusal: (reason) => {
          if (reason === undefined) {
            if (noticeOwner === "action") {
              renderStatusNotice(refusal, null);
              noticeOwner = null;
            }
          } else showNotice(reason, "Could not complete that action", "action");
        },
      });
    } catch (error) {
      editorHost.replaceChildren();
      editorHost.removeAttribute("contenteditable");
      throw error;
    }
    if (mine !== generation) {
      editor.destroy();
      return null;
    }
    const links = mountShellLinks({
      page,
      win,
      editor,
      alloc,
      get recordBase() { return recordBase; },
      seat,
      shelf: () => shelfIndex,
      fetch: doFetch,
      followRecord: (target) => recordNavigator.follow(target),
      clickRecord: (event, target) => recordNavigator.clicked(event, target),
      followPassage: (handle) => passageHash.followLink(handle),
      openThread: (handle) => { opts.openThread?.(handle); },
      birthReceipt: showBirthReceipt,
      invalidateShelf: () => opts.shelf?.invalidate(),
      anchorPreview: opts.anchorPreview,
    });
    // Inert disables composers and action controls without tearing down their live reading.
    const writingControls = '#margin textarea, #margin input, #margin button, #zoom-composer, .zoom-float, .zoom-decision button, .zoom-foot-resolve, .shell-block-plus, .shell-block-menu, [role="toolbar"]';
    const inertBefore = new Map<HTMLElement, boolean>();
    const editableBefore = new Map<HTMLElement, string>();
    const restoreInput = (): void => {
      for (const [element, value] of editableBefore) element.setAttribute("contenteditable", value);
      for (const [element, value] of inertBefore) element.inert = value;
      editableBefore.clear();
      inertBefore.clear();
    };
    const holdInput = (): void => {
      held = true;
      for (const element of [editorHost, ...editorHost.querySelectorAll<HTMLElement>("[contenteditable]")]) {
        const value = element.getAttribute("contenteditable");
        if (value !== null) {
          if (!editableBefore.has(element)) editableBefore.set(element, value);
          element.removeAttribute("contenteditable");
        }
      }
      for (const element of page.querySelectorAll<HTMLElement>(writingControls)) {
        if (!inertBefore.has(element)) inertBefore.set(element, element.inert);
        if (!element.inert) element.inert = true;
      }
    };
    // Removing contenteditable alone does not disable the editor's keydown/beforeinput
    // listeners (including undo and synthetic input). Capture before any writer sees them.
    const blockInput = (event: Event): void => {
      if ((!held && !stale && !ungranted) || !(event.target instanceof win.Element)) return;
      if (!event.target.closest(`#editor, ${writingControls}`)) return;
      if (event instanceof win.KeyboardEvent) {
        if (["Tab", "Escape", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"].includes(event.key)) return;
        // A modifier chord is the browser's unless it is one of the editor's own writing
        // shortcuts -- Cmd+R (the reload this tab asks for), Cmd+F, Cmd+L, Cmd+W must all keep working.
        if ((event.metaKey || event.ctrlKey) && !["b", "i", "u", "k", "z", "y", "v", "x", "enter", "backspace", "delete"].includes(event.key.toLowerCase())) return;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    const inputEvents = ["beforeinput", "keydown", "paste", "cut", "drop", "compositionstart", "compositionend"];
    for (const type of inputEvents) page.addEventListener(type, blockInput, true);
    const inputObserver = new win.MutationObserver(() => { if (held || stale || ungranted) holdInput(); });
    inputObserver.observe(page.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["contenteditable", "inert"] });
    const freeze = (): void => { scheduler.stop(); holdInput(); };
    if (stale) freeze();
    if (ungranted) {
      holdInput();
      opts.onReadOnly?.({ members: membersOf(grantedSeats) });
    }
    const live = createLiveSync({ editor, client, scheduler });
    let composing = false;
    const onCompositionStart = (): void => { composing = true; if (!stale) scheduler.setComposing(true); };
    const onCompositionEnd = (): void => {
      composing = false;
      scheduler.setComposing(false);
      live.compositionEnded();
    };
    editorHost.addEventListener("compositionstart", onCompositionStart);
    editorHost.addEventListener("compositionend", onCompositionEnd);
    const refresh = async (): Promise<boolean> => {
      const readingBase = recordBase;
      try {
        const response = await doFetch(`${readingBase}/txns`);
        if (!response.ok) throw new Error(`${recordBase}/txns answered ${response.status}`);
        const body = await response.json() as { txns?: unknown };
        if (!Array.isArray(body.txns)) throw new Error(`${recordBase}/txns did not return transactions`);
        const known = new Set(client.files().filter((f) => clearEnvelopeOf(parseAnyTxn(f.json)).meta.origin !== "sealed").map((file) => file.name));
        const fresh = asFiles(body.txns as { name: string; content: unknown }[])
          .filter((file) => !known.has(file.name))
          .sort(compareOrder);
        if (mine !== generation || readingBase !== recordBase) return false;
        // A GRANT FOR THIS SEAT LANDED. The page needs no second reading of `/doc`: the grant is a
        // field on the signed file that just arrived (`grant.seat`, identity.ts), the same bytes the
        // fold reads. Whether the chain is valid is the server's to decide; the page's answer is
        // that the record now names this seat, so the hold that read-only put on the editor is
        // released and the reader is told. A revoke is not read here: that is the next open's `/doc`.
        if (ungranted && fresh.some((file) => grantsSeat(file, seat))) {
          ungranted = false;
          grantedSeats = [...grantedSeats, seat];
          opts.onGranted?.(grantedSeats);
          opts.onReadOnly?.(null);
          // `holdInput` marks the editor held; the read-only hold was the only reason it was, so
          // release it the way a finished catch-up does. A catch-up in flight re-holds nothing --
          // it restores on its own return -- and a stale tab keeps its own hold regardless.
          if (!stale) { held = false; restoreInput(); }
        }
        if (fresh.length === 0 || !client.integrate(fresh)) return true;
        // A holder wrote again: the region is theirs to repair, and the announcement has served.
        if (lostHolders.size > 0 && fresh.some((file) => lostHolders.has(parseAnyTxn(file.json).agent))) {
          lostHolders.clear();
          opts.onLostDeletes?.(null, client.doc);
        }
        paintSealedAbsences(editorHost, client.files());
        editor.observeIds(fresh.map((file) => txnOf(clearEnvelopeOf(parseAnyTxn(file.json)))), { resolveAgainst: client.doc });
        live.boundary.peerArrived();
        return true;
      } catch (error) {
        if (mine === generation && readingBase === recordBase) refuse(messageOf(error), "Live updates stopped");
        return false;
      }
    };
    let catchUp = 0;
    const holdUntilCaughtUp = async (): Promise<void> => {
      const attempt = ++catchUp;
      holdInput();
      if (await refresh() && attempt === catchUp && mine === generation && !stale && !ungranted) {
        held = false;
        restoreInput();
      }
    };
    const onVisible = (): void => {
      if (page.visibilityState === "visible") void holdUntilCaughtUp();
    };
    page.addEventListener("visibilitychange", onVisible);
    let opened = false;
    let stream: ShellEventSource | null = null;
    const connect = (): void => {
      try {
        stream = openEventSource(`${recordBase}/events?${new URLSearchParams({ as: seat, shared: "1" })}`);
        const thisStream = stream;
        stream.addEventListener("open", () => {
          if (mine !== generation || stream !== thisStream) return;
          retryAttachments(page);
          if (opened) void holdUntilCaughtUp();
          opened = true;
          setConnection("connected", "Connected to the record.");
          if (noticeOwner === "connection") {
            renderStatusNotice(refusal, null);
            noticeOwner = null;
          }
        });
        stream.addEventListener("asset", event => {
          if (mine !== generation || stream !== thisStream) return;
          try {
            const { path } = JSON.parse((event as MessageEvent<string>).data);
            if (typeof path === "string") retryAttachments(page, path);
          } catch { /* Readiness is advisory; keep editing if a frame is malformed. */ }
        });
        stream.addEventListener("error", () => {
          if (mine !== generation || stream !== thisStream) return;
          opts.onWorking?.([]);
          opts.onAvailability?.(null);
          opts.onPresence?.([]);
          refuse(
            "Reconnecting automatically. If this persists, check that the record server is reachable, and that no non-browser session (an agent, a watcher) is holding this seat.",
            "Live updates interrupted",
          );
        });
        const onArrival: EventListener = () => {
          if (mine !== generation || stream !== thisStream) return;
          opts.shelf?.invalidate();
          void refresh();
        };
        stream.addEventListener("working", (event) => {
          if (mine !== generation || stream !== thisStream) return;
          opts.onWorking?.(parseWorkingClaims((event as MessageEvent<string>).data));
        });
        stream.addEventListener("availability", (event) => {
          if (mine !== generation || stream !== thisStream) return;
          const rows = parseAvailability((event as MessageEvent<string>).data);
          if (rows !== null) opts.onAvailability?.(rows);
        });
        stream.addEventListener("presence", (event) => {
          if (mine !== generation || stream !== thisStream) return;
          // Presence is advisory. A malformed frame should cost the roster, not the document.
          try {
            const seats = JSON.parse((event as MessageEvent<string>).data) as PresenceSeat[];
            opts.onPresence?.(seats.filter((seat) =>
              typeof seat.agent === "string" && typeof seat.since === "number"));
          } catch { /* keep the last good roster */ }
        });
        stream.addEventListener("txn", onArrival);
        stream.addEventListener("mention", onArrival);
      } catch (error) {
        if (mine === generation) refuse(messageOf(error), "Live updates stopped");
      }
    };
    connect();
    let closed = false;
    return {
      client,
      editor,
      links,
      freeze,
      renamed(next) {
        stream?.close();
        recordBase = recordBaseFor(next); activeRecordBase = recordBase;
        links.renamed();
        connect();
        void holdUntilCaughtUp();
      },
      readyToRename: () => !held && !stale && !composing && scheduler.pendingCount() === 0,
      flush() {
        scheduler.flush();
      },
      close() {
        if (closed) return;
        closed = true;
        scheduler.setComposing(false);
        scheduler.stop();
        inputObserver.disconnect();
        page.removeEventListener("visibilitychange", onVisible);
        for (const type of inputEvents) page.removeEventListener(type, blockInput, true);
        restoreInput();
        stream?.close();
        opts.onWorking?.([]);
        opts.onAvailability?.(null);
        editorHost.removeEventListener("compositionstart", onCompositionStart);
        editorHost.removeEventListener("compositionend", onCompositionEnd);
        links.destroy();
        editor.destroy();
      },
    };
  };

  const closeRecord = (): void => {
    if (session === null) return;
    const closing = session;
    session = null;
    currentEditor = null;
    linksShelfChanged = () => {};
    mountedName = null;
    currentRegime = undefined;
    opts.onGranted?.([]);
    paintIdentity();
    opts.onRecordClosed?.();
    closing.close();
    editorHost.replaceChildren();
    editorHost.removeAttribute("contenteditable");
    paintSealedAbsences(editorHost, []);
  };
  const goToRecord = async (name: string, direction: RecordDirection = "forward"): Promise<void> => {
    if (session !== null && name === mountedName && name === routeName) return;
    const mine = ++generation;
    if (mine === 1) opts.onLoadStage?.("fetching");
    // Fetch immediately, but never let a fast answer replace the real departing document.
    // Capture rejection now too: a failed fetch must not reject unhandled during departure.
    const loading = readRecord(recordBaseFor(name), doFetch).then(
      (record) => ({ record }), (error: unknown) => ({ error }),
    );
    routeName = name;
    const travelling = opts.recordTravel !== undefined && mine > 1;
    opts.shelf?.close();
    if (travelling) {
      session?.flush();
      session?.freeze();
      await opts.recordTravel!.leave(name, direction);
      if (mine !== generation) return;
    }
    closeRecord();
    opts.shelf?.setCurrent(name);
    paintIdentity();
    setConnection("connecting", "Connecting to the record.");
    try {
      const loaded = await loading;
      if (mine !== generation) return;
      if ("error" in loaded) throw loaded.error;
      if (mine === 1) opts.onLoadStage?.("received");
      const opened = openRecord(name, mine, loaded.record);
      if (opened === null || mine !== generation) return;
      session = opened;
      currentEditor = opened.editor;
      linksShelfChanged = () => opened.links.shelfChanged();
      mountedName = name;
      try { rememberLastRecord(win.localStorage, name); } catch {}
      bootStatus.hidden = true;
      if (noticeOwner === "connection") {
        renderStatusNotice(refusal, null);
        noticeOwner = null;
      }
      opts.onRecordMounted?.({ name, client: opened.client });
      if (mine === 1) opts.onLoadStage?.("mounted");
      if (travelling) opts.recordTravel?.arrive();
    } catch (error) {
      if (mine === generation) {
        refuse(messageOf(error));
        if (travelling) opts.recordTravel?.fail(messageOf(error));
      }
    }
  };

  const back = page.getElementById("go-back") as HTMLButtonElement;
  const recordNavigator = createRecordNavigator({
    browser: win,
    pathForRecord: opts.pathForRecord ?? shellPathFor,
    nameFromPath: nameFromRoute,
    mounted: () => mountedName ?? routeName,
    requested: () => routeName,
    go: goToRecord,
    restorePassage: showPassage,
    suppressNextHashChange: (handle) => passageHash.suppressNextHashChange(handle),
    historyMoved: () => {
      back.hidden = !recordNavigator.canGoBack();
      session?.links.syncPassage();
    },
  });
  recordNavigator.start();
  back.hidden = !recordNavigator.canGoBack();
  const onBack = (): void => { win.history.back(); };
  back.addEventListener("click", onBack);
  opts.shelf?.setRecordClick((event, name) => recordNavigator.clicked(event, name));
  const flush = (): void => {
    session?.flush();
    poster.flushForUnload();
  };
  win.addEventListener("pagehide", flush);
  win.addEventListener("beforeunload", flush);

  await goToRecord(firstName);
  if (session === null) return null;
  const initialHash = win.location.hash.slice(1);
  if (initialHash !== "") {
    try { showPassage(decodeURIComponent(initialHash)); } catch {}
  }
  const stopRename = mountDesktopRename(win, () => {
    session?.flush();
    return session?.readyToRename() === true && poster.pendingCount() === 0;
  }, (address) => {
    const nextUrl = new URL(address, win.location.href);
    const next = nameFromRoute(nextUrl.pathname);
    if (!next || nextUrl.origin !== win.location.origin || !session) throw new Error("The renamed address could not be opened.");
    win.history.replaceState({ ...win.history.state, record: next }, "", nextUrl);
    routeName = next; mountedName = next;
    session.renamed(next);
    opts.shelf?.setCurrent(next);
    opts.shelf?.invalidate();
    paintIdentity();
    opts.onRecordRenamed?.(next);
  });
  const result: ShellBoot = {
    get client() {
      if (session === null) throw new Error("No record is open.");
      return session.client;
    },
    navigate: (event, name) => recordNavigator.clicked(event, name),
    follow: (name) => recordNavigator.follow(name),
    destroy() {
      generation++;
      stopRename();
      opts.recordTravel?.destroy();
      opts.shelf?.setRecordClick(null);
      closeRecord();
      poster.flushForUnload();
      win.removeEventListener("pagehide", flush);
      win.removeEventListener("beforeunload", flush);
      back.removeEventListener("click", onBack);
      regionSkip.removeEventListener("click", onRegionSkip);
      page.getElementById("birth-receipt-dismiss")!.removeEventListener("click", dismissReceipt);
      stopShelf();
      stopWaiting();
      recordNavigator.destroy();
      passageHash.destroy();
      removeKeyboardNavigation();
      removedPassage.destroy();
      theme?.destroy();
    },
  };
  return result;
};
