// A reply draft with the shared, format-bounded selection toolbar and a typed @ menu.
import type { Editor } from "@zettel/editor";
import { createAllocator, inlineObject, spliceAt, type Allocator, type Doc } from "@zettel/model";
import { buildReplyRich, buildResolve, parseMentions, seatsInDoc, unlinkedMentions } from "@zettel/marginalia";
import { attachFloatingToolbar } from "../../../floating-toolbar.tsx";
import { handleMarkdownKeydown } from "../../../input-rules-wiring.ts";
import { keysFor, matchShortcut, shortcutFor, shortcutTooltip } from "../../../shortcuts.ts";
import { REPLY_FEATURES, registerSurface } from "../../../surfaces.ts";
import { createReplyEditor } from "../../../reply-editor.ts";
import type { MentionableSeat } from "../../../mention-menu.ts";
import {
  blocksFromDraft, canResolve, draftIsEmpty, grantOffers, linkableSeats, mentionVocabulary, unlinkedKnownRefusal,
  unlinkedKnownSeats, type KnownSeat,
} from "./compose.ts";
import { mountSendMenu, type SendMenu } from "./send-menu.ts";
import { headBeforeCaret, mentionQueryIn, mountMentionMenu, type MentionMenu } from "./mentions.ts";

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
  /** The root of the flat reply thread, or null for the main conversation. */
  readonly replyTo: string | null;
  /** That turn's printed name ("archivist"), or null at Level 2. */
  readonly answering: string | null;
  readonly reference?: { readonly handle: string; readonly author: string; readonly text: string };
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
  hasUnsent(): boolean;
  showUnsent(): void;
  destroy(): void;
}

/** Which act the send path is performing: Send, or the menu's "Send and resolve". */
type SendIntent = "send" | "send-resolve";

export interface ComposerOptions {
  readonly host: HTMLElement;
  readonly editor: () => Editor | null;
  readonly alloc: Allocator;
  readonly self: string;
  readonly onRefusal: (reason?: string) => void;
  readonly onSent?: (target: ComposerTarget, before: Doc) => void;
  /** The record's founder, who may finish any conversation in it (`canResolve` in compose.ts). */
  readonly founder?: string;
  /** Fired after a resolve lands, from either act of the send menu. */
  readonly onResolved?: () => void;
  /** Open the conversation or branch containing a draft that blocked a native restart. */
  readonly onShowDraft?: (target: ComposerTarget) => void;
  readonly onClearReference?: () => void;
  /**
   * ROW 139: the seats this host has MET (introduced or hired), read when an `@` menu opens. With
   * `grant`, a known seat the record has not granted is offered as the menu's last row, "grant and
   * mention"; Send then grants under this seat before it writes. Absent, the menu offers only the
   * vocabulary, exactly as before -- and a known seat typed raw is still refused rather than
   * landing as prose (the amendment's half), since `knownSeats` alone is enough to know it.
   */
  readonly knownSeats?: () => Promise<readonly KnownSeat[]>;
  /** The page's grant door for `grantee`, under this seat. Throws the door's own sentence. */
  readonly chooseHire?: (name: string) => Promise<{ seat: string; prepare: (briefing: string) => Promise<void> } | null>;
  readonly grant?: (grantee: string) => Promise<void>;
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
  // Resolve lives HERE now, behind the caret beside Send (send-menu.ts). The foot row below keeps
  // only the sentence that says what is owed.
  const sendMenu: SendMenu = mountSendMenu({
    host: actions,
    win: doc.defaultView ?? window,
    sendAndResolve: () => send("send-resolve"),
    resolve: () => resolveNow(),
  });
  const reference = doc.createElement("div");
  reference.className = "zoom-composer-reference";
  reference.hidden = true;
  const quote = doc.createElement("span");
  const remove = doc.createElement("button");
  remove.type = "button";
  remove.textContent = "Remove";
  remove.setAttribute("aria-label", "Remove reply reference");
  remove.addEventListener("click", () => {
    if (target === null) return;
    const { reference: _, ...plain } = target;
    generation += 1;
    target = plain;
    reference.hidden = true;
    opts.onClearReference?.();
    field.focus();
  });
  reference.append(quote, remove);
  box.append(reference, field, actions);
  const refusal = doc.createElement("p");
  refusal.className = "zoom-composer-refusal";
  refusal.setAttribute("role", "alert");
  refusal.hidden = true;
  const reportRefusal = (reason?: string): void => {
    refusal.textContent = reason ?? "";
    refusal.hidden = reason === undefined;
    opts.onRefusal(reason);
  };
  row.append(box, refusal);
  host.append(row);
  host.hidden = true;

  // ---- the draft ----------------------------------------------------------------------------

  let target: ComposerTarget | null = null;
  let requestedReference: string | undefined;
  // KEYED BY THE WHOLE TARGET, NOT BY THE THREAD. A draft written at Level 3 answers one person's
  // turn; the same thread's Level 2 field answers everybody. Keying on the thread alone would
  // carry a half-typed branch reply up a level and send it to the wrong place.
  const keyOf = (of: ComposerTarget): string => `${of.thread}\n${of.replyTo ?? ""}`;
  // A DRAFT IS A `Doc` NOW, NOT A `string`, and that is the whole difference between this composer
  // and the plain one: the marks a reader has already applied have to survive a walk up a level
  // and back, and a string cannot carry them.
  const drafts = new Map<string, { target: ComposerTarget; doc: Doc }>();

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
  // ROW 139. `known` is who this host has met, read once per target when an `@` menu first opens
  // (on demand, never on a timer); `pendingGrants` are the names picked from a "grant and
  // mention" row -- text until Send grants them, so a chip never claims a grant the record lacks.
  let known: readonly KnownSeat[] = [];
  let knownStale = true;
  let knownRead: Promise<boolean> | null = null;
  let knownFailed = false;
  const pendingGrants = new Set<string>();
  const pendingHires = new Map<string, (briefing: string) => Promise<void>>();
  let sending = false;
  let generation = 0;
  const vocabularyFor = (): readonly MentionableSeat[] => {
    const ed = opts.editor();
    // `seatsInDoc` walks the whole record and is a COLD call by design (its own doc comment). It
    // runs here on a keystroke inside an `@` token and nowhere else -- not on every keystroke.
    return mentionVocabulary({ roster, working, authors: ed === null ? [] : seatsInDoc(ed.doc), granted, self: opts.self });
  };
  // What the MENU offers: the vocabulary, then the grant rows -- only when this page can grant.
  const seatsFor = (): readonly MentionableSeat[] => {
    const vocabulary = vocabularyFor();
    return opts.grant === undefined ? vocabulary : [...vocabulary, ...grantOffers(known, vocabulary, opts.self)];
  };
  const learnKnown = (retry = false): Promise<boolean> => {
    if (!knownStale || opts.knownSeats === undefined) return Promise.resolve(true);
    if (knownRead !== null) return knownRead;
    if (knownFailed && !retry) return Promise.resolve(false);
    knownFailed = false;
    const read = opts.knownSeats().then((seats) => {
      if (knownRead !== read) return false;
      known = seats; knownStale = false;
      return true;
    }, () => {
      if (knownRead === read) knownFailed = true;
      return false;
    }).finally(() => {
      if (knownRead !== read) return;
      knownRead = null;
      if (doc.activeElement === field && !draft.isComposing()) menu.refresh();
    });
    knownRead = read;
    return read;
  };

  const menu: MentionMenu = mountMentionMenu({
    anchor: box,
    field,
    seats: seatsFor,
    lookup: () => knownRead !== null ? "loading" : knownFailed ? "failed" : null,
    canHire: name => name !== opts.self && !known.some(row => row.seat.split("/")[0] === name),
    ...(opts.chooseHire === undefined ? {} : { hire: (at: number, name: string) => {
      const head = headBeforeCaret(field), range = doc.defaultView?.getSelection()?.getRangeAt(0).cloneRange();
      if (head === null || range === undefined || sending) return;
      const snapshot = draft.doc, currentGeneration = generation;
      setSending(true);
      void opts.chooseHire!(name).then(plan => {
        if (plan === null || generation !== currentGeneration || draft.doc !== snapshot) return;
        const selection = doc.defaultView!.getSelection()!;
        field.focus(); selection.removeAllRanges(); selection.addRange(range);
        if (!selectBack(field, head.length - at)) return;
        pendingHires.set(plan.seat, plan.prepare);
        draft.type(`@${plan.seat} `); afterInput(true);
      }).catch(error => reportRefusal(error instanceof Error ? error.message : String(error)))
        .finally(() => { setSending(false); });
    } }),
    pick: (at, seat, grant) => {
      // A GRANT ROW KEEPS THE NAME AS TEXT (row 139): the chip appears only once the grant is in the
      // record, which Send performs first. `afterInput` below links against the vocabulary alone,
      // so the completed token stays characters until then.
      if (grant) pendingGrants.add(seat);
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
    // node boundaries. jsdom has no `modify`; there the walk below does the same thing over the
    // host's text nodes, so the pick path is gated in the unit tests as well as the browser scene.
    const modify = (selection as Selection & { modify?: (a: string, d: string, g: string) => void }).modify;
    if (typeof modify === "function") {
      for (let step = 0; step < count; step++) modify.call(selection, "extend", "backward", "character");
      return true;
    }
    const doc = host.ownerDocument;
    const nodes: Text[] = [];
    const walker = doc.createTreeWalker(host, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) nodes.push(node as Text);
    let index = range.startContainer.nodeType === Node.TEXT_NODE
      ? nodes.indexOf(range.startContainer as Text)
      : nodes.length - 1;
    if (index < 0) return false;
    let offset = range.startContainer.nodeType === Node.TEXT_NODE ? range.startOffset : (nodes[index]?.data.length ?? 0);
    let left = count;
    while (left > 0) {
      if (offset >= left) { offset -= left; left = 0; break; }
      left -= offset;
      if (index === 0) return false;
      index -= 1;
      offset = nodes[index]!.data.length;
    }
    const extended = doc.createRange();
    extended.setStart(nodes[index]!, offset);
    extended.setEnd(range.endContainer, range.endOffset);
    selection.removeAllRanges();
    selection.addRange(extended);
    return true;
  };

  // ---- painting -----------------------------------------------------------------------------

  // WHO MAY RESOLVE, READ ONCE PER DOCUMENT. `canResolve` walks every thread in the record, and
  // `paintEmpty` runs on every keystroke -- that product is the quadratic-reading class that cost
  // ~100ms a keystroke here once before. A Doc is immutable, so its identity plus the thread is a
  // sound cache key: a peer's commit mints a new Doc and the answer is recomputed then.
  let resolveMemo: { doc: Doc; thread: string; value: boolean } | null = null;
  const mayResolve = (): boolean => {
    const ed = opts.editor();
    if (ed === null || target === null) return false;
    if (resolveMemo === null || resolveMemo.doc !== ed.doc || resolveMemo.thread !== target.thread) {
      resolveMemo = { doc: ed.doc, thread: target.thread, value: canResolve(ed.doc, target.thread, opts.self, opts.founder) };
    }
    return resolveMemo.value;
  };

  const paintEmpty = (): void => {
    const blocks = blocksFromDraft(draft.doc, []);
    sendButton.disabled = sending || draftIsEmpty(blocks);
    sendMenu.render({ offered: !sending && mayResolve(), hasDraft: !draftIsEmpty(blocks) });
    field.dataset["empty"] = String(blocks.length === 1 && blocks[0]!.kind === "paragraph"
      && blocks[0]!.text === "" && draftIsEmpty(blocks));
  };

  const setSending = (value: boolean): void => {
    sending = value; sendButton.textContent = value ? "Preparing…" : "Send"; paintEmpty();
  };

  const afterInput = (complete = false): void => {
    if (draft.isComposing()) { menu.close(); return; }
    // Commit a completed token to the draft's existing mention representation. The shared
    // parser still decides what is a mention; the editor keeps it one undoable position.
    const head = headBeforeCaret(field);
    const token = head?.match(/(?:^|[^\p{L}\p{N}])(@[\w/-]+)(\s)$/u)?.[1];
    const selection = draft.selectionOffsets();
    if (complete && !draft.isComposing() && token !== undefined && selection !== null && selection.from === selection.to) {
      const seat = parseMentions([{ text: token, spans: [] }], vocabularyFor().map(row => row.seat))[0]?.objects?.[0]?.seat;
      if (seat !== undefined) {
        const from = selection.to - token.length - 1;
        draft.dispatchRoot(spliceAt(draft.doc, from, token.length,
          [inlineObject(draftAlloc.alloc(1)[0]!, "mention", { seat })], undefined, undefined, draftAlloc.alloc(1)[0]!),
          { select: { lo: from + 2, hi: from + 2 } });
      }
    }
    paintEmpty();
    // The first `@` of a target reads who the host has met; the menu repaints when that lands.
    if (head !== null && mentionQueryIn(head) !== null) void learnKnown();
    menu.refresh();
  };

  // ---- sending ------------------------------------------------------------------------------

  /** The draft's prose, chips excluded -- what a raw `@name` still reads as. */
  const draftText = (): string => blocksFromDraft(draft.doc, []).map((block) => block.text).join("\n");

  /** Finish the conversation with no reply of its own. */
  const resolveNow = (): void => {
    const ed = opts.editor();
    if (ed === null || target === null || sending) return;
    if (!mayResolve()) return;
    try {
      ed.dispatchRoot(buildResolve(ed.doc, ed.agent, opts.alloc, target.thread).ops);
      reportRefusal();
      paintEmpty();
      opts.onResolved?.();
    } catch (error) {
      reportRefusal(error instanceof Error ? error.message : String(error));
    }
  };

  const send = (intent: SendIntent = "send"): void => {
    const ed = opts.editor();
    if (ed === null || target === null || draft.isComposing() || sending) return;
    menu.close();
    sendMenu.close();
    // A draft that names anyone decides against who the host has MET, so the refusal half below
    // cannot depend on a menu having opened at the caret: read once, then proceed. A draft naming
    // nobody sends synchronously, exactly as before.
    const snapshot = draft.doc, currentGeneration = generation;
    const linkable = new Set([...linkableSeats(seatsInDoc(ed.doc), granted, roster, working), ...pendingGrants, ...pendingHires.keys()]);
    const unresolved = [...draftText().matchAll(/(?:^|[^\p{L}\p{N}])@([\w/-]+)/gu)].some(match => !linkable.has(match[1]!));
    if (knownStale && opts.knownSeats !== undefined && unresolved) {
      setSending(true);
      void learnKnown(true).then(loaded => {
        setSending(false);
        if (generation !== currentGeneration || draft.doc !== snapshot) return;
        if (loaded) decideAndSend(intent);
        else reportRefusal("Couldn’t load people. Your reply hasn’t been sent. Try Send again.");
      });
      return;
    }
    decideAndSend(intent);
  };

  const decideAndSend = (intent: SendIntent): void => {
    const ed = opts.editor();
    if (ed === null || target === null || draft.isComposing() || sending) return;
    const linkable = linkableSeats(seatsInDoc(ed.doc), granted, roster, working);
    const text = draftText();
    // ROW 139. The names picked from a grant row that are still in the draft are granted first;
    // a known name typed raw and left unlinked refuses the send -- absence refuses, it never
    // substitutes prose for a mention that would wake nobody.
    const pending = unlinkedMentions(text, [...pendingGrants], []);
    const hires = unlinkedMentions(text, [...pendingHires.keys()], []);
    const unlinked = unlinkedKnownSeats(text, known.map((entry) => entry.seat), linkable, [...pending, ...hires]);
    if (unlinked.length > 0) {
      reportRefusal(unlinkedKnownRefusal(unlinked));
      return;
    }
    if (hires.length === 0 && (pending.length === 0 || opts.grant === undefined)) {
      write(ed, linkable, intent);
      return;
    }
    const grant = opts.grant;
    const snapshot = draft.doc, currentGeneration = generation;
    const unchanged = () => draft.doc === snapshot && generation === currentGeneration;
    setSending(true);
    void (async () => {
      try {
        // GRANT BEFORE REPLY, NEVER A HALF: a refused grant refuses the whole send with the door's
        // sentence and writes nothing; the draft stays for another try.
        for (const seat of hires) {
          await pendingHires.get(seat)!(text);
          if (!unchanged()) { reportRefusal("Agent prepared. Review your draft before sending."); return; }
          pendingHires.delete(seat);
          granted = [...new Set([...granted, seat])];
        }
        for (const grantee of pending) {
          await grant?.(grantee);
          if (!unchanged()) return;
        }
      } catch (error) {
        reportRefusal(error instanceof Error ? error.message : String(error));
        return;
      } finally { setSending(false); }
      if (!unchanged()) return;
      granted = [...new Set([...granted, ...pending])];
      for (const grantee of pending) pendingGrants.delete(grantee);
      const now = opts.editor();
      if (now === null || target === null) return;
      write(now, linkableSeats(seatsInDoc(now.doc), granted, roster, working), intent);
    })();
  };

  const write = (ed: Editor, linkable: readonly string[], intent: SendIntent = "send"): void => {
    if (target === null) return;
    let blocks;
    try {
      // Existing draft chips retain their full seat; the record's seats let the shared parser
      // recognize any remaining typed tokens. The durable builder still owns the write.
      blocks = blocksFromDraft(draft.doc, linkable);
    } catch (error) {
      reportRefusal(error instanceof Error ? error.message : String(error));
      return;
    }
    if (draftIsEmpty(blocks)) return;
    const sentTarget = target;
    const before = ed.doc;
    try {
      // THE SIXTH ARGUMENT IS THE WHOLE OF LEVEL 3's WRITE. `buildReplyRich(doc, agent, alloc,
      // thread, paras, replyTo?)` refuses whole-write when `replyTo` names anything that is not a
      // reply boundary this thread has ever held (comments.ts:596), so a stale handle arrives as a
      // refusal in `opts.onRefusal`, never as a dangling reference in the record.
      const txn = buildReplyRich(
        ed.doc, ed.agent, opts.alloc, target.thread, blocks, target.reference?.handle ?? target.replyTo ?? undefined,
      );
      ed.dispatchRoot(txn.ops);
      reportRefusal();
      drafts.delete(keyOf(target));
      const { reference: _, ...plain } = target;
      target = plain;
      reference.hidden = true;
      reseed(undefined);
      field.focus();
      opts.onSent?.(sentTarget, before);
      // THE REPLY FIRST, THE RESOLVE SECOND, AND ONLY IF THE REPLY LANDED. A refused write throws
      // out of `dispatchRoot` above into the catch below, so this line is never reached and the
      // conversation stays open with the draft still in the field.
      if (intent === "send-resolve") resolveNow();
    } catch (error) {
      reportRefusal(error instanceof Error ? error.message : String(error));
    }
  };

  sendButton.addEventListener("click", () => send("send"));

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
    if (event.isComposing || draft.isComposing()) return;
    if (menu.handleKey(event)) return;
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
  const onKeyUp = (event: KeyboardEvent): void => { if (!event.isComposing) afterInput(); };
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
  const unsentTarget = (): ComposerTarget | null => {
    if (target !== null && !draftIsEmpty(blocksFromDraft(draft.doc, []))) return target;
    for (const [key, saved] of drafts) {
      if (target !== null && key === keyOf(target)) continue;
      if (!draftIsEmpty(blocksFromDraft(saved.doc, []))) return saved.target;
    }
    return null;
  };
  const beforeRename = (event: Event): void => {
    const unsent = unsentTarget();
    const detail = (event as CustomEvent<{ unsentReply?: boolean; preserveDrafts?: boolean }>).detail;
    if (sending || draft.isComposing() || (unsent !== null && !detail?.preserveDrafts)) event.preventDefault();
    if (unsent !== null && detail) detail.unsentReply = true;
  };
  const showUnsent = (): void => {
    const unsent = unsentTarget();
    if (unsent === null || opts.onShowDraft === undefined) return;
    opts.onShowDraft(unsent);
    field.scrollIntoView({ block: "center" });
    field.focus({ preventScroll: true });
  };
  host.ownerDocument.defaultView?.addEventListener("colophon:prepare-rename", beforeRename);
  host.ownerDocument.defaultView?.addEventListener("colophon:show-unsent-reply", showUnsent);
  return {
    setThread: (next) => {
      if (next?.reference?.handle !== requestedReference) generation += 1;
      const before = target === null ? null : keyOf(target);
      const after = next === null ? null : keyOf(next);
      if (after !== before) {
        generation += 1;
        // A TARGET CHANGE, NOT A PEER'S COMMIT. Every commit repaints (main.ts's onCommit chain),
        // which calls setThread with the SAME target -- only here, on an actual switch, may the
        // draft editor be torn down. Doing it on every call would destroy the field the reader is
        // typing in whenever a peer's reply lands. Compared by KEY, not by object identity: every
        // repaint builds a fresh target object with the same fields.
        if (before !== null) drafts.set(before, { target: target!, doc: draft.doc });
        target = next === null ? null : { ...next,
          ...(drafts.get(after!)?.target.reference === undefined ? {} : { reference: drafts.get(after!)!.target.reference! }),
          ...(next.reference === undefined ? {} : { reference: next.reference }),
        };
        host.hidden = target === null;
        menu.close();
        refusal.hidden = true; refusal.textContent = "";
        knownStale = true; knownFailed = false; knownRead = null; known = [];
        if (target !== null) {
          reseed(drafts.get(after!)?.doc);
          caretPending = true;
        }
      } else {
        // Same target, but the ANSWERING NAME can still change under it: a retraction of the turn
        // being answered, or the very first paint after a handle-only target was built. Keeping the
        // latest object rather than the one from the previous call is what keeps the placeholder
        // and the send in step without touching the field.
        // A restored draft keeps its quote across peer refreshes. Only a new Reply
        // choice changes it; removing a quote never discards the typed text.
        target = next === null ? null : next.reference?.handle !== requestedReference ? next
          : { ...next, ...(target?.reference === undefined ? {} : { reference: target.reference }) };
      }
      requestedReference = next?.reference?.handle;
      if (target === null) return;
      reference.hidden = target.reference === undefined;
      quote.textContent = target.reference === undefined ? "" : `${target.reference.author} · “${target.reference.text.replace(/\s+/gu, " ").slice(0, 160)}”`;
      // Board 22W-0: the composer names who you are answering, because the head is a person's
      // turn. At Level 2 there is no person to name and it says "Reply…" exactly as it always has.
      const label = target.answering === null ? "Reply…" : `Reply to ${target.answering}…`;
      field.dataset["placeholder"] = label;
      field.setAttribute(
        "aria-label",
        target.answering === null ? "Reply to this conversation" : `Reply to ${target.answering}`,
      );
      // EVERY CALL REPAINTS THE SEND CONTROL, including a peer's commit on the same target (the
      // `else` arm above). The reply that lands right now may be the one that first names this
      // seat, and the caret must appear without the reader navigating away and back.
      paintEmpty();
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
    hasUnsent: () => unsentTarget() !== null,
    showUnsent,
    destroy: () => {
      generation += 1; knownRead = null;
      host.ownerDocument.defaultView?.removeEventListener("colophon:prepare-rename", beforeRename);
      host.ownerDocument.defaultView?.removeEventListener("colophon:show-unsent-reply", showUnsent);
      field.removeEventListener("keydown", onKeyDown);
      field.removeEventListener("keyup", onKeyUp);
      field.removeEventListener("input", onInput);
      row.removeEventListener("focusout", onBlurOut);
      menu.destroy();
      sendMenu.destroy();
      detachToolbar();
      surface.unregister();
      draft.destroy();
      host.replaceChildren();
    },
  };
};
