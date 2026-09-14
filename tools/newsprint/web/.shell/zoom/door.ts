// The passage door: a small raised sheet floating just above a discussed passage.
//
// RULED 2026-09-09 (passage-door design §3A, board 276-0). The door used to be a 7px dot painted
// by `#editor .zthread[data-door]::after`, INSIDE the line. Three separate defects turned out to
// be one defect:
//
//   - it could not be found -- a 7px target competing with an underline running eight lines;
//   - it wrapped onto its own line whenever a mark ended flush against the measure, and no CSS
//     rule fixes that (three candidates were measured in Chromium; §3's table records all three);
//   - it needed `Cmd/Ctrl+Enter`, because a pseudo-element is not focusable, not tabbable and not
//     activatable by a key.
//
// Every one of those is a consequence of putting a control inside prose. So the control leaves the
// prose: a real, focusable element, positioned against the mark's first client rect.
//
// IT LIVES OUTSIDE `#editor`, AND THAT IS NOT A PREFERENCE. `packages/view-dom/src/reconcile.ts`'s
// `partitionChildren` pushes every element inside a block's inline content that carries no
// `data-z`/`data-z-shadow`/`data-z-island`/`data-z-card-part` onto `staleInlineNodes` and removes
// it, harvesting its text into the block on the way past. A node-based door inside the text would
// be destroyed on the next reconcile of that block -- and, because of view-dom's reference-skip
// fast path, would SURVIVE on quiet paragraphs and vanish on edited ones. So this is a sibling of
// `#editor` on `document.body`, `position: fixed`, exactly as `select.ts`'s selection float is.
//
// Link previews and the passage door share one surface: select.ts supplies an inline host while
// previewing a link, and suppresses the door while its URL is being edited. Ordinary passages
// retain their standalone door, disjoint from the range-formatting toolbar.
//
// IT TAKES NO ESCAPE LISTENER, DELIBERATELY. See `mountPassageDoor`'s own note.

import type { Doc } from "@zettel/model";
import type { Thread } from "@zettel/marginalia";
import { selectorFor, THREAD_CLASS } from "../../thread-class.ts";
import { anchorHandles, destinationFor, openConversationsOf } from "./marks.ts";
import { passageRowsOf, type PassageRow } from "./passage.ts";
// MERGE NOTE (2026-09-09): `replyCountLabel` was in `passage-page.ts` when this file was written.
// `cc/zoom-branches` moved it to `conversation/branch.ts` so Level 1's rows and Level 3's own
// reply-count door could share one sentence; the door is the third caller and reads it there.
import { replyCountLabel } from "./conversation/branch.ts";
import { displayFormOf } from "./conversation/view.ts";
import { discKindFor } from "./topbar.ts";
import type { ConversationLevel, PassageLevel } from "./levels.ts";

/** The door never touches the viewport's own edge. Same margin `floating-toolbar.tsx` keeps. */
const EDGE = 8;

export interface DoorPlacement { readonly left: number; readonly top: number }

/**
 * Where the door's own box goes, in viewport coordinates.
 *
 * LEFT-ALIGNED TO WHERE THE MARK BEGINS (§3A), not centred on it -- which is the one way this
 * differs from `placeToolbar`, and the reason that function is not reused. A selection float
 * points at a range the reader just swept, so its centre is the natural anchor; a door belongs to
 * a passage, and a passage begins at its first character.
 *
 * `top` PUTS THE BOX'S BOTTOM EDGE ON THE MARK'S TOP EDGE, with no gap at all. The visible gap is
 * the door's own transparent `padding-bottom` (zoom.css), so the box the pointer must cross to
 * reach the sheet is CONTIGUOUS with the mark it was raised from. A real gap here would be a
 * hover trap: `pointerover` on the paragraph between them would lower the door before the pointer
 * arrived, and the door would be unreachable by mouse for exactly the readers who found it by
 * hovering.
 *
 * Clamped, never flipped below. A mark scrolled under the sticky top bar has its door clamped to
 * the viewport edge rather than jumping to the far side of the passage -- the door outranks the
 * bar in the stack, and a door that changes sides is a door the eye has to hunt for twice.
 */
export const placeDoor = (
  mark: { readonly left: number; readonly top: number },
  size: { readonly width: number; readonly height: number },
  viewport: { readonly width: number; readonly height: number },
): DoorPlacement => ({
  left: Math.min(Math.max(mark.left, EDGE), Math.max(EDGE, viewport.width - size.width - EDGE)),
  top: Math.max(EDGE, mark.top - size.height),
});

/** What the door says, derived from the record. `null` when there is nothing to open. */
export interface DoorModel {
  /** The conversations behind the door, in `readThreads` order. Never empty. */
  readonly rows: readonly PassageRow[];
  /** True when at least one of them is waiting on this seat (§3A: "the obligation dot"). */
  readonly owed: boolean;
}

/**
 * The door's content, from the handles the span itself carries.
 *
 * READ OFF THE SPAN, NOT RE-DERIVED FROM THE RECORD, and that is load-bearing. `passage.ts`'s
 * `conversationsOnPassage` unions the handles across every fragment carrying a passage handle,
 * which is right for Level 1 -- but a nested mark makes it disagree with the door's own routing:
 * on the Insulin shape the last fragment carries only the covering thread, so `destinationFor`
 * opens that ONE conversation while the union counts two. A door that said "2 conversations" and
 * then landed on one would be exactly the defect §1 opens with, wearing the opposite face. So the
 * label and the destination read the same set: the open threads on THIS span.
 */
export const doorModelOf = (
  doc: Doc,
  handles: readonly string[],
  self: string,
): DoorModel | null => {
  const wanted = new Set(handles);
  const threads: readonly Thread[] = openConversationsOf(doc).filter((t) => wanted.has(t.handle));
  if (threads.length === 0) return null;
  const rows = passageRowsOf(threads, doc, self);
  return { rows, owed: rows.some((row) => row.owed) };
};

/**
 * The sentence on the door.
 *
 * `archivist · 3 replies ›` for one conversation, `2 conversations ›` for several (§3A). The
 * chevron is appended by the caller as its own element so it can be dimmed; this is the words.
 *
 * A conversation nobody has answered has no count to print -- `replyCountLabel` returns "" at
 * zero -- so the separator goes with it rather than leaving a dangling middot.
 */
export const doorLabelOf = (model: DoorModel): string => {
  if (model.rows.length !== 1) return `${model.rows.length} conversations`;
  const row = model.rows[0]!;
  const name = displayFormOf(row.author);
  const replies = replyCountLabel(row.replies);
  if (name === "") return replies === "" ? "1 conversation" : replies;
  return replies === "" ? name : `${name} · ${replies}`;
};

export interface PassageDoor {
  /** A link owns the shared surface; a null host suppresses the row during URL editing. */
  setLinkContext(link: HTMLAnchorElement | null, host: HTMLElement | null): void;
  /** Re-read the record and re-place the door. Wired to the editor's commit subscription. */
  refresh(): void;
  /** Visible for a test that must know the door is up without measuring a stylesheet. */
  isOpen(): boolean;
  destroy(): void;
}

export interface PassageDoorOptions {
  readonly combineLinks?: boolean;
  readonly editorHost: HTMLElement;
  readonly doc: () => Doc;
  /** This seat, for the disc's "you" dress and the owed dot. */
  readonly self: string;
  readonly go: (level: PassageLevel | ConversationLevel) => void;
}

/** Every mark fragment covering any of `handles`, in document order. */
const fragmentsFor = (editorHost: HTMLElement, handles: readonly string[]): HTMLElement[] => {
  if (handles.length === 0) return [];
  const selector = handles.map((handle) => `${selectorFor(handle)}`).join(",");
  return [...editorHost.querySelectorAll<HTMLElement>(selector)];
};

/** The open conversations carried by the fragment at `target`, or [] for anything else. */
const handlesAt = (doc: Doc, target: EventTarget | null): readonly string[] => {
  const carried = anchorHandles(target);
  if (carried.length === 0) return [];
  const live = new Set(openConversationsOf(doc).map((thread) => thread.handle));
  return carried.filter((handle) => live.has(handle));
};

const sameSet = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((handle, i) => handle === b[i]);

export const mountPassageDoor = (opts: PassageDoorOptions): PassageDoor => {
  const { editorHost } = opts;
  const page = editorHost.ownerDocument;
  const win = page.defaultView!;

  const box = page.createElement("div");
  box.className = "zoom-door";
  box.hidden = true;
  const sheet = page.createElement("button");
  sheet.type = "button";
  sheet.className = "zoom-door-sheet";
  box.append(sheet);
  page.body.append(box);

  /** The handles the door is currently raised for. Empty means the door is down. */
  let raised: readonly string[] = [];
  /** Which fragments wear `data-door-open`, so they can be un-worn without a second query. */
  let ground: HTMLElement[] = [];
  /** Set by `pointerover`; the caret wins over it, so both are kept apart. */
  let hovered: readonly string[] = [];
  let contextLink: HTMLAnchorElement | null = null;
  let contextHost: HTMLElement | null = null;

  const clearGround = (): void => {
    for (const fragment of ground) delete fragment.dataset["doorOpen"];
    ground = [];
  };

  let route = win.location.href;
  let dismissed = false;

  const lower = (): void => {
    if (box.hidden && raised.length === 0) return;
    box.hidden = true;
    if (contextHost) contextHost.hidden = true;
    raised = [];
    clearGround();
  };

  /**
   * Paint the sheet for `model`. Rebuilt rather than patched: it is at most five nodes, and a
   * patcher would have to know which of them the previous passage left behind.
   */
  const dress = (model: DoorModel, level: PassageLevel | ConversationLevel): void => {
    const parts: HTMLElement[] = [];
    if (model.rows.length === 1) {
      const row = model.rows[0]!;
      const kind = discKindFor(row.author, opts.self);
      const disc = page.createElement("span");
      disc.className = `zoom-disc zoom-disc-${kind}`;
      // The SAME segment `displayFormOf` picks, per spec §5 -- not `initialOf`, which derives
      // from the LAST segment and would print "C" beside the name "advisor".
      disc.textContent = (displayFormOf(row.author)[0] ?? "?").toUpperCase();
      disc.title = row.author;
      disc.setAttribute("aria-label", kind === "you" ? `You, ${row.author}` : row.author);
      parts.push(disc);
    }
    if (model.owed) {
      // THE ONLY OTHER OWED MARKER ON THIS PAGE (§3B). The ground says debt in `--obligation` at
      // 12%; this dot is the second half of that one sentence, not a third home for it. Its
      // sentence is its accessible name and its tooltip, never its text -- the same treatment the
      // top bar's state dot and a Level 1 row's dot both get.
      const dot = page.createElement("span");
      dot.className = "zoom-door-owed";
      dot.setAttribute("aria-label", "waiting on you");
      dot.title = "waiting on you";
      parts.push(dot);
    }
    const label = page.createElement("span");
    label.className = "zoom-door-label";
    label.textContent = contextLink ? `${model.rows.length} conversation${model.rows.length === 1 ? "" : "s"}` : doorLabelOf(model);
    parts.push(label);
    const chevron = page.createElement("span");
    chevron.className = "zoom-door-chevron";
    chevron.textContent = "›";
    // The chevron is punctuation about where the button goes, not a word in its name.
    chevron.setAttribute("aria-hidden", "true");
    parts.push(chevron);
    sheet.replaceChildren(...parts);
    // WHERE IT GOES, IN WORDS, because the sentence on the sheet does not say. §3's table is the
    // whole difference between the two destinations, and a reader on a screen reader gets it
    // from nothing else.
    sheet.setAttribute("aria-label", level.kind === "passage"
      ? `Open this passage and its ${model.rows.length} conversations`
      : `Open the conversation: ${doorLabelOf(model)}`);
  };

  /** Position the box against the first line of the passage's first fragment. */
  const position = (fragments: readonly HTMLElement[]): boolean => {
    const first = fragments[0];
    if (first === undefined) return false;
    // THE FIRST CLIENT RECT, NOT THE BOUNDING ONE. A mark broken across lines has one rect per
    // line; the bounding rect would union them and put "where the mark begins" at the left edge
    // of whichever line started furthest left, which on wrapped prose is the measure's own edge.
    const rect = [...first.getClientRects()][0];
    if (rect === undefined || (rect.width === 0 && rect.height === 0)) return false;
    const size = box.getBoundingClientRect();
    const at = placeDoor(rect, size, {
      width: win.innerWidth || 1024,
      height: win.innerHeight || 768,
    });
    box.style.left = `${at.left}px`;
    box.style.top = `${at.top}px`;
    return true;
  };

  /**
   * Raise, lower, or re-place the door for whatever the caret and the pointer currently say.
   *
   * `rebuild` is false on the cheap path (a scroll, a resize) and true when the record may have
   * changed under it. The distinction is not decoration: `openConversationsOf` walks the whole
   * record through `readThreads`, and this runs on `selectionchange`, which fires on every
   * keystroke. Re-deriving the model from history on each of those is the shape that made reading
   * quadratic once already.
   */
  const settle = (rebuild: boolean): void => {
    if (route !== win.location.href) {
      route = win.location.href;
      dismissed = true;
      hovered = [];
    }
    if (dismissed || editorHost.hidden || editorHost.inert) { lower(); return; }
    const selection = win.getSelection();
    // Ordinary passage doors yield to range formatting. A link's shared surface owns its
    // conversation row regardless of the caret; URL editing temporarily hides that row.
    if (contextLink && !contextHost) { lower(); return; }
    if (!contextLink && selection !== null && !selection.isCollapsed) { lower(); return; }
    const caret = contextLink || selection === null ? [] : handlesAt(opts.doc(), selection.anchorNode);
    const wanted = contextLink
      ? [...new Set([contextLink, ...contextLink.querySelectorAll(`.${THREAD_CLASS}`)].flatMap(node => handlesAt(opts.doc(), node)))]
      : caret.length > 0 ? caret : hovered;
    if (wanted.length === 0) { lower(); return; }

    const changed = rebuild || !sameSet(wanted, raised);
    if (changed) {
      const doc = opts.doc();
      const model = doorModelOf(doc, wanted, opts.self);
      const level = destinationFor(doc, wanted);
      if (model === null || level === null) { lower(); return; }
      dress(model, level);
    }

    const fragments = fragmentsFor(editorHost, wanted);
    box.hidden = false;
    if (contextHost) contextHost.hidden = false;
    else if (!position(fragments)) { lower(); return; }
    raised = wanted;
    if (changed) {
      clearGround();
      // THE GROUND SAYS WHICH PASSAGE THE DOOR BELONGS TO (§3B). Without it a paragraph carrying
      // two marks raises a sheet that names one of them and points at neither.
      for (const fragment of fragments) fragment.dataset["doorOpen"] = "";
      ground = fragments;
    }
  };

  const onSelectionChange = (): void => settle(false);
  const onScroll = (): void => { if (!box.hidden) settle(false); };

  /**
   * ONE POINTER HANDLER ON THE DOCUMENT, NOT enter/leave PAIRS ON TWO ELEMENTS.
   *
   * The door and the mark are different elements, so a pointer travelling from one to the other
   * fires a leave on the first before an enter on the second -- an ordering that has to be
   * arranged around with a timer, and timers in a hover transient are how a flicker becomes a
   * flake. Asking "what is under the pointer NOW" answers all three cases in one place: inside
   * the door (keep whatever is up), inside a mark (raise that passage), anywhere else (drop the
   * hover, and let the caret decide whether the door stays).
   */
  const onPointerOver = (event: Event): void => {
    const target = event.target;
    if (target instanceof Node && box.contains(target)) return;
    if (contextLink) return;
    // The link controller waits for a deliberate hover, then supplies the shared surface.
    if (opts.combineLinks && target instanceof Element && target.closest("a") && editorHost.contains(target)) {
      hovered = []; lower(); return;
    }
    const inMark = target instanceof Node
      && (target instanceof Element ? target : target.parentElement)?.closest(`.${THREAD_CLASS}`) !== null
      && editorHost.contains(target);
    hovered = inMark ? handlesAt(opts.doc(), target) : [];
    settle(false);
  };

  // A pointerdown that moved focus would collapse the caret before the click ran -- the same
  // reason `select.ts`'s buttons prevent it. Here it also matters because the caret IS one of the
  // two things holding the door up.
  sheet.addEventListener("pointerdown", (event) => {
    if (contextLink) sheet.focus({ preventScroll: true });
    event.preventDefault();
  });
  sheet.addEventListener("click", () => {
    const level = destinationFor(opts.doc(), raised);
    if (level === null) { lower(); return; }
    lower();
    opts.go(level);
  });

  /*
   * NO ESCAPE LISTENER, AND THE ABSENCE IS THE DECISION (design §3A, W9).
   *
   * This page already runs a four-party Escape handshake -- `select.ts` (document, CAPTURE), the
   * composer's textarea (bubble), `main.ts`'s level router (document, bubble), and `links.ts:315`
   * (the editor host, CAPTURE, a no-op while no completion popup is open). A fifth party is not
   * free: two of those four are on `document`, and a silent ordering bug shipped here once
   * already.
   *
   * W9 dismisses one LAYER per Escape, innermost first. A layer is something the reader is acting
   * INSIDE -- a composer holding an unsent draft, a float holding a pending command. This door
   * holds nothing: no state, no input, no pending act. It is raised by where the caret is and
   * where the pointer is, and it leaves the moment either moves, which is its own raise condition
   * inverted rather than a dismissal the reader has to ask for.
   *
   * And taking Escape would cost something real. §2 made a caret in marked text ORDINARY, so a
   * reader who has just clicked a discussed sentence is in exactly the state that raises this
   * door -- and a listener here would eat their first Escape, so climbing out of a passage would
   * take two presses in marked text and one everywhere else. A transient that steals a key from
   * the navigation it sits on top of is worse than a transient that stays up for one more mouse
   * move.
   *
   * Gated in a browser rather than argued here alone: the reading-page scene presses Escape with
   * the door up and asserts the door is STILL up and the level unchanged. Adding a listener turns
   * that red.
   */

  const interact = (): void => {
    if (!dismissed) return;
    dismissed = false;
    settle(false);
  };
  editorHost.addEventListener("pointerdown", interact);
  editorHost.addEventListener("pointermove", interact);
  editorHost.addEventListener("keydown", interact);
  page.addEventListener("selectionchange", onSelectionChange);
  page.addEventListener("pointerover", onPointerOver, true);
  win.addEventListener("scroll", onScroll, true);
  win.addEventListener("resize", onScroll);

  return {
    setLinkContext: (link, host) => {
      if (contextLink === link && contextHost === host) return;
      const wasLink = contextLink !== null;
      lower();
      contextLink = link;
      contextHost = host;
      box.classList.toggle("is-link-context", link !== null);
      (host ?? page.body).append(box);
      if (link) { dismissed = false; settle(true); }
      else if (wasLink) { hovered = []; dismissed = true; }
    },
    refresh: () => settle(true),
    isOpen: () => !box.hidden,
    destroy: () => {
      editorHost.removeEventListener("pointerdown", interact);
      editorHost.removeEventListener("pointermove", interact);
      editorHost.removeEventListener("keydown", interact);
      page.removeEventListener("selectionchange", onSelectionChange);
      page.removeEventListener("pointerover", onPointerOver, true);
      win.removeEventListener("scroll", onScroll, true);
      win.removeEventListener("resize", onScroll);
      clearGround();
      box.remove();
    },
  };
};
