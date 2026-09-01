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

export interface NavigatorOptions {
  readonly browser: Window;
  /** Which record is mounted right now. Read at pop time, never captured. */
  readonly mounted: () => string;
  /** Swap to `name`. Resolves once the new record is on screen. */
  readonly go: (name: string) => Promise<void>;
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

/** The whole protocol Task 1 made necessary: which record a history entry belongs to. */
interface NavState { readonly record: string }

const isPlainClick = (event: MouseEvent): boolean =>
  event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey
  && !event.defaultPrevented;

const fragmentOf = (browser: Window): string | null => {
  const raw = browser.location.hash.slice(1);
  if (!raw) return null;
  try { return decodeURIComponent(raw); } catch { return null; }
};

export const createRecordNavigator = (options: NavigatorOptions): RecordNavigator => {
  let depth = 0;

  const swapThenRestore = async (name: string): Promise<void> => {
    await options.go(name);
    // AFTER the swap, never before: the fragment is only ours once the record it names is the
    // record on screen. Two gates hold this apart from the check on the next line -- "restored
    // after the swap, into the record that arrived" pins the ORDER, and "a swap that was
    // overtaken restores nothing" pins the CHECK, which the ordering gate passes without.
    const handle = fragmentOf(options.browser);
    if (handle !== null && options.mounted() === name) options.restorePassage(handle);
  };

  const onPopState = (event: PopStateEvent): void => {
    const state = event.state as NavState | null;
    depth = Math.max(0, depth - 1);
    // ARM THE GUARD FIRST. The paired `hashchange` is already on its way; if it lands unarmed,
    // `passage-hash.ts` reads it as a fresh arrival and the passage is acted on twice.
    options.suppressNextHashChange(fragmentOf(options.browser));
    const target = state?.record ?? null;
    if (target === null || target === options.mounted()) {
      const handle = fragmentOf(options.browser);
      if (handle !== null) options.restorePassage(handle);
      return;
    }
    void swapThenRestore(target);
  };

  const follow = (name: string): void => {
    const url = new URL(options.browser.location.href);
    url.pathname = `/${name.split("/").map(encodeURIComponent).join("/")}/`;
    url.hash = "";
    // `?as=` rides along untouched: this page refuses a URL with no seat, so a pushed URL that
    // dropped it would be a link to a refusal.
    options.browser.history.pushState({ record: name } satisfies NavState, "", url);
    depth += 1;
    void options.go(name);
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
    start() { options.browser.addEventListener("popstate", onPopState); },
    destroy() { options.browser.removeEventListener("popstate", onPopState); },
    canGoBack: () => depth > 0,
  };
};
