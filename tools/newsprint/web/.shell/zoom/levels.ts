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

export type Level = DocumentLevel | PassageLevel | ConversationLevel | TurnLevel;

/** Depth in the tree, and so the number of crumb segments after the record. */
export const depthOf = (level: Level): number =>
  level.kind === "document" ? 0 : level.kind === "passage" ? 1 : level.kind === "conversation" ? 2 : 3;

const PREFIX = { passage: "p", conversation: "c", turn: "t" } as const;

/**
 * The hash a level is addressed by. The document is the bare `#`, so a reader who deletes the
 * fragment lands somewhere real rather than on a level that cannot be named.
 */
export const hashFor = (level: Level): string =>
  level.kind === "document" ? "#" : `#${PREFIX[level.kind]}/${encodeURIComponent(level.handle)}`;

/**
 * Read a level out of a hash. Anything this reader does not recognise -- an empty fragment, a
 * prefix from a level that does not exist yet, a passage link from the classic shell -- is the
 * document, not an error: an unreadable address must still show the reader their text.
 */
export const levelFromHash = (hash: string): Level => {
  const raw = hash.startsWith("#") ? hash.slice(1) : hash;
  const slash = raw.indexOf("/");
  if (slash === -1) return { kind: "document" };
  const handle = decodeURIComponent(raw.slice(slash + 1));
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
  up(): boolean;
  destroy(): void;
}

export interface LevelRouterOptions {
  readonly win: Window;
  /** Paint this level. Called on construction and on every level change, including popstate. */
  readonly render: (level: Level) => void;
  /** Current scroll offset. Read before leaving a level, so it can be restored on the way back. */
  readonly scrollTop: () => number;
  readonly scrollTo: (top: number) => void;
}

export const createLevelRouter = (opts: LevelRouterOptions): LevelRouter => {
  const { win } = opts;
  // Keyed by depth, not by handle: what a reader wants back is the position of the PAGE they
  // left, and one page per depth is live at a time. Keying by handle would also leak, slowly,
  // for the whole life of the session.
  const offsets = new Map<number, number>();
  let level = levelFromHash(win.location.hash);

  const paint = (next: Level): void => {
    level = next;
    opts.render(next);
  };

  const onPopState = (): void => {
    const next = levelFromHash(win.location.hash);
    paint(next);
    // Restore AFTER painting: the offset means nothing until the content that scrolls is there.
    const remembered = offsets.get(depthOf(next));
    if (remembered !== undefined) opts.scrollTo(remembered);
  };

  win.addEventListener("popstate", onPopState);
  paint(level);

  return {
    current: () => level,
    go: (next) => {
      if (hashFor(next) === hashFor(level)) return;
      offsets.set(depthOf(level), opts.scrollTop());
      win.history.pushState(null, "", hashFor(next));
      paint(next);
      opts.scrollTo(0);
    },
    up: () => {
      if (level.kind === "document") return false;
      offsets.set(depthOf(level), opts.scrollTop());
      win.history.back();
      // The paint and the scroll restore happen in `onPopState`; `back()` is asynchronous, so
      // doing either here would be undone by the popstate that follows.
      return true;
    },
    destroy: () => win.removeEventListener("popstate", onPopState),
  };
};
