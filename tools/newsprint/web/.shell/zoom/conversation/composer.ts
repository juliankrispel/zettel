// The composer: a field you can write IN, a bar of four marks, an owed label.
//
// -------------------------------------------------------------------------------------------------
// WHY THIS IS A MOUNTED EDITOR NOW, AND WHAT THAT DID AND DID NOT REOPEN.
// -------------------------------------------------------------------------------------------------
// Z2b shipped a deliberately plain `<textarea>`, and the argument for it was good: board 1PH-0 drew
// one field and one label, and reusing `web/composer.ts` would have dragged Preact chrome and a
// grant-flow across the fence for a surface that needed neither. Board 2B8-0 draws a different
// control -- `B  I  link  @` under the field, `Enter to send` opposite -- and a textarea cannot
// hold it. Not for want of buttons: `ReplyMarkSpan` is what `buildReplyRich` writes marks from
// (`comments.ts:610`), a textarea's value is a `string`, and a string has nowhere to put a span.
// Bold in a plain field could only ever be asterisks, and asterisks in a draft are asterisks in the
// record.
//
// SO THE QUESTION WAS REUSE-OR-BUILD, AND THE ANSWER IS BOTH, SPLIT ALONG WHAT EACH PART COSTS:
//
//   REUSED, because copying it would fork arithmetic this repo cannot afford two of --
//     `reply-editor.ts`   the ONE constructor of a reply surface, and the reason is a law rather
//                         than a preference: it is where `capabilitiesFor(REPLY_FEATURES)` is
//                         passed, so a reply editor that has not been told what it may build
//                         cannot be constructed. Calling `createEditor` here would type-check,
//                         mount, and silently offer gestures `buildReplyRich` refuses at send time.
//     `reply-doc.ts`      `replyBlocksFromDoc` -- a draft Doc read through the projection into
//                         text + coalesced spans + mention objects. This is the mark vocabulary,
//                         and it is exactly the thing most easily got subtly wrong twice.
//     `mention-menu.ts`   `mentionableFrom` / `matchingMentionSeats` / `menuPlacement` -- already
//                         legitimately in this page's graph (topbar.ts:8, sidebar.ts:25).
//
//   BUILT, because reusing it would put the classic surface's furniture on this page --
//     the BAR       board 2B8-0 draws a static row inside the composer's own box. The classic
//                   equivalent is `floating-toolbar.tsx`, 752 lines of selection-anchored float:
//                   a different control, not a differently-dressed one.
//     the MENU DOM  eleven elements of plain DOM here against a Preact component that arrives only
//                   with the whole of `composer-view.tsx`. This page renders no Preact of its own.
//     the LAYOUT    `composer-layout.ts` is 329 lines of geometry written for the classic margin
//                   column. This composer's container is about to become sticky, and two owners of
//                   one element's placement is one too many -- so this file styles what is INSIDE
//                   its box and never where the box sits.
//
// `fence.test.ts` records the two names that left `FORBIDDEN` and why, and replaces the
// `reply-editor.ts` pin with its inverse: a test that REQUIRES this file to import
// `createReplyEditor`, because forbidding it was what would force a hand-rolled editor beside the
// law it exists to enforce.

import type { Editor } from "@zettel/editor";
import type { Allocator, Doc } from "@zettel/model";
import { buildReplyRich, seatsInDoc } from "@zettel/marginalia";
import { createReplyEditor } from "../../../reply-editor.ts";
import { mentionableFrom, type MentionableSeat } from "../../../mention-menu.ts";
import { blocksFromDraft, composerOwed, draftIsEmpty } from "./compose.ts";
import { headBeforeCaret, mountMentionMenu, type MentionMenu } from "./mentions.ts";

/**
 * WHAT THIS COMPOSER ANSWERS. At Level 2 that is the thread ("Reply…"); at Level 3 it is a
 * person's turn inside it, and board 22W-0 rules the field must say so: "The composer names who
 * you are answering ('Reply to archivist…') because the head is a person's turn, not a passage."
 *
 * `replyTo` is what makes the reply a BRANCH member rather than another top-level turn --
 * `buildReplyRich`'s sixth argument, which Z2b deliberately omitted because there was no level to
 * send from.
 */
export interface ComposerTarget {
  readonly thread: string;
  /** The turn being answered, or null at Level 2 where the thread itself is the target. */
  readonly replyTo: string | null;
  /** That turn's printed name ("archivist"), or null at Level 2. */
  readonly answering: string | null;
}

export interface Composer {
  setThread(target: ComposerTarget | null, doc: Doc, timeOf: (replyHandle: string) => number | undefined): void;
  /** The seats the `@` menu may offer. Recomputed from the roster on every presence change. */
  setPresent(roster: readonly string[], working: readonly string[]): void;
  /** Put the caret in the field. What a Reply door on a turn calls once it has set the target. */
  focus(): void;
  /**
   * Type into the draft, as a reader would.
   *
   * THE ONE PROGRAMMATIC DOOR INTO THE FIELD, and it exists for the same reason the classic
   * composer's does (`composer.ts:31`): the field is a mounted editor, so text arrives through the
   * editor's own commit loop or not at all. A caller that reached in and set `textContent` would
   * put characters on screen that the model never saw, and the reply would send without them.
   */
  insertText(text: string): void;
  destroy(): void;
}

export interface ComposerOptions {
  readonly host: HTMLElement;
  readonly editor: () => Editor | null;
  readonly alloc: Allocator;
  readonly self: string;
  readonly onRefusal: (reason?: string) => void;
  readonly onSent?: () => void;
}

/** The three marks the bar offers, in the order board 2B8-0 draws them. */
const MARKS = [
  { name: "bold", label: "B", title: "Bold" },
  { name: "italic", label: "I", title: "Italic" },
  { name: "link", label: "link", title: "Link" },
] as const;

/** Collapse the caret at the very end of `host`'s text. */
const caretToEnd = (host: HTMLElement): void => {
  const doc = host.ownerDocument;
  const view = doc.defaultView;
  const selection = view?.getSelection();
  if (selection === undefined || selection === null) return;
  const walker = doc.createTreeWalker(host, NodeFilter.SHOW_TEXT);
  let last: Text | null = null;
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) last = node as Text;
  const range = doc.createRange();
  if (last === null) range.selectNodeContents(host);
  else range.setStart(last, last.data.length);
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
};

export const mountComposer = (opts: ComposerOptions): Composer => {
  const { host } = opts;
  const doc = host.ownerDocument;

  const row = doc.createElement("div");
  row.className = "zoom-composer";
  // THE BOX IS AN ELEMENT OF ITS OWN, not `.zoom-composer` wearing a border. Board 2B8-0 puts the
  // owed label OUTSIDE the box and under it, so the outer element is a column of two things and
  // the paper-soft sheet is the first of them.
  const box = doc.createElement("div");
  box.className = "zoom-composer-box";
  const field = doc.createElement("div");
  field.className = "zoom-composer-input";
  field.setAttribute("aria-label", "Reply to this conversation");
  // A contenteditable has no `placeholder`, so the resting sentence is CSS content keyed off an
  // attribute this file maintains -- see `paintEmpty`.
  field.dataset["placeholder"] = "Reply…";
  const bar = doc.createElement("div");
  bar.className = "zoom-composer-bar";
  box.append(field, bar);

  const owed = doc.createElement("span");
  owed.className = "zoom-composer-owed";
  owed.hidden = true;
  row.append(box, owed);
  host.append(row);
  host.hidden = true;

  // ---- the bar ------------------------------------------------------------------------------

  const buttons = new Map<string, HTMLButtonElement>();
  const button = (className: string, label: string, title: string): HTMLButtonElement => {
    const el = doc.createElement("button");
    el.type = "button";
    el.className = className;
    el.textContent = label;
    el.title = title;
    el.setAttribute("aria-label", title);
    // WITHOUT THIS THE BUTTONS DO NOTHING VISIBLE AND EVERYTHING WRONG. A `<button>` takes focus on
    // mousedown, which collapses the selection inside the field -- so `bold()` would run against a
    // caret rather than the words the reader had selected, and the reply would come out unbolded
    // with no error anywhere. Preventing the default on mousedown is what keeps the selection.
    el.addEventListener("mousedown", (event) => { event.preventDefault(); });
    return el;
  };

  for (const mark of MARKS) {
    const el = button("zoom-composer-mark", mark.label, mark.title);
    el.dataset["mark"] = mark.name;
    buttons.set(mark.name, el);
    bar.append(el);
  }
  const mentionButton = button("zoom-composer-mark", "@", "Mention a seat");
  mentionButton.dataset["mark"] = "mention";
  bar.append(mentionButton);

  const linkField = doc.createElement("input");
  linkField.type = "url";
  linkField.className = "zoom-composer-url";
  linkField.placeholder = "https://…";
  linkField.setAttribute("aria-label", "Link address");
  linkField.hidden = true;
  bar.append(linkField);

  const spacer = doc.createElement("span");
  spacer.className = "zoom-composer-spacer";
  const hint = doc.createElement("span");
  hint.className = "zoom-composer-hint";
  hint.textContent = "Enter to send";
  bar.append(spacer, hint);

  // ---- the draft ----------------------------------------------------------------------------

  let target: ComposerTarget | null = null;
  // KEYED BY THE WHOLE TARGET, NOT BY THE THREAD. A draft written at Level 3 answers one person's
  // turn; the same thread's Level 2 field answers everybody. Keying on the thread alone would
  // carry a half-typed branch reply up a level and send it to the wrong place.
  const keyOf = (of: ComposerTarget): string => `${of.thread}\n${of.replyTo ?? ""}`;
  // A DRAFT IS A `Doc` NOW, NOT A `string`, and that is the whole difference between this composer
  // and the plain one: the marks a reader has already applied have to survive a walk up a level
  // and back, and a string cannot carry them.
  const drafts = new Map<string, Doc>();

  let draft = createReplyEditor(field);
  // Set when a stored draft is put back, consumed by the field's own `focus` handler. W9 clause 3:
  // an unsent draft "returns with the caret at the end". It CANNOT be done at restore time -- this
  // runs on a repaint, and moving a Selection into a contenteditable takes focus with it, so the
  // composer would steal the caret out of whatever the reader was actually doing. Deferring it to
  // the next focus is the honest form of the same promise.
  let caretPending = false;
  // A POINTER CANCELS IT. A reader clicking into the middle of a restored draft has just said where
  // the caret goes; jumping to the end after that would be the composer arguing with a click.
  field.addEventListener("mousedown", () => { caretPending = false; });
  field.addEventListener("focus", () => {
    if (!caretPending) return;
    caretPending = false;
    caretToEnd(field);
  });

  // ---- the @ menu ---------------------------------------------------------------------------

  let roster: readonly string[] = [];
  let working: readonly string[] = [];
  const seatsFor = (): readonly MentionableSeat[] => {
    const ed = opts.editor();
    // `seatsInDoc` walks the whole record and is a COLD call by design (its own doc comment). It
    // runs here on a keystroke inside an `@` token and nowhere else -- not on every keystroke.
    return mentionableFrom(roster, working, ed === null ? [] : seatsInDoc(ed.doc), opts.self);
  };

  const menu: MentionMenu = mountMentionMenu({
    anchor: box,
    field,
    seats: seatsFor,
    pick: (at, seat) => {
      // COMPLETED AS TEXT, NEVER AS AN OBJECT. `parseMentions` mints the structural mention at send
      // time from the typed token, and it is the only thing that ever does -- so a seat picked from
      // this list and a seat typed out in full travel the identical path into the record. A menu
      // that inserted an inline object here would be a second minting mechanism, agreeing with the
      // tokenizer right up until one of them changed.
      const head = headBeforeCaret(field);
      if (head === null) return;
      // Select back over the partial token, then type the whole one over it: one undo unit, and no
      // splice arithmetic of our own against a document the editor owns.
      if (!selectBack(field, head.length - at)) return;
      draft.type(`@${seat} `);
      afterInput();
      field.focus();
    },
  });

  /** Extend the selection backwards over `count` characters from the caret. */
  const selectBack = (host: HTMLElement, count: number): boolean => {
    const view = host.ownerDocument.defaultView;
    const selection = view?.getSelection();
    if (selection === undefined || selection === null || selection.rangeCount === 0) return false;
    const range = selection.getRangeAt(0);
    if (!host.contains(range.startContainer)) return false;
    // `modify` is how a browser walks a selection by character without this file re-deriving text
    // node boundaries. jsdom has no `modify`, which is why the browser scene is the gate for the
    // pick path and the unit tests gate the query/ranking around it.
    const modify = (selection as Selection & { modify?: (a: string, d: string, g: string) => void }).modify;
    if (typeof modify !== "function") return false;
    for (let step = 0; step < count; step++) modify.call(selection, "extend", "backward", "character");
    return true;
  };

  // ---- painting -----------------------------------------------------------------------------

  const paintEmpty = (): void => {
    field.dataset["empty"] = String(draftIsEmpty(blocksFromDraft(draft.doc, [])));
  };

  const paintMarks = (): void => {
    const marks = draft.activeMarks();
    for (const [name, el] of buttons) {
      const on = name === "link" ? marks.link !== undefined : marks[name as "bold" | "italic"] === true;
      el.dataset["on"] = String(on);
      el.setAttribute("aria-pressed", String(on));
    }
  };

  const afterInput = (): void => {
    paintEmpty();
    paintMarks();
    menu.refresh();
  };

  // ---- the link field -----------------------------------------------------------------------

  /*
   * THE SELECTION THE URL IS FOR, HELD ACROSS THE ASKING.
   *
   * FOUND BY THE GATE, NOT BY READING. `mousedown`'s preventDefault keeps the selection alive
   * while the link BUTTON is pressed -- but the URL field is a real `<input>` that must take focus
   * to be typed in, and focus leaving a contenteditable collapses its selection. So by the time
   * Enter arrives, `link(url)` has nothing to wrap: the reply sent with the words unlinked, the URL
   * silently dropped, and every other assertion in that test green. A DOM Range survives the round
   * trip; the model offsets do not, because restoring them would mean re-deriving a Range anyway.
   */
  let linkRange: Range | null = null;

  const closeLink = (): void => {
    if (linkField.hidden) return;
    linkField.hidden = true;
    linkField.value = "";
    linkRange = null;
  };

  /** Put the caret back where it was when the URL was asked for. */
  const restoreLinkRange = (): boolean => {
    const selection = doc.defaultView?.getSelection();
    if (selection === undefined || selection === null || linkRange === null) return false;
    selection.removeAllRanges();
    selection.addRange(linkRange);
    return true;
  };

  const openLink = (): void => {
    const marks = draft.activeMarks();
    // ALREADY A LINK MEANS UNLINK. One button, two directions, and the pressed state says which --
    // asking for a URL over a link that already has one would make removing one impossible.
    if (marks.link !== undefined) {
      draft.link(null);
      afterInput();
      return;
    }
    const selection = draft.activeSelection();
    // NOTHING SELECTED IS A REFUSAL, NOT A PROMPT. `link()` over a collapsed caret has no text to
    // wrap, so it would take the URL and drop it. Saying so beats swallowing it.
    if (selection === null || selection.from === selection.to) {
      opts.onRefusal("Select the words to link first.");
      return;
    }
    const live = doc.defaultView?.getSelection();
    linkRange = live === undefined || live === null || live.rangeCount === 0
      ? null
      : live.getRangeAt(0).cloneRange();
    linkField.hidden = false;
    linkField.focus();
  };

  linkField.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      const url = linkField.value.trim();
      // FOCUS FIRST, THEN RESTORE, THEN LINK -- in that order and no other. Focusing the field
      // afterwards would collapse the range this just put back.
      field.focus();
      const restored = restoreLinkRange();
      closeLink();
      if (url !== "" && restored) draft.link(url);
      else if (url !== "") opts.onRefusal("Lost the selection that link was for. Select it again.");
      afterInput();
      return;
    }
    if (event.key === "Escape") {
      // CONSUMED HERE so it dismisses the URL field and nothing else -- neither the composer's own
      // blur nor the level router sees it. Same clause as the menu's: the innermost open thing is
      // what an Escape closes.
      event.preventDefault();
      event.stopPropagation();
      closeLink();
      field.focus();
    }
  });

  for (const [name, el] of buttons) {
    el.addEventListener("click", () => {
      if (name === "link") { openLink(); return; }
      field.focus();
      if (name === "bold") draft.bold();
      else draft.italic();
      afterInput();
    });
  }

  mentionButton.addEventListener("click", () => {
    field.focus();
    // TYPES THE `@` RATHER THAN OPENING A MENU BESIDE ONE THAT ISN'T THERE. The button is a
    // shortcut to the gesture, not a second way in: what follows is the same live menu a typed `@`
    // opens, over the same token, minted at send time by the same tokenizer.
    draft.type("@");
    afterInput();
  });

  // ---- sending ------------------------------------------------------------------------------

  const send = (): void => {
    const ed = opts.editor();
    if (ed === null || target === null) return;
    let blocks;
    try {
      // SEATS AT SEND TIME COME FROM THE RECORD ALONE (`seatsInDoc`), NOT FROM `seatsFor()`. The
      // menu offers connected seats that may never have written here, and offering them is right --
      // but `parseMentions` decides what MINTS, and a token minted against a roster that has since
      // gone home would read back as a mention of a seat this record has never seen. The two sets
      // are deliberately different, and this is the one that touches the record.
      blocks = blocksFromDraft(draft.doc, seatsInDoc(ed.doc));
    } catch (error) {
      opts.onRefusal(error instanceof Error ? error.message : String(error));
      return;
    }
    if (draftIsEmpty(blocks)) return;
    try {
      // THE SIXTH ARGUMENT IS THE WHOLE OF LEVEL 3's WRITE. `buildReplyRich(doc, agent, alloc,
      // thread, paras, replyTo?)` refuses whole-write when `replyTo` names anything that is not a
      // reply boundary this thread has ever held (comments.ts:596), so a stale handle arrives as a
      // refusal in `opts.onRefusal`, never as a dangling reference in the record.
      const txn = buildReplyRich(
        ed.doc, ed.agent, opts.alloc, target.thread, blocks, target.replyTo ?? undefined,
      );
      ed.dispatchRoot(txn.ops);
      opts.onRefusal();
      drafts.delete(keyOf(target));
      reseed(undefined);
      opts.onSent?.();
    } catch (error) {
      opts.onRefusal(error instanceof Error ? error.message : String(error));
    }
  };

  /** Tear the draft editor down and build a fresh one, optionally over a stored draft Doc. */
  const reseed = (seed: Doc | undefined): void => {
    draft.destroy();
    field.replaceChildren();
    draft = seed === undefined ? createReplyEditor(field) : createReplyEditor(field, seed);
    paintEmpty();
    paintMarks();
  };

  // ---- keys ---------------------------------------------------------------------------------

  // THE ESCAPE HANDSHAKE, PRECISELY, AND THIS SLICE ADDS NO SIXTH PARTY TO IT. Escape reaches the
  // composer through the one listener below and is offered to the composer's own children first --
  // the `@` menu, then the URL field, each of which is a child of this element and neither of which
  // listens on `document`. What was true of the textarea is still true of the field:
  //
  // Against `main.ts`'s ROUTER the composer wins by tree position and nothing else is needed: the
  // router listens on `document` in the BUBBLE phase, bubbling runs target-to-root, so this
  // bubble-phase listener on the field fires first and calls `preventDefault()` before the event
  // reaches `document` -- regardless of registration order.
  //
  // Against `select.ts`'s FLOAT the composer does NOT win. That listener is on `document` in the
  // CAPTURE phase (`select.ts:212`), and capture runs root-to-target -- so `document` sees the key
  // BEFORE the field does, whatever the field has attached. It does not take it, and the reason is
  // BEHAVIOURAL, not structural: `onKeyDown` returns early unless the float was genuinely open
  // (`select.ts:198-199`), and the float cannot be open at Level 2, because it opens only on a
  // measurable selection inside the DOCUMENT editor, which is hidden above Level 0. That is an
  // invariant rather than a guarantee, so the browser gate proves it rather than assuming it.
  //
  // First Escape blurs the field (a free, lossless dismissal -- the draft stays in `drafts`
  // regardless of focus); a second Escape, with the composer no longer focused, reaches the router
  // unimpeded and climbs a level exactly as it does today.
  const onKeyDown = (event: KeyboardEvent): void => {
    if (menu.handleKey(event)) return;
    if (event.key === "Enter" && !event.shiftKey && !event.metaKey && !event.ctrlKey
      && !event.altKey && !event.isComposing) {
      event.preventDefault();
      send();
      return;
    }
    if (event.key === "Escape" && !event.defaultPrevented && !event.isComposing) {
      event.preventDefault();
      field.blur();
    }
  };
  field.addEventListener("keydown", onKeyDown);
  // AFTER the editor has applied the key, not during it: `afterInput` reads `activeMarks()` and the
  // draft's own text, and both are stale inside the keydown that is about to change them.
  const onKeyUp = (): void => { afterInput(); };
  field.addEventListener("keyup", onKeyUp);
  const onInput = (): void => { afterInput(); };
  field.addEventListener("input", onInput);
  // A CLICK MOVES THE CARET WITHOUT TYPING ANYTHING, and the bar has to follow it: clicking into a
  // bold word must light `B` up. `mouseup` rather than `click`, so a drag-selection paints as soon
  // as the drag ends.
  const onMouseUp = (): void => { paintMarks(); };
  field.addEventListener("mouseup", onMouseUp);
  const onBlurOut = (event: FocusEvent): void => {
    // Closing on focus leaving the WHOLE composer, not the field: moving focus from the field to
    // the URL input is not a dismissal.
    if (event.relatedTarget instanceof Node && row.contains(event.relatedTarget)) return;
    menu.close();
    closeLink();
  };
  row.addEventListener("focusout", onBlurOut);

  paintEmpty();
  paintMarks();

  return {
    setThread: (next, currentDoc, timeOf) => {
      const before = target === null ? null : keyOf(target);
      const after = next === null ? null : keyOf(next);
      if (after !== before) {
        // A TARGET CHANGE, NOT A PEER'S COMMIT. Every commit repaints (main.ts's onCommit chain),
        // which calls setThread with the SAME target -- only here, on an actual switch, may the
        // draft editor be torn down. Doing it on every call would destroy the field the reader is
        // typing in whenever a peer's reply lands. Compared by KEY, not by object identity: every
        // repaint builds a fresh target object with the same fields.
        if (before !== null) drafts.set(before, draft.doc);
        target = next;
        host.hidden = target === null;
        menu.close();
        closeLink();
        if (target !== null) {
          reseed(drafts.get(after!));
          caretPending = true;
        }
      } else {
        // Same target, but the ANSWERING NAME can still change under it: a retraction of the turn
        // being answered, or the very first paint after a handle-only target was built. Keeping the
        // latest object rather than the one from the previous call is what keeps the placeholder
        // and the send in step without touching the field.
        target = next;
      }
      if (target === null) return;
      // Board 22W-0: the composer names who you are answering, because the head is a person's
      // turn. At Level 2 there is no person to name and it says "Reply…" exactly as it always has.
      const label = target.answering === null ? "Reply…" : `Reply to ${target.answering}…`;
      field.dataset["placeholder"] = label;
      field.setAttribute(
        "aria-label",
        target.answering === null ? "Reply to this conversation" : `Reply to ${target.answering}`,
      );
      // Recomputed on every call, thread change or not: a peer's reply landing right now may be
      // the one that first names this seat, and the label must catch up without a refocus.
      //
      // THE REST STATE MUST NEVER SIGNAL A DRAFT EXISTS. `owed`'s visibility is driven ONLY by
      // `composerOwed` -- never by whether the field holds anything. A draft's presence is visible
      // only as the field's literal contents, never as a badge, dot, or `--obligation`-styled
      // treatment (W9 clause 3).
      // THREAD-SCOPED AT BOTH LEVELS, DELIBERATELY. `unansweredFor` reads the thread's LAST live
      // reply; there is no branch-scoped owed derivation in the record today (spec §3's "the
      // obligation dot if the branch names you" needs one and does not have one). Reading the
      // thread's fact at Level 3 is the honest available answer: it is true of the conversation
      // this branch is part of.
      const state = composerOwed(currentDoc, opts.self, target.thread, timeOf);
      owed.hidden = state === null;
      if (state !== null) {
        owed.textContent = "● waiting on you";
        owed.title = state.reason;
        owed.setAttribute("aria-label", state.reason);
      }
    },
    setPresent: (nextRoster, nextWorking) => {
      roster = nextRoster;
      working = nextWorking;
    },
    focus: () => { field.focus(); },
    insertText: (typed) => {
      field.focus();
      draft.type(typed);
      afterInput();
    },
    destroy: () => {
      field.removeEventListener("keydown", onKeyDown);
      field.removeEventListener("keyup", onKeyUp);
      field.removeEventListener("input", onInput);
      field.removeEventListener("mouseup", onMouseUp);
      row.removeEventListener("focusout", onBlurOut);
      menu.destroy();
      draft.destroy();
      host.replaceChildren();
    },
  };
};
