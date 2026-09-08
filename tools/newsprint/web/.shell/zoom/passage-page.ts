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
import { crumbLabelOf } from "./conversation/context.ts";
import { displayFormOf } from "./conversation/view.ts";
import { conversationsOnPassage, contextOf, passageRowsOf, type PassageRow } from "./passage.ts";
import type { PassageHeader } from "./passage-header.ts";
import { discKindFor } from "./topbar.ts";

export interface PassagePage {
  show(passage: string): void;
  hide(): void;
  refresh(): void;
  /** The passage, capped, for the crumb -- same convention as ConversationPage.label(). */
  label(): string | null;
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

/** "1 reply" / "3 replies", and nothing at all for a conversation nobody has answered. */
export const replyCountLabel = (count: number): string =>
  count === 0 ? "" : `${count} ${count === 1 ? "reply" : "replies"}`;

export const mountPassagePage = (opts: PassagePageOptions): PassagePage => {
  const doc = opts.host.ownerDocument;
  let passage: string | null = null;
  let currentLabel: string | null = null;
  const listeners: { readonly node: HTMLElement; readonly fn: () => void }[] = [];

  const clearRows = (): void => {
    for (const { node, fn } of listeners.splice(0)) node.removeEventListener("click", fn);
  };

  const buildRow = (row: PassageRow): HTMLElement => {
    // A REAL BUTTON. `fence.test.ts` pins that `conversation/view.ts` builds no button or anchor,
    // because Level 3 is unbuilt and a door onto nothing is worse than no door. This is the
    // opposite case: Level 2 exists, so a row IS a door, and it must be operable by a keyboard --
    // which is the only keyboard route to a conversation this slice leaves standing (plan F1).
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
      currentLabel = null;
      opts.header.render(null);
      clearRows();
      const gone = doc.createElement("p");
      gone.className = "zoom-passage-gone";
      gone.textContent = GONE;
      opts.host.replaceChildren(gone);
      return;
    }
    const context = contextOf(first, live);
    currentLabel = crumbLabelOf(context.passage);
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
      currentLabel = null;
      clearRows();
    },
    refresh: () => paint(),
    label: () => currentLabel,
    destroy: () => {
      passage = null;
      currentLabel = null;
      clearRows();
      opts.header.render(null);
      opts.host.replaceChildren();
    },
  };
};
