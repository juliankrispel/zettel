// THE LEVEL IS STATE IN THE URL, AND THE URL IS THE ONLY COPY.
//
// A level shows its children and nothing else; you zoom to exclude (spec §2). Going down pushes
// history, Escape climbs exactly one level, and the level returned to gets the scroll offset it
// had. Keeping the level in `location.hash` rather than in a module variable is what makes the
// back button, a reload and a pasted link all mean the same thing -- and it is why this file has
// no "current level" field to fall out of step with the address bar.

/** The document itself. */
export interface DocumentLevel { readonly kind: "document" }
/** One passage: the heads of its conversations. */
export interface PassageLevel { readonly kind: "passage"; readonly handle: string }
/** One conversation: the passage, its turns, the composer. */
export interface ConversationLevel { readonly kind: "conversation"; readonly handle: string }
/** One turn and its replies. */
export interface TurnLevel { readonly kind: "turn"; readonly handle: string }

/*
 * `StaffLevel` STOOD HERE UNTIL 2026-09-28 (board row 180), addressed as `#staff` and
 * `#staff/<seat>`. It showed the host's configured runners and let a person hire one; both the page
 * and the runner are retired, and an agent now answers by being brought rather than by being
 * configured. Who is in a record is the People level (`#people`); who this host has met is the `@`
 * menu's own list, read from `/.well-known/zettel/staff`. An old `#staff` link is not an error --
 * `levelFromHash` does not recognise the prefix, so it reads as the document, which is what this
 * reader does with every address from a level that no longer exists.
 */

export type Level = DocumentLevel | PassageLevel | ConversationLevel | TurnLevel | { readonly kind: "people" };

/*
 * `depthOf` USED TO STAND HERE, and it is gone rather than kept. It existed for exactly one
 * caller -- the scroll-offset map below, which keyed on it -- and that key was the defect (see
 * the store's own comment). Nothing else in the shell ever asked a level how deep it was: the
 * crumb counts the trail it was handed, and every other reader switches on `kind`. An exported
 * pure function with a passing test and no caller is the shape this repo has been bitten by
 * before, so it left with its reason.
 */

const PREFIX = { passage: "p", conversation: "c", turn: "t" } as const;

/**
 * The hash a level is addressed by. The document is the bare `#`, so a reader who deletes the
 * fragment lands somewhere real rather than on a level that cannot be named.
 */
export const hashFor = (level: Level): string => {
  try {
    return level.kind === "document" ? "#"
      : level.kind === "people" ? "#people"
        : `#${PREFIX[level.kind]}/${encodeURIComponent(level.handle)}`;
  } catch { return "#"; }
};

/**
 * Read a level out of a hash. Anything this reader does not recognise -- an empty fragment, a
 * prefix from a level that does not exist yet, a passage link from the classic shell -- is the
 * document, not an error: an unreadable address must still show the reader their text.
 */
export const levelFromHash = (hash: string): Level => {
  const raw = hash.startsWith("#") ? hash.slice(1) : hash;
  if (raw === "people") return { kind: "people" };
  const slash = raw.indexOf("/");
  if (slash === -1) return { kind: "document" };
  let handle: string;
  try { handle = decodeURIComponent(raw.slice(slash + 1)); }
  catch { return { kind: "document" }; }
  if (handle === "") return { kind: "document" };
  switch (raw.slice(0, slash)) {
    case "p": return { kind: "passage", handle };
    case "c": return { kind: "conversation", handle };
    case "t": return { kind: "turn", handle };
    default: return { kind: "document" };
  }
};

/**
 * Where a mark goes when it is opened.
 *
 * SKIP LEVEL 1 WHEN THERE IS NOTHING TO CHOOSE BETWEEN. A passage level exists to pick among the
 * conversations on a passage; with exactly one there is no choice to offer, and showing a list of
 * one is a page the reader must dismiss to reach the only thing on it. With none, there is no
 * passage level to show either -- the caller has nothing to open.
 */
export const levelForPassage = (
  passage: string,
  conversations: readonly string[],
): PassageLevel | ConversationLevel | null => {
  if (conversations.length === 0) return null;
  const only = conversations[0];
  if (conversations.length === 1 && only !== undefined) return { kind: "conversation", handle: only };
  return { kind: "passage", handle: passage };
};

export interface LevelRouter {
  /** The level the address bar currently names. */
  current(): Level;
  /** Zoom in: push history, remembering where the level being left was scrolled to. */
  go(level: Level): void;
  /**
   * Climb one level, restoring the scroll offset of the level returned to.
   *
   * Returns false -- and does nothing at all -- at the document, so Escape on a page with no
   * transient open cannot walk the reader out of the record and into whatever they were reading
   * before it.
   */
  up(parent?: Level): boolean;
  /**
   * Re-apply the offset this level was last left at, if there is one.
   *
   * SEPARATE FROM CONSTRUCTION, AND THAT IS THE WHOLE POINT. A record arrives asynchronously --
   * `bootShell` fetches it, mounts an editor, and only then calls back -- so at the moment this
   * router is built the page is one empty column and `scrollTo(2400)` clamps to 0. The caller
   * says when the content that scrolls exists; nothing here can know.
   */
  restore(): void;
  destroy(): void;
}

export interface LevelRouterOptions {
  readonly win: Window;
  /** Paint this level. Called on construction and on every level change, including popstate. */
  readonly render: (level: Level) => void;
  /** Keep the mounted level intact while a record is leaving or arriving. */
  readonly suspended?: () => boolean;
  /** Current scroll offset. Read before leaving a level, so it can be restored on the way back. */
  readonly scrollTop: () => number;
  readonly scrollTo: (top: number) => void;
}

/*
 * WHERE EACH LEVEL WAS LEFT, KEYED BY WHAT IT IS RATHER THAN HOW DEEP IT IS.
 *
 * This was `Map<number, number>` keyed on `depthOf(level)`, and the comment above it argued that
 * "one page per depth is live at a time". One page is live, but a session VISITS many: every
 * conversation on a record is depth 2 and every branch is depth 3, so all of them shared two
 * slots between them. Read conversation A down to its 40th turn, climb out, open B, climb out,
 * and B's offset is what A restores -- a page you have never scrolled, restored to a position
 * you left somewhere else. Depth cannot tell two siblings apart, and siblings are the ordinary
 * case at every level below the document.
 *
 * AND THE RECORD IS PART OF THE IDENTITY, not a separate register. A record swap rebuilds this router after the async
 * mount; it is not a level change. The departed router saves its last offset on destruction. Keying on `pathname + hash` gives each record its own
 * entry, and `sessionStorage` is what carries those entries across the load. A tab is the right
 * lifetime: this is where you were reading in THIS session, not a preference.
 *
 * FALLS BACK TO MEMORY, SILENTLY, AND ONLY HERE. Storage throws in a private window and in some
 * embedded contexts; a scroll offset is a convenience, so the fallback keeps the session working
 * exactly as it did before storage existed. Nothing else in this module is allowed to substitute
 * for an absent thing (AGENTS.md's absence law) -- this one does, and says so.
 */
const PREFIX_OFFSET = "zoom:offset:";

interface OffsetStore {
  get(key: string): number | undefined;
  set(key: string, top: number): void;
}

const createOffsetStore = (win: Window): OffsetStore => {
  const memory = new Map<string, number>();
  return {
    get: (key) => {
      try {
        const stored = win.sessionStorage.getItem(PREFIX_OFFSET + key);
        if (stored !== null) return Number(stored);
      } catch { /* storage refused; the memory map below is the whole answer */ }
      return memory.get(key);
    },
    set: (key, top) => {
      memory.set(key, top);
      try { win.sessionStorage.setItem(PREFIX_OFFSET + key, String(top)); } catch { /* as above */ }
    },
  };
};

export const createLevelRouter = (opts: LevelRouterOptions): LevelRouter => {
  const { win } = opts;
  const restoration = win.history.scrollRestoration;
  win.history.scrollRestoration = "manual";
  const offsets = createOffsetStore(win);
  let recordPath = win.location.pathname;
  // The record AND the level. `hashFor` alone would leave every record's document level sharing
  // the bare `#`, which is the half of the defect that survives a page load.
  const keyOf = (of: Level): string => `${recordPath} ${hashFor(of)}`;
  let level = levelFromHash(win.location.hash);

  const paint = (next: Level): void => {
    level = next;
    opts.render(next);
  };

  const restore = (): void => {
    const next = levelFromHash(win.location.hash);
    if (hashFor(next) !== hashFor(level)) paint(next);
    const remembered = offsets.get(keyOf(level));
    if (remembered !== undefined) opts.scrollTo(remembered);
  };

  const onPopState = (): void => {
    // bootShell owns this edge; keep the departing record intact until it closes.
    if (win.location.pathname !== recordPath || opts.suspended?.()) return;
    offsets.set(keyOf(level), opts.scrollTop());
    paint(levelFromHash(win.location.hash));
    // Restore AFTER painting: the offset means nothing until the content that scrolls is there.
    restore();
  };

  // Save level offsets before the native receipt moves their storage keys.
  const saveForRename = (): void => { offsets.set(keyOf(level), opts.scrollTop()); };
  const renamed = (event: Event) => { recordPath = new URL((event as CustomEvent<{ url: string }>).detail.url, win.location.href).pathname; };
  win.addEventListener("colophon:renamed", renamed);
  win.addEventListener("colophon:prepare-rename", saveForRename);
  win.addEventListener("popstate", onPopState);
  paint(level);

  return {
    current: () => level,
    go: (next) => {
      if (opts.suspended?.()) return;
      if (hashFor(next) === hashFor(level)) return;
      offsets.set(keyOf(level), opts.scrollTop());
      win.history.pushState({ ...win.history.state, zoomFrom: keyOf(level) }, "", hashFor(next));
      paint(next);
      opts.scrollTo(0);
      if (next.kind === "document") restore();
    },
    up: (parent) => {
      if (opts.suspended?.()) return false;
      if (level.kind === "document") return false;
      offsets.set(keyOf(level), opts.scrollTop());
      // A direct thread link or popover jump may not have visited its conversation.
      if (parent !== undefined && win.history.state?.zoomFrom !== keyOf(parent)) {
        win.history.replaceState(win.history.state, "", hashFor(parent));
        paint(parent);
        opts.scrollTo(offsets.get(keyOf(parent)) ?? 0);
        return true;
      }
      win.history.back();
      // The paint and the scroll restore happen in `onPopState`; `back()` is asynchronous, so
      // doing either here would be undone by the popstate that follows.
      return true;
    },
    restore,
    destroy: () => {
      offsets.set(keyOf(level), opts.scrollTop());
      win.removeEventListener("colophon:renamed", renamed);
      win.removeEventListener("colophon:prepare-rename", saveForRename);
      win.removeEventListener("popstate", onPopState);
      win.history.scrollRestoration = restoration;
    },
  };
};
