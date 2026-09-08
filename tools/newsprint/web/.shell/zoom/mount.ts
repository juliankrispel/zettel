// The page, as a decorator over the editor mount.
//
// `bootShell`'s `onRecordMounted` hands back the record and its client but NOT the editor, and
// marks and the selection float both need the editor. Wrapping the mount is how every other shell
// layer solves that (block-menu.ts:11, toolbar.ts:11, margin.ts:1273): call the inner mount, take
// the editor it returns, decorate it, and monkey-patch `destroy` so the decoration is torn down
// with it. Doing it this way also means a record swap re-binds automatically -- boot destroys the
// old editor and mounts a new one, and each carries its own page chrome.

import type { Client } from "@zettel/collaboration";
import type { Editor } from "@zettel/editor";
import type { Doc } from "@zettel/model";
import type { EditorMount, EditorMountCallbacks } from "../../editor-mount-contract.ts";
import type { EditorMountSession } from "../../editor-mount.ts";
import type { PresenceSeat } from "../../record-tools.tsx";
import type { Level } from "./levels.ts";
import { bindMarks, paintOwedAnchors } from "./marks.ts";
import { mountFoot, owedState } from "./page.ts";
import { mountSelectionFloat } from "./select.ts";
import { mountSidebar } from "./sidebar.ts";
import { mountTopBar } from "./topbar.ts";

type CreateEditorMount = (session: EditorMountSession) => EditorMount;

export interface ZoomPageOptions {
  readonly topbarHost: HTMLElement;
  readonly footHost: HTMLElement;
  readonly seat: string;
  /**
   * Widened to the whole `Level` union (FIX 4b, was `PassageLevel | ConversationLevel`): the
   * crumb's record segment reaches the document level through this same door -- `main.ts`'s
   * `router.go`, exactly the route every other zoom-in call already takes, rather than a second
   * routing path invented just for the crumb.
   */
  readonly go: (level: Level) => void;
  readonly title: () => string;
  /**
   * LIVE-REFRESH HOOK (review finding, task 4 follow-up). `made.subscribe(repaint)` below
   * already fires on every commit the editor sees, local OR remote -- but nothing told a
   * conversation page open beside it, so a reply from a peer sat unrendered until the reader
   * navigated away and back. Optional: every caller that never opens a conversation (or every
   * test in this file) is unaffected. `main.ts` wires this to `() => conversation.refresh()`,
   * which IS a no-op while no conversation is shown -- but only because `conversation.hide()`
   * clears `conversation/mount.ts`'s internal `handle`, which is what `paint()`'s
   * `handle === null` guard actually checks (C1, final review: `hide()` used to leave `handle`
   * set, so this hook kept doing full work into a hidden host after every close). This file does
   * not need to know any of that; it only needs to call whatever it is given, every time the doc
   * under the reader changes.
   */
  readonly onCommit?: () => void;
}

export interface ZoomPage {
  readonly mount: CreateEditorMount;
  setPresence(seats: readonly PresenceSeat[]): void;
  /**
   * WIDENED FOR THE CONVERSATION LEVEL (Task 4). `bootShell`'s `onRecordMounted` hands back both
   * the record name and its `Client`; `main.ts` needs the client to build the `doc`/`files`
   * closures `mountConversationPage` reads from (`client.doc`, `client.files()`) -- txn files are
   * not reachable any other way at that call site. This page's own chrome (topbar/sidebar/foot)
   * has no use for the client itself; it is carried through purely so the call site can pass it
   * without an excess-argument error.
   */
  opened(name: string, client: Client): void;
  closed(): void;
  /**
   * FIX 4b (owner findings, 2026-09-08): tells the crumb whether a conversation is open and, if
   * so, what to call it. `main.ts`'s level router calls this from its own `paint(level)` --
   * `label` is `null` at every level but conversation, and the conversation's own passage
   * (`ConversationPage.label()`) once one is open. `null` clears it back to the plain `Library ›
   * <record>` crumb this page has always shown.
   */
  setConversation(label: string | null): void;
  destroy(): void;
}

export const withZoomPage = (
  createMount: CreateEditorMount,
  opts: ZoomPageOptions,
): ZoomPage => {
  // Derived from the topbar host's own document rather than added to ZoomPageOptions -- the page
  // (index.html) already builds `#zoom-sidebar` as static markup and `#zoom-nav-toggle` is painted
  // by mountTopBar below, before either lookup below runs, so there is nothing here that a caller
  // needs to hand in.
  const pageDoc = opts.topbarHost.ownerDocument;
  const win = pageDoc.defaultView ?? window;

  // MOUNTED FIRST: `#zoom-nav-toggle` doesn't exist until this runs, and mountSidebar (next)
  // needs the real node.
  const topbar = mountTopBar({
    host: opts.topbarHost,
    openOwed: (thread) => opts.go({ kind: "conversation", handle: thread }),
    followLibrary: () => { /* a plain link to the shelf route until Z4 */ },
    // FIX 4b: the SAME route every other zoom-in call already takes (`opts.go`, `main.ts`'s
    // `router.go`), not a second path invented for the crumb -- `up()` would also reach Level 0
    // from here today, but only because nothing between here and the document is real yet; `go`
    // names the destination directly instead of relying on that coincidence.
    openDocument: () => opts.go({ kind: "document" }),
  });

  // MOUNTED ONCE, NOT PER EDITOR MOUNT. The sidebar outlives a record swap -- `setRecord` and
  // `setEditor` (below) are how it rebinds to the new record and editor host, not a remount.
  const sidebar = mountSidebar({
    host: pageDoc.getElementById("zoom-sidebar")!,
    // The exact node mountTopBar just created: mountSidebar attaches its OWN click listener to
    // whatever button it is given (sidebar.ts:146-147, committed, not re-implemented here) and
    // does the full open/close + aria-expanded/aria-label bookkeeping itself. `topbar.ts` no
    // longer wires a click here at all (I4, final review) -- there is exactly one owner of this
    // button's click, this one, so nothing to cancel out and nothing else to keep in sync.
    toggle: opts.topbarHost.querySelector<HTMLButtonElement>("#zoom-nav-toggle")!,
    seat: opts.seat,
    origin: win.location.origin,
    win,
    // No `shelf.ts` import here: fence.test.ts forbids any zoom module but boot.ts from reaching
    // it. What this reimplements by hand is `shelf.ts:83-86`'s `shellPathFor(name)` (`/${path}/`),
    // for the record being switched TO -- not main.ts's own `recordUrl` just below, which strips
    // a trailing `zoom/` off THIS page's own URL for a different purpose (bootShell's fetch).
    openRecord: (name) => {
      const target = new URL(win.location.href);
      target.pathname = `/${name.split("/").filter(Boolean).map(encodeURIComponent).join("/")}/zoom/`;
      win.location.assign(target.toString());
    },
  });

  const foot = mountFoot(opts.footHost, (thread) => opts.go({ kind: "conversation", handle: thread }));

  // `body[data-nav="open"]` IS THE CSS HOOK zoom.css reads to push `#zoom-frame` over (Task 5
  // Step 4). Driven by a MutationObserver on the sidebar's own `hidden` attribute -- the source
  // of truth sidebar.ts's `applyOpen()` already sets -- rather than by predicting the toggle from
  // a click, so it stays correct no matter what causes the sidebar to open or close.
  const sidebarHost = pageDoc.getElementById("zoom-sidebar")!;
  const syncNav = (): void => {
    pageDoc.body.dataset["nav"] = sidebarHost.hidden ? "closed" : "open";
  };
  syncNav();
  const navObserver = new MutationObserver(syncNav);
  navObserver.observe(sidebarHost, { attributes: true, attributeFilter: ["hidden"] });

  let present: readonly PresenceSeat[] = [];
  let name = "";
  let editor: Editor | null = null;
  let host: HTMLElement | null = null;
  // FIX 4b: set by `setConversation` (below), read here on every repaint so it survives the
  // editor's own commit-driven repaints rather than being wiped by the next one.
  let conversationLabel: string | null = null;

  const repaint = (): void => {
    if (editor === null || host === null) return;
    const doc: Doc = editor.doc;
    topbar.render({
      title: name,
      libraryHref: "/",
      present,
      self: opts.seat,
      owed: owedState(doc, opts.seat),
      // The connection element is bootShell's; this reads its state rather than duplicating the
      // stream, and prints one word only in the one state that earns a word.
      degraded: opts.topbarHost.ownerDocument
        .getElementById("connection")?.dataset["state"] === "degraded",
      conversation: conversationLabel === null ? null : { label: conversationLabel },
    });
    foot.render(doc);
    paintOwedAnchors(host, doc, opts.seat);
    // LAST, AFTER THIS PAGE'S OWN CHROME IS UP TO DATE: a conversation page (if one is open) is
    // reading the same doc/files this repaint just derived its own state from.
    opts.onCommit?.();
  };

  const mount: CreateEditorMount = (session) => {
    const inner = createMount(session);
    return (record, element, callbacks: EditorMountCallbacks) => {
      const made = inner(record, element, callbacks);
      editor = made;
      host = element;
      sidebar.setEditor(element);
      sidebar.render();

      const float = session.alloc === undefined ? null : mountSelectionFloat({
        editorHost: element,
        editor: () => editor,
        alloc: session.alloc,
        openConversation: (handle) => opts.go({ kind: "conversation", handle }),
        onRefusal: callbacks.onRefusal,
      });
      const marks = bindMarks({
        editorHost: element,
        doc: () => made.doc,
        go: opts.go,
      });

      // The record changes under the reader as peers write; the chrome derives from the doc, so
      // it must repaint on every commit, not only on mount.
      const unsubscribe = made.subscribe(repaint);
      repaint();

      let liveEditor = true;
      const destroy = made.destroy.bind(made);
      made.destroy = () => {
        if (!liveEditor) return;
        liveEditor = false;
        try {
          unsubscribe();
          marks.destroy();
          float?.destroy();
        } finally {
          if (editor === made) {
            editor = null;
            host = null;
            sidebar.setEditor(null);
          }
          destroy();
        }
      };
      return made;
    };
  };

  return {
    mount,
    setPresence: (seats) => { present = seats; repaint(); },
    opened: (record, _client) => { name = record; sidebar.setRecord(record); repaint(); },
    closed: () => { editor = null; host = null; sidebar.setRecord(null); },
    setConversation: (label) => { conversationLabel = label; repaint(); },
    destroy: () => {
      navObserver.disconnect();
      // ORDER IS LOAD-BEARING: sidebar BEFORE topbar. `sidebar.destroy()` removes its click
      // listener from `#zoom-nav-toggle` -- a node topbar created and owns -- and `topbar.destroy()`
      // tears its whole host down with `host.replaceChildren()`. Sidebar must get its own teardown
      // done against that node before topbar clears it out from under it; reversing this pairs a
      // node topbar has already discarded with a destroy that still expects to find it.
      sidebar.destroy();
      foot.destroy();
      topbar.destroy();
    },
  };
};
