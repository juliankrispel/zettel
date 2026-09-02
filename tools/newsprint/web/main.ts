import {
  runLength,
  serializePositionId,
  type Allocator,
  type Doc,
} from "@zettel/model";
import { blockKeyAt, boundaryAfterBlock, type Editor } from "@zettel/editor";
import {
  mentionedSeats,
  seatsFromEnvelopes,
  footprintOf,
  RulingRefusedError,
} from "@zettel/marginalia";
import { matchHeadingBinding } from "../../../packages/editor/src/keybindings.ts";
import { h } from "preact";
import { handleVocabularyKeydown } from "./input-rules-wiring.ts";
import { explainDecisionRefusal } from "./decision-refusal.ts";
import { Client } from "@zettel/collaboration";
import { lostDeleteNotice, type BlockedDelete } from "@zettel/collaboration";
import { nextCounterFor } from "@zettel/collaboration";
import { parseAnyTxn, txnOf, rangeStart } from "@zettel/collaboration";
import { createCommitScheduler } from "./commit-scheduler.ts";
import { type PeerRenderBoundary } from "./boundary-render.ts";
import { createLiveSync } from "./live-sync.ts";
import { mountConversation, skipCollector } from "./boot.ts";
import { shelfFromEntries } from "./record-links.ts";
import type { Shelf } from "../../zettel-cli/src/shelf-names.ts";
import { classify, type ThreadView, anchorSummaries } from "./threads.ts";
import { anchorPreviewHost, attachAnchorPreview, type AnchorPreviewState } from "./anchor-preview.tsx";
import { documentsPaneHost, focusDocumentsQuery, hrefFor, renderDocumentsPane } from "./documents-pane.tsx";
import { installRecordLinks } from "./record-links-adapter.ts";
import { createRecordLinkOfferPresenter } from "./record-links-offer.tsx";
import { type BacklinkRow } from "./backlinks-view.tsx";
import { createBacklinksFootPresenter } from "./backlinks-foot.ts";
import { createLeftPaneShell } from "./left-pane-shell.ts";
import {
  currentDocumentName,
  fetchArrangement,
  fetchDocuments,
  type ArrangedGroup,
  type ShelfDocument,
  type UnreadableShelf,
} from "./documents.ts";
import { fetchShelfState, type ShelfState } from "./shelf-state.ts";
import { renderPane } from "./pane.ts";
import { PaneThreadActions } from "./pane-view.tsx";
import { createComposer } from "./composer.ts";
import { deriveAgentWork, mandateFromTxn, type AgentWorkClaim } from "./agent-work.ts";
import { createWriter, MintRefusedError, type Writer } from "./writes.ts";
import { createPaneShell, type PaneShell } from "./pane-shell.ts";
import { createLayoutRefreshScheduler, LAYOUT_CHANGE_EVENT } from "./layout-refresh.ts";
import { mentionableFrom, type MentionableSeat } from "./mention-menu.ts";
import { DOCUMENT_FEATURES, registerSurface, surfaceAt, type SurfaceHandle } from "./surfaces.ts";
import { mountTurnEditor, type TurnEditor } from "./turn-editor.ts";
import { replyBlocksAreEmpty } from "./reply-doc.ts";
import { TURN_EDIT_HOST_CLASS } from "./pane.ts";
import { presenceWithWorking, renderRecordPresence, renderRecordTools, type PresenceSeat } from "./record-tools.tsx";
import {
  buildAttention,
  createArrivalLog,
  unreadThreadMessageCounts,
  type AttentionItem,
  type FeedEntry,
} from "./attention.ts";
import {
  groupWorkingClaims,
  type AttentionPanelHandlers,
  type AttentionPanelState,
} from "./attention-panel.tsx";
import {
  partitionThreads,
  type CommentsRootHandlers,
  type CommentsRootState,
  type CommentsTab,
} from "./comments-root.tsx";
import { renderPaneChrome, type PaneRootState } from "./pane-chrome.tsx";
import { renderPaneButtons, renderArrival } from "./pane-buttons.tsx";
import {
  CLOSED,
  close as closeStack,
  openRoot,
  pop as popStack,
  push as pushStack,
  rootOf,
  showRoot,
  topOf,
  type PaneHeaderSlots,
  type PaneRoot,
  type PaneStackState,
} from "./pane-stack.tsx";
import { createVisibleReadTracker, markOwnArrivalRead, observeReadableVisibility } from "./attention-read.ts";
import { openAttentionReadLedger, type AttentionReadLedger } from "./attention-persistence.ts";
import { classifyTxnActivity } from "./activity.ts";
import { selectorFor } from "./thread-class.ts";
import { attachFloatingToolbar } from "./floating-toolbar.tsx";
import { attachBlockMenu } from "./block-menu.tsx";
import { attachTableTools } from "./table-tools.tsx";
import { attachQuestionTools } from "./question-tools.tsx";
import { openQuestionOtherForm } from "./question-other.tsx";
import { createTableStructureCommands } from "./table-commands.ts";
import { createQuestionStructureCommands } from "./question-commands.ts";
import { focusNextRegion, installKeyboardNavigation, isCommentSelectionShortcut } from "./keyboard-navigation.ts";
import { matchShortcut } from "./shortcuts.ts";
import { installImageIngest } from "./image-ingest.ts";
import { createImageUploadPresenter } from "./image-upload-ui.ts";
import { installImageZoom } from "./image-zoom.ts";
import { parseRemoteSelections, remoteSelectionDecorations, sameSelectionFrames, selectionFrame, type RemoteSelection } from "./selection-presence.ts";
import { createEphemeralPost } from "./ephemeral-post.ts";
import { createReliablePoster, type ReliablePoster, type WireFile } from "./reliable-post.ts";
import {
  createAttributionPainter,
  createAttributionIndexCache,
  idKey,
  type AttributionPainter,
  timestampedCommitLocal,
} from "./attribution.ts";
import { createTableOfContents, type TableOfContents, sectionOf } from "./table-of-contents.ts";
import { createPassageMarker, type PassageMarker } from "./passage-marker.ts";
import {
  createPassageArrivalController,
  type PassageArrivalController,
  type PassageArrivalSource,
  type PassageResolution,
} from "./passage-arrival.ts";
import {
  createPassageHashCoordinator,
  type PassageHashCoordinator,
} from "./passage-hash.ts";
import { scrollPassageIntoView } from "./passage-scroll.ts";
import { createRecordNavigator, type RecordNavigator } from "./navigator.ts";
import { createRemovedPassagePresenter } from "./removed-passage.ts";
import { createFigureCaptionDoors, type FigureCaptionDoors } from "./figure-caption.ts";
import { installThemeControl } from "./theme.ts";
import { renderStatusNotice, renderStatusText, type StatusNotice } from "./status-notice.tsx";
import { actInk, createChangesLedger, createChangesView, createInkCache, type ActInk, type ChangeAct } from "./changes.ts";
import type { ChangesPaneHandlers, ChangesPaneState } from "./changes-pane.tsx";
import { rememberLastRecord } from "./last-record.ts";

// The newsprint surface: doc-agnostic, ONE continuous @zettel/editor mount over the WHOLE
// record -- no data-pos regions, no comments/glosses/marginalia/publish
// pipeline/golden gate (those are homepage-specific organs this surface deliberately does not
// carry -- M1's scope is the blank page: type, and heading keybindings). Wired to the same
// butler transport every other agent uses (GET /doc, GET /txns, POST /txn, SSE /events).

// A blank query param (`?agent=`, the trailing-`=` form) is not null -- see homepage's own
// `nonBlank` for the same reasoning: an empty identity must fall back the same way an absent
// param already does, not silently connect to the butler as anonymous.
const nonBlank = (s: string | null): string | null => (s !== null && s.trim() !== "" ? s : null);
const params = new URLSearchParams(location.search);

// THE PAGE TALKS TO WHERE IT CAME FROM. It is served at `/<name>/` by the same server that holds
// the record, so its own address already says which document it is: the base is this page's
// directory with the trailing slash removed, and every endpoint hangs off that.
//
// This replaces `?butler=<url>`, which existed only because the page used to be served by a
// DIFFERENT process on a different port and had no way to know. A page that reads its own location
// cannot be pointed at the wrong record by a stale bookmark or a mistyped parameter, and there is
// nothing left to forget to pass. The override is GONE rather than deprecated: an override that
// can aim this page at another origin is a way to have the record you are reading and the record
// you are writing disagree, and with one server per person there is no longer a legitimate reason
// to want one. `?as=` is the only parameter this page reads.
const selfBase = (): string => {
  const path = location.pathname.replace(/\/+$/, "");
  return `${location.origin}${path}`;
};
// THE RECORD ON SCREEN, not a constant. `selfBase()` reads it from the URL for the first record;
// a navigation reassigns it before `openRecord` runs, so every fetch, the stream, and the doc
// route all follow. It is a `let` because the page now outlives the record it is showing.
let recordBase = selfBase();

/**
 * A record's own address on this server, built from the SAME path-builder the shelf rows and the
 * record links use -- so the URL a click pushes and the base the page then talks to cannot
 * disagree about what a name means.
 */
const baseForRecord = (name: string): string =>
  `${location.origin}${hrefFor(name, "").replace(/\/+$/, "")}`;

/**
 * The record a URL names, or a refusal.
 *
 * A path this cannot read is not a record with an odd name -- it is a page that does not know
 * which document it is showing, and every fetch, ledger key and stream it went on to open would
 * be addressed to a guess. Absence refuses; it never substitutes.
 */
const requireDocumentName = (pathname: string): string => {
  const name = currentDocumentName(pathname);
  if (name === null) throw new Error("newsprint: document name is missing from the URL");
  return name;
};

const AGENT = nonBlank(params.get("as"));
if (AGENT === null) {
  renderStatusText(document.body, "newsprint: missing ?as= parameter — the URL must name the seat you are writing as");
  throw new Error("newsprint: missing ?as= parameter");
}
export const BIRTH_RECEIPT_PREFIX = "newsprint:birth-receipt:";
const RECORDS_ROUTE = "/.well-known/zettel/records";
// THE LEDGER KEYS ON THE DOCUMENT'S NAME, NOT ITS URL. `?doc=` is gone -- it went with the seat
// claim it used to prove -- and the obvious replacement, this page's own base, carries the PORT.
// Until 2026-08-30 the server bound an ephemeral port, so its origin changed every time it
// restarted, and a key containing the port would silently hand every document a fresh ledger on
// each restart: read marks quietly reappearing as unread, with nothing on screen to say why. As
// of 2026-08-30 the port is stable (9388, docs/records-and-repos.zettel "rung zero" -- the
// front-door slice) -- the old claim was reasonable and is superseded, which is different from
// being wrong.
//
// The name is the stable part regardless. It is derived from the roots rather than from the
// origin, which is exactly the property the shelf exists to give it, and it is unique per
// document on one server -- which is all this key has ever needed to be.
//
// (Reader-local storage is per browser ORIGIN. Before 2026-08-30 an ephemeral port cost this page
// its localStorage across every restart -- a separate consequence of the same port ruling, noted
// where someone would find it. That cost is gone now the origin is stable; keying on the name is
// still right, because "unique per document" was always the reason, not "survives a restart".)
//
// AND IT FOLLOWS THE RECORD, for the same reason `recordBase` does. This was a `const` derived
// from the boot URL, which was true for exactly as long as a record swap meant a page load: the
// read ledger `openRecord` opens is keyed on it, so frozen at boot it would file record B's read
// marks under record A's name -- silently, and permanently. Assigned in one place only, beside
// the base and out of the same string, so the two can never name different records.
let attentionRecord = requireDocumentName(location.pathname);

// WHERE THIS RECORD LIVES ON DISK -- ASKED, NOT PASSED -- AND THE SAME ANSWER BUILDS THE SHELF.
//
// The record panel's commands are pasted into a terminal, so they need the absolute directory,
// which is the one thing this page's own URL does not carry. `?doc=` used to supply it. A second
// address in the query is a second thing that can be wrong: it can name a different record than
// the path does, and nothing on screen would say which one the buttons are talking about.
//
// The shelf at `/` is the server's own answer, keyed by the same name this page is served under,
// so the two cannot drift -- and a bookmarked URL works exactly as well as one `zettel edit`
// printed, which `?doc=` never managed.
//
// This is the SAME `GET /` record-links.ts's `shelfFromEntries` wants (Task 8): one request,
// two derived answers (`composerDocDir` below, and the `Shelf` record links resolve names
// against), never two fetches of the same roster.
//
// Absence here is a REFUSAL, not a substitution: `null` is the value `recordCommands` already
// treats as "record path unavailable", disabling the commands and saying so in the tooltip, and
// it is the same value `recordLinkDecorations` treats as UNCONSTRUCTIBLE rather than "no links"
// (record-links.ts's own doc comment). Neither ever falls back to a guess.
const fetchShelfEntries = async (): Promise<readonly { name: string; path: string }[] | null> => {
  try {
    // This page was just resolved from the server's shelf, so boot can reuse it. The Documents
    // pane's ordinary GET / remains the explicit fresh filesystem read.
    const res = await fetch(new URL("/?cached=1", location.origin));
    if (!res.ok) return null;
    return (await res.json()) as readonly { name: string; path: string }[];
  } catch {
    return null;
  }
};

/**
 * "Referenced by": every other record on this shelf that cites this one (Task 6's route).
 *
 * `null` on any failure -- non-2xx, network error, or a malformed body -- and NEVER `[]`.
 * `[]` means "asked, and the answer is zero"; `null` means "could not ask". Absence refuses; it
 * never substitutes, which here means a failed fetch must not paint the same empty foot a
 * genuinely uncited record does -- see `createBacklinksFootPresenter` (backlinks-foot.ts) for
 * the DOM-visible half of that distinction.
 */
const fetchBacklinks = async (): Promise<readonly BacklinkRow[] | null> => {
  try {
    const res = await fetch(`${recordBase}/backlinks`);
    if (!res.ok) return null;
    const body = (await res.json()) as { backlinks: readonly BacklinkRow[] };
    return body.backlinks;
  } catch {
    return null;
  }
};

const $ = (id: string) => document.getElementById(id)!;

const birthReceiptKey = (name: string): string => BIRTH_RECEIPT_PREFIX + name;
// THE BOOT RECORD'S RECEIPT, deliberately frozen while `attentionRecord` is not. This banner is
// painted once, here, for the record `zettel init` just redirected into -- so the note the
// dismiss button clears has to be that same record's, whatever the reader navigates to next. It
// reads `attentionRecord` before any navigation can have moved it, which is what makes this the
// boot record rather than a stale one.
const receiptKey = birthReceiptKey(attentionRecord);
try {
  const note = localStorage.getItem(receiptKey);
  if (note !== null) {
    $("birth-receipt-text").textContent = note;
    $("birth-receipt").hidden = false;
  }
} catch {}
$("birth-receipt-dismiss").addEventListener("click", () => {
  try { localStorage.removeItem(receiptKey); } catch {}
  $("birth-receipt").hidden = true;
});

const newDocument = $("new-document") as HTMLDetailsElement;
const newDocumentForm = $("new-document-form") as HTMLFormElement;
const newDocumentTitle = $("new-document-title") as HTMLInputElement;
const newDocumentStatus = $("new-document-status");
const newDocumentSubmit = newDocumentForm.querySelector<HTMLButtonElement>("button[type=submit]")!;
newDocument.addEventListener("toggle", () => {
  if (newDocument.open) newDocumentTitle.focus();
});
$("new-document-cancel").addEventListener("click", () => {
  newDocument.open = false;
  newDocumentStatus.textContent = "";
});
newDocumentForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const name = newDocumentTitle.value.trim();
  if (name === "") return;
  newDocumentSubmit.disabled = true;
  newDocumentStatus.textContent = `birthing ${name}…`;
  void fetch(RECORDS_ROUTE, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name, seat: AGENT }),
  }).then(async (res) => {
    const receipt = await res.json() as { name?: unknown; keyNote?: unknown; error?: unknown };
    if (!res.ok) throw new Error(typeof receipt.error === "string" ? receipt.error : `birth refused (HTTP ${res.status})`);
    if (typeof receipt.name !== "string" || receipt.name === "") throw new Error("birth returned no record name");
    if (typeof receipt.keyNote === "string" && receipt.keyNote !== "") {
      try { localStorage.setItem(birthReceiptKey(receipt.name), receipt.keyNote); } catch {}
    }
    location.assign(`/${receipt.name.split("/").map(encodeURIComponent).join("/")}/?as=${encodeURIComponent(AGENT)}`);
  }).catch((error: unknown) => {
    newDocumentStatus.textContent = error instanceof Error ? error.message : String(error);
    newDocumentSubmit.disabled = false;
  });
});

// Reader-local presentation only. The head preflight has already applied the saved preference
// before CSS paint; this takes over for the control and live operating-system changes.
installThemeControl($("theme-control-host"));

const asFiles = (txns: readonly { name: string; content: unknown }[]) =>
  txns.map((t) => ({ name: t.name, json: JSON.stringify(t.content) }));

// The SAME causal order the Store/doc-dir.ts replay by (seq, then agent, then the batch's
// first counter) -- a batch of remote files must be applied to the live editor IN THIS ORDER,
// or its doc could diverge from a re-derivation of the full doc.
const compareOrder = (a: { json: string }, b: { json: string }): number => {
  const ea = parseAnyTxn(a.json), eb = parseAnyTxn(b.json);
  return ea.seq !== eb.seq ? ea.seq - eb.seq
    : ea.agent < eb.agent ? -1 : ea.agent > eb.agent ? 1
      : rangeStart(ea.range) - rangeStart(eb.range);
};

let client: Client | null = null;
let editor: Editor | null = null;
// THIS RECORD'S LIVE STREAM. Held here rather than as a local of `connect()` because
// `closeRecord` has to be able to hang it up: an `EventSource` left open on a record the reader
// has navigated away from goes on folding that record's transactions into a `Client` that no
// longer holds it.
let eventSource: EventSource | null = null;
// WHICH RECORD ASKED. Bumped by every `closeRecord`, so an asynchronous answer can tell whether
// the question it is answering is still the one on screen. Not every acquisition can be released
// by a handle: a `fetch` already in flight has none, and the presenter it would paint into is
// page-lifetime, so record A's response would land under record B with nothing to have stopped
// it. Comparing the generation captured when the request went out against this one is that
// missing handle.
let recordGeneration = 0;
// The document surface's registry handle (surfaces.ts). Held because the floating toolbar's
// shell is stamped with its id, which is what lets a chord issued while the link form has
// focus still resolve to this surface rather than to nothing.
let documentSurface: SurfaceHandle | null = null;
// Task 8: the one write door. Created in `load()`, once `client`, `editor`, and the commit
// scheduler all exist -- every callback below that needs to WRITE (the composer's `onSend`,
// the pane's onResolve/onReopen) reads this module-scope variable rather than closing over a
// value from before `load()` ran, same discipline `editor`/`client` already follow. `null`
// until `load()` finishes its setup; every writing callback guards for that (nothing to write
// through before the surface has finished booting).
let writer: Writer | null = null;
let poster: ReliablePoster | null = null;
let flushLocalEdits: (() => void) | null = null;
/**
 * THE LEFT PANE: every document on this server, each a link.
 *
 * Reader-local and never recorded, like every other pane state. It is not on by default: the
 * left lane already has a tenant -- the contents outline -- and a menu that is open before you
 * asked for it is a menu you have to close before you can read.
 *
 * The list is re-read on every open rather than cached for the session. A server whose roots have
 * gained a document since you last looked is the ordinary case, not the exception, and a stale
 * roster in a menu is worse than a moment's wait: it is a list that quietly omits the thing you
 * opened the menu to find.
 */
let documentsOpen = false;
let shelfDocs: readonly ShelfDocument[] = [];
let shelfError: string | undefined;
// ONE READ IS IN FLIGHT. The list, the arrangement and the state are read together (`readShelf`
// below) and land together, so there is one flag, not three. What it buys is the clause the old
// blanking was really after: the pane may keep showing what it last knew across an open, but it
// must never show it as though it were current -- the pane dims while this is true.
let shelfLoading = false;
// THE ARRANGEMENT. `GET /.shelf/arrangement`. Default empty, which `documents-pane.tsx` reads as
// "nobody has arranged anything" -- and `shelfArrangementError` is what keeps that reading
// honest, because empty lists mean exactly that ONLY when the fetch had no complaint to make.
let shelfGroups: readonly ArrangedGroup[] = [];
let shelfUnreadable: readonly UnreadableShelf[] = [];
let shelfArrangementError: string | undefined;
// THE STATE. `GET /.shelf/state`, per-reader (it is keyed on `AGENT`) -- same "an empty list is a
// claim, a refusal is a sentence" law as `shelfArrangementError` above.
let shelfStates: readonly ShelfState[] = [];
let shelfStateError: string | undefined;
let documentsReturnFocus: HTMLElement | null = null;
let documentsRead = 0;
// Quick Find was asked for (⌘P) this open. Reset on close; see `openDocuments`.
let documentsFind = false;

const paintDocuments = (): void => {
  const leftEl = document.getElementById("left-pane");
  const trigger = document.getElementById("shelf-link");
  trigger?.setAttribute("aria-expanded", documentsOpen ? "true" : "false");
  document.body.classList.toggle("is-left-open", documentsOpen);
  if (leftEl === null) return;
  leftEl.setAttribute("aria-hidden", documentsOpen ? "false" : "true");
  leftEl.toggleAttribute("inert", !documentsOpen);
  if (!documentsOpen && leftEl.querySelector("#pane-documents") === null) return;
  renderDocumentsPane(documentsPaneHost(leftEl), {
    docs: shelfDocs,
    current: currentDocumentName(location.pathname),
    // The seat travels with the link, or the row is a dead end -- this surface refuses a
    // seatless URL outright. See `Row`'s own note.
    search: location.search,
    ...(shelfError === undefined ? {} : { error: shelfError }),
    loading: shelfLoading,
    find: documentsFind,
    // A ROW IS STILL AN ANCHOR; this only takes the click it is entitled to. `false` -- here
    // because no navigator exists yet, inside because the click carried a modifier -- means the
    // browser follows the `href`, which is what a cmd/middle/shift click must get.
    onNavigate: (event, name) => recordNavigator?.clicked(event, name) ?? false,
    onBack: closeDocuments,
    groups: shelfGroups,
    unreadable: shelfUnreadable,
    ...(shelfArrangementError === undefined ? {} : { arrangementError: shelfArrangementError }),
    states: shelfStates,
    ...(shelfStateError === undefined ? {} : { stateError: shelfStateError }),
  });
};

function closeDocuments(): void {
  if (!documentsOpen) return;
  documentsOpen = false;
  documentsFind = false;
  paintDocuments();
  const target = documentsReturnFocus;
  documentsReturnFocus = null;
  if (target?.isConnected) {
    try { target.focus({ preventScroll: true }); }
    catch { target.focus(); }
  }
}

/**
 * `find` is Quick Find asked for by name -- ⌘P. The masthead's button opens the pane without a
 * query field (spec 2026-09-02 §2.10); the chord opens it WITH one, focused, or reveals the field
 * on a pane already open. The field lives until the pane closes.
 */
const openDocuments = (find = false): void => {
  if (documentsOpen) {
    if (find && !documentsFind) {
      documentsFind = true;
      paintDocuments();
    }
    const leftEl = document.getElementById("left-pane");
    if (leftEl !== null && documentsFind) focusDocumentsQuery(documentsPaneHost(leftEl));
    return;
  }
  documentsReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  documentsOpen = true;
  documentsFind = find;
  // ONLY THE SENTENCES RESET. The DATA survives the open, exactly as `shelfDocs` always has, and
  // for the same reason: what this pane knew a moment ago is a better thing to show while it
  // re-reads than a blank it will fill in half a second later. The failure case is handled one
  // layer down: every one of the three fetches refuses by returning EMPTY data AND a reason, and
  // `readShelf` assigns the pair together -- so a failure clears the stale copy at the moment it
  // reports the failure. The SENTENCES must not outlive the read that produced them: showing last
  // open's refusal over this open's data would be the same lie in the other direction.
  shelfError = undefined;
  shelfArrangementError = undefined;
  shelfStateError = undefined;
  shelfLoading = true;
  paintDocuments();
  const leftEl = document.getElementById("left-pane");
  if (leftEl !== null && find) focusDocumentsQuery(documentsPaneHost(leftEl));
  void readShelf(++documentsRead);
};

/**
 * ONE READ, ONE PAINT (spec 2026-09-02 §3).
 *
 * The three requests -- the list, the arrangement, the reader's state -- start in the same tick
 * and stay independent AS REQUESTS: none waits for another to be sent, and a refusal from one is
 * carried as its own sentence beside the others' data. But they are awaited TOGETHER, and the six
 * slots are assigned in one step followed by one paint. The alternative, which shipped first, was
 * a paint per settlement: on a cold open the list appeared, then the arrangement reordered it,
 * then the state (the slowest) dropped a band in above it. 0.66.2 stopped the pane BLANKING
 * between those paints, which cured the warm re-open and left the cold one -- "there is still
 * staggered loading", 2026-09-02. This is the other half: nothing is painted until everything
 * has answered.
 *
 * REFUSALS ARE THE READER'S BUSINESS, NOT THE CONSOLE'S. Each fetch returns empty data AND a
 * reason precisely so the two can be told apart; dropping a reason into `console.warn` would
 * hand the pane empty lists it can only read as "nobody has arranged anything" / "nothing is
 * owed", the one state each envelope exists to keep separate from "could not ask". A butler
 * started without the `arrangement` hook answers 503 to that route, so this is the ordinary
 * path, not the exotic one.
 *
 * THE LATE-ANSWER GUARD IS UNCHANGED: a read superseded by a later open assigns nothing.
 *
 * CALLED AT BOOT TOO, so the first open of a session is warm: the pane paints from these slots
 * immediately and re-reads behind a dimming, instead of showing a cold "reading the document
 * list…" and then everything at once. `paintDocuments` is a no-op while the pane is closed and
 * unhosted, so the boot read paints nothing.
 */
const readShelf = async (read: number): Promise<void> => {
  const documentsRead$ = fetchDocuments(location.origin);
  const arrangement$ = fetchArrangement(location.origin);
  const state$ = fetchShelfState(location.origin, AGENT);
  const [documents, arrangement, state] = await Promise.all([documentsRead$, arrangement$, state$]);
  if (read !== documentsRead) return;
  shelfDocs = documents.docs;
  shelfError = documents.error;
  shelfGroups = arrangement.groups;
  shelfUnreadable = arrangement.unreadable;
  shelfArrangementError = arrangement.error;
  shelfStates = state.states;
  shelfStateError = state.error;
  shelfLoading = false;
  paintDocuments();
};

const toggleDocuments = (): void => {
  if (documentsOpen) closeDocuments();
  else openDocuments();
};

document.getElementById("shelf-link")?.addEventListener("click", toggleDocuments);
document.addEventListener("keydown", (event) => {
  if (event.defaultPrevented || !matchShortcut("quick-find", event)) return;
  event.preventDefault();
  event.stopPropagation();
  openDocuments(true);
});

/**
 * THE ANCHOR PREVIEW: what the rail's cards did, done by the document itself.
 *
 * The rail knew which paragraph a thread belonged to because its card sat beside it. A list
 * cannot say that, so the association moved into the prose, where the anchor already is: hover it
 * and the thread previews; the pane still reads it. On touch there is no hover, so the anchor
 * opens the thread directly -- named here because it is the sort of thing discovered on a phone
 * after merge.
 *
 * `previewFor` DERIVES NOTHING it is not told. `liveness` is `"removed"` for an orphan and
 * `"live"` otherwise: `"partially-removed"` has no producer in this codebase yet -- telling it
 * apart needs the resolved anchor extent compared against the recorded anchor text -- and
 * inventing a guess here would be a third state the record cannot back.
 */
const previewFor = (handle: string): AnchorPreviewState | null => {
  if (editor === null) return null;
  const view = viewFor(editor.doc, handle);
  if (view === null) return null;
  const first = view.thread.replies.find((reply) => !reply.deleted);
  // THE TIME COMES FROM THE ARRIVAL LEDGER, not from the reply. A `Reply` carries no clock at all
  // -- the record keeps claimed times on the transaction envelope, and `buildAttention` is what
  // already reads them per thread. Deriving it from there rather than adding a second reader keeps
  // one answer to "when did this thread last move", and keeps the honesty that comes with it: an
  // envelope whose writer claimed no time stays UNCLAIMED here, which the preview renders as such
  // rather than borrowing the reader's own clock.
  const claimed = attentionModel().items
    .find((item) => item.thread === handle)?.claimedLast;
  // AN EMPTY THREAD PREVIEWS AS AN EMPTY THREAD. This used to `return null` when a thread had no
  // live reply, and `null` is the popover's word for "I cannot resolve this handle" -- so a
  // conversation that existed, was decorated in the prose, and was listed in the pane simply had
  // no hover at all. Every comment passes through that state between being opened and being
  // written in, so it was not an edge case; it was the first thing anyone would hover.
  //
  // No author and no first line, because there is neither. `firstLine` says what is true of the
  // thread rather than borrowing a sentence from somewhere else.
  return {
    handle,
    ...(first === undefined ? {} : { author: first.author }),
    claimedTime: claimed,
    firstLine: first === undefined ? "No turns yet" : first.text,
    liveness: view.orphaned ? "removed" : "live",
  };
};

installKeyboardNavigation();
// F6's control does what F6 does, by calling the SAME function -- not a second walk of the
// regions that could drift from it. It is in the static page so the tab order is right before
// the bundle lands; this is the moment it starts working. See `shortcuts.ts` on why F6 has a
// control at all.
document.getElementById("region-skip")?.addEventListener("click", (event) => {
  focusNextRegion(document, (event as MouseEvent).shiftKey);
});
// ADR 023 amendment: the peer-render boundary rule (boundary-render.ts). Created in `load()`
// alongside the commit scheduler it wraps; `refresh()` (module scope, called from `connect()`
// only after `load()` has fully resolved) reaches it through this variable rather than a
// closure, same discipline `editor`/`client` already follow.
let peerBoundary: PeerRenderBoundary | null = null;
let attributionPainter: AttributionPainter | null = null;
let tableOfContents: TableOfContents | null = null;
let passageMarker: PassageMarker | null = null;
let passageArrival: PassageArrivalController | null = null;
let passageHash: PassageHashCoordinator | null = null;
/**
 * The one owner of the history stack, built by `load()`'s page half.
 *
 * `null` only before that half has run -- which no click can reach, since `load()` is synchronous
 * up to its first `await` and this is assigned before it. Falling through to the browser there
 * would still be the right answer rather than a substitution: a page that cannot yet swap a
 * record has no business swallowing a click on a real `<a href>`.
 *
 * NAMED `recordNavigator`, NOT `navigator`. `window.navigator` is a global, and shadowing it in a
 * file this size is a trap for the next reader rather than a saved word.
 */
let recordNavigator: RecordNavigator | null = null;
let removedPassage: ReturnType<typeof createRemovedPassagePresenter> | null = null;
let figureCaptionDoors: FigureCaptionDoors | null = null;
let requestPassageArrival = (handle: string, source: PassageArrivalSource): void => {
  passageArrival?.arrive(handle, source);
};
let requestPassageRestore = (handle: string): void => {
  passageArrival?.restore(handle);
};
const attributionIndexFor = createAttributionIndexCache();
let rosterSeats: readonly string[] = [];
let rosterPresence: readonly PresenceSeat[] = [];
// Incremental envelope index: every integrated txn's `agent`, O(1) per file — never recomputed
// from a doc replay. Same summarizer doctrine as attribution L0/L1 (`claimsFromFiles`): seats-
// in-doc, the byline, and the mention menu read maintained indices, not ad-hoc history scans.
let seatsInRecord = new Set<string>();
let cachedMentionable: readonly string[] = [];
let cachedMenuSeats: readonly MentionableSeat[] = [];
let remoteSelections: readonly RemoteSelection[] = [];
let selectionTimer: ReturnType<typeof setTimeout> | null = null;
let lastSelectionPayload = "";

// Reader-local attention state. None of this is ever written back to the record: the arrival
// log is the presentation order THIS tab saw, while exact read transaction filenames live in
// IndexedDB under this record + reader seat. A refresh can therefore reconstruct unread without
// creating a receipt any collaborator can observe.
const arrivals = createArrivalLog();
// The mount's own thread opener, handed over by `mountConversation` once it exists.
let openThreadInMount: ((handle: string) => void) | null = null;
let closeThreadInMount: (() => void) | null = null;
/**
 * WHAT THE RIGHT PANE IS SHOWING. One value, and there is no second one.
 *
 * This replaced three: `attentionOpen` (a popover), `changesOpen` (a dock occupant) and the
 * `activeHandle`-implies-Margin rule. Each of those decided independently whether its own surface
 * was up, so "only one at a time" was a property every one of them had to remember -- and the
 * dock's own comment records what that cost when they disagreed. Depth is openness; closed is the
 * empty stack.
 */
let paneStack: PaneStackState = CLOSED;

/** Which half of the Comments root the reader is looking at. Reader-local, never the record. */
let commentsTab: CommentsTab = "open";
// THE READ SET, AND THE ONE HAND THAT CAN WRITE IT.
//
// `attentionReadFiles` is typed `ReadonlySet<string>` and that type is the ENFORCEMENT, not a
// documentation flourish. It is the same object the ledger hands over, shared live by every
// consumer -- the bell, the pane, the lane, the arrival hook -- so a single stray `.add` from any
// one of them silently acknowledges an arrival for all of them: the row darkens, the lane goes
// out, the bell's count drops, and no gate that watches `markAttentionRead` sees a thing. A
// reviewer built exactly that in `paintChanges`'s `onSelect` and the whole suite stayed green.
//
// So the mutable handle is a SEPARATE binding, used on exactly two lines below, and the name
// everything else reads through cannot express the mutation at all: `ReadonlySet` has no `.add`.
// This is the house rule -- absence refuses, it never substitutes -- applied to a set instead of
// a fallback: make the wrong thing unconstructible rather than remembering not to build it.
// `changes-pane.tsx` already types its own `readFiles` this way, which is why the same mutation
// is impossible one module over.
//
// Before `load()` hydrates IndexedDB the empty set only paints the empty arrival log. Afterwards
// every acknowledgement goes through `markAttentionRead`, which updates the ledger's own set
// synchronously and queues the durable write without putting storage latency on a repaint.
const preLedgerReadFiles = new Set<string>();
let attentionReadFiles: ReadonlySet<string> = preLedgerReadFiles;
let attentionReadLedger: AttentionReadLedger | null = null;
// The Changes pane's own reader-local state.
//
// SCOPE IS A STATE, NOT A MODE. `changesScope` starts null on every open and is written nowhere
// durable, so there is no place for a mode to be remembered and no question to answer about
// whether it sticks per record or per browser. The pane opens showing the whole record, always.
let changesScope: string | null = null;
let changesScopeLabel: string | undefined;
/** The selected ROW's group key -- the newest transaction in that run. */
let selectedAct: string | null = null;
/**
 * Rows the reader has opened to see the individual transactions inside them.
 *
 * Reader-local and deliberately not durable, for the same reason as `changesScope`: an expansion
 * that survived a close would be a remembered mode, and the run it belonged to may not even exist
 * on the next open once new arrivals extend it.
 */
let expandedRows = new Set<string>();
// Updated only when the Attention model changes, then cheaply re-applied when editor paints
// rebuild the rail. This keeps the keypress repaint seam O(rendered thread cards), not O(history).
let cachedUnreadThreadMessages: ReadonlyMap<string, number> = new Map();
// An arrival can integrate while IME composition deliberately delays its render. The set keeps
// that thread pending until the shared safe render seam paints the reply into the pane.
const pendingAttentionThreads = new Set<string>();
// Point-index the exact wake file + addressed seat to the words that summoned it. `/working`
// carries that stable file address; resolving it once as each file arrives keeps pane paints
// O(threads), never O(history) on a keypress repaint.
const workMandates = new Map<string, string>();

const workMandateKey = (file: string, seat: string): string => `${file}\0${seat}`;

const rememberWorkMandates = (files: readonly { readonly name: string; readonly json: string }[]): void => {
  for (const file of files) {
    try {
      const txn = txnOf(parseAnyTxn(file.json));
      for (const seat of mentionedSeats(txn)) {
        const mandate = mandateFromTxn(txn.ops, seat);
        if (mandate !== null) workMandates.set(workMandateKey(file.name, seat), mandate);
      }
    } catch {
      // Advisory presentation state: a malformed envelope costs its mandate sentence, while
      // the loader's quarantine remains the authority on whether the transaction integrates.
    }
  }
};

/**
 * Seed the feed from the record itself, so a freshly opened tab shows the history it is sitting
 * on instead of an empty panel until somebody happens to type. The proposal's wording is "the
 * record PLUS the event stream", and wiring only the stream is what made the bell look broken.
 *
 * Two honest compromises live here, both deliberate:
 *
 * (1) These transactions have no arrival order for THIS reader — nobody recorded when this tab
 *     would have seen them, and it did not exist yet. They are seeded in the SAME canonical
 *     order the Store replays by (`compareOrder`: seq, agent, first counter), which is the one
 *     order every replica agrees on. It is explicitly NOT claimed-time order — pin (1) holds
 *     for backfill exactly as it holds live.
 * (2) Mention routing is re-derived structurally with `mentionedSeats`, the SAME parser the
 *     butler uses. Persisting only read identity while dropping a still-unread mention's routing
 *     would preserve the count but silently demote “needs you” after refresh.
 *
 * First-visit history is baselined by `openAttentionReadLedger` before this runs. On later
 * visits any file absent from that durable read set remains unread, including late offline work.
 */
const seedAttentionFromRecord = (files: readonly { readonly name: string; readonly json: string }[]): void => {
  // YOUR OWN WORK IS NEVER NEWS TO YOU, and until now that was only true of work that arrived
  // while this tab was open. `markOwnArrivalRead` marks a file read the moment the butler echoes
  // it back to its author -- but it runs on ARRIVAL, and nothing did the same job on LOAD. So
  // everything you wrote while the tab was closed came back unread, and the attribution lane
  // striped a document you had written yourself. Measured on a real record: 302 transactions, one
  // author, every block marked.
  //
  // The rule is `markOwnArrivalRead`'s own -- minting seat equals reader -- applied to the loaded
  // history instead of only to the live stream.
  const own: string[] = [];
  for (const f of [...files].sort(compareOrder)) {
    const env = parseAnyTxn(f.json);
    if (env.agent === AGENT) own.push(f.name);
    const activity = classifyTxnActivity(env.ops);
    const mentionsReader = mentionedSeats(env).includes(AGENT);
    arrivals.offer({
      kind: mentionsReader ? "mention" : "txn",
      file: f.name,
      seat: env.agent,
      ...(mentionsReader ? { to: AGENT } : {}),
      ...(env.meta.time === undefined ? {} : { claimedTime: env.meta.time }),
      activity: activity.kind,
      ...(activity.thread === undefined ? {} : { thread: activity.thread }),
      ...(activity.reply === undefined ? {} : { reply: activity.reply }),
      ...(activity.anchor === undefined ? {} : { anchor: activity.anchor }),
    });
  }
  // AFTER the arrivals are offered, not before: an arrival still belongs in the feed and in the
  // history -- it is only the UNREAD claim that is wrong about your own hand.
  if (own.length > 0) attentionReadLedger?.markRead(own);
};

const goToThread = (handle: string, scrollAnchor = true): void => {
  const editorEl = $("editor");
  const anchorEl = editorEl.querySelector<HTMLElement>(selectorFor(handle));
  // Open the pane even when the anchor is gone: an orphaned thread is still readable, and
  // `classify` gives it an orphan card precisely so it does not vanish. This goes through
  // the mount's OWN opener so the anchor is marked active too -- setting main.ts's
  // `activeHandle` alone opens the pane but leaves the prose unmarked, which is a
  // half-opened thread.
  if (openThreadInMount !== null) openThreadInMount(handle);
  else showThread(handle); // pre-mount safety: nothing to decorate yet, but the pane still opens
  if (scrollAnchor) anchorEl?.scrollIntoView({ block: "center", behavior: "smooth" });
};

/**
 * The block that owns a position, carrying both its internal render key and permanent handle.
 *
 * Walks the live doc once. That is O(record), which is exactly what the keypress ADR forbids
 * downstream of a keystroke — and this is downstream of a CLICK on a feed entry, which happens
 * when a human decides to go somewhere. Keep it that way: do not call this from a paint.
 */
const blockContaining = (anchorKey: string): { readonly key: string; readonly handle: string } | null => {
  if (client === null) return null;
  let current: { readonly key: string; readonly handle: string } | null = null;
  for (const run of client.doc.store.runs()) {
    if (run.deleted === true) continue;
    if (run.kind === "marker") {
      current = { key: idKey(run.id), handle: serializePositionId(run.id) };
    }
    const keys = run.kind === "text"
      ? Array.from({ length: runLength(run) }, (_, i) => `${run.startId.agent}:${run.startId.counter + i}`)
      : [idKey(run.id)];
    if (keys.includes(anchorKey)) return current;
  }
  return null;
};

const resolvePassage = (handle: string): PassageResolution => {
  if (editor === null) return { kind: "unknown", handle };
  let resolved: { readonly position: number; readonly exact: boolean } | null;
  try {
    resolved = editor.resolveBlockHandle(handle);
  } catch {
    return { kind: "unknown", handle };
  }
  if (resolved === null) return { kind: "unknown", handle };
  if (!resolved.exact) return { kind: "removed", handle, position: resolved.position };
  const element = document.getElementById(handle);
  const blockKey = element?.dataset["z"] ?? blockKeyAt(editor.doc, resolved.position);
  if (element === null || blockKey === null) return { kind: "unknown", handle };
  return { kind: "live", handle, blockKey, element };
};

const elementAtCollapsePoint = (position: number): HTMLElement | null => {
  if (editor === null) return null;
  const offsets = [...new Set([position, Math.max(0, position - 1), position + 1])];
  for (const offset of offsets) {
    try {
      const handle = editor.blockHandleAt(offset);
      if (handle === null) continue;
      const element = document.getElementById(handle);
      if (element !== null) return element;
    } catch {
      // The collapse point may sit immediately outside the surviving live range. Try its neighbour.
    }
  }
  return $("editor");
};

const navigateToPassage = (
  target: Exclude<PassageResolution, { readonly kind: "unknown" }>,
  cause: PassageArrivalSource | "history-restore",
  onArrived: () => void,
): void => {
  if (cause === "notification") {
    const url = new URL(location.href);
    url.hash = target.handle;
    // The state rides along, never `null` -- see `passage-hash.ts`'s `followLink` for the whole
    // argument (ruling R10). This entry is the same record at a different passage, so the record
    // on the state it inherits is still the right one.
    history.pushState(history.state, "", url);
  }
  if (target.kind === "removed") {
    removedPassage?.show(target.position);
    onArrived();
    return;
  }
  removedPassage?.clear();
  scrollPassageIntoView(
    target.element,
    cause === "history-restore" ? "auto" : "smooth",
    onArrived,
  );
};

const attentionModel = () => buildAttention(arrivals.events(), {
  reader: AGENT,
  // First-visit history is inserted into `readFiles`; after that, stable file identity alone
  // decides unread. An arrival index cannot survive a reload or detect late-merged files.
  watermark: -1,
  readFiles: attentionReadFiles,
});

// THE ONLY WRITER. Once the ledger exists it owns the set and the durable queue both; before it
// does, this is the one place `preLedgerReadFiles` is ever mutated -- which is what makes the
// `ReadonlySet` view above true rather than merely declared.
const markAttentionRead = (files: readonly string[]): boolean => {
  if (attentionReadLedger !== null) return attentionReadLedger.markRead(files);
  let changed = false;
  for (const file of files) {
    if (preLedgerReadFiles.has(file)) continue;
    preLedgerReadFiles.add(file);
    changed = true;
  }
  return changed;
};

const revealThreadAnchor = (
  handle: string,
  source: PassageArrivalSource = "in-page-link",
): void => {
  const anchors = [...$("editor").querySelectorAll<HTMLElement>(selectorFor(handle))];
  if (anchors.length === 0) {
    const view = editor === null ? null : viewFor(editor.doc, handle);
    const collapsePoint = view?.orphaned === true ? view.thread.anchor?.from : undefined;
    if (collapsePoint !== undefined) removedPassage?.show(collapsePoint);
    return;
  }
  const block = anchors[0]!.closest<HTMLElement>("[data-z][id]");
  if (block !== null) {
    const blockKey = block.dataset["z"];
    if (blockKey !== undefined && passageArrival !== null) {
      const highlight = document.createRange();
      highlight.setStartBefore(anchors[0]!);
      highlight.setEndAfter(anchors.at(-1)!);
      passageArrival.arriveAt({
        kind: "live",
        handle: block.id,
        blockKey,
        element: block,
        highlight,
      }, source);
    } else {
      requestPassageArrival(block.id, source);
    }
    return;
  }
  anchors[0]!.scrollIntoView({ block: "center", behavior: "smooth" });
};

// THE ONE PLACE AN ARRIVAL IS ACKNOWLEDGED. Not a render, not an open, not a scroll past: the
// real block stayed readable in the viewport for the dwell. Everything else in this surface
// only ever READS the ledger.
/**
 * WHICH RECORD ARMED A DWELL, so the acknowledgement it produces ~900ms later can be refused if
 * that record has since left the screen.
 *
 * `visibleReadTracker` is page-lifetime and `closeRecord` has no handle to stop it with, so a
 * dwell armed under record A can complete after `openRecord(B)` has published B's ledger -- and
 * `markAttentionRead` would then write A's FILE NAMES into B's durable per-record ledger.
 * File names collide across records by design (`julian.1.json` is in nearly all of them), so
 * that permanently marks changes read in B that the reader never saw, with no way back. Most
 * editor-hosted targets are saved by `IntersectionObserver` firing `false` on detach; the
 * pane-hosted ones `attentionTargetElement` returns are not, and neither is the non-observer
 * fallback in attention-read.ts.
 *
 * Keyed the way the tracker keys its own registrations -- the sorted, de-duplicated file list --
 * because that is the only identity `onRead` is handed. `closeRecord` empties the map, so a dwell
 * armed under a record that has closed finds nothing and is declined; an entry that fires is
 * removed as it is read, so the map cannot outgrow the dwells in flight.
 */
const dwellGenerations = new Map<string, number>();
const dwellKey = (files: readonly string[]): string => [...new Set(files)].sort().join("\0");

const visibleReadTracker = createVisibleReadTracker({
  observe: observeReadableVisibility,
  onRead: (files) => {
    const key = dwellKey(files);
    const armed = dwellGenerations.get(key);
    dwellGenerations.delete(key);
    // `undefined` is a dwell whose record has already been closed (the map was emptied under it),
    // which is exactly the case this refuses.
    if (armed !== recordGeneration) return;
    if (!markAttentionRead(files)) return;
    // ONE LEDGER, so one acknowledgement moves BOTH consumers of it: the pane's unread rows and
    // the lane's amber. This used to be two repaints -- `paintAttention()` for the bell and
    // `paintChanges()` for the ledger -- and forgetting the second left a block lit against a
    // ledger that said it was read, which is the drift a second watermark would have caused,
    // arrived at by forgetting a call. There is one right pane now and one function that paints
    // it, so the pair cannot come apart: `paintAttention` recomputes the unread map and repaints
    // whichever root is showing. The lane is the other consumer, and still its own schedule.
    paintAttention();
    scheduleAttribution();
  },
});

/** Resolve one arrival's durable address to the precise thing a reader can inspect. */
const attentionTargetElement = (entry: FeedEntry): HTMLElement | null => {
  if (entry.thread !== undefined) {
    const pane = $("pane");
    if (entry.reply !== undefined) {
      return pane.querySelector<HTMLElement>(`.turn[data-reply="${CSS.escape(entry.reply)}"]`);
    }
    if (entry.activity === "comment" || entry.activity === "resolve") {
      return pane.querySelector<HTMLElement>("#pane-stack-header");
    }
    // Legacy reply transactions may predate exact reply handles. The reply list is the narrowest
    // honest fallback; new transactions always carry the concrete `.turn[data-reply]` address.
    if (entry.activity === "reply") return pane.querySelector<HTMLElement>(".pane-replies");
    return pane.querySelector<HTMLElement>("#pane-stack-header");
  }

  const editorEl = $("editor");
  if (entry.anchor === undefined) return editorEl;
  const block = blockContaining(entry.anchor);
  return block === null ? null : document.getElementById(block.handle);
};

/**
 * Watch every still-unread concrete target in an item. A grouped thread opens at its oldest
 * unread reply, then the remaining unread replies are highlighted in reading order. Each file
 * is acknowledged independently only after its own target survives the visibility dwell.
 */
const watchAttentionItem = (item: AttentionItem, scrollToFirst: boolean): boolean => {
  const pending = [...item.targets].reverse().map((entry) => ({
    entry,
    files: entry.files.filter((file) => !attentionReadFiles.has(file)),
  })).filter(({ files }) => files.length > 0);

  const filesByElement = new Map<HTMLElement, string[]>();
  let first: HTMLElement | null = null;
  for (const target of pending) {
    const element = attentionTargetElement(target.entry);
    if (element === null) continue;
    first ??= element;
    const files = filesByElement.get(element) ?? [];
    files.push(...target.files);
    filesByElement.set(element, files);
  }

  for (const [element, files] of filesByElement) {
    // STAMPED BEFORE THE ARM, and beside it, so the two cannot drift: this is the only place a
    // dwell is ever armed, and `onRead` refuses any answer whose stamp is not the record on
    // screen. See `dwellGenerations` above.
    dwellGenerations.set(dwellKey(files), recordGeneration);
    visibleReadTracker.watch(element, files);
  }
  if (scrollToFirst && first !== null) {
    const block = first.closest<HTMLElement>("[data-z][id]");
    if (block !== null) requestPassageArrival(block.id, "notification");
    else first.scrollIntoView({ block: "center", behavior: "smooth" });
  }
  return filesByElement.size > 0;
};

const watchUnreadThread = (thread: string, scrollToFirst = false): boolean => {
  const item = attentionModel().unreadItems.find((candidate) => candidate.thread === thread);
  return item !== undefined && watchAttentionItem(item, scrollToFirst);
};

const goToAttentionItem = (item: AttentionItem): void => {
  if (item.thread !== undefined) {
    pendingAttentionThreads.delete(item.thread);
    goToThread(item.thread, false);
  }
  requestAnimationFrame(() => {
    watchAttentionItem(item, item.thread === undefined);
    if (item.thread !== undefined) revealThreadAnchor(item.thread, "notification");
  });
};

// `paintThreadUnread` retired with the rail: it repainted per-thread unread counts into the
// rail's cards. `cachedUnreadThreadMessages` is still kept and still one derivation -- the
// Comments root reads it straight off state on every paint, so there is no second render path to
// keep in step with the first.

/**
 * The thread lifecycle handlers, in one object.
 *
 * `renderPane` takes a large opts bag and the header slot needs three of its members; sharing the
 * object is what stops the slot's Resolve and the pane's Resolve becoming two implementations of
 * one write -- and only one of them remembering that a refused mint is reported, not thrown.
 */
function steerAgentWork(seat: string): void {
  if (activeHandle === null) return;
  // Never overwrite or splice an existing thought. An empty reply gets the durable mention
  // that makes this a real steer/follow-up; an existing draft is merely focused.
  if (replyBlocksAreEmpty(composer.blocksOf(activeHandle)) && seat !== "") composer.insertText(`@${seat} `);
  composer.focus();
  requestAnimationFrame(() => composer.el.scrollIntoView({ block: "nearest", behavior: "smooth" }));
}

const threadActionOpts = {
  onGoToAnchor: (handle: string) => revealThreadAnchor(handle),
  onResolve: (handle: string) => {
    try {
      if (writer === null) return;
      writer.resolve(handle);
      closeActiveThread();
    } catch (err) { if (!(err instanceof MintRefusedError)) throw err; reportRefusal(); }
  },
  onReopen: (handle: string) => {
    try { writer?.reopen(handle); } catch (err) { if (!(err instanceof MintRefusedError)) throw err; reportRefusal(); }
  },
  // TWO REFUSAL TYPES, the same split `onOptionTap` (above) already makes, plus a THIRD this
  // door alone can hit: `MintRefusedError` (writes.ts's `ensureFlushed`) is EDITOR state, shown
  // with the curated default (`reportRefusal()`, no argument); `explainDecisionRefusal`
  // (decision-refusal.ts) answers for the two RECORD-state refusals a decision can throw --
  // `ProposalRefusedError` (the proposal was already decided, or its thread retracted) and the
  // liveness stale-guard's bare `Error` (spec §5: "a liveness refusal surfaces through the
  // existing refusal report, not a throw across a keypress") -- both shown with THEIR OWN
  // message. Anything else is a real bug and still rethrows.
  onAccept: (handle: string) => {
    try { writer?.accept(handle); }
    catch (err) {
      if (err instanceof MintRefusedError) { reportRefusal(); return; }
      const why = explainDecisionRefusal(err);
      if (why !== null) { reportRefusal(why); return; }
      throw err;
    }
  },
  onReject: (handle: string) => {
    try { writer?.reject(handle); }
    catch (err) {
      if (err instanceof MintRefusedError) { reportRefusal(); return; }
      const why = explainDecisionRefusal(err);
      if (why !== null) { reportRefusal(why); return; }
      throw err;
    }
  },
  onAgentWorkAction: steerAgentWork,
  onClose: () => closeActiveThread(),
};

const agentWorkFor = (view: ThreadView) => deriveAgentWork(
  view.thread,
  enrichedWorkingClaims(view.thread.handle),
  AGENT,
);

/**
 * The controls the frame on top contributes to the one header -- a thread's Resolve.
 *
 * Built HERE rather than inside the stack, because the stack must not know what a thread is: it
 * owns the frame chrome and nothing else. This is the seam that keeps "one header" true while
 * still letting a thread offer a Resolve.
 *
 * IT NO LONGER BUILDS THE TABS. It used to, and that made the tab strip the one control drawn by
 * two hands: this function partitioned the threads to count them, and the Threads root partitioned
 * them again to list them -- two answers to "which threads are open" that agree only until one
 * side changes. The tabs are the Threads root's, so `pane-chrome.tsx` renders them from the state
 * it is already holding for the list.
 */
const threadActions = (): PaneHeaderSlots["actions"] | undefined => {
  const top = topOf(paneStack);
  if (top === null || top.kind !== "thread") return undefined;
  const view = editor === null ? null : viewFor(editor.doc, top.handle);
  // ONE SET OF HANDLERS, shared with `renderPane` below. Two copies of "resolve this thread"
  // would be two chances to forget the `MintRefusedError` arm.
  return view === null ? undefined : h(PaneThreadActions, {
    view,
    work: agentWorkFor(view),
    opts: threadActionOpts,
  });
};

/**
 * THE ONE PLACE THE STACK MOVES.
 *
 * Every gesture that changes what the pane shows goes through here, and that is the point: the
 * dock's incident history is a history of two callers each doing half a transition in a different
 * order. One function sets the state, paints the header, paints the root, and then -- last -- asks
 * the shell to open or shut, so a frame that shows the frame before its contents cannot exist.
 */
const setPaneStack = (next: PaneStackState): void => {
  paneStack = next;
  paintPaneChrome();
  paneShell?.setOccupant(rootOf(paneStack));
  scheduleAttribution(); // the lane's lit set is pane-scoped
};

/**
 * THE ONE ROOT THE STACK IS SHOWING, WITH ITS STATE.
 *
 * Only the showing root's state is built. That is not an optimisation added on top: it is the
 * three early returns the old `paint*` functions each opened with (`if (rootOf(paneStack) !==
 * "changes") return`), moved to the one place that knows which root is showing -- so the ink
 * replay, the thread partition and the arrival-log walk each still run exactly when their root
 * is on screen, and never because a neighbour repainted.
 */
const paneRootState = (): PaneRootState | undefined => {
  switch (rootOf(paneStack)) {
    case "changes": return { kind: "changes", state: changesPaneState() };
    case "comments": return { kind: "comments", state: commentsRootState() };
    case "notifications": return { kind: "notifications", state: notificationsState() };
    default: return undefined;
  }
};

/**
 * THE RIGHT PANE, IN ONE RENDER.
 *
 * This was five calls and three `clear*`s: a header render, a per-root paint chosen by an `if`,
 * and three hand-written unmounts for the roots that were not showing. Every one of those was a
 * rule someone had to remember at every site that moved the stack -- and the one that was
 * forgotten (`paintComments` returning early at depth without clearing) left the Threads list
 * mounted under an open thread, taking layout, pushing the composer off the bottom of the pane.
 *
 * A tree cannot forget. What is not rendered is unmounted, by the renderer, every paint.
 */
const paintPaneChrome = (): void => {
  const paneEl = document.getElementById("pane");
  if (paneEl === null) return;
  // WHAT FRAME IS ON TOP, for the sheet. `#pane-body` and the reply composer belong to a THREAD,
  // not to the Threads root: a composer offering to write into a thread that is not open, above
  // the list of threads, is an offer with no addressee. `data-occupant` cannot answer this,
  // because the root is `comments` either way.
  const frame = topOf(paneStack);
  if (frame === null) delete paneEl.dataset["frame"];
  else paneEl.dataset["frame"] = frame.kind;

  const root = paneRootState();
  const actions = threadActions();
  renderPaneChrome(paneEl, {
    stack: paneStack,
    ...(root === undefined ? {} : { root }),
    ...(actions === undefined ? {} : { actions }),
  }, {
    stack: {
      onBack: () => setPaneStack(popStack(paneStack)),
      onClose: () => setPaneStack(closeStack()),
    },
    changes: changesHandlers,
    comments: commentsHandlers,
    notifications: notificationsHandlers,
  });
  paintPaneButtons();
};

const paintPaneButtons = (): void => {
  const host = document.getElementById("pane-buttons");
  if (host === null) return;
  const doc = editor?.doc ?? null;
  renderPaneButtons(host, {
    root: rootOf(paneStack),
    // GATE 4's input. A document with no thread at all offers no Comments button; the moment the
    // first one arrives this recomputes and the button appears, with no reload.
    hasComments: doc === null ? false : classify(doc).open.length + classify(doc).group.length > 0,
    unreadMentions: attentionModel().unreadMentions,
    unseenChanges: changesViewNow().unseen,
    // The same summary the prose anchors and the outline are drawn from, counted for this reader:
    // one derivation of "whose turn", so the masthead cannot disagree with the page under it.
    waitingOnYou: doc === null
      ? 0
      : [...anchorSummaries(doc, AGENT).values()].filter((s) => s.yourTurn).length,
  }, {
    onOpenRoot: (root: PaneRoot) => setPaneStack(openRoot(paneStack, root)),
  });
  // The same number, painted in the masthead's LEFT cluster beside the record's name -- it is a
  // fact about the record, not about the button row. Computed once, above, so the two can never
  // disagree.
  const status = document.getElementById("record-status");
  if (status !== null) {
    renderArrival(
      status,
      doc === null ? 0 : [...anchorSummaries(doc, AGENT).values()].filter((s) => s.yourTurn).length,
      () => setPaneStack(openRoot(paneStack, "comments")),
    );
  }
};

/**
 * The Threads root's state. A DERIVATION, not a paint.
 *
 * It used to be a paint that decided for itself whether to run -- "am I the showing root? am I at
 * depth? then return" -- three conditions, each a chance to return without cleaning up after the
 * last render. Two of this slice's defects came from that shape. The tree above asks for the
 * state and decides whether to show it; this only has to be able to answer.
 */
const commentsRootState = (): CommentsRootState => {
  const doc = editor?.doc ?? null;
  if (doc === null) {
    return { open: [], resolved: [], tab: commentsTab, unreadByThread: new Map(), activeHandle, viewer: AGENT };
  }
  const { open, resolved } = partitionThreads(classify(doc));
  // `AGENT` is the same seat the editor mounts under, so "whose turn" in the list and "whose
  // turn" on the prose anchor are answered against one reader.
  return { open, resolved, tab: commentsTab, unreadByThread: cachedUnreadThreadMessages, activeHandle, viewer: AGENT };
};

const commentsHandlers: CommentsRootHandlers = {
  onTab: (tab) => { commentsTab = tab; paintPaneChrome(); },
  // THE DOOR, not the pane half. `goToThread` reaches the mount's opener, which marks the anchor
  // in the prose and then calls back into `showThread`. Calling `showThread` from here is what
  // left a row-opened thread undecorated for two commits.
  onOpenThread: (handle) => goToThread(handle),
};

/**
 * The Notifications root's state. A DERIVATION, not a paint.
 *
 * `groupWorkingClaims` needs anchor text per thread and `classify` is lineage-cached, so a
 * re-render that did not change the document costs nothing here.
 */
const notificationsState = (): AttentionPanelState => ({
  model: attentionModel(),
  present: rosterSeats,
  known: [...seatsFromEnvelopes(seatsInRecord)].sort(),
  reader: AGENT,
  working: groupWorkingClaims(enrichedWorkingClaims(), workingThreadSummary),
});

const notificationsHandlers: AttentionPanelHandlers = {
  // NO `onToggle`, NO `onDismiss`. Openness is the stack's, and Escape is the stack's registered
  // `close` shortcut -- two owners of one question is how a surface ends up shut on screen and
  // open in state. Opening remains triage rather than evidence of reading: concrete targets
  // acknowledge themselves only through `visibleReadTracker`.
  //
  // "MARK MENTIONS READ", AND ONLY MENTIONS.
  //
  // The bell counts OBLIGATIONS -- things addressed to this reader. What merely happened to the
  // document moved to the Changes pane, and the two share ONE read set. So a sweep from the bell
  // that acknowledged every arrival would silently acknowledge the whole document history too:
  // the pane would open with nothing unread and the lane would go dark, because the reader
  // answered a mention. That is the slice's Gate 1 negative arm, and this handler was where it
  // leaked.
  //
  // The narrowing is taken from the attention model's OWN per-item flag rather than derived here
  // a second time. `mentionsYou` is one rule with one implementation (attention.ts); re-deriving
  // "does this address me" at the call site is how the panel and its button start disagreeing
  // about what the reader is looking at.
  onMarkAllRead: () => {
    const mentions = attentionModel().unreadItems.filter((item) => item.mentionsYou);
    markAttentionRead(mentions.flatMap((item) => item.files));
    // ONLY the threads this just acknowledged. A blanket `clear()` was right when the handler
    // swept every arrival; against a narrowed sweep it drops pending state for threads it did NOT
    // mark read, and a pending thread is how a reply whose render waited for compositionend gets
    // registered with the visible-read tracker at all. Clearing it means that reply is never
    // watched again for the life of the page -- it stays unread until a reload, because the one
    // thing that would have acknowledged it was thrown away.
    for (const item of mentions) {
      if (item.thread !== undefined) pendingAttentionThreads.delete(item.thread);
    }
    // ONE LEDGER: the set the pane, the bell and the lane all read just changed under them.
    // `paintAttention` recomputes the unread-per-thread map and repaints the showing root, so
    // the bell and the ledger cannot move apart the way they could when this was two calls.
    paintAttention();
    scheduleAttribution();
  },
  onSelect: (item) => {
    // The pane STAYS OPEN now, and that is the change the stack makes here rather than an
    // oversight. The popover was an overlay covering the text the reader had just asked to be
    // taken to, so it had to dismiss itself; a docked pane sits beside the prose and closing it
    // would throw away the list they are working through.
    goToAttentionItem(item);
  },
  onSelectThread: (thread) => {
    goToThread(thread);
  },
};

/**
 * What has to happen when the ARRIVALS change, as opposed to when the pane repaints.
 *
 * The pruning and the unread-per-thread map are not the Notifications root's business: the map is
 * worn by the Threads rows and the buttons carry what is owed whether or not any root is showing.
 * They stay on this seam -- cold, once per change -- so that a repaint cannot drag a history
 * rebuild along with it.
 */
const paintAttention = (): void => {
  const model = attentionModel();
  // Pending means "the target has not rendered yet", not "this thread was once unread". Prune at
  // the cold attention-model seam so a completed dwell can never leave a history rebuild attached
  // to every later editor paint.
  const unreadThreads = new Set(model.unreadItems.flatMap((item) =>
    item.thread === undefined ? [] : [item.thread]));
  for (const thread of pendingAttentionThreads) {
    if (!unreadThreads.has(thread)) pendingAttentionThreads.delete(thread);
  }
  cachedUnreadThreadMessages = unreadThreadMessageCounts(model);
  paintPaneChrome();
};

const agentsFromFiles = (files: readonly { json: string }[]): Iterable<string> =>
  files.map((f) => parseAnyTxn(f.json).agent);

const recomputeMentionSeats = (): void => {
  const inDoc = seatsFromEnvelopes(seatsInRecord);
  const workingSeats = workingClaims.map((claim) => claim.seat);
  cachedMentionable = [...new Set([...rosterSeats, ...workingSeats, ...inDoc])].sort();
  cachedMenuSeats = mentionableFrom(rosterSeats, workingSeats, inDoc, AGENT);
  composer.refreshMentions();
};

// Authoritative at send time: roster ∪ working seats ∪ record authors. A working claim carries
// the durable thread address a one-shot watcher publishes before disconnecting, so it keeps a
// fresh agent mentionable while that agent is doing the assigned work. Recompute from the cached
// envelope index — NOT from `client.doc`, which replays the whole txn log on every read after a
// mutation (`@zettel/editor-core`'s Store.getDoc invalidates its memo per edit).
const mentionableSeats = (): readonly string[] =>
  [...new Set([
    ...rosterSeats,
    ...workingClaims.map((claim) => claim.seat),
    ...seatsFromEnvelopes(seatsInRecord),
  ])].sort();

const menuSeats = (): readonly MentionableSeat[] => cachedMenuSeats;
interface WorkingClaim {
  readonly seat: string;
  readonly thread: string;
  readonly file: string;
  readonly since: number;
  /**
   * The branch this claim's seat has the next move in (reply-branches slice, Task 10), or `null`
   * once normalized here (the SSE frame's own `branch` is string-or-ABSENT, matching the butler's
   * spread-when-present wire shape -- normalizing at the one parse site means every downstream
   * reader gets a real `string | null` rather than re-deriving "absent means what?" per call site).
   */
  readonly branch: string | null;
}
let workingClaims: readonly WorkingClaim[] = [];

const paintMastheadPresence = (): void => {
  renderRecordPresence(
    $("record-tools"),
    presenceWithWorking(rosterPresence, workingClaims),
    undefined,
    (thread) => goToThread(thread),
  );
};

// The Study pane's own state: which thread (by handle) is open, if any. Lives here (not
// inside boot.ts's `mountConversation`, which tracks its OWN `activeHandle` for the rail's
// highlight) because nothing upstream of main.ts has a concept of an open pane -- same
// reasoning boot.ts's doc comment gives for why it doesn't own this either.
let activeHandle: string | null = null;
let paneShell: PaneShell | null = null;
/** The live anchor-preview teardown, one per editor mount. */
let detachAnchorPreview: (() => void) | null = null;
/**
 * The live record-links hover/click teardown, one per editor mount (Task 10, closing Task 8's
 * gap: `installRecordLinks` existed and was tested but had no call site). Torn down and
 * reinstalled alongside `detachAnchorPreview` for the same reason -- a listener installed twice
 * on a remount is how a click starts double-firing.
 */
let detachRecordLinks: (() => void) | null = null;
const scheduleConversationLayoutRefresh = createLayoutRefreshScheduler(() => {
  // Body-mounted floating tools remeasure behind one frame-coalesced, presentation-only seam.
  // The toolbar remeasures its live DOM range; this path touches no Store or editor state. The
  // rail shared this seam until it retired -- it was the only MEASURED thing in the assembly.
  window.dispatchEvent(new Event(LAYOUT_CHANGE_EVENT));
});
/**
 * THE LEFT PANE'S EDGE AND FOLD.
 *
 * Explicit collapse removes the outline and returns its gutter to the document. The miniature
 * rule-per-heading outline is only a responsive presentation at narrower viewport widths, not a
 * halfway collapsed state. Reader-local, never recorded.
 *
 * CONSTRUCTED HERE, AFTER `scheduleConversationLayoutRefresh`, and that is load-bearing rather
 * than tidy. `createLeftPaneShell` publishes its metrics SYNCHRONOUSLY on construction -- it has
 * to, or the first paint has no widths -- and that first publish calls `onLayoutChange`. Built
 * above the scheduler, the arrow closed over a `const` in its temporal dead zone and the whole
 * bundle died on load with `scheduleConversationLayoutRefresh is not a function`: a blank page,
 * from an ordering mistake no unit test could see, caught by the boot assertion in the e2e.
 */
const leftPaneShell = createLeftPaneShell({
  paneEl: $("contents"),
  handleEl: $("contents-resize"),
  toggleEl: document.getElementById("contents-toggle"),
  onLayoutChange: () => scheduleConversationLayoutRefresh(),
});

let lastPaneHandle: string | null = null;

// The commented prose behind a thread handle, for the attention panel's "working now" rows.
// Undefined is ordinary rather than exceptional: an orphaned thread has lost the text it pointed
// at, and the caller falls back to the handle so the row can still identify itself.
const workingThreadSummary = (thread: string): string | undefined => {
  // No editor mounted yet means no document to ask. Undefined, never a stand-in string: the
  // caller falls back to the handle, which still tells two rows apart.
  if (editor === null) return undefined;
  const { open, group } = classify(editor.doc);
  const found = [...open, ...group].find((v) => v.thread.handle === thread);
  const text = found?.thread.anchorText.trim();
  return text === undefined || text === "" ? undefined : text;
};

const enrichedWorkingClaims = (thread?: string): readonly AgentWorkClaim[] =>
  workingClaims
    .filter((claim) => thread === undefined || claim.thread === thread)
    .map((claim) => {
      const mandate = workMandates.get(workMandateKey(claim.file, claim.seat));
      return { ...claim, ...(mandate === undefined ? {} : { mandate }) };
    });

const syncMastheadHeight = (): void => {
  const masthead = $("masthead");
  document.documentElement.style.setProperty("--masthead-height", `${masthead.offsetHeight}px`);
};

// Ephemeral presence is advisory: a failed cursor frame must not raise the write alarm. It must
// still be SAYABLE, though -- see ephemeral-post.ts for why a refusal gets a console.warn while a
// transport blip stays quiet, and for the wire-skew case that made the difference matter.
const postEphemeral = createEphemeralPost({ butler: () => recordBase });

// This seat's caret, published to peers as NAMES rather than offsets (see selection-presence.ts's
// header for why: an offset is a claim about a document version, and the receiver has a different
// one). `editor.doc` is deliberately the doc `selectionOffsets()` measured against -- the one on
// THIS screen -- so the conversion is exact at the moment it is made, and stays exact for every
// reader afterwards however either document moves.
//
// Still ephemeral, still never recorded: `postEphemeral` reaches the butler's in-memory presence
// channel, and no path from here touches `txns/` (docs/agent-presence.md § 5).
const publishSelectionNow = (): void => {
  selectionTimer = null;
  const range = editor?.selectionOffsets() ?? null;
  const frame = range === null || editor === null ? null : selectionFrame(editor.doc, range.from, range.to);
  const payload = frame === null ? "" : JSON.stringify({ seat: AGENT, ...frame });
  if (payload === lastSelectionPayload) return;
  lastSelectionPayload = payload;
  if (frame === null) {
    postEphemeral("/selection/clear", { seat: AGENT });
  } else {
    postEphemeral("/selection", { seat: AGENT, from: frame.from, to: frame.to });
  }
};

const scheduleSelectionPublish = (): void => {
  if (selectionTimer !== null) clearTimeout(selectionTimer);
  selectionTimer = setTimeout(publishSelectionNow, 80);
};

const installMastheadMeasure = (): void => {
  syncMastheadHeight();
  if ("ResizeObserver" in window) {
    new ResizeObserver(syncMastheadHeight).observe($("masthead"));
  } else {
    addEventListener("resize", syncMastheadHeight);
  }
  addEventListener("resize", scheduleConversationLayoutRefresh);
};

// THE COMMENT CONTROLS RETIRED WITH THE RAIL, and both of them were rail controls.
//
// "Show/hide comments sidebar" toggled a column that no longer exists; the Comments pane button
// is the whole of that question now, and it toggles like the other two. "Show resolved comments"
// reached across two regions to open a `<details>` inside the rail -- a control in the masthead
// operating a disclosure widget in the gutter, which is why it needed `aria-controls` pointing at
// an id in another subtree. The Comments root has an OPEN and a RESOLVED tab, so the resolved set
// is a place you go rather than a state you toggle from elsewhere.
//
// `commentsSidebarVisible` went with them. It was reader-local and never recorded, and nothing
// inherits it: a pane that is closed is closed, and the stack already says so.

// Task 7: the composer -- created EXACTLY ONCE, here, at module scope, and never again. Its own
// doc comment (composer.ts) carries the full "why": the subtree it owns must never be rebuilt,
// or a repaint landing mid-compose (a peer's reply arriving through `applyExternal`, exactly
// like any other doc change this surface repaints for) would replace the node holding a
// half-typed draft -- the defect this task exists to prevent, observed for real on this
// project's other surface on 2026-07-26. `onSend` reaches the record through Task 8's one write
// door (`writer.replyBlocks`) -- `writer` is null until `load()` finishes booting, which is the same
// window every other write callback below guards for; a Send clicked before that has nothing to
// send through yet.
// The record's own directory, once the surface knows it. Null until `fetchShelfEntries()`
// resolves (or refuses -- see that function's own doc comment).
let composerDocDir: string | null = null;
// THE SHELF RECORD LINKS RESOLVE NAMES AGAINST. Built from the same `GET /` roster as
// `composerDocDir`, immediately above -- one fetch, two derived answers. Threaded into
// `mountConversation` below so `[[name]]` decorates from the first mount onward; `null` here
// (fetch failed, or hasn't resolved yet) reaches `recordLinkDecorations` as the shelf-less arm,
// which yields no decorations rather than guessing. `load()` awaits the fetch BEFORE the first
// mount (Task 8), so in practice this is populated (or definitively null) by the time
// `mountEditor()` first runs -- it is not a value that changes out from under a live mount.
let shelf: Shelf | null = null;

const composer = createComposer({
  seats: menuSeats,
  mentionableSeats: () => cachedMentionable,
  // WHERE AN UNHELD MENTION GETS ITS BRIEF. Read at paint time, not captured: `docDir` arrives
  // with `load()` and this composer is built at module scope, so a captured value would be the
  // `null` that means "no record path" forever -- which the refusal renders as offering nothing.
  brief: () => ({ docDir: composerDocDir, butler: recordBase }),
  // The write door is not open until `load()` finishes. Before this, `onSend` returned false
  // and the composer returned from `doSend` having told nobody -- a dead button. NOT a fix for
  // any reported bug; a silent path that was wrong either way.
  onUnavailable: (why) => reportRefusal(why),
  onSend: (handle, blocks) => {
    try {
      // Optional chaining here used to turn a pre-ready writer into a silent successful send:
      // the composer cleared its local draft even though no transaction was minted.
      if (writer === null) return false;
      // `replyTarget ?? undefined`, never `?? ""`: `null` (no turn targeted) becomes `undefined`
      // (top-level, exactly as every send before this slice), which is a real absence -- an
      // empty string would be a fabricated handle no reply ever carries.
      writer.replyBlocks(handle, blocks, replyTarget ?? undefined);
    } catch (err) {
      if (!(err instanceof MintRefusedError)) throw err;
      reportRefusal();
      // RE-THROW: `composer.ts`'s `doSend` clears the textarea and refocuses ONLY after this
      // callback returns normally -- letting the refusal escape here (as it always did, silently,
      // before this fix) is what keeps a refused reply's draft on screen instead of clearing a
      // send that never reached the record. `replyTarget` stays set for the same reason: a
      // refused send has not answered anything yet.
      throw err;
    }
    replyTarget = null;
  },
});

// Find the ThreadView for `handle` fresh off `doc` -- a thread can be open, resolved, or
// orphaned, so both halves of `classify`'s partition are searched (the pane must open a
// resolved or orphaned thread exactly as readily as an open one; only the rail's absolute
// layer treats them differently).
const viewFor = (doc: Doc, handle: string): ThreadView | null => {
  const { open, group } = classify(doc);
  return open.find((v) => v.thread.handle === handle) ?? group.find((v) => v.thread.handle === handle) ?? null;
};

// Repaint the pane from the current doc + `activeHandle`. Wired below as `mountConversation`'s
// `onRepaint` -- the SAME `editor.subscribe(paint)` boot.ts already runs for the rail, not a
// second `editor.subscribe` of this module's own (round-1 review, Important: two independent
// subscriptions repainting overlapping DOM is how a surface starts double-firing). That one
// seam covers open, close (called directly from the pane's own close button, below), and every
// subsequent doc change -- a peer's reply arriving through `applyExternal` shows up in an
// already-open pane, not waiting for the reader to close and reopen it.
//
// The `!editor` guard matters beyond the obvious "not mounted yet": `onRepaint` is invoked from
// INSIDE `mountConversation`'s own first synchronous `paint()`, which runs before
// `mountConversation` has returned -- so on that very first call, `editor` (this module's
// variable, assigned from `mountConversation`'s return value below) is still its PREVIOUS value
// (`null`), not yet the fresh `Editor`. Returning early there is correct: `activeHandle` is
// also still `null` at that point (nothing has been opened yet), so there is nothing to paint.
//
// `onResolve`/`onReopen` reach the record through Task 8's writer -- Task 6 rendered the
// lifecycle control and wired it to call whatever callback it is given (owner ruling); this is
// that callback. Guarded the same way as `onSend`: `writer` is null before `load()` finishes.
//
// `composer.setThread(activeHandle)` runs on EVERY call here -- including the ones triggered by
// a peer's reply landing through `applyExternal`, mid-compose, with nothing about `activeHandle`
// having changed. That is deliberate, not incidental: it is this surface's real-world instance
// of composer.test.ts's "a repaint mid-compose does not touch the draft or the caret" -- calling
// `setThread` again with the SAME handle is exactly the repaint that test proves is safe,
// because `setThread` never rebuilds the composer's subtree (composer.ts's own doc comment).
// The in-turn editor, when one is open. Mounted AFTER `renderPane` has drawn the empty
// `.turn-edit-host` it goes into, and torn down through `closeTurnEditor` on every exit --
// save, cancel, thread change, or pane close. It is the surface registry's churning member;
// see turn-editor.ts's own header for why its teardown is load-bearing rather than tidy.
let turnEditor: TurnEditor | null = null;
let editingHandle: string | null = null;

// The composer's target for its NEXT send (Task 9, reply-branches slice): a turn's own "Reply"
// control sets this to that turn's handle; the thread-bottom composer sends `replyTo=undefined`
// (top-level, unchanged) whenever this is `null`. Cleared on a successful send and whenever the
// thread this belongs to stops being the open one (a different thread opens, or the pane
// closes) -- a target surviving either would answer a turn that is no longer on screen.
let replyTarget: string | null = null;

const closeTurnEditor = (): void => {
  turnEditor?.destroy();
  turnEditor = null;
};

/**
 * A THREAD IS A FRAME, NOT AN OCCUPANT.
 *
 * Every path that opens a thread -- a click on an inline anchor, a row in the Comments list, a
 * Notifications row, a presence chip -- comes through here, so all of them agree on what opening
 * one MEANS: push it onto the Comments root, whatever root was showing before. That is what makes
 * `back` land on the list of threads rather than wherever the reader happened to come from, and
 * what makes "opened from the Comments list" and "opened from the prose" the same gesture.
 */
/**
 * The PANE's half of opening a thread: push the frame and paint it.
 *
 * NOT AN OPENER. Callers must not reach this directly -- `goToThread` is the door, and it goes
 * through the MOUNT's opener first so the prose anchor is decorated too. This runs from
 * `mountConversation`'s `onOpen`, which is the mount telling us a thread was opened.
 *
 * THE BUG THIS SHAPE EXISTS TO PREVENT, and which it had for two commits: the Comments root
 * called this directly, so a thread opened from the roster set main.ts's `activeHandle`, pushed
 * the frame and painted the pane -- while the mount's own `activeHandle` stayed null and the
 * anchor in the prose was never marked. `goToThread`'s doc comment names that exact failure ("a
 * half-opened thread"), and routing around it reproduced it. Clicking the anchor worked; clicking
 * the row did not. Found by a browser gate, because both paths open the pane and only one of them
 * touches the document.
 */
const showThread = (handle: string): void => {
  activeHandle = handle;
  replyTarget = null; // a target from whatever thread was open before must not follow the switch
  setPaneStack(pushStack(showRoot(paneStack, "comments"), { kind: "thread", root: "comments", handle }));
  paintPane();
};

const closeActiveThread = (): void => {
  closeTurnEditor();
  editingHandle = null;
  activeHandle = null;
  replyTarget = null;
  if (closeThreadInMount !== null) closeThreadInMount();
  else paintPane();
  // POP, NOT CLOSE. Leaving a thread returns to the list it was pushed from -- that is the whole
  // meaning of a stack, and shutting the pane here would throw away the reader's place in the
  // roster they are working through. `pop` at depth 0 is a no-op, so a close arriving when no
  // thread is showing cannot dismiss the pane behind it.
  if (topOf(paneStack)?.kind === "thread") setPaneStack(popStack(paneStack));
};

const paintPane = (): void => {
  if (!editor) return;
  composer.setThread(activeHandle);
  const view = activeHandle === null ? null : viewFor(editor.doc, activeHandle);
  // The row half of the working spinner (reply-branches slice, Task 10): the SAME derivation the
  // pane header already reads (`threadActions()`'s own `agentWorkFor` call), so the header's
  // retirement and the row's placement can never disagree about which branch is working. `null`
  // whenever the state is not "working" at all -- `agentWorkFor`'s other states carry `branch:
  // null` themselves, but this reads defensively rather than trusting that by construction.
  const work = view === null ? null : agentWorkFor(view);
  renderPane({
    view,
    paneEl: $("pane"),
    agent: AGENT,
    // Re-derived every paint from the editor's own DOM, like the outline: a section number moves
    // when a section is inserted above it, so remembering one would be remembering a stale place.
    section: view === null ? null : sectionOf($("editor"), view.thread.handle),
    workingBranch: work?.state === "working" ? work.branch : null,
    editingHandle,
    onGoToAnchor: threadActionOpts.onGoToAnchor,
    onReact: (target, emoji, value) => {
      if (activeHandle === null) return;
      try { writer?.react(activeHandle, target, emoji, value); }
      catch (err) { if (!(err instanceof MintRefusedError)) throw err; reportRefusal(); }
    },
    onEdit: (handle) => { closeTurnEditor(); editingHandle = handle; paintPane(); },
    onReplyTarget: (handle) => { replyTarget = handle; composer.focus(); },
    // BOTH of these DELEGATE to the mounted editor rather than doing the work themselves, and
    // that is a correctness rule, not a tidiness one.
    //
    // The first version read source here and used an empty fallback. That fallback silently
    // turned "no editor is mounted" into
    // "empty the reply", and an empty edit EMPTIES a reply without retracting it
    // (buildEditReply's own contract). Data loss from a UI slip, through a fallback that looks
    // defensive. It was reachable: a peer retracting the reply mid-edit clears `turnEditor` on
    // the next paint while the Save button is still on screen.
    //
    // Delegating removes the hazard by construction -- with no editor there is nothing to ask,
    // so nothing happens -- and collapses TWO write paths (this one and the editor's own
    // Cmd/Ctrl+Enter) into one. Do not re-inline the write here; the duplication is what
    // produced the bug.
    onSaveEdit: () => { turnEditor?.save(); },
    onCancelEdit: () => {
      if (turnEditor !== null) { turnEditor.cancel(); return; }
      editingHandle = null;
      paintPane();
    },
    onRetractReply: (handle) => {
      if (activeHandle === null) return;
      try { writer?.retractReply(activeHandle, handle); }
      catch (err) { if (!(err instanceof MintRefusedError)) throw err; reportRefusal(); }
    },
    onTurnReplaced: () => {
      // `syncTurns` replaced the node a visibility dwell may have been observing (reaction,
      // edit, or other reply update). Re-resolve only on that reconciliation event, never on
      // an ordinary keypress repaint.
      const thread = activeHandle;
      if (thread !== null) requestAnimationFrame(() => { watchUnreadThread(thread); });
    },
    onResolve: threadActionOpts.onResolve,
    onReopen: threadActionOpts.onReopen,
    onClose: closeActiveThread,
  });
  // THE DISPLACEMENT IS THE STACK'S. This used to reach across and evict Changes by hand --
  // clearing its scope, its selection and its opened runs -- because two surfaces each owned
  // their own openness and one of them had to yield. `openRoot` replaces the stack, so there is
  // nothing here to evict, and `resetChangesScope` is called from the one place a root changes.
  // Note what was NOT done here and still is not: the read ledger is untouched. Closing a pane
  // is not reading.
  // Focus can only enter the pane after renderPane has created its controls. Keeping the shell
  // transition after the render also lets it restore the opener on close without a timer.
  //
  // THE SHELL IS THE STACK'S NOW. `setPaneStack` is the one place the dock opens and shuts, so
  // this paint no longer decides occupancy at all -- it draws a thread when the stack says one is
  // on top. What this guard used to prevent (an ordinary repaint evicting Changes because there
  // was no thread) is prevented structurally instead: a repaint cannot reach `setOccupant`.

  // The in-turn editor is mounted AFTER `renderPane`, into the empty host it just drew, and
  // only when one is owed and none is live. Both halves matter:
  //
  //   - "owed": a thread change or a pane close clears `editingHandle`, and any editor still
  //     standing from the previous thread is destroyed rather than left registered.
  //   - "none is live": every repaint reaches this line, including the ones a peer's arrival
  //     causes mid-edit. Remounting there would destroy the editor the author is typing in --
  //     the very thing Task 8's reconcile exists to prevent, undone one layer up.
  const editingReply = view === null || editingHandle === null
    ? null
    : view.thread.replies.find((r) => r.handle === editingHandle && !r.deleted) ?? null;

  if (editingReply === null) { closeTurnEditor(); editingHandle = null; return; }
  if (turnEditor !== null) return; // already open on this reply -- leave it alone

  const host = $("pane").querySelector<HTMLElement>(`.${TURN_EDIT_HOST_CLASS}`);
  if (host === null) return;
  turnEditor = mountTurnEditor({
    host,
    handle: editingReply.handle,
    blocks: editingReply.blocks,
    onSave: (handle, blocks) => {
      if (activeHandle === null) return;
      try {
        writer?.editReplyBlocks(activeHandle, handle, blocks);
        closeTurnEditor();
        editingHandle = null;
        paintPane();
      } catch (err) {
        // Task 9 carry-forward (binding ruling from Task 6): this used to catch ONLY
        // `MintRefusedError` and rethrow everything else -- which meant the freeze's own refusal
        // (buildEditReply, comments.ts: "this question was ruled ...; a ruled slate is frozen")
        // escaped UNCAUGHT past this handler on a browser edit of a ruled question turn, because
        // it was a bare `Error`. It is now `RulingRefusedError` (RECORD state -- the question was
        // decided since this editor opened), the SAME split `onOptionTap`'s catch already makes
        // for the body card's tap: `MintRefusedError` (EDITOR state) shows the curated default,
        // `RulingRefusedError` shows its own message, and anything else still rethrows -- a
        // genuinely unexpected error must not be swallowed here either.
        if (err instanceof MintRefusedError) { reportRefusal(); return; }
        if (err instanceof RulingRefusedError) { reportRefusal(err.message); return; }
        throw err;
      }
    },
    onCancel: () => { closeTurnEditor(); editingHandle = null; paintPane(); },
  });
  turnEditor.focus();
};

const paintAttribution = (): void => {
  attributionPainter?.paintNow();
};

const scheduleAttribution = (): void => {
  attributionPainter?.schedule();
};

// The Changes ledger. The memo lives in `changes.ts` (`createChangesLedger`) rather than here,
// because the property it protects -- a paint seam that is NOT O(history) -- is exactly the kind
// of claim that has to be gated by call count, and nothing can import `main.ts` to count.
const changesLedger = createChangesLedger();

const changesActs = (): readonly ChangeAct[] => {
  const c = client;
  // No client, no record to read. An empty ledger, never a stand-in row.
  return c === null ? [] : changesLedger(arrivals.events(), c.files(), c);
};

/**
 * ONE VIEW, and one memo over it -- shared by the pane's paint and the lane's `lit` accessor.
 *
 * Two `createChangesView()` instances would each be correct and the pair would still be wrong:
 * the "one ledger, two consumers" property is that the amber in the lane and the bold rows in
 * the pane are THE SAME derivation, and a shared memo makes them the same OBJECT rather than two
 * answers that happen to agree. It is also where the saving is -- the lane reads this once a
 * frame while the reader types.
 */
const changesViewOf = createChangesView();

const changesViewNow = () => changesViewOf(changesActs(), attentionReadFiles, changesScope);

/**
 * The rows' ink, memoized across paints. See `createInkCache` for why its key is the log SPAN and
 * not the row's identity: a late-merged transaction shifts the indices the excerpt was read from
 * without changing the filename it was filed under.
 */
const changesInk = createInkCache();

/**
 * THE PANE'S EXCERPT IS NOT THE BLOCK.
 *
 * Nothing in this function acknowledges an arrival, and that is a GATE, not a note.
 * `renderChangesPane` takes no acknowledgement callback and `changesView` takes no ledger
 * writer, so acknowledging from a pane render is unconstructible rather than merely
 * discouraged. Acknowledgement happens in exactly one place: `visibleReadTracker`, after the
 * real block has stayed readable in the viewport (attention-read.ts).
 *
 * ONE LEDGER. `attentionReadFiles` is the same set the bell reads. Two watermarks would drift,
 * and each would then lie about the other.
 */
/**
 * The Changes root's state. A DERIVATION, not a paint.
 *
 * The ink read stays HERE, on the derivation, rather than moving into the view: `groupInk` costs
 * two `docAt` replays per opened row, and a view that fetched its own would put those on the
 * paint path where a repaint nobody asked for costs a full history read. ONLY OPENED ROWS PAY --
 * a pane of forty closed rows replays the document zero times.
 */
const changesPaneState = (): ChangesPaneState => {
  const view = changesViewNow();
  const source = client;
  const ink = new Map<string, readonly ActInk[]>();
  const memberInk = new Map<string, readonly ActInk[]>();
  if (source !== null) {
    for (const group of view.groups) {
      if (!expandedRows.has(group.key)) continue;
      ink.set(group.key, changesInk(group, source));
      for (const act of group.acts) memberInk.set(act.file, actInk(act, source));
    }
  }
  return {
    groups: view.groups,
    readFiles: attentionReadFiles,
    scope: changesScope,
    ...(changesScopeLabel === undefined ? {} : { scopeLabel: changesScopeLabel }),
    selected: selectedAct,
    expanded: expandedRows,
    ink,
    memberInk,
    since: view.since,
  };
};

const changesHandlers: ChangesPaneHandlers = {
  onSelect: (key) => {
    selectedAct = selectedAct === key ? null : key;
    paintPaneChrome();
    // Selecting a row lights its block in the EXISTING passage wash and scrolls to it. The page
    // acquires no other treatment: no redline ink on the document.
    const handle = changesViewNow().groups.find((g) => g.key === key)?.blocks[0]?.handle;
    if (handle !== undefined) requestPassageArrival(handle, "in-page-link");
  },
  onToggleExpand: (key) => {
    // A fresh Set per toggle: `expandedRows` is read by a paint, and mutating the set the last
    // paint was handed makes the two disagree about what it contained.
    const next = new Set(expandedRows);
    if (!next.delete(key)) next.add(key);
    expandedRows = next;
    paintPaneChrome();
  },
  onClearScope: () => { changesScope = null; changesScopeLabel = undefined; paintPaneChrome(); },
};

/**
 * The masthead's Changes DOT is painted from the same view whether or not the root is showing --
 * an unseen-changes dot that only appeared once you opened the pane would answer a question you
 * had already answered by opening it.
 */
const paintChanges = (): void => {
  paintPaneButtons();
  if (rootOf(paneStack) === "changes") paintPaneChrome();
};

const openChanges = (scope: string | null = null, label?: string): void => {
  // THE ORDERING PROBLEM THIS BLOCK USED TO SOLVE IS GONE. It raised `changesOpen` before
  // closing the thread, because closing a thread repainted the pane and the paint surrendered
  // the dock when nobody was sitting in it -- so raising the flag afterwards let the seat go
  // empty for one frame and cost a full close-then-open for what is meant to be one handover.
  // A repaint can no longer reach `setOccupant` at all; the stack is set once, below.
  closeActiveThread();
  changesScope = scope;
  changesScopeLabel = label;
  // FINDING L3 (final whole-branch review). `changesScope`/`changesScopeLabel` are reset on
  // every open, but `selectedAct` was not -- so re-scoping to a different block (the lane click
  // at the bottom of this file calls `openChanges(block.id, ...)` while the pane is already
  // open) left the OLD selection standing in state. Harmless while the new scope's acts don't
  // happen to share that file, but `onClearScope` widens back to the whole record without
  // touching `selectedAct` either, which would resurrect a selection the reader never made
  // against the wider list. Clearing it here, alongside the scope it is scoped by, keeps the
  // two in lockstep the same way `closeChanges` already does below.
  selectedAct = null;
  // Same lockstep, same reason: an opened run left standing across a re-scope would show its
  // members under a list that no longer contains them.
  expandedRows = new Set();
  // `setPaneStack` paints the root before it asks the shell to open, so a frame showing the
  // frame before its contents cannot exist. The scope is set above because the paint reads it.
  setPaneStack(showRoot(paneStack, "changes"));
};

const closeChanges = (): void => {
  resetChangesScope();
  // NO "only if Changes still holds the seat" guard any more, and its absence is the point: that
  // guard existed because a close could fire after the Margin had taken the dock, and shut a pane
  // it did not own. `openRoot`/`close` operate on one value, so a stale closer cannot outrank the
  // current root -- it can only ask for a transition the stack has already made.
  if (rootOf(paneStack) === "changes") setPaneStack(closeStack());
};

/** The scoped view's state, cleared wherever the Changes root stops being what it was. */
const resetChangesScope = (): void => {
  changesScope = null;
  changesScopeLabel = undefined;
  selectedAct = null;
  expandedRows = new Set();
};

// Clicking a lane mark scopes the pane to that block. Exactly how the Margin already behaves:
// you do not choose "thread mode", you click a comment. Clicking the same block again unscopes.
//
// A MARK IS NOW CONDITIONAL, and this selector is why nothing else here had to change. Since
// amendment 1 the lane is empty unless the block changed since this reader's anchor, and
// `applyBlockCaptions` expresses that by not emitting `data-lane-mark` at all -- so an unchanged
// block falls out at the `closest()` below rather than at a second condition this handler would
// have to remember. It also makes the pill honest: the initials only ever appear where this
// click has somewhere to go, which is the whole reason the amendment ties the two together.
//
// The consequence worth naming: a mark can vanish under the reader, because the visible-read
// tracker clears the block's ink once it has genuinely been read. Click-again-to-unscope is
// therefore not the only way out, and never was -- the pane's own scoped line carries "show all".
$("editor").addEventListener("click", (event) => {
  const target = event.target instanceof Element ? event.target : null;
  const block = target?.closest<HTMLElement>("[data-lane-mark][data-z][id]") ?? null;
  if (block === null) return;
  // Only the lane strip itself, never the prose: a click in the text is a caret placement.
  //
  // THE STRIP MOVES, so the hit test has to. Above 760px it sits in the gutter to the LEFT of the
  // block's box; under `@media (max-width: 759px)` the lane has collapsed and the mark is drawn
  // ABOVE the block at `left: 0` (newsprint.css, the narrow-viewport block that travelled with
  // the lane-mark merge). Testing only the left edge made the pane unscopable by click at every
  // width below the breakpoint -- silently, since a discarded click looks like nothing at all.
  // The strip is drawn by a pseudo-element, so either way the event target is the block itself
  // and the rectangle is the block's; only WHICH edge the click falls outside changes.
  //
  // NO `preventDefault()` HERE, deliberately. There was one, and it read as "do not place the
  // caret" while doing nothing of the kind: caret placement is settled on `mousedown`, long
  // before a `click` handler can object. A line that looks like protection and is not is worse
  // than no line, so it is gone rather than moved -- clicking the strip places the caret in that
  // block and scopes the pane, which is the behaviour it always had.
  const box = block.getBoundingClientRect();
  if (event.clientX > box.left && event.clientY >= box.top) return;
  if (rootOf(paneStack) === "changes" && changesScope === block.id) { closeChanges(); return; }
  // An empty block has no words to name it. `""` is a defined string, so it would sail past the
  // `scopeLabel === undefined` spread and render as "Showing  — 1 act"; absence must refuse, not
  // substitute a blank.
  const label = block.textContent?.trim().slice(0, 48);
  openChanges(block.id, label === undefined || label === "" ? undefined : label);
});

// THE MARGIN TAP (Task 9, margin-questions spec §3/§4/§5). A click on a card option's "Choose"
// button reaches here through DELEGATION, not a preact `onClick`: `blocksToHtml`'s
// `[data-margin-option-tap]` button (packages/marginalia's reply-render.ts) is raw HTML,
// injected by pane-view.tsx's `TurnView` via `dangerouslySetInnerHTML` -- there is no vdom node
// for preact to attach a handler to. A listener on `#pane` itself (stable across every repaint,
// exactly like `#editor` above) is the only way in.
//
// The question turn's own handle is read off the button's containing `.turn[data-reply]` row
// (pane-view.tsx's `TurnView` stamps every turn with it); the ordinal is the button's own
// `data-margin-option-tap`. The THREAD handle needs no DOM lookup at all: `activeHandle` (module
// scope) already names the one thread the pane is showing -- there is only ever one.
//
// TWO REFUSAL TYPES, the same split `onOptionTap` (below, the body card's own tap) already
// makes: `MintRefusedError` is EDITOR state (not mounted, a composition still open) and shows
// its own curated default; `RulingRefusedError` is RECORD state (the question was decided, or
// changed, between render and click) and shows its own message. Neither is swallowed silently,
// and neither is a bare `Error` that would rethrow past this catch uncaught.
$("pane").addEventListener("click", (event) => {
  const target = event.target instanceof Element ? event.target : null;
  const tapBtn = target?.closest<HTMLElement>("[data-margin-option-tap]") ?? null;
  if (tapBtn === null) return;
  const turnEl = tapBtn.closest<HTMLElement>(".turn[data-reply]");
  const questionHandle = turnEl?.dataset["reply"];
  const ordinalStr = tapBtn.dataset["marginOptionTap"];
  if (activeHandle === null || questionHandle === undefined || ordinalStr === undefined) return;
  const ordinal = Number(ordinalStr);
  try {
    writer?.ruleMargin(activeHandle, questionHandle, ordinal);
  } catch (err) {
    if (err instanceof MintRefusedError) { reportRefusal(); return; }
    if (err instanceof RulingRefusedError) { reportRefusal(err.message); return; }
    throw err;
  }
});

// INVARIANT: nothing in this repaint seam may be O(history). The editor's live doc
// (`editor.doc`, txn-loop's in-place mutation) is the only doc a keypress reads; `client.doc`
// is a Store replay (base + every txn, memo invalidated on every edit) and belongs on cold
// paths only — send-time mention minting uses the envelope index above, not a replay. Full
// attribution repaint is also off this synchronous input seam: it walks the live record, so it
// is scheduled and coalesced after reconciliation rather than charged to the keypress task.
const paintSurface = (): void => {
  paintPane();
  scheduleAttribution();
  paintPaneButtons();
  paintPaneChrome();
  // Derived navigation is deliberately off the synchronous editor repaint seam: refresh()
  // only queues a frame-coalesced DOM derivation, so a keypress never walks the record here.
  tableOfContents?.refresh();
  figureCaptionDoors?.refresh();
  // Only an arriving notification can populate this set. Deferring the history scan keeps the
  // synchronous editor repaint seam constant-time while still catching a reply whose render
  // waited for compositionend.
  const pendingThread = activeHandle !== null && pendingAttentionThreads.has(activeHandle)
    ? activeHandle
    : null;
  if (pendingThread !== null) requestAnimationFrame(() => {
    if (watchUnreadThread(pendingThread)) pendingAttentionThreads.delete(pendingThread);
  });
};

// ---- transport (same butler as every agent) --------------------------------
//
// THE BROWSER-SIDE TWIN OF EXIT-0-WITHOUT-WRITING.
//
// This function used to be one line with a `console.error` in it. A refused POST (a seat the
// record server would not accept, a 500, a butler that died) printed to a console nobody has
// open, and the editor went on cheerfully accepting keystrokes -- a session reporting success
// while the record heard nothing. Everything below exists to make that impossible:
//
//   * a failed file is KEPT, in `undelivered`, instead of evaporating;
//   * the failure is SHOWN, in a banner and in the page's own appearance, not logged;
//   * delivery is RETRIED, so the surface heals itself when the butler comes back rather than
//     requiring the writer to notice, reload, and lose the burst they just typed.
//
// 409 counts as delivered: the butler is append-only and never overwrites, so "that file is
// already there" means the bytes arrived. Treating it as a failure would strand a retry loop
// on the one response that proves it succeeded.

// WHICH FAILURES ARE CURRENTLY LIVE. Two different things raise `#alarm` and set
// `data-writes="failing"` -- edits the butler has not accepted, and a record that would not load
// -- and they recover on completely unrelated events: the first on the poster's next successful
// drain, the second on the next swap that lands. Either can therefore recover while the other is
// still true, so neither recovery may take the banner down on its own authority.
//
// THE RULE IS SYMMETRIC, AND BOTH HALVES ARE LOAD-BEARING. Each recovery lowers its OWN flag
// unconditionally and then refuses to touch the banner while the other flag is still up, so the
// second one to arrive is what clears the page and neither can strand it. Reading the element to
// decide would not work: both write the same notice and the same dataset flag, so what is on
// screen cannot say whose it is.
let writesFailing = false;
let recordLoadFailed = false;
/**
 * The words the LIVE record-load failure put on `#alarm`, kept so they can be put back.
 *
 * `#alarm` holds one notice and two failures can be true at once. `reportRecordLoadFailure` writes
 * its words, the poster's `setFailing` then overwrites them with "N edits are not in the record",
 * and when the poster's drain finally succeeds `setHealthy` lowers its own flag and returns
 * without touching the element -- correctly, because the record-load failure is still true, but
 * leaving the SURVIVING failure described in the OTHER one's words. Nothing repaints it: the
 * poster only repaints while it is still failing. So the notice is remembered at the point it is
 * raised and repainted at the point the failure covering it goes away.
 *
 * The mirror direction needs no memory: `clearRecordLoadFailure` returning early leaves the
 * poster's own words up, and the poster calls `onFailing` on every retry (`reliable-post.ts`),
 * so its text repaints itself within two seconds.
 */
let recordLoadNotice: StatusNotice | null = null;

const setFailing = (reason: string, pendingCount: number): void => {
  const el = $("alarm");
  renderStatusNotice(el, {
    label: "not saving",
    detail: `${reason}. ${pendingCount} edit${pendingCount === 1 ? "" : "s"} ${pendingCount === 1 ? "is" : "are"} not in the record. ` +
    "Keep this tab open: delivery is retried every few seconds, and everything you typed is " +
    "still here.",
  });
  writesFailing = true;
  document.body.dataset["writes"] = "failing";
};

const setHealthy = (): void => {
  writesFailing = false;
  // AND IT DEFERS TO THE OTHER FAILURE, exactly as `clearRecordLoadFailure` defers to this one.
  // `onHealthy` fires after ANY successful drain, not only after a recovery, and there is a
  // reachable path where the drain that succeeds belongs to a record that is already gone:
  // `closeRecord` flushes the pending typing burst to the OLD record's base, `openRecord` then
  // throws for a shelf row whose record was deleted elsewhere, and the flush POST lands anyway
  // because the server itself is up. Clearing here would wipe the "not connected" banner and
  // un-dim the editor over a page with no editor, no client and no stream -- leaving the reader
  // with the furniture of a gone record and nothing on screen saying why, which is the one
  // conclusion `reportRecordLoadFailure`'s docstring says must never be reachable.
  if (recordLoadFailed) {
    // AND THE SURVIVING FAILURE GETS ITS OWN WORDS BACK. This element was last written by
    // `setFailing`, so without this line the drain that just succeeded leaves "N edits are not in
    // the record" on screen describing a failure that is over, while the failure that is NOT over
    // goes unsaid. See `recordLoadNotice`.
    renderStatusNotice($("alarm"), recordLoadNotice);
    return;
  }
  renderStatusNotice($("alarm"), null);
  delete document.body.dataset["writes"];
};

// THE OTHER HALF OF "loud refusal, never silent" (finding from the M2 whole-branch review):
// `writes.ts`'s `ensureFlushed` guard throws a `MintRefusedError` rather than anchor a write
// against a doc that might still be stale (an IME composition is likely open) -- but every
// call site below used to be a bare DOM listener with no catch, so the reader clicked
// Resolve/Send/Comment and the record heard nothing AND the page said nothing. This reuses
// the SAME `#alarm` element `setFailing`/`setHealthy` already own (never a second notification
// channel) rather than the raw error text -- a plain reader has no reason to know what "an IME
// composition" is as a diagnostic, but does know "finish typing, then try again". It does NOT
// set `document.body.dataset["writes"] = "failing"` (that dims the editor -- wrong register for
// "try again in a second", right register for "the record cannot be reached at all"), and it
// needs no explicit un-set of its own: the next successful write of ANY kind already flows
// through `post` -> `drain` -> `setHealthy()` below, which hides `#alarm` -- exactly the retry a
// reader takes once their composition ends.
//
// "UNCONDITIONALLY" IS WHAT THIS USED TO SAY, and it stopped being true when a record swap became
// possible: `setHealthy` now returns early while `recordLoadFailed` is up, repainting that
// failure's own words instead of clearing. So a refusal raised here can be STRANDED -- the reader
// finishes their composition, writes successfully, and the "not sent" line stays on screen under
// a record that would not load. That is the un-set this notice is claiming it does not need, and
// the claim is now conditional rather than free.
//
// THE SHAPE BEHIND IT, recorded here because it is bigger than this notice. `#alarm` has FOUR
// writers -- `setFailing`, `reportRecordLoadFailure`, `reportRefusal` and `reportLostDeletes`
// (plus `reportImageFailure` and `reportTableFailure`, which are the same class) -- and only the
// first two raise a flag saying their failure is live. The two clearers can therefore only reason
// about those two: `clearRecordLoadFailure` will take down a lost-deletes notice it knows nothing
// about, and `setHealthy`'s early return will strand a refusal. Fixing that properly means the
// element gaining an OWNER per notice rather than a pair of booleans -- a register, not a comment
// -- and it is deliberately not done in this wave. What is done is that the comments no longer
// claim the clearing is unconditional.
const reportRefusal = (why?: string): void => {
  const el = $("alarm");
  renderStatusNotice(el, {
    label: "not sent",
    detail: why === undefined
      ? "an edit looks still in progress (an IME composition may be open). Finish it, then try again: nothing you typed was lost."
      : why,
  });
};

const reportImageFailure = (error: Error): void => {
  renderStatusNotice($("alarm"), { label: "image not added", detail: `${error.message}.` });
};

const reportTableFailure = (error: unknown): void => {
  const detail = error instanceof Error ? error.message : String(error);
  renderStatusNotice($("alarm"), { label: "table not changed", detail: `${detail}.` });
};

// THE THIRD FAILURE THIS BANNER CAN MEAN, and the one the writer cannot otherwise detect.
//
// `setFailing` means "the record does not have what you typed". This means the opposite and is
// worse: the record has what you typed AND what you tried to remove. Liveness is decided by agent
// NAME (ADR 012), so a delete from a seat sorting below whoever last stamped those positions never
// takes -- while the insert beside it always does. The result is not the old text and not the new
// one but both, woven together at the edit's own boundaries, which reads as damaged prose rather
// than as a failed write. That is exactly how it went unnoticed in the field on 2026-08-18.
//
// The CLI refuses this write outright. This surface cannot: it is the keystroke path, and a
// refusal here would abort a keypress and lose typing. So the browser gets an ORACLE -- it does
// not block the edit, it explains it.
//
// NOTE THE FAILURE IS NOT SILENT HERE, IT IS UNEXPLAINED -- a different problem needing a
// different fix. `applyExternal` fires the repaint ping and the doc still holds the text, so the
// writer DOES see something: a deletion that would not stick, or text back after a reload. What
// they cannot see is why, that it is permanent, or that they are not the one who can fix it. An
// editor that appears to drop keystrokes is the wrong story and invites exactly the wrong response
// (press it again, harder). This banner supplies the missing half.
//
// Deliberately does NOT set `data-writes="failing"`: that dims the editor, which is the register
// for "the record cannot be reached at all". Everything here DID reach the record. Like
// `reportRefusal`, it carries no explicit un-set of its own -- the next successful write drains
// through `setHealthy`, which clears `#alarm` UNLESS a record-load failure is still up, in which
// case it repaints that failure's words over this one. And in the other direction this notice can
// be taken down by `clearRecordLoadFailure` -- a swap landing -- which knows nothing about lost
// deletes and clears the element anyway. Both are the four-writers-two-flags shape written up in
// full over `reportRefusal` above.
const reportLostDeletes = (lost: readonly BlockedDelete[]): void => {
  renderStatusNotice($("alarm"), lostDeleteNotice(lost));
};

const post = (file: WireFile): void => {
  if (!poster) throw new Error("newsprint: writer is not ready");
  poster.post(file);
};

const refresh = async (): Promise<void> => {
  if (!client || !editor || !peerBoundary) return;
  // WHICH RECORD IS ASKING, captured before the suspension below -- the same handle-less release
  // `openRecord`'s backlinks fetch uses, for the same reason. The trigger is ordinary: a peer
  // writes to the record you are in, the stream's `txn` frame calls this, and you click a shelf
  // row before `/txns` answers. `closeRecord` runs synchronously inside that click and nulls all
  // three bindings above, so without this the resolved fetch either throws a TypeError inside a
  // `void refresh().then(...)` nobody catches, or -- worse, if `openRecord(B)` has already
  // finished -- folds record A's transactions into B's Store, advancing B's allocator with A's
  // ids and adding A's seats to B's roster.
  const generation = recordGeneration;
  // A read failure is NOT an alarm on its own -- the writer's own words are safe, and the
  // banner must mean exactly one thing ("the record does not have what you typed") or it will
  // be learned as background noise. It must still not become an unhandled rejection, so the
  // fetch is guarded here; if the butler really is down, the next commit raises the banner.
  let body: { txns: { name: string; content: unknown }[] };
  try {
    body = (await (await fetch(`${recordBase}/txns`)).json()) as { txns: { name: string; content: unknown }[] };
  } catch {
    return;
  }
  if (generation !== recordGeneration) return;
  // AND THE BINDINGS AGAIN, because the narrowing above is a LIE ACROSS THE AWAIT: TypeScript
  // carries the guard on line one over the suspension, so `client.files()` below type-checks
  // clean against a `client` that `closeRecord` may have nulled while the fetch was in flight.
  // The generation check on the line above is the one that catches the swap; this catches any
  // future release path that does not go through `closeRecord`, and costs three reads.
  if (!client || !editor || !peerBoundary) return;
  const known = new Set(client.files().map((f) => f.name));
  const fresh = asFiles(body.txns).filter((f) => !known.has(f.name));
  if (fresh.length === 0) return;
  // CAUSAL ORDER FIRST (final whole-branch review, I3). The butler serves `/txns` in
  // FILENAME-LEXICOGRAPHIC order (`readdirSync(...).sort()`, tools/butler/src/server.ts), where
  // `julian.10-12.json` precedes `julian.5-7.json`. The `fresh.sort(compareOrder)` that used to
  // stand here was deleted along with the `applyExternal` loop it was written for, but the batch
  // is still consumed in array order downstream -- `seedAttentionFromRecord`'s sibling, the
  // arrival feed, and (before C1's fix) `observeIds`' progressive probe. Sorting costs one
  // envelope decode per arriving file and removes a whole class of order-sensitivity from
  // everything below, rather than requiring each consumer to prove it does not care.
  fresh.sort(compareOrder);
  // ADR 023 amendment: ARRIVAL is unconditional -- the Store folds the peer's work and the
  // editor's allocator observes its ids right now, whatever the editor is doing. Only the
  // RENDER waits for a flush-safe boundary (peerArrived below), because rendering a Store
  // that does not yet hold the user's unflushed keystrokes would discard them.
  client.integrate(fresh);
  rememberWorkMandates(fresh);
  const arriving = fresh.map((f) => txnOf(parseAnyTxn(f.json)));
  passageArrival?.clearIfAffected(footprintOf(client.doc, arriving));
  // `resolveAgainst: client.doc` (C1): `client.integrate` ran on the line above, so the Store's
  // doc already contains every one of these transactions. Resolving island types against IT --
  // rather than against the editor's doc, which ADR 023's boundary rule deliberately leaves
  // stale while a composition is open -- is what makes this clock walk independent of render
  // state. Without it a same-agent island-change id can be missed permanently; `setDoc` never
  // re-walks. See packages/editor-core/src/txn-loop.ts's `observeIds`.
  editor.observeIds(arriving, { resolveAgainst: client.doc });
  for (const agent of agentsFromFiles(fresh)) seatsInRecord.add(agent);
  recomputeMentionSeats();
  peerBoundary.peerArrived();
};

// `?as=` is how this tab appears in the butler's presence roster.
const connect = (): void => {
  // THE RECORD THIS STREAM IS FOR. Captured here rather than read late, so every asynchronous
  // answer this function's listeners produce can tell whether the record that asked is still the
  // record on screen. `connect()` is called from `openRecord`'s last line, so this is that
  // record's generation.
  const generation = recordGeneration;
  const params = new URLSearchParams({ as: AGENT });
  // `doc=` is not sent, and no longer exists: the base already carries `/<name>`, so the record
  // is chosen by the path before the seat claim is read. `?as=` is the only parameter left.
  const es = new EventSource(`${recordBase}/events?${params}`);
  eventSource = es;

  // The claimed time and the activity kind are read back off the integrated file rather than
  // taken from the frame: the butler's txn frame carries only `file` and `mintingSeat`, while
  // `meta.time` and the ops both live inside the envelope. This is a linear scan of the ledger,
  // which is fine HERE and would not be inside a keypress — it runs once per arriving
  // transaction, never per keystroke, and the keypress ADR's O(record) bar is about typing.
  const tryEnvelope = (json: string) => {
    try {
      return parseAnyTxn(json);
    } catch {
      return null; // an undecodable envelope costs a label, never the feed
    }
  };

  const noteArrival = (raw: string, kind: "txn" | "mention"): void => {
    // WHICH RECORD THIS FRAME BELONGS TO. Both callers below reach this through
    // `void refresh().then(...)`, so the frame's own record can have left the screen between the
    // stream delivering it and this running -- `closeRecord` closes the `EventSource`, which
    // stops the NEXT frame and does nothing about a promise already in flight. Unguarded, record
    // A's file lands in `arrivals` (deduped by FILE NAME, which collides across records) and in
    // B's durable read ledger via `markOwnArrivalRead`. `refresh()` declines on the same
    // comparison; this is the half that runs after it.
    if (generation !== recordGeneration) return;
    try {
      const frame = JSON.parse(raw) as { file?: unknown; mintingSeat?: unknown; to?: unknown };
      if (typeof frame.file !== "string" || typeof frame.mintingSeat !== "string") return;
      const found = client?.files().find((f) => f.name === frame.file);
      const env = found === undefined ? null : tryEnvelope(found.json);
      const activity = env === null ? null : classifyTxnActivity(env.ops);
      markOwnArrivalRead(frame.file, frame.mintingSeat, AGENT, markAttentionRead);
      const attentionChanged = arrivals.offer({
        kind,
        file: frame.file,
        seat: frame.mintingSeat,
        ...(kind === "mention" && typeof frame.to === "string" ? { to: frame.to } : {}),
        ...(env?.meta.time === undefined ? {} : { claimedTime: env.meta.time }),
        ...(activity === null ? {} : {
          activity: activity.kind,
          ...(activity.thread === undefined ? {} : { thread: activity.thread }),
          ...(activity.reply === undefined ? {} : { reply: activity.reply }),
          ...(activity.anchor === undefined ? {} : { anchor: activity.anchor }),
        }),
      });
      paintAttention();
      // The ledger grew. The masthead dot, the open pane and the lane all answer from it, and
      // all three are repainted from this one call -- there is no second place an arrival is
      // folded into the Changes surface.
      paintChanges();
      scheduleAttribution();
      const startsUnread = !attentionReadFiles.has(frame.file);
      if (attentionChanged && startsUnread && activity?.thread !== undefined) {
        const thread = activity.thread;
        pendingAttentionThreads.add(thread);
        if (thread === activeHandle) requestAnimationFrame(() => {
          if (watchUnreadThread(thread)) pendingAttentionThreads.delete(thread);
        });
      }
    } catch {
      // Attention is advisory. A malformed frame costs an entry, never the document surface.
    }
  };

  es.addEventListener("txn", (e) => {
    // Integrate FIRST, so the claimed time is readable off the ledger when the arrival is
    // recorded. The arrival's position in the feed is still the order this tab saw the frame.
    void refresh().then(() => noteArrival((e as MessageEvent).data, "txn"));
  });
  es.addEventListener("mention", (e) => {
    void refresh().then(() => noteArrival((e as MessageEvent).data, "mention"));
  });
  es.addEventListener("presence", (e) => {
    try {
      const seats = JSON.parse((e as MessageEvent).data) as { agent?: unknown; since?: unknown }[];
      rosterPresence = seats
        .filter((s): s is PresenceSeat => typeof s.agent === "string" && typeof s.since === "number")
        .sort((a, b) => a.since - b.since || a.agent.localeCompare(b.agent));
      rosterSeats = rosterPresence.map((s) => s.agent);
      paintMastheadPresence();
      recomputeMentionSeats();
      paintAttention();
    } catch {
      // Presence is advisory. A malformed frame should cost the menu, not the document surface.
    }
  });
  es.addEventListener("working", (e) => {
    try {
      const claims = JSON.parse((e as MessageEvent).data) as {
        seat?: unknown;
        thread?: unknown;
        file?: unknown;
        since?: unknown;
        branch?: unknown;
      }[];
      workingClaims = claims
        .filter((c) =>
          typeof c.seat === "string" &&
          typeof c.thread === "string" &&
          typeof c.file === "string" &&
          typeof c.since === "number")
        .map((c): WorkingClaim => ({
          seat: c.seat as string,
          thread: c.thread as string,
          file: c.file as string,
          since: c.since as number,
          // String-or-absent on the wire (the butler's own spread-when-present shape); an older
          // butler or CLI that never learned branches exist sends no key at all, which lands here
          // as `null` -- never a guess, and the same "nothing to resolve" value `branchRootFor`
          // (zettel-cli/src/index.ts) itself returns.
          branch: typeof c.branch === "string" ? c.branch : null,
        }));
      recomputeMentionSeats();
      paintMastheadPresence();
      paintPane();
      paintPaneChrome();
      paintAttention();
    } catch {
      // Working status is ephemeral; malformed status must not disturb editing.
    }
  });
  es.addEventListener("selection", (e) => {
    try {
      const next = parseRemoteSelections(JSON.parse((e as MessageEvent).data)).filter((s) => s.seat !== AGENT);
      // THE ECHO GATE (board row 36). Refresh only when the frames that actually reach the paint
      // changed. Without this, this seat's own caret movement round-trips through the butler
      // (server.ts's broadcastSelection sends to every client, including the poster) and
      // reconciles its own document on every selectionchange -- see selection-presence.ts's
      // sameSelectionFrames.
      if (sameSelectionFrames(remoteSelections, next)) return;
      remoteSelections = next;
      // Board row 36: a GENUINE peer frame (one that changed) still must not reconcile the DOM
      // out from under a live IME composition. Route through the same boundary peerArrived/
      // writeArrived already share, rather than calling editor.refresh() directly.
      peerBoundary?.presenceArrived();
    } catch {
      // Selection presence is advisory; malformed frames cost only remote cursors.
    }
  });
};

// A per-call counting allocator seeded from the append-only ledger's own filenames
// (doc-dir.ts's `nextCounterFor`, never a doc walk) -- the ONLY safe way to mount
// `createEditor` with `agent: AGENT` over a doc that may already carry txns authored
// under that same agent (a reconnecting seat). Passing no `alloc` here would restart
// this session's local counter at 1 and collide with the loaded doc's existing
// same-agent ids (see @zettel/editor's createEditor doc comment).
const seatAllocator = (agent: string, names: readonly string[]): Allocator => {
  let next = nextCounterFor(names, agent);
  return {
    agent,
    alloc: (n) => Array.from({ length: n }, () => ({ agent, counter: next++ })),
    observe: (id) => { if (id.agent === agent && id.counter >= next) next = id.counter + 1; },
  };
};

// THE ALLOCATOR IS PER-RECORD; ITS CONSUMERS ARE PER-PAGE, and this is the seam between them.
//
// `seatAllocator` above is seeded from ONE record's own filenames, so a second record needs a
// second one or its first mint collides with ids that record already carries. But the block menu,
// the question tools, the table tools and the keydown vocabulary are installed once, on `#editor`
// and on `document`, and keep whatever object they were handed -- so handing them a record's
// allocator directly would pin the page to the first record's counter space forever.
//
// They are handed this facade instead: one stable `Allocator` for the life of the page that
// forwards to whichever record's allocator is current. It is the same "read it live, never
// capture it" discipline as `editor: () => editor` everywhere else in this file, written as an
// object because `Allocator` is the shape those installers take.
let recordAlloc: Allocator | null = null;
const alloc: Allocator = {
  agent: AGENT,
  // Absence refuses: with no record open there is no counter space to allocate out of, and a
  // fresh counter of this facade's own is exactly the collision `seatAllocator` exists to
  // prevent. Unreachable while a record is mounted -- every caller is an editor gesture.
  alloc: (n) => {
    if (recordAlloc === null) throw new Error("newsprint: no record is open");
    return recordAlloc.alloc(n);
  },
  // An id observed with no record open belongs to no counter space, so there is nothing to
  // advance. Unlike `alloc` this is a notification, not a request: it owes no answer.
  observe: (id) => { recordAlloc?.observe(id); },
};

// ADR 021 Task 6: one collector for the page's lifetime. Since ADR 023 this surface has ONE
// integration path -- `Client`/`Store`'s replay (`client = new Client(..., skips.sink)`, below)
// -- and that is where every peer op-skip is reported from; the editor no longer folds peer
// transactions of its own. `mountConversation`'s `onSkip` (threaded to `createEditor` ->
// view-dom `mount` -> `createTxnLoop`) still points at this SAME collector, but it now covers
// only this editor's LOCAL edits and its presentation hooks. One collector, so the surface has a
// single answer rather than two half-instrumented ones. V1 still only console.warns
// (`skipCollector`'s own doc comment, boot.ts); this is the single place a later pane can ask
// "what could I not do?".
const skips = skipCollector();

// PAGE FURNITURE THE RECORD HALF READS, so it sits at module scope rather than inside `load()`.
// All three are built once for the page and none of them touches the DOM or the network until
// something calls them. They are here rather than in `load()` because `openRecord`'s
// `mountEditor` reaches all three, and a local of `load()` cannot be seen from there.
//
// The two presenters hold no record state. THE SCHEDULER DOES -- a pending buffer of commits and
// a live idle timer, both belonging to whichever record filled them -- and that is precisely why
// `closeRecord` drains it. Built once because BOTH halves need it (`mountEditor` wires
// `onCommit`; the composition and blur listeners in `load()` drive it), not because it is
// stateless. A scheduler rebuilt per record would drop the burst instead of sending it.

// Task 10: the create-offer surface. Built once, here -- one banner, retargeted per click,
// not one built per mount (there is only ever one mount today, but this stays correct if a
// future remount ever exists, the same discipline `paneShell` already follows).
const recordLinkOffer = createRecordLinkOfferPresenter($("record-link-offer"));
// `location.search` rides onto every row, exactly as it does for the Documents pane and for
// record-link navigation below: this page refuses a URL with no `?as=`, so a backlink that
// dropped it would be a link to a refusal.
const backlinksFoot = createBacklinksFootPresenter($("backlinks-foot-host"), location.search);

// Local commits -> fold into the client's own doc/wire ledger, then POST -- coalesced by
// the commit-scheduler (M1 acceptance amendment; see commit-scheduler.ts's own doc
// comment for the full rationale/verification). `client!` is safe here because every path into
// this closure runs while a record is open: `onCommit` fires from a live editor, the idle timer
// is cancelled by the flush `closeRecord` performs BEFORE it nulls `client`, and that flush is
// itself the last call. Hoisted ABOVE the first editor
// mount (Task 9): `mountEditor` below needs `scheduler` to already exist so it can wire
// `onCommit` on EVERY mount, not only the first.
const scheduler = createCommitScheduler({
  commitLocal: timestampedCommitLocal((txn, door, time) => {
    const file = client!.commitLocal(txn, door, time);
    scheduleAttribution();
    return file;
  }),
  post,
});

/**
 * Everything the record on screen owns, released. Called before `openRecord` swaps to another
 * one -- the page around it (its shell, its listeners, its presenters) is deliberately untouched.
 *
 * The inverse of `openRecord`'s acquisitions: the buffered typing burst, the per-mount teardowns
 * and the mount's own handles, the peer-render boundary, the editor, the live stream and the four
 * lists its frames filled, the read ledger, the Store, the allocator, and the two facts derived
 * from this record's own files (`seatsInRecord`, `composerDocDir`) -- then the generation, so a
 * late answer knows.
 *
 * THAT LIST IS ENFORCED, NOT MERELY WRITTEN DOWN -- FOR TWO FUNCTIONS, AND THE BOUNDARY IS THE
 * POINT. `record-session-symmetry.test.ts` reads this file and takes every module-scope binding
 * written by `openRecord` (its whole range, `mountEditor` included) and by `connect()`, then reds
 * on any one this function never mentions -- unless it is named in that test's `UNRELEASED` map
 * with the reason it is safe to leave. `connect()` is scanned because the stream is where four of
 * this record's most visible facts come from and it is a sibling function, not a nested one; that
 * was a real hole until this slice, and this comment claimed otherwise before anyone had checked.
 *
 * WHAT IS RELEASED HERE BUT NOT SCANNED, said plainly rather than implied -- because a reader who
 * trusts the gate needs to know where it stops. Two classes fall outside it:
 *
 *   * Anything written by a function those two merely CALL. `recomputeMentionSeats` writes
 *     `cachedMentionable` and `cachedMenuSeats`; this function releases them by calling it.
 *   * Anything declared `const`, which the gate's `let` sweep cannot see by construction:
 *     `arrivals` and `pendingAttentionThreads`, both per-record and both keyed on FILE NAMES,
 *     which collide across records, and `dwellGenerations`, which stamps each armed dwell with
 *     the record that armed it. All three are cleared above, by hand.
 *
 * AND ONE THAT IS DELIBERATELY NOT CLEARED: `preLedgerReadFiles`, the set `attentionReadFiles` is
 * pointed back at above. It is keyed on file names too, so in principle it collides the same way
 * -- but `markAttentionRead` is its ONLY writer and only while no ledger exists, and
 * `changes-wiring.test.ts` pins that confinement by counting every mention of the set in this
 * file and allowing `closeRecord` exactly one: the hand-back. Clearing it here would be a second
 * hand on a set whose whole design is that it has one, and would red a gate whose own comment
 * warns against raising its number to make it green.
 *
 * WHAT MAKES THAT SAFE IS A GUARD, NOT AN ORDERING ARGUMENT -- and the earlier version of this
 * paragraph got that wrong in a way worth recording. It argued the exposure was nil because
 * `openRecord` points `attentionReadFiles` at the next record's ledger before seeding anything
 * from that record's files, so nothing painted for the next record is ever read out of
 * `preLedgerReadFiles`. That covers the SECOND branch of `markAttentionRead` and never analysed
 * the first: once B's ledger is published, a late dwell armed under A takes the `attentionReadLedger
 * !== null` arm and writes A's file names into B's DURABLE per-record ledger, which is not a
 * between-records window at all and does not wash out on the next paint. So the tracker carries
 * a generation of its own now (`dwellGenerations`, above `visibleReadTracker`): a dwell whose
 * stamp is not the record on screen is refused before `markAttentionRead` is reached, which
 * closes both branches at once and leaves this set genuinely unreachable rather than
 * unobservable.
 *
 * A later slice that adds to either class will not be caught here. That is the gate's edge, and
 * it is written down rather than left to be discovered from the screen.
 */
const closeRecord = (): void => {
  // THE PENDING BURST BELONGS TO THE RECORD THAT TYPED IT, and it is FLUSHED, never discarded:
  // every op in there is text the reader actually put on screen and already carries in their undo
  // history, so dropping it loses their work with nothing on screen to say so. Leaving it is
  // worse still -- the scheduler's 500ms idle timer would fire after the swap and fold record A's
  // ops into record B's Store, then POST them there.
  //
  // FIRST, before `client` is nulled below, because the flush lands through `client.commitLocal`.
  //
  // `setComposing(false)` rather than a bare `flush()`: a flush is a deliberate no-op while
  // composing (commit-scheduler.ts's gate 4), and the editor that would have sent the
  // compositionend to drain it is about to be destroyed, so no later call is coming. Clearing the
  // gate flushes as its own last act. This is the ONE place outside the two compositionstart/
  // compositionend listeners where this file asserts composition state, and it asserts it about
  // an editor that is ceasing to exist rather than duplicating mount's authority over a live one.
  scheduler.setComposing(false);
  // THE PER-MOUNT TEARDOWNS, run here rather than only at the next mount. `mountEditor` calls
  // both before it rebuilds, which is right across a REMOUNT and silently wrong across a CLOSE:
  // between two records there is no next mount yet, so a listener on the destroyed mount's host
  // would stay armed with nothing to answer to.
  detachAnchorPreview?.();
  detachAnchorPreview = null;
  detachRecordLinks?.();
  detachRecordLinks = null;
  editor?.destroy();
  editor = null;
  // The mount's own thread doors. Both readers already carry an explicit "pre-mount safety"
  // else-branch; leaving these pointing at a destroyed mount is what makes a pane gesture take
  // the dead path INSTEAD of the fallback this code already has for exactly this window.
  openThreadInMount = null;
  closeThreadInMount = null;
  // WHAT THE PANE IS SHOWING BELONGS TO THE RECORD THAT WAS SHOWING IT. `paneStack` can hold a
  // `{ kind: "thread" | "block", handle }` frame, and a handle is `offset.agent-b64` -- the same
  // string can be live in two records and will resolve against either. Carried over, the dock
  // stays open on a frame the next record does not have, or (worse) on one it has as a DIFFERENT
  // thread; `activeHandle` is the same fact one layer down, and `composer.setThread` would offer
  // to reply into it.
  //
  // THE ROOT SURVIVES, THE FRAMES DO NOT. `showRoot` at the root already showing drops everything
  // above it, so a reader who navigates with Threads or Changes open keeps the pane they chose
  // and loses only the per-record frames stacked on it -- each root rebuilds its own contents
  // from the record now mounted. `rootOf` is null exactly when the stack is already closed.
  //
  // INVISIBLE TO THE SYMMETRY GATE, and to the blind class its own comment names: `paneStack` and
  // `activeHandle` are written by CALLEES (`setPaneStack`, `showThread`), never by `openRecord`
  // itself, so no `let` sweep over that function's body can see either being acquired.
  //
  // Through the one door rather than by assignment, so the shell's occupant and the chrome move
  // with the state. Safe at this point: `editor` is null two lines above, so `threadActions`
  // takes its null arm, `paintPane` returns early, and the attribution paint `setPaneStack`
  // schedules finds `doc()` null and declines.
  activeHandle = null;
  editingHandle = null;
  replyTarget = null;
  const showingRoot = rootOf(paneStack);
  setPaneStack(showingRoot === null ? closeStack() : showRoot(paneStack, showingRoot));
  // The peer-render boundary belongs to the mount it was built from (`mountEditor`'s `liveSync`).
  // `refresh()` already guards on it, but the compositionend listener reaches it through `?.`
  // alone -- which over a destroyed editor is a live call, not a skipped one.
  peerBoundary = null;
  eventSource?.close();
  eventSource = null;
  // AND WHAT THAT STREAM PUT ON THE PAGE. Closing the `EventSource` stops the next frame; it does
  // nothing about the frames already folded into these four, and every one of them is about the
  // record just closed. `remoteSelections` is the sharp one: `mountEditor`'s `extraDecorations`
  // draws it over whatever document is mounted, so record A's peer carets would be painted at
  // A's offsets into B's prose -- a caret with a name on it, in the wrong text. The roster and
  // the working claims are the masthead's and the mention menu's, and they would each be a list
  // of who is in a record the reader has left. B's own stream refills all four within a frame or
  // two of connecting, which is exactly the window this closes.
  rosterPresence = [];
  rosterSeats = [];
  workingClaims = [];
  remoteSelections = [];
  attentionReadLedger = null;
  attentionReadFiles = preLedgerReadFiles;
  client = null;
  // The `alloc` facade refuses while this is null, which is the honest answer in the window
  // between two records: there is no counter space to mint out of, and the closed record's is
  // the one answer that must not be given.
  recordAlloc = null;
  seatsInRecord.clear();
  composerDocDir = null;
  // THE ARRIVAL FEED, WHICH IS THIS TAB'S READING OF ONE RECORD. It dedupes by FILE NAME and file
  // names collide across records -- `julian.1.json` is in nearly all of them -- so carrying it
  // over corrupts the next record's Changes surface in both directions: `seedAttentionFromRecord`
  // offers B's files and every name A already held is refused, dropping B's own arrivals; the
  // survivors are then joined to B's files by name (`changesLedger`), painting A's seat, claimed
  // time, activity and thread over B's content, and lighting A's acts in the attribution lane.
  // Exactly the class `remoteSelections` above is cleared for, on the surface it shows up on
  // most.
  arrivals.clear();
  pendingAttentionThreads.clear();
  // AND THE STAMPS ON EVERY DWELL THIS RECORD ARMED. `visibleReadTracker` cannot be stopped from
  // here -- it is page-lifetime and holds no handle this function can reach -- so emptying the
  // stamps is how a dwell that completes after the swap is refused: `onRead` finds no generation
  // for its key and declines rather than acknowledging A's files against B's ledger.
  dwellGenerations.clear();
  // The two caches derived from the four lists cleared above plus `seatsInRecord`. Recomputed
  // rather than assigned here, so there is one definition of what a mentionable seat is; with
  // every input now empty it yields empty, and the masthead is repainted to match. Both calls are
  // safe with no record open -- neither touches `client` or `editor`.
  recomputeMentionSeats();
  paintMastheadPresence();
  // LAST, so that everything above has already been released when a late answer checks. Any
  // asynchronous work started under the record just closed compares its captured generation
  // against this and declines to paint.
  recordGeneration += 1;
};

/**
 * Open one record onto the page's furniture: fetch it, build the Store over it, mount the editor,
 * and subscribe to its stream.
 *
 * Everything in here belongs to ONE record and is built again for the next one. Everything in
 * `load()` around the call belongs to the PAGE and is built once, whatever record is showing.
 */
const openRecord = async (base: string): Promise<void> => {
  // ONE RECORD, ONE ADDRESS -- AND THIS FUNCTION IS WHERE IT IS WRITTEN DOWN. `connect()` at the
  // end of this function, `refresh()`, the composer's brief and the record panel all read the
  // module-scope `recordBase` rather than this argument, and the read ledger is keyed on
  // `attentionRecord`; all three have to name the same record. This used to REFUSE a `base` that
  // disagreed with `recordBase`, which made the disagreement loud but left the caller holding the
  // job of mirroring the value first -- a step every future caller has to remember, and the one
  // this file could just do. Both are derived here from the single argument instead, so a caller
  // has nothing left to keep in step and the mismatch is unconstructible rather than merely
  // reported.
  recordBase = base;
  attentionRecord = requireDocumentName(new URL(base).pathname);
  // WHICH RECORD IS ASKING. Captured before the first await, and compared again by every answer
  // that arrives late enough for the record to have changed underneath it.
  const generation = recordGeneration;
  // THE SHELF FETCH AND THE RECORD FETCH RUN CONCURRENTLY, and BOTH are awaited before the
  // first mount (Task 8, closing Task 7's gap). `fetchShelfEntries()` is the same `GET /`
  // roster `composerDocDir` has always needed -- previously fired fire-and-forget
  // (`void fetchDocDir().then(...)`) so the chrome could paint before it resolved. It is now
  // ALSO awaited, so `shelf` (module scope, above) is resolved -- or definitively `null` on
  // failure, never guessed -- before `mountEditor()` below ever runs. Racing it against `/doc`
  // rather than sequencing after it is what keeps this from costing a second round trip on top
  // of the first: the wait here is bounded by whichever of the two is slower, same as before
  // this task when only `/doc` was awaited. What a reader sees in the gap: nothing -- a link is
  // never painted plain and then repainted styled. The only visible cost is a `GET /` failure,
  // which leaves `shelf` (and `composerDocDir`) `null`, exactly the no-decorations behaviour
  // this surface already had before this task existed.
  const [shelfEntries, body] = await Promise.all([
    fetchShelfEntries(),
    fetch(`${base}/doc`).then((res) => res.json()) as Promise<{ base: unknown; txns: { name: string; content: unknown }[] }>,
  ]);
  // THE RECORD MAY HAVE LEFT WHILE THIS WAS IN FLIGHT, and from here on every line acquires
  // something. `closeRecord` bumps the generation as its last act, so a swap during either of
  // this function's two suspensions lands here -- and without this check the stale call goes on
  // to assign `client`, mount an editor and open a stream for a record that is no longer on
  // screen, silently replacing the mount that IS. Nothing has been acquired yet at this point,
  // so returning releases everything there is to release.
  if (generation !== recordGeneration) return;
  composerDocDir = shelfEntries?.find((d) => d.name === attentionRecord)?.path ?? null;
  shelf = shelfEntries === null ? null : shelfFromEntries(shelfEntries);
  // WARM THE SHELF (spec 2026-09-02 §3). The Documents pane's three reads start now, behind the
  // record's own load, so its first open finds the list, the arrangement and the state already
  // here and paints once from them. Re-run on every record swap because the state is per-record
  // and per-reader: which seats are here, and what is owed, changes with the room you are in.
  // `paintDocuments` paints nothing while the pane is closed, so this is a read, not a flash.
  void readShelf(++documentsRead);
  renderRecordTools($("record-tools"), { docDir: composerDocDir, butler: base });
  const files = asFiles(body.txns);
  // THE SECOND SUSPENSION. Opened into a local and only then published, so a swap during the
  // ledger open leaves nothing of this record's behind to null: `closeRecord` has already run,
  // and an assignment after it would be an acquisition with no matching release.
  const ledger = await openAttentionReadLedger({
    record: attentionRecord,
    reader: AGENT,
    initialFiles: files.map((file) => file.name),
    onError: (error) => console.warn("newsprint: attention read state is tab-local", error),
  });
  if (generation !== recordGeneration) return;
  attentionReadLedger = ledger;
  attentionReadFiles = ledger.readFiles;
  client = new Client(AGENT, JSON.stringify(body.base), files, skips.sink);
  client.onLostDeletes(reportLostDeletes);
  rememberWorkMandates(files);
  for (const agent of agentsFromFiles(files)) seatsInRecord.add(agent);
  seedAttentionFromRecord(files);
  recomputeMentionSeats();
  paintAttention();
  // ONE LEDGER MEANS ONE FIRST PAINT. Every writer of the Changes button's dot is a
  // `paintChanges()` call. Without this line a reader returning to a record after being away sees
  // the LANE light amber (`paintAttribution()` runs the lit accessor the moment the painter
  // exists) while the Changes button shows no dot -- until some unrelated frame arrives or a
  // dwell completes. Two consumers of one set, disagreeing, arrived at by a forgotten repaint:
  // the exact failure this slice is about. Safe here: `client` is assigned above and the pane is
  // closed, so this only paints the button.
  paintChanges();

  // The per-record half of the module-scope `alloc` facade: a fresh counter space, seeded
  // from THIS record's own filenames.
  recordAlloc = seatAllocator(AGENT, client.files().map((f) => f.name));

  tableOfContents = createTableOfContents({
    editorHost: $("editor"),
    host: $("contents"),
    onNavigate: (heading) => passageHash?.followLink(heading.id),
  });
  figureCaptionDoors = createFigureCaptionDoors({ host: $("editor") });
  // `mountConversation` (boot.ts) owns the whole editor+rail assembly: `showBlock:
  // isBodyBlock` hides the comment region's own raw block (a `comment-thread` island under
  // the writer's prose -- this surface carries no marginalia organs of its own), while
  // `decorations: decorationsFor` (Task 3) paints the conversation anchored INSIDE the body,
  // and the rail paints on mount and repaints on every subsequent doc change. `isBodyBlock`'s
  // rule is IMPORTED there, not restated: `@zettel/marginalia`'s predicate is the same one
  // `zettel read` skips the region by, so the two readers of one record cannot drift about
  // what the document says. The region's own block stays reachable only through
  // `zettel read --comments`; this hides the block, not the thread anchored inside the body.
  // Extracted to boot.ts (not inlined here) so a test can call the exact same assembly this
  // page mounts with -- main.ts itself cannot be imported by a test (fetch/EventSource/
  // location.search all run at its module top level).
  //
  // Task 9: pulled out of the boot sequence into a NAMED function -- the ONE mount path, so any
  // future remount (there is none today; the time machine's scrub-triggered remount was the
  // original reason and is retired -- see Task 8) reaches the SAME assembly the boot path uses,
  // not a second, drifting copy. Re-registering `editor.onCommit` on every call matters:
  // `onCommit` is a listener on the ONE `Editor` instance `mountConversation` just built, and a
  // fresh instance starts with no listeners of its own.
  const mountEditor = (): void => {
    editor = mountConversation({
      agent: AGENT, doc: client!.doc, alloc,
      editorHost: $("editor"),
      // The SAME collector `client` was constructed with, above -- one place, not two, per
      // the doc comment on `skips` (round-1 review: two collectors would just be two black
      // holes instead of one).
      onSkip: skips.sink,
      // Task 8: closes Task 7's gap. `shelf` (module scope, above) is resolved -- or
      // definitively `null` -- by `load()` BEFORE this function's first call, so the very
      // first mount already carries whatever `GET /` answered; a `[[name]]` never renders
      // plain and then repaints styled. `mountConversation`'s own `opts.shelf ?? null`
      // handles the `null` case as the unconstructible arm (record-links.ts), not a fallback.
      shelf,
      extraDecorations: (doc) => remoteSelectionDecorations(doc, remoteSelections, AGENT),
      // Task 6: a click on a rail card opens the Study pane. Setting `activeHandle` here is
      // enough -- `mountConversation`'s own `onOpen` wrapper (boot.ts) calls its `paint()` right
      // after this returns, and `paint()` calls `onRepaint` (below), which is `paintPane`. No
      // separate repaint call belongs here; see `onRepaint`'s own comment for why NOT wiring a
      // second `editor.subscribe` matters (round-1 review, Important).
      registerOpenThread: (open) => { openThreadInMount = open; },
      registerCloseThread: (close) => { closeThreadInMount = close; },
      onOpen: (handle) => {
        // `mountConversation` has already set its own active handle; this pushes the frame that
        // makes the pane show it. Without it the thread is decorated in the prose and the dock
        // never opens -- the state says "a thread is active" and the screen says nothing.
        showThread(handle);
        lastPaneHandle = handle;
        recomputeMentionSeats(); // composer opened: refresh @ from current roster ∪ working ∪ authors
        // The mount paints immediately after this callback. Observe on the next frame so a rail
        // click counts only replies that are genuinely on-screen, never the act of opening.
        requestAnimationFrame(() => {
          if (watchUnreadThread(handle)) pendingAttentionThreads.delete(handle);
        });
      },
      // THE ONE REPAINT SEAM (round-1 review, Important): boot.ts's `editor.subscribe(paint)` is
      // already this surface's single "the doc changed, redraw" signal for the rail; the pane
      // rides that SAME signal via `onRepaint` rather than a second, independent
      // `editor.subscribe(paintPane)` of this module's own. Two subscriptions repainting
      // overlapping DOM (the pane can show the same reply the rail's excerpt is built from) is
      // how a surface starts double-firing and how one of them quietly loses -- see boot.ts's
      // own `onRepaint` doc comment for the full reasoning, including why `paintPane`'s
      // `!editor` guard is load-bearing here (this callback fires once, synchronously, from
      // INSIDE `mountConversation`, before this very `editor = ...` assignment completes).
      onRepaint: paintSurface,
      // Task 6: the tap. A click on a question card's option button reaches here already
      // resolved to the QUESTION's and the chosen OPTION's own markers (mount's own DOM->model
      // translation) plus the option's rendered text -- this callback's only job is minting,
      // through the one write door (`writer.rule`), same refusal shape as every other write
      // callback in this module. The asker is the question marker's OWN minting agent
      // (`askerSeatOf` in tools/zettel-cli/src/index.ts reads the identical field) -- never
      // session state, never the seat that clicked.
      //
      // TWO REFUSAL TYPES, deliberately handled apart (fix round 1, Finding 2). `MintRefusedError`
      // (writes.ts's `ensureFlushed`) is about EDITOR STATE -- not mounted, or a composition
      // still open -- so its message ("an edit looks still in progress...") is right for that
      // and wrong for anything else, which is why `reportRefusal()` is called with NO argument
      // there: the curated default IS the message. `RulingRefusedError`
      // (@zettel/marginalia's `buildQuestionRuling`) is about RECORD STATE -- a peer deleted the
      // question or the option between render and tap -- a different reason entirely, so it is
      // shown with ITS OWN message (`reportRefusal(err.message)`), never the composition text.
      // Before this fix `RulingRefusedError`'s predecessor was a bare `Error`, which this catch
      // could not distinguish from a genuine bug: it rethrew, escaping `mount.ts`'s
      // `handleOptionTap` before its own post-write `writeSelection(before)` ran, so a dead-option
      // tap both showed the reader nothing AND stranded the caret wherever the button put it.
      // Swallowing (not rethrowing) either refusal here is what lets that restore still happen.
      onOptionTap: (question, option, optionText) => {
        try {
          if (writer === null) return;
          writer.rule(question, option, question.markerId.agent, optionText);
        } catch (err) {
          if (err instanceof MintRefusedError) { reportRefusal(); return; }
          if (err instanceof RulingRefusedError) { reportRefusal(err.message); return; }
          throw err;
        }
      },
      onQuestionOther: (question, asker, slot) => {
        openQuestionOtherForm(slot, {
          onSubmit: (answer) => {
            if (writer === null) return;
            writer.answerOther(question, asker, answer);
          },
          onError: (err) => {
            if (err instanceof MintRefusedError) { reportRefusal(); return; }
            if (err instanceof RulingRefusedError) { reportRefusal(err.message); return; }
            throw err;
          },
        });
      },
    });
    // THE PREVIEW IS ATTACHED PER MOUNT, and torn down with it. It listens on the editor host, so
    // a detach that outlived its editor would keep a dead node's listeners alive and hand the next
    // mount a second set. `detachAnchorPreview` holds exactly one teardown at a time.
    detachAnchorPreview?.();
    detachAnchorPreview = attachAnchorPreview({
      editorEl: $("editor"),
      hostEl: anchorPreviewHost($("anchor-preview-host")),
      previewFor,
      // The SAME door every other opener uses -- the mount's, so the anchor is decorated too. A
      // preview that opened the pane without marking the prose would be the half-opened thread
      // `goToThread` has warned about since before this slice.
      onOpen: (handle) => goToThread(handle, false),
    });
    // TASK 10: closes Task 8's gap -- `installRecordLinks` existed, was correct, and had no call
    // site. Same discipline as the anchor preview just above: torn down and rebuilt per mount, so
    // a remount cannot leave a dead listener behind a live second one.
    detachRecordLinks?.();
    detachRecordLinks = installRecordLinks($("editor"), {
      // A GETTER, not the value captured at this call: `shelf` (module scope) is resolved once,
      // before `load()`'s first `mountEditor()` call, but reading it live rather than by value
      // costs nothing and matches every other accessor this mount closure hands downstream
      // (`editor: () => editor`, `doc: () => editor?.doc ?? null`, etc.).
      shelf: () => shelf,
      // THE ROUTE THE BUTLER ALREADY SERVES. `baseForRecord` is built from `hrefFor`, the SAME
      // path-builder the Documents pane's rows use (documents-pane.tsx), so a record-link and a
      // shelf row agree on what a name's URL is -- and the navigator carries `?as=` (this
      // reader's seat) onto every URL it pushes, so the page the click lands on is still seated.
      //
      // This used to read "A full navigation, not a client-side route change -- this page has
      // none", and that was true until the navigator existed. `follow` rather than `clicked`
      // because this caller is a SPAN's handler: the adapter above has already caught the event,
      // decided the name resolves, and called preventDefault -- there is no event here to weigh,
      // and no browser default left to fall back to.
      navigate: (name) => { recordNavigator?.follow(name); },
      offerCreate: (offer) => recordLinkOffer.show(offer),
    });
    editor.onCommit((txn, meta) => {
      passageArrival?.clearIfAffected(footprintOf(editor!.doc, [txn]));
      scheduler.onCommit(txn, meta);
    });
    // Fix round 1 (Critical / Minor-5): `liveSync`/`writer`/`peerBoundary` are rebuilt HERE,
    // fresh, on EVERY mount (boot, and any future remount) -- not constructed once and handed a
    // `Proxy` that forwards to whatever `editor` currently is. The Proxy this replaced only had
    // a `get` trap: `in`, `set`, `Object.keys`, and `instanceof` all fell through to the empty
    // target object and LIED, and it re-bound a fresh function on every single property access
    // (`liveEditor.f !== liveEditor.f`). Worse, it did not remove the actual hazard by itself --
    // a captured value goes stale, and a forwarding proxy just relabels the crash it produces
    // once accessed. Rebuilding these three objects against THIS mount's real, freshly-live
    // `editor` closes the hazard structurally: nothing downstream ever holds a reference to an
    // editor this function did not just construct. The window where no mount exists at all
    // (formerly the whole duration of a scrub session; today, briefly, between `editor.destroy()`
    // and the next `mountEditor()` call, e.g. across a re-mount) is closed separately, atomically,
    // by `editorReady` below -- see `writes.ts`'s `ensureFlushed` for why a live reference alone
    // is not sufficient to close that half.
    //
    // ADR 023 amendment: `liveSync.boundary` is the ONE peer-render boundary instance for this
    // mount's lifetime: `refresh()` (module scope, below) hands it every peer arrival, and
    // `writer` hands it every write-door mint (Task 8 fix round 1, Finding 1) -- sharing the
    // instance is what coalesces the two into one owed render when they race the same open
    // composition.
    const liveSync = createLiveSync({ editor, client: client!, scheduler });
    peerBoundary = liveSync.boundary;
    // Task 8: the one write door. Every verb flushes the scheduler first (so the Client's own
    // doc, which the write anchors against, never lags a burst the editor already committed),
    // refuses to mint while pending work survives that flush OR the editor is absent
    // (writes.ts's own `ensureFlushed` -- `editorReady` is this task's addition, checked FIRST,
    // before either the flush or any Client verb runs), then feeds the Client's freshly-minted
    // txn's ids to THIS editor's allocator (`observeIds`) and hands the render to
    // `liveSync.boundary` -- closing both the two-allocators-one-seat gate AND (Finding 1) the
    // composition gate a direct `setDoc` used to skip entirely.
    // `onApplied` arrives from the passage-arrival work that landed on `main` while this slice
    // was in review. It is wired HERE, inside `mountEditor`, rather than at the module scope it
    // originally occupied: this task deleted the `Proxy` live-handle that made a once-built
    // `writer` survive a scrub teardown, and rebuilds the writer per mount instead. Its body is
    // unchanged -- it still clears any arrival marker the freshly-minted txn's footprint covers,
    // against the Client's post-write doc rather than the editor's, which is the point of the
    // `postDoc` parameter.
    writer = createWriter({
      client: client!, editor, scheduler, boundary: liveSync.boundary, post, mentionableSeats,
      editorReady: () => editor !== null,
      onApplied: (txn, postDoc) => {
        passageArrival?.clearIfAffected(footprintOf(postDoc, [txn]));
      },
    });
  };
  mountEditor();

  // Task 10: "Referenced by" -- the corpus's own citations to this record (Task 6's route).
  // Fired here, after each record's first mount; nothing about the foot depends on the editor
  // being live (it reads OTHER records, never this one), so it does not block boot the way the
  // shelf/doc fetch above does. `backlinksFoot.render` (backlinks-foot.ts) is what keeps a
  // failed fetch from rendering the same empty foot a genuinely uncited record does.
  //
  // THE REQUEST FOLLOWS THE SWAP; THE RESPONSE HAS TO BE MADE TO. `fetchBacklinks` reads
  // `recordBase` late, so a request issued after a navigation asks the right server -- but this
  // one was issued BEFORE, and `backlinksFoot` is page-lifetime, so without the generation check
  // record A's citations would paint under record B. There is no handle to release for a fetch
  // already in flight; declining to paint is the release.
  void fetchBacklinks().then((rows) => {
    if (generation !== recordGeneration) return;
    backlinksFoot.render(rows);
  });

  // THE STREAM BELONGS TO THE RECORD. Subscribed here rather than by the boot chain that used to
  // run it (`load().then(connect)`), so that a record swap gets its own `EventSource`:
  // `closeRecord` hangs the old one up and this opens the next.
  connect();
};

/**
 * The record could not be loaded, said on screen rather than to the console.
 *
 * ONE SURFACE FOR BOTH ROUTES. The boot path has rendered this since before the page could
 * navigate, on the argument that "the one thing the human must not conclude is that the page is
 * merely slow". A failed SWAP leaves the reader strictly worse off than a failed boot: the editor
 * has already been destroyed, the stream hung up and `client` nulled by `closeRecord`, so the
 * page is showing the furniture of a record that is gone. It gets the same notice.
 */
const reportRecordLoadFailure = (base: string, err: unknown): void => {
  // REMEMBERED, NOT ONLY RENDERED. `setFailing` can overwrite this element while the failure is
  // still true; `setHealthy` puts these words back when the failure that overwrote them ends.
  recordLoadNotice = {
    label: "not connected",
    detail: `could not load the record from ${base} (${err instanceof Error ? err.message : String(err)}). ` +
    "This page is not editable: nothing typed here could be saved.",
  };
  renderStatusNotice($("alarm"), recordLoadNotice);
  recordLoadFailed = true;
  document.body.dataset["writes"] = "failing";
};

/**
 * A record is on screen again, so the notice from the one that would not load comes down.
 *
 * THE HALF THAT WAS MISSING, AND IT IS THE HALF THAT MATTERS. The notice above says "nothing
 * typed here could be saved" and dims the editor with it -- correct while it is true, and the one
 * thing this surface must never get wrong once it is not. Before this, only `setHealthy` cleared
 * either, and `setHealthy` fires on a successful POST drain; so the natural next act after a
 * failed swap -- clicking another, VALID, shelf row -- mounted a working record under a
 * not-connected banner and left it there until the reader's first successful write. Right as boot
 * semantics, where nothing can recover without a reload. Wrong the moment the failure is
 * recoverable, which is what this slice made it.
 *
 * IT WILL NOT TAKE DOWN A BANNER IT DOES NOT OWN, and `setHealthy` observes the mirror of this
 * rule for the same reason. `setFailing` writes the same element and the same dataset flag for
 * undelivered writes, which a record loading successfully says nothing about; that one comes down
 * on the poster's own drain. In the window where both were true the words on screen may be this
 * failure's while the live one is the poster's -- both mean "your writing is not safe", and the
 * poster repaints its own text on its next retry two seconds later (`reliable-post.ts` calls
 * `onFailing` on every attempt, not once per transition).
 *
 * NEITHER SIDE CAN STRAND THE PAGE. This lowers `recordLoadFailed` before it consults
 * `writesFailing`, and `setHealthy` lowers `writesFailing` before it consults `recordLoadFailed`,
 * so whichever recovery arrives second finds the other flag already down and clears the banner.
 */
const clearRecordLoadFailure = (): void => {
  if (!recordLoadFailed) return;
  recordLoadFailed = false;
  recordLoadNotice = null;
  if (writesFailing) return;
  renderStatusNotice($("alarm"), null);
  delete document.body.dataset["writes"];
};

/**
 * Take the page from the record it is showing to `name`, without reloading it.
 *
 * The whole swap, in the order the two lifetimes demand: close, then open. `closeRecord` flushes
 * the typing burst that belongs to the record being left BEFORE anything of the next one exists,
 * which is why this cannot be `openRecord` alone.
 *
 * THE SHELF SURVIVES A NAVIGATION, DELIBERATELY. `openRecord` refetches `GET /` today because it
 * was carved out of `load()` whole; the list it produces is the same list for every record on
 * this host, so a navigation gets a fresh one for free. What does NOT happen is a refetch driven
 * by anything else: no polling, no refresh on focus. A record created elsewhere appears on the
 * next navigation or the next boot, and until then link decorations rank against the list this
 * page last fetched. Slice 3's autocomplete inherits exactly this and should say so rather than
 * discovering it.
 */
const goToRecord = async (name: string): Promise<void> => {
  const base = baseForRecord(name);
  closeRecord();
  // A SWAP THAT THROWS MUST NOT BE SILENT. Both of the navigator's call paths discard this
  // promise (`void options.go(name)`), and there is no `unhandledrejection` handler on this page,
  // so an unguarded rejection here would leave a reader with no editor, no stream and nothing on
  // screen to say why. A shelf row for a record deleted elsewhere reaches this on a stale list --
  // and the shelf paragraph in this function's own doc comment is why that list is allowed to be
  // stale: nothing refetches it between navigations.
  try {
    await openRecord(base);
  } catch (err) {
    reportRecordLoadFailure(base, err);
    return;
  }
  // A SECOND CLICK MAY HAVE OVERTAKEN THIS ONE, in which case `openRecord` returned without
  // mounting anything and the page belongs to that later record. `attentionRecord` is assigned by
  // whichever call ran last, so comparing against it is asking "is this swap still the one on
  // screen?" -- and the page-level facts below must only be told about the record that is.
  if (attentionRecord !== name) return;
  // A RECORD IS ON SCREEN, so the notice left by one that would not load is no longer true. It
  // says "nothing typed here could be saved" and dims the editor to match, and until this line
  // the only thing that took either down was the reader's next successful write.
  clearRecordLoadFailure();
  // AND THE BOOT LINE WITH IT. A boot whose record would not load leaves `#booting` reading "the
  // editor did not start" and the rest of the page built around it (see `load()`); this swap is
  // the editor starting, so the line and the notice come down together rather than the notice
  // alone contradicting the words beside it. Idempotent -- `hidden` is already true on every
  // other route here.
  $("booting").hidden = true;
  // The front door reopens the record you were last in. Before this slice every visit was a page
  // load and remembered itself on the way in; a swap has to say so too, or navigating away from
  // the boot record and closing the tab reopens the one you left.
  rememberLastRecord(localStorage, attentionRecord);
  // The shelf's "reading" row moved. `paintDocuments` reads the name off `location.pathname`,
  // which the navigator has already pushed, so a repaint is the whole of it.
  paintDocuments();
};

/**
 * Build the page, then open the first record onto it.
 *
 * These two halves used to be one sequence. What stays here outlives any single record -- the
 * masthead measure, the pane shell, the composer's element, the surfaces registry, and every
 * listener on `#editor` and on `document` -- and is built exactly once, however many records this
 * page goes on to show.
 */
const load = async (): Promise<void> => {
  // Rendered twice on purpose: once immediately so the chrome is on screen while the record
  // loads, and again once the roster below resolves. The second render is what enables the
  // copy-paste commands; before it they are visibly disabled rather than wrong.
  renderRecordTools($("record-tools"), { docDir: null, butler: recordBase });
  paintAttention();
  installMastheadMeasure();

  // The composer's `el` (id `pane-composer`) is appended INSIDE `#pane` as a static sibling
  // BEFORE `mountConversation` (in `openRecord`) ever runs its first `paint()` -- that first
  // `paint()` is synchronous, inside the `mountConversation` call itself, and reaches `paintPane` (via
  // `onRepaint`), which calls `renderPane`. `renderPane` (pane.ts) creates its own `#pane-body`
  // child with `prepend`, precisely so that a composer already mounted here lands AFTER the
  // body rather than being fought over by two callers appending to the same parent -- see
  // pane.ts's own `bodyHost` doc comment. Appended once, here, for the whole life of the page;
  // nothing after this line ever re-appends or replaces it.
  paneShell = createPaneShell({
    paneEl: $("pane"),
    // ESCAPE CLOSES THE PANE, whatever is in it and however deep. The shell used to have to ask
    // WHO was sitting in the dock and route to that surface's own closer, because each surface
    // owned its own openness -- and routing wrongly left one of them believing it was still up
    // while the dock was shut. There is one thing to close now.
    onClose: () => setPaneStack(closeStack()),
    onLayoutChange: scheduleConversationLayoutRefresh,
    restoreFocus: () => {
      // WHERE THE CARET GOES WHEN THE PANE SHUTS. This used to hunt the rail for the card the
      // reader opened, so focus landed back on the index entry. The rail is gone and the Comments
      // list is INSIDE the pane being closed, so there is nothing there to return to -- the
      // document is where the reader was, and it is where they go back to.
      return $("editor");
    },
  });
  // FINDING L2 (carried, and deliberately not reasoned away). The old Changes glyph was rendered
  // and armed at module scope, before `load()` awaited `/doc`, so a click in that window flipped
  // the flag and painted the ledger while `paneShell` did not yet exist -- `setOccupant` silently
  // no-opped and the glyph read pressed over a closed dock until a second click.
  //
  // The pane buttons are painted by `paintPaneButtons`, which nothing calls before `load()`, so
  // that window looks closed by construction. THAT IS AN ARGUMENT, NOT A GUARANTEE: it depends on
  // no future caller painting the buttons earlier, which is exactly the kind of thing a later
  // slice changes without noticing. So the seat is still claimed the moment the shell comes into
  // being. `setPaneStack` is idempotent -- re-applying the current stack repaints the header,
  // the root and the buttons and re-asserts occupancy -- so this costs one transition and cannot
  // diverge, whether or not the window it guards still exists.
  setPaneStack(paneStack);
  $("pane").append(composer.el);

  poster = createReliablePoster({ butler: () => recordBase, onFailing: setFailing, onHealthy: setHealthy });
  flushLocalEdits = () => scheduler.flush();

  // THE HISTORY STACK GETS ONE OWNER, and this is where it is born: page furniture, built before
  // the first record and outliving every one of them. `passage-hash.ts` gave `popstate` up in
  // Task 1 because it cannot tell whether a popped fragment belongs to the record on screen --
  // handles are `offset.agent-b64` and the same string is live in two records -- and this is the
  // half that can, because it is the half that knows what `go` just mounted.
  //
  // AND THE CONTROL THAT MAKES IT USABLE. This window has no browser chrome of its own -- no
  // address bar, no Back button -- so following a record link out of a document was a one-way
  // trip while the stack was being written perfectly. `history.back()` rather than a name this
  // page remembers: the stack already knows where the reader came from, and a second memory of it
  // would be a second answer to disagree with.
  const backButton = $("go-back");
  backButton.addEventListener("click", () => { history.back(); });
  // BOUND TO A LOCAL, NOT TO `recordNavigator`. The module-scope binding is nullable and this
  // callback would have to answer for a null it can never receive -- it is handed to the object
  // being built, so it cannot run before that object exists.
  const nav: RecordNavigator = createRecordNavigator({
    browser: window,
    // READ, NEVER CAPTURED: `attentionRecord` is reassigned by every `openRecord`, and a pop
    // compares against what is mounted NOW, not what was mounted when this was built.
    mounted: () => attentionRecord,
    go: goToRecord,
    // WRAPPED, NOT PASSED. `requestPassageRestore` is a `let` that `load()` reassigns further
    // down; handing the function itself over here would pin this to the value it holds at this
    // line, which is the pre-`passageArrival` stand-in.
    restorePassage: (handle) => { requestPassageRestore(handle); },
    // THE PROTOCOL BETWEEN THE TWO OWNERS. A traversal across a fragment fires `popstate` AND
    // `hashchange`; this page hears the first here and the second in `passage-hash.ts`, and
    // arming it is what stops one traversal being acted on twice.
    suppressNextHashChange: (handle) => { passageHash?.suppressNextHashChange(handle); },
    historyMoved: () => { backButton.hidden = !nav.canGoBack(); },
  });
  recordNavigator = nav;
  nav.start();
  // DEFENCE IN DEPTH, NOT A DISAGREEMENT THIS CAN RESOLVE. `start()` has just set the navigator's
  // floor to the depth of the entry it is standing on, so `canGoBack()` is `false` here by
  // construction and this can only ever re-assert the `hidden` index.html already ships. It stays
  // because the two facts it reconciles -- what the markup says and what the navigator says -- are
  // written down in different files, and a later slice that gives `start()` any other opening
  // position should find the paint already here rather than have to notice it is missing.
  backButton.hidden = !nav.canGoBack();

  // A BOOT THAT CANNOT OPEN ITS RECORD MUST STILL FINISH BUILDING THE PAGE.
  //
  // Everything below this line is FURNITURE -- the fold, the passage machinery, the attribution
  // painter, the surface registration, the image ingest, and every composition/blur/
  // selectionchange/keydown listener on `#editor`. An unguarded throw here skipped all of it and
  // left `load()`'s outer `.catch` to paint a notice over a half-built page. That was survivable
  // while a record swap meant a page load, because the page had no way to reach a second record
  // without rebuilding itself. It is not survivable now: `#shelf-link`'s listener is registered
  // at module scope and `openDocuments` runs its own fetches, so after a failed boot a reader can
  // open the shelf, click a row, and `goToRecord` will mount an editor onto a page that has none
  // of the above -- an editable document with no fold, no passages, no attribution, no image
  // ingest and no keyboard, under a `#booting` line still saying the editor did not start.
  //
  // So the failure is REPORTED and the build continues. `openRecord` is the one call here that
  // acquires a record; the rest acquire nothing from it and are null-safe with none mounted (the
  // whole page/record split rests on that), so the reader gets a working shell and a shelf they
  // can navigate out of.
  let recordOpened = true;
  try {
    await openRecord(recordBase);
  } catch (err) {
    recordOpened = false;
    reportRecordLoadFailure(recordBase, err);
    // The same correction the outer `.catch` makes, made here because that catch no longer runs
    // for this failure: "loading the editor…" forever is its own quiet lie.
    renderStatusText($("booting"), "the editor did not start.");
  }

  const removedPassageHost = document.createElement("div");
  removedPassageHost.className = "removed-passage-arrival";
  removedPassageHost.hidden = true;
  $("editor").before(removedPassageHost);
  removedPassage = createRemovedPassagePresenter({
    host: removedPassageHost,
    locate: elementAtCollapsePoint,
  });
  passageMarker = createPassageMarker();
  passageArrival = createPassageArrivalController({
    resolve: resolvePassage,
    navigate: navigateToPassage,
    marker: passageMarker,
  });
  attributionPainter = createAttributionPainter({
    editorEl: $("editor"),
    mastheadEl: $("masthead-attribution"),
    // `editor === null` is a REAL state, not an impossible one: there is legitimately no editor
    // before boot's first mount completes and, briefly, during any later remount, and
    // `paintAttribution`'s deferred sibling `schedule()` can fire in that window. This read used
    // to be `editor!.doc` and threw an uncaught TypeError whenever a deferred paint landed there
    // (the time machine's scrub teardown was the original way to hit it -- see Task 8). The
    // painter's own accessor type is `() => Doc | null` now and it skips the paint on null --
    // see `createAttributionPainter`'s comment for why the type moved rather than a
    // cancel-on-teardown hook going in here.
    doc: () => (editor === null ? null : editor.doc),
    index: () => attributionIndexFor(client!.files()),
    // ONE LEDGER, second consumer. The lane's amber and the pane's unread rows are the same
    // fact: both come out of `changesViewNow()` over `attentionReadFiles`, and neither is
    // derived anywhere else -- the shared memo means they are literally the same object.
    //
    // THIS ACCESSOR RUNS ON EVERY SCHEDULED ATTRIBUTION PAINT, which is once a frame while the
    // reader is typing, so BOTH memos beneath it are load-bearing rather than tidy: the ledger's
    // keeps the projection off this seam, and the view's keeps the O(acts x blocks) lit walk off
    // it. See `createChangesLedger` and `createChangesView` for what each is keyed on.
    lit: () => changesViewNow().lit,
  });
  paintAttribution();
  paintPaneButtons();

  // The document surface joins the registry. `editor: () => editor` is a GETTER over this
  // module's own `editor` variable, not the value it holds right now -- the same discipline
  // the composer's registration needs for a harder reason (it rebuilds its editor per thread).
  documentSurface = registerSurface({
    host: $("editor"),
    editor: () => editor,
    features: DOCUMENT_FEATURES,
  });
  $("editor").setAttribute(
    "aria-keyshortcuts",
    "F6 Shift+F6 Alt+F10 Meta+Shift+M Control+Shift+M",
  );

  const imageUploads = createImageUploadPresenter($("image-uploads"));
  installImageIngest({
    host: $("editor"),
    butler: () => recordBase,
    getInsertionAnchor: (event) => {
      const target = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-z]") : null;
      const targetKey = target?.dataset["z"];
      if (targetKey !== undefined && editor !== null && boundaryAfterBlock(editor.doc, targetKey) !== null) return targetKey;
      const range = editor?.selectionOffsets() ?? null;
      return range === null || editor === null ? undefined : blockKeyAt(editor.doc, Math.max(range.from, range.to)) ?? undefined;
    },
    // THE GESTURE BELONGS TO THE RECORD IT WAS MADE IN. Stamped when the paste or drop is
    // accepted, checked below when the upload finally resolves.
    gesture: () => recordGeneration,
    onPending: imageUploads.pending,
    onSettled: imageUploads.settled,
    onInsert: (image, alt, afterBlock, gesture) => {
      // A LATE UPLOAD KNOWS. `writer` is deliberately not nulled by `closeRecord` and its own
      // `editorReady: () => editor !== null` is NOT the guard for this: after a navigation has
      // COMPLETED that predicate is true again -- for B's editor -- so there is no refusal to
      // fall back on, and this line would mint a transaction in record B carrying an asset
      // uploaded into record A, `![](assets/<sha>...)` pointing at bytes B does not hold. Paste a
      // large image and click a shelf row while it uploads. Throwing rather than returning: the
      // ingest queue collects it and reports it through `onError` below, so a paste that did not
      // land says so instead of vanishing.
      if (gesture !== recordGeneration) {
        throw new Error("the record changed while this image was uploading, so it was not added");
      }
      const insertedBlock = writer!.image(image.path, alt, afterBlock);
      requestAnimationFrame(() => {
        $("editor").querySelector<HTMLElement>(`[data-z="${CSS.escape(insertedBlock)}"]`)
          ?.scrollIntoView({ block: "nearest", behavior: "smooth" });
      });
      return insertedBlock;
    },
    onError: (error) => error instanceof MintRefusedError ? reportRefusal() : reportImageFailure(error),
  });
  installImageZoom($("editor"));

  // Selection tools: one floating toolbar outside the editor's owned DOM. Formatting actions
  // call the editor API directly; comments still enter through Task 8's one write door and open
  // the Study pane on the newly minted thread.
  const commentOnSelection = (from: number, to: number): void => {
    try {
      const handle = writer?.comment(from, to);
      if (handle) {
        // A fresh thread, filed a moment ago: the same door, without the scroll -- the reader is
        // already looking at the prose they just commented on.
        goToThread(handle, false);
        // Both toolbar and keyboard comment paths consume the document selection immediately
        // after this callback returns. Focus on the next frame so the fresh reply editor receives
        // the real caret after that cleanup, not a focus ring with its selection removed.
        requestAnimationFrame(() => {
          if (activeHandle === handle) composer.focus();
        });
      }
    } catch (err) {
      if (!(err instanceof MintRefusedError)) throw err;
      reportRefusal();
    }
  };

  attachFloatingToolbar({
    host: $("editor"),
    features: DOCUMENT_FEATURES,
    // The document surface's id, so a chord issued while the link form holds focus still
    // resolves here rather than to nothing (surfaces.ts's SURFACE_ATTR).
    ...(documentSurface !== null ? { surfaceId: documentSurface.id } : {}),
    editor: () => editor,
    getSelection: () => {
      const selection = editor?.activeSelection() ?? null;
      return selection === null
        ? null
        : { from: selection.from, to: selection.to, commentable: selection.path.length === 0 };
    },
    onComment: commentOnSelection,
  });

  // One contextual vocabulary powers both entry points: a collapsed typing caret reveals a
  // small + beside its line, while `/` at a block start opens the same searchable menu there.
  // Tables are omitted automatically inside table cells; every other block command is cell-aware.
  attachBlockMenu({
    host: $("editor"),
    editor: () => editor,
    alloc,
    commands: {
      insertTable: (...args) => writer!.insertTable(...args),
      ...createQuestionStructureCommands({ editor: () => editor, alloc }),
    },
    onError: (error) => {
      if (error instanceof MintRefusedError) { reportRefusal(); return; }
      reportTableFailure(error);
    },
  });

  attachQuestionTools({
    host: $("editor"),
    editor: () => editor,
    alloc,
    onError: (error) => {
      if (error instanceof MintRefusedError) { reportRefusal(); return; }
      throw error;
    },
  });

  // Tables are already real editable islands in @zettel/editor; this is their contextual editing
  // surface. A caret in a cell gets row/column, merge/split, and delete controls near that cell;
  // insertion belongs to the shared block menu above. The callbacks deliberately
  // dereference the module-level `writer` on every gesture rather than capturing the first
  // mount's Writer: `mountEditor` rebuilds that object whenever it rebuilds the Editor.
  attachTableTools({
    host: $("editor"),
    editor: () => editor,
    commands: {
      ...createTableStructureCommands({ editor: () => editor, alloc }),
    },
    onError: (error) => {
      if (error instanceof MintRefusedError) { reportRefusal(); return; }
      reportTableFailure(error);
    },
  });

  // Composition safety (gate 4): compositionstart/compositionend BUBBLE (unlike blur), so
  // listening on the same host element mount() just wired its own (private) composition gate
  // to is enough to notify the scheduler and drain the boundary. Registered AFTER `.mount()`
  // above, so for the SAME element + SAME event, the DOM fires same-element listeners in
  // registration order: mount's own compositionend handler (which commits the composed run,
  // landing it in the scheduler's pending queue via onCommit) always runs before this one.
  //
  // ADR 023 amendment (clarified 2026-08-03): composition state is readable in many places and
  // writable in exactly one -- mount's own private compositionstart/compositionend listeners,
  // reached from here (and from `boundary-render.ts`, and from the input-rules wiring below)
  // ONLY through `editor.isComposing()`. This file used to keep its own local boolean flag
  // duplicating mount's tracking; that flag is deleted, not bridged (see
  // composing-authority.test.ts, the grep-gate that pins this).
  $("editor").addEventListener("compositionstart", () => { scheduler.setComposing(true); });
  $("editor").addEventListener("compositionend", () => {
    scheduler.setComposing(false); // flushes the composed run
    // Reached through the module-level `peerBoundary` (reassigned fresh on every `mountEditor`
    // call), not a `const liveSync` captured at `load()` time -- `liveSync` is now LOCAL to
    // `mountEditor` (fix round 1, Critical/Minor-5: rebuilt per mount rather than proxied), so
    // this listener -- registered ONCE, here, and never re-registered -- must reach whichever
    // boundary is current through the same module variable `refresh()` and `writer` already do.
    peerBoundary?.compositionEnded(); // then any peer/write render owed while composing
  });

  // blur does not bubble -- capture on `document` catches it on its way down to whatever
  // element actually lost focus, same pattern the amendment calls for.
  document.addEventListener("blur", () => scheduler.flush(), { capture: true });
  document.addEventListener("selectionchange", () => {
    attributionPainter?.selectionChanged();
    // Live co-typing: the same gesture that repaints attribution also publishes this seat's
    // caret to peers (debounced). Deliberately NOT folded into the painter -- attribution is
    // reader-local paint, this is an outbound presence POST; they should stay independently
    // disableable, and only one of them costs the network.
    scheduleSelectionPublish();
  });

  // THE SURFACE IS NOW LIVE, and only now does the page stop saying it is loading.
  //
  // index.html ships NO `contenteditable` (see the comment there): the attribute is set by
  // `mount()`, inside `openRecord`'s `mountEditor`, which is the instant this element becomes
  // the model's. Everything between that call and this line -- `onCommit`, the composition and
  // blur listeners -- still runs in ONE event-loop turn, so the browser cannot deliver a
  // keystroke into the gap. "Editable" and "wired to the record" are therefore one turn, not
  // two, which is the property that makes the attribute an honest promise.
  //
  // It is one turn across the `await openRecord(...)` above, not despite it. `openRecord` settles
  // in the same synchronous run as the mount -- its last `await` is the ledger open, well before
  // it mounts -- so resuming here is queued as a MICROTASK, and the microtask queue drains before
  // the browser runs the next task. Input events are tasks. Nothing the reader does can land
  // between the mount and these listeners. (This used to be the stronger and simpler "no await
  // and no yield" -- one synchronous block -- which the page/record split ended.)
  // NOT OVER A FAILED BOOT: the line is saying "the editor did not start", which is true and is
  // the only thing on screen that says so. It comes down when a record actually opens, which is
  // `goToRecord`'s job.
  if (recordOpened) $("booting").hidden = true;
  settled();

  // Heading keybindings (Task 20's matchHeadingBinding): Cmd/Ctrl+Alt+0/1/2, and the
  // M2.5 vocabulary gestures: "- "/"* "/"+ ", "1. ", "> ", a ``` fence on Enter, and
  // Cmd/Ctrl+E for inline code. Headings are matched FIRST because they are an explicit
  // chord and cannot collide with a text trigger; the vocabulary handler then gets its
  // turn and declines anything it does not recognise, so ordinary typing is untouched.
  //
  // Tab/Shift+Tab are absent on purpose: mount()'s own onKeyDown handles indent/outdent,
  // so this surface has had them since M1 and a second handler would double-fire.
  // ONE listener, ROUTED BY FOCUS. Which surface owns this keystroke is decided by
  // `surfaceAt` (surfaces.ts), never by a closure over `editor`.
  //
  // That distinction is a bug fix, not a refactor. This handler used to capture the document
  // editor, and the composer has been a real mounted editor since c39c931 -- so Cmd/Ctrl+Alt+1
  // pressed with the caret in the composer called setBlockType on the DOCUMENT, and Cmd/Ctrl+E
  // applied the inline code mark there too (that arm ran before any selection check). The
  // blast radius was small only because the composer offered no competing gestures; Task 4
  // gives it the full reply vocabulary, at which point capture would be untenable.
  //
  // A keystroke belonging to NEITHER surface reaches neither editor -- the `!surface` early
  // return, which is also what keeps these chords out of the record-tools inputs and the
  // mention menu.
  document.addEventListener("keydown", (e) => {
    const surface = surfaceAt(document.activeElement);
    if (!surface) return;
    const current = surface.editor();
    if (!current) return;
    if (isCommentSelectionShortcut(e) && surface.features.comment) {
      const range = current.selectionOffsets();
      if (range !== null && range.from !== range.to) {
        e.preventDefault();
        commentOnSelection(range.from, range.to);
        // The range is now a durable anchor. Consume the native selection just as the toolbar's
        // comment button does, so its floating controls do not immediately reopen over prose
        // whose next action has moved to the thread pane.
        window.getSelection()?.removeAllRanges();
      }
      return;
    }
    const b = matchHeadingBinding(e, surface.features.blocks);
    if (b) {
      e.preventDefault();
      current.setBlockType(b.type);
      return;
    }
    handleVocabularyKeydown(e, {
      editor: () => current,
      alloc,
      // The one authority (mount's composition gate), reached through Editor.isComposing --
      // see the composition-safety comment above `liveSync`'s compositionstart/compositionend
      // listeners for why this file keeps no `composing` boolean of its own.
      composing: () => current.isComposing(),
      features: surface.features,
    });
  });

  requestPassageArrival = (handle, source) => { passageArrival?.arrive(handle, source); };
  requestPassageRestore = (handle) => { passageArrival?.restore(handle); };
  passageHash = createPassageHashCoordinator({
    browser: window,
    arrive: requestPassageArrival,
    restore: requestPassageRestore,
  });
  passageHash.start();

  // The front door's redirect reads this on the NEXT visit to `/`. Last, because every OTHER
  // refusal above throws before reaching here -- and conditional on `recordOpened`, because the
  // one refusal that no longer throws is the one this must not remember: a record that would not
  // load is the worst possible answer to "which record should the front door reopen?".
  if (recordOpened) rememberLastRecord(localStorage, attentionRecord);
};

// A bootstrap failure gets the SAME visible surface rather than a blank page and a console
// line: if the record cannot be loaded there is no editor to type into, and the one thing the
// human must not conclude is that the page is merely slow.
void load().catch((err: unknown) => {
  reportRecordLoadFailure(recordBase, err);
  // `mount()` was never reached, so the editor is still not editable -- which is now the whole
  // point rather than an accident. The boot notice stays on screen, correcting itself, because
  // "loading the editor…" forever is its own quiet lie.
  renderStatusText($("booting"), "the editor did not start.");
  // A FAILED BOOT STILL SETTLES. Left set, `data-booting` would suppress every transition on the
  // page for as long as it stayed open -- turning one failure into a second, quieter one.
  settled();
});

/**
 * The surface is up: restored state has painted, and transitions may begin.
 *
 * TWO FRAMES, NOT ONE. `data-booting` is what stops a restored fold from ANIMATING into place,
 * and clearing it in the same frame that painted that state is the same bug with an extra step --
 * the browser would see the suppressed value and the live value in one style resolution and
 * transition between them. The first frame commits the restored geometry with transitions still
 * off; the second turns them back on.
 *
 * AND A TIMER BESIDE THEM, because the frames are not guaranteed. A hidden tab does not run
 * `requestAnimationFrame` at all -- measured on this page: `visibilityState: "hidden"`,
 * `rafFired: false` after 1.5s -- so a record opened in a background tab would keep
 * `data-booting` forever and have every transition on the page dead for the life of that page.
 * Which is exactly the failure this whole change exists to fix: a thing that waits for a frame
 * that never comes. A fix for that must not itself wait for a frame.
 *
 * Whichever arrives first wins; `delete` on an absent key is a no-op, so both running is fine.
 * The timer is deliberately not 0 -- it must lose to the frames when frames exist, so the
 * visible case still gets the precise two-frame handoff rather than a race.
 */
const settled = (): void => {
  const clear = (): void => { delete document.documentElement.dataset["booting"]; };
  requestAnimationFrame(() => requestAnimationFrame(clear));
  setTimeout(clear, 250);
};

const flushForPageExit = (): void => {
  passageMarker?.clear();
  removedPassage?.clear();
  flushLocalEdits?.();
  poster?.flushForUnload();
};
addEventListener("pagehide", flushForPageExit);
addEventListener("beforeunload", flushForPageExit);
