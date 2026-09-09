// LEVEL 1: a passage, and its conversations, one row each (passage-door design §5).
//
// "The level nobody drew, which is why nobody built it." Until now `#p/<handle>` fell through
// `main.ts`'s paint() to `#zoom-pending`'s "Arrives in Z2." -- and `levelForPassage` sends every
// passage carrying two or more conversations here, which on a real record is most of them.
//
// LEVEL 1 SHOWS ITS CHILDREN AND NOTHING ELSE (spec §2). One row per conversation: the opening
// turn's author, its first line, the reply count, and the page's own owed dot. NO COMPOSER -- a
// composer belongs to a conversation, and at Level 1 you have not chosen one yet (§5). NO CARDS,
// no per-turn previews.
//
// OWNS NOTHING BUT PAINT, the same contract conversation/mount.ts states: the doc is read fresh
// through `opts.doc()` on every show/refresh, and the only state kept across calls is which
// passage is open and what the crumb should call it.

import type { Doc } from "@zettel/model";
import { replyCountLabel } from "./conversation/branch.ts";
import { crumbLabelOf } from "./conversation/context.ts";
import { displayFormOf } from "./conversation/view.ts";
import { conversationsOnPassage, contextOf, passageRowsOf, type PassageRow } from "./passage.ts";
import type { PassageHeader } from "./passage-header.ts";
import { discKindFor } from "./topbar.ts";

export interface PassagePage {
  show(passage: string): void;
  hide(): void;
  refresh(): void;
  /**
   * The crumb's segments after the record -- one per level below the document, same convention as
   * `ConversationPage.trail()`. Level 1 is one deep, so this is `[passage]` or, with nothing shown,
   * empty.
   */
  trail(): readonly string[];
  destroy(): void;
}

export interface PassagePageOptions {
  readonly host: HTMLElement;
  /** Where the marks live. The span is the passage; see passage.ts's own header. */
  readonly editorHost: HTMLElement;
  readonly header: PassageHeader;
  readonly doc: () => Doc;
  readonly self: string;
  /** A row is a door down: zoom to that conversation. */
  readonly open: (thread: string) => void;
}

const GONE = "This passage is gone.";

// `replyCountLabel` MOVED to `conversation/branch.ts` (Level 3): the reply-count door under a turn
// and the count on a Level 1 row are the same sentence about the same fact, and two copies of
// "1 reply" / "3 replies" is how the two levels start disagreeing about the plural.

export const mountPassagePage = (opts: PassagePageOptions): PassagePage => {
  const doc = opts.host.ownerDocument;
  let passage: string | null = null;
  let currentTrail: readonly string[] = [];
  const listeners: { readonly node: HTMLElement; readonly fn: () => void }[] = [];

  const clearRows = (): void => {
    for (const { node, fn } of listeners.splice(0)) node.removeEventListener("click", fn);
  };

  const buildRow = (row: PassageRow): HTMLElement => {
    // A REAL BUTTON, because a row IS a door and a door must be operable by a keyboard -- which is
    // the only keyboard route to a conversation the passage-door slice left standing (plan F1).
    // The same argument now applies one level down: `conversation/view.ts`'s reply-count row is a
    // button for exactly this reason, and `fence.test.ts` pins that it carries the handle it opens.
    const node = doc.createElement("button");
    node.type = "button";
    node.className = "zoom-passage-row";
    node.dataset["thread"] = row.handle;

    const kind = discKindFor(row.author, opts.self);
    const disc = doc.createElement("span");
    disc.className = `zoom-disc zoom-disc-${kind}`;
    // The SAME segment `displayFormOf` picks, per spec §5 -- not `initialOf`, which derives from
    // the LAST segment and would print "C" beside the name "advisor".
    disc.textContent = (displayFormOf(row.author)[0] ?? "?").toUpperCase();
    disc.title = row.author;
    disc.setAttribute("aria-label", kind === "you" ? `You, ${row.author}` : row.author);

    const name = doc.createElement("span");
    name.className = "zoom-passage-name";
    name.textContent = displayFormOf(row.author);
    name.title = row.author;

    const line = doc.createElement("span");
    line.className = "zoom-passage-line";
    line.textContent = row.firstLine;

    const count = doc.createElement("span");
    count.className = "zoom-passage-count";
    count.textContent = replyCountLabel(row.replies);

    node.append(disc, name, line, count);

    if (row.owed) {
      // The page's one owed vocabulary: --obligation, never --identity (spec §7). Its sentence is
      // its accessible name, never printed -- the same treatment the top bar's state dot gets.
      const dot = doc.createElement("span");
      dot.className = "zoom-passage-owed";
      dot.setAttribute("aria-label", "waiting on you");
      dot.title = "waiting on you";
      node.append(dot);
    }

    const fn = (): void => opts.open(row.handle);
    node.addEventListener("click", fn);
    listeners.push({ node, fn });
    return node;
  };

  const paint = (): void => {
    // THE GUARD C1 EARNED (conversation/mount.ts's `hide()`). `refresh()` is wired to `onCommit`
    // and fires on every commit for the life of the page; without this it would re-read the doc
    // and re-render into a hidden element forever after a reader opened a passage once.
    if (passage === null) return;
    const live = opts.doc();
    const threads = conversationsOnPassage(opts.editorHost, live, passage);
    const first = threads[0];
    if (first === undefined) {
      currentTrail = [];
      opts.header.render(null);
      clearRows();
      const gone = doc.createElement("p");
      gone.className = "zoom-passage-gone";
      gone.textContent = GONE;
      opts.host.replaceChildren(gone);
      return;
    }
    const context = contextOf(first, live);
    currentTrail = [crumbLabelOf(context.passage)];
    opts.header.render(context);
    clearRows();
    opts.host.replaceChildren(...passageRowsOf(threads, live, opts.self).map(buildRow));
  };

  return {
    show: (next) => {
      passage = next;
      opts.host.hidden = false;
      paint();
    },
    hide: () => {
      opts.host.hidden = true;
      opts.header.render(null);
      passage = null;
      currentTrail = [];
      clearRows();
    },
    refresh: () => paint(),
    trail: () => currentTrail,
    destroy: () => {
      passage = null;
      currentTrail = [];
      clearRows();
      opts.header.render(null);
      opts.host.replaceChildren();
    },
  };
};
