import {
  runLength,
  serializePositionId,
  type Allocator,
  type Doc,
  type Transaction,
} from "@zettel/model";
import { blockKeyAt, boundaryAfterBlock, type Editor } from "@zettel/editor";
import {
  mentionedSeats,
  seatsFromEnvelopes,
  footprintOf,
  ticksFrom,
  stepPosition,
} from "@zettel/marginalia";
import { createScrubMode } from "./scrub-mode.ts";
import { renderScrub } from "./scrub-render.ts";
import { clearStrip, renderStrip, scrubKeyIntent, type SlipDetail } from "./scrub-strip.ts";
import { applyFootprintFade } from "./scrub-fade.ts";
import { matchHeadingBinding } from "../../../packages/editor/src/keybindings.ts";
import { handleVocabularyKeydown } from "./input-rules-wiring.ts";
import { Client } from "../../collab-proto/src/client-core.ts";
import { nextCounterFor } from "../../collab-proto/src/doc-dir.ts";
import { txnFromJson, txnOf, rangeStart } from "../../collab-proto/src/txn-io.ts";
import { createCommitScheduler } from "./commit-scheduler.ts";
import { type PeerRenderBoundary } from "./boundary-render.ts";
import { createLiveSync } from "./live-sync.ts";
import { mountConversation, skipCollector } from "./boot.ts";
import { classify, type ThreadView } from "./threads.ts";
import { renderPane } from "./pane.ts";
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
import { groupWorkingClaims, renderAttentionPanel } from "./attention-panel.tsx";
import { createVisibleReadTracker, markOwnArrivalRead, observeReadableVisibility } from "./attention-read.ts";
import { openAttentionReadLedger, type AttentionReadLedger } from "./attention-persistence.ts";
import { classifyTxnActivity } from "./activity.ts";
import { selectorFor } from "./thread-class.ts";
import { renderThreadUnread } from "./marginalia.ts";
import { renderCommentControls } from "./comment-controls.tsx";
import { attachFloatingToolbar } from "./floating-toolbar.tsx";
import { installKeyboardNavigation, isCommentSelectionShortcut } from "./keyboard-navigation.ts";
import { installImageIngest } from "./image-ingest.ts";
import { createImageUploadPresenter } from "./image-upload-ui.ts";
import { installImageZoom } from "./image-zoom.ts";
import { parseRemoteSelections, remoteSelectionDecorations, sameSelectionFrames, selectionFrame, type RemoteSelection } from "./selection-presence.ts";
import { createEphemeralPost } from "./ephemeral-post.ts";
import { createReliablePoster, type ReliablePoster, type WireFile } from "../../collab-proto/web/reliable-post.ts";
import {
  createAttributionPainter,
  createAttributionIndexCache,
  idKey,
  type AttributionPainter,
  timestampedCommitLocal,
} from "./attribution.ts";
import { createTableOfContents, type TableOfContents } from "./table-of-contents.ts";
import { createPassageMarker, type PassageMarker } from "./passage-marker.ts";
import {
  createPassageArrivalController,
  runAfterScrubAtHead,
  type PassageArrivalController,
  type PassageArrivalSource,
  type PassageResolution,
} from "./passage-arrival.ts";
import {
  createPassageHashCoordinator,
  type PassageHashCoordinator,
} from "./passage-hash.ts";
import { scrollPassageIntoView } from "./passage-scroll.ts";
import { createRemovedPassagePresenter } from "./removed-passage.ts";
import { createFigureCaptionDoors, type FigureCaptionDoors } from "./figure-caption.ts";
import { installThemeControl } from "./theme.ts";
import { renderStatusNotice, renderStatusText } from "./status-notice.tsx";
import { createScrubControl } from "./scrub-control.tsx";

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
const BUTLER = params.get("butler") ?? "http://127.0.0.1:4321";
const DOC_DIR = nonBlank(params.get("doc"));
const AGENT = nonBlank(params.get("agent"));
if (AGENT === null) {
  renderStatusText(document.body, "newsprint: missing ?agent= parameter");
  throw new Error("newsprint: missing ?agent= parameter");
}
// The absolute record directory is stable across ordinary `zettel edit` sessions. A surface
// without `?doc=` is scoped to the butler's /doc endpoint instead; either way the reader-local
// ledger cannot leak acknowledgements between two records served from the same browser origin.
// `${BUTLER}/doc`, NOT `new URL("/doc", BUTLER)`. A leading slash makes the second form an
// ABSOLUTE path, which discards everything after the origin: with BUTLER = ".../4321/margin" it
// resolves to ".../4321/doc" and every document on one server collapses onto one ledger key --
// precisely the leak the comment above says this key exists to prevent, arriving through the
// helper that looks like the careful choice. Verified: new URL("/doc", "http://h/margin") is
// "http://h/doc".
const ATTENTION_RECORD = DOC_DIR ?? `${BUTLER}/doc`;

const $ = (id: string) => document.getElementById(id)!;

// Reader-local presentation only. The head preflight has already applied the saved preference
// before CSS paint; this takes over for the control and live operating-system changes.
installThemeControl($("theme-control-host"));
const scrubControl = createScrubControl($("scrub-control-host"));

const asFiles = (txns: readonly { name: string; content: unknown }[]) =>
  txns.map((t) => ({ name: t.name, json: JSON.stringify(t.content) }));

// The SAME causal order the Store/doc-dir.ts replay by (seq, then agent, then the batch's
// first counter) -- a batch of remote files must be applied to the live editor IN THIS ORDER,
// or its doc could diverge from a re-derivation of the full doc. Mirrors tools/homepage/web/
// main.ts's own compareOrder.
const compareOrder = (a: { json: string }, b: { json: string }): number => {
  const ea = txnFromJson(a.json), eb = txnFromJson(b.json);
  return ea.seq !== eb.seq ? ea.seq - eb.seq
    : ea.agent < eb.agent ? -1 : ea.agent > eb.agent ? 1
      : rangeStart(ea.range) - rangeStart(eb.range);
};

let client: Client | null = null;
let editor: Editor | null = null;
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
installKeyboardNavigation();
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
let attentionOpen = false;
// Before `load()` hydrates IndexedDB the empty set only paints the empty arrival log. Afterwards
// every acknowledgement goes through `markAttentionRead`, which updates this set synchronously
// and queues the durable write without putting storage latency on a repaint.
let attentionReadFiles = new Set<string>();
let attentionReadLedger: AttentionReadLedger | null = null;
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
      const txn = txnOf(txnFromJson(file.json));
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
  for (const f of [...files].sort(compareOrder)) {
    const env = txnFromJson(f.json);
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
  else { activeHandle = handle; paintPane(); } // pre-mount safety; nothing to decorate yet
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
    history.pushState(null, "", url);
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

const markAttentionRead = (files: readonly string[]): boolean => {
  if (attentionReadLedger !== null) return attentionReadLedger.markRead(files);
  let changed = false;
  for (const file of files) {
    if (attentionReadFiles.has(file)) continue;
    attentionReadFiles.add(file);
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
    requestPassageArrival(block.id, source);
    return;
  }
  anchors[0]!.scrollIntoView({ block: "center", behavior: "smooth" });
};

const visibleReadTracker = createVisibleReadTracker({
  observe: observeReadableVisibility,
  onRead: (files) => {
    if (markAttentionRead(files)) paintAttention();
  },
});

/** Resolve one arrival's durable address to the precise thing a reader can inspect. */
const attentionTargetElement = (entry: FeedEntry): HTMLElement | null => {
  if (entry.thread !== undefined) {
    const pane = $("pane");
    if (entry.reply !== undefined) {
      return pane.querySelector<HTMLElement>(`.turn[data-reply="${CSS.escape(entry.reply)}"]`);
    }
    if (entry.activity === "comment") return pane.querySelector<HTMLElement>(".pane-excerpt");
    if (entry.activity === "resolve") return pane.querySelector<HTMLElement>(".pane-header");
    // Legacy reply transactions may predate exact reply handles. The reply list is the narrowest
    // honest fallback; new transactions always carry the concrete `.turn[data-reply]` address.
    if (entry.activity === "reply") return pane.querySelector<HTMLElement>(".pane-replies");
    return pane.querySelector<HTMLElement>(".pane-header");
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

  for (const [element, files] of filesByElement) visibleReadTracker.watch(element, files);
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

const paintThreadUnread = (): void => {
  const rail = document.getElementById("rail");
  if (rail !== null) renderThreadUnread(rail, cachedUnreadThreadMessages);
};

const paintAttention = (): void => {
  const host = document.getElementById("attention");
  if (host === null) return;
  const model = attentionModel();
  // Pending means "the target has not rendered yet", not "this thread was once unread".
  // Prune at the cold attention-model seam so a completed dwell can never leave a history
  // rebuild attached to every later editor paint.
  const unreadThreads = new Set(model.unreadItems.flatMap((item) =>
    item.thread === undefined ? [] : [item.thread]));
  for (const thread of pendingAttentionThreads) {
    if (!unreadThreads.has(thread)) pendingAttentionThreads.delete(thread);
  }
  cachedUnreadThreadMessages = unreadThreadMessageCounts(model);
  renderAttentionPanel(
    host,
    {
      model,
      present: rosterSeats,
      known: [...seatsFromEnvelopes(seatsInRecord)].sort(),
      open: attentionOpen,
      reader: AGENT,
      // The anchor text a working row needs to say WHICH thread it is. `classify` is
      // lineage-cached, so this costs nothing on a re-render that did not change the doc.
      working: groupWorkingClaims(enrichedWorkingClaims(), workingThreadSummary),
    },
    {
      onToggle: () => {
        attentionOpen = !attentionOpen;
        // Opening is triage, not evidence of reading. Concrete targets acknowledge themselves
        // only through `visibleReadTracker` after they have stayed readable in the viewport.
        paintAttention();
      },
      onDismiss: () => {
        if (!attentionOpen) return;
        attentionOpen = false;
        paintAttention();
      },
      onMarkAllRead: () => {
        markAttentionRead(arrivals.events().map((event) => event.file));
        pendingAttentionThreads.clear();
        paintAttention();
      },
      onSelect: (item) => {
        // Going somewhere closes the panel: it is a popover covering the text the reader just
        // asked to be taken to, so leaving it open would hide the destination.
        attentionOpen = false;
        paintAttention();
        goToAttentionItem(item);
      },
      onSelectThread: (thread) => {
        attentionOpen = false;
        paintAttention();
        goToThread(thread);
      },
    },
  );
  paintThreadUnread();
};

const agentsFromFiles = (files: readonly { json: string }[]): Iterable<string> =>
  files.map((f) => txnFromJson(f.json).agent);

const recomputeMentionSeats = (): void => {
  const inDoc = seatsFromEnvelopes(seatsInRecord);
  const workingSeats = workingClaims.map((claim) => claim.seat);
  cachedMentionable = [...new Set([...rosterSeats, ...workingSeats, ...inDoc])].sort();
  cachedMenuSeats = mentionableFrom(rosterSeats, workingSeats, AGENT);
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
let conversationLayoutRefresh: (() => void) | null = null;
const scheduleConversationLayoutRefresh = createLayoutRefreshScheduler(() => {
  // Rail geometry and body-mounted floating tools share one frame-coalesced, presentation-only
  // seam. The toolbar remeasures its live DOM range; neither path touches Store or editor state.
  conversationLayoutRefresh?.();
  window.dispatchEvent(new Event(LAYOUT_CHANGE_EVENT));
});
let commentsSidebarVisible = true;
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
const postEphemeral = createEphemeralPost({ butler: BUTLER });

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

const syncCommentsSidebarVisibility = (): void => {
  document.body.dataset["commentsSidebar"] = commentsSidebarVisible ? "visible" : "hidden";
  $("rail").setAttribute("aria-hidden", commentsSidebarVisible ? "false" : "true");
};

const resolvedGroup = (): HTMLDetailsElement | null =>
  $("rail").querySelector<HTMLDetailsElement>("details.rail-group");

const paintCommentControls = (): void => {
  if (!editor) return;
  const { group, counts } = classify(editor.doc);
  const details = resolvedGroup();
  renderCommentControls($("comment-controls"), {
    sidebarVisible: commentsSidebarVisible,
    resolvedOpen: details?.open ?? false,
    resolvedCount: counts.resolved,
    orphanedCount: counts.orphaned,
    hasResolvedGroup: group.length > 0,
    onToggleSidebar: () => {
      commentsSidebarVisible = !commentsSidebarVisible;
      syncCommentsSidebarVisibility();
      paintCommentControls();
    },
    onToggleResolved: () => {
      const groupEl = resolvedGroup();
      if (!groupEl) return;
      groupEl.open = !groupEl.open;
      if (groupEl.open && !commentsSidebarVisible) {
        commentsSidebarVisible = true;
        syncCommentsSidebarVisibility();
      }
      paintCommentControls();
    },
  });
};

// Task 7: the composer -- created EXACTLY ONCE, here, at module scope, and never again. Its own
// doc comment (composer.ts) carries the full "why": the subtree it owns must never be rebuilt,
// or a repaint landing mid-compose (a peer's reply arriving through `applyExternal`, exactly
// like any other doc change this surface repaints for) would replace the node holding a
// half-typed draft -- the defect this task exists to prevent, observed for real on this
// project's other surface on 2026-07-26. `onSend` reaches the record through Task 8's one write
// door (`writer.replyBlocks`) -- `writer` is null until `load()` finishes booting, which is the same
// window every other write callback below guards for; a Send clicked before that has nothing to
// send through yet.
const composer = createComposer({
  seats: menuSeats,
  mentionableSeats: () => cachedMentionable,
  // The write door is not open until `load()` finishes. Before this, `onSend` returned false
  // and the composer returned from `doSend` having told nobody -- a dead button. NOT a fix for
  // any reported bug; a silent path that was wrong either way.
  onUnavailable: (why) => reportRefusal(why),
  onSend: (handle, blocks) => {
    try {
      // Optional chaining here used to turn a pre-ready writer into a silent successful send:
      // the composer cleared its local draft even though no transaction was minted.
      if (writer === null) return false;
      writer.replyBlocks(handle, blocks);
    } catch (err) {
      if (!(err instanceof MintRefusedError)) throw err;
      reportRefusal();
      // RE-THROW: `composer.ts`'s `doSend` clears the textarea and refocuses ONLY after this
      // callback returns normally -- letting the refusal escape here (as it always did, silently,
      // before this fix) is what keeps a refused reply's draft on screen instead of clearing a
      // send that never reached the record.
      throw err;
    }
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

const closeTurnEditor = (): void => {
  turnEditor?.destroy();
  turnEditor = null;
};

const closeActiveThread = (): void => {
  closeTurnEditor();
  editingHandle = null;
  activeHandle = null;
  if (closeThreadInMount !== null) closeThreadInMount();
  else paintPane();
};

const paintPane = (): void => {
  if (!editor) return;
  composer.setThread(activeHandle);
  const view = activeHandle === null ? null : viewFor(editor.doc, activeHandle);
  renderPane({
    view,
    paneEl: $("pane"),
    agentWork: view === null ? null : deriveAgentWork(
      view.thread,
      enrichedWorkingClaims(view.thread.handle),
      AGENT,
    ),
    agent: AGENT,
    editingHandle,
    onGoToAnchor: revealThreadAnchor,
    onReact: (target, emoji, value) => {
      if (activeHandle === null) return;
      try { writer?.react(activeHandle, target, emoji, value); }
      catch (err) { if (!(err instanceof MintRefusedError)) throw err; reportRefusal(); }
    },
    onEdit: (handle) => { closeTurnEditor(); editingHandle = handle; paintPane(); },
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
    onResolve: (handle) => {
      try {
        if (writer === null) return;
        writer.resolve(handle);
        closeActiveThread();
      } catch (err) { if (!(err instanceof MintRefusedError)) throw err; reportRefusal(); }
    },
    onReopen: (handle) => {
      try { writer?.reopen(handle); } catch (err) { if (!(err instanceof MintRefusedError)) throw err; reportRefusal(); }
    },
    onAgentWorkAction: (seat) => {
      if (activeHandle === null) return;
      // Never overwrite or splice an existing thought. An empty reply gets the durable mention
      // that makes this a real steer/follow-up; an existing draft is merely focused.
      if (replyBlocksAreEmpty(composer.blocksOf(activeHandle)) && seat !== "") composer.insertText(`@${seat} `);
      composer.focus();
      requestAnimationFrame(() => composer.el.scrollIntoView({ block: "nearest", behavior: "smooth" }));
    },
    onClose: closeActiveThread,
  });
  // Focus can only enter the pane after renderPane has created its controls. Keeping the shell
  // transition after the render also lets it restore the opener on close without a timer.
  paneShell?.setOpen(view !== null);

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
        if (!(err instanceof MintRefusedError)) throw err;
        reportRefusal();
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

// INVARIANT: nothing in this repaint seam may be O(history). The editor's live doc
// (`editor.doc`, txn-loop's in-place mutation) is the only doc a keypress reads; `client.doc`
// is a Store replay (base + every txn, memo invalidated on every edit) and belongs on cold
// paths only — send-time mention minting uses the envelope index above, not a replay. Full
// attribution repaint is also off this synchronous input seam: it walks the live record, so it
// is scheduled and coalesced after reconciliation rather than charged to the keypress task.
const paintSurface = (): void => {
  paintPane();
  scheduleAttribution();
  paintCommentControls();
  paintThreadUnread();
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

const setFailing = (reason: string, pendingCount: number): void => {
  const el = $("alarm");
  renderStatusNotice(el, {
    label: "not saving",
    detail: `${reason}. ${pendingCount} edit${pendingCount === 1 ? "" : "s"} ${pendingCount === 1 ? "is" : "are"} not in the record. ` +
    "Keep this tab open: delivery is retried every few seconds, and everything you typed is " +
    "still here.",
  });
  document.body.dataset["writes"] = "failing";
};

const setHealthy = (): void => {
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
// through `post` -> `drain` -> `setHealthy()` below, which unconditionally hides `#alarm` --
// exactly the retry a reader takes once their composition ends.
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

const post = (file: WireFile): void => {
  if (!poster) throw new Error("newsprint: writer is not ready");
  poster.post(file);
};

const refresh = async (): Promise<void> => {
  if (!client || !editor || !peerBoundary) return;
  // A read failure is NOT an alarm on its own -- the writer's own words are safe, and the
  // banner must mean exactly one thing ("the record does not have what you typed") or it will
  // be learned as background noise. It must still not become an unhandled rejection, so the
  // fetch is guarded here; if the butler really is down, the next commit raises the banner.
  let body: { txns: { name: string; content: unknown }[] };
  try {
    body = (await (await fetch(`${BUTLER}/txns`)).json()) as { txns: { name: string; content: unknown }[] };
  } catch {
    return;
  }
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
  const arriving = fresh.map((f) => txnOf(txnFromJson(f.json)));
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
  const params = new URLSearchParams({ as: AGENT });
  // `doc=` is not sent: the butler base already carries `/<name>`, so the record is chosen by the
  // path before the seat claim is read. DOC_DIR survives only as the attention-ledger key.
  const es = new EventSource(`${BUTLER}/events?${params}`);

  // The claimed time and the activity kind are read back off the integrated file rather than
  // taken from the frame: the butler's txn frame carries only `file` and `mintingSeat`, while
  // `meta.time` and the ops both live inside the envelope. This is a linear scan of the ledger,
  // which is fine HERE and would not be inside a keypress — it runs once per arriving
  // transaction, never per keystroke, and the keypress ADR's O(record) bar is about typing.
  const tryEnvelope = (json: string) => {
    try {
      return txnFromJson(json);
    } catch {
      return null; // an undecodable envelope costs a label, never the feed
    }
  };

  const noteArrival = (raw: string, kind: "txn" | "mention"): void => {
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
      }[];
      workingClaims = claims.filter((c): c is WorkingClaim =>
        typeof c.seat === "string" &&
        typeof c.thread === "string" &&
        typeof c.file === "string" &&
        typeof c.since === "number");
      recomputeMentionSeats();
      paintMastheadPresence();
      paintPane();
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

const load = async (): Promise<void> => {
  renderRecordTools($("record-tools"), { docDir: DOC_DIR, butler: BUTLER });
  paintAttention();
  installMastheadMeasure();
  syncCommentsSidebarVisibility();
  const body = (await (await fetch(`${BUTLER}/doc`)).json()) as { base: unknown; txns: { name: string; content: unknown }[] };
  const files = asFiles(body.txns);
  attentionReadLedger = await openAttentionReadLedger({
    record: ATTENTION_RECORD,
    reader: AGENT,
    initialFiles: files.map((file) => file.name),
    onError: (error) => console.warn("newsprint: attention read state is tab-local", error),
  });
  attentionReadFiles = attentionReadLedger.readFiles;
  client = new Client(AGENT, JSON.stringify(body.base), files, skips.sink);
  rememberWorkMandates(files);
  for (const agent of agentsFromFiles(files)) seatsInRecord.add(agent);
  seedAttentionFromRecord(files);
  recomputeMentionSeats();
  paintAttention();

  // The composer's `el` (id `pane-composer`) is appended INSIDE `#pane` as a static sibling
  // BEFORE `mountConversation` below ever runs its first `paint()` -- that first `paint()` is
  // synchronous, inside the `mountConversation` call itself, and reaches `paintPane` (via
  // `onRepaint`), which calls `renderPane`. `renderPane` (pane.ts) creates its own `#pane-body`
  // child with `prepend`, precisely so that a composer already mounted here lands AFTER the
  // body rather than being fought over by two callers appending to the same parent -- see
  // pane.ts's own `bodyHost` doc comment. Appended once, here, for the whole life of the page;
  // nothing after this line ever re-appends or replaces it.
  paneShell = createPaneShell({
    paneEl: $("pane"),
    onClose: closeActiveThread,
    onLayoutChange: scheduleConversationLayoutRefresh,
    restoreFocus: () => {
      if (lastPaneHandle !== null && commentsSidebarVisible) {
        const card = [...$("rail").querySelectorAll<HTMLElement>(".rail-card")]
          .find((candidate) => candidate.dataset["thread"] === lastPaneHandle && !candidate.hidden);
        if (card) return card;
      }
      return $("editor");
    },
  });
  $("pane").append(composer.el);

  const alloc = seatAllocator(AGENT, client.files().map((f) => f.name));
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
  // Local commits -> fold into the client's own doc/wire ledger, then POST -- coalesced by
  // the commit-scheduler (M1 acceptance amendment; see commit-scheduler.ts's own doc
  // comment for the full rationale/verification). `client` is captured non-null here (this
  // closure only runs after `client = new Client(...)` above). Hoisted ABOVE the first editor
  // mount (Task 9): `mountEditor` below needs `scheduler` to already exist so it can wire
  // `onCommit` on EVERY mount, not only the first.
  const scheduler = createCommitScheduler({
    commitLocal: timestampedCommitLocal((txn, time) => {
      const file = client!.commitLocal(txn, time);
      scheduleAttribution();
      return file;
    }),
    post,
  });
  poster = createReliablePoster({ butler: BUTLER, onFailing: setFailing, onHealthy: setHealthy });
  flushLocalEdits = () => scheduler.flush();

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
  // Task 9: pulled out of the boot sequence into a NAMED function -- this is the boot-time
  // mount path the plan's scrub wiring calls `remountEditor`. `scrub-mode.ts`'s own header
  // ("teardown, not hiding") means entering scrub calls `editor.destroy()` for real, so
  // leaving scrub needs a real second mount, not a visibility toggle -- and it needs the
  // SAME assembly the boot path used, not a second, drifting copy. Re-registering
  // `editor.onCommit` on every call matters: `onCommit` is a listener on the ONE `Editor`
  // instance `mountConversation` just built, and a fresh instance starts with no listeners
  // of its own.
  const mountEditor = (): void => {
    editor = mountConversation({
      agent: AGENT, doc: client!.doc, alloc,
      editorHost: $("editor"), railEl: $("rail"),
      // The SAME collector `client` was constructed with, above -- one place, not two, per
      // the doc comment on `skips` (round-1 review: two collectors would just be two black
      // holes instead of one).
      onSkip: skips.sink,
      extraDecorations: (doc) => remoteSelectionDecorations(doc, remoteSelections, AGENT),
      // Task 6: a click on a rail card opens the Study pane. Setting `activeHandle` here is
      // enough -- `mountConversation`'s own `onOpen` wrapper (boot.ts) calls its `paint()` right
      // after this returns, and `paint()` calls `onRepaint` (below), which is `paintPane`. No
      // separate repaint call belongs here; see `onRepaint`'s own comment for why NOT wiring a
      // second `editor.subscribe` matters (round-1 review, Important).
      registerOpenThread: (open) => { openThreadInMount = open; },
      registerCloseThread: (close) => { closeThreadInMount = close; },
      registerLayoutRefresh: (refresh) => { conversationLayoutRefresh = refresh; },
      onOpen: (handle) => {
        activeHandle = handle;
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
    });
    editor.onCommit((txn, meta) => {
      passageArrival?.clearIfAffected(footprintOf(editor!.doc, [txn]));
      scheduler.onCommit(txn, meta);
    });
    // A scrub session may have left the fade's whole-surface marker on `#editor` itself
    // (scrub-fade.ts's own doc comment: `data-changed-all` sits on the surface, not a child,
    // so `renderScrub`'s per-position `replaceChildren` never clears it). Harmless on the very
    // first (boot-time) call -- there is nothing to clear yet -- and load-bearing on every
    // later one (scrub exit): a stale marker here would leave the live editor fading forever.
    $("editor").removeAttribute("data-changed-all");

    // Fix round 1 (Critical / Minor-5): `liveSync`/`writer`/`peerBoundary` are rebuilt HERE,
    // fresh, on EVERY mount (boot, and every scrub exit) -- not constructed once and handed a
    // `Proxy` that forwards to whatever `editor` currently is. The Proxy this replaced only had
    // a `get` trap: `in`, `set`, `Object.keys`, and `instanceof` all fell through to the empty
    // target object and LIED, and it re-bound a fresh function on every single property access
    // (`liveEditor.f !== liveEditor.f`). Worse, it did not remove the actual hazard by itself --
    // a captured value goes stale, and a forwarding proxy just relabels the crash it produces
    // once accessed. Rebuilding these three objects against THIS mount's real, freshly-live
    // `editor` closes the hazard structurally: nothing downstream ever holds a reference to an
    // editor this function did not just construct. The DURING-scrub window (no mount exists at
    // all) is closed separately, atomically, by `editorReady` below -- see `writes.ts`'s
    // `ensureFlushed` for why a live reference alone is not sufficient to close that half.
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
    // `editor === null` is a REAL state, not an impossible one: a scrub session tears the editor
    // down for its whole duration, and `paintAttribution`'s deferred sibling `schedule()` fires
    // after that teardown. This read used to be `editor!.doc` and threw an uncaught TypeError on
    // every scrub entry. The painter's own accessor type is `() => Doc | null` now and it skips
    // the paint on null -- see `createAttributionPainter`'s comment for why the type moved rather
    // than a cancel-on-teardown hook going in here.
    doc: () => (editor === null ? null : editor.doc),
    index: () => attributionIndexFor(client!.files()),
  });
  paintAttribution();
  paintCommentControls();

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
    butler: BUTLER,
    getInsertionAnchor: (event) => {
      const target = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-z]") : null;
      const targetKey = target?.dataset["z"];
      if (targetKey !== undefined && editor !== null && boundaryAfterBlock(editor.doc, targetKey) !== null) return targetKey;
      const range = editor?.selectionOffsets() ?? null;
      return range === null || editor === null ? undefined : blockKeyAt(editor.doc, Math.max(range.from, range.to)) ?? undefined;
    },
    onPending: imageUploads.pending,
    onSettled: imageUploads.settled,
    onInsert: (image, alt, afterBlock) => {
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
        activeHandle = handle;
        paintPane();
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
    getSelection: () => editor?.selectionOffsets() ?? null,
    onComment: commentOnSelection,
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
    // Fix round 1, Important-3: scrub-mode.ts's own contract -- "Refusal is the honest answer
    // -- the caller re-offers at compositionend" -- named a caller obligation this file was not
    // meeting. See the flag's own declaration (below, in the scrub wiring block) for the other
    // half.
    retryScrubEntryIfPending();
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
  // `mount()` above, which is the instant this element becomes the model's. Everything between
  // that call and this line -- the scheduler, `onCommit`, the composition and blur listeners --
  // runs in the SAME synchronous block, with no await and no yield, so the browser cannot
  // deliver a keystroke into the gap. "Editable" and "wired to the record" are therefore one
  // event-loop turn, not two, which is the property that makes the attribute an honest promise.
  $("booting").hidden = true;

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

  // ---- the time machine (Task 9) -------------------------------------------------------
  //
  // Scrub mode is a DIFFERENT rendering path, not the live editor with writes disabled (spec
  // §4): `renderScrub` never constructs an editable node, so entering scrub TEARS DOWN the
  // live mount (`destroyEditor`, below) rather than merely hiding it -- `scrub-mode.ts`'s own
  // header states why hiding is not enough (a hidden editable root is still an editable root
  // to everything but the eye).
  //
  // `#editor` is REUSED as the scrub render target, not a second `#scrub-surface` element as
  // the plan's illustrative snippet showed: dozens of `#editor …` typography rules in
  // newsprint.css key off that one id (headings, paragraphs, lists — `grep -c '#editor\b'`
  // finds 61 of them), and duplicating them onto a sibling element is exactly what would make
  // the past render untypeset relative to the present -- the opposite of what `renderScrub`'s
  // own doc comment says the shared block renderers are for. `index.html`'s `.scrub-surface`
  // class lives on `#editor` itself so the fade CSS hooks apply to whichever content -- live or
  // past -- is currently inside it.
  //
  // `renderScrub` (scrub-render.ts) strips a pre-existing `contenteditable` off its own render
  // target itself now (fix round 1, Important-1) -- `Editor.destroy()`
  // (packages/editor/src/editor.ts) only removes DOM event listeners, it does not clear the
  // attribute `mount()` set, so the property has to be restored by the function that OWNS the
  // "the past is unconstructible" doctrine, not remembered by a caller here.
  let scrubPrevPosition: number | null = null;
  // Fix round 1, Important-3: `scrub.enter()`'s boolean used to be discarded outright --
  // scrub-mode.ts's own contract ("Refusal is the honest answer -- the caller re-offers at
  // compositionend") named an obligation this file was not meeting, so a click on "Time
  // machine" with an IME composition open did nothing, silently. Set the moment entry is
  // refused; cleared either by a successful retry or by a later click succeeding on its own.
  let scrubEntryPending = false;

  const txnsBetween = (from: number, to: number): Transaction[] => {
    const lo = Math.min(from, to), hi = Math.max(from, to);
    const out: Transaction[] = [];
    for (let i = lo; i < hi; i++) {
      const t = client!.logTxnAt(i);
      if (t !== null) out.push(t);
    }
    return out;
  };

  // The hover/focus slip's detail for every tick, built ONCE per strip paint rather than once
  // PER HOVER (fix round 1, Important-5: main.ts's own O(record)-off-the-keypress-seam doctrine
  // applies here too -- a hover/hover/hover burst while scrubbing must not each pay a fresh
  // `client.files()` scan + `txnFromJson` decode of the whole ledger). `logTxnAt(index).meta` is
  // typed as the MODEL's `TxMeta` (`packages/model/src/transaction.ts`) -- `{origin, agent,
  // undoGroup?}`, no `time` field -- so a claimed time cannot be read off it directly (the
  // brief's snippet implied it could; `tsc -b` rejects `.meta.time` there). The claimed time
  // lives on the WIRE ENVELOPE (`TxnEnvelope`, collab-proto/txn-io.ts) instead, so this
  // resolves every tick's `OrderKey` back to its envelope by the same `{seq, agent,
  // counterStart}` triple `compareOrder`/`entryOf` already use as the causal key, in one pass.
  const buildClaimedTimeIndex = (): ReadonlyMap<string, number | undefined> => {
    const index = new Map<string, number | undefined>();
    for (const f of client!.files()) {
      let env;
      try { env = txnFromJson(f.json); } catch { continue; } // an undecodable file costs a slip, not the strip
      index.set(`${env.seq}:${env.agent}:${rangeStart(env.range)}`, env.meta.time);
    }
    return index;
  };

  const paintScrubStrip = (position: number): void => {
    const keys = client!.logKeys();
    const claimedTimeByKey = buildClaimedTimeIndex();
    const slipFor = (index: number): SlipDetail => {
      const key = keys[index];
      const txn = client!.logTxnAt(index);
      const activity = txn === null ? null : classifyTxnActivity(txn.ops);
      return {
        agent: key?.agent ?? "",
        kind: activity?.kind ?? "revision",
        claimedTime: key === undefined ? undefined : claimedTimeByKey.get(`${key.seq}:${key.agent}:${key.counter}`),
      };
    };
    renderStrip($("scrub-strip-host"), ticksFrom(keys), position, {
      onScrubTo: (count) => scrub.positionTo(count),
      onExit: exitScrub,
      slipFor,
    });
  };

  // THE MASTHEAD CONTROL IS A TOGGLE, AND SAYS WHICH WAY IT IS FACING (reachability fix, defect
  // D). `enter()` returns `true` when a session is ALREADY open (scrub-mode.ts:56), so the click
  // handler's `if (scrub.enter()) return;` made a second press a no-op -- the one gesture every
  // reader tries when they want out of a mode they got into by pressing that same thing. With the
  // strip below the fold (defect A) and "Return to now" off the right edge (defect B), that left
  // an undocumented Escape and a page reload as the only ways back to an editable document.
  //
  // The GLYPH does not change: ↺ reads as "go back" in both directions and a control that swaps
  // its icon under the pointer is a different control, not the same one in another state. What
  // changes is the accessible name (screen readers announce the ACTION, so a pressed time machine
  // must say it will return you), the title (the same sentence for the pointer), and
  // `aria-pressed`, which is the part that makes "this is a toggle currently on" machine-readable
  // rather than inferable from prose. One function, called from the two places state flips, so
  // the button cannot drift out of step with the mode on some third path.
  const syncScrubButton = (on: boolean): void => {
    scrubControl.setActive(on);
  };

  // Shared by the strip's own "Return to now" button AND the Escape key below, so the rail's
  // dimming and the strip's teardown happen exactly once, from one place, on every exit path.
  const exitScrub = (): void => {
    scrub.exit(); // remounts synchronously (mountEditor -- rebuilds liveSync/writer too)
    syncScrubButton(false);
    $("rail").removeAttribute("data-scrubbing");
    clearStrip($("scrub-strip-host"));
    scrubPrevPosition = null;
    $("pane").inert = false; // paired with destroyEditor's inert = true, below
    // Fix round 1, Important-4: `refresh()`'s own `!editor` guard (unavoidably, since there is
    // no editor to hand ids to while scrub is active) skips peer integration for the WHOLE
    // scrub session -- so a peer's paragraph landing mid-scrub is missing from `client.doc`
    // until the next SSE frame, which on a quiet record may be never. Catching up explicitly
    // the moment the editor is real again closes that window instead of leaving it open-ended.
    void refresh();
  };

  const scrub = createScrubMode({
    // The SAME predicate `boundary-render.ts` consumes via `liveSync` inside `mountEditor`
    // (`() => deps.editor.isComposing()`, live-sync.ts:50) -- reached through the module's own
    // `editor` variable directly, not a second source of composition truth. Never reachable
    // with `editor === null`: the click/keydown listeners below are registered only once
    // `load()` (and therefore the first `mountEditor()` call) has already run.
    composing: () => editor!.isComposing(),
    pendingLocalEdits: () => scheduler.pendingCount(),
    flush: () => { scheduler.flush(); },
    destroyEditor: () => {
      passageMarker?.clear();
      editor?.destroy();
      editor = null;
      // Fix round 1, Critical: "prefer ALSO disabling the pane/composer/ingest controls on
      // scrub entry, so the refusal is a last line rather than the only one." `inert` (a plain
      // DOM property, not a class the rest of this file has to remember to style around) makes
      // every control inside the pane -- Resolve, React, Reply, the in-turn editor -- genuinely
      // unfocusable and unclickable for the duration of the scrub session, and force-blurs
      // whatever draft happened to hold focus the moment scrub was entered (closing the same
      // door Important-6 names: a reply draft can no longer keep the caret once this runs, so
      // the scrub keyboard listener's own target check, below, never has to referee it). The
      // atomic `editorReady` refusal inside `writes.ts` (see `mountEditor`) is what makes this
      // "prefer also", not "only": a control reachable by some path this survey missed still
      // refuses cleanly rather than half-completing a write.
      $("pane").inert = true;
    },
    remountEditor: () => { mountEditor(); },
    // THE SEAT IS THE WHOLE MESSAGE. This shipped as a bare `fetch(BUTLER + "/selection/clear",
    // { method: "POST" })` with NO BODY, and the butler answers that with
    // `400 {"error":"selection clear requires seat"}` (butler/src/server.ts's
    // `handleClearSelection`) -- it cannot delete an entry from a map keyed by seat without being
    // told which seat. So boundary (3) of `scrub-mode.ts`'s header, "PRESENCE PAUSES, AND SAYS
    // SO", did not happen at all: peers went on painting this seat's caret at a position in a
    // document this screen is no longer showing, which is the exact failure that boundary exists
    // to prevent. `postEphemeral` is the seam one screen up (`publishSelectionNow`) that has
    // always sent it correctly; routing through it also buys the ADR-021 whisper on refusal
    // (ephemeral-post.ts), so the NEXT wire disagreement says so instead of going quiet again.
    clearPresence: () => {
      postEphemeral("/selection/clear", { seat: AGENT });
      // And forget what we believe the butler is holding. `publishSelectionNow`'s dedupe skips a
      // post whose payload equals the last one sent, so a clear the butler ACTUALLY honours (it
      // did not, before this line's sibling above) would otherwise leave this tab convinced a
      // frame is still published that no longer exists -- and a reader who exits scrub and
      // reselects the very same range would silently never get their caret back to peers.
      lastSelectionPayload = "";
    },
    renderAt: (count: number) => {
      const doc = client!.docAt(count);
      renderScrub(doc, $("editor"));
      $("rail").setAttribute("data-scrubbing", "");
      // The footprint fade (Task 9, item 2): the blocks touched by the transactions CROSSED
      // between the previous position and this one, resolved against the doc being SHOWN (the
      // position moved TO). `scrubPrevPosition === null` covers the first frame of a session
      // (entry lands at head with no "previous" to diff against) -- nothing crossed, nothing
      // fades, matching "the first frame is 'now'" (scrub-mode.ts).
      const from = scrubPrevPosition;
      scrubPrevPosition = count;
      applyFootprintFade($("editor"), doc, from === null || from === count ? [] : txnsBetween(from, count));
      paintScrubStrip(count);
      // Fix round 2, Minor-1 (still elevated after round 1's partial fix): `from === null` is
      // the SAME "first frame of this session" signal the footprint fade above uses. Round 1
      // made `renderStrip` restore focus onto the new current tick ACROSS a rebuild, but that
      // only fires when a tick ALREADY held focus before the rebuild -- on ENTRY nothing has,
      // because focus is still on the "Time machine" button the reader just clicked. Without
      // this, a keyboard user who enters scrub and arrows straight from that button sees no
      // slip at any position: `hadTickFocus` reads false forever, the refocus never triggers,
      // and the owner's ruling ("the scrubber is keyboard-driven by design... a hover-only slip
      // makes the keyboard user scrub blind") is only half met -- entering IS the start of that
      // keyboard journey, not a moment before it. Focusing the current tick here is what gives
      // the FIRST arrow press something focused to move from.
      //
      // `preventScroll: true` (reachability fix, defect C). The strip host is pinned to the
      // viewport now, so the browser NEVER needs to scroll to reveal the tick this focuses -- but
      // until this argument was passed it scrolled anyway, because the host still sits last in
      // BODY FLOW and the default focus behaviour scrolls the element's flow position into view.
      // Measured: entering scrub threw the reader from `scrollY: 0` to `scrollY: 3299`, i.e. to
      // the end of a document they had not read yet, on a keystroke they did not press. With the
      // strip fixed, that scroll buys nothing and costs the reader their place. It does NOT cost
      // the slip: the slip is driven by the tick's own `focus` listener (scrub-strip.ts), and
      // `preventScroll` suppresses the scrolling, not the focus event -- both properties (no
      // teleport AND a visible slip) are asserted together in scrubber.e2e.ts.
      //
      // Kept as belt AND braces, and honestly labelled as such: with the host pinned, removing
      // this argument no longer reddens anything, because a fixed strip is already on screen and
      // the browser has nothing to scroll to. The teleport was a CONSEQUENCE of the strip being in
      // normal flow. `expectExitReachable`'s `scrollY === 0` clause is what keeps that measurable
      // -- it is the assertion that goes red the moment the pinning stops holding, instead of the
      // focus scroll quietly rescuing the box test by dragging the reader to the strip.
      if (from === null) {
        $("scrub-strip-host").querySelector<HTMLElement>("[data-current]")?.focus({ preventScroll: true });
      }
    },
    logLength: () => client!.logKeys().length,
  });

  // The one place a session is opened, so the chrome's state can never be updated on some entry
  // paths and not others. Returns `enter()`'s own refusal boolean unchanged -- the caller still
  // owns what to do about a refusal.
  const enterScrub = (): boolean => {
    const entered = scrub.enter();
    if (entered) syncScrubButton(true);
    return entered;
  };

  // Fix round 1, Important-3, other half: retried from the `compositionend` listener above.
  const retryScrubEntryIfPending = (): void => {
    if (!scrubEntryPending) return;
    scrubEntryPending = false;
    enterScrub(); // the composition that refused entry just ended, so this succeeds
  };

  scrubControl.onToggle(() => {
    // The toggle's other half (defect D). Checked BEFORE `enterScrub`, because `enter()` answers
    // `true` for "already scrubbing" and so cannot distinguish the two presses by itself.
    if (scrub.active()) { exitScrub(); return; }
    if (enterScrub()) return;
    // Refused (an IME composition is open). Loud, not silent -- the SAME `#alarm` element
    // every other refusal in this file uses -- and remembered, so the session does not require
    // the reader to notice nothing happened and click again by hand.
    scrubEntryPending = true;
    reportRefusal("an edit looks still in progress -- finish it, then click Time machine again");
  });

  // A typing surface (the composer, an in-turn editor, or any future text input this page
  // grows) getting ArrowLeft/ArrowRight/Escape reinterpreted as a scrub command is wrong
  // regardless of WHY it still has focus -- `$("pane").inert = true` above should already make
  // this unreachable through the pane, but the check is what makes that true by construction
  // rather than by audit (fix round 1, Important-6).
  const isTypingSurface = (target: EventTarget | null): boolean => {
    if (!(target instanceof HTMLElement)) return false;
    return target.isContentEditable || target.tagName === "INPUT" || target.tagName === "TEXTAREA";
  };

  // Routed through the pure table, and ONLY while scrubbing -- a document editor keydown (the
  // heading-binding listener above) never sees these keys reinterpreted, because scrub mode has
  // already torn the editable surface down by the time this fires. `e.defaultPrevented` (fix
  // round 1, Minor-2) matters because `pane-shell.ts`'s own Escape handler checks it the same
  // way -- this listener is registered once, during `load()`, strictly before any pane-shell
  // listener (which attaches only when a pane actually opens, always later), so on an ordinary
  // Escape this one runs first and its own `preventDefault()` already stands pane-shell down;
  // this guard is the other direction, so THIS listener never acts twice on an event some other
  // handler already claimed.
  document.addEventListener("keydown", (e) => {
    if (!scrub.active() || e.defaultPrevented || isTypingSurface(e.target)) return;
    const intent = scrubKeyIntent(e.key);
    if (intent === null) return;
    e.preventDefault();
    if (intent.kind === "exit") { exitScrub(); return; }
    // ABSENCE REFUSES; IT NEVER SUBSTITUTES (house law; final whole-branch review, Minor-B). This
    // read used to be `scrub.position() ?? 0` -- and `null` means "not scrubbing", while `0` means
    // "the base document", so the substitution turned "I don't know where you are" into a jump to
    // the very start of the record: the loudest possible wrong answer to an arrow key. The
    // `scrub.active()` guard above already makes `null` unreachable here; doing nothing is the
    // honest response if that ever stops being true.
    const at = scrub.position();
    if (at === null) return;
    scrub.positionTo(stepPosition(at, intent.delta, client!.logKeys().length));
  });

  requestPassageArrival = (handle, source) => {
    runAfterScrubAtHead({
      active: scrub.active,
      exit: exitScrub,
      requestFrame: requestAnimationFrame,
    }, () => { passageArrival?.arrive(handle, source); });
  };
  requestPassageRestore = (handle) => {
    runAfterScrubAtHead({
      active: scrub.active,
      exit: exitScrub,
      requestFrame: requestAnimationFrame,
    }, () => { passageArrival?.restore(handle); });
  };
  passageHash = createPassageHashCoordinator({
    browser: window,
    arrive: requestPassageArrival,
    restore: requestPassageRestore,
  });
  passageHash.start();
};

// A bootstrap failure gets the SAME visible surface rather than a blank page and a console
// line: if the record cannot be loaded there is no editor to type into, and the one thing the
// human must not conclude is that the page is merely slow.
void load().then(connect).catch((err: unknown) => {
  const el = $("alarm");
  renderStatusNotice(el, {
    label: "not connected",
    detail: `could not load the record from ${BUTLER} (${err instanceof Error ? err.message : String(err)}). ` +
    "This page is not editable: nothing typed here could be saved.",
  });
  document.body.dataset["writes"] = "failing";
  // `mount()` was never reached, so the editor is still not editable -- which is now the whole
  // point rather than an accident. The boot notice stays on screen, correcting itself, because
  // "loading the editor…" forever is its own quiet lie.
  renderStatusText($("booting"), "the editor did not start.");
});

const flushForPageExit = (): void => {
  passageMarker?.clear();
  removedPassage?.clear();
  flushLocalEdits?.();
  poster?.flushForUnload();
};
addEventListener("pagehide", flushForPageExit);
addEventListener("beforeunload", flushForPageExit);
