// THE PAGE'S ONE LINE. Row 145's ruling, widened to the whole record: when the record refuses the
// reader something, it is said in words, in the one slot the zoom shell lets float at the top of
// the page (zoom-shell spec §3: the "new" pill's slot -- "the only floating element on any page").
// W9: dismissible, and a dismissal is respected until the condition clears and returns. Ink, not
// obligation: nothing here is owed to anyone; it is the page saying what the record just did.
//
// WHY A SLOT AND NOT A NOTICE. On 2026-09-14 Julian opened a record whose only member was the
// agent that born it. The page let him type; every burst came back 403 "holds no granted key";
// `bootShell` wrote a "Not saving" notice into `#refusal` -- an element this page keeps inside
// `#zoom-boot-hosts`, `display: none` -- and set `#connection` to degraded, which the top bar
// prints as the single word "Degraded". He read it as "none of my changes seem to save (even though
// I am able to edit)". Three refusals now come through here: no grant (read-only up front), a
// refused write, a delete that did not take. One mechanism, three sentences, all in words.

/** What the line can be about. Listed in the order a reader needs to hear them. */
export type LineKind = "not-saved" | "lost-delete" | "read-only";

// A refused write outranks everything: it is a loss in progress. A lost delete is a loss that
// already happened. Read-only is a standing condition the reader can do nothing about here.
const PRIORITY: readonly LineKind[] = ["not-saved", "lost-delete", "read-only"];

/** Seats print in FULL in a grant sentence (the 2026-09-14 chip ruling): a grant names a seat. */
const namedMembers = (members: readonly string[]): string => {
  const shown = members.slice(0, 2).join(", ");
  return members.length > 2 ? `${shown}, …` : shown;
};

/** Read-only up front: the seat, that it holds no grant, and who can change that. */
export const readOnlyLine = (seat: string, members: readonly string[]): string =>
  `You can read this record, not write in it: ${seat} holds no grant here. ` +
  `A member${members.length === 0 ? "" : ` (${namedMembers(members)})`} can grant you.`;

/** A refused write: the door's own sentence, then how much is not in the record. */
export const notSavedLine = (reason: string, pending: number): string =>
  `Not saved: ${reason}. ${pending} edit${pending === 1 ? " is" : "s are"} not in the record.`;

export interface PageLine {
  /** Say this, for this reason. The highest-priority undismissed reason is what shows. */
  say(kind: LineKind, text: string): void;
  /** The condition is gone: forget its words and its dismissal, and show the next reason, if any. */
  clear(kind: LineKind): void;
  destroy(): void;
}

/**
 * Mount over the page's `#zoom-line` host: a text span and a Dismiss button, hidden until said.
 *
 * Dismissal is PER REASON: dismissing the read-only line while a refused write arrives still
 * shows the refused write. And a dismissal lives only as long as the condition: `clear` forgets
 * it, so the next open of a record you cannot write in says so again -- W9 is about not nagging
 * within a condition, not about never saying it twice.
 */
export const mountPageLine = (host: HTMLElement): PageLine => {
  const textEl = host.querySelector<HTMLElement>("#zoom-line-text") ?? host.appendChild(host.ownerDocument.createElement("span"));
  const dismissEl = host.querySelector<HTMLButtonElement>("#zoom-line-dismiss");
  const said = new Map<LineKind, string>();
  const dismissed = new Set<LineKind>();

  const paint = (): void => {
    const kind = PRIORITY.find((k) => said.has(k) && !dismissed.has(k));
    if (kind === undefined) {
      host.hidden = true;
      textEl.textContent = "";
      delete host.dataset["kind"];
      return;
    }
    host.dataset["kind"] = kind;
    textEl.textContent = said.get(kind)!;
    host.hidden = false;
  };

  const onDismiss = (): void => {
    const kind = host.dataset["kind"] as LineKind | undefined;
    if (kind !== undefined) dismissed.add(kind);
    paint();
  };
  dismissEl?.addEventListener("click", onDismiss);

  return {
    say: (kind, text) => { said.set(kind, text); paint(); },
    clear: (kind) => { said.delete(kind); dismissed.delete(kind); paint(); },
    destroy: () => {
      dismissEl?.removeEventListener("click", onDismiss);
      said.clear();
      dismissed.clear();
      paint();
    },
  };
};
