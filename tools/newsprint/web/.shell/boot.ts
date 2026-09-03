import {
  Client,
  nextCounterFor,
  parseAnyTxn,
  rangeStart,
  txnOf,
  type TxnFile,
} from "@zettel/collaboration";
import type { Editor } from "@zettel/editor";
import type { Allocator } from "@zettel/model";
import { skipCollector } from "../boot.ts";
import { createCommitScheduler } from "../commit-scheduler.ts";
import { currentDocumentName, fetchDocuments } from "../documents.ts";
import type { EditorMount } from "../editor-mount-contract.ts";
import type { EditorMountSession } from "../editor-mount.ts";
import { focusNextRegion, installKeyboardNavigation } from "../keyboard-navigation.ts";
import { createLiveSync } from "../live-sync.ts";
import { createReliablePoster } from "../reliable-post.ts";
import { shelfFromEntries } from "../record-links.ts";
import { createRemovedPassagePresenter } from "../removed-passage.ts";
import { renderStatusNotice } from "../status-notice.tsx";
import { contentsEntries } from "../table-of-contents.ts";
import { installThemeControl } from "../theme.ts";

export interface ShellEventSource {
  addEventListener(type: string, listener: EventListener): void;
  close(): void;
}

export interface ShellBootOptions {
  readonly document?: Document;
  readonly url?: URL;
  readonly fetch?: typeof fetch;
  readonly openEventSource?: (url: string) => ShellEventSource;
  readonly history?: Pick<History, "length" | "back">;
}

const asFiles = (txns: readonly { readonly name: string; readonly content: unknown }[]): TxnFile[] =>
  txns.map(({ name, content }) => ({ name, json: JSON.stringify(content) }));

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
  readonly base: unknown;
  readonly txns: readonly { readonly name: string; readonly content: unknown }[];
}> => {
  const response = await doFetch(`${base}/doc`);
  if (!response.ok) throw new Error(`${base}/doc answered ${response.status}`);
  const body = await response.json() as unknown;
  if (typeof body !== "object" || body === null || !("base" in body) || !("txns" in body)
    || !Array.isArray(body.txns)
    || !body.txns.every((txn) => typeof txn === "object" && txn !== null
      && typeof (txn as { name?: unknown }).name === "string" && "content" in txn)) {
    throw new Error(`${base}/doc did not return a record`);
  }
  return body as {
    readonly base: unknown;
    readonly txns: readonly { readonly name: string; readonly content: unknown }[];
  };
};

export const bootShell = async (
  createMount: (session: EditorMountSession) => EditorMount,
  opts: ShellBootOptions = {},
): Promise<{ readonly client: Client; destroy(): void } | null> => {
  const page = opts.document ?? document;
  const url = opts.url ?? new URL(page.defaultView?.location.href ?? location.href);
  const doFetch = opts.fetch ?? fetch;
  const refusal = page.getElementById("refusal")!;
  const connection = page.getElementById("connection")!;
  const connectionText = page.getElementById("connection-text")!;
  const editorHost = page.getElementById("editor")!;
  const bootStatus = page.getElementById("boot-status")!;
  let noticeOwner: "connection" | "write" | "action" | null = null;

  const setConnection = (state: "connecting" | "connected" | "failed", words: string): void => {
    connection.dataset["state"] = state;
    connectionText.textContent = words;
  };
  const showNotice = (
    reason: string,
    label: string,
    owner: "connection" | "write" | "action",
  ): void => {
    renderStatusNotice(refusal, { label, detail: reason });
    noticeOwner = owner;
  };
  const refuse = (reason: string, label = "Could not open record"): void => {
    showNotice(reason, label, "connection");
    setConnection("failed", reason);
  };

  const seat = url.searchParams.get("as");
  if (seat === null || seat.trim() === "") {
    refuse("A non-blank ?as= seat is required.");
    return null;
  }
  if (!url.pathname.endsWith("/.shell/")) {
    refuse("This page is not at a record's /.shell/ route.");
    return null;
  }

  const recordUrl = new URL(url);
  recordUrl.pathname = recordUrl.pathname.slice(0, -"/.shell/".length);
  recordUrl.search = "";
  recordUrl.hash = "";
  const routedName = currentDocumentName(recordUrl.pathname);
  if (routedName === null) {
    refuse("The record name cannot be read from this route.");
    return null;
  }
  const recordBase = recordUrl.toString();

  page.getElementById("seat-value")!.textContent = seat;
  page.querySelector<HTMLElement>(".seat-marker")!.dataset["seatKind"] = seat.includes("/") ? "agent" : "human";
  page.getElementById("record-name")!.textContent = routedName;
  page.querySelector<HTMLElement>("#record-path-disclosure > summary")!
    .setAttribute("aria-label", `Show path for ${routedName}`);
  setConnection("connecting", "Connecting to the record.");

  const win = page.defaultView;
  const shellHistory = opts.history ?? win?.history;
  const receipt = page.getElementById("birth-receipt")!;
  const receiptKey = `newsprint:birth-receipt:${routedName}`;
  try {
    const note = win?.localStorage.getItem(receiptKey);
    if (note !== null && note !== undefined) {
      page.getElementById("birth-receipt-text")!.textContent = note;
      receipt.hidden = false;
    }
  } catch {}
  const dismissReceipt = (): void => {
    try { win?.localStorage.removeItem(receiptKey); } catch {}
    receipt.hidden = true;
  };
  page.getElementById("birth-receipt-dismiss")!.addEventListener("click", dismissReceipt);
  const themeHost = page.getElementById("theme-control-host")!;
  const theme = win !== null && typeof win.matchMedia === "function"
    ? installThemeControl(themeHost, { win })
    : null;

  let documents: Awaited<ReturnType<typeof fetchDocuments>>;
  let record: Awaited<ReturnType<typeof readRecord>>;
  try {
    [documents, record] = await Promise.all([
      fetchDocuments(url.origin, doFetch),
      readRecord(recordBase, doFetch),
    ]);
  } catch (error) {
    refuse(messageOf(error));
    theme?.destroy();
    return null;
  }

  const shelfRecord = documents.docs.find((doc) => doc.name === routedName);
  page.getElementById("record-path")!.textContent = documents.error === undefined && shelfRecord !== undefined
    ? shelfRecord.path
    : "Path unavailable.";

  const files = asFiles(record.txns);
  const skips = skipCollector();
  let client: Client;
  try {
    client = new Client(seat, JSON.stringify(record.base), files, skips.sink);
  } catch (error) {
    refuse(messageOf(error));
    theme?.destroy();
    return null;
  }

  let writeFailure = false;
  const poster = createReliablePoster({
    butler: () => recordBase,
    fetch: doFetch,
    ...(win?.navigator.sendBeacon === undefined
      ? {}
      : { sendBeacon: win.navigator.sendBeacon.bind(win.navigator) }),
    onFailing: (reason, pending) => {
      writeFailure = true;
      showNotice(
        `${reason}. ${pending} edit${pending === 1 ? " is" : "s are"} not in the record.`,
        "Not saving",
        "write",
      );
      setConnection("failed", reason);
    },
    onHealthy: () => {
      if (!writeFailure) return;
      writeFailure = false;
      if (noticeOwner === "write") {
        renderStatusNotice(refusal, null);
        noticeOwner = null;
      }
      setConnection("connected", "Connected to the record.");
    },
  });
  const scheduler = createCommitScheduler({
    commitLocal: (txn, door) => client.commitLocal(txn, door),
    post: poster.post,
  });

  let editor: Editor | null = null;
  const removedPassage = createRemovedPassagePresenter({
    host: page.getElementById("named-absences")!,
    locate: (position) => {
      if (editor === null) return null;
      for (const offset of [position, Math.max(0, position - 1), position + 1]) {
        try {
          const handle = editor.blockHandleAt(offset);
          const element = handle === null ? null : page.getElementById(handle);
          if (element !== null) return element;
        } catch {}
      }
      return typeof editorHost.scrollIntoView === "function" ? editorHost : null;
    },
  });
  const repaintName = (): void => {
    const title = contentsEntries(editorHost).find((entry) => entry.level === 1)?.title ?? routedName;
    page.getElementById("record-name")!.textContent = title;
    page.querySelector<HTMLElement>("#record-path-disclosure > summary")!
      .setAttribute("aria-label", `Show path for ${title}`);
  };
  const mount = createMount({
    agent: seat,
    alloc: seatAllocator(seat, files.map((file) => file.name)),
    shelf: () => documents.error === undefined ? shelfFromEntries(documents.docs) : null,
    onSkip: skips.sink,
    onRepaint: repaintName,
  });
  try {
    editor = mount(client.doc, editorHost, {
      onCommit: scheduler.onCommit,
      onPassageArrival: (handle) => {
        try {
          const target = editor?.resolveBlockHandle(handle) ?? null;
          if (target !== null && !target.exact) removedPassage.show(target.position);
          else removedPassage.clear();
        } catch {
          removedPassage.clear();
        }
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
    refuse(messageOf(error));
    theme?.destroy();
    return null;
  }
  repaintName();

  const live = createLiveSync({ editor, client, scheduler });
  const onCompositionStart = (): void => { scheduler.setComposing(true); };
  const onCompositionEnd = (): void => {
    scheduler.setComposing(false);
    live.compositionEnded();
  };
  editorHost.addEventListener("compositionstart", onCompositionStart);
  editorHost.addEventListener("compositionend", onCompositionEnd);
  const removeKeyboardNavigation = installKeyboardNavigation(page);
  const regionSkip = page.getElementById("region-skip")!;
  const onRegionSkip = (event: Event): void => { focusNextRegion(page, (event as MouseEvent).shiftKey); };
  regionSkip.addEventListener("click", onRegionSkip);

  const back = page.getElementById("go-back") as HTMLButtonElement;
  back.hidden = (shellHistory?.length ?? 1) <= 1;
  const onBack = (): void => { shellHistory?.back(); };
  back.addEventListener("click", onBack);

  const refresh = async (): Promise<void> => {
    try {
      const response = await doFetch(`${recordBase}/txns`);
      if (!response.ok) throw new Error(`${recordBase}/txns answered ${response.status}`);
      const body = await response.json() as { txns?: unknown };
      if (!Array.isArray(body.txns)) throw new Error(`${recordBase}/txns did not return transactions`);
      const known = new Set(client.files().map((file) => file.name));
      const fresh = asFiles(body.txns as { name: string; content: unknown }[])
        .filter((file) => !known.has(file.name))
        .sort(compareOrder);
      if (fresh.length === 0) return;
      client.integrate(fresh);
      editor!.observeIds(fresh.map((file) => txnOf(parseAnyTxn(file.json))), { resolveAgainst: client.doc });
      live.boundary.peerArrived();
    } catch (error) {
      refuse(messageOf(error), "Live updates stopped");
    }
  };

  const openEventSource = opts.openEventSource
    ?? ((href: string): ShellEventSource => new EventSource(href));
  let stream: ShellEventSource | null = null;
  try {
    stream = openEventSource(`${recordBase}/events?${new URLSearchParams({ as: seat })}`);
    stream.addEventListener("open", () => {
      setConnection("connected", "Connected to the record.");
      if (noticeOwner === "connection") {
        renderStatusNotice(refusal, null);
        noticeOwner = null;
      }
    });
    stream.addEventListener("error", () => { refuse("The live record stream is not answering.", "Live updates stopped"); });
    const onArrival: EventListener = () => { void refresh(); };
    stream.addEventListener("txn", onArrival);
    stream.addEventListener("mention", onArrival);
  } catch (error) {
    refuse(messageOf(error), "Live updates stopped");
  }

  const flush = (): void => {
    scheduler.flush();
    poster.flushForUnload();
    stream?.close();
  };
  win?.addEventListener("pagehide", flush);
  win?.addEventListener("beforeunload", flush);
  bootStatus.hidden = true;

  return {
    client,
    destroy: () => {
      flush();
      win?.removeEventListener("pagehide", flush);
      win?.removeEventListener("beforeunload", flush);
      editorHost.removeEventListener("compositionstart", onCompositionStart);
      editorHost.removeEventListener("compositionend", onCompositionEnd);
      regionSkip.removeEventListener("click", onRegionSkip);
      back.removeEventListener("click", onBack);
      page.getElementById("birth-receipt-dismiss")!.removeEventListener("click", dismissReceipt);
      removeKeyboardNavigation();
      removedPassage.destroy();
      theme?.destroy();
      editor?.destroy();
    },
  };
};
