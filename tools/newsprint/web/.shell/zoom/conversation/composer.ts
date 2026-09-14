// A reply draft with the shared, format-bounded selection toolbar and a typed @ menu.
import type { Editor } from "@zettel/editor";
import { createAllocator, inlineObject, spliceAt, type Allocator, type Doc } from "@zettel/model";
import { buildReplyRich, parseMentions, seatsInDoc } from "@zettel/marginalia";
import { attachFloatingToolbar } from "../../../floating-toolbar.tsx";
import { handleMarkdownKeydown } from "../../../input-rules-wiring.ts";
import { keysFor, matchShortcut, shortcutFor, shortcutTooltip } from "../../../shortcuts.ts";
import { REPLY_FEATURES, registerSurface } from "../../../surfaces.ts";
import { createReplyEditor } from "../../../reply-editor.ts";
import type { MentionableSeat } from "../../../mention-menu.ts";
import { blocksFromDraft, draftIsEmpty, linkableSeats, mentionVocabulary } from "./compose.ts";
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
  /**
   * WHAT THIS FIELD ANSWERS, AND NOTHING ABOUT WHAT IS OWED.
   *
   * Was `setThread(target, doc, timeOf)` -- the extra two arguments existed solely to feed the
   * "● waiting on you" label this row used to carry at its right-hand end. That label moved to
   * `conversation/foot.ts` (board 2B8-0), on the row that also carries Resolve, so the composer
   * no longer reads the Doc at all outside `send()`. Keeping the parameters and ignoring them
   * would say the field still derives something from the record, which it does not.
   */
  setThread(target: ComposerTarget | null): void;
  /**
   * The seats the `@` menu may offer. Recomputed from the roster on every presence change. The
   * third half, `granted`, is what the RECORD says may write here (2026-09-14) -- a granted seat is
   * mentionable before it has spoken, exactly as the doors already accept it.
   */
  setPresent(roster: readonly string[], working: readonly string[], granted?: readonly string[]): void;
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
  // The field and send hint share the paper-soft box; the owed label lives in the foot.
  const box = doc.createElement("div");
  box.className = "zoom-composer-box";
  const field = doc.createElement("div");
  field.className = "zoom-composer-input";
  field.setAttribute("aria-label", "Reply to this conversation");
  // A contenteditable has no `placeholder`, so the resting sentence is CSS content keyed off an
  // attribute this file maintains -- see `paintEmpty`.
  field.dataset["placeholder"] = "Reply…";
  const hint = doc.createElement("span");
  hint.className = "zoom-composer-hint";
  hint.textContent = keysFor("send");
  const sendButton = doc.createElement("button");
  sendButton.type = "button";
  sendButton.className = "zoom-composer-send zoom-action";
  sendButton.textContent = "Send";
  sendButton.title = shortcutTooltip("send", "Send reply");
  sendButton.setAttribute("aria-keyshortcuts", shortcutFor("send").ariaKeyShortcuts);
  const actions = doc.createElement("div");
  actions.className = "zoom-composer-actions";
  actions.append(hint, sendButton);
  box.append(field, actions);
  row.append(box);
  host.append(row);
  host.hidden = true;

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

  // Draft typing and structural commands share a clock, including across restored drafts.
  const draftAlloc = createAllocator(crypto.randomUUID(), 1);
  let draft = createReplyEditor(field, undefined, draftAlloc);
  const surface = registerSurface({ host: field, editor: () => draft, features: REPLY_FEATURES });
  const detachToolbar = attachFloatingToolbar({
    host: field,
    editor: () => draft,
    getSelection: () => draft.selectionOffsets(),
    features: REPLY_FEATURES,
    surfaceId: surface.id,
    alloc: draftAlloc,
    gap: 4,
  });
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
  let granted: readonly string[] = [];
  const seatsFor = (): readonly MentionableSeat[] => {
    const ed = opts.editor();
    // `seatsInDoc` walks the whole record and is a COLD call by design (its own doc comment). It
    // runs here on a keystroke inside an `@` token and nowhere else -- not on every keystroke.
    return mentionVocabulary({ roster, working, authors: ed === null ? [] : seatsInDoc(ed.doc), granted, self: opts.self });
  };

  const menu: MentionMenu = mountMentionMenu({
    anchor: box,
    field,
    seats: seatsFor,
    pick: (at, seat) => {
      // Complete through the same parser as a typed token. afterInput turns the finished
      // token into the draft's one-position mention, preserving the full seat for sending.
      const head = headBeforeCaret(field);
      if (head === null) return;
      // Select back over the partial token, then type the whole one over it: one undo unit, and no
      // splice arithmetic of our own against a document the editor owns.
      if (!selectBack(field, head.length - at)) return;
      draft.type(`@${seat} `);
      afterInput(true);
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
    const blocks = blocksFromDraft(draft.doc, []);
    sendButton.disabled = draftIsEmpty(blocks);
    field.dataset["empty"] = String(blocks.length === 1 && blocks[0]!.kind === "paragraph"
      && blocks[0]!.text === "" && draftIsEmpty(blocks));
  };

  const afterInput = (complete = false): void => {
    // Commit a completed token to the draft's existing mention representation. The shared
    // parser still decides what is a mention; the editor keeps it one undoable position.
    const head = headBeforeCaret(field);
    const token = head?.match(/(?:^|[^\p{L}\p{N}])(@[\w/-]+)(\s)$/u)?.[1];
    const selection = draft.selectionOffsets();
    if (complete && !draft.isComposing() && token !== undefined && selection !== null && selection.from === selection.to) {
      const seat = parseMentions([{ text: token, spans: [] }], seatsFor().map(row => row.seat))[0]?.objects?.[0]?.seat;
      if (seat !== undefined) {
        const from = selection.to - token.length - 1;
        draft.dispatchRoot(spliceAt(draft.doc, from, token.length,
          [inlineObject(draftAlloc.alloc(1)[0]!, "mention", { seat })], undefined, undefined, draftAlloc.alloc(1)[0]!),
          { select: { lo: from + 2, hi: from + 2 } });
      }
    }
    paintEmpty();
    menu.refresh();
  };

  // ---- sending ------------------------------------------------------------------------------

  const send = (): void => {
    const ed = opts.editor();
    if (ed === null || target === null || draft.isComposing()) return;
    let blocks;
    try {
      // Existing draft chips retain their full seat; the record's seats let the shared parser
      // recognize any remaining typed tokens. The durable builder still owns the write.
      blocks = blocksFromDraft(draft.doc, linkableSeats(seatsInDoc(ed.doc), granted));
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
      field.focus();
      opts.onSent?.();
    } catch (error) {
      opts.onRefusal(error instanceof Error ? error.message : String(error));
    }
  };

  sendButton.addEventListener("click", send);

  /** Tear the draft editor down and build a fresh one, optionally over a stored draft Doc. */
  const reseed = (seed: Doc | undefined): void => {
    draft.destroy();
    field.replaceChildren();
    draft = createReplyEditor(field, seed, draftAlloc);
    paintEmpty();
  };

  // ---- keys ---------------------------------------------------------------------------------

  // Mention completion gets Enter first; the send chord precedes Markdown input rules.
  const onKeyDown = (event: KeyboardEvent): void => {
    if (menu.handleKey(event)) return;
    if (event.isComposing || draft.isComposing()) return;
    if (matchShortcut("send", event)) {
      event.preventDefault();
      send();
      return;
    }
    if (!event.defaultPrevented && handleMarkdownKeydown(event, {
      editor: () => draft, alloc: draftAlloc, composing: () => draft.isComposing(), features: REPLY_FEATURES,
    })) return;
    if (event.key === "Escape" && !event.defaultPrevented && !event.isComposing) {
      event.preventDefault();
      field.blur();
    }
  };
  field.addEventListener("keydown", onKeyDown);
  // Read the draft after the editor has applied the key.
  const onKeyUp = (): void => { afterInput(); };
  field.addEventListener("keyup", onKeyUp);
  const onInput = (): void => { afterInput(true); };
  field.addEventListener("input", onInput);
  const onBlurOut = (event: FocusEvent): void => {
    // The mention menu closes when focus leaves the composer.
    if (event.relatedTarget instanceof Node && row.contains(event.relatedTarget)) return;
    menu.close();
  };
  row.addEventListener("focusout", onBlurOut);

  paintEmpty();

  // A native rename reloads the page. Unsent replies live only here, including drafts hidden
  // under other branch targets, so veto that departure before the host stops or a folder moves.
  const beforeRename = (event: Event): void => {
    const hidden = [...drafts].filter(([key]) => target === null || key !== keyOf(target)).map(([, doc]) => doc);
    if (draft.isComposing() || [draft.doc, ...hidden].some((doc) => !draftIsEmpty(blocksFromDraft(doc, [])))) event.preventDefault();
  };
  host.ownerDocument.defaultView?.addEventListener("colophon:prepare-rename", beforeRename);
  return {
    setThread: (next) => {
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
    },
    setPresent: (nextRoster, nextWorking, nextGranted = []) => {
      roster = nextRoster;
      working = nextWorking;
      granted = nextGranted;
    },
    focus: () => { field.focus(); },
    insertText: (typed) => {
      field.focus();
      draft.type(typed);
      afterInput(true);
    },
    destroy: () => {
      host.ownerDocument.defaultView?.removeEventListener("colophon:prepare-rename", beforeRename);
      field.removeEventListener("keydown", onKeyDown);
      field.removeEventListener("keyup", onKeyUp);
      field.removeEventListener("input", onInput);
      row.removeEventListener("focusout", onBlurOut);
      menu.destroy();
      detachToolbar();
      surface.unregister();
      draft.destroy();
      host.replaceChildren();
    },
  };
};
