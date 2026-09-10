// tools/newsprint/web/navigator.ts
//
// ONE OWNER OF THE HISTORY STACK. `passage-hash.ts` gave up `popstate` (Task 1) because it cannot
// answer the question a popped state asks -- is this fragment for the record that is mounted? --
// and getting it wrong is silent: passage handles are `offset.agent-b64`, the same string can be
// live in two records, and restoring the wrong one scrolls to a paragraph that resolves fine and
// is not the one you left.
//
// THE ANCHORS STAY ANCHORS. `documents-pane.tsx` argues the case and it is right: a `<button>`
// throws away middle-click, cmd-click, "open in new tab", the status-bar preview and the
// browser's own history -- "features you get for free by choosing the right element, and lose
// invisibly by choosing wrong." That rule is about the ELEMENT. This intercepts the EVENT, and
// only the unmodified primary one; everything else falls through untouched.
//
// EVERY ENTRY THIS PAGE PUSHES CARRIES ITS RECORD (ruling R10). Three writers push onto this
// stack -- this file, `passage-hash.ts`'s `followLink`, and `main.ts`'s `navigateToPassage` --
// and the two passage writers used to push `null`, as did the boot entry nobody pushes at all.
// A pop onto one of those cannot be read as "the record on screen": Back out of a swap onto a
// passage link's entry and the URL says `meki` while `margin` is mounted, so "stay put" both
// leaves the URL disagreeing with the screen AND restores meki's fragment into margin -- the
// wrong-paragraph scroll this file exists to prevent, reached from the other side.

import { hrefFor } from "./documents-pane.tsx";
import { currentDocumentName } from "./documents.ts";

export type RecordDirection = "forward" | "back";

export interface NavigatorOptions {
  readonly browser: Window;
  /** Optional route adapter for a surface served somewhere other than `/<record>/`. */
  readonly pathForRecord?: (name: string) => string;
  readonly nameFromPath?: (pathname: string) => string | null;
  /** Which record is mounted right now. Read at pop time, never captured. */
  readonly mounted: () => string;
  /** Destination already in flight; a Back can reverse it before teardown. */
  readonly requested?: () => string;
  /** Swap to `name`. Resolves once the new record is on screen. */
  readonly go: (name: string, direction: RecordDirection) => Promise<void>;
  /** A fragment that belongs to the mounted record, to be restored after the swap. */
  readonly restorePassage: (handle: string) => void;
  /**
   * Arm the passage coordinator's hashchange guard (ruling R4, Task 1).
   * THE OTHER HALF OF OWNING `popstate`. A traversal to a same-document entry with a different
   * fragment fires BOTH `popstate` and `hashchange`. This navigator hears the first; the second
   * still lands in `passage-hash.ts`, and unarmed it reads there as a fresh arrival and gets
   * acted on twice. Wired to `PassageHashCoordinator.suppressNextHashChange`.
   */
  readonly suppressNextHashChange: (handle: string | null) => void;
  /**
   * The history position moved: whatever is drawn from `canGoBack` needs repainting.
   *
   * FIRED WHERE THE ANSWER CAN CHANGE, WHICH IS NOT WHERE THE RECORD CHANGES. Hanging the paint
   * off the swap instead would miss the traversal that lands on the record already mounted --
   * following the row you are already in pushes an entry, and the Back off it swaps nothing while
   * moving the stack by one. This says the stack moved; the page decides what to draw.
   */
  readonly historyMoved: () => void;
}

export interface RecordNavigator {
  /** For an ANCHOR's click handler. Returns true when we took it; false leaves it to the browser. */
  readonly clicked: (event: MouseEvent, name: string) => boolean;
  /** For a caller that has already decided to navigate and has no event to weigh. */
  readonly follow: (name: string) => void;
  readonly start: () => void;
  readonly destroy: () => void;
  readonly canGoBack: () => boolean;
}

/**
 * The whole protocol Task 1 made necessary: which record a history entry belongs to, and how far
 * into this tab's record navigations that entry sits.
 *
 * `depth` IS ON THE ENTRY BECAUSE A COUNTER CANNOT ANSWER FOR IT. The first version of
 * `canGoBack` was a local `depth` incremented on push and decremented on `popstate` -- but a
 * `popstate` is the same event whether the reader went back or forward, so Back-then-Forward
 * decremented twice and the control disappeared at exactly the moment Back was available again.
 * Nothing this file can observe distinguishes the two directions; the position does, and the only
 * place to keep a position is on the entry that has it.
 *
 * The other two writers onto this stack (`passage-hash.ts`'s `followLink` and `main.ts`'s
 * `navigateToPassage`) carry the state they find forward unchanged, so a passage entry inherits
 * the depth of the record entry it was pushed from -- which is right: moving inside a record is
 * not a record navigation, and this control is about records.
 */
interface NavState { readonly record: string; readonly depth?: number }

const isPlainClick = (event: MouseEvent): boolean =>
  event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey
  && !event.defaultPrevented;

const fragmentOf = (browser: Window): string | null => {
  const raw = browser.location.hash.slice(1);
  if (!raw) return null;
  try { return decodeURIComponent(raw); } catch { return null; }
};

export const createRecordNavigator = (options: NavigatorOptions): RecordNavigator => {
  const nameFromPath = options.nameFromPath ?? currentDocumentName;
  /** How deep the entry the browser is standing on is. An entry with no depth is the floor. */
  const depthHere = (): number => {
    const state = options.browser.history.state as NavState | null;
    return typeof state?.depth === "number" ? state.depth : 0;
  };
  /**
   * The depth of the entry this session STARTED on, which is what "somewhere to go back to" is
   * measured against.
   *
   * NOT ZERO, AND THE TRADE IS SMALLER THAN IT LOOKS. A reload deep in a session leaves the tab
   * standing on an entry this page's navigator never pushed but whose state it can still read, so
   * `depthHere()` comes back non-zero and this floor rises to meet it.
   *
   * WHAT THIS DOES NOT DEFEND AGAINST, said plainly because the comment here used to claim it did:
   * the control cannot "walk the reader off the app entirely". `canGoBack` is a strict `>`, and
   * every entry below this page's own pushes reads `depth === undefined`, which `depthHere()`
   * answers as `0` -- so at the bottom of this page's pushes the comparison is `0 > 0` and the
   * control is already hidden, floor or no floor. A Back cannot reach the page before this one
   * through a control that is not on screen.
   *
   * The real trade is narrower, and it is about ATTRIBUTION rather than escape. Measuring from
   * here means the control counts only the navigations THIS session made, so after a reload it
   * stays hidden over entries that a browser Back would traverse perfectly -- this page's own
   * earlier pushes, now unattributable to a session that no longer exists. That costs a working
   * Back the reader cannot see was there. Measuring from zero would offer it, and would also
   * offer it for any pushed entry another page left on the stack, whose depth this page has no
   * grounds to read as its own. Offering a Back that lands somewhere this page cannot name is
   * worse in a window with no address bar than declining one that would have worked.
   */
  let floor = 0;
  let position = depthHere();

  const swapThenRestore = async (name: string, direction: RecordDirection): Promise<void> => {
    await options.go(name, direction);
    // AFTER the swap, never before: the fragment is only ours once the record it names is the
    // record on screen. Two gates hold this apart from the check on the next line -- "restored
    // after the swap, into the record that arrived" pins the ORDER, and "a swap that was
    // overtaken restores nothing" pins the CHECK, which the ordering gate passes without.
    const handle = fragmentOf(options.browser);
    if (handle !== null && options.mounted() === name) options.restorePassage(handle);
  };

  const onPopState = (event: PopStateEvent): void => {
    const state = event.state as NavState | null;
    const depth = depthHere();
    const direction = depth < position ? "back" : "forward";
    position = depth;
    // ARM THE GUARD FIRST. The paired `hashchange` is already on its way; if it lands unarmed,
    // `passage-hash.ts` reads it as a fresh arrival and the passage is acted on twice.
    options.suppressNextHashChange(fragmentOf(options.browser));
    // THE STACK MOVED, WHICHEVER WAY AND WHATEVER FOLLOWS. Announced before the two early returns
    // below: an entry this cannot attribute is still an entry the reader is now standing on, and
    // a pop onto the record already mounted still changes how much is behind them.
    options.historyMoved();
    // WHICH RECORD THIS ENTRY IS, asked in the order of what can be trusted. The state is the
    // answer when it has one. When it does not -- an entry pushed before this page was loaded,
    // or by a writer predating ruling R10 -- the URL is, because the surface's route adapter
    // reads the record from its path. What must never happen is the third reading, "no
    // record in state means the record on screen": that one is silent, and it is wrong in both
    // directions at once (the swap that does not happen, and the fragment restored into the
    // record that did not move).
    const target = typeof state?.record === "string"
      ? state.record
      : nameFromPath(options.browser.location.pathname);
    // AN ENTRY THIS CANNOT ATTRIBUTE TO ANY RECORD. There is nothing to swap to -- and no ground
    // for a restore either: a fragment whose record is unknown could belong to any of them, and
    // `offset.agent-b64` will resolve against whatever is mounted and look right.
    if (target === null) return;
    if (target === (options.requested?.() ?? options.mounted())) {
      const handle = fragmentOf(options.browser);
      if (handle !== null && target === options.mounted()) options.restorePassage(handle);
      return;
    }
    void swapThenRestore(target, direction);
  };

  const follow = (name: string): void => {
    // DISARM WHAT A TRAVERSAL MAY HAVE LEFT ARMED. `onPopState` arms the coordinator on EVERY
    // pop, because it cannot know whether a `hashchange` is coming; a traversal that changes the
    // PATH fires none, so the arm survives holding the popped fragment and the next unpaired
    // `hashchange` carrying that same handle is swallowed -- a passage the reader asked for, and
    // nothing on screen to say why it did not move. Clearing here is enough because this is the
    // only other way a fragment gets acted on: `null` cannot equal a decoded handle, so a stale
    // arm cannot survive a navigation.
    options.suppressNextHashChange(null);
    const url = new URL(options.browser.location.href);
    // ONE PATH-BUILDER CHOSEN BY THE SURFACE. The legacy page uses `hrefFor`; the quiet shell's
    // adapter keeps its reviewed record-root shape without forking this history state machine.
    url.pathname = options.pathForRecord?.(name) ?? hrefFor(name, "");
    url.hash = "";
    // NORMALISE ONCE, AND THE STAMP AND THE URL AGREE BY CONSTRUCTION. The paired path writer and
    // reader above define that round trip, which is LOSSY for exactly the names this repo designs
    // for: a shelf name that is an absolute
    // path (`candidatesFor`'s last-resort candidate, gated in backlinks-view.test.ts and
    // documents-pane.test.ts) goes in as `/a/m` and comes back as `a/m`.
    //
    // The header of this file records the URL half of that bug being fixed by one path builder;
    // the state stamp beside it was left raw, which is the same bug one line over. `mounted()`
    // is the name returned by the surface's paired path reader -- i.e. the round trip -- so a
    // raw stamp never equals it: `target === options.mounted()` below takes the swap branch for a
    // record that is already mounted (so the fragment is never restored), and `goToRecord`'s own
    // `if (attentionRecord !== name) return;` fires on every navigation to such a record, leaving
    // a stale "not connected" banner up, the shelf's reading row where it was, and the front door
    // reopening the record before last.
    //
    // So the normalised name is what is stamped AND what is handed to `go`: one name, derived in
    // one place, for both halves of the navigation. `?? name` covers the one input that has no
    // normal form -- a name whose every segment is empty, which `hrefFor` collapses to `/`. That
    // record cannot be opened at all (`requireDocumentName` refuses the path), so the entry is
    // dead either way and keeping what the reader asked for is the more honest label on it.
    const record = nameFromPath(url.pathname) ?? name;
    // `?as=` rides along untouched: this page refuses a URL with no seat, so a pushed URL that
    // dropped it would be a link to a refusal.
    options.browser.history.pushState(
      { record, depth: depthHere() + 1 } satisfies NavState,
      "",
      url,
    );
    position = depthHere();
    options.historyMoved();
    void options.go(record, "forward");
  };

  return {
    clicked(event, name) {
      if (!isPlainClick(event)) return false;
      event.preventDefault();
      follow(name);
      return true;
    },
    // THE SPAN'S DOOR. `record-links-adapter.ts` has already caught the click, decided the name
    // resolves, and called preventDefault -- and its `navigate` callback carries no event. There
    // is nothing left to weigh, so this does not pretend to weigh it.
    follow,
    start() {
      // STAMP THE ENTRY THAT IS ALREADY THERE (ruling R10, first half). The boot entry is nobody's
      // push, so nothing has ever put a record on it, and the first Back in a session lands on it.
      // Filling the gap here is what keeps that pop attributable from state rather than from the
      // URL fallback. It fills a gap and never overrules: an entry already carrying a record is
      // left exactly as it is, and any other keys on the state ride along.
      const state = options.browser.history.state as NavState | null;
      if (typeof state?.record !== "string") {
        options.browser.history.replaceState(
          { ...(state ?? {}), record: options.mounted() },
          "",
          options.browser.location.href,
        );
      }
      // Read AFTER the stamp above, which may have rewritten this entry's state, and before any
      // push of this session's own can move it.
      floor = depthHere();
      position = floor;
      options.browser.addEventListener("popstate", onPopState);
    },
    destroy() { options.browser.removeEventListener("popstate", onPopState); },
    canGoBack: () => depthHere() > floor,
  };
};
