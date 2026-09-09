// The passage, pinned. One component, both levels (passage-door design §4).
//
// A PERMANENT SIBLING, NOT A CHILD OF THE TURNS. `conversation/view.ts`'s `renderConversation`
// ends in `host.replaceChildren(...)`, and `conversation/mount.ts` calls it on every `refresh()`
// -- which `main.ts` wires to `onCommit`, so on every commit, local or remote. A header living
// inside that host would be torn out and rebuilt the moment a peer replied, taking its sticky
// position with it. This is exactly why the composer is a permanent sibling too; `main.ts`'s own
// comment at the host split says so.
//
// THE CLASSES ARE Z2A'S, UNCHANGED. `.zoom-convo-head`, `.zoom-convo-passage` and
// `.zoom-convo-rule` already carry §4's numbers -- --ink on --highlight for the passage,
// --ink-muted around it, `var(--size-body)/var(--leading-body) var(--font-document)` for both --
// and three browser scenes already assert `.zoom-convo-passage` by name. Moving the element
// without renaming it is what keeps every one of those true.
//
// §4's CONTAINER NUMBERS ARE NOT APPLIED, and that is a plan finding (F3), not a miss. The board
// draws the container as a flex row with a gap between three items. Applied to prose that would
// put a gap between the dimmed lead-in, the passage and the dimmed tail: three fragments of one
// sentence, pulled apart. Z2a renders them as inline text in a block, which reads as the sentence
// it is.

import type { SentenceContext } from "./conversation/context.ts";

export interface PassageHeader {
  /** Paint the passage in its sentence. `null` hides the header entirely. */
  render(context: SentenceContext | null): void;
  destroy(): void;
}

export const mountPassageHeader = (host: HTMLElement): PassageHeader => {
  const doc = host.ownerDocument;
  host.hidden = true;

  const paint = (context: SentenceContext): void => {
    const head = doc.createElement("div");
    head.className = "zoom-convo-head";
    const before = doc.createElement("span");
    before.textContent = context.before;
    const passage = doc.createElement("mark");
    passage.className = "zoom-convo-passage";
    passage.textContent = context.passage;
    const after = doc.createElement("span");
    after.textContent = context.after;
    head.append(before, passage, after);

    // THE RULE MOVES WITH THE HEAD (§4: "a hairline rule beneath, then the turns"). Left in the
    // turns host it would scroll away under the pinned passage, leaving the header with no edge.
    const rule = doc.createElement("hr");
    rule.className = "zoom-convo-rule";

    host.replaceChildren(head, rule);
    host.hidden = false;
  };

  const clear = (): void => {
    host.hidden = true;
    host.replaceChildren();
  };

  return {
    render: (context) => {
      if (context === null) { clear(); return; }
      paint(context);
    },
    destroy: clear,
  };
};
