import { walkBlocks, type Editor } from "@zettel/editor";
import { parsePositionId, type Allocator, type Doc } from "@zettel/model";
import { blockedDeleteRefusal, blockedDeletes } from "@zettel/collaboration";
import { buildAccept, buildReject, readThreads, type Thread } from "@zettel/marginalia";
import type { EditorMount } from "../editor-mount-contract.ts";
import type { EditorMountSession } from "../editor-mount.ts";

type CreateEditorMount = (session: EditorMountSession) => EditorMount;

const make = <K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className: string,
): HTMLElementTagNameMap[K] => {
  const element = doc.createElement(tag);
  element.className = className;
  return element;
};

const stylesheet = (doc: Document): HTMLLinkElement => {
  const found = doc.head.querySelector<HTMLLinkElement>('link[data-shell-suggestions=""]');
  if (found !== null) return found;
  const link = doc.createElement("link");
  link.rel = "stylesheet";
  link.href = "./suggestions.css";
  link.dataset["shellSuggestions"] = "";
  doc.head.append(link);
  return link;
};

const suggestionElements = (host: HTMLElement, handle: string): HTMLElement[] =>
  [...host.querySelectorAll<HTMLElement>("[data-z-suggestion]")]
    .filter((element) => element.dataset["zSuggestion"] === handle);

const blockFor = (editor: Editor, host: HTMLElement, thread: Thread): HTMLElement | null => {
  const painted = suggestionElements(host, thread.handle)[0]?.closest<HTMLElement>("[data-z]");
  if (painted !== undefined && painted !== null) return painted;
  if (thread.anchor === null) return null;
  for (const block of host.querySelectorAll<HTMLElement>("[data-z]")) {
    if (block.querySelector(`[class~="zthread-${thread.handle}"]`) !== null) return block;
  }
  const blockHandle = editor.blockHandleAt(thread.anchor.from);
  const block = blockHandle === null ? null : host.ownerDocument.getElementById(blockHandle);
  if (block instanceof HTMLElement && host.contains(block)) return block;
  return null;
};

const isLarge = (record: Doc, thread: Thread, blockHandle: string): boolean => {
  const block = walkBlocks(record).find((candidate) => candidate.key === blockHandle);
  const proposal = thread.proposal;
  if (block === undefined || proposal === undefined || block.text.length === 0) return false;
  const end = block.contentStart + block.text.length;
  const ranges = [...proposal.deletes, ...proposal.inserts]
    .map((span) => ({ from: Math.max(block.contentStart, span.from), to: Math.min(end, span.to) }))
    .filter((span) => span.to > span.from)
    .sort((a, b) => a.from - b.from);
  let covered = 0;
  let from = -1;
  let to = -1;
  for (const range of ranges) {
    if (range.from > to) {
      covered += Math.max(0, to - from);
      from = range.from;
      to = range.to;
    } else {
      to = Math.max(to, range.to);
    }
  }
  covered += Math.max(0, to - from);
  return covered * 2 > block.text.length;
};

const clearPresentation = (host: HTMLElement): void => {
  for (const element of host.querySelectorAll<HTMLElement>(".is-suggestion-hidden, .is-suggestion-plain")) {
    element.classList.remove("is-suggestion-hidden", "is-suggestion-plain");
  }
};

const showVersion = (host: HTMLElement, handle: string, original: boolean): void => {
  for (const element of suggestionElements(host, handle)) {
    element.classList.remove("is-suggestion-hidden", "is-suggestion-plain");
    const hidden = original ? element.tagName === "INS" : element.tagName === "DEL";
    element.classList.add(hidden ? "is-suggestion-hidden" : "is-suggestion-plain");
  }
};

const appendDiff = (doc: Document, card: HTMLElement, thread: Thread): void => {
  const proposal = thread.proposal;
  if (proposal === undefined || proposal.status !== "open") return;
  const row = make(doc, "span", "suggestion-diff");
  const parts = [
    ...proposal.deletes.map((span) => ({ ...span, tag: "del" as const })),
    ...proposal.inserts.map((span) => ({ ...span, tag: "ins" as const })),
  ].sort((a, b) => a.from - b.from);
  parts.forEach((part, index) => {
    if (index > 0 && parts[index - 1]!.to < part.from) row.append(" … ");
    const ink = doc.createElement(part.tag);
    ink.textContent = part.text;
    row.append(ink);
  });
  card.append(row);
};

const decisionLine = (thread: Thread): string => {
  const proposal = thread.proposal!;
  const line = `${proposal.status} by ${proposal.decidedBy ?? "?"}`;
  if (proposal.survives) return line;
  return proposal.status === "accepted"
    ? `${line}, but the accepted text was since removed`
    : `${line}, but the kept text was since removed`;
};

const proposalCard = (
  doc: Document,
  thread: Thread,
  position: number,
  count: number,
  large: boolean,
  original: boolean,
  toggleVersion: (original: boolean) => void,
  decide: (verb: "accept" | "reject") => void,
  navigate: (step: -1 | 1) => void,
): HTMLElement => {
  const card = make(doc, "span", "suggestion-card");
  card.dataset["shellSuggestionCard"] = thread.handle;
  card.setAttribute("data-z-card-part", "true");
  card.setAttribute("contenteditable", "false");
  card.setAttribute("role", "group");
  card.setAttribute("aria-label", `Suggested edit by ${parsePositionId(thread.handle).agent}`);

  const head = make(doc, "span", "suggestion-head");
  const kicker = make(doc, "span", "suggestion-kicker");
  kicker.textContent = "SUGGESTED EDIT";
  const place = make(doc, "span", "suggestion-position");
  place.textContent = thread.proposal?.status === "open"
    ? `${position} OF ${count}`
    : thread.proposal?.status.toUpperCase() ?? "";
  head.append(kicker, place);

  const meta = make(doc, "span", "suggestion-meta");
  meta.append("proposed by ");
  const seat = make(doc, "span", "suggestion-seat");
  seat.textContent = parsePositionId(thread.handle).agent;
  meta.append(seat);
  if (large) {
    meta.append(" — replaces the paragraph · ");
    const toggle = make(doc, "button", "suggestion-view-toggle");
    toggle.type = "button";
    const sync = (): void => {
      toggle.textContent = original ? "show the proposed version" : "show what it was";
      toggle.setAttribute("aria-expanded", String(original));
    };
    toggle.addEventListener("click", () => {
      original = !original;
      toggleVersion(original);
      sync();
    });
    sync();
    meta.append(toggle);
  }

  card.append(head, meta);
  if (thread.proposal?.status === "open") {
    if (!large) appendDiff(doc, card, thread);
  } else {
    const decision = make(doc, "span", "suggestion-decision");
    decision.textContent = decisionLine(thread);
    if (thread.proposal?.survives === false) decision.classList.add("is-vanished");
    card.append(decision);
  }

  if (thread.proposal?.status === "open") {
    const actions = make(doc, "span", "suggestion-actions");
    for (const [label, treatment] of [["Accept", "accept"], ["Reject", "reject"]] as const) {
      const button = make(doc, "button", "suggestion-action");
      button.type = "button";
      button.textContent = label;
      button.dataset["toolbarTreatment"] = treatment;
      button.addEventListener("click", () => decide(treatment));
      actions.append(button);
    }
    if (count > 1) {
      for (const [label, className, step] of [
        ["Previous", "suggestion-previous", -1],
        ["Next", "suggestion-next", 1],
        ["Skip", "suggestion-skip", 1],
      ] as const) {
        const button = make(doc, "button", className);
        button.type = "button";
        button.textContent = label;
        button.addEventListener("click", () => navigate(step));
        actions.append(button);
      }
    }
    card.append(actions);
  } else if (count > 0) {
    const actions = make(doc, "span", "suggestion-actions");
    const next = make(doc, "button", "suggestion-next");
    next.type = "button";
    next.textContent = "Next";
    next.addEventListener("click", () => navigate(1));
    actions.append(next);
    card.append(actions);
  }
  return card;
};

const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error);

const mountSuggestions = (
  editor: Editor,
  host: HTMLElement,
  alloc: Allocator,
  callbacks: Parameters<EditorMount>[2],
): { destroy(): void } => {
  const doc = host.ownerDocument;
  const style = stylesheet(doc);
  const showingOriginal = new Set<string>();
  let activeHandle: string | null = null;
  let openHandles: readonly string[] = [];
  const selectInk = (event: Event): void => {
    const target = event.target instanceof Element
      ? event.target.closest<HTMLElement>("[data-z-suggestion]")
      : null;
    const handle = target?.dataset["zSuggestion"];
    if (handle === undefined || handle === activeHandle) return;
    activeHandle = handle;
    paint();
  };
  const navigate = (step: -1 | 1): void => {
    if (openHandles.length === 0) return;
    const current = activeHandle === null ? -1 : openHandles.indexOf(activeHandle);
    const from = current < 0 ? (step > 0 ? -1 : 0) : current;
    activeHandle = openHandles[(from + step + openHandles.length) % openHandles.length]!;
    paint();
  };
  const decide = (verb: "accept" | "reject", handle: string): void => {
    try {
      const txn = verb === "accept"
        ? buildAccept(editor.doc, editor.agent, alloc, handle)
        : buildReject(editor.doc, editor.agent, alloc, handle);
      const blocked = blockedDeletes(editor.doc, txn);
      if (blocked.length > 0) throw new Error(blockedDeleteRefusal(blocked, verb));
      editor.dispatchRoot(txn.ops);
      callbacks.onRefusal();
    } catch (error) {
      callbacks.onRefusal(messageOf(error));
      paint();
    }
  };
  const paint = (): void => {
    for (const card of host.querySelectorAll("[data-shell-suggestion-card]")) card.remove();
    clearPresentation(host);
    const threads = readThreads(editor.doc)
      .filter((thread) => thread.proposal !== undefined)
      .sort((a, b) => {
        const ao = a.anchor?.from ?? Number.MAX_SAFE_INTEGER;
        const bo = b.anchor?.from ?? Number.MAX_SAFE_INTEGER;
        if (ao !== bo) return ao - bo;
        return a.handle < b.handle ? -1 : a.handle > b.handle ? 1 : 0;
      });
    openHandles = threads
      .filter((thread) => thread.proposal?.status === "open")
      .map((thread) => thread.handle);
    if (activeHandle === null || !threads.some((thread) => thread.handle === activeHandle)) {
      activeHandle = threads.find((thread) => thread.proposal?.status === "open")?.handle
        ?? threads[0]?.handle
        ?? null;
    }
    const thread = threads.find((candidate) => candidate.handle === activeHandle);
    if (thread === undefined) return;
    const block = blockFor(editor, host, thread);
    if (block === null) return;
    // Combining two proposed results would invent a version no proposer filed: only the active
    // proposal may replace the block's ordinary old-then-new reading.
    const large = thread.proposal?.status === "open" && isLarge(editor.doc, thread, block.id);
    const original = showingOriginal.has(thread.handle);
    if (large) showVersion(host, thread.handle, original);
    const openPosition = openHandles.indexOf(thread.handle);
    block.append(proposalCard(doc, thread,
      openPosition < 0 ? 1 : openPosition + 1,
      openHandles.length,
      large, original, (show) => {
      if (show) showingOriginal.add(thread.handle);
      else showingOriginal.delete(thread.handle);
      showVersion(host, thread.handle, show);
    }, (verb) => decide(verb, thread.handle), navigate));
  };
  const unsubscribe = editor.subscribe(paint);
  host.addEventListener("click", selectInk);
  host.addEventListener("focusin", selectInk);
  paint();
  return {
    destroy() {
      unsubscribe();
      host.removeEventListener("click", selectInk);
      host.removeEventListener("focusin", selectInk);
      for (const card of host.querySelectorAll("[data-shell-suggestion-card]")) card.remove();
      clearPresentation(host);
      style.remove();
    },
  };
};

export const withShellSuggestions = (createMount: CreateEditorMount): CreateEditorMount => (session) => {
  const mount = createMount(session);
  return (record, host, callbacks) => {
    const editor = mount(record, host, callbacks);
    const suggestions = mountSuggestions(editor, host, session.alloc, callbacks);
    const destroy = editor.destroy.bind(editor);
    let live = true;
    editor.destroy = () => {
      if (!live) return;
      live = false;
      try { suggestions.destroy(); }
      finally { destroy(); }
    };
    return editor;
  };
};
