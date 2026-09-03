import { apply, type Allocator, type Doc, type Op } from "@zettel/model";
import {
  blocksToHtml,
  buildComment,
  buildRecordThread,
  buildReplyRich,
  buildResolve,
  foldBranches,
  parseMentions,
  questionCardOf,
  readThreads,
  seatsInDoc,
  type BlockRenderOpts,
  type Reply,
  type ReplyInputBlock,
  type Thread,
} from "@zettel/marginalia";
import { unansweredFor } from "../../../zettel-cli/src/unanswered.ts";
import type { Editor } from "@zettel/editor";
import type { EditorMount } from "../editor-mount-contract.ts";
import type { EditorMountSession } from "../editor-mount.ts";
import { agentShaped } from "../attribution.ts";
import { matchingMentionSeats, menuPlacement, type MentionableSeat } from "../mention-menu.ts";
import { decorateActiveAnchor, handleFromClassList, selectorFor } from "../thread-class.ts";
import { ORPHAN_SENTENCE } from "../threads.ts";

type CreateEditorMount = (session: EditorMountSession) => EditorMount;
type CommentCallback = (from: number, to: number) => void;

interface LiveMargin {
  readonly host: HTMLElement;
  readonly comment: CommentCallback;
  open(handles: readonly string[]): void;
}

interface MarginState {
  openThread: string | null;
  filter: Set<string> | null;
  showAll: boolean;
  composeOpen: boolean;
  composeDraft: string;
  composeMentions: readonly PickedMention[];
  replyingTo: string | null;
  readonly replyDrafts: Map<string, string>;
  readonly replyMentions: Map<string, readonly PickedMention[]>;
}

interface MarginRow {
  readonly key: string;
  readonly threads: readonly Thread[];
}

interface TurnRow {
  readonly reply: Reply | null;
  readonly depth: 0 | 1;
  readonly retractedBy?: string;
}

interface PickedMention {
  readonly from: number;
  readonly to: number;
  readonly seat: string;
}

const ROW_BUDGET = 5;
const ASSOCIATED_ANCHOR = "is-margin-associated";
const ASSOCIATED_CARD = "is-anchor-associated";
let liveMargin: LiveMargin | null = null;

export const marginCommentCallback = (): CommentCallback | undefined =>
  liveMargin?.host.isConnected === true ? liveMargin.comment : undefined;

/** Open the mounted margin from another shell surface. False keeps that surface's old fallback honest. */
export const openMarginThreads = (handles: readonly string[]): boolean => {
  if (liveMargin === null || !liveMargin.host.isConnected || handles.length === 0) return false;
  liveMargin.open(handles);
  return true;
};

const make = <K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className: string,
): HTMLElementTagNameMap[K] => {
  const element = doc.createElement(tag);
  element.className = className;
  return element;
};

const button = (doc: Document, className: string, label: string): HTMLButtonElement => {
  const element = make(doc, "button", className);
  element.type = "button";
  element.textContent = label;
  return element;
};

const liveReplies = (thread: Thread): readonly Reply[] =>
  thread.replies.filter((reply) => !reply.deleted);

const oneLine = (text: string, width = 88): string => {
  const flat = text.replace(/\s+/gu, " ").trim();
  return flat.length <= width ? flat : `${flat.slice(0, width - 1)}…`;
};

const anchorKey = (thread: Thread): string =>
  thread.anchor === null ? `thread:${thread.handle}` : `${thread.anchor.from}:${thread.anchor.to}`;

const rowsFor = (threads: readonly Thread[], scope: Thread["scope"]): MarginRow[] => {
  if (scope === "record") return threads.map((thread) => ({ key: thread.handle, threads: [thread] }));
  const grouped = new Map<string, Thread[]>();
  for (const thread of threads) {
    const key = anchorKey(thread);
    const group = grouped.get(key) ?? [];
    group.push(thread);
    grouped.set(key, group);
  }
  return [...grouped].map(([key, groupedThreads]) => ({ key, threads: groupedThreads }));
};

const turnsFor = (thread: Thread): TurnRow[] => {
  const rows: TurnRow[] = [];
  for (const branch of foldBranches(thread)) {
    rows.push(branch.root === null
      ? { reply: null, depth: 0, ...(branch.rootRetractedBy === undefined ? {} : { retractedBy: branch.rootRetractedBy }) }
      : { reply: branch.root, depth: 0 });
    rows.push(...branch.turns.map(({ reply }) => ({ reply, depth: 1 as const })));
  }
  return rows;
};

const renderOptionsFor = (thread: Thread, reply: Reply): BlockRenderOpts => {
  if (reply.blocks[0]?.kind !== "ruling" || reply.inReplyTo?.state !== "resolved") {
    return { decided: true };
  }
  const target = thread.replies.find((candidate) => candidate.handle === reply.inReplyTo!.value);
  const card = target === undefined ? null : questionCardOf(thread, target);
  return {
    decided: true,
    rulingQuoteMismatch: card?.decided?.rulingHandle === reply.handle
      && card.decided.quoteMatchesSlate === false,
  };
};

const renderTurn = (
  doc: Document,
  thread: Thread,
  row: TurnRow,
): HTMLElement => {
  const turn = make(doc, "article", `margin-turn${row.depth === 1 ? " is-branch" : ""}`);
  if (row.depth === 1) turn.dataset["auditRow"] = "33";
  if (row.reply === null) {
    turn.classList.add("is-retracted");
    turn.textContent = row.retractedBy === undefined
      ? "A reply was retracted."
      : `A reply was retracted by ${row.retractedBy}.`;
    return turn;
  }

  const byline = make(doc, "div", "margin-seat");
  byline.textContent = row.reply.author;
  const body = make(doc, "div", "margin-turn-body");
  body.innerHTML = blocksToHtml(row.reply.blocks, renderOptionsFor(thread, row.reply));
  // `blocksToHtml` safely owns rich text and links. Its legacy per-seat inline hue is not part of
  // this shell's token contract, so the margin removes it and gives every seat one identity role.
  for (const mention of body.querySelectorAll<HTMLElement>(".mention[style]")) mention.removeAttribute("style");
  if (questionCardOf(thread, row.reply) !== null) {
    turn.classList.add("is-question");
    turn.dataset["auditRow"] = "34";
  }
  turn.dataset["reply"] = row.reply.handle;
  turn.append(byline, body);
  return turn;
};

const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error);

const runnerSeatsFromStaff = async (): Promise<readonly string[]> => {
  try {
    const response = await fetch("/.well-known/zettel/staff", { method: "GET" });
    if (!response.ok) return [];
    const body: unknown = await response.json();
    if (body === null || typeof body !== "object" || !Array.isArray((body as { runners?: unknown }).runners)) return [];
    const runners = (body as { runners: unknown[] }).runners;
    if (!runners.every((row) => row !== null && typeof row === "object"
      && typeof (row as { seat?: unknown }).seat === "string" && (row as { seat: string }).seat.length > 0)) return [];
    return runners.map((row) => (row as { seat: string }).seat);
  } catch {
    return [];
  }
};

const mentionOptions = (doc: Doc, runners: readonly string[], self: string): readonly MentionableSeat[] => {
  const backed = new Set(runners);
  // A runner-less agent-shaped seat may still be typed and parsed through seatsInDoc, then wake on
  // another machine after sync. Omission here refuses only a promise this machine cannot keep.
  return [...new Set([...runners, ...seatsInDoc(doc)])]
    .filter((seat) => seat !== self && (backed.has(seat) || !agentShaped(seat)))
    .map((seat) => ({ seat, present: backed.has(seat) }));
};

const activeMention = (input: HTMLTextAreaElement): { readonly from: number; readonly to: number; readonly query: string } | null => {
  const caret = input.selectionStart;
  if (caret !== input.selectionEnd) return null;
  const head = input.value.slice(0, caret);
  const from = head.lastIndexOf("@");
  if (from < 0) return null;
  const query = head.slice(from + 1);
  const previous = from === 0 ? undefined : head[from - 1];
  if (/\s/u.test(query) || (previous !== undefined && /[\p{L}\p{N}]/u.test(previous))) return null;
  return { from, to: caret, query };
};

const shiftedMentions = (
  before: string,
  after: string,
  mentions: readonly PickedMention[],
): readonly PickedMention[] => {
  let from = 0;
  while (from < before.length && from < after.length && before[from] === after[from]) from++;
  let beforeTo = before.length;
  let afterTo = after.length;
  while (beforeTo > from && afterTo > from && before[beforeTo - 1] === after[afterTo - 1]) {
    beforeTo--;
    afterTo--;
  }
  const shift = afterTo - beforeTo;
  return mentions.flatMap((mention) => {
    if (beforeTo <= mention.from) return [{ ...mention, from: mention.from + shift, to: mention.to + shift }];
    if (from >= mention.to) return [mention];
    return [];
  });
};

const plainBlock = (
  raw: string,
  doc: Doc,
  mentions: readonly PickedMention[] = [],
): readonly ReplyInputBlock[] => {
  const start = raw.length - raw.trimStart().length;
  const end = raw.trimEnd().length;
  const source = raw.slice(start, end);
  const chosen = mentions
    .map((mention) => ({ ...mention, from: mention.from - start, to: mention.to - start }))
    .filter((mention) => mention.from >= 0 && mention.to <= source.length
      && source.slice(mention.from, mention.to) === `@${mention.seat}`)
    .sort((a, b) => a.from - b.from);
  let text = "";
  let cursor = 0;
  const objects: { offset: number; seat: string }[] = [];
  for (const mention of chosen) {
    if (mention.from < cursor) continue;
    text += source.slice(cursor, mention.from);
    objects.push({ offset: text.length + objects.length, seat: mention.seat });
    cursor = mention.to;
  }
  text += source.slice(cursor);
  return parseMentions([{
    kind: "paragraph",
    text,
    spans: [],
    ...(objects.length === 0 ? {} : { objects }),
  }], seatsInDoc(doc));
};

const mountMargin = (
  editor: Editor,
  editorHost: HTMLElement,
  marginHost: HTMLElement,
  alloc: Allocator,
  callbacks: Parameters<EditorMount>[2],
): { readonly api: LiveMargin; destroy(): void } => {
  const doc = marginHost.ownerDocument;
  const state: MarginState = {
    openThread: null,
    filter: null,
    showAll: false,
    composeOpen: false,
    composeDraft: "",
    composeMentions: [],
    replyingTo: null,
    replyDrafts: new Map(),
    replyMentions: new Map(),
  };
  let nextFocus: "host" | "compose" | "reply" | "thread" | null = null;
  let alive = true;

  const anchorsFor = (handle: string): NodeListOf<HTMLElement> =>
    editorHost.querySelectorAll<HTMLElement>(selectorFor(handle));

  const setAnchorAssociation = (handle: string, associated: boolean): void => {
    for (const anchor of anchorsFor(handle)) anchor.classList.toggle(ASSOCIATED_ANCHOR, associated);
  };

  const clearAnchorStates = (): void => {
    for (const anchor of editorHost.querySelectorAll<HTMLElement>(".zthread")) {
      delete anchor.dataset["marginOwed"];
      anchor.classList.remove(ASSOCIATED_ANCHOR);
      if (anchor.dataset["marginFocusable"] === undefined) continue;
      delete anchor.dataset["marginFocusable"];
      anchor.removeAttribute("tabindex");
    }
  };

  const setCardAssociation = (handle: string, associated: boolean): void => {
    for (const card of marginHost.querySelectorAll<HTMLElement>(".margin-card")) {
      if (card.dataset["thread"] === handle) card.classList.toggle(ASSOCIATED_CARD, associated);
    }
  };

  const anchorHandle = (target: EventTarget | null): string | null => {
    const start = target instanceof Element
      ? target : target instanceof Node ? target.parentElement : null;
    const anchor = start?.closest<HTMLElement>(".zthread");
    return anchor !== null && editorHost.contains(anchor) ? handleFromClassList(anchor.classList) : null;
  };

  const enterAnchor = (event: MouseEvent | FocusEvent): void => {
    const handle = anchorHandle(event.target);
    if (handle !== null && handle !== anchorHandle(event.relatedTarget)) setCardAssociation(handle, true);
  };
  const leaveAnchor = (event: MouseEvent | FocusEvent): void => {
    const handle = anchorHandle(event.target);
    if (handle !== null && handle !== anchorHandle(event.relatedTarget)) setCardAssociation(handle, false);
  };
  editorHost.addEventListener("mouseover", enterAnchor);
  editorHost.addEventListener("mouseout", leaveAnchor);
  editorHost.addEventListener("focusin", enterAnchor);
  editorHost.addEventListener("focusout", leaveAnchor);

  const write = (act: () => void): boolean => {
    try {
      act();
      callbacks.onRefusal();
      return true;
    } catch (error) {
      callbacks.onRefusal(messageOf(error));
      return false;
    }
  };

  const dispatch = (ops: readonly Op[]): void => editor.dispatchRoot(ops);

  const attachMentionMenu = (
    form: HTMLFormElement,
    input: HTMLTextAreaElement,
    initialMentions: readonly PickedMention[],
    save: (value: string, mentions: readonly PickedMention[]) => void,
  ): void => {
    const menuId = input.classList.contains("margin-compose-input")
      ? "margin-compose-mention-menu" : "margin-reply-mention-menu";
    let active = 0;
    let open = false;
    let request = 0;
    let runners: readonly string[] = [];
    let visible: readonly MentionableSeat[] = [];
    let mentions = [...initialMentions];
    let previous = input.value;
    let menu: HTMLElement | null = null;
    input.setAttribute("role", "combobox");
    input.setAttribute("aria-haspopup", "listbox");
    input.setAttribute("aria-autocomplete", "list");
    input.setAttribute("aria-expanded", "false");

    const close = (): void => {
      open = false;
      request++;
      menu?.remove();
      menu = null;
      input.setAttribute("aria-expanded", "false");
      input.removeAttribute("aria-controls");
      input.removeAttribute("aria-activedescendant");
    };

    const render = (): void => {
      const found = activeMention(input);
      if (found === null) { close(); return; }
      const options = mentionOptions(editor.doc, runners, editor.agent);
      const matches = matchingMentionSeats(options, found.query);
      visible = matches;
      menu?.remove();
      menu = null;
      if (matches.length === 0) {
        input.setAttribute("aria-expanded", "false");
        input.removeAttribute("aria-controls");
        input.removeAttribute("aria-activedescendant");
        return;
      }
      if (active >= matches.length) active = 0;
      menu = make(doc, "div", "margin-mention-menu");
      menu.id = menuId;
      menu.setAttribute("role", "listbox");
      menu.setAttribute("aria-label", "Mention a seat");
      matches.forEach((match, index) => {
        const promise = match.present ? "answers in minutes" : "sees it next time they read";
        const option = button(doc, "margin-mention-option", "");
        option.id = `${menuId}-option-${index}`;
        option.setAttribute("role", "option");
        option.setAttribute("aria-selected", String(index === active));
        option.setAttribute("aria-label", `${match.seat} — ${promise}`);
        const seat = make(doc, "span", "margin-mention-seat");
        seat.textContent = match.seat;
        const words = make(doc, "span", "margin-mention-promise");
        words.textContent = promise;
        option.append(seat, words);
        option.addEventListener("mousedown", (event) => event.preventDefault());
        option.addEventListener("click", () => choose(match.seat));
        menu!.append(option);
      });
      form.append(menu);
      input.setAttribute("aria-expanded", "true");
      input.setAttribute("aria-controls", menuId);
      input.setAttribute("aria-activedescendant", `${menuId}-option-${active}`);

      const field = input.getBoundingClientRect();
      const frame = form.getBoundingClientRect();
      const box = menu.getBoundingClientRect();
      const viewportHeight = doc.defaultView?.innerHeight ?? 0;
      const below = menuPlacement(field.top, field.bottom, box.height, viewportHeight) === "below";
      menu.classList.toggle("is-below", below);
      menu.style.left = `${Math.max(0, field.left - frame.left)}px`;
      menu.style.width = `${field.width}px`;
      menu.style.maxHeight = `${Math.max(0, Math.min(viewportHeight * 0.4, below
        ? viewportHeight - field.bottom - 4 : field.top - 4))}px`;
      menu.style.top = below ? `${field.bottom - frame.top + 4}px` : "auto";
      menu.style.bottom = below ? "auto" : `${frame.bottom - field.top + 4}px`;
    };

    const choose = (seat: string): void => {
      const found = activeMention(input);
      if (found === null) return;
      const token = `@${seat}`;
      input.setRangeText(`${token} `, found.from, found.to, "end");
      input.dispatchEvent(new Event("input", { bubbles: true }));
      mentions = [...mentions, { from: found.from, to: found.from + token.length, seat }];
      save(input.value, mentions);
      input.focus();
    };

    const refresh = (): void => {
      if (activeMention(input) === null) { close(); return; }
      active = 0;
      if (!open) {
        open = true;
        runners = [];
        const ticket = ++request;
        void runnerSeatsFromStaff().then((seats) => {
          if (!open || ticket !== request || !input.isConnected) return;
          runners = seats;
          render();
        });
      }
      render();
    };

    input.addEventListener("input", () => {
      mentions = [...shiftedMentions(previous, input.value, mentions)];
      previous = input.value;
      save(input.value, mentions);
      refresh();
    });
    input.addEventListener("keydown", (event) => {
      if (!open) return;
      if (event.key === "Escape") {
        event.preventDefault();
        close();
      } else if ((event.key === "ArrowDown" || event.key === "ArrowUp") && visible.length > 0) {
        event.preventDefault();
        active = (active + (event.key === "ArrowDown" ? 1 : visible.length - 1)) % visible.length;
        render();
      } else if ((event.key === "Enter" || event.key === "Tab") && visible[active] !== undefined) {
        event.preventDefault();
        choose(visible[active]!.seat);
      }
    });
    input.addEventListener("blur", () => doc.defaultView?.setTimeout(close));
  };

  const submitReply = (thread: Thread): void => {
    const draft = state.replyDrafts.get(thread.handle) ?? "";
    if (draft.trim() === "") return;
    if (!write(() => dispatch(buildReplyRich(
      editor.doc, editor.agent, alloc, thread.handle,
      plainBlock(draft, editor.doc, state.replyMentions.get(thread.handle)),
    ).ops))) return;
    state.replyDrafts.delete(thread.handle);
    state.replyMentions.delete(thread.handle);
    state.replyingTo = null;
    paint();
  };

  const renderReplyForm = (thread: Thread): HTMLFormElement => {
    const form = make(doc, "form", "margin-reply-form");
    const input = make(doc, "textarea", "margin-reply-input");
    input.rows = 3;
    input.setAttribute("aria-label", "Reply to thread");
    input.value = state.replyDrafts.get(thread.handle) ?? "";
    attachMentionMenu(form, input, state.replyMentions.get(thread.handle) ?? [], (value, mentions) => {
      state.replyDrafts.set(thread.handle, value);
      state.replyMentions.set(thread.handle, mentions);
    });
    const actions = make(doc, "div", "margin-form-actions");
    const send = button(doc, "margin-send", "Send reply");
    send.type = "submit";
    const cancel = button(doc, "margin-cancel", "Cancel");
    cancel.addEventListener("click", () => {
      state.replyingTo = null;
      paint();
    });
    actions.append(send, cancel);
    form.append(input, actions);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      submitReply(thread);
    });
    return form;
  };

  const renderCard = (thread: Thread): HTMLElement => {
    const card = make(doc, "article", "margin-card");
    card.dataset["thread"] = thread.handle;
    card.dataset["auditRow"] = "32";
    card.tabIndex = -1;
    let hovered = false;
    let focused = false;
    const syncAnchor = (): void => setAnchorAssociation(thread.handle, hovered || focused);
    card.addEventListener("mouseenter", () => { hovered = true; syncAnchor(); });
    card.addEventListener("mouseleave", () => { hovered = false; syncAnchor(); });
    card.addEventListener("focusin", () => { focused = true; syncAnchor(); });
    card.addEventListener("focusout", (event) => {
      focused = event.relatedTarget instanceof Node && card.contains(event.relatedTarget);
      syncAnchor();
    });
    const replies = liveReplies(thread);
    const latest = replies.at(-1);
    const head = make(doc, "header", "margin-card-head");
    const identity = make(doc, "span", "margin-seat");
    identity.textContent = latest?.author ?? "No turns yet";
    head.append(identity);
    if (owedHandles.has(thread.handle)) {
      const waiting = make(doc, "span", "margin-waiting");
      waiting.textContent = "waiting on you";
      head.append(waiting);
    }
    card.append(head);

    if (thread.scope === "anchored") {
      const quote = make(doc, "blockquote", "margin-quote");
      quote.textContent = thread.anchorText.trim() === "" ? ORPHAN_SENTENCE : `“${thread.anchorText.trim()}”`;
      card.append(quote);
    }

    const rows = turnsFor(thread);
    if (rows.length === 0) {
      const empty = make(doc, "p", "margin-empty");
      empty.textContent = "No turns yet.";
      card.append(empty);
    } else {
      const expanded = expandedThreads.has(thread.handle);
      const visibleRows = expanded || rows.length <= 2 ? rows : [rows[0]!, rows.at(-1)!];
      const threadBody = make(doc, "div", "margin-turns");
      threadBody.append(...visibleRows.map((row) => renderTurn(doc, thread, row)));
      if (!expanded && rows.length > 2) {
        const hidden = rows.length - 2;
        const disclose = button(doc, "margin-turns-disclose", `Show ${hidden} hidden ${hidden === 1 ? "turn" : "turns"}`);
        disclose.addEventListener("click", () => {
          expandedThreads.add(thread.handle);
          paint();
        });
        threadBody.insertBefore(disclose, threadBody.lastElementChild);
      }
      card.append(threadBody);
    }

    const controls = make(doc, "div", "margin-card-actions");
    const reply = button(doc, "margin-reply", "Reply");
    reply.addEventListener("click", () => {
      state.replyingTo = thread.handle;
      nextFocus = "reply";
      paint();
    });
    const resolve = button(doc, "margin-resolve", "Resolve");
    resolve.addEventListener("click", () => {
      if (!write(() => dispatch(buildResolve(editor.doc, editor.agent, alloc, thread.handle).ops))) return;
      state.openThread = null;
      state.replyingTo = null;
      paint();
    });
    controls.append(reply, resolve);
    card.append(controls);
    if (state.replyingTo === thread.handle) card.append(renderReplyForm(thread));
    return card;
  };

  const rowExcerpt = (thread: Thread): string => {
    if (thread.scope === "anchored") {
      return oneLine(thread.anchorText.trim() === "" ? ORPHAN_SENTENCE : thread.anchorText);
    }
    return oneLine(liveReplies(thread).at(-1)?.text ?? "No turns yet");
  };

  const rowButton = (thread: Thread): HTMLButtonElement => {
    const open = button(doc, "margin-row", "");
    open.dataset["thread"] = thread.handle;
    const latest = liveReplies(thread).at(-1);
    const copy = make(doc, "span", "margin-row-copy");
    const excerpt = make(doc, "span", "margin-row-text");
    excerpt.textContent = rowExcerpt(thread);
    copy.append(excerpt);
    if (latest !== undefined) {
      const seat = make(doc, "span", "margin-seat");
      seat.textContent = latest.author;
      copy.append(seat);
    }
    open.append(copy);
    if (owedHandles.has(thread.handle)) {
      const waiting = make(doc, "span", "margin-waiting");
      waiting.textContent = "waiting on you";
      open.append(waiting);
    }
    open.setAttribute(
      "aria-label",
      `${thread.scope === "record" ? "Thread to this document" : "Thread in the text"}: ${rowExcerpt(thread)}`
        + (owedHandles.has(thread.handle) ? ", waiting on you" : ""),
    );
    open.addEventListener("click", () => {
      state.openThread = thread.handle;
      nextFocus = "thread";
      paint();
    });
    return open;
  };

  const renderRow = (row: MarginRow): HTMLElement => {
    if (row.threads.length === 1) {
      const holder = make(doc, "div", "margin-row-holder");
      holder.append(rowButton(row.threads[0]!));
      if (state.openThread === row.threads[0]!.handle) holder.append(renderCard(row.threads[0]!));
      return holder;
    }
    const disclosure = make(doc, "details", "margin-passage-group");
    if (row.threads.some((thread) => thread.handle === state.openThread)) disclosure.open = true;
    const summary = make(doc, "summary", "margin-passage-summary");
    const excerpt = rowExcerpt(row.threads[0]!);
    summary.textContent = `${excerpt} · ${row.threads.length} threads`;
    if (row.threads.some((thread) => owedHandles.has(thread.handle))) {
      const waiting = make(doc, "span", "margin-waiting");
      waiting.textContent = "waiting on you";
      summary.append(waiting);
    }
    const choices = make(doc, "div", "margin-passage-threads");
    for (const thread of row.threads) {
      choices.append(rowButton(thread));
      if (state.openThread === thread.handle) choices.append(renderCard(thread));
    }
    disclosure.append(summary, choices);
    return disclosure;
  };

  const renderCompose = (): HTMLElement => {
    if (!state.composeOpen) {
      const open = button(doc, "margin-compose-door", "Write to this document — @ a seat");
      open.addEventListener("click", () => {
        state.composeOpen = true;
        nextFocus = "compose";
        paint();
      });
      return open;
    }
    const form = make(doc, "form", "margin-compose-form");
    const input = make(doc, "textarea", "margin-compose-input");
    input.rows = 4;
    input.setAttribute("aria-label", "Write to this document");
    input.placeholder = "Write to this document — @ a seat";
    input.value = state.composeDraft;
    attachMentionMenu(form, input, state.composeMentions, (value, mentions) => {
      state.composeDraft = value;
      state.composeMentions = mentions;
    });
    const actions = make(doc, "div", "margin-form-actions");
    const send = button(doc, "margin-send", "Send");
    send.type = "submit";
    const cancel = button(doc, "margin-cancel", "Cancel");
    cancel.addEventListener("click", () => {
      state.composeOpen = false;
      paint();
    });
    actions.append(send, cancel);
    form.append(input, actions);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (state.composeDraft.trim() === "") return;
      let handle = "";
      if (!write(() => {
        const opened = buildRecordThread(editor.doc, editor.agent, alloc);
        const withThread = apply(editor.doc, opened.txn);
        const first = buildReplyRich(
          withThread, editor.agent, alloc, opened.handle,
          plainBlock(state.composeDraft, withThread, state.composeMentions),
        );
        handle = opened.handle;
        dispatch([...opened.txn.ops, ...first.ops]);
      })) return;
      state.composeDraft = "";
      state.composeMentions = [];
      state.composeOpen = false;
      state.openThread = handle;
      nextFocus = "thread";
      paint();
    });
    return form;
  };

  let owedHandles = new Set<string>();
  const expandedThreads = new Set<string>();

  const renderSection = (
    scope: Thread["scope"],
    rows: readonly MarginRow[],
    resolved: number,
    threadCount: number,
  ): HTMLElement => {
    const section = make(doc, "section", `margin-register margin-register-${scope}`);
    section.dataset["auditRow"] = scope === "record" ? "39" : "32";
    const heading = make(doc, "h2", "margin-register-title");
    heading.textContent = scope === "record" ? "TO THIS DOCUMENT" : `IN THE TEXT · ${threadCount}`;
    section.append(heading);
    if (scope === "record") section.append(renderCompose());
    const list = make(doc, "div", "margin-rows");
    list.append(...rows.map(renderRow));
    section.append(list);
    if (resolved > 0 && state.filter === null) {
      const done = make(doc, "details", "margin-resolved");
      const summary = make(doc, "summary", "margin-resolved-summary");
      summary.textContent = `${resolved} resolved`;
      const note = make(doc, "p", "margin-resolved-note");
      note.textContent = "Resolved threads remain in the record.";
      done.append(summary, note);
      section.append(done);
    }
    return section;
  };

  function paint(): void {
    if (!alive) return;
    const threads = readThreads(editor.doc);
    owedHandles = new Set(unansweredFor(editor.doc, editor.agent).map((row) => row.thread));
    const filtered = state.filter === null ? threads : threads.filter((thread) => state.filter!.has(thread.handle));
    const open = filtered.filter((thread) => !thread.deleted && !thread.resolved);
    if (state.openThread !== null && !open.some((thread) => thread.handle === state.openThread)) {
      state.openThread = null;
      state.replyingTo = null;
    }
    decorateActiveAnchor(editorHost, state.openThread);
    clearAnchorStates();
    for (const handle of owedHandles) {
      for (const anchor of anchorsFor(handle)) anchor.dataset["marginOwed"] = "";
    }
    if (state.openThread !== null) {
      for (const anchor of anchorsFor(state.openThread)) {
        anchor.dataset["marginFocusable"] = "";
        anchor.tabIndex = 0;
      }
    }

    const recordRows = rowsFor(open.filter((thread) => thread.scope === "record"), "record");
    const anchoredRows = rowsFor(open.filter((thread) => thread.scope === "anchored"), "anchored");
    const allRows = [...recordRows, ...anchoredRows];
    const visibleKeys = new Set((state.showAll || state.filter !== null ? allRows : allRows.slice(0, ROW_BUDGET)).map((row) => row.key));
    const visibleRecord = recordRows.filter((row) => visibleKeys.has(row.key));
    const visibleAnchored = anchoredRows.filter((row) => visibleKeys.has(row.key));
    const resolvedRecord = threads.filter((thread) => thread.scope === "record" && thread.resolved && !thread.deleted).length;
    const resolvedAnchored = threads.filter((thread) => thread.scope === "anchored" && thread.resolved && !thread.deleted).length;

    const contents: HTMLElement[] = [];
    if (state.filter !== null) {
      const filterHead = make(doc, "div", "margin-filter-head");
      const back = button(doc, "margin-filter-clear", "Back to all conversations");
      back.addEventListener("click", () => {
        state.filter = null;
        state.showAll = false;
        paint();
      });
      const count = make(doc, "span", "margin-filter-count");
      count.textContent = `${open.length} ${open.length === 1 ? "thread" : "threads"}`;
      filterHead.append(back, count);
      contents.push(filterHead);
    }
    contents.push(
      renderSection("record", visibleRecord, resolvedRecord, open.filter((thread) => thread.scope === "record").length),
      renderSection("anchored", visibleAnchored, resolvedAnchored, open.filter((thread) => thread.scope === "anchored").length),
    );
    if (state.filter !== null && allRows.length === 0) {
      const stale = make(doc, "p", "margin-empty");
      stale.textContent = "Those conversations are no longer open.";
      contents.push(stale);
    }
    if (!state.showAll && state.filter === null && allRows.length > ROW_BUDGET) {
      const showAll = button(doc, "margin-show-all", `Show all ${allRows.length}`);
      showAll.addEventListener("click", () => {
        state.showAll = true;
        paint();
      });
      contents.push(showAll);
    }
    marginHost.replaceChildren(...contents);

    if (nextFocus === "host") marginHost.focus({ preventScroll: true });
    else if (nextFocus === "compose") marginHost.querySelector<HTMLElement>(".margin-compose-input")?.focus();
    else if (nextFocus === "reply") marginHost.querySelector<HTMLElement>(".margin-reply-input")?.focus();
    else if (nextFocus === "thread" && state.openThread !== null) {
      [...marginHost.querySelectorAll<HTMLElement>(".margin-card")]
        .find((card) => card.dataset["thread"] === state.openThread)?.focus({ preventScroll: true });
    }
    nextFocus = null;
  }

  const api: LiveMargin = {
    host: marginHost,
    comment(from, to) {
      let handle = "";
      if (!write(() => {
        const opened = buildComment(editor.doc, editor.agent, alloc, from, to);
        handle = opened.handle;
        dispatch(opened.txn.ops);
      })) return;
      state.filter = new Set([handle]);
      state.openThread = handle;
      state.replyingTo = handle;
      nextFocus = "reply";
      paint();
    },
    open(handles) {
      const unique = [...new Set(handles)];
      if (unique.length === 1) {
        state.filter = new Set(unique);
        state.openThread = unique[0]!;
        nextFocus = "thread";
      } else {
        state.filter = new Set(unique);
        state.openThread = null;
        state.showAll = true;
        nextFocus = "host";
      }
      paint();
      marginHost.scrollIntoView?.({ block: "start" });
    },
  };

  const unsubscribe = editor.subscribe(paint);
  liveMargin = api;
  paint();
  return {
    api,
    destroy() {
      if (!alive) return;
      alive = false;
      unsubscribe();
      if (liveMargin === api) liveMargin = null;
      decorateActiveAnchor(editorHost, null);
      editorHost.removeEventListener("mouseover", enterAnchor);
      editorHost.removeEventListener("mouseout", leaveAnchor);
      editorHost.removeEventListener("focusin", enterAnchor);
      editorHost.removeEventListener("focusout", leaveAnchor);
      clearAnchorStates();
      marginHost.replaceChildren();
    },
  };
};

export const withShellMargin = (createMount: CreateEditorMount): CreateEditorMount => (session) => {
  const mount = createMount(session);
  return (record, editorHost, callbacks) => {
    const editor = mount(record, editorHost, callbacks);
    const marginHost = editorHost.ownerDocument.getElementById("margin");
    if (!(marginHost instanceof HTMLElement)) return editor;
    const mounted = mountMargin(editor, editorHost, marginHost, session.alloc, callbacks);
    const destroy = editor.destroy.bind(editor);
    let live = true;
    editor.destroy = () => {
      if (!live) return;
      live = false;
      try { mounted.destroy(); }
      finally { destroy(); }
    };
    return editor;
  };
};
