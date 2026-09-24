import { chooseMentionHire } from "./conversation/hire.ts";
// The page, as a decorator over the editor mount.
//
// `bootShell`'s `onRecordMounted` hands back the record and its client but NOT the editor, and
// marks and the selection float both need the editor. Wrapping the mount is how every other shell
// layer solves that (block-menu.ts:11, toolbar.ts:11, margin.ts:1273): call the inner mount, take
// the editor it returns, decorate it, and monkey-patch `destroy` so the decoration is torn down
// with it. Doing it this way also means a record swap re-binds automatically -- boot destroys the
// old editor and mounts a new one, and each carries its own page chrome.

import { titleOf } from "../../../../zettel-cli/src/shelf-state.ts";
import type { Client } from "@zettel/collaboration";
import type { Editor } from "@zettel/editor";
import type { Doc } from "@zettel/model";
import type { EditorMount, EditorMountCallbacks } from "../../editor-mount-contract.ts";
import type { EditorMountSession } from "../../editor-mount.ts";
import type { PresenceSeat } from "../../record-tools.tsx";
import type { Level } from "./levels.ts";
import { backLabel, mountBack } from "./back.ts";
import { decideSuggestion } from "./conversation/decision.ts";
import { mountComposer, type Composer, type ComposerTarget } from "./conversation/composer.ts";
import { mountConversationFoot, type ConversationFoot } from "./conversation/foot.ts";
import { createTimeLookup } from "./conversation/times.ts";
import { paintConversations, paintOwedAnchors } from "./marks.ts";
import { mountPassageDoor, type PassageDoor } from "./door.ts";
import { mountFoot, owedState } from "./page.ts";
import { mountSelectionFloat } from "./select.ts";
import { mountSuggestionMarks, suggestionDecorations } from "./suggestion-marks.ts";
import { mountSidebar } from "./sidebar.ts";
import { offsetOf, readingOf } from "@zettel/model";
import { txnFromJson, writeRangeOfName } from "@zettel/collaboration";
import { project, wordAlignedTree } from "@zettel/projection";
import { renderInert } from "@zettel/view-dom";
import { openAttentionReadLedger } from "../../attention-persistence.ts";
import { blocksRemoved, blocksShowingChange, blocksWithRemovals, blocksWritten, changeStops, kindOf } from "./change-review.ts";
import { mountChangeReview, type ChangeReview } from "./change-review-mount.ts";
import { mountQuickFind } from "./find.ts";
import { findCandidates } from "./find-sources.ts";
import { mountTopBar } from "./topbar.ts";
import { mountReviewQueue, type ReviewReply } from "./review-queue.ts";
import { fetchKnownSeats, grantThenCatchUp } from "./conversation/known-seats.ts";
import { desktopTrash, desktopRename, mountDesktopTitlebar } from "../desktop-host.ts";

type CreateEditorMount = (session: EditorMountSession) => EditorMount;

export interface ZoomPageOptions {
  readonly openPeople?: () => void;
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
  readonly openUpdate?: (reply: ReviewReply) => void;
  readonly openRecord?: (name: string) => void;
  /**
   * Climb one level -- `main.ts`'s `router.up()`, handed in rather than re-derived.
   *
   * The gutter's way back (board 2B8-0) is THE SAME ACT as Escape, so it must be the same call.
   * A second route that computed the parent level itself would be a second idea of where "up" is,
   * free to disagree with the one the keyboard uses.
   */
  readonly up: () => void;
  /**
   * The reader activated crumb segment `index` of the trail last handed to `setTrail`. `main.ts`
   * turns that into a level; this page does not know what its own crumb names.
   */
  readonly openTrail: (index: number) => void;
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
  /**
   * WHERE THE COMPOSER LIVES, AND WHY IT IS ITS OWN ELEMENT (Task 3, composer plan). It must be a
   * permanent SIBLING of the turns list, never a child of it: `conversation/view.ts:150` does
   * `host.replaceChildren(head, rule, ...turns)` on every commit, so a composer mounted inside
   * that host would be torn out and rebuilt -- destroying an unsent draft and the caret with it --
   * the moment a peer's reply landed mid-keystroke. `main.ts` splits `#zoom-conversation` into
   * `#zoom-convo-body` (the turns) and `#zoom-composer` (this), and only the body is ever replaced.
   */
  readonly composerHost: HTMLElement;
  /**
   * WHERE THE WAY BACK LIVES: the empty gutter left of the reading column, which is the space
   * spec §3 retired the margin lane out of. Its own element, built by `main.ts` inside
   * `#zoom-conversation` so that it is present at exactly the levels that have a parent, and a
   * permanent sibling of the turns for the same reason the composer is one.
   */
  readonly backHost: HTMLElement;
  /**
   * The foot's second row -- what is owed, and Resolve (board 2B8-0). A sibling of
   * `composerHost`, not a child: `conversation/foot.ts` and `conversation/composer.ts` own one
   * element each and neither may replace the other's children.
   */
  readonly footRowHost: HTMLElement;
  /**
   * The composer sent a reply; `main.ts` wires this to `() => conversation.scrollToLast()`. A
   * conversation long enough to scroll would otherwise put the reply this seat just sent below
   * the fold. Optional for the same reason `onCommit` is: a caller that never opens a
   * conversation has nothing to scroll.
   */
  readonly onReplySent?: (target: ComposerTarget) => void;
  readonly onClearReference?: () => void;
}

export interface ZoomPage {
  readonly mount: CreateEditorMount;
  setPresence(seats: readonly PresenceSeat[]): void;
  /** The seats the open record has GRANTED (2026-09-14): the `@` menu's third half, from `/doc`. */
  setGranted(seats: readonly string[]): void;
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
   * THE CRUMB'S SEGMENTS AFTER THE RECORD, one per level below the document (spec §2). `main.ts`'s
   * level router calls this from its own `paint(level)`: empty at Level 0, `[passage]` at Level 2,
   * `[passage, "archivist, 3h ago"]` at Level 3. Empty returns to the record's crumb.
   * Staff supplies its own root, independent of the open record.
   *
   * WAS `setConversation(label: string | null)` (FIX 4b), which could carry exactly one segment.
   * Level 3 needs two, and dropping the passage to make room would have said a branch is a child
   * of the record.
   */
  setTrail(trail: readonly string[], root?: "record" | "staff"): void;
  /**
   * WHAT THE COMPOSER ANSWERS -- the thread at Level 2, a named turn inside it at Level 3. `null`
   * hides it: every other level, and before a client exists. Mirrors `setTrail`'s own convention,
   * and for the same reason: the open node is known only to `main.ts`'s level router, and the
   * composer is built one file away, inside the editor-mount closure where `session.alloc` lives.
   */
  setComposerTarget(target: ComposerTarget | null): void;
  /**
   * Put the caret in the composer. `main.ts` calls this when the reader activates `Reply` on a
   * turn -- targeting a field the reader then has to click into is half a gesture.
   */
  focusComposer(): void;
  askHere(seat?: string): void;
  decide(handle: string, verb: "accept" | "reject"): void;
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
    openUpdates: () => review.start(),
    // FIX 4b: the SAME route every other zoom-in call already takes (`opts.go`, `main.ts`'s
    // `router.go`), not a second path invented for the crumb -- `up()` would also reach Level 0
    // from here today, but only because nothing between here and the document is real yet; `go`
    // names the destination directly instead of relying on that coincidence.
    openDocument: () => opts.go({ kind: "document" }),
    // A PARENT SEGMENT IS A DOOR, and where it goes is the level router's business, not the bar's.
    // `opts.openTrail` is `main.ts`'s own mapping from "the reader activated segment i" to a
    // `Level` -- built from the same array this page just handed the bar, so the two cannot drift.
    openTrail: (index) => opts.openTrail(index),
    // THE PANE OWNS THE DOOR; THE BAR OWNS THE CONTROL. `sidebar` is constructed below — the top
    // bar has to exist first, because `#zoom-nav-toggle` is its child — and this closure is only
    // ever called by a reader pressing the menu, long after both are up.
    setArchived: (archived) => { void changeArchive(name, archived); },
    // Resolved once at mount: the bridge is a property of the host this page is running in, and
    // it cannot appear or vanish while a window is open.
    rename: desktopRename(win),
    trash: desktopTrash(win),
    people: opts.openPeople,
    hasUnsentReply: () => composer?.hasUnsent() ?? false,
    showUnsentReply: () => composer?.showUnsent(),
  });

  const openRecord = (record: string): void => {
    if (record === name) opts.go({ kind: "document" });
    else opts.openRecord?.(record);
  };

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
    openRecord,
    // SHOW CHANGES OPENS, THEN WALKS. The record has to be on screen before its passages can be
    // stepped through, and the walk is built from the record's OWN acts -- so the request is held
    // here until `opened` hands back the client that can answer it.
    // THE RECORD MAY ALREADY BE THE ONE ON SCREEN, and then nothing opens: `opened` fires on a
    // record SWAP, so waiting for it meant "Show changes" on the record you are already reading
    // did nothing at all (seen on screen, 2026-09-22). Walk what is here; otherwise open it and
    // walk when its client arrives.
    showChanges: (record) => {
      // THE SHELF HAS SAID ITS PIECE. A walk is about the text, and the margin the bubble hangs in
      // is the space the open shelf was taking (owner, 2026-09-23).
      if (sidebar.isOpen()) sidebar.toggle();
      if (record === name && currentClient !== null) return void startWalk(record, currentClient);
      walkWhenOpen = record;
      openRecord(record);
    },
    openFind: () => quickFind.open(),
    onRecordsChanged: () => repaint(),
    // Read the editor, whose synchronous subscription precedes the client's commit fold.
    document: () => editor?.doc ?? null,
  });

  /** A shelf row asked to walk this record's changes; honoured once its client arrives. */
  let walkWhenOpen: string | null = null;
  let walk: ChangeReview | null = null;

  const startWalk = async (record: string, client: Client): Promise<void> => {
    walk?.close();
    walk = null;
    const files = client.files();
    const ledger = await openAttentionReadLedger({
      record, reader: opts.seat, initialFiles: files.map((file) => file.name),
    });
    // WHICH BLOCKS EACH TRANSACTION WROTE -- not every block it named. `footprintOf` answers the
    // second question (it exists for fading, where an append's ANCHOR block is rightly included),
    // and using it here stopped the reader at paragraphs nobody had touched. `blocksWritten` walks
    // inserted content and deleted ids only; the id-to-block lookup below is `footprintOf`'s own,
    // including its documented hazard: `blockInfo` FIRST, because `blockAt` is a caret lookup and
    // returns the block BEFORE a marker when handed that marker's own offset.
    const reading = readingOf(client.doc);
    // A WORD FROM A BLOCK SOMEBODY REMOVED still belongs to that block. The live reading cannot
    // say so -- a dead marker has no live offset, and `blockInfo` answers with the block BEFORE it
    // -- so a removed passage's stop landed on the paragraph above, which is where its words
    // looked like they belonged too (owner, on screen, 2026-09-24). One pass over the store,
    // tracking the last marker seen alive OR dead, is the answer the tombstones themselves give.
    const buried = new Map<string, string>();
    {
      let block: string | null = null;
      for (const run of client.doc.store.runs()) {
        if (run.kind === "marker") {
          block = `${run.id.agent}:${run.id.counter}`;
          // A DEAD MARKER NAMES ITS OWN BLOCK. `remove` deletes the marker along with the words,
          // so the marker's id is one of the ids the walk looks up -- and the live reading answers
          // with the block BEFORE it, which is how a removed passage's stop landed on its
          // neighbour while its own struck block sat right below, unvisited.
          if (run.deleted === true) buried.set(block, block);
          continue;
        }
        if (run.deleted !== true || run.kind !== "text" || block === null) continue;
        for (let i = 0; i < run.text.length; i += 1) {
          buried.set(`${run.startId.agent}:${run.startId.counter + i}`, block);
        }
      }
    }
    const blockOf = (id: { readonly agent: string; readonly counter: number }): string | null => {
      const gone = buried.get(`${id.agent}:${id.counter}`);
      if (gone !== undefined) return gone;
      if (offsetOf(client.doc, id) === null) return null;
      const info = reading.blockInfo(id);
      const marker = info !== null ? info.markerId : reading.blockAt(offsetOf(client.doc, id)!);
      return marker === null || marker === undefined ? null : `${marker.agent}:${marker.counter}`;
    };
    const acts = files.flatMap((file) => {
      try {
        const txn = txnFromJson(file.json);
        return [{
          file: file.name,
          seat: txn.agent,
          blocks: blocksWritten(txn, blockOf),
          kind: kindOf(txn),
          // A CLAIM, NOT A MEASUREMENT: the envelope carries whatever clock its writer felt like
          // carrying, and nothing verifies it. Absent stays absent -- `formatClaimedTime` says
          // "time unclaimed" rather than filling the gap with an arrival time.
          ...(typeof txn.meta.time === "number" ? { time: txn.meta.time } : {}),
        }];
      } catch {
        // A file this build cannot parse contributes no stop; the replay owns the visible warning.
        return [];
      }
    });
    // EVERY WRITE THIS READER HAS NOT SEEN, read straight off the ledger rather than off the
    // stops: the surface is built from this, and the stops are then ordered by the surface, so
    // taking it from them would be a cycle. A reader's own writes are not news to them.
    const unreadChanges = {
      writes: files.flatMap((file) => {
        if (ledger.readFiles.has(file.name)) return [];
        const write = writeRangeOfName(file.name);
        return write === null || write.agent === opts.seat ? [] : [write];
      }),
    };

    // THE DIFF GOES IN THE RECORD, NOT BESIDE IT (owner's ruling, 2026-09-23). While the walk is
    // up, the record is a READ-ONLY rendering of the diff reading: removed words struck where they
    // stood, added words marked, every unread write at once.
    //
    // A `render()`, never a `mount()`. A tombstone occupies no live offset, so a DOM carrying one
    // cannot back an editing surface -- `blockTextOf` and `blockModelTextOf` would disagree over
    // it by construction (packages/view-dom/src/block-text.ts:98-121, which states this as binding
    // on exactly this work). `renderInert` is view-dom's own answer: everything `render()` does
    // minus the line that makes a subtree editable.
    //
    // IT TAKES THE EDITOR'S ID rather than sitting beside it, because 135 selectors across
    // document.css and zoom.css hang off `#editor` and a sibling would inherit none of the
    // record's typography. The live host is parked -- hidden, renamed, otherwise untouched -- and
    // handed back whole when the walk ends; there is exactly one `#editor` at any moment.
    const live = pageDoc.getElementById("editor");
    // GROUPED INTO WORDS before it is painted. `revise` splices at the character, so the reading
    // is character-exact and a surface that renders it node by node shows the letters two versions
    // share -- <del>oe</del>, <del>ot</del> -- struck one at a time (measured in a browser,
    // 2026-09-23). Same rule as the CLI's own rendering, from the same place.
    const aligned = wordAlignedTree(project(client.doc, undefined, { changes: unreadChanges }));
    const surface = renderInert(client.doc, aligned);
    if (live !== null) {
      surface.id = "editor";
      surface.className = live.className;
      live.id = "editor-parked";
      live.hidden = true;
      live.after(surface);
    }
    // DOCUMENT ORDER COMES FROM THE SURFACE, which is what the reader will actually scroll
    // through -- and it is the only rendering that holds a block somebody removed, so a stop there
    // has somewhere to go.
    const order = [...surface.querySelectorAll<HTMLElement>("[data-z]")].map((node) => node.dataset["z"]!);
    const stops = changeStops({ acts, read: ledger.readFiles, reader: client.agent, order });

    const restore = (): void => {
      surface.remove();
      if (live === null) return;
      live.id = "editor";
      live.hidden = false;
    };

    // THE WORD FOLLOWS THE RENDERING. `kindOf` reads the transaction, which is right about the
    // WRITE and can be wrong about the screen: a passage added and then partly deleted, both while
    // this reader was away, shows nothing struck -- the removed text was never live for them -- yet
    // the line said "rewrote this passage" over it (owner, on screen, 2026-09-23).
    const removals = blocksWithRemovals(aligned);
    const gone = blocksRemoved(aligned);
    // A STOP MUST HAVE SOMETHING TO SHOW. A block whose only change is in its CHILDREN -- a list
    // that arrived whole -- marks nothing of its own, so walking to it shows the reader an empty
    // element and counts it against them. Its items are stops in their own right; the files it
    // touched are acknowledged on acceptance, like any other passage the walk cannot reach.
    const visible = blocksShowingChange(aligned);
    const shown = stops.filter((stop) => visible.has(stop.block)).map((stop) => ({
      ...stop,
      // "removed" is not a stronger "rewrote": a rewritten passage is still there to read.
      kind: gone.has(stop.block) ? "removed" as const
        : removals.has(stop.block) ? "rewrote" as const : "added" as const,
    }));

    walk = mountChangeReview({
      host: pageDoc.body,
      // THE RECORD STEPS BACK WHILE ONE PASSAGE IS IN HAND (owner, 2026-09-23): the dimming is CSS
      // over the blocks the review surface renders, and it leaves with the walk.
      dim: surface,
      // Passages are looked up HERE, not in the page: the parked editor still holds a block for
      // every `data-z` this walk names, earlier in document order, and a page-wide query would
      // find those -- scrolling a hidden element and lighting a passage nobody can see.
      root: surface,
      onEnd: restore,
      stops: shown,
      // THE SAME LEDGER THE SHELF PROJECTS FROM: reaching a passage clears its files here, which is
      // what makes the row go quiet. Nothing is written to the record.
      // THE SHELF IS TOLD, NOT LEFT TO NOTICE. Marking files read changes what the projection
      // would say, and the shelf only re-projects when it paints -- so a reader who walked every
      // change still saw the row wearing its disc (owner, 2026-09-23).
      markRead: (marked) => {
        ledger.markRead([...marked]);
        void ledger.flushed().then(() => sidebar.refreshMarks());
      },
      // ACCEPTING THE WALK CLEARS THE RECORD, not only the passages it could show. Some unread
      // writes never become stops -- a write whose blocks the document no longer holds, one that
      // touched only an anchor, one whose passage arrived and left while this reader was away --
      // and leaving those unacknowledged left the row marked for changes no walk could ever
      // reach, with no way out but Dismiss.
      onAccepted: () => {
        const walked = new Set(stops.flatMap((stop) => stop.files));
        const unreachable = files
          .map((file) => file.name)
          .filter((name) => walked.has(name) === false && ledger.readFiles.has(name) === false);
        const mine = new Set(acts.filter((act) => act.seat === client.agent).map((act) => act.file));
        const leftover = unreachable.filter((name) => !mine.has(name));
        if (leftover.length > 0) { ledger.markRead(leftover); }
        void ledger.flushed().then(() => sidebar.refreshMarks());
      },
    });
  };

  const archiveNotice = pageDoc.createElement("div");
  archiveNotice.className = "zoom-archive-notice";
  archiveNotice.hidden = true;
  const archiveMessage = pageDoc.createElement("span");
  archiveMessage.setAttribute("role", "status");
  const undoArchive = pageDoc.createElement("button");
  undoArchive.type = "button";
  undoArchive.textContent = "Undo";
  const dismissArchive = pageDoc.createElement("button");
  dismissArchive.type = "button";
  dismissArchive.textContent = "Dismiss";
  let archiveTimer: number | undefined;
  let archiveAutoDismiss = false;
  let archiveHovered = false;
  const pauseArchiveDismiss = (): void => { win.clearTimeout(archiveTimer); };
  const scheduleArchiveDismiss = (): void => {
    pauseArchiveDismiss();
    if (!archiveAutoDismiss || archiveNotice.hidden || archiveHovered || archiveNotice.contains(pageDoc.activeElement)) return;
    archiveTimer = win.setTimeout(() => { archiveNotice.hidden = true; }, 8_000);
  };
  archiveNotice.addEventListener("pointerenter", () => { archiveHovered = true; pauseArchiveDismiss(); });
  archiveNotice.addEventListener("pointerleave", () => { archiveHovered = false; scheduleArchiveDismiss(); });
  archiveNotice.addEventListener("focusin", pauseArchiveDismiss);
  archiveNotice.addEventListener("focusout", () => { queueMicrotask(scheduleArchiveDismiss); });
  dismissArchive.onclick = () => { pauseArchiveDismiss(); archiveNotice.hidden = true; };
  archiveNotice.append(archiveMessage, undoArchive, dismissArchive);
  pageDoc.body.append(archiveNotice);
  let archiveBusy = false;
  let archiveDisposed = false;
  const changeArchive = async (record: string, next: boolean): Promise<void> => {
    if (archiveBusy) return;
    archiveBusy = true;
    archiveAutoDismiss = false;
    pauseArchiveDismiss();
    const title = sidebar.rows().find(row => row.name === record)?.title ?? record;
    archiveNotice.hidden = false;
    undoArchive.hidden = true;
    archiveMessage.textContent = next ? "Archiving…" : "Restoring…";
    try {
      const refreshError = await sidebar.setArchived(record, next);
      if (archiveDisposed) return;
      archiveMessage.textContent = `“${title}” ${next ? "archived" : "restored"}.${refreshError === undefined ? "" : ` The list could not refresh: ${refreshError}`}`;
      archiveAutoDismiss = refreshError === undefined;
      scheduleArchiveDismiss();
      undoArchive.hidden = !next;
      undoArchive.onclick = () => { void changeArchive(record, false); };
    } catch (error) {
      if (!archiveDisposed) archiveMessage.textContent = `Could not ${next ? "archive" : "restore"} “${title}”: ${error instanceof Error ? error.message : String(error)}`;
    } finally { archiveBusy = false; }
  };

  // ⌘P. Mounted here with the rest of the page's chrome because everything it offers is already
  // held here: the sidebar's rows, the open record's client, and the editor host this closure
  // rebinds on every record swap. Including archives asks the sidebar to load their titles.
  const quickFind = mountQuickFind({
    host: pageDoc.getElementById("zoom-find")!,
    win,
    loadArchives: () => sidebar.loadArchives(),
    candidates: () => findCandidates({
      documents: sidebar.rows(),
      archived: sidebar.archived(),
      record: name,
      title: sidebar.rows().find((row) => row.current)?.title ?? name,
      doc: currentClient?.doc ?? null,
      editor: pageDoc.getElementById("editor"),
      self: opts.seat,
    }),
    go: (row) => {
      if (row.kind === "record") { openRecord(row.key); return; }
      if (row.kind === "conversation") { opts.go({ kind: "conversation", handle: row.key }); return; }
      if (row.kind === "staff") {
        opts.go({ kind: "staff", seat: row.key });
        return;
      }
      if (row.kind === "place") { opts.go({ kind: "staff" }); return; }
      // A VERB, not a destination: the finder asks the pane to do the thing it already does, so
      // there is one implementation of making a record and ⌘P is a second way to reach it.
      if (row.kind === "act") { sidebar.makeRecord(); return; }
      // A PASSAGE GOES TO THE PROSE, NOT TO LEVEL 1. Level 1 exists to choose among the
      // conversations ON a passage (`levelForPassage`), and most passages have none -- landing a
      // reader on an empty chooser is not what "where was that paragraph" asked for. So this
      // returns to the document and brings the paragraph to the middle of the screen, which is
      // the thing they were looking at when they lost it.
      opts.go({ kind: "document" });
      const block = pageDoc.querySelector<HTMLElement>(`#editor [data-z="${CSS.escape(row.key)}"]`);
      block?.scrollIntoView({ block: "center" });
    },
  });

  const review = mountReviewQueue({
    trigger: opts.topbarHost.querySelector<HTMLButtonElement>(".zoom-state-dot")!,
    seat: opts.seat,
    open: reply => { if (opts.openUpdate) opts.openUpdate(reply); else opts.go(reply.level); },
    changed: () => repaint(),
  });
  const foot = mountFoot(opts.footHost, (thread) => opts.go({ kind: "conversation", handle: thread }));

  // NO EDITOR NEEDED, so it is built here with the rest of the page chrome rather than inside the
  // mount closure: it navigates and never writes, exactly like the passage door.
  const back = mountBack({ host: opts.backHost, up: opts.up });

  // `body[data-nav="open"]` IS THE CSS HOOK zoom.css reads to push `#zoom-frame` over (Task 5
  // Step 4). Driven by a MutationObserver on the sidebar's own `hidden` attribute -- the source
  // of truth sidebar.ts's `applyOpen()` already sets -- rather than by predicting the toggle from
  // a click, so it stays correct no matter what causes the sidebar to open or close.
  const sidebarHost = pageDoc.getElementById("zoom-sidebar")!;
  mountDesktopTitlebar(opts.topbarHost, sidebarHost);
  const syncNav = (): void => {
    pageDoc.body.dataset["nav"] = sidebarHost.hidden ? "closed" : "open";
  };
  syncNav();
  const navObserver = new MutationObserver((changes) => {
    syncNav();
    if (changes.some(change => change.type === "childList")) repaint();
  });
  navObserver.observe(sidebarHost, { attributes: true, attributeFilter: ["hidden"] });
  // THE SHELF'S MARKS ARRIVE AFTER ITS LIST. Read that same projection when the rows land,
  // so the sentence never needs a second ledger read or waits for an unrelated editor commit.
  navObserver.observe(sidebarHost.querySelector(".zoom-sidebar-body")!, { childList: true });
  // THE SIDEBAR SLIDES WHEN THE READER TOGGLES IT, NOT WHEN THE PAGE LOADS. The slide's transitions
  // live under `body[data-nav-motion]`, set only after the initial state has painted: without it
  // every load animated the frame's margin from 0 to 260px -- the whole page slid in from the left,
  // and anything measured in the first quarter second (the passage window, above all) measured a
  // page in motion.
  const motionWindow = pageDoc.defaultView;
  // ARM ONLY ONCE THE INITIAL STATE IS STYLED. Two conditions, each measured failing on its own:
  // `zoom.css` is a <link> main.ts appends at startup and it loads asynchronously -- if motion is
  // armed first, the push lands WITH motion when the sheet arrives and the page slides in from 0;
  // and two animation frames are not two style passes (measured 1ms apart, no recalculation
  // between), so the computed margin is read to force one before the frames start.
  let motionFrame: number | undefined;
  let motionDisposed = false;
  const sheetsLoaded = [...pageDoc.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')]
    .filter((link) => link.sheet === null)
    .map((link) => new Promise<void>((done) => {
      link.addEventListener("load", () => done(), { once: true });
      link.addEventListener("error", () => done(), { once: true });
    }));
  void Promise.all(sheetsLoaded).then(() => {
    if (motionDisposed || motionWindow === null) return;
    const frameHost = pageDoc.getElementById("zoom-frame");
    if (frameHost !== null) void motionWindow.getComputedStyle(frameHost).marginLeft;
    motionFrame = motionWindow.requestAnimationFrame(() => {
      motionFrame = motionWindow.requestAnimationFrame(() => { pageDoc.body.dataset["navMotion"] = ""; });
    });
  });

  let present: readonly PresenceSeat[] = [];
  let granted: readonly string[] = [];
  let name = "";
  let editor: Editor | null = null;
  let host: HTMLElement | null = null;
  // FIX 4b: set by `setTrail` (below), read here on every repaint so it survives the editor's own
  // commit-driven repaints rather than being wiped by the next one.
  let trail: readonly string[] = [];
  let trailRoot: "record" | "staff" = "record";
  // Set by `setComposerTarget`, read on every repaint -- same shape as `trail` above, and for the
  // same reason: the editor's own commit-driven repaints must not wipe it.
  let composer: Composer | null = null;
  let composerTarget: ComposerTarget | null = null;
  // Built inside the editor mount, retained here for repaint().
  let door: PassageDoor | null = null;
  let suggestions: ReturnType<typeof mountSuggestionMarks> | null = null;
  // Same shape and same reason as `composer` above: built inside `mount` because it writes (a
  // resolve is a transaction, so it needs the session's allocator), read from `repaint`.
  let convoFoot: ConversationFoot | null = null;
  // Claimed reply times come from the client's transaction envelopes, not the document.
  let currentClient: Client | null = null;
  // Keep this page's time lookup independent of the conversation renderer's cache.
  const composerTimes = createTimeLookup();

  const repaint = (): void => {
    if (editor === null || host === null) return;
    const doc: Doc = editor.doc;
    const title = titleOf(doc) ?? name;
    review.update(doc, name);
    topbar.render({
      title,
      unread: review.count(),
      changedRecords: sidebar.rows().filter(row => row.name !== name && row.mark === "changed").length,
      present,
      self: opts.seat,
      owed: owedState(doc, opts.seat),
      // The connection element is bootShell's; this reads its state rather than duplicating the
      // stream, and prints one word only in the one state that earns a word.
      degraded: opts.topbarHost.ownerDocument
        .getElementById("connection")?.dataset["state"] === "degraded",
      trail,
      root: trailRoot,
      // Read from the pane's own list rather than kept as a second copy here: the sidebar is what
      // the shelf answers to, and two records of what is put away would disagree the moment one
      // of them missed a repaint.
      archived: sidebar.archived().has(name),
    });
    foot.render(doc);
    paintOwedAnchors(host, doc, opts.seat);
    // THE SAME SUBSCRIPTION, AND IT HAS TO BE. Mark wrappers are rebuilt on a reconcile
    // (view-dom/render.ts: "Re-wrapped fresh every time"), so the ground's hook -- like the owed
    // attribute beside it -- vanishes on the next keystroke unless it is re-applied on every
    // commit. A one-shot pass at mount would ground the marks once and lose them at the first edit.
    paintConversations(host, doc);
    // AND THE DOOR IS RE-PLACED AFTER THEM, NOT BEFORE. It measures a mark's first client rect,
    // so it has to run once the attributes that decide which marks are grounded have landed --
    // and it is also how the door leaves when a level change hides `#editor`, since every branch
    // of `main.ts`'s paint() reaches a chrome setter and every chrome setter repaints.
    door?.refresh();
    suggestions?.refresh();
    if (currentClient !== null) composerTimes.refresh(currentClient.files());
    // THE `@` MENU'S TWO EPHEMERAL HALVES, HANDED OVER ON EVERY REPAINT. `mentionableFrom` takes
    // the roster and the working claims separately because they mean different things: a ROSTER
    // seat is connected right now, a WORKING seat has a durable claim on a thread and may have gone
    // home. `presenceWithWorking` (record-tools.tsx) has already merged them into this one array
    // and marked which is which -- `connected: false` is exactly "represented by a work claim but
    // not in the live roster" -- so splitting them again here reads the merge rather than
    // re-deriving it. The third half, seats that have WRITTEN here, is a fact about the record and
    // the composer reads it from the doc itself at the moment a menu opens.
    composer?.setPresent(
      present.filter((seat) => seat.connected !== false).map((seat) => seat.agent),
      present.filter((seat) => seat.workingThread !== undefined).map((seat) => seat.agent),
      // The fourth half (2026-09-14): what the record has GRANTED, so a seat may be addressed before
      // it has spoken -- `/doc` says it, `boot.ts` relays it, the composer merges it with the rest.
      granted,
    );
    composer?.setThread(composerTarget);
    // AFTER the composer, and reading the SAME doc and the same time lookup: the two halves of the
    // foot are one row on screen and must never be one commit apart.
    convoFoot?.render(composerTarget, doc, composerTimes.of);
    // The way back names the crumb's parent segment, so it is derived from exactly what the bar
    // was just handed -- one crumb, read twice, never computed twice.
    back.render(backLabel(title, trail));
  };

  // Notify only on a commit, never from repaint: onCommit can call setters that repaint.
  // Update chrome first so the conversation callback reads the same committed document.
  const committed = (): void => {
    sidebar.render();
    repaint();
    opts.onCommit?.();
  };

  let decide: ((handle: string, verb: "accept" | "reject") => void) | null = null;

  const mount: CreateEditorMount = (session) => {
    const inner = createMount({ ...session, blockMenu: true, extraDecorations: (doc) => [
      ...(session.extraDecorations?.(doc) ?? []), ...suggestionDecorations(doc),
    ] });
    return (record, element, callbacks: EditorMountCallbacks) => {
      const made = inner(record, element, callbacks);
      editor = made;
      const alloc = session.alloc;
      decide = alloc === undefined ? null : (handle, verb) => {
        try {
          decideSuggestion(made, alloc, handle, verb);
          callbacks.onRefusal();
          // Client state catches up only after dispatch returns (the composer's same ordering).
          opts.onCommit?.();
        } catch (error) {
          callbacks.onRefusal(error instanceof Error ? error.message : String(error));
          throw error; // The decision renders this beside its actions as well as reporting it.
        }
      };
      host = element;
      sidebar.setEditor(element);
      sidebar.render();

      // THE DOOR NEEDS NO ALLOCATOR, so it has no `session.alloc` guard: it navigates and never
      // writes. `bindMarks` used to stand here -- it is gone, along with the geometry hit test and
      // the `Cmd/Ctrl+Enter` binding that a pseudo-element door required (§3A).
      const passageDoor = mountPassageDoor({
        editorHost: element,
        doc: () => made.doc,
        self: opts.seat,
        go: opts.go,
        combineLinks: session.alloc !== undefined,
      });
      const float = session.alloc === undefined ? null : mountSelectionFloat({
        passageDoor,
        editorHost: element,
        editor: () => editor,
        alloc: session.alloc,
        openConversation: (handle) => opts.go({ kind: "conversation", handle }),
        onRefusal: callbacks.onRefusal,
      });
      door = passageDoor;
      const suggestionMarks = mountSuggestionMarks(element, () => made.doc, opts.go, () => currentClient?.files() ?? []);
      suggestions = suggestionMarks;
      // THE SAME GUARD, AND THE SAME ANSWER, AS THE FLOAT ABOVE. No allocator means no composer at
      // all -- declining to mount rather than carrying an `undefined` allocator onward into code
      // that would only discover the absence at send time (AGENTS.md's absence-refuses law).
      const composerInstance = session.alloc === undefined ? null : mountComposer({
        host: opts.composerHost,
        editor: () => editor,
        alloc: session.alloc,
        self: opts.seat,
        founder: session.founder,
        onRefusal: callbacks.onRefusal,
        onResolved: () => opts.go({ kind: "document" }),
        onSent: (target, before) => {
          review.replied(target, before);
          opts.onReplySent?.(target);
        },
        onClearReference: () => opts.onClearReference?.(),
        onShowDraft: (target) => opts.go(target.replyTo === null
          ? { kind: "conversation", handle: target.thread }
          : { kind: "turn", handle: target.replyTo }),
        // ROW 139: who this host has met, and the butler's grant route under this seat -- read
        // lazily through the page's own fetch so a test mount never touches the network. The grant
        // resolves only after this page's allocator has caught up with the counter the host spent
        // signing it, or the reply that follows is refused as a stale tab (412).
        knownSeats: () => fetchKnownSeats(globalThis.fetch),
        chooseHire: chooseMentionHire(opts.composerHost.ownerDocument, { record: () => name, seat: opts.seat, alloc: session.alloc }),
        grant: grantThenCatchUp(globalThis.fetch, { record: () => name, seat: opts.seat, alloc: session.alloc }),
      });
      composer = composerInstance;
      // The foot is a READING now (it states the debt and nothing else), so it needs no allocator
      // and no guard: the act that was here moved into the composer's send menu.
      const footInstance = mountConversationFoot({ host: opts.footRowHost, self: opts.seat });
      convoFoot = footInstance;

      // The record changes under the reader as peers write; the chrome derives from the doc, so
      // it must repaint on every commit, not only on mount. The MOUNT repaint is a repaint and
      // nothing more -- there has been no commit to announce, and `main.ts` re-paints the current
      // level itself from `onRecordMounted` for the deep-link case.
      const unsubscribe = made.subscribe(committed);
      repaint();

      let liveEditor = true;
      const destroy = made.destroy.bind(made);
      made.destroy = () => {
        if (!liveEditor) return;
        liveEditor = false;
        try {
          unsubscribe();
          passageDoor.destroy();
          suggestionMarks.destroy();
          float?.destroy();
          composerInstance?.destroy();
          footInstance?.destroy();
        } finally {
          if (editor === made) {
            editor = null;
            decide = null;
            host = null;
            composer = null;
            convoFoot = null;
            door = null;
            suggestions = null;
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
    setGranted: (seats) => { granted = seats; repaint(); },
    opened: (record, client) => {
      name = record; currentClient = client; sidebar.setRecord(record); repaint();
      // OPENING A RECORD IS HAVING OPENED IT. `markFor` reads "new" from the ABSENCE of this
      // record's ledger scope, and the zoom shell is its own entry -- it does not go through
      // `main.ts`, which opens the ledger as part of opening a record -- so until this line the
      // scope was created only by `startWalk`. A record you had open and were reading kept its
      // ring, offered only Dismiss (a merely-new record has no walk), and, while it stayed new,
      // could never report what anyone changed in it afterwards (owner, on screen, 2026-09-23).
      //
      // Only the FIRST open baselines: `openAttentionReadLedger` treats history already present as
      // read on its first use for a record, which is honest -- you are looking at it -- and on
      // every later open `initialFiles` is ignored, so what arrived since stays unread and the
      // walk still has something to show.
      //
      // THE READER IS THIS PAGE'S SEAT, not the client's agent. The shelf reads and writes this
      // ledger under `opts.seat` (`baselineFresh`, `acknowledgeRecord`), so keying a write by
      // anything else files it where the shelf will never look. The two are the same string in
      // the running app, which is exactly why the divergence could sit here unnoticed.
      void openAttentionReadLedger({
        record, reader: opts.seat, initialFiles: client.files().map((file) => file.name),
      }).then((opening) => opening.flushed()).then(() => sidebar.refreshMarks(), () => {
        // A tab-local ledger that will not open is already reported by the shelf's own read path;
        // an open must not fail because attention state is unavailable.
      });
      if (walkWhenOpen !== record) return;
      walkWhenOpen = null;
      void startWalk(record, client);
    },
    closed: () => { review.reset(); decide = null; editor = null; host = null; composer = null; convoFoot = null; sidebar.setRecord(null); },
    setTrail: (next, root = "record") => { trail = next; trailRoot = root; repaint(); },
    setComposerTarget: (next) => { composerTarget = next; review.setView(next); repaint(); },
    focusComposer: () => composer?.focus(),
    askHere: (seat?: string) => composer?.insertText(seat === undefined ? "@" : `@${seat} `),
    decide: (handle, verb) => decide?.(handle, verb),
    destroy: () => {
      archiveDisposed = true;
      archiveAutoDismiss = false;
      pauseArchiveDismiss();
      archiveNotice.remove();
      navObserver.disconnect();
      motionDisposed = true;
      if (motionFrame !== undefined) motionWindow?.cancelAnimationFrame(motionFrame);
      delete pageDoc.body.dataset["navMotion"];
      // ORDER IS LOAD-BEARING: sidebar BEFORE topbar. `sidebar.destroy()` removes its click
      // listener from `#zoom-nav-toggle` -- a node topbar created and owns -- and `topbar.destroy()`
      // tears its whole host down with `host.replaceChildren()`. Sidebar must get its own teardown
      // done against that node before topbar clears it out from under it; reversing this pairs a
      // node topbar has already discarded with a destroy that still expects to find it.
      quickFind.destroy();
      sidebar.destroy();
      back.destroy();
      foot.destroy();
      review.destroy();
      topbar.destroy();
    },
  };
};
