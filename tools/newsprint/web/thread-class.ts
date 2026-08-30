import { parsePositionId } from "@zettel/model";

// THE IDENTITY CHANNEL. A `Decoration` is `{from, to, className}` and nothing else -- there is
// no attribute channel from a decoration through view-dom (row 12's finding, unchanged). So a
// thread's identity travels in its own class TOKEN, and the generic class carries every style
// rule.
//
// This is boring on purpose, and the record's grammar is what makes it boring: a thread handle
// is an ADR-014 position id, `${counter}.${toBase64Url(agent)}` (packages/model/src/ids.ts),
// so the alphabet is [0-9]+ "." [A-Za-z0-9_-]+. A seat's slash never survives into the handle;
// the dot is the only character hostile to CSS, and it is hostile ONLY to `.`-form selectors,
// which is why this module emits `[class~="..."]` instead. Whitespace -- the one character
// that would break word-matching -- is unrepresentable in a handle.
export const THREAD_CLASS = "zthread";
const PREFIX = `${THREAD_CLASS}-`;

// D1 (spec §5, docs/superpowers/specs/2026-07-31-m2-conversation-design.md): the OPEN thread's
// own anchor stays distinguished in the reading column, so the connection to it survives even
// once the rail itself is out of view (scrolled past, or behind the Study pane). A plain,
// generic class -- not handle-keyed like `classFor`'s output above, since at most one thread is
// ever active at a time and nothing needs to address it by identity, only by state.
export const THREAD_ACTIVE_CLASS = "zthread-active";

// Refuse rather than encode. `parsePositionId` is the record's own validator (it throws on a
// malformed token), and the whitespace check is belt-and-braces for the ONE property
// `[class~=]` depends on -- if the handle grammar ever widens, this fails loudly here rather
// than silently matching a neighbouring thread's span.
const assertUsable = (handle: string): void => {
  if (/\s/.test(handle)) throw new Error(`thread-class: handle contains whitespace, which [class~=] cannot address: ${JSON.stringify(handle)}`);
  parsePositionId(handle); // throws on a malformed handle
};

export const classFor = (handle: string): string => {
  assertUsable(handle);
  return `${THREAD_CLASS} ${PREFIX}${handle}`;
};

// Attribute-WORD matching: no CSS escaping, and never the `.379\.anVsaWFu` problem.
export const selectorFor = (handle: string): string => {
  assertUsable(handle);
  return `[class~="${PREFIX}${handle}"]`;
};

export const handleFromClassList = (list: DOMTokenList | readonly string[]): string | null => {
  const tokens = Array.isArray(list) ? list : [...(list as DOMTokenList)];
  for (const t of tokens) if (t.startsWith(PREFIX) && t.length > PREFIX.length) return t.slice(PREFIX.length);
  return null;
};

/**
 * Mark the open thread's anchor in the prose, and unmark every other.
 *
 * THIS IS NOT THE RAIL, and it moved here when the rail was deleted. It lived inside
 * `marginalia.ts` because that module painted the cards and decorated the anchors in one pass --
 * but only the cards were the rail. The anchor is IN the document, it is where a thread actually
 * lives, and the three-pane design keeps it precisely so a reader can still see which prose is
 * being discussed once the column beside it is gone.
 *
 * Clearing first and marking second, over the whole host: a decoration that only ADDED would
 * leave the previous thread lit, and two lit anchors is a lie about which one is open.
 */
export const decorateActiveAnchor = (
  editorEl: HTMLElement,
  activeHandle: string | null,
): void => {
  for (const element of editorEl.querySelectorAll(`.${THREAD_ACTIVE_CLASS}`)) {
    element.classList.remove(THREAD_ACTIVE_CLASS);
  }
  if (activeHandle === null) return;
  for (const element of editorEl.querySelectorAll(selectorFor(activeHandle))) {
    element.classList.add(THREAD_ACTIVE_CLASS);
  }
};

/**
 * Write each open thread's depth and turn onto its own anchor, and clear every stale one.
 *
 * WHY DATA ATTRIBUTES AND NOT MORE CLASS TOKENS. A `Decoration` is `{from, to, className}` --
 * the constraint this module opens with -- so a decoration cannot carry a count. The class-token
 * trick that solves identity does not solve a NUMBER: it would need one token per possible depth
 * (`zthread-n1` … `zthread-n99`) and a matching CSS rule for each. So the count arrives the same
 * way `THREAD_ACTIVE_CLASS` does: written onto the already-decorated element after the fact, from
 * state the decoration could not carry. CSS then reads it with `content: attr(...)`, which is the
 * one place CSS can render dynamic text.
 *
 * CLEAR-THEN-MARK, over the whole host, exactly as `decorateActiveAnchor` does above and for the
 * same reason: an update that only WROTE would leave a resolved thread's chip showing a depth
 * nothing has any more.
 */
export const decorateAnchorChips = (
  editorEl: HTMLElement,
  summaries: ReadonlyMap<string, {
    readonly count: number;
    readonly yourTurn: boolean;
    readonly agentShaped: boolean;
    readonly lastSpeaker: string | null;
  }>,
): void => {
  for (const element of editorEl.querySelectorAll<HTMLElement>("[data-thread-count]")) {
    delete element.dataset["threadCount"];
    delete element.dataset["threadTurn"];
    delete element.dataset["threadKind"];
  }
  for (const [handle, summary] of summaries) {
    for (const element of editorEl.querySelectorAll<HTMLElement>(selectorFor(handle))) {
      element.dataset["threadCount"] = String(summary.count);
      // NO SPEAKER, NO CLAIM. An empty thread has nobody to be waiting on and nobody to be a
      // person or an agent, so it gets its own turn value rather than borrowing "theirs" -- which
      // would say the conversation is with someone, and there is no one.
      element.dataset["threadTurn"] = summary.lastSpeaker === null
        ? "none"
        : summary.yourTurn ? "yours" : "theirs";
      if (summary.lastSpeaker === null) delete element.dataset["threadKind"];
      else element.dataset["threadKind"] = summary.agentShaped ? "agent" : "person";
    }
  }
};
